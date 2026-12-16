import { NextResponse } from "next/server";
import { appSettingsToRow, extractHostname, settingsRowToAppSettings } from "@/lib/app-settings";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { appConfig } from "@/lib/app-config";
import { requireTenantAccess } from "@/lib/admin-identity.server";
import {
  getSettingsAuditChangedFields,
  sanitizeSettingsAuditMetadata,
  sanitizeSettingsAuditSnapshot,
} from "@/lib/admin-audit";
import {
  AdminAuditUnavailableError,
  beginAdminAudit,
  completeAdminAudit,
} from "@/lib/admin-audit.server";
import {
  resolveLegacySplashHtmlUrl,
  resolveTenantSettings,
  type SettingsPayload,
} from "@/lib/admin-settings-payload";

export async function POST(request: Request) {
  const currentAdmin = await requireTenantAccess();
  if (!currentAdmin) {
    return NextResponse.json(
      { ok: false, error: "Nao autenticado." },
      { status: 401 },
    );
  }

  const supabase = createSupabaseAdminClient();

  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Supabase nao configurado." },
      { status: 503 },
    );
  }

  let payload: SettingsPayload;

  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Payload invalido." },
      { status: 400 },
    );
  }

  const hostname = extractHostname(appConfig.publicUrl);

  // Bloqueio de seguranca: "localhost" nao e um tenant real. Sem isso,
  // qualquer teste local de salvamento grava uma linha em app_settings no
  // mesmo Supabase compartilhado de producao (ja aconteceu uma vez, ver
  // as regras de autorização por tenant). Testes locais de leitura
  // continuam funcionando normalmente (GET /api/settings nao e afetado).
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Gravacao de settings bloqueada para tenant_domain 'localhost'. " +
          "Configure NEXT_PUBLIC_PUBLIC_URL com um dominio real (ou de staging) para testar o salvamento.",
      },
      { status: 403 },
    );
  }

  const { data: currentRow, error: currentRowError } = await supabase
    .from("app_settings")
    .select("*")
    .eq("tenant_domain", hostname)
    .maybeSingle();

  if (currentRowError) {
    return NextResponse.json(
      { ok: false, error: "Nao foi possivel validar a splash HTML atual." },
      { status: 500 },
    );
  }

  const splashHtmlUrl = resolveLegacySplashHtmlUrl(
    payload,
    currentRow?.splash_html_url,
  );

  if (splashHtmlUrl === null) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Novas URLs de splash HTML estao desativadas. Mantenha a URL legada atual ou remova-a.",
      },
      { status: 400 },
    );
  }

  // tenantDomain from the request body is deliberately ignored. Both write
  // paths use only the tenant resolved from the server-side deployment URL.
  const settings = resolveTenantSettings(
    { ...payload, splashHtmlUrl },
    hostname,
  );
  const beforeSettings = settingsRowToAppSettings(currentRow);
  const changedFields = getSettingsAuditChangedFields(
    beforeSettings,
    settings,
  );
  const auditMetadata = sanitizeSettingsAuditMetadata(changedFields);
  let auditContext;

  try {
    auditContext = await beginAdminAudit({
      actor: currentAdmin,
      action: "settings.updated",
      entityType: "settings",
      entityId: currentRow?.id ?? hostname,
      targetTenantDomain: hostname,
      beforeJson: sanitizeSettingsAuditSnapshot(beforeSettings),
      metadataJson: auditMetadata,
    });
  } catch (error) {
    if (error instanceof AdminAuditUnavailableError) {
      return NextResponse.json(
        { ok: false, error: "Auditoria administrativa indisponivel." },
        { status: 503 },
      );
    }
    throw error;
  }

  const row = appSettingsToRow(settings);
  const query = settings.id
    ? supabase.from("app_settings").update(row).eq("tenant_domain", hostname)
    : supabase
        .from("app_settings")
        .upsert(row, { onConflict: "tenant_domain" });

  const { data, error } = await query.select("*").single();

  if (error || !data) {
    await completeAdminAudit(auditContext, {
      outcome: "failure",
      metadataJson: auditMetadata,
    });
    return NextResponse.json(
      { ok: false, error: "Nao foi possivel salvar as configuracoes." },
      { status: 500 },
    );
  }

  const finalSettings = settingsRowToAppSettings(data);
  await completeAdminAudit(auditContext, {
    outcome: "success",
    entityId: data.id ?? auditContext.entityId,
    afterJson: sanitizeSettingsAuditSnapshot(finalSettings),
    metadataJson: auditMetadata,
  });

  return NextResponse.json({
    ok: true,
    settings: finalSettings,
  });
}
