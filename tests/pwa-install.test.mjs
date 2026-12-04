import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import sharp from "sharp";
import { completeVipActivation, getCommercialDestination, getLaunchPhase, getVipWindow } from "../lib/splash-launcher.ts";
import { fallbackIcons } from "../lib/pwa-icon-assets.ts";
import {
  detectInstallPlatform,
  getInstallUrl,
  getReadableTextColor,
  isIosSafari,
  isStandaloneMode,
} from "../lib/pwa-install.ts";

const installPageSource = readFileSync("app/instalar/page.tsx", "utf8");
const installComponentSource = readFileSync("components/pwa-install-page.tsx", "utf8");
const rootSource = readFileSync("app/page.tsx", "utf8");
const homeSource = readFileSync("components/pwa-launcher.tsx", "utf8");
const layoutSource = readFileSync("app/layout.tsx", "utf8");
const adminFormSource = readFileSync("components/admin-settings-form.tsx", "utf8");
const splashSource = readFileSync("components/native-splash.tsx", "utf8");
const splashStyles = readFileSync("components/native-splash.module.css", "utf8");
const manifestSource = readFileSync("app/manifest.ts", "utf8");
const serviceWorkerSource = readFileSync("public/sw.js", "utf8");
const notificationBannerSource = readFileSync("components/notification-vip-banner.tsx", "utf8");
const oneSignalInitializerSource = readFileSync("components/onesignal-initializer.tsx", "utf8");

function launchPhase(overrides = {}) {
  return getLaunchPhase({
    online: true,
    settings: "ready",
    hasDestination: true,
    notificationsEnabled: true,
    vip: "idle",
    availability: "eligible",
    sdkExpired: false,
    ...overrides,
  });
}

test("the launcher opens immediately for a user without a VIP decision to make", () => {
  assert.equal(launchPhase({ notificationsEnabled: false, availability: "pending" }), "open");
  assert.equal(launchPhase({ availability: "bypass" }), "open");
  assert.equal(launchPhase({ vip: "done" }), "open");
  assert.equal(launchPhase({ settings: "loading" }), "loading");
  assert.equal(launchPhase({ settings: "failed" }), "settings-error");
  assert.equal(launchPhase({ hasDestination: false }), "destination-error");
  assert.equal(launchPhase({ online: false, vip: "sync" }), "offline");
});

test("SDK readiness gets its own budget and the offer has a bounded visible window", () => {
  assert.equal(launchPhase({ availability: "pending" }), "sdk");
  assert.equal(launchPhase({ availability: "eligible" }), "offer");
  assert.equal(launchPhase({ availability: "pending", sdkExpired: true }), "open");
  assert.equal(launchPhase({ availability: "eligible", sdkExpired: true }), "open");
  assert.equal(getVipWindow(0), 4000);
  assert.equal(getVipWindow(8000), 8000);
  assert.equal(getVipWindow(Infinity), 4000);
  assert.equal(getVipWindow(60000), 20000);
});

test("a user-initiated VIP attempt owns the decision until the permission and sync finish", () => {
  for (const stage of ["permission", "sync"]) {
    assert.equal(launchPhase({ availability: "bypass", sdkExpired: true, vip: stage }), stage);
  }
  assert.equal(launchPhase({ vip: "failed" }), "vip-error");
  assert.equal(launchPhase({ vip: "done" }), "open");
});

test("the commercial destination requires an external HTTPS origin without credentials", () => {
  const origin = "https://pwa.example.test";
  for (const url of ["#", "/instalar", "javascript:alert(1)", "http://destino.example.test", "https://x:y@destino.example.test", origin + "/other"]) {
    assert.equal(getCommercialDestination(url, origin), undefined);
  }
  assert.equal(getCommercialDestination(" https://destino.example.test ", origin), "https://destino.example.test/");
});

function deferred() {
  let finish;
  const promise = new Promise(resolve => { finish = resolve; });
  return { promise, finish: value => finish(value) };
}

