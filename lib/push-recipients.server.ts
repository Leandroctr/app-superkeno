import "server-only";
import { collectiveEnabled } from "@/lib/push-dispatch-policy.server";
import { createHash } from "node:crypto";
import { appConfig } from "@/lib/app-config";
import { extractHostname, type AppSettings } from "@/lib/app-settings";
import { normalizeOneSignalId } from "@/lib/request-security";
import type { createSupabaseAdminClient } from "@/lib/supabase/server";

type Database = NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
type Scope = { tenantDomain: string; appId: string; key: string };
const maxRecipients = 10_000;

export async function pushScope(db: Database, settings: AppSettings) {
  const tenantDomain = extractHostname(appConfig.publicUrl);
  const appId = normalizeOneSignalId(settings.oneSignalAppId);
  const key = process.env.ONESIGNAL_REST_API_KEY;
  // getAppSettings can fall back to deployment values. Require independent evidence.
  let tenantMatches = false;
  let appIdMatches = false;
  if (tenantDomain && tenantDomain === settings.tenantDomain) {
    try {
      const { data, error } = await db.from("app_settings").select("tenant_domain, onesignal_app_id")
        .eq("tenant_domain", tenantDomain).single();
      tenantMatches = !error && data?.tenant_domain === tenantDomain;
      appIdMatches = !!appId && appId === normalizeOneSignalId(appConfig.oneSignalAppId) &&
        appId === normalizeOneSignalId(data?.onesignal_app_id);
    } catch {
      // No selection without verified settings.
    }
  }
  const diagnostics = {
    tenantMatches, appIdMatches,
    ...(key ? { keyFingerprint: createHash("sha256").update(key).digest("hex").slice(0, 8) } : {}),
  };
  const scope = tenantMatches && appIdMatches && appId && key?.trim()
    ? { tenantDomain, appId, key } : null;
  return { scope, diagnostics };
}

type Selection = { ids: string[]; reason?: never } | {
  ids?: never;
  reason: "test_missing" | "test_invalid" | "test_ineligible" | "no_recipients" | "selection_incomplete" | "selection_error";
};

export async function selectRecipients(db: Database, scope: Scope, target: "test" | "all"): Promise<Selection> {
  const test = target === "test";
  const configured = process.env.ONESIGNAL_TEST_SUBSCRIPTION_ID;
  const authorized = normalizeOneSignalId(configured);
  if (test && !configured) return { reason: "test_missing" };
  if (test && !authorized) return { reason: "test_invalid" };

  try {
    let query = db.from("push_subscriptions")
      .select("onesignal_id", { count: "exact" })
      .eq("permission_status", "granted")
      .eq("tenant_domain", scope.tenantDomain)
      .eq("onesignal_app_id", scope.appId);
    if (test) query = query.eq("onesignal_id", authorized);
    // A smaller PostgREST page must never silently become the campaign audience.
    const { data, error, count } = await query.limit(test ? 2 : maxRecipients);
    if (error || !data || count == null) return { reason: "selection_error" };
    if (test) {
      if (!authorized || count !== 1 || data.length !== 1 || data[0].onesignal_id !== authorized) {
        return { reason: "test_ineligible" };
      }
      return { ids: [authorized] };
    }
    if (count > maxRecipients || data.length !== count) return { reason: "selection_incomplete" };
    const ids = new Set<string>();
    for (const row of data) {
      const id = normalizeOneSignalId(row.onesignal_id);
      if (id) ids.add(id);
    }
    return ids.size ? { ids: [...ids] } : { reason: "no_recipients" };
  } catch {
    return { reason: "selection_error" };
  }
}

export async function estimatePush(db: Database, settings: AppSettings) {
  const { scope } = await pushScope(db, settings);
  if (!scope) return null;
  const test = await selectRecipients(db, scope, "test");
  return { test: test.ids?.length ?? 0, testConfigured: test.reason !== "test_missing", collective: collectiveEnabled() };
}
