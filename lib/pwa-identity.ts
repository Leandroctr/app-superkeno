import type { AppSettings } from "@/lib/app-settings";
import { fallbackIcons, getPwaIcons, splashLogoUrl } from "@/lib/pwa-icon-assets";

export type VisualIdentity = Pick<AppSettings,
  "appName" | "logoUrl" | "icon192Url" | "icon512Url" | "splashImageUrl" |
  "themeColor" | "backgroundColor" | "splashTitle" | "splashMessage"
>;

const visualKeys = [
  "appName", "logoUrl", "icon192Url", "icon512Url", "splashImageUrl",
  "themeColor", "backgroundColor", "splashTitle", "splashMessage",
] as const satisfies ReadonlyArray<keyof VisualIdentity>;
const snapshotEvent = "white-label-visual-identity";
const maxFieldLength = 4096;

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.length <= maxFieldLength ? value.trim() : fallback;
}

export function publicImageUrl(value: unknown): string {
  const source = text(value);
  if (/[\\\s\u0000-\u001f\u007f]/.test(source)) return "";
  if (source.startsWith("/") && !source.startsWith("//")) return source;
  if (!/^https:\/\//i.test(source)) return "";
  try {
    const url = new URL(source);
    if (url.protocol === "https:" && !url.username && !url.password) return source;
  } catch {
    return "";
  }
  return "";
}

export function identityColor(value: unknown, fallback: string) {
  return /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(text(value)) ? text(value) : fallback;
}

function assetPath(url: string) {
  return url ? new URL(url, "https://assets.invalid").pathname : "";
}

export function resolvePwaIdentity(settings: Partial<VisualIdentity>): VisualIdentity {
  const icon192Url = publicImageUrl(getPwaIcons(settings).icon192) || fallbackIcons.icon192;
  const icon512Url = publicImageUrl(getPwaIcons(settings).icon512) || fallbackIcons.icon512;
  const logo = publicImageUrl(settings.logoUrl);
  const iconPaths = [icon192Url, icon512Url, fallbackIcons.icon192, fallbackIcons.icon512,
    "/icons/icon-192.svg", "/icons/icon-512.svg"].map(assetPath);
  return {
    appName: text(settings.appName) || "Aplicativo",
    logoUrl: logo && !/(?:\/|-)superkeno-icon-512\.png(?:[?#]|$)/i.test(logo) && !iconPaths.includes(assetPath(logo)) ? logo : splashLogoUrl,
    icon192Url,
    icon512Url,
    splashImageUrl: publicImageUrl(settings.splashImageUrl),
    themeColor: identityColor(settings.themeColor, "#ff0000"),
    backgroundColor: identityColor(settings.backgroundColor, "#fbf17e"),
    splashTitle: text(settings.splashTitle),
    splashMessage: text(settings.splashMessage),
  };
}

export function currentLauncherSettings(payload: unknown, tenant: string) {
  if (!tenant || !payload || typeof payload !== "object") return null;
  const { ok, source, settings } = payload as { ok?: unknown; source?: unknown; settings?: Partial<AppSettings> };
  if (ok !== true || source !== "database" || settings?.tenantDomain !== tenant ||
      typeof settings.platformUrl !== "string" || typeof settings.notificationsEnabled !== "boolean" ||
      typeof settings.redirectDelayMs !== "number" || !Number.isFinite(settings.redirectDelayMs)) return null;
  return {
    identity: resolvePwaIdentity(settings),
    platformUrl: settings.platformUrl,
    redirectDelayMs: settings.redirectDelayMs,
    notificationsEnabled: settings.notificationsEnabled,
  };
}

function snapshotKey(tenant: string) {
  return "white-label:visual-identity:v1:" + tenant;
}

export function readVisualSnapshot(tenant: string): string | null {
  try {
    return tenant ? localStorage.getItem(snapshotKey(tenant)) : null;
  } catch {
    return null;
  }
}

export function subscribeVisualSnapshot(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(snapshotEvent, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(snapshotEvent, listener);
  };
}

export function parseVisualSnapshot(raw: string | null, tenant: string, fallback: VisualIdentity): VisualIdentity {
  if (!tenant || !raw || raw.length > 6 * maxFieldLength * visualKeys.length) return fallback;
  try {
    const snapshot = JSON.parse(raw);
    if (snapshot?.tenant !== tenant || !snapshot.identity || typeof snapshot.identity !== "object") return fallback;
    const fields = Object.fromEntries(visualKeys.map((key) => [key, text(snapshot.identity[key], fallback[key])]));
    return resolvePwaIdentity(fields);
  } catch {
    return fallback;
  }
}

export function storeVisualSnapshot(tenant: string, settings: Partial<AppSettings>) {
  if (!tenant || settings.tenantDomain !== tenant) return;
  try {
    const key = snapshotKey(tenant);
    const value = JSON.stringify({ tenant, identity: resolvePwaIdentity(settings) });
    if (localStorage.getItem(key) === value) return;
    localStorage.setItem(key, value);
    window.dispatchEvent(new Event(snapshotEvent));
  } catch {
    // Storage is optional. The bundled identity remains available.
  }
}