function fakeVip() {
  const permission = deferred(), send = deferred();
  const changes = new Set();
  const synced = [];
  const stage = [];
  let id = null;
  return {
    permission, send, stage, synced, changes,
    change(value) {
      id = value;
      for (const notify of changes) notify();
    },
    adapter: {
      requestPermission: () => permission.promise,
      activeSubscription: () => id,
      subscribe: notify => { changes.add(notify); return () => changes.delete(notify); },
      synchronize: id => { synced.push(id); return send.promise; },
    },
    onSync: () => stage.push("sync"),
  };
}

const advance = () => new Promise(resolve => setImmediate(resolve));

test("an early SDK event does not finish a prompt or count as backend confirmation", async () => {
  const f = fakeVip(), abort = new AbortController();
  const result = completeVipActivation(f.adapter, abort.signal, f.onSync);
  f.change("active");
  await advance();
  assert.deepEqual(f.stage, []);
  assert.deepEqual(f.synced, []);
  f.permission.finish(true);
  await advance();
  assert.deepEqual(f.stage, ["sync"]);
  assert.deepEqual(f.synced, ["active"]);
  f.change("active");
  f.send.finish(true);
  assert.equal(await result, "confirmed");
  assert.deepEqual(f.synced, ["active"]);
  assert.equal(f.changes.size, 0);
});

test("out-of-order, negative and aborted synchronization do not confirm the attempt", async () => {
  for (const mode of ["other-id", "failure", "abort"]) {
    const f = fakeVip(), abort = new AbortController();
    const result = completeVipActivation(f.adapter, abort.signal, f.onSync);
    f.permission.finish(true);
    await advance();
    assert.deepEqual(f.synced, []);
    f.change("initial");
    await advance();
    if (mode === "other-id") f.change("different");
    if (mode === "abort") abort.abort();
    f.send.finish(mode !== "failure");
    assert.equal(await result, mode === "abort" ? "cancelled" : "failed");
    assert.equal(f.changes.size, 0);
  }
});

test("permission cancellation or timeout cannot trigger a late confirmation", async () => {
  for (const mode of ["dismissed", "permission-timeout", "sync-timeout"]) {
    const f = fakeVip(), abort = new AbortController();
    const result = completeVipActivation(f.adapter, abort.signal, f.onSync, { permission: 20, synchronization: 20 });
    if (mode === "dismissed") f.permission.finish(false);
    if (mode === "sync-timeout") f.permission.finish(true);
    assert.equal(await result, mode === "dismissed" ? "cancelled" : "failed");
    f.permission.finish(true);
    f.change("late");
    await advance();
    assert.deepEqual(f.synced, []);
    assert.equal(f.changes.size, 0);
  }
});

test("the offline launcher revalidates the destination after reconnection", () => {
  assert.match(homeSource, /window\.addEventListener\("online", update\)/);
  assert.match(homeSource, /window\.addEventListener\("offline", update\)/);
  assert.match(homeSource, /loaded\?\.key === requestKey/);
  assert.match(homeSource, /if \(!online \|\| !navigator\.onLine \|\| getConnection\(\)\.epoch !== epoch\) return;[\s\S]*fetch\("\/api\/settings"[\s\S]*\}, \[epoch, online, requestKey, tenantDomain\]\)/);
  assert.match(homeSource, /!navigator\.onLine \|\| getConnection\(\)\.epoch !== epoch \|\| hasRedirected\.current/);
});

test("the splash uses the original transparent logo and its exact offline cache URL", async () => {
  const file = "public/pwa/superkeno-splash-logo.png";
  const logo = await sharp(file).metadata();
  assert.equal(logo.format, "png");
  assert.equal(logo.hasAlpha, true);
  assert.ok(logo.width > 0 && logo.height > 0);
  const { min, max } = (await sharp(file).stats()).channels.at(-1);
  assert.equal(min, 0);
  assert.ok(max > 0);
  assert.match(splashSource, /offline \? splashLogoUrl : resolvePwaIdentity\(identity\)\.logoUrl/);
  assert.match(splashSource, /overrideSrc=\{source === splashLogoUrl \|\| isContingency \|\| isBundledMark \? source : undefined\}/);
  assert.match(serviceWorkerSource, /const SPLASH_LOGO_URL = "\/pwa\/superkeno-splash-logo\.png"/);
});

