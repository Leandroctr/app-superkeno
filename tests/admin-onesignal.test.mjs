import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: "data:text/javascript,export%20{}", shortCircuit: true };
    if (specifier === "@/lib/request-security" || specifier === "@/lib/logger/server") {
      return { url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { getOneSignalStock, getOneSignalCampaignReports } = await import("../lib/admin-onesignal.server.ts");
loader.deregister();

const appA = "10000000-0000-4000-8000-000000000001";
const appB = "10000000-0000-4000-8000-000000000002";
const messageId = "20000000-0000-4000-8000-000000000001";
const config = (tenant, appId) => ({
  tenant, publicUrl: `https://${tenant}`, settingsAppId: appId, deploymentAppId: appId,
});
const a = config("premium-a.invalid", appA);
const b = config("premium-b.invalid", appB);
const app = (scope, active) => ({
  id: scope.settingsAppId,
  chrome_web_origin: scope.publicUrl,
  channels: { push: { enabled: true, platforms: ["web"] } },
  messageable_players: active,
});
const now = new Date().toISOString();
const campaign = {
  id: "local-1", status: "sent", created_at: now, onesignal_app_id: appA, onesignal_notification_id: messageId,
};

function mockProvider(t, responder, enabled = "true") {
  const original = { key: process.env.ONESIGNAL_REST_API_KEY, enabled: process.env.ONESIGNAL_ADMIN_METRICS_ENABLED };
  process.env.ONESIGNAL_REST_API_KEY = `synthetic-${t.name}`;
  process.env.ONESIGNAL_ADMIN_METRICS_ENABLED = enabled;
  t.after(() => {
    for (const [env, value] of [
      ["ONESIGNAL_REST_API_KEY", original.key], ["ONESIGNAL_ADMIN_METRICS_ENABLED", original.enabled],
    ]) {
      if (value === undefined) delete process.env[env];
      else process.env[env] = value;
    }
  });
  return t.mock.method(globalThis, "fetch", responder);
}

test("active stock is opt-in and refuses inconsistent deployment, tenant or malformed IDs", async t => {
  const info = t.mock.method(console, "log", () => {});
  const transport = mockProvider(t, () => { throw Error("unexpected"); }, "false");
  assert.equal(await getOneSignalStock(a), null);
  const metadata = info.mock.calls[0].arguments[2];
  const key = process.env.ONESIGNAL_REST_API_KEY;
  assert.match(metadata.keyFingerprint, /^[0-9a-f]{8}$/);
  assert.equal(metadata.keyFingerprint, createHash("sha256").update(key).digest("hex").slice(0, 8));
  assert.ok(!JSON.stringify(metadata).includes(key));
  process.env.ONESIGNAL_ADMIN_METRICS_ENABLED = "true";
  assert.equal(await getOneSignalStock({ ...a, deploymentAppId: appB }), null);
  assert.equal(await getOneSignalStock({ ...a, tenant: b.tenant }), null);
  assert.equal(await getOneSignalStock(config(a.tenant, "bad/id")), null);
  assert.equal(transport.mock.callCount(), 0);
});

test("active stock preserves a real zero, isolates tenants and coalesces concurrent reads", async t => {
  const transport = mockProvider(t, async (url, options) => {
    assert.equal(url.origin, "https://api.onesignal.com");
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.match(options.headers.Authorization, /^Key synthetic-/);
    const scope = url.pathname.endsWith(appA) ? a : b;
    return Response.json(app(scope, scope === a ? 42 : 0));
  });
  const [first, same, other] = await Promise.all([getOneSignalStock(a), getOneSignalStock(a), getOneSignalStock(b)]);
  assert.equal(first.active, 42);
  assert.deepEqual(same, first);
  assert.equal(other.active, 0);
  assert.equal(transport.mock.callCount(), 2);
  assert.equal(await getOneSignalStock(config(b.tenant, appA)), null);
  assert.equal(transport.mock.callCount(), 3);
});

test("Push stock accepts browser, mobile, mixed and new platform strings without logging them", async t => {
  const info = t.mock.method(console, "log", () => {});
  const cases = [
    ["web"], ["chrome_web", "safari"], ["chrome_web", "safari", "new-provider-platform"],
    ["web", "android", "ios"], ["ios"], ["private@example.invalid"],
  ];
  let platforms;
  mockProvider(t, async () => Response.json({
    ...app(a, 17), channels: { push: { enabled: true, platforms } },
  }));
  for (const [index, input] of cases.entries()) {
    platforms = input;
    process.env.ONESIGNAL_REST_API_KEY = `synthetic-accepted-${index}`;
    assert.equal((await getOneSignalStock(a)).active, 17);
    const call = info.mock.calls[index].arguments;
    assert.equal(call[2].reason, "available");
    assert.ok(!JSON.stringify(call).includes("private@example.invalid"));
    assert.ok(!Object.keys(call[2]).some(key => /platform|literalweb/i.test(key)));
  }
});

test("missing, negative, unsafe or malformed counts stay unavailable, never zero", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const counts = [undefined, null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "12", false, {}, []];
  let active;
  mockProvider(t, async () => Response.json(app(a, active)));
  for (const [index, value] of counts.entries()) {
    active = value;
    process.env.ONESIGNAL_REST_API_KEY = `synthetic-count-${index}`;
    assert.equal(await getOneSignalStock(a), null);
    assert.equal(warnings.mock.calls[index].arguments[2].reason, "response_active_count_missing_or_invalid");
  }
});

test("channel, identity and HTTPS origin checks protect both stock and campaigns", async t => {
  const variants = [
    { ...app(a, 1), channels: { push: { enabled: false, platforms: ["web", "android"] } } },
    { ...app(a, 1), channels: {} },
    { ...app(a, 1), id: appB },
    { ...app(a, 1), safari_site_origin: b.publicUrl },
    { ...app(a, 1), chrome_web_origin: b.publicUrl },
    { ...app(a, 1), chrome_web_origin: undefined },
    { ...app(a, 1), chrome_web_origin: "http://" + a.tenant },
    null, [],
  ];
  let response;
  const transport = mockProvider(t, async () => Response.json(response));
  assert.equal((await getOneSignalCampaignReports({ ...a, tenant: b.tenant }, [campaign])).size, 0);
  for (const [index, variant] of variants.entries()) {
    response = variant;
    process.env.ONESIGNAL_REST_API_KEY = `synthetic-variant-${index}`;
    assert.equal(await getOneSignalStock(a), null);
    assert.equal((await getOneSignalCampaignReports(a, [campaign])).size, 0);
  }
  assert.equal(transport.mock.callCount(), variants.length);
});

test("platform rejection logs only bounded, exact labels and counts, without changing stock or campaign access", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const marker = "private@example.invalid";
  const cases = [
    [["web", "android", "ios", "android", ""], ["android", "ios", "web"], 1, 0, true, true],
    [["chrome_web", "firefox", "SafariPush", "  \t"], ["SafariPush", "chrome_web", "firefox"], 1, 0, false, false],
    [["WEB", "web ", "__proto__", "constructor", "unknown", null], [], 5, 1, false, false],
    [[null, false, 3, ["android"], { web: marker }], [], 0, 5, false, false],
    [["web", marker, appA, messageId, "web\nAuthorization: " + marker, "x".repeat(8192), { token: marker }], ["web"], 5, 1, true, false],
    [[...Array(1000).fill("chrome"), false], ["chrome"], 0, 1, false, false],
    [[], [], 0, 0, false, false],
    [marker, [], 0, 0, false, false],
    [undefined, [], 0, 0, false, false],
  ];
  let platforms;
  const transport = mockProvider(t, async () => Response.json({
    ...app(a, 17), channels: { push: { enabled: true, platforms } },
  }));
  for (const [index, [input, labels, unknown, incompatible, web, mobile]] of cases.entries()) {
    platforms = input;
    const key = `synthetic-platform-${index}`;
    process.env.ONESIGNAL_REST_API_KEY = key;
    assert.equal(await getOneSignalStock(a), null);
    assert.equal((await getOneSignalCampaignReports(a, [campaign])).size, 0);
    const call = warnings.mock.calls[index].arguments;
    assert.equal(call[1], "admin_onesignal_metrics_read");
    const { durationMs, ...metadata } = call[2];
    assert.ok(durationMs >= 0);
    const count = Array.isArray(input) ? input.length : 0;
    assert.deepEqual(metadata, {
      endpoint: "app", flagEnabled: true, credentialPresent: true, originValid: true,
      appIdMatches: true, tenantMatches: true, httpStatus: 200, timedOut: false,
      keyFingerprint: createHash("sha256").update(key).digest("hex").slice(0, 8),
      reason: count ? "response_push_platform_element_invalid" : "response_push_platforms_missing_or_invalid",
      platformsIsArray: Array.isArray(input), platformCount: count, platformStringCount: count - incompatible,
      incompatiblePlatformCount: incompatible, platformIdentifiers: labels, hasLiteralWeb: web,
      hasMobilePlatform: mobile, unknownPlatformCount: unknown,
    });
    for (const secret of [marker, appA, messageId, key, "Authorization"]) {
      assert.ok(!JSON.stringify(call).includes(secret));
    }
  }
  assert.equal(transport.mock.callCount(), cases.length);
  assert.equal(warnings.mock.callCount(), cases.length);
});

