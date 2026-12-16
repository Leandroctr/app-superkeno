import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

const app = randomUUID();
const tenant = "brand.invalid";
const device = randomUUID();
const other = randomUUID();
const notification = randomUUID();
const secret = "synthetic-private-marker";
const row = { tenant_domain: tenant, onesignal_app_id: app, permission_status: "granted", onesignal_id: device };
const settings = { publicUrl: "https://" + tenant, oneSignalAppId: app, tenantDomain: tenant };
const payload = { title: "synthetic-title", message: "synthetic-text", targetType: "test", operationId: randomUUID() };

const modules = {
  "server-only": "",
  "next/server": "export const NextResponse = Response",
  "@/lib/app-config": "export const appConfig = globalThis.pushTestConfig",
  "@/lib/app-settings": "export const extractHostname = value => new URL(value).hostname",
  "@/lib/app-settings.server": "export const getAppSettings = async () => globalThis.fixture.settings",
  "@/lib/supabase/server": "export const createSupabaseAdminClient = () => globalThis.fixture.db",
  "@/lib/admin-identity.server": "export const requireTenantAccess = async () => globalThis.fixture.admin",
  "@/lib/logger/server": "export const logServerInfo = (...args) => globalThis.fixture.logs.push(args), logServerWarn = logServerInfo",
  "@/lib/admin-audit.server": [
    "export class AdminAuditUnavailableError extends Error {}",
    "export async function beginAdminAudit() { if (!globalThis.fixture.audit) throw new AdminAuditUnavailableError(); return {} }",
    "export async function completeAdminAudit(_, input) { globalThis.fixture.terminal.push(input); return !globalThis.fixture.failAudit }",
  ].join("\n"),
};
globalThis.pushTestConfig = settings;
const loader = registerHooks({
  resolve(name, context, next) {
    if (Object.hasOwn(modules, name)) {
      return { url: "data:text/javascript," + encodeURIComponent(modules[name]), shortCircuit: true };
    }
    if (name.startsWith("@/lib/")) {
      return { url: new URL("../" + name.slice(2) + ".ts", import.meta.url).href, shortCircuit: true };
    }
    return next(name, context);
  },
});
const { POST, maxDuration } = await import("../app/api/push/send/route.ts");
const { estimatePush, selectRecipients } = await import("../lib/push-recipients.server.ts");
const { collectiveEnabled } = await import("../lib/push-dispatch-policy.server.ts");
const { checkDispatch } = await import("../lib/push-dispatch.server.ts");
loader.deregister();

function setup(t) {
  const envNames = ["ONESIGNAL_TEST_SUBSCRIPTION_ID", "ONESIGNAL_REST_API_KEY", "VERCEL_ENV", "PUSH_CONFIRMATION_SECRET", "PUSH_COLLECTIVE_ENABLED"];
  const saved = envNames.map(name => process.env[name]);
  process.env.PUSH_CONFIRMATION_SECRET = randomUUID();
  process.env.VERCEL_ENV = "production";
  delete process.env.PUSH_COLLECTIVE_ENABLED;
  process.env.ONESIGNAL_TEST_SUBSCRIPTION_ID = device;
  process.env.ONESIGNAL_REST_API_KEY = secret;
  t.after(() => {
    for (const [index, name] of envNames.entries()) {
      if (saved[index] === undefined) delete process.env[name];
      else process.env[name] = saved[index];
    }
  });
  const f = globalThis.fixture = {
    admin: { authUserId: randomUUID() }, audit: true, persistedApp: app, settings: { ...settings }, rows: [row], campaigns: new Map(),
    logs: [], terminal: [], requests: [], reads: 0, pageSize: 10000,
    respond: () => Response.json({ id: notification }),
    db: { from(table) {
      const filters = {};
      let insert, update;
      return {
        select(_, options) {
          if (table === "push_subscriptions") {
            f.reads++;
            assert.equal(options.count, "exact");
          }
          return this;
        },
        eq(field, value) { filters[field] = value; return this; },
        limit(n) {
          const matches = f.rows.filter(r => Object.entries(filters).every(([key, value]) => r[key] === value));
          return { data: matches.slice(0, Math.min(n, f.pageSize)), count: matches.length };
        },
        insert(record) { insert = record; return this; },
        update(record) { update = record; return this; },
        single() {
          if (table === "app_settings") {
            assert.equal(filters.tenant_domain, tenant);
            return { data: { tenant_domain: tenant, onesignal_app_id: f.persistedApp } };
          }
          assert.equal(table, "push_campaigns");
          if (insert) {
            if (f.campaigns.has(insert.id)) return { error: { code: "23505" } };
            f.campaigns.set(insert.id, insert);
            return { data: { id: insert.id } };
          }
          if (f.failUpdate) return { error: { message: secret } };
          const stored = f.campaigns.get(filters.id);
          assert.equal(filters.tenant_domain, stored.tenant_domain);
          assert.equal(filters.onesignal_app_id, stored.onesignal_app_id);
          assert.equal(filters.status, "created");
          assert.equal(filters.target_type, stored.target_type);
          Object.assign(stored, update);
          return { data: { id: filters.id } };
        },
      };
    } },
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    f.requests.push({ url, ...options, body: JSON.parse(options.body) });
    return f.respond(options);
  });
  return f;
}

