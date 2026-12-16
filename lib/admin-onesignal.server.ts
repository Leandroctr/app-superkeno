import "server-only";

import { createHash } from "node:crypto";
import { logServerInfo, logServerWarn } from "@/lib/logger/server";
import { normalizeOneSignalId } from "@/lib/request-security";

const apiOrigin = "https://api.onesignal.com";
const dayMs = 86_400_000;
const refreshMs = 5 * 60_000;
const timeoutMs = 3000;
const maxErrorBodyBytes = 2048;
const cache = new Map<string, { expires: number; value: Promise<unknown> }>();

type Scope = { appId: string; origin: string; key: string; keyFingerprint: string; cacheKey: string };
type ProviderErrorCategory = "invalid_key" | "app_permission" | "other";
type Timed = { updatedAt: number };
type Stock = Timed & { active: number | null };
type Report = Timed & { delivered: number | null; clicks: number | null; ctr: number | null };

export type OneSignalMetricsConfig = {
  tenant: string | undefined;
  publicUrl: string;
  settingsAppId: string;
  deploymentAppId: string;
};

export type OneSignalCampaign = {
  id: string;
  status: string;
  created_at: string;
  onesignal_app_id: string | null;
  onesignal_notification_id: string | null;
};

function origin(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.origin : null;
  } catch {
    return null;
  }
}

function getScope(config: OneSignalMetricsConfig): Scope | null {
  const key = process.env.ONESIGNAL_REST_API_KEY;
  const keyHash = key ? createHash("sha256").update(key).digest("hex") : "";
  const keyFingerprint = keyHash.slice(0, 8);
  const flagEnabled = process.env.ONESIGNAL_ADMIN_METRICS_ENABLED === "true";
  const appId = normalizeOneSignalId(config.settingsAppId);
  const publicOrigin = origin(config.publicUrl);
  const appIdMatches = !!appId && appId === normalizeOneSignalId(config.deploymentAppId);
  const tenantMatches = !!publicOrigin && new URL(publicOrigin).hostname === config.tenant;
  if (!flagEnabled || !key || !appId || !appIdMatches || !publicOrigin || !tenantMatches) {
    logServerInfo("admin_onesignal_metrics_scope", {
      flagEnabled, credentialPresent: !!key, originValid: !!publicOrigin, appIdMatches, tenantMatches,
      ...(key ? { keyFingerprint } : {}),
      reason: !flagEnabled ? "flag_disabled" : !key ? "credential_missing" :
        !appId ? "settings_app_id_invalid" : !appIdMatches ? "deployment_app_id_mismatch" :
        !publicOrigin ? "public_origin_invalid" : "tenant_mismatch",
    });
    return null;
  }

  return { appId, origin: publicOrigin, key, keyFingerprint, cacheKey: `${publicOrigin}:${appId}:${keyHash}` };
}

function aggregateCount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function categorizeProviderError(response: Response): Promise<ProviderErrorCategory> {
  const reader = response.body?.getReader();
  if (!reader) return "other";

  const decoder = new TextDecoder();
  let remaining = maxErrorBodyBytes;
  let prefix = "";
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, remaining);
      prefix += decoder.decode(chunk, { stream: true });
      remaining -= chunk.byteLength;
    }
  } catch {
    return "other";
  } finally {
    void reader.cancel().catch(() => {});
  }

  if (/permission/i.test(prefix)) return "app_permission";
  if (/valid API key|authorization/i.test(prefix)) return "invalid_key";
  return "other";
}

// Diagnostic labels only. Unknown names do not invalidate the Push total.
const mobilePlatforms = new Set(["android", "ios", "huawei", "amazon", "AndroidPush", "iOSPush", "HuaweiPush", "AmazonPush"]);
const diagnosticPlatforms = new Set([
  "web", "chrome", "firefox", "safari", "edge", "chrome_web", "firefox_web", "safari_web",
  "web_push", "webpush", "chrome_web_push", "firefox_web_push", "safari_web_push",
  "ChromePush", "FirefoxPush", "SafariPush", ...mobilePlatforms,
]);

function describePlatforms(value: unknown) {
  const platforms: unknown[] = Array.isArray(value) ? value : [];
  const recognized = new Set<string>();
  let platformStringCount = 0;
  let unknownPlatformCount = 0;
  for (const item of platforms) {
    if (typeof item !== "string") continue;
    platformStringCount++;
    if (diagnosticPlatforms.has(item)) recognized.add(item);
    else unknownPlatformCount++;
  }
  return {
    platformsIsArray: Array.isArray(value),
    platformCount: platforms.length,
    platformStringCount,
    incompatiblePlatformCount: platforms.length - platformStringCount,
    platformIdentifiers: [...recognized].sort(),
    hasLiteralWeb: recognized.has("web"),
    hasMobilePlatform: [...mobilePlatforms].some(name => recognized.has(name)),
    unknownPlatformCount,
  };
}

