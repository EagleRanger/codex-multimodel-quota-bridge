import assert from "node:assert/strict";
import test from "node:test";
import { parseDeepSeekBalance, parseOpenAIRateLimitEvent, parseZaiQuota, classifyResetSignal, parseVerifiedTiboPost, fetchVerifiedTiboThread, classifyTiboPost, resetEventRoot } from "../scripts/quota-dashboard.mjs";

test("completion quote follows the timing reply to the actual reset event", async () => {
  const user = {screen_name:"thsottiaux"};
  const root = {id_str:"1",user,text:"Day 10/ Reset",created_at:"2026-10-15T04:55:51Z"};
  const timing = {id_str:"2",user,text:"Landing within the next 2 hours",created_at:"2026-10-15T04:56:07Z",in_reply_to_status_id_str:"1"};
  const done = {id_str:"3",user,text:"Done and dusted",created_at:"2026-10-15T06:28:13Z",quoted_tweet:timing};
  let calls=0;
  const post = await fetchVerifiedTiboThread("3", async url => {calls++; return url.includes("id=3&") ? done : root;});
  assert.equal(calls,2, "embedded quote is verified without another fetch");
  assert.equal(classifyTiboPost(post),"reset_confirmed");
  assert.equal(resetEventRoot(post),"tibo:1");
  assert.equal(post.parent.parent.body,"Day 10/ Reset");
  assert.equal(classifyTiboPost({...post,parent:undefined}),null,"Done alone has no subject");
  assert.equal(classifyTiboPost({...post,body:"Not done and dusted"}),null);
  assert.equal(classifyTiboPost({...post,parent:{...post.parent,parent:{...post.parent.parent,body:"New release landing"}}}),null);
  const spoof = await fetchVerifiedTiboThread("3", async () => ({...done,quoted_tweet:{...timing,user:{screen_name:"imposter"}}}));
  assert.equal(classifyTiboPost(spoof),null);
});

test("short Day reset and conversational completion are recognized without unrelated resets", () => {
  assert.equal(classifyResetSignal("The reports of my reset button being lost are greatly exaggerated\n\nDay 10/ Reset"), "reset_scheduled");
  assert.equal(classifyResetSignal("What would you like with your side of reset? It's done."), "reset_confirmed");
  for (const text of ["Landing within the next 2 hours", "It is not done", "Reset my password. It's done.", "No reset today", "Day 10/ Reset card", "Day 10/ Reset button"]) assert.equal(classifyResetSignal(text), null, text);
});

test("timing replies require a verified directly linked same-author parent", async () => {
  const child = { id_str:"2", user:{screen_name:"thsottiaux"}, created_at:"2026-10-15T04:56:07Z", text:"Landing within the next 2 hours", in_reply_to_status_id_str:"1" };
  const parent = { id_str:"1", user:{screen_name:"thsottiaux"}, created_at:"2026-10-15T04:55:51Z", text:"Day 10/ Reset" };
  const read = async url => url.includes("id=2&") ? child : parent;
  const post = await fetchVerifiedTiboThread("2", read);
  assert.equal(classifyTiboPost(post), "reset_scheduled");
  assert.equal(post.publishedAt, Date.parse(child.created_at));
  assert.equal(post.body, child.text);
  for (const badParent of [{...parent,user:{screen_name:"imposter"}},{...parent,created_at:"2026-10-01T00:00:00Z"},{...parent,text:"New feature coming"},{...parent,text:"Banked reset credits coming soon"}]) {
    const p = await fetchVerifiedTiboThread("2", async url => url.includes("id=2&") ? child : badParent);
    assert.equal(classifyTiboPost(p), null);
  }
  assert.equal(classifyTiboPost({...post,body:"Not landing within the next 2 hours"}), null);
  assert.equal(classifyTiboPost({...post,body:"It's done."}), "reset_confirmed");
  const unavailable = await fetchVerifiedTiboThread("2", async url => {if(url.includes("id=2&")) return child;throw new Error("Offline");});
  assert.equal(unavailable.contextUnavailable, true);
  assert.equal(classifyTiboPost(unavailable), null);
});

test("reset preannouncement and execution evidence remain different", () => {
  assert.equal(classifyResetSignal("Global reset landing by EOD PST time. Enjoy"), "reset_scheduled");
  assert.equal(classifyResetSignal("Global reset by EOD. May the tokens do good things for you."), "reset_scheduled");
  assert.equal(classifyResetSignal("Put the reset in the bag. All propagated."), "reset_confirmed");
  assert.equal(classifyResetSignal("We have reset usage limits for all Codex users."), "reset_confirmed");
  assert.equal(classifyResetSignal("No plans to reset Codex usage limits today."), null);
  assert.equal(classifyResetSignal("Reset my password before EOD"), null);
});

test("original X identity and date must match", () => {
  const id="123",original={id_str:id,user:{screen_name:"thsottiaux"},text:"Reset",created_at:"2026-10-20T06:33:48Z"};
  assert.throws(()=>parseVerifiedTiboPost({...original,user:{screen_name:"imposter"}},id),/identity/);
  assert.throws(()=>parseVerifiedTiboPost(original,"456"),/identity/);
  assert.throws(()=>parseVerifiedTiboPost({...original,created_at:null},id),/date/);
});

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

test("GLM parser tolerates a window without nextResetTime", () => {
  const result = parseZaiQuota({ code: 200, success: true, data: { level: "lite", limits: [
    { type: "CREDIT_LIMIT", unit: 3, number: 5, usage: 2000, currentValue: 0, remaining: 2000, percentage: 0 },
    { type: "CREDIT_LIMIT", unit: 6, number: 1, usage: 10000, currentValue: 4482, remaining: 5517, percentage: 44, nextResetTime: 1790254863984 },
  ] } });
  assert.equal(result.fiveHour.resetsAt, null); assert.equal(result.fiveHour.remainingPercent, 100);
  assert.equal(result.weekly.resetsAt, 1790254863984); assert.equal(result.weekly.remainingPercent, 56);
});

test("GLM parser accepts ISO date strings and rejects unreadable reset times with null", () => {
  const make = (value) => parseZaiQuota({ code: 200, success: true, data: { level: "lite", limits: [
    { unit: 3, number: 5, usage: 2000, currentValue: 0, remaining: 2000, percentage: 0, nextResetTime: value },
    { unit: 6, number: 1, usage: 10000, currentValue: 0, remaining: 10000, percentage: 0, nextResetTime: value },
  ] } }).fiveHour.resetsAt;
  assert.equal(make("2026-09-24T12:00:00Z"), Date.parse("2026-09-24T12:00:00Z"));
  assert.equal(make("1790254863984"), 1790254863984);
  assert.equal(make("not-a-time"), null);
  assert.equal(make(undefined), null);
});

test("OpenAI parser converts used percent to weekly remaining percent", () => {
  const line = JSON.stringify({ timestamp: "2026-09-19T16:19:32Z", type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: 4, window_minutes: 10080, resets_at: 1790432064 }, plan_type: "prolite" } } });
  const result = parseOpenAIRateLimitEvent(line); assert.equal(result.remainingPercent, 96); assert.equal(result.resetsAt, 1790432064000);
});

test("OpenAI parser ignores non-weekly windows and GLM rejects malformed payloads", () => {
  assert.equal(parseOpenAIRateLimitEvent(JSON.stringify({ payload: { type: "token_count", rate_limits: { primary: { used_percent: 4, window_minutes: 300 } } } })), null);
  assert.throws(() => parseZaiQuota({ code: 200, success: true, data: { limits: [] } }), /5 小时/);
});