test("Web-only success, message rejections and earlier app checks omit platform diagnostics", async t => {
  const info = t.mock.method(console, "log", () => {});
  const warn = t.mock.method(console, "warn", () => {});
  mockProvider(t, async url => Response.json(url.pathname.startsWith("/apps/")
    ? process.env.ONESIGNAL_REST_API_KEY === "synthetic-bad-origin"
      ? { ...app(a, 17), safari_site_origin: b.publicUrl, channels: { push: { enabled: true, platforms: ["ios"] } } }
      : app(a, 17)
    : { id: messageId, app_id: appB, channels: { push: { platforms: ["android"] } } }));
  assert.equal((await getOneSignalStock(a)).active, 17);
  assert.equal((await getOneSignalCampaignReports(a, [campaign])).get(campaign.id), null);
  process.env.ONESIGNAL_REST_API_KEY = "synthetic-bad-origin";
  assert.equal(await getOneSignalStock(a), null);
  const events = [...info.mock.calls, ...warn.mock.calls].map(call => call.arguments[2]);
  assert.deepEqual(events.map(event => event.reason), ["available", "response_app_id_mismatch", "response_web_origin_mismatch"]);
  for (const event of events) assert.ok(!Object.keys(event).some(key => /platform|literalweb/i.test(key)));
});

