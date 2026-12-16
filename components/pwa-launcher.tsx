"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getRootAdminAuthCallbackTarget } from "@/lib/admin-invite";
import { NativeSplash } from "@/components/native-splash";
import { NotificationVipBanner } from "@/components/notification-vip-banner";
import { activateVip, dismissVipOffer, getVipAvailability, subscribeVipAvailability } from "@/components/onesignal-initializer";
import { currentLauncherSettings, parseVisualSnapshot, readVisualSnapshot, storeVisualSnapshot, subscribeVisualSnapshot, type VisualIdentity } from "@/lib/pwa-identity";
import { getCommercialDestination, getLaunchPhase, getVipWindow, splashTiming, type VipAvailability, type VipState } from "@/lib/splash-launcher";

type LauncherSettings = NonNullable<ReturnType<typeof currentLauncherSettings>>;

const serverConnection = { online: true, epoch: 0 };
let connection = serverConnection;

function getConnection() {
  const online = navigator.onLine;
  if (online !== connection.online) connection = { online, epoch: connection.epoch + 1 };
  return connection;
}

function subscribeToConnection(notify: () => void) {
  function update() {
    getConnection();
    notify();
  }
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  return () => {
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
  };
}

function subscribeToVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

export function PwaLauncher({ firstFrame, tenantDomain }: { firstFrame: VisualIdentity; tenantDomain: string }) {
  const snapshot = useSyncExternalStore(subscribeVisualSnapshot, () => readVisualSnapshot(tenantDomain), () => null);
  const visualIdentity = parseVisualSnapshot(snapshot, tenantDomain, firstFrame);
  const { online, epoch } = useSyncExternalStore(subscribeToConnection, getConnection, () => serverConnection);
  const visible = useSyncExternalStore(subscribeToVisibility, () => document.visibilityState === "visible", () => true);
  const availability = useSyncExternalStore(subscribeVipAvailability, getVipAvailability, (): VipAvailability => "pending");
  const [retry, setRetry] = useState(0);
  const requestKey = epoch + "/" + retry;
  const [loaded, setLoaded] = useState<{ key: string; settings: LauncherSettings | null }>();
  const [sdkExpired, setSdkExpired] = useState<string>();
  const [vip, setVip] = useState<VipState>("idle");
  const [navigationFailed, setNavigationFailed] = useState<string>();
  const activeAttempt = useRef<AbortController | null>(null);
  const hasRedirected = useRef(false);

  // A new connectivity epoch can never reuse the preceding destination.
  const response = online && loaded?.key === requestKey ? loaded : undefined;
  const settings = response?.settings;
  const url = settings ? getCommercialDestination(settings.platformUrl, window.location.origin) : undefined;
  const phase = getLaunchPhase({
    online,
    settings: response ? (settings ? "ready" : "failed") : "loading",
    hasDestination: Boolean(url),
    notificationsEnabled: settings?.notificationsEnabled ?? false,
    vip,
    availability,
    sdkExpired: sdkExpired === requestKey,
  });

  useEffect(() => {
    const { search, hash } = window.location;
    const authCallbackTarget = getRootAdminAuthCallbackTarget(search, hash);
    if (authCallbackTarget && !hasRedirected.current) {
      hasRedirected.current = true;
      window.location.replace(authCallbackTarget + search + hash);
      return;
    }
    if (hasRedirected.current) return;
    if (!online || !navigator.onLine || getConnection().epoch !== epoch) return;
    const controller = new AbortController();
    let cancelled = false;
    const timeout = window.setTimeout(() => controller.abort(), splashTiming.settings);

    async function readSettings() {
      let result: LauncherSettings | null = null;
      try {
        const response = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
        if (response.ok) {
          const payload = await response.json();
          if (!cancelled && !controller.signal.aborted && getConnection().epoch === epoch) {
            result = currentLauncherSettings(payload, tenantDomain);
            if (result) storeVisualSnapshot(tenantDomain, { ...result.identity, tenantDomain });
          }
        }
      } catch {
        // Retrying is safer than navigating to data from the previous connection.
      } finally {
        window.clearTimeout(timeout);
      }
      if (!cancelled) setLoaded({ key: requestKey, settings: result });
    }
    void readSettings();

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [epoch, online, requestKey, tenantDomain]);

  useEffect(() => {
    if (phase !== "sdk" || !visible) return;
    const timer = window.setTimeout(() => {
      if (getVipAvailability() === "pending") setSdkExpired(requestKey);
    }, splashTiming.sdk);
    return () => window.clearTimeout(timer);
  }, [phase, requestKey, visible]);

  const offerWindow = getVipWindow(settings?.redirectDelayMs ?? splashTiming.minOffer);
  useEffect(() => {
    if (phase !== "offer" || !visible) return;
    const timer = window.setTimeout(() => {
      if (!activeAttempt.current) setVip("done");
    }, offerWindow);
    return () => window.clearTimeout(timer);
  }, [offerWindow, phase, requestKey, visible]);

  useEffect(() => () => {
    activeAttempt.current?.abort();
  }, []);

  const openDestination = useCallback(() => {
    if (!url || !navigator.onLine || getConnection().epoch !== epoch || hasRedirected.current || activeAttempt.current) return;
    hasRedirected.current = true;
    try {
      window.location.assign(url);
    } catch {
      // No navigation was started, so an explicit retry remains available.
      hasRedirected.current = false;
      setNavigationFailed(requestKey);
    }
  }, [epoch, requestKey, url]);

  useEffect(() => {
    if (!visible || navigationFailed === requestKey || (phase !== "open" && phase !== "vip-error")) return;
    const timer = window.setTimeout(openDestination, phase === "open" ? 0 : splashTiming.failureNotice);
    return () => window.clearTimeout(timer);
  }, [navigationFailed, openDestination, phase, requestKey, visible]);

  function startVipActivation() {
    if (phase !== "offer" || hasRedirected.current || activeAttempt.current ||
        !navigator.onLine || getConnection().epoch !== epoch) return;
    const attempt = new AbortController();
    activeAttempt.current = attempt;
    setVip("permission");

    void activateVip(attempt.signal, () => {
      if (activeAttempt.current === attempt && !attempt.signal.aborted) setVip("sync");
    }).then((result) => {
      if (activeAttempt.current !== attempt || attempt.signal.aborted) return;
      activeAttempt.current = null;
      setVip(result === "confirmed" ? "done" : "failed");
    });
  }

  function skipVipOffer() {
    if (phase !== "offer" || activeAttempt.current) return;
    dismissVipOffer();
    setVip("done");
  }

  const canRetrySettings = phase === "settings-error" || phase === "destination-error";
  const canOpenManually = Boolean(url) && (phase === "vip-error" || navigationFailed === requestKey);
  const notice = phase === "offline" ? "Sem conexão. Aguardando a internet voltar."
    : canRetrySettings ? "Não foi possível preparar a abertura do site."
    : phase === "permission" ? "Aguardando sua escolha no navegador."
    : phase === "sync" ? "Confirmando a inscrição no Clube VIP…"
    : phase === "vip-error" ? "A inscrição VIP não foi confirmada."
    : canOpenManually ? "A abertura automática não foi concluída."
    : undefined;

  return (
    <NativeSplash
      identity={settings?.identity ?? visualIdentity}
      offline={!online}
      notice={notice}
      busy={!notice || phase === "permission" || phase === "sync"}
      onOpen={canOpenManually ? openDestination : undefined}
      onRetry={canRetrySettings ? () => setRetry((count) => count + 1) : undefined}
    >
      {(phase === "offer" || phase === "permission" || phase === "sync") && (
        <NotificationVipBanner state={phase} onActivate={startVipActivation} onDismiss={skipVipOffer} />
      )}
    </NativeSplash>
  );
}
