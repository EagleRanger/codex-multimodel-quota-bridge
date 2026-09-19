import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildInjectionSource, HOOK_VERSION } from "../vendor/codex-model-picker/src/injection-source.mjs";
import { buildMainInjectionSource, PROVIDER_ROUTER_VERSION } from "../vendor/codex-model-picker/src/main-injection-source.mjs";

test("in-app quota widget occupies an independent sidebar footer category and reads through the main-process bridge", () => {
  const source = buildInjectionSource();
  assert.equal(HOOK_VERSION, 38);
  assert.match(source, /codex-quota-widget-host/);
  assert.match(source, /getQuotaFooterMount/);
  assert.match(source, /打开个人资料菜单/);
  assert.match(source, /footer-section/);
  assert.match(source, /mount\.navigation\.appendChild\(host\)/);
  assert.match(source, /--sidebar-footer-height/);
  assert.match(source, /--color-token-side-bar-background/);
  assert.match(source, /quotaPlacementObserver/);
  assert.match(source, /summary-values/);
  assert.match(source, /margin-inline:auto/);
  assert.match(source, /getElementById\("chevron"\)\?\.remove\(\)/);
  assert.match(source, /summary-openai/);
  assert.match(source, /provider-icon zai/);
  assert.match(source, /aria-label="OpenAI"/);
  assert.match(source, /aria-label="DeepSeek"/);
  assert.match(source, /attachShadow/);
  assert.match(source, /sendRequest\("codex\/quota\/read"/);
  assert.match(source, /120_000/);
});

test("main-process bridge owns the only loopback fetch used by the renderer widget", () => {
  const source = buildMainInjectionSource();
  assert.equal(PROVIDER_ROUTER_VERSION, 10);
  assert.match(source, /codex\/quota\/read/);
  assert.match(source, /127\.0\.0\.1:18781\/api\/quotas/);
  assert.match(source, /Quota service returned HTTP/);
  assert.match(source, /type: "mcp-response"/);
});

test("multi-model launcher starts the local data source for the embedded quota widget", async () => {
  const launcher = await readFile(new URL("../scripts/launch-deepseek.ps1", import.meta.url), "utf8");
  assert.match(launcher, /start-quota-dashboard\.ps1/);
  assert.match(launcher, /嵌入式额度数据源/);
});
