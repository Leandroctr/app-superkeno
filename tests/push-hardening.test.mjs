import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  isSafePushTargetUrl,
  resolvePushTargetUrl,
} from "../lib/push-security.ts";

const baseUrl = "https://pwa.example.test";
const routeSource = readFileSync("app/api/push/send/route.ts", "utf8");
const oneSignalSource = readFileSync("components/onesignal-initializer.tsx", "utf8");
const uploadSource = readFileSync("app/api/admin/upload/route.ts", "utf8");
const pageSource = readFileSync("components/pwa-launcher.tsx", "utf8");
const settingsSource = readFileSync("lib/app-settings.server.ts", "utf8");
const apiSettingsSource = readFileSync("app/api/settings/route.ts", "utf8");
const serverLoggerSource = readFileSync("lib/logger/server.ts", "utf8");
const clientLoggerSource = readFileSync("lib/logger/client.ts", "utf8");

test("B-2 accepts legitimate internal and HTTP(S) targets", () => {
  assert.equal(isSafePushTargetUrl("/pagina", baseUrl), true);
  assert.equal(isSafePushTargetUrl("/", baseUrl), true);
  assert.equal(isSafePushTargetUrl("https://dominio-valido.com", baseUrl), true);
  assert.equal(isSafePushTargetUrl("http://dominio-valido.com", baseUrl), true);
});

test("B-2 rejects protocol-relative, dangerous, invalid, and manipulated targets", () => {
  for (const value of [
    "//evil.com",
    "///evil.com",
    "/\\evil.com",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "blob:https://evil.com/id",
    "https:\\evil.com",
    "https:evil.com",
    "not a url",
    " /pagina",
    "/pagina ",
    "/pagina com espaco",
    "\t/pagina",
  ]) {
    assert.equal(isSafePushTargetUrl(value, baseUrl), false, value);
  }
});

test("B-2 falls back without returning an unsafe requested target", () => {
  assert.equal(
    resolvePushTargetUrl("//evil.com", ["https://plataforma.valida.com", baseUrl], baseUrl),
    "https://plataforma.valida.com",
  );
  assert.equal(resolvePushTargetUrl("/pagina", [baseUrl], baseUrl), "/pagina");
  assert.equal(resolvePushTargetUrl("invalid", ["invalid"], baseUrl), "/");
});

test("B-4 persists only fixed outcome labels and clears errors for clean acceptance", () => {
  const persisted = routeSource.match(/error_message:[\s\S]*?sent_at:/)?.[0];
  assert.match(persisted, /state === "accepted" \? null/);
  assert.match(persisted, /reason: result\.diagnostics\.reason/);
  assert.match(persisted, /category: result\.diagnostics\.providerErrorCategory/);
  assert.doesNotMatch(persisted, /payload|body|headers|requestId|\.message|\.errors|\.ids/);
});

test("B-3 production client source does not expose subscription IDs or stack traces", () => {
  assert.match(oneSignalSource, /NODE_ENV\s*!==\s*["']production["']/);
  assert.doesNotMatch(oneSignalSource, /PushSubscription\.id:/);
  assert.doesNotMatch(oneSignalSource, /event\.current\)/);
  assert.doesNotMatch(oneSignalSource, /error\.stack/);
  assert.equal(oneSignalSource.match(/console\.(?:log|warn|error)/g)?.length, 3);
});

test("B-3 server and splash logs discard raw errors, URLs, and upload payload details", () => {
  assert.doesNotMatch(serverLoggerSource, /error\.message|String\(error\)/);
  assert.doesNotMatch(clientLoggerSource, /error\.message|String\(error\)/);
  assert.doesNotMatch(uploadSource, /console\.(?:log|warn|error)/);
  assert.doesNotMatch(pageSource, /console\.(?:log|warn|error)/);
  assert.doesNotMatch(settingsSource, /publicUrl:\s*data\.public_url/);
  assert.doesNotMatch(apiSettingsSource, /publicUrl:\s*settings\.publicUrl/);
});