test("a failed premium logo falls back to the exact icon URL and the bundled mark", () => {
  assert.equal(fallbackIcons.icon512, "/icons/superkeno-icon-512.png");
  assert.match(splashSource, /const isContingency = source === fallbackIcons\.icon512/);
  assert.match(splashSource, /const nextSource = isContingency \? bundledSplashMark :\s+source === splashLogoUrl \? fallbackIcons\.icon512 : splashLogoUrl/);
  assert.match(splashSource, /onError=\{isBundledMark \? undefined/);
  assert.match(splashSource, /setSource\(\(current\) => current === source \? nextSource : current\)/);
});

test("Safari instructions use the four approved steps and the direct Share alternative", () => {
  const steps = installComponentSource.match(/ios: \{[\s\S]*?steps: \[([\s\S]*?)\n\s*\],/)?.[1] ?? "";
  const lines = [...steps.matchAll(/\["([^"]+)", "([^"]+)", "([^"]+)"\]/g)].map((match) => match.slice(1));
  assert.deepEqual(lines, [
    ["safari", "Abra esta página no Safari.", "Mantenha esta página aberta no Safari do iPhone."],
    ["safariMenu", "Abra o menu do Safari.", "Toque nos três risquinhos ao lado do endereço da página."],
    ["share", "Toque em Compartilhar.", "No menu que abrir, selecione a opção Compartilhar."],
    ["add", "Adicionar à Tela de Início.", "Role a tela para baixo e toque em “Adicionar à Tela de Início”. Ative “Abrir como App da Web”, se aparecer, e toque em Adicionar."],
  ]);
  assert.ok(installComponentSource.includes("Se o botão Compartilhar já estiver visível, vá diretamente ao passo 3."));
  assert.match(installComponentSource, /icon === "safariMenu"/);
});

test("the Android guide preserves the three existing steps and icons", () => {
  const steps = installComponentSource.match(/android: \{[\s\S]*?steps: \[([\s\S]*?)\n\s*\],/)?.[1] ?? "";
  const lines = [...steps.matchAll(/\["([^"]+)", "([^"]+)", "([^"]+)"\]/g)].map((match) => match.slice(1));
  assert.deepEqual(lines, [
    ["menu", "Abra o menu do navegador", "Use os três pontos no Chrome ou em outro navegador compatível."],
    ["add", "Escolha a opção de instalação", "Toque em “Instalar aplicativo” ou “Adicionar à tela inicial”."],
    ["check", "Confirme e abra pelo ícone", "Encontre o aplicativo na sua tela inicial."],
  ]);
  assert.match(installComponentSource, /menu: "M12 5h\.01M12 12h\.01M12 19h\.01"/);
});

test("platform detection covers Android, iOS including iPad desktop mode, and desktop", () => {
  assert.equal(detectInstallPlatform("Mozilla/5.0 (Linux; Android 15) Chrome/140"), "android");
  assert.equal(detectInstallPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)"), "ios");
  assert.equal(detectInstallPlatform("Mozilla/5.0 (Macintosh)", "MacIntel", 5), "ios");
  assert.equal(detectInstallPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "desktop");
});

test("standalone detection accepts both display-mode and the iOS navigator flag", () => {
  assert.equal(isStandaloneMode(true, false), true);
  assert.equal(isStandaloneMode(false, true), true);
  assert.equal(isStandaloneMode(false, false), false);
});

test("iOS Safari detection excludes other browsers and embedded browsers", () => {
  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0) Version/26.0 Mobile/15E148 Safari/604.1";
  assert.equal(isIosSafari(safari), true);
  assert.equal(isIosSafari(safari.replace("Version/26.0", "CriOS/140.0")), false);
  assert.equal(isIosSafari(`${safari} Instagram 400`), false);
});

test("the manual install address uses the configured PWA origin and dedicated route", () => {
  assert.equal(getInstallUrl("https://pwa.example.com/landing?campaign=a"), "https://pwa.example.com/instalar");
  assert.equal(getInstallUrl("http://localhost:3000/"), "http://localhost:3000/instalar");
  assert.equal(getInstallUrl("ftp://example.com/"), undefined);
  assert.equal(getInstallUrl(""), undefined);
});

test("brand button text keeps readable contrast for light and dark colors", () => {
  assert.equal(getReadableTextColor("#ffffff"), "#111827");
  assert.equal(getReadableTextColor("#000000"), "#ffffff");
  assert.equal(getReadableTextColor("#fff"), "#111827");
  assert.equal(getReadableTextColor("not-a-color"), "#ffffff");
});

test("the dedicated install route is isolated from the public launcher redirect", () => {
  assert.match(installPageSource, /PwaInstallPage/);
  assert.doesNotMatch(installPageSource, /NEXT_PUBLIC_PLATFORM_URL|window\.location|redirectToPlatform|activateVip/);
  assert.equal((homeSource.match(/window\.location\.assign\(/g) ?? []).length, 1);
  assert.match(homeSource, /hasRedirected\.current = true;\s+try \{\s+window\.location\.assign\(url\)/);
  assert.match(homeSource, /setTimeout\(openDestination, phase === "open" \? 0 : splashTiming\.failureNotice\)/);
  assert.doesNotMatch(homeSource, /animationend|onAnimationEnd|transitionend/);
});

test("the launcher renders native splash and leaves historical HTML inert", () => {
  assert.match(rootSource, /<PwaLauncher firstFrame=\{resolvePwaIdentity\(settings\)\}/);
  assert.doesNotMatch(rootSource + layoutSource, /app-settings\.server|await\s+getAppSettings/);
  assert.match(homeSource, /<NativeSplash\b/);
  assert.doesNotMatch(homeSource + splashSource, /splashHtmlUrl|<iframe|srcDoc|dangerouslySetInnerHTML|\bBlob\b/);
  assert.doesNotMatch(adminFormSource, /href=\{settings\.splashHtmlUrl\}|continua ativa|Splash HTML ativa/);
  assert.match(adminFormSource, /Registro histórico inerte/);
});

test("the VIP offer follows actual visibility and is opened only by a voluntary click", () => {
  assert.doesNotMatch(layoutSource, /NotificationVipBanner/);
  assert.match(homeSource, /if \(phase !== "offer" \|\| !visible\) return/);
  assert.match(homeSource, /activeAttempt\.current !== attempt \|\| attempt\.signal\.aborted/);
  assert.match(notificationBannerSource, /onClick=\{onActivate\}/);
  assert.doesNotMatch(homeSource, /push-sync-settled/);
  assert.match(oneSignalInitializerSource, /Notification\.permission === "granted"\) \{\s+await OneSignal\.User\.PushSubscription\.optIn\(\)/);
  assert.match(oneSignalInitializerSource, /return OneSignal\.Notifications\.requestPermission\(\)/);
});

test("the splash is a visual transition with accessible messaging and reduced motion", () => {
  assert.match(splashSource, /publicImageUrl\(identity\.splashImageUrl\)/);
  assert.match(splashSource, /<SplashMark[^>]+logo=\{logo\}/);
  assert.match(splashSource, /role=\{preview \? undefined : "status"\}/);
  assert.match(splashSource, /onOpen && <button[^>]+>Abrir agora</);
  assert.doesNotMatch(splashSource + homeSource, />Suporte<|<details|<canvas|<video/);
  assert.doesNotMatch(splashStyles.match(/\.mark\s*\{[^}]+\}/)?.[0] ?? "", /background|border|shadow/);
  assert.match(splashStyles, /\.primary:focus-visible/);
  assert.match(splashStyles, /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*animation: none/);
});

test("the administrative preview shares the presentation with the current form and no operational callbacks", () => {
  assert.match(adminFormSource, /<NativeSplash identity=\{settings\} preview \/>/);
  assert.doesNotMatch(splashSource, /activateVip|OneSignal|fetch\(|location\.assign|useEffect/);
  assert.match(adminFormSource, /setSettings\(result\.settings\);\s+storeVisualSnapshot\(settings\.tenantDomain \?\? "", result\.settings\)/);
  assert.match(oneSignalInitializerSource, /pathname === "\/admin" \|\| pathname\?\.startsWith\("\/admin\/"\)/);
});

test("installation is requested only from the explicit user action", () => {
  assert.match(installComponentSource, /addEventListener\("beforeinstallprompt"/);
  assert.match(installComponentSource, /event\.preventDefault\(\)/);
  assert.match(installComponentSource, /onClick=\{requestInstall\}/);
  assert.match(installComponentSource, /await installPrompt\.prompt\(\)/);
  assert.match(installComponentSource, /await installPrompt\.userChoice/);
  assert.match(installComponentSource, /addEventListener\("appinstalled"/);
});

test("standalone and no-prompt states have explicit safe fallbacks", () => {
  assert.match(installComponentSource, /display-mode: standalone/);
  assert.match(installComponentSource, /Abrir aplicativo/);
  assert.match(installComponentSource, /Ver como instalar/);
  assert.match(installComponentSource, /Copie este endereço e cole no Safari/);
  assert.match(installComponentSource, /Adicionar à Tela de Início/);
});

test("the installation center uses the supplied signature and a separate square app icon", () => {
  assert.doesNotMatch(installComponentSource, /bigpix|apkbig|placeholder/i);
  assert.doesNotMatch(installPageSource, /megabingo7|bigpix|installBrandByDomain/i);
  assert.match(installPageSource, /name: settings[.]appShortName/);
  assert.match(installPageSource, /themeColor: identity[.]themeColor/);
  assert.match(installPageSource, /backgroundColor: identity[.]backgroundColor/);
  const images = installComponentSource.match(/<Image\b[^>]*>/g) ?? [];
  assert.equal(images.length, 2);
  assert.match(images[0], /src=\{brand\.logoUrl\}/);
  assert.match(images[1], /height=\{48\} width=\{48\} src=\{brand\.iconUrl\}/);
});

test("manifest, service worker and OneSignal integration invariants remain intact", () => {
  assert.match(oneSignalInitializerSource, /serviceWorkerParam: \{ scope: "\/onesignal\/" \}/);
  assert.match(oneSignalInitializerSource, /serviceWorkerOverrideForTypical: true/);
  assert.match(oneSignalInitializerSource, /serviceWorkerPath: "OneSignalSDKWorker\.js"/);
  assert.match(manifestSource, /start_url: "\/"/);
  assert.match(manifestSource, /display: "standalone"/);
  assert.match(manifestSource, /src: icon512Src,\s*sizes: "512x512",\s*type: getMimeType\(icon512Src\),\s*purpose: "any"/);
  assert.match(serviceWorkerSource, /const CACHE_NAME = "[a-z0-9-]+-offline-v5"/);
  assert.match(serviceWorkerSource, /const V4_CACHE_NAME = "[a-z0-9-]+-offline-v4"/);
  assert.match(serviceWorkerSource, /const PREVIOUS_CACHE_NAME = "[a-z0-9-]+"/);
  assert.match(serviceWorkerSource, /const LEGACY_CACHE_NAME = "[a-z0-9-]+"/);
  assert.match(serviceWorkerSource, /const OFFLINE_FALLBACK_URL = "\/pwa-offline-v5"/);
  assert.match(serviceWorkerSource, /const MANIFEST_URL = "\/manifest\.webmanifest"/);
});
