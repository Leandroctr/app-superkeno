import { PwaLauncher } from "@/components/pwa-launcher";
import { getFallbackAppSettings } from "@/lib/app-settings";
import { resolvePwaIdentity } from "@/lib/pwa-identity";

export default function Home() {
  const settings = getFallbackAppSettings();
  return <PwaLauncher firstFrame={resolvePwaIdentity(settings)} tenantDomain={settings.tenantDomain ?? ""} />;
}