async function readAggregate<T extends object>(
  scope: Scope,
  endpoint: "app" | "message",
  path: string,
  parse: (value: Record<string, unknown>) => T | string,
) {
  const startedAt = performance.now();
  const signal = AbortSignal.timeout(timeoutMs);
  let httpStatus: number | undefined;
  let phase = "transport";
  let platformDiagnostics: ReturnType<typeof describePlatforms> | undefined;
  function finish(result: T | string, providerErrorCategory?: ProviderErrorCategory): T | null {
    const reason = typeof result === "string" ? result :
      endpoint === "app" && "active" in result && result.active === null
        ? "response_active_count_missing_or_invalid" : "available";
    const metadata = {
      endpoint, flagEnabled: true, credentialPresent: true, originValid: true,
      appIdMatches: true, tenantMatches: true, httpStatus,
      keyFingerprint: scope.keyFingerprint,
      ...(providerErrorCategory ? { providerErrorCategory } : {}),
      ...platformDiagnostics,
      durationMs: Math.round(performance.now() - startedAt),
      timedOut: signal.aborted,
      reason,
    };
    if (reason === "available") logServerInfo("admin_onesignal_metrics_read", metadata);
    else logServerWarn("admin_onesignal_metrics_read", metadata);
    return typeof result === "string" ? null : result;
  }
  try {
    const response = await fetch(new URL(path, apiOrigin), {
      method: "GET",
      headers: { Authorization: `Key ${scope.key}`, "Content-Type": "application/json" },
      cache: "no-store",
      redirect: "error",
      signal,
    });
    httpStatus = response.status;
    if (!response.ok) return finish("http_error", await categorizeProviderError(response));
    phase = "response_json";
    const data: unknown = await response.json();
    phase = "response_contract";
    if (!data || typeof data !== "object" || Array.isArray(data)) return finish("response_not_object");
    const result = parse(data as Record<string, unknown>);
    if (endpoint === "app" && (result === "response_push_platforms_missing_or_invalid" ||
      result === "response_push_platform_element_invalid")) {
      const app = data as { channels?: { push?: { platforms?: unknown } } };
      platformDiagnostics = describePlatforms(app.channels?.push?.platforms);
    }
    return finish(result);
  } catch {
    return finish(signal.aborted ? "timeout" : phase + "_error");
  }
}

function cached<T>(key: string, read: () => Promise<T | null>): Promise<T | null> {
  const now = Date.now();
  const existing = cache.get(key);
  if (existing && existing.expires > now) return existing.value as Promise<T | null>;
  cache.delete(key);
  if (cache.size >= 128) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  const value = read();
  const entry = { expires: now + refreshMs, value };
  cache.set(key, entry);
  void value.then(result => {
    if (!result) entry.expires = Date.now() + 30_000;
  });
  return value;
}

function readPushApp(scope: Scope): Promise<Stock | null> {
  return cached(`${scope.cacheKey}:app`, () => readAggregate(scope, "app", `/apps/${scope.appId}`, app => {
    if (normalizeOneSignalId(app.id) !== scope.appId) return "response_app_id_mismatch";
    const webOrigins = [app.chrome_web_origin, app.safari_site_origin].filter(Boolean);
    if (!webOrigins.length) return "response_web_origin_missing";
    if (webOrigins.some(value => origin(value) !== scope.origin)) return "response_web_origin_mismatch";
    const push = (app.channels as { push?: { enabled?: unknown; platforms?: unknown } } | null)?.push;
    if (!push) return "response_push_channel_missing";
    if (push.enabled !== true) return "response_push_not_enabled";
    if (!Array.isArray(push.platforms) || !push.platforms.length) return "response_push_platforms_missing_or_invalid";
    if (push.platforms.some(platform => typeof platform !== "string" || !platform.trim())) return "response_push_platform_element_invalid";
    return { active: aggregateCount(app.messageable_players), updatedAt: Date.now() };
  }));
}

export async function getOneSignalStock(config: OneSignalMetricsConfig) {
  const scope = getScope(config);
  const stock = scope && await readPushApp(scope);
  return stock?.active == null ? null : { active: stock.active, updatedAt: stock.updatedAt };
}

export async function getOneSignalCampaignReports(config: OneSignalMetricsConfig, campaigns: OneSignalCampaign[]) {
  const scope = getScope(config);
  if (!scope) return new Map<string, Report | null>();
  const now = Date.now();
  const candidates = campaigns.flatMap(campaign => {
    const id = normalizeOneSignalId(campaign.onesignal_notification_id);
    const created = Date.parse(campaign.created_at);
    return id && campaign.status === "sent" && normalizeOneSignalId(campaign.onesignal_app_id) === scope.appId &&
      created <= now && created > now - 30 * dayMs ? [{ campaignId: campaign.id, id }] : [];
  });
  if (!candidates.length || !await readPushApp(scope)) return new Map<string, Report | null>();
  const reports = await Promise.all(candidates.map(async ({ campaignId, id }) => {
    const report = await cached(`${scope.cacheKey}:message:${id}`, () =>
      readAggregate(scope, "message", `/notifications/${id}?app_id=${scope.appId}`, message => {
        if (normalizeOneSignalId(message.id) !== id) return "response_message_id_mismatch";
        if (normalizeOneSignalId(message.app_id) !== scope.appId) return "response_app_id_mismatch";
        const delivered = aggregateCount(message.successful);
        const clicks = aggregateCount(message.converted);
        if (delivered === null && clicks === null) return "response_message_counts_invalid";
        return {
          delivered,
          clicks,
          ctr: delivered && clicks !== null ? clicks / delivered : null,
          updatedAt: Date.now(),
        };
      }));
    return [campaignId, report] as const;
  }));
  return new Map(reports);
}
