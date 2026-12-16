import "server-only";
import type { AppSettings } from "@/lib/app-settings";
import { estimatePush } from "@/lib/push-recipients.server";

import { createSupabaseAdminClient } from "@/lib/supabase/server";

const zone = "America/Sao_Paulo";
const dayFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
const offsetFormat = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "longOffset" });
const dateLabel = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "2-digit", month: "2-digit" });

function dayBoundary(day: string) {
  const noon = new Date(day + "T12:00:00Z");
  const offset = offsetFormat.formatToParts(noon).find(part => part.type === "timeZoneName")?.value.slice(3) || "+00:00";
  return new Date(day + "T00:00:00" + offset).toISOString();
}

function daysThrough(now: Date) {
  const today = new Date(dayFormat.format(now) + "T12:00:00Z");
  return Array.from({ length: 30 }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() - 29 + index);
    const next = new Date(date);
    next.setUTCDate(next.getUTCDate() + 1);
    return {
      label: dateLabel.format(date),
      start: dayBoundary(date.toISOString().slice(0, 10)),
      end: dayBoundary(next.toISOString().slice(0, 10)),
    };
  });
}

type Campaign = {
  id: string; title: string; target_type: string; status: string;
  recipient_count: number | null; created_at: string; sent_at: string | null;
  onesignal_app_id: string | null; onesignal_notification_id: string | null;
};

type Series = { label: string; count: number | null }[];

export async function getAdminPushOverview(tenant: string | undefined, includeIndicators: boolean, settings?: AppSettings) {
  const db = createSupabaseAdminClient();
  const empty = { campaigns: null as Campaign[] | null, total: null as number | null,
    synced: null as number | null, series: null as Series | null, estimate: null };
  if (!db || !tenant) return empty;

  const campaigns = async (): Promise<Campaign[] | null> => {
    const result = await db.from("push_campaigns")
      .select("id, title, target_type, status, recipient_count, created_at, sent_at, onesignal_app_id, onesignal_notification_id")
      .eq("tenant_domain", tenant)
      .order("created_at", { ascending: false })
      .limit(10);
    return result.error ? null : result.data;
  };

  const subscriptions = () => db.from("push_subscriptions")
    .select("id", { count: "exact", head: true })
    .eq("tenant_domain", tenant);
  async function count(query: ReturnType<typeof subscriptions>) {
    const result = await query;
    return result.error ? null : result.count;
  }

  const estimatePromise = settings && settings.tenantDomain === tenant ? estimatePush(db, settings) : null;

  if (!includeIndicators) {
    const [history, estimate] = await Promise.all([
      campaigns(),
      estimatePromise,
    ]);
    return { ...empty, campaigns: history, estimate };
  }

  const now = new Date();
  const days = daysThrough(now);
  const series: Series = [];
  const summary = Promise.all([
    campaigns(),
    estimatePromise,
    count(subscriptions()),
    count(subscriptions().gte("last_seen_at", new Date(now.getTime() - 86_400_000).toISOString()).lte("last_seen_at", now.toISOString())),
  ]);

  for (let i = 0; i < days.length; i += 6) {
    const batch = await Promise.all(days.slice(i, i + 6).map(async ({ label, start, end }) => ({
      label,
      count: await count(subscriptions().gte("created_at", start).lt("created_at", end).lte("created_at", now.toISOString())),
    })));
    series.push(...batch);
  }

  const [history, estimate, total, synced] = await summary;
  return { campaigns: history, total, synced, series, estimate };
}
