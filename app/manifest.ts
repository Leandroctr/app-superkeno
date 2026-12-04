import type { MetadataRoute } from "next";
import { getAppSettings } from "@/lib/app-settings.server";
import { identityColor, publicImageUrl } from "@/lib/pwa-identity";
import { fallbackIcons, getPwaIcons } from "@/lib/pwa-icon-assets";

export const dynamic = "force-dynamic";

function getMimeType(url: string): string | undefined {
  const path = url.split(/[?#]/, 1)[0].toLowerCase();
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".webp")) return "image/webp";
  if (/\.jpe?g$/.test(path)) return "image/jpeg";
  if (path.endsWith(".svg")) return "image/svg+xml";
}

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const settings = await getAppSettings();

  const icon192Src = publicImageUrl(getPwaIcons(settings).icon192) || fallbackIcons.icon192;
  const icon512Src = publicImageUrl(getPwaIcons(settings).icon512) || fallbackIcons.icon512;

  return {
    name: settings.appName,
    short_name: settings.appShortName,
    description: settings.appDescription,
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: identityColor(settings.backgroundColor, "#f6f7fb"),
    theme_color: identityColor(settings.themeColor, "#101828"),
    icons: [
      {
        src: icon192Src,
        sizes: "192x192",
        type: getMimeType(icon192Src),
        purpose: "any",
      },
      {
        src: icon512Src,
        sizes: "512x512",
        type: getMimeType(icon512Src),
        purpose: "any",
      },
    ],
  };
}
