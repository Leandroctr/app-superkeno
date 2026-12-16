import { redirect } from "next/navigation";
import {
  getAdminPendingMfaForTenant,
  hasRequiredAdminMfa,
} from "@/lib/admin-identity.server";
import { createSupabaseSessionClient } from "@/lib/supabase/admin-session";
import { MfaForm } from "./mfa-form";

export const dynamic = "force-dynamic";

export default async function AdminMfaPage() {
  const admin = await getAdminPendingMfaForTenant();
  const sessionClient = await createSupabaseSessionClient();

  if (!admin || !sessionClient) {
    if (sessionClient) {
      await sessionClient.auth.signOut({ scope: "global" });
    }
    redirect("/admin/login?error=1");
  }

  if (await hasRequiredAdminMfa(admin.authUserId)) {
    redirect("/admin");
  }

  const factorsResult = await sessionClient.auth.mfa.listFactors();
  const hasMfaStateError = Boolean(factorsResult.error);
  const verifiedFactors = (factorsResult.data?.totp || []).map((factor) => ({
    id: factor.id,
    friendlyName: factor.friendly_name || null,
  }));

  return (
    <div className="auth-body grid gap-5">
      {hasMfaStateError ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-800">
          Nao foi possivel verificar o MFA. Saia e tente novamente.
        </p>
      ) : verifiedFactors.length > 0 ? (
        <MfaForm mode="challenge" verifiedFactors={verifiedFactors} />
      ) : (
        <MfaForm mode="enrollment" />
      )}

      <form action="/api/admin/logout" method="post">
        <button className="text-sm font-bold text-slate-600" type="submit">
          Sair
        </button>
      </form>
    </div>
  );
}
