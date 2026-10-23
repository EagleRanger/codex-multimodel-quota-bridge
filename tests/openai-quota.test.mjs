import assert from "node:assert/strict";
import test from "node:test";
import { parseNativeOpenAIQuota } from "../vendor/codex-model-picker/src/openai-quota.mjs";
import { mergeQuotaSnapshots } from "../vendor/codex-model-picker/src/injection-source.mjs";
import { parseOpenAIRateLimitEvent } from "../scripts/quota-dashboard.mjs";

const window = { usedPercent:24,windowDurationMins:10080,resetsAt:1792649603 };

test("native quota selects Codex weekly window from either slot and excludes private metadata", () => {
  const payload = {accountId:"private-account",rateLimitsByLimitId:{codex:{limitId:"codex",primary:{...window,usedPercent:5,windowDurationMins:300},secondary:window,planType:"pro"}}};
  const result = parseNativeOpenAIQuota(payload);
  assert.equal(result.data.remainingPercent,76);
  assert.equal(result.data.resetsAt,1792649603000);
  assert.equal(result.stale,false);
  assert.ok(!JSON.stringify(result).includes("private-account"));
  for (const bad of [null,undefined,"",NaN,101,-1]) assert.throws(() => parseNativeOpenAIQuota({rateLimits:{primary:{...window,usedPercent:bad}}}), /unavailable/);
  assert.throws(() => parseNativeOpenAIQuota({rateLimits:{limitId:"special-model",primary:window}}),/unavailable/);
});

test("old log snapshots cannot overwrite fresh native data; failures retain a visibly stale value", () => {
  const native = parseNativeOpenAIQuota({rateLimits:{primary:window}});
  const oldLog = {ok:true,stale:true,source:"Codex 本机额度回执",observedAt:new Date(Date.now()-86400000).toISOString(),data:{remainingPercent:89}};
  const merged = mergeQuotaSnapshots({openai:native},{openai:oldLog});
  assert.equal(merged.openai.data.remainingPercent,76);
  assert.equal(merged.openai.stale,false);
  const failed = mergeQuotaSnapshots({openai:native},{openai:{ok:false}});
  assert.equal(failed.openai.data.remainingPercent,76);
  assert.equal(failed.openai.stale,true);
  const fallback = mergeQuotaSnapshots(null,{openai:oldLog});
  assert.equal(fallback.openai.stale,true);
});

test("legacy log fallback accepts a weekly secondary window without inventing a new observation time", () => {
  const timestamp = "2026-10-15T10:54:29Z";
  const result = parseOpenAIRateLimitEvent(JSON.stringify({timestamp,payload:{type:"token_count",rate_limits:{primary:{used_percent:2,window_minutes:300,resets_at:1792649603},secondary:{used_percent:24,window_minutes:10080,resets_at:1792649603}}}}));
  assert.equal(result.remainingPercent,76);
  assert.equal(result.observedAt,timestamp);
});
