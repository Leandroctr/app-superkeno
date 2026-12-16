import { NextResponse } from "next/server";
import { appConfig } from "@/lib/app-config";
import { getAppSettings } from "@/lib/app-settings.server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { requireTenantAccess } from "@/lib/admin-identity.server";
import { sanitizePushAuditMetadata } from "@/lib/admin-audit";
import { AdminAuditUnavailableError, beginAdminAudit, completeAdminAudit } from "@/lib/admin-audit.server";
import { logServerInfo, logServerWarn } from "@/lib/logger/server";
import { resolvePushTargetUrl } from "@/lib/push-security";
import { normalizeOneSignalId } from "@/lib/request-security";
import { pushScope, selectRecipients } from "@/lib/push-recipients.server";
import { sendPushMessage } from "@/lib/push-provider.server";

import { collectiveEnabled } from "@/lib/push-dispatch-policy.server";
import { checkDispatch, reserveDispatch, releaseDispatch } from "@/lib/push-dispatch.server";

export const maxDuration = 60;

function authorizedOrigin(request: Request) {
  // Only the configured deployment origin. Never infer authority from forwarded headers.
  if (process.env.VERCEL_ENV !== "production") return false;
  try {
    const url = new URL(appConfig.publicUrl);
    return url.protocol === "https:" && !url.username && !url.password &&
      request.headers.get("origin") === url.origin;
  } catch {
    return false;
  }
}

const fields = new Set(["title", "message", "targetType", "targetUrl", "operationId", "prepare", "confirmation"]);
const invalid = () => NextResponse.json({ ok: false, error: "Dados ou destino inválidos." }, { status: 400 });

