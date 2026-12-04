import type { AppSettings } from "@/lib/app-settings";

export const fallbackIcons = {
  favicon: "/icons/superkeno-favicon-32.png",
  icon192: "/icons/superkeno-icon-192.png",
  icon512: "/icons/superkeno-icon-512.png",
};

export const splashLogoUrl = "/pwa/superkeno-splash-logo.png";
export const appleTouchIcon = { url: "/apple-touch-icon.png", sizes: "180x180" };

const publicStorage = "https://myivwdbnpbuooncehwds.supabase.co/storage/v1/object/public/app-assets";
const previousIcons = {
  favicon: `${publicStorage}/favicon/1783113852524-dccfb69b-f602-4fcf-9f93-3b00ad91f335-favicon_32x32-2-.png`,
  icon192: `${publicStorage}/icon192/1783113855923-edab0543-9814-4bf6-a312-e0d32617c698-192.png`,
  icon512: `${publicStorage}/icon512/1783113858996-09b630b7-8e42-4c2e-9a68-1e90113660a3-512.png`,
};

type PwaIconSettings = Partial<Pick<AppSettings, "faviconUrl" | "icon192Url" | "icon512Url">>;

function currentIcon(configured: string | undefined, previous: string, fallback: string, placeholder?: string) {
  return configured && configured !== previous && configured !== placeholder ? configured : fallback;
}

export function getPwaIcons(settings: PwaIconSettings) {
  // Keep the stored values available to the panel and honor any later asset upload.
  return {
    favicon: currentIcon(settings.faviconUrl, previousIcons.favicon, fallbackIcons.favicon),
    icon192: currentIcon(settings.icon192Url, previousIcons.icon192, fallbackIcons.icon192, "/icons/icon-192.svg"),
    icon512: currentIcon(settings.icon512Url, previousIcons.icon512, fallbackIcons.icon512, "/icons/icon-512.svg"),
  };
}