test("rate limits, invalid bodies and network timeout remain unavailable", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const timeout = t.mock.method(AbortSignal, "timeout");
  const transport = mockProvider(t, async (_url, { signal }) => {
    if (process.env.ONESIGNAL_REST_API_KEY === "synthetic-rate") return new Response(null, { status: 429 });
    if (process.env.ONESIGNAL_REST_API_KEY === "synthetic-json") return new Response("{");
    await delay(10_000, undefined, { signal });
    throw Error("unexpected");
  });
  for (const key of ["synthetic-rate", "synthetic-json", "synthetic-timeout"]) {
    process.env.ONESIGNAL_REST_API_KEY = key;
    assert.equal(await getOneSignalStock(a), null);
    assert.equal(await getOneSignalStock(a), null);
  }
  assert.equal(transport.mock.callCount(), 3);
  const diagnostics = warnings.mock.calls.map(({ arguments: [prefix, event, metadata] }) => {
    assert.equal(prefix, "[server-log]");
    assert.equal(event, "admin_onesignal_metrics_read");
    assert.deepEqual(Object.keys(metadata).sort(), [
      "appIdMatches", "credentialPresent", "durationMs", "endpoint", "flagEnabled",
      "httpStatus", "keyFingerprint", "originValid", "reason", "tenantMatches", "timedOut",
      ...(metadata.reason === "http_error" ? ["providerErrorCategory"] : []),
    ].sort());
    assert.ok(metadata.durationMs >= 0);
    return [metadata.reason, metadata.httpStatus, metadata.timedOut];
  });
  assert.deepEqual(diagnostics, [
    ["http_error", 429, false],
    ["response_json_error", 200, false],
    ["timeout", undefined, true],
  ]);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[3000], [3000], [3000]]);
});

