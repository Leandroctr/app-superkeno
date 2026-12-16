import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { createSupabaseAdminClient } from "@/lib/supabase/server";

type Db = NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
type Scope = { appId: string; tenantDomain: string };
type Content = { operationId: string; title: string; message: string; targetUrl: string };
const lifetimeMs = 5 * 60_000;

export async function checkDispatch(db: Db, scope: Scope, actor: string, content: Content,
  ids: string[], proof: unknown, prepare: boolean) {
  const secret = process.env.PUSH_CONFIRMATION_SECRET;
  if (!secret || secret.trim().length < 32 || !actor) return { state: "unavailable" } as const;
  try {
    const { data: version, error } = await db.rpc("push_dispatch_state", { p_app: scope.appId });
    if (error) return { state: "unavailable" } as const;
    if (version === "busy") return { state: "busy" } as const;
    if (typeof version !== "string" || !/^(0|[1-9]\d{0,18})$/.test(version)) return { state: "unavailable" } as const;

    const now = Date.now();
    const parts = typeof proof === "string" ? /^(\d{13})\.([a-f0-9]{64})$/.exec(proof) : null;
    const expires = prepare ? now + lifetimeMs : Number(parts?.[1]);
    if (!Number.isSafeInteger(expires) || expires <= now || expires > now + lifetimeMs) {
      return { state: "stale" } as const;
    }
    // Sign exactly the server-resolved content and audience. No IDs leave the backend.
    const digest = createHmac("sha256", secret).update(JSON.stringify([
      "push-all-v1", actor, scope.tenantDomain, scope.appId, version, expires, content.operationId,
      content.title, content.message, content.targetUrl, [...ids].sort(),
    ])).digest();
    if (prepare) return { state: "prepared", confirmation: expires + "." + digest.toString("hex") } as const;
    if (!parts || !timingSafeEqual(digest, Buffer.from(parts[2], "hex"))) return { state: "stale" } as const;
    return { state: "verified", version } as const;
  } catch {
    return { state: "unavailable" } as const;
  }
}

export async function reserveDispatch(db: Db, scope: Scope, content: Content, count: number, version: string) {
  const { data, error } = await db.rpc("reserve_push_dispatch", {
    p_app: scope.appId, p_expected: version, p_campaign: content.operationId, p_tenant: scope.tenantDomain,
    p_title: content.title, p_message: content.message, p_url: content.targetUrl, p_count: count,
  });
  if (error) return error.code === "23505" || error.code === "P5401" ? "conflict" : "unknown";
  return data === true ? "reserved" : data === false ? "conflict" : "unknown";
}

export async function releaseDispatch(db: Db, scope: Scope, operationId: string) {
  try {
    const { data, error } = await db.rpc("release_push_dispatch", {
      p_app: scope.appId, p_campaign: operationId, p_tenant: scope.tenantDomain,
    });
    return !error && data === true;
  } catch {
    return false;
  }
}