function send(overrides = {}, origin = settings.publicUrl) {
  const headers = new Headers({ host: tenant, "x-forwarded-host": tenant });
  if (origin !== null) headers.set("Origin", origin);
  return POST({ headers, json: async () => ({ ...payload, ...overrides }) });
}

test("only explicit targets with a confirmation UUID are allowed, never browser recipients", async t => {
  const f = setup(t);
  for (const targetType of [undefined, null, true, 0, "ALL", "", " all ", {}, []]) {
    assert.equal((await send({ targetType })).status, 400);
  }
  for (const extra of [{ subscriptionId: device }, { include_subscription_ids: [device] }, { operationId: "" }]) {
    assert.equal((await send(extra)).status, 400);
  }
  f.admin = null;
  assert.equal((await send()).status, 401);
  assert.equal(f.reads, 0);
  assert.equal(f.requests.length, 0);
});

test("test fails closed without configured, valid and unambiguous authorized subscription", async t => {
  const f = setup(t);
  delete process.env.ONESIGNAL_TEST_SUBSCRIPTION_ID;
  assert.equal((await (await send()).json()).error, "Aparelho de teste não configurado.");
  assert.equal((await estimatePush(f.db, settings)).testConfigured, false);
  process.env.ONESIGNAL_TEST_SUBSCRIPTION_ID = "bad";
  assert.equal((await send()).status, 400);
  process.env.ONESIGNAL_TEST_SUBSCRIPTION_ID = device;
  for (const rows of [[], [row, row], [{ ...row, onesignal_id: other }], [{ ...row, tenant_domain: "other.invalid" }],
    [{ ...row, onesignal_app_id: other }], [{ ...row, onesignal_app_id: null }], [{ ...row, permission_status: "denied" }]]) {
    f.rows = rows;
    assert.equal((await estimatePush(f.db, settings)).test, 0);
    assert.equal((await send()).status, 400);
  }
  assert.equal(f.campaigns.size, 0);
  assert.equal(f.requests.length, 0);
});

test("scope, credential and mandatory audit failures block dispatch", async t => {
  const f = setup(t);
  for (const override of [{ tenantDomain: "other.invalid" }, { oneSignalAppId: other }]) {
    f.settings = { ...settings, ...override };
    assert.equal((await send()).status, 503);
  }
  f.settings = settings;
  for (const missingOrStale of [null, other]) {
    f.persistedApp = missingOrStale;
    assert.equal(await estimatePush(f.db, settings), null);
    assert.equal((await send()).status, 503);
  }
  f.persistedApp = app;
  delete process.env.ONESIGNAL_REST_API_KEY;
  assert.equal((await send()).status, 503);
  assert.equal(f.reads, 0);
  process.env.ONESIGNAL_REST_API_KEY = secret;
  f.audit = false;
  assert.equal((await send()).status, 503);
  assert.equal(f.campaigns.size, 0);
  assert.equal(f.requests.length, 0);
});