export async function POST(request: Request) {
  // Reserve 30s for OneSignal and 15s for persistence and final audit.
  const dispatchDeadline = performance.now() + 15_000;
  const currentAdmin = await requireTenantAccess();
  if (!currentAdmin) return NextResponse.json({ ok: false, error: "Não autenticado." }, { status: 401 });

  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some(field => !fields.has(field))) return invalid();
  const { targetType } = payload;
  const operationId = normalizeOneSignalId(payload.operationId);
  if ((targetType !== "test" && targetType !== "all") || !operationId ||
      typeof payload.title !== "string" || typeof payload.message !== "string" ||
      (payload.targetUrl !== undefined && typeof payload.targetUrl !== "string")) return invalid();
  const prepare = payload.prepare === true;
  if (("prepare" in payload && (!prepare || "confirmation" in payload)) ||
      (targetType === "test" && ("prepare" in payload || "confirmation" in payload))) return invalid();
  const title = payload.title.trim().slice(0, 120);
  const message = payload.message.trim().slice(0, 500);
  if (!title || !message) return invalid();

  if (!authorizedOrigin(request)) {
    logServerWarn("push_send_error", { targetType, reason: "origin_denied" });
    return NextResponse.json({ ok: false, error: "Origem não autorizada." }, { status: 403 });
  }
  if (targetType === "all" && !collectiveEnabled()) {
    logServerWarn("push_send_error", { targetType, reason: "collective_blocked" });
    return NextResponse.json({ ok: false,
      error: "Envio coletivo bloqueado. A liberação exige homologação e reconciliação das pendências.",
    }, { status: 409 });
  }

  const settings = await getAppSettings();
  const db = createSupabaseAdminClient();
  if (!db) return NextResponse.json({ ok: false, error: "Configuração de envio indisponível." }, { status: 503 });
  const { scope, diagnostics } = await pushScope(db, settings);
  const context = { targetType, ...diagnostics };
  if (!scope) {
    logServerWarn("push_send_error", { ...context, reason: "configuration_unavailable" });
    return NextResponse.json({ ok: false, error: "Configuração de envio indisponível." }, { status: 503 });
  }
  const selection = await selectRecipients(db, scope, targetType);
  if (selection.reason) {
    const messages = {
      test_missing: "Aparelho de teste não configurado.",
      test_invalid: "Configuração do aparelho de teste inválida.",
      test_ineligible: "Aparelho de teste não elegível.",
      no_recipients: "Nenhum destinatário elegível.",
      selection_incomplete: "Seleção incompleta. Envio bloqueado.",
      selection_error: "Não foi possível confirmar os destinatários.",
    };
    logServerWarn("push_send_error", { ...context, reason: selection.reason });
    return NextResponse.json({ ok: false, error: messages[selection.reason] },
      { status: selection.reason === "selection_error" ? 503 : 400 });
  }
  const targetUrl = resolvePushTargetUrl(payload.targetUrl?.trim(),
    [settings.platformUrl, settings.publicUrl, "/"], settings.publicUrl);
  const recipientCount = selection.ids.length;
  const content = { operationId, title, message, targetUrl };
  let expectedVersion: string | undefined;
  if (targetType === "all") {
    const check = await checkDispatch(db, scope, currentAdmin.authUserId, content, selection.ids, payload.confirmation, prepare);
    if (check.state === "prepared") {
      return NextResponse.json({ ok: true, confirmation: check.confirmation, targetCount: recipientCount, targetUrl },
        { headers: { "Cache-Control": "no-store" } });
    }
    if (check.state !== "verified") {
      const errors = {
        busy: "Campanha em processamento ou pendente de reconciliação. Confira o histórico.",
        stale: "Confirmação desatualizada. Confira o histórico e revise a campanha.",
        unavailable: "Não foi possível verificar a proteção coletiva. Envio bloqueado.",
      };
      return NextResponse.json({ ok: false, error: errors[check.state] }, { status: check.state === "unavailable" ? 503 : 409 });
    }
    expectedVersion = check.version;
  }
  const auditFields = { targetType, recipientCount };
  const attemptMetadata = sanitizePushAuditMetadata({ ...auditFields, campaignPersisted: false });
  let auditContext;
  try {
    auditContext = await beginAdminAudit({
      actor: currentAdmin, action: "push.sent", entityType: "push_campaign",
      targetTenantDomain: scope.tenantDomain, metadataJson: attemptMetadata,
    });
  } catch (error) {
    if (error instanceof AdminAuditUnavailableError) {
      return NextResponse.json({ ok: false, error: "Auditoria administrativa indisponivel." }, { status: 503 });
    }
    throw error;
  }

  // Atomic reservation across instances. Never dispatch on a conflict or an uncertain insert.
  let reserved = false;
  let duplicate = false;
  try {
    if (targetType === "all") {
      if (expectedVersion !== undefined) {
        const outcome = await reserveDispatch(db, scope, content, recipientCount, expectedVersion);
        reserved = outcome === "reserved";
        duplicate = outcome === "conflict";
      }
    } else {
      const { data, error } = await db.from("push_campaigns").insert({
        id: operationId, title, message, target_url: targetUrl, target_type: targetType,
        status: "created", recipient_count: recipientCount,
        tenant_domain: scope.tenantDomain, onesignal_app_id: scope.appId,
      }).select("id").single();
      reserved = !error && data?.id === operationId;
      duplicate = error?.code === "23505";
    }
  } catch {
    reserved = false;
  }
  if (!reserved) {
    await completeAdminAudit(auditContext, targetType === "all" && !duplicate
      ? { action: "push.partial", outcome: "partial", metadataJson: attemptMetadata }
      : { action: "push.failed", outcome: "failure", metadataJson: attemptMetadata });
    logServerWarn("push_send_error", { ...context, reason: duplicate ? "duplicate_confirmation" : "reservation_failed" });
    return NextResponse.json({ ok: false, error: duplicate
      ? "Confirmação já utilizada, desatualizada ou campanha pendente. Confira o histórico."
      : "Reserva não confirmada. Confira o histórico antes de prosseguir. Nenhuma nova chamada ao provedor." }, { status: duplicate ? 409 : 503 });
  }

  logServerInfo("push_send_started", { ...context, recipientCount });
  const result = await sendPushMessage({
    key: scope.key, appId: scope.appId, ids: selection.ids, operationId, title, message, targetUrl, dispatchDeadline,
  });
  const { state, notificationId } = result;
  const accepted = state === "accepted" || state === "partial";
  const log = state === "accepted" ? logServerInfo : logServerWarn;
  const expired = result.diagnostics.reason === "dispatch_deadline";
  log(expired ? "push_send_error" : "push_send_onesignal_response", { ...context, recipientCount, ...result.diagnostics });

  let campaignPersisted = false;
  try {
    const { data, error } = await db.from("push_campaigns").update({
      status: accepted ? "sent" : state === "unknown" ? "created" : "failed",
      onesignal_notification_id: notificationId,
      error_message: state === "accepted" ? null : JSON.stringify({
        provider: "onesignal", status: result.diagnostics.httpStatus,
        reason: result.diagnostics.reason, category: result.diagnostics.providerErrorCategory,
      }),
      sent_at: accepted ? new Date().toISOString() : null,
    }).eq("id", operationId).eq("tenant_domain", scope.tenantDomain)
      .eq("onesignal_app_id", scope.appId).eq("target_type", targetType).eq("status", "created").select("id").single();
    campaignPersisted = !error && data?.id === operationId;
  } catch {
    campaignPersisted = false;
  }
  if (!campaignPersisted) logServerWarn("push_send_error", { ...context, reason: "persistence_failed" });

  const partial = !campaignPersisted || state === "partial" || state === "unknown";
  const audited = await completeAdminAudit(auditContext, {
    ...(partial ? { action: "push.partial" as const, outcome: "partial" as const }
      : state === "accepted" ? { action: "push.sent" as const, outcome: "success" as const }
        : { action: "push.failed" as const, outcome: "failure" as const }),
    entityId: operationId,
    metadataJson: sanitizePushAuditMetadata({
      ...auditFields, httpStatus: result.diagnostics.httpStatus, campaignPersisted,
      notificationAccepted: state === "unknown" ? undefined : accepted,
    }),
  });
  if (targetType === "all" && state !== "unknown" && campaignPersisted && audited) {
    if (!await releaseDispatch(db, scope, operationId)) {
      logServerWarn("push_send_error", { ...context, reason: "release_unconfirmed" });
      return NextResponse.json({ ok: false, outcome: state, targetCount: recipientCount,
        error: (accepted ? "Mensagem aceita." : "Mensagem não enviada.") +
          " Liberação não confirmada. Confira o histórico e reconcilie antes de outro envio." }, { status: 502 });
    }
  }
  if (expired) {
    return NextResponse.json({ ok: false, error: "Tempo de preparação excedido. Nenhuma chamada ao OneSignal." }, { status: 503 });
  }
  if (state === "unknown" || !campaignPersisted || !audited) {
    const outcome = accepted ? "Mensagem aceita pelo OneSignal." :
      state === "unknown" ? "Resultado indeterminado." : "Mensagem recusada.";
    return NextResponse.json({ ok: false, targetCount: recipientCount, outcome: state,
      error: outcome + " Confira o OneSignal e o histórico antes de qualquer novo envio." }, { status: 502 });
  }
  if (!accepted) {
    return NextResponse.json({ ok: false, targetCount: recipientCount, error: result.diagnostics.reason === "no_recipients"
      ? "Nenhum destinatário elegível no OneSignal. Mensagem não enviada." : "OneSignal recusou o envio." }, { status: 502 });
  }
  return NextResponse.json({ ok: true, outcome: state, targetCount: recipientCount, campaignId: operationId });
}
