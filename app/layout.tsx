import type { Metadata, Viewport } from "next";
import "./globals.css";
import { OneSignalInitializer } from "@/components/onesignal-initializer";
import { ServiceWorkerRegister } from "@/components/service-worker-register";
import { getFallbackAppSettings } from "@/lib/app-settings";
import { appleTouchIcon, fallbackIcons } from "@/lib/pwa-icon-assets";

export function generateMetadata(): Metadata {
  const settings = getFallbackAppSettings();

  return {
    title: settings.appName,
    description: settings.appDescription,
    applicationName: settings.appName,
    manifest: "/manifest.webmanifest",
    metadataBase: URL.canParse(settings.publicUrl) ? new URL(settings.publicUrl) : undefined,
    icons: {
      icon: settings.faviconUrl || fallbackIcons.favicon,
      apple: appleTouchIcon,
    },
    appleWebApp: {
      capable: true,
      statusBarStyle: "black-translucent",
      title: settings.appShortName,
    },
  };
}

export function generateViewport(): Viewport {
  const settings = getFallbackAppSettings();

  return {
    themeColor: settings.themeColor,
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <body>
        <ServiceWorkerRegister />
        <OneSignalInitializer />
        {children}
      </body>
    </html>
  );
}
