import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { normalizeOneSignalId } from "../lib/request-security.ts";

const routeSource = readFileSync("app/api/push/subscribe/route.ts", "utf8");
const schemaSource = readFileSync("supabase/schema.sql", "utf8");
test("A-5 accepts only canonical UUID v4 subscription IDs", () => {
  assert.equal(
    normalizeOneSignalId("123E4567-E89B-42D3-A456-426614174000"),
    "123e4567-e89b-42d3-a456-426614174000",
  );
  assert.equal(normalizeOneSignalId("123e4567-e89b-12d3-a456-426614174000"), null);
  assert.equal(normalizeOneSignalId(" 123e4567-e89b-42d3-a456-426614174000 "), null);
  assert.equal(normalizeOneSignalId("123e4567-e89b-42d3-7456-426614174000"), null);
  assert.equal(normalizeOneSignalId("not-a-subscription"), null);
  assert.equal(normalizeOneSignalId({}), null);
});

test("A-5 route upserts only the server tenant composite key", () => {
  assert.match(routeSource, /onConflict:\s*"onesignal_id,tenant_domain"/);
  assert.match(routeSource, /tenant_domain:\s*tenantDomain/);
  assert.doesNotMatch(routeSource, /payload\.tenantDomain/);
  assert.doesNotMatch(routeSource, /onConflict:\s*"onesignal_id"/);
});

test("A-5 route requires the tenant App ID to match the SDK build App ID", () => {
  assert.match(routeSource, /normalizeOneSignalId\(appConfig\.oneSignalAppId\)/);
  assert.match(routeSource, /normalizeOneSignalId\(settings\.oneSignalAppId\)/);
  assert.match(routeSource, /configuredAppId !== tenantAppId/);
  assert.match(routeSource, /onesignal_app_id:\s*tenantAppId/);
});

test("A-5 base schema has tenant-scoped uniqueness only", () => {
  assert.doesNotMatch(schemaSource, /onesignal_id text not null unique/);
  assert.doesNotMatch(schemaSource, /unique\s*\(\s*onesignal_id\s*\)/i);
  assert.ok(
    /constraint\s+push_subscriptions_onesignal_id_tenant_domain_key[\s\S]{0,80}unique\s*\(onesignal_id, tenant_domain\)/i.test(
      schemaSource,
    ) ||
      /create unique index[^\n]+push_subscriptions_onesignal_id_tenant_domain_key[\s\S]{0,120}\(onesignal_id, tenant_domain\)/i.test(
        schemaSource,
      ),
    "base schema must enforce tenant-scoped subscription uniqueness",
  );
});

test("existing tenant filters remain present in panel and push send", () => {
  const panel = readFileSync("app/admin/page.tsx", "utf8");
  const send = readFileSync("app/api/push/send/route.ts", "utf8");

  const overview = readFileSync("lib/admin-push-overview.server.ts", "utf8");
  assert.match(panel, /requireTenantAccess\(\)/);
  assert.match(panel, /getAdminPushOverview\(settings\.tenantDomain,/);
  for (const table of ["push_subscriptions", "push_campaigns"]) {
    const query = overview.split(`.from("${table}")`)[1];
    assert.match(query?.split(";")[0] ?? "", /\.eq\("tenant_domain", tenant\)/);
  }
  assert.match(send, /selectRecipients\(db, scope, targetType\)/);
  const selection = readFileSync("lib/push-recipients.server.ts", "utf8");
  assert.match(selection, /\.eq\("tenant_domain", scope\.tenantDomain\)/);
  assert.match(selection, /\.eq\("onesignal_app_id", scope\.appId\)/);
});