test("one confirmation reserves one campaign across concurrent clicks and replays", async t => {
  const f = setup(t);
  f.rows.unshift({ ...row, onesignal_id: other });
  assert.equal((await estimatePush(f.db, settings)).test, 1);
  const results = await Promise.all([send(), send()]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal((await send()).status, 409);
  assert.equal(f.requests.length, 1);
  const req = f.requests[0];
  assert.equal(req.method, "POST");
  assert.equal(req.url, "https://api.onesignal.com/notifications");
  assert.equal(req.headers.Authorization, "Key " + secret);
  assert.equal(req.body.app_id, app);
  assert.equal(req.body.target_channel, "push");
  assert.deepEqual(req.body.include_subscription_ids, [device]);
  assert.equal(req.body.idempotency_key, payload.operationId);
  assert.equal(f.campaigns.get(payload.operationId).status, "sent");
  assert.equal(f.campaigns.get(payload.operationId).error_message, null);
  assert.equal(f.logs[0][1].keyFingerprint, createHash("sha256").update(secret).digest("hex").slice(0, 8));
  for (const r of results) assert.ok(!(await r.text()).includes(device));
  const operationId = randomUUID();
  await send({ operationId });
  assert.equal(f.requests[1].body.idempotency_key, operationId);
});

test("general selector retains isolation, truncation detection and deduplication while paused", async t => {
  const f = setup(t);
  f.rows = [row, row, { ...row, onesignal_id: other }, { ...row, onesignal_id: "bad" },
    { ...row, tenant_domain: "other.invalid", onesignal_id: randomUUID() },
    { ...row, onesignal_app_id: other, onesignal_id: randomUUID() },
    { ...row, onesignal_app_id: null, onesignal_id: randomUUID() },
    { ...row, permission_status: "denied", onesignal_id: randomUUID() }];
  const select = () => selectRecipients(f.db, { tenantDomain: tenant, appId: app }, "all");
  assert.equal((await estimatePush(f.db, settings)).collective, false);
  assert.equal(f.reads, 1);
  f.pageSize = 2;
  assert.equal((await select()).reason, "selection_incomplete");
  f.pageSize = 10000;
  assert.deepEqual((await select()).ids, [device, other]);
  f.rows = Array(10001).fill(row);
  assert.equal((await select()).reason, "selection_incomplete");
  f.rows = [];
  assert.equal((await select()).reason, "no_recipients");
  assert.equal(f.requests.length, 0);
});

test("only valid notification IDs can mean acceptance, partial acceptance is explicit", async t => {
  const f = setup(t);
  for (const [body, expected, reason] of [
    [{ id: "" }, "failed", "no_recipients"], [{}, "created", "invalid_notification_id"],
    [{ id: "bad" }, "created", "invalid_notification_id"], [null, "created", "invalid_response"],
    ["invalid JSON", "created", "invalid_json"], [{ id: notification, errors: { invalid_player_ids: [device] } }, "sent", "accepted_with_issues"],
  ]) {
    f.respond = () => typeof body === "string" ? new Response(body) : Response.json(body);
    const operationId = randomUUID();
    const response = await send({ operationId });
    assert.equal(response.ok, expected === "sent");
    if (response.ok) assert.equal((await response.json()).outcome, "partial");
    assert.equal(f.campaigns.get(operationId).status, expected);
    assert.equal(f.logs.at(-1)[1].reason, reason);
  }
});

test("B-4 fixed categories never retain raw or nested provider content, headers or IDs", async t => {
  const f = setup(t);
  for (const [status, category, message] of [
    [400, "request_rejected", "x".repeat(100000)], [401, "credential", "invalid API key"],
    [403, "permission", "permission"], [403, "ip_restriction", "IP allowlist"],
    [403, "authorization", "forbidden"], [429, "rate_limit", "slow down"], [503, "provider_unavailable", "outage"],
  ]) {
    f.respond = () => Response.json({ message, headers: { authorization: secret }, request_id: device,
      errors: [{ message: secret }], nested: { raw: secret } }, { status });
    const operationId = randomUUID();
    const response = await send({ operationId });
    assert.equal(response.status, 502);
    const campaign = f.campaigns.get(operationId);
    assert.equal(campaign.status, status === 503 ? "created" : "failed");
    assert.equal(f.logs.at(-1)[1].providerErrorCategory, category);
    assert.equal(f.logs.at(-1)[1].httpStatus, status);
    assert.ok(campaign.error_message.length <= 500);
    const output = JSON.stringify([f.logs, f.terminal, campaign.error_message, await response.json()]);
    for (const marker of [secret, device, payload.message, payload.title, "authorization:"]) assert.ok(!output.includes(marker));
  }
});

test("timeout and transport failures remain unresolved without automatic retry", async t => {
  const f = setup(t);
  const timer = t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  f.respond = ({ signal }) => { throw signal.reason; };
  assert.equal((await send()).status, 502);
  assert.equal(timer.mock.calls[0].arguments[0], 30000);
  assert.equal(f.logs.at(-1)[1].reason, "timeout");
  timer.mock.restore();
  f.respond = () => { throw new Error(secret); };
  const operationId = randomUUID();
  assert.equal((await send({ operationId })).status, 502);
  assert.equal(f.logs.at(-1)[1].reason, "transport_error");
  assert.equal((await send({ operationId })).status, 409);
  assert.equal(f.requests.length, 2);
  assert.ok([...f.campaigns.values()].every(c => c.status === "created" && !c.sent_at));
  assert.ok(f.terminal.some(event => event.outcome === "partial"));
  assert.ok(!JSON.stringify(f.logs).includes(secret));
});

test("post-acceptance persistence failure never causes a second dispatch", async t => {
  const f = setup(t);
  f.failUpdate = true;
  const response = await send();
  assert.equal(response.status, 502);
  assert.equal((await response.json()).outcome, "accepted");
  assert.equal(f.terminal[0].action, "push.partial");
  assert.equal(f.terminal[0].metadataJson.notificationAccepted, true);
  assert.equal((await send()).status, 409);
  assert.equal(f.requests.length, 1);
});

test("confirmation requires a real destination choice and a synchronous double-click guard", () => {
  const source = readFileSync("components/admin-push-form.tsx", "utf8");
  assert.doesNotMatch(source, /type="submit"|ONESIGNAL_TEST_SUBSCRIPTION_ID|include_subscription_ids/);
  assert.match(source, /onSubmit=\{event => event.preventDefault\(\)\}/);
  assert.match(source, /operationId: crypto.randomUUID\(\)/);
  assert.match(source, /sending\.current = true;[\s\S]*void sendPush/);
  assert.match(source, /onClick=\{acceptSend\}/);
});

test("push actions keep native Enter activation and focus cancellation after preparation", () => {
  const source = readFileSync("components/admin-push-form.tsx", "utf8");
  assert.match(source, /event\.key === "Enter" && event\.repeat\) event\.preventDefault\(\)/);
  assert.match(source, /<form\b[^>]*onKeyDown=\{preventRepeatedEnter\}/);
  assert.match(source, /<dialog\b[^>]*onKeyDown=\{preventRepeatedEnter\}/);
  assert.match(source, /dialog\.current\?\.showModal\(\);\s*cancelButton\.current\?\.focus\(\)/);
  assert.match(source, /<button ref=\{cancelButton\} type="button" className="subtle-link"/);
  assert.doesNotMatch(source, /onKeyDown=\{event =>/);
});


test("exact HTTPS origin required independently of Host, preview and MFA guard", async t => {
  const f = setup(t);
  for (const origin of [null, "null", "", "http://" + tenant, "https://other.invalid", settings.publicUrl + ":8443",
    settings.publicUrl + "/", settings.publicUrl + ".evil.invalid", "https://user@" + tenant, "bad"]) {
    assert.equal((await send({}, origin)).status, 403);
  }
  delete process.env.VERCEL_ENV;
  assert.equal((await send()).status, 403);
  process.env.VERCEL_ENV = "preview";
  assert.equal((await send()).status, 403);
  process.env.VERCEL_ENV = "production";
  f.admin = null;
  assert.equal((await send()).status, 401);
  assert.equal((await send({ targetType: "all" })).status, 401);
  assert.equal(f.reads, 0);
  assert.equal(f.requests.length, 0);
  f.admin = {};
  assert.equal((await send()).status, 200);
});

test("collective policy fails closed in the admin estimate, preparation and confirmation", async t => {
  const f = setup(t);
  const prepare = { targetType: "all", prepare: true };
  const confirm = { targetType: "all", confirmation: "synthetic-proof" };

  for (const value of [undefined, "", "false", "1", "TRUE", " true", "true "]) {
    if (value === undefined) delete process.env.PUSH_COLLECTIVE_ENABLED;
    else process.env.PUSH_COLLECTIVE_ENABLED = value;
    assert.equal(collectiveEnabled(), false, `flag: ${JSON.stringify(value)}`);
    assert.equal((await send(prepare)).status, 409);
    assert.equal((await send(confirm)).status, 409);
    assert.equal((await estimatePush(f.db, settings)).collective, false);
  }

  process.env.PUSH_COLLECTIVE_ENABLED = "true";
  for (const environment of ["preview", "development", "staging", undefined]) {
    if (environment === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = environment;
    assert.equal(collectiveEnabled(), false, `environment: ${environment}`);
    assert.equal((await send(prepare)).status, 403);
    assert.equal((await send(confirm)).status, 403);
    assert.equal((await estimatePush(f.db, settings)).collective, false);
  }
  assert.equal(f.campaigns.size, 0);
  assert.equal(f.requests.length, 0);
});

test("different simultaneous collective confirmations both fail closed before selection or reservation", async t => {
  const f = setup(t);
  const results = await Promise.all([randomUUID(), randomUUID()].map(operationId => send({ targetType: "all", operationId })));
  for (const result of results) {
    assert.equal(result.status, 409);
    assert.match((await result.json()).error, /reconciliação/);
  }
  assert.equal(f.reads, 0);
  assert.equal(f.campaigns.size, 0);
  assert.equal(f.requests.length, 0);
  assert.match(readFileSync("components/admin-push-form.tsx", "utf8"), /disabled=\{isSending \|\| !estimate\?\.collective\}/);
});

for (const reason of ["processing", "timeout", "http_503", "transport_error", "persistence_failed"]) {
  test("no new collective confirmation after " + reason + ", authorized test stays isolated", async t => {
    const f = setup(t);
    for (const [domain, appId] of [[tenant, app], ["other.invalid", app], [tenant, other]]) {
      f.campaigns.set(randomUUID(), { target_type: "all", status: "created", tenant_domain: domain,
        onesignal_app_id: appId, created_at: "2000-01-01", error_message: reason === "processing" ? null : reason });
    }
    assert.equal((await send({ targetType: "all", operationId: randomUUID() })).status, 409);
    assert.equal(f.requests.length, 0);
    assert.equal((await send()).status, 200);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.requests[0].body.include_subscription_ids, [device]);
    assert.equal([...f.campaigns.values()].filter(c => c.status === "created").length, 3);
  });
}

test("slow preparation leaves budget for persistence and audit without dispatch", async t => {
  const f = setup(t);
  assert.equal(maxDuration, 60);
  let clock = 0;
  t.mock.method(performance, "now", () => (clock += 16000));
  assert.equal((await send()).status, 503);
  assert.equal(f.requests.length, 0);
  assert.equal(f.campaigns.get(payload.operationId).status, "failed");
  assert.equal(f.terminal[0].outcome, "failure");
  assert.equal(f.logs.at(-1)[1].reason, "dispatch_deadline");
});


// Simulate the RPC contract, including version changes on a successful reservation only.
function collectiveFixture(t) {
  const f = setup(t);
  process.env.PUSH_COLLECTIVE_ENABLED = "true";
  f.version = 9007199254740993n;
  f.owner = null;
  f.db.rpc = async (name, p) => {
    assert.equal(p.p_app, app);
    if (name === "push_dispatch_state") return { data: f.owner ? "busy" : String(f.version) };
    assert.equal(p.p_tenant, tenant);
    if (name === "reserve_push_dispatch") {
      if (f.owner || p.p_expected !== String(f.version)) return { data: false };
      if (f.campaigns.has(p.p_campaign)) return { error: { code: "23505" } };
      if (f.failInsert) return { error: { code: "23502" } };
      f.owner = p.p_campaign;
      f.version++;
      f.campaigns.set(f.owner, { tenant_domain: tenant, onesignal_app_id: app, target_type: "all", status: "created" });
      if (f.lostReservation) throw new Error(secret);
      return { data: true };
    }
    assert.equal(name, "release_push_dispatch");
    assert.equal(p.p_campaign, f.owner);
    assert.ok(["sent", "failed"].includes(f.campaigns.get(f.owner).status));
    if (f.failRelease) return { data: false };
    f.owner = null;
    return { data: true };
  };
  return f;
}

async function prepareAll(operationId = randomUUID()) {
  const draft = { targetType: "all", operationId, targetUrl: "https://shop.invalid/" };
  const response = await send({ ...draft, prepare: true });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.targetCount, 1);
  assert.equal(result.targetUrl, draft.targetUrl);
  assert.match(result.confirmation, /^\d+\.[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(result).includes(device));
  return { ...draft, confirmation: result.confirmation };
}

test("removing the production flag blocks confirmation of an already prepared campaign", async t => {
  const f = collectiveFixture(t);
  assert.equal(collectiveEnabled(), true);
  assert.equal((await estimatePush(f.db, settings)).collective, true);
  const draft = await prepareAll();

  delete process.env.PUSH_COLLECTIVE_ENABLED;
  const beforeReads = f.reads;
  assert.equal((await send(draft)).status, 409);
  assert.equal(f.reads, beforeReads);
  assert.equal(f.owner, null);
  assert.equal(f.campaigns.size, 0);
  assert.equal(f.requests.length, 0);
});

test("confirmation binds exact content, destination, audience, actor, operation and expiry", async t => {
  const f = collectiveFixture(t);
  const draft = await prepareAll();
  for (const change of [{title:"changed"}, {message:"other"}, {targetUrl:"https://other.invalid/"},
    {operationId:randomUUID()}, {confirmation:"bad"}, {confirmation:undefined}]) {
    assert.equal((await send({...draft,...change})).status,409);
  }
  f.rows = [{ ...row, onesignal_id: other }];
  assert.equal((await send(draft)).status,409);
  f.rows = [row];
  const original = f.admin;
  f.admin = {authUserId:randomUUID()};
  assert.equal((await send(draft)).status,409);
  f.admin = original;
  const later = Date.now() + 301000;
  t.mock.method(Date,"now",()=>later);
  assert.equal((await send(draft)).status,409);
  delete process.env.PUSH_CONFIRMATION_SECRET;
  assert.equal((await send(draft)).status,503);
  assert.equal(f.campaigns.size,0);
  assert.equal(f.requests.length,0);
});

test("concurrent confirmations with different UUIDs and stale dialogs after release", async t => {
  const f = collectiveFixture(t);
  const [a,b] = await Promise.all([prepareAll(),prepareAll()]);
  const results = await Promise.all([send(a),send(b)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal(f.owner,null);
  assert.equal(f.version,9007199254740994n);
  for (const old of [a,b]) assert.equal((await send(old)).status,409);
  const id = f.requests[0].body.idempotency_key;
  assert.equal((await send(await prepareAll(id))).status,409);
  assert.equal(f.requests.length,1);
  assert.equal((await send(await prepareAll())).status,200);
  assert.equal(f.requests.length,2);
});

for (const failure of ["timeout","http_503","network","lostReservation","failUpdate","failRelease","failAudit"]) {
  test("collective lock retained on " + failure + " without retries, individual unaffected",async t=>{
    const f = collectiveFixture(t);
    const draft = await prepareAll();
    f[failure] = true;
    if (failure==="timeout") {
      t.mock.method(AbortSignal,"timeout",()=>AbortSignal.abort());
      f.respond=({signal})=>{throw signal.reason};
    }
    if (failure==="http_503") f.respond=()=>Response.json({}, {status:503});
    if (failure==="network") f.respond=()=>{throw new Error(secret)};
    assert.equal((await send(draft)).status,f.lostReservation ? 503 : 502);
    assert.equal(f.owner,draft.operationId);
    assert.equal((await send({targetType:"all",prepare:true,operationId:randomUUID()})).status,409);
    assert.equal(f.requests.length,f.lostReservation ? 0 : 1);
    assert.ok(!JSON.stringify(f.logs).includes(draft.confirmation));
    f.failUpdate = false;
    f.failAudit = false;
    f.respond = () => Response.json({ id: notification });
    assert.equal((await send()).status, 200);
    assert.equal(f.owner, draft.operationId);
  });
}

test("insert failure does not dispatch and a definite rejection releases only its owner", async t=>{
  const f=collectiveFixture(t);
  f.failInsert=true;
  assert.equal((await send(await prepareAll())).status,503);
  assert.equal(f.owner,null);
  assert.equal(f.requests.length,0);
  f.failInsert=false;
  f.respond=()=>Response.json({}, {status:403});
  assert.equal((await send(await prepareAll())).status,502);
  assert.equal(f.owner,null);
  assert.equal(f.requests.length,1);
});


test("proof cannot cross tenant, app or version even with identical draft and audience", async t => {
  const f = collectiveFixture(t);
  const scope = { tenantDomain: tenant, appId: app };
  const args = [f.admin.authUserId, payload, [device]];
  const db = { rpc: async () => ({ data: String(f.version) }) };
  const { confirmation } = await checkDispatch(db, scope, ...args, undefined, true);
  for (const change of [{tenantDomain: "alias.invalid"}, {appId: other}]) {
    assert.equal((await checkDispatch(db, { ...scope, ...change }, ...args, confirmation, false)).state, "stale");
  }
  assert.equal((await checkDispatch(db, scope, ...args, confirmation, false)).state, "verified");
  f.version++;
  assert.equal((await checkDispatch(db, scope, ...args, confirmation, false)).state, "stale");
});

test("normal confirmation reads the server clock and RPC version, and rejects client overrides", async t => {
  const f = collectiveFixture(t);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);

  for (const extra of [{ clock: now }, { now }, { version: String(f.version) }, { expectedVersion: String(f.version) }]) {
    const denied = await send({ targetType: "all", prepare: true, ...extra });
    assert.equal(denied.status, 400);
  }
  assert.equal(f.reads, 0);

  const prepared = await send({ targetType: "all", prepare: true });
  assert.equal(prepared.status, 200);
  const { confirmation } = await prepared.json();
  assert.equal(Number(confirmation.split(".", 1)[0]), now + 5 * 60_000);

  f.version++;
  const stale = await send({ targetType: "all", confirmation });
  assert.equal(stale.status, 409);
  assert.equal(f.owner, null);
  assert.equal(f.campaigns.size, 0);
  assert.equal(f.requests.length, 0);
});

test("baseline restricts default grants, preserves campaigns DDL and reserves atomically", () => {
  const schema = readFileSync("supabase/schema.sql", "utf8").toLowerCase();
  const sql = schema.slice(schema.indexOf("create table if not exists public.push_dispatch_locks"));
  assert.doesNotMatch(sql, /(?:alter|drop) table public\.push_campaigns|create (?:unique )?index|security definer/);
  assert.match(sql, /onesignal_app_id uuid primary key/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.push_dispatch_locks from public, anon, authenticated, service_role/);
  assert.match(sql, /revoke all on function[\s\S]*from public, anon, authenticated, service_role/);
  assert.equal(sql.match(/security invoker set search_path = ''/g).length, 3);
  assert.match(sql, /version = version \+ 1[\s\S]*version = p_expected and open_campaign_id is null[\s\S]*insert into public\.push_campaigns/);
  assert.match(sql, /l.onesignal_app_id = p_app and l.open_campaign_id = p_campaign/);
});
