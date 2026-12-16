"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import OneSignal from "react-onesignal";
import { getRootAdminAuthCallbackTarget } from "@/lib/admin-invite";
import { completeVipActivation, splashTiming, type VipAvailability } from "@/lib/splash-launcher";

declare global {
  interface Window {
    __ONESIGNAL_INITED__?: boolean;
  }
}

const isDevelopment = process.env.NODE_ENV !== "production";
const dismissKey = "vipBannerDismissedUntil";
const sdkListeners = new Set<() => void>();
const sends = new Map<string, Promise<boolean>>();
let sdkStatus: "pending" | "ready" | "unavailable" = "pending";
let pendingPermission: Promise<boolean> | undefined;

function debugLog(message: string) {
  if (isDevelopment) console.log("[OS]", message);
}

function debugWarn(message: string) {
  if (isDevelopment) console.warn("[OS]", message);
}

function debugError(message: string, error: unknown) {
  if (!isDevelopment) return;
  const name = error instanceof Error ? error.name : "UnknownError";
  const errorName = /^[a-zA-Z0-9._:-]{1,64}$/.test(name) ? name : "UnknownError";
  console.error("[OS]", message, { errorName });
}

function emitAvailability() {
  for (const notify of sdkListeners) notify();
}

export function subscribeVipAvailability(notify: () => void) {
  sdkListeners.add(notify);
  window.addEventListener("storage", notify);
  return () => {
    sdkListeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}

function activeSubscription() {
  if (sdkStatus !== "ready" || typeof Notification === "undefined" || Notification.permission !== "granted") {
    return null;
  }
  const subscription = OneSignal.User.PushSubscription;
  return (subscription.optedIn && subscription.id) || null;
}

export function getVipAvailability(): VipAvailability {
  if (typeof Notification === "undefined" || Notification.permission === "denied" ||
      sdkStatus === "unavailable" || activeSubscription()) {
    return "bypass";
  }
  try {
    if (Date.now() < Number(window.localStorage.getItem(dismissKey))) return "bypass";
  } catch {
    // The invitation still works when the browser denies access to storage.
  }
  if (pendingPermission) return "bypass";
  // An opted-in browser can still be restoring its subscription ID.
  if (sdkStatus === "ready" && OneSignal.User.PushSubscription.optedIn) return "pending";
  return sdkStatus === "ready" ? "eligible" : "pending";
}

export function dismissVipOffer() {
  try {
    window.localStorage.setItem(dismissKey, String(Date.now() + 24 * 60 * 60 * 1000));
  } catch {
    // The launcher also records the choice for the current opening.
  }
  emitAvailability();
}

export function requestPushSubscription() {
  if (pendingPermission) return Promise.resolve(false);
  if (sdkStatus !== "ready" || !navigator.onLine || typeof Notification === "undefined" ||
      Notification.permission === "denied") return Promise.resolve(false);

  async function request() {
    if (Notification.permission === "granted") {
      await OneSignal.User.PushSubscription.optIn();
      return true;
    }
    return OneSignal.Notifications.requestPermission();
  }

  pendingPermission = request().finally(() => {
    pendingPermission = undefined;
    emitAvailability();
  });
  return pendingPermission;
}

async function sendSubscription(id: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), splashTiming.synchronization);
  try {
    const response = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      signal: controller.signal,
      body: JSON.stringify({
        onesignalId: id,
        permissionStatus: Notification.permission,
        userAgent: navigator.userAgent,
        deviceType: "web",
      }),
    });
    return response.ok;
  } catch (error) {
    debugError("Falha ao sincronizar inscrição.", error);
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

function synchronize(id: string) {
  const current = sends.get(id);
  if (current) return current;
  const next = sendSubscription(id).finally(() => sends.delete(id));
  sends.set(id, next);
  return next;
}

export function activateVip(signal: AbortSignal, onSynchronization: () => void) {
  return completeVipActivation({
    requestPermission: requestPushSubscription,
    activeSubscription,
    subscribe: subscribeVipAvailability,
    synchronize,
  }, signal, onSynchronization);
}

export function OneSignalInitializer() {
  const pathname = usePathname();

  useEffect(() => {
    if (pathname === "/admin" || pathname?.startsWith("/admin/")) return;

    function initialize() {
      const { pathname, search, hash } = window.location;
      if (pathname === "/" && getRootAdminAuthCallbackTarget(search, hash)) return;
      if (!navigator.onLine || window.__ONESIGNAL_INITED__) return;
      window.__ONESIGNAL_INITED__ = true;
      const appId = process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID;

      function unavailable(error?: unknown) {
        sdkStatus = "unavailable";
        emitAvailability();
        if (error) debugError("Inicialização indisponível.", error);
      }

      if (!appId) {
        debugWarn("OneSignal sem App ID configurado.");
        unavailable();
        return;
      }

      void OneSignal.init({
        appId,
        autoResubscribe: true,
        serviceWorkerOverrideForTypical: true,
        serviceWorkerParam: { scope: "/onesignal/" },
        serviceWorkerPath: "OneSignalSDKWorker.js",
      }).then(() => {
        sdkStatus = "ready";
        debugLog("SDK pronto.");
        function subscriptionChanged() {
          const id = activeSubscription();
          if (id) void synchronize(id);
          emitAvailability();
        }
        OneSignal.User.PushSubscription.addEventListener("change", subscriptionChanged);
        OneSignal.Notifications.addEventListener("permissionChange", emitAvailability);
        subscriptionChanged();
      }).catch(unavailable);
    }

    initialize();
    window.addEventListener("online", initialize);
    return () => window.removeEventListener("online", initialize);
  }, [pathname]);

  return null;
}
