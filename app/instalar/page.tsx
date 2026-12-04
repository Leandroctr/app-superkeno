import type { Metadata } from "next";
import { PwaInstallPage } from "@/components/pwa-install-page";
import { getAppSettings } from "@/lib/app-settings.server";
import { getFallbackAppSettings, placeholderIcons, type AppSettings } from "@/lib/app-settings";
import { getInstallUrl, type InstallBrand } from "@/lib/pwa-install";
import { fallbackIcons } from "@/lib/pwa-icon-assets";
import { resolvePwaIdentity } from "@/lib/pwa-identity";

export const dynamic = "force-dynamic";

const fallbackIconUrls = new Set([
  placeholderIcons.icon192,
  placeholderIcons.icon512,
  fallbackIcons.icon192,
  fallbackIcons.icon512,
]);

function getInstallBrand(settings: AppSettings): InstallBrand {
  const identity = resolvePwaIdentity(settings);
  return {
    name: settings.appShortName || settings.appName,
    logoUrl: identity.logoUrl,
    iconUrl: [identity.icon512Url, identity.icon192Url].find(
      (url) => url && !fallbackIconUrls.has(url),
    ) ?? fallbackIcons.icon512,
    themeColor: identity.themeColor,
    backgroundColor: identity.backgroundColor,
    installUrl: getInstallUrl(getFallbackAppSettings().publicUrl),
  };
}

export async function generateMetadata(): Promise<Metadata> {
  const { name } = getInstallBrand(await getAppSettings());

  return {
    title: `Instalar ${name}`,
    description: `Instale ${name} pela experiência oficial do navegador.`,
    robots: {
      index: true,
      follow: false,
    },
  };
}

export default async function InstallPage() {
  return <PwaInstallPage brand={getInstallBrand(await getAppSettings())} />;
}
