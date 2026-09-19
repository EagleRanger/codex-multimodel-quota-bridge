import assert from "node:assert/strict";
import test from "node:test";
import { parseDeepSeekBalance, parseOpenAIRateLimitEvent, parseZaiQuota } from "../scripts/quota-dashboard.mjs";

test("DeepSeek balance parser selects CNY and preserves components", () => {
  assert.deepEqual(parseDeepSeekBalance({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "69.82", granted_balance: "0.00", topped_up_balance: "69.82" }] }), { available: true, currency: "CNY", total: 69.82, granted: 0, toppedUp: 69.82 });
});

test("GLM parser keeps provider remaining counts and derives remaining percentages", () => {
  const result = parseZaiQuota({ code: 200, success: true, data: { level: "lite", limits: [
    { unit: 3, number: 5, usage: 2000, currentValue: 125, remaining: 1874, percentage: 6, nextResetTime: 1789845816557 },
    { unit: 6, number: 1, usage: 10000, currentValue: 125, remaining: 9874, percentage: 1, nextResetTime: 1790254863984 },
  ] } });
  assert.equal(result.fiveHour.remaining, 1874); assert.equal(result.fiveHour.remainingPercent, 94); assert.equal(result.weekly.remainingPercent, 99);
});

test("OpenAI parser converts used percent to weekly remaining percent", () => {
  const line = JSON.stringify({ timestamp: "2026-09-19T16:19:32Z", type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: 4, window_minutes: 10080, resets_at: 1790432064 }, plan_type: "prolite" } } });
  const result = parseOpenAIRateLimitEvent(line); assert.equal(result.remainingPercent, 96); assert.equal(result.resetsAt, 1790432064000);
});

test("OpenAI parser ignores non-weekly windows and GLM rejects malformed payloads", () => {
  assert.equal(parseOpenAIRateLimitEvent(JSON.stringify({ payload: { type: "token_count", rate_limits: { primary: { used_percent: 4, window_minutes: 300 } } } })), null);
  assert.throws(() => parseZaiQuota({ code: 200, success: true, data: { limits: [] } }), /5 小时/);
});
