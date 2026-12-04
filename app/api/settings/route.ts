import { NextResponse } from "next/server";
import { getFallbackAppSettings, settingsRowToAppSettings, extractHostname } from "@/lib/app-settings";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { appConfig } from "@/lib/app-config";
import { logServerWarn, logServerError } from "@/lib/logger/server";

export const dynamic = "force-dynamic";

const settingsHeaders = { "Cache-Control": "no-store" };

export async function GET() {
  const supabase = createSupabaseAdminClient();
  const hostname = extractHostname(appConfig.publicUrl);
  const startMs = Date.now();

  if (!supabase || !hostname) {
    logServerWarn("api_settings_fallback", { tenantDomain: hostname, reason: "supabase_not_configured", source: "env" });
    return NextResponse.json({
      ok: true,
      source: "env",
      settings: getFallbackAppSettings(),
    }, { headers: settingsHeaders });
  }

  const { data, error } = await supabase
    .from("app_settings")
    .select("*")
    .eq("tenant_domain", hostname)
    .abortSignal(AbortSignal.timeout(4500))
    .maybeSingle();

  const durationMs = Date.now() - startMs;

  if (error || data?.tenant_domain !== hostname) {
    if (error) {
      logServerError("api_settings_error", error, { tenantDomain: hostname, source: "env", durationMs });
    }
    return NextResponse.json({
      ok: true,
      source: "env",
      settings: getFallbackAppSettings(),
    }, { headers: settingsHeaders });
  }

  // Only an explicit database destination is authorized for commercial navigation.
  const settings = { ...settingsRowToAppSettings(data), platformUrl: data.platform_url?.trim() ?? "" };

  return NextResponse.json({
    ok: true,
    source: "database",
    settings,
  }, { headers: settingsHeaders });
}
