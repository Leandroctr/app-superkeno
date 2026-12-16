import { AdminShell } from "@/components/admin-shell";
import { redirect } from "next/navigation";
import { AdminSettingsForm } from "@/components/admin-settings-form";
import { getAppSettings } from "@/lib/app-settings.server";
import { getAdminPageRedirect, requireTenantAccess } from "@/lib/admin-identity.server";

export const dynamic = "force-dynamic";

export default async function AdminSettingsPage() {
  const currentAdmin = await requireTenantAccess();
  if (!currentAdmin) {
    redirect(await getAdminPageRedirect());
  }

  const settings = await getAppSettings();

  return (
    <AdminShell section="settings" title="Configurações" description="Identidade e configurações do PWA.">
      <AdminSettingsForm initialSettings={settings} />
    </AdminShell>
  );
}