test("HTTP errors log a bounded category and a short fingerprint without secrets or response text", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const bodies = [
    ["Authorization requires a valid API key", "invalid_key"],
    ["Permission to view this app was denied", "app_permission"],
    ["Forbidden. The Authorization key does not have permission to view this app.", "app_permission"],
    ["x".repeat(2048) + " Authorization requires a valid API key", "other"],
  ];
  const marker = "synthetic-sensitive-response";
  let body = "";
  mockProvider(t, async () => new Response(marker + body, { status: 403 }));
  for (const [index, [message, category]] of bodies.entries()) {
    body = message;
    const key = `synthetic-private-key-${index}`;
    process.env.ONESIGNAL_REST_API_KEY = key;
    assert.equal(await getOneSignalStock(a), null);
    const call = warnings.mock.calls[index].arguments;
    const metadata = call[2];
    assert.equal(metadata.reason, "http_error");
    assert.equal(metadata.httpStatus, 403);
    assert.equal(metadata.providerErrorCategory, category);
    assert.equal(metadata.keyFingerprint, createHash("sha256").update(key).digest("hex").slice(0, 8));
    assert.ok(!JSON.stringify(call).includes(key));
    assert.ok(!JSON.stringify(call).includes(marker));
  }
});

test("campaigns enforce app scope and API retention and use delivered as CTR denominator", async t => {
  const transport = mockProvider(t, async url => {
    if (url.pathname.startsWith("/apps/")) return Response.json({
      ...app(a, 42), channels: { push: { enabled: true, platforms: ["chrome_web", "safari", "ios"] } },
    });
    assert.equal(url.pathname, `/notifications/${messageId}`);
    assert.equal(url.searchParams.get("app_id"), appA);
    return Response.json({ id: messageId, app_id: appA, successful: 40, converted: 10, received: 2 });
  });
  const reports = await getOneSignalCampaignReports(a, [
    campaign,
    { ...campaign, id: "other-app", onesignal_app_id: appB },
    { ...campaign, id: "old", created_at: "2020-01-01T00:00:00Z" },
    { ...campaign, id: "legacy", onesignal_app_id: null },
    { ...campaign, id: "failed", status: "failed" },
  ]);
  const result = reports.get(campaign.id);
  assert.deepEqual([...reports.keys()], [campaign.id]);
  assert.deepEqual({ delivered: result.delivered, clicks: result.clicks, ctr: result.ctr }, {
    delivered: 40, clicks: 10, ctr: 0.25,
  });
  assert.equal(transport.mock.callCount(), 2);
});

test("campaigns validate the message ID independently of missing stock", async t => {
  let id = messageId;
  mockProvider(t, async url => url.pathname.startsWith("/apps/")
    ? Response.json(app(a, undefined))
    : Response.json({ id, app_id: appA, successful: 7, converted: 1 }));
  assert.equal(await getOneSignalStock(a), null);
  assert.equal((await getOneSignalCampaignReports(a, [campaign])).get(campaign.id).delivered, 7);
  process.env.ONESIGNAL_REST_API_KEY = "synthetic-wrong-message";
  id = appB;
  assert.equal((await getOneSignalCampaignReports(a, [campaign])).get(campaign.id), null);
});

test("campaigns reject provider identity mismatch and avoid CTR on zero deliveries", async t => {
  mockProvider(t, async url => url.pathname.startsWith("/apps/")
    ? Response.json(app(a, 42))
    : Response.json({
      id: messageId,
      app_id: process.env.ONESIGNAL_REST_API_KEY === "synthetic-other-app" ? appB : appA,
      successful: 0, converted: 0,
    }));
  process.env.ONESIGNAL_REST_API_KEY = "synthetic-other-app";
  assert.equal((await getOneSignalCampaignReports(a, [campaign])).get(campaign.id), null);
  process.env.ONESIGNAL_REST_API_KEY = "synthetic-zero";
  const zero = (await getOneSignalCampaignReports(a, [campaign])).get(campaign.id);
  assert.equal(zero.delivered, 0);
  assert.equal(zero.clicks, 0);
  assert.equal(zero.ctr, null);
});
