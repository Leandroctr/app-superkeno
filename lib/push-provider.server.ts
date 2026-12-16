import "server-only";
import { normalizeOneSignalId } from "@/lib/request-security";

type PushRequest = {
  key: string; appId: string; ids: string[]; operationId: string;
  dispatchDeadline: number;
  title: string; message: string; targetUrl: string;
};

async function errorPrefix(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let remaining = 2048;
  let prefix = "";
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, remaining);
      prefix += decoder.decode(chunk, { stream: true });
      remaining -= chunk.byteLength;
    }
    return prefix;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function classify(status: number, text: string) {
  if (/ip (address|allow|white|restrict)|allowlist|whitelist/i.test(text)) return "ip_restriction";
  if (status === 401 || /invalid api key|valid api key|invalid credential/i.test(text)) return "credential";
  if (/permission|access denied/i.test(text)) return "permission";
  if (status === 403) return "authorization";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "provider_unavailable";
  return "request_rejected";
}

function hasIssues(value: unknown) {
  if (value == null) return false;
  return typeof value === "object" ? Object.keys(value).length > 0 : Boolean(value);
}

export async function sendPushMessage(input: PushRequest) {
  const start = performance.now();
  const signal = AbortSignal.timeout(30_000);
  let httpStatus: number | undefined;
  let hasNotificationId = false;
  function finish(state: "accepted" | "partial" | "rejected" | "unknown", reason: string,
    notificationId: string | null = null, providerErrorCategory?: string) {
    return {
      state, notificationId,
      diagnostics: { httpStatus, durationMs: Math.round(performance.now() - start),
        timedOut: signal.aborted, reason, providerErrorCategory, hasNotificationId },
    };
  }
  if (start >= input.dispatchDeadline) return finish("rejected", "dispatch_deadline");
  try {
    const response = await fetch("https://api.onesignal.com/notifications", {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: "Key " + input.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        app_id: input.appId, target_channel: "push", include_subscription_ids: input.ids,
        idempotency_key: input.operationId,
        headings: { en: input.title, pt: input.title },
        contents: { en: input.message, pt: input.message }, url: input.targetUrl,
      }),
    });
    httpStatus = response.status;
    if (!response.ok) {
      const category = classify(httpStatus, await errorPrefix(response));
      return finish(httpStatus >= 500 || httpStatus === 408 ? "unknown" : "rejected", "http_error", null, category);
    }
    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return finish("unknown", "invalid_response");
    const { id, errors, warnings } = body as Record<string, unknown>;
    hasNotificationId = typeof id === "string" && id.length > 0;
    if (id === "") return finish("rejected", "no_recipients");
    const notificationId = normalizeOneSignalId(id);
    if (!notificationId) return finish("unknown", "invalid_notification_id");
    if (hasIssues(errors) || hasIssues(warnings)) return finish("partial", "accepted_with_issues", notificationId);
    return finish("accepted", "accepted", notificationId);
  } catch (error) {
    return finish("unknown", signal.aborted ? "timeout" : error instanceof SyntaxError ? "invalid_json" : "transport_error");
  }
}
