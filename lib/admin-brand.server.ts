import "server-only";

import { cache } from "react";
import { appConfig } from "@/lib/app-config";
import { extractHostname } from "@/lib/app-settings";
import { getAppSettings } from "@/lib/app-settings.server";

function tenantAsset(source: string) {
  if (!source) return null;
  if (/^\/(?:pwa|icons)\/[a-z0-9_-]+\.(?:png|webp|ico)$/i.test(source) || source === "/favicon.ico") return source;

  try {
    const url = new URL(source);
    const storage = new URL(appConfig.supabaseUrl);
    if (url.protocol === "https:" && url.origin === storage.origin &&
        !url.username && !url.password && !url.search && !url.hash &&
        /^\/storage\/v1\/object\/public\/app-assets\/[a-z0-9/_-]+\.(png|jpe?g|webp|ico)$/i.test(url.pathname)) {
      return url.href;
    }
  } catch {
    // A missing or invalid brand asset falls back to the tenant name.
  }
  return null;
}

export const getAdminBrand = cache(async () => {
  const settings = await getAppSettings();
  const domain = extractHostname(appConfig.publicUrl);
  const matchesTenant = Boolean(domain && settings.tenantDomain === domain);
  const configuredColor = matchesTenant ? settings.themeColor : "";
  const color = /^#[0-9a-f]{6}$/i.test(configuredColor) ? configuredColor : "#35423B";
  const [red, green, blue] = [1, 3, 5].map(offset => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722;
  return {
    domain,
    color,
    foreground: luminance > 0.179 ? "#000" : "#fff",
    name: matchesTenant ? settings.appName : appConfig.name,
    logo: matchesTenant ? tenantAsset(settings.logoUrl) : null,
    favicon: matchesTenant ? tenantAsset(settings.faviconUrl) : null,
    icon192: matchesTenant ? tenantAsset(settings.icon192Url) : null,
    icon512: matchesTenant ? tenantAsset(settings.icon512Url) : null,
    splashImage: matchesTenant ? tenantAsset(settings.splashImageUrl) : null,
    splashConfigured: matchesTenant && Boolean(settings.splashHtmlUrl),

  };
});
