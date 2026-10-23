import assert from "node:assert/strict";
import test from "node:test";
import { describeResetTiming, describeResetOutlook } from "../vendor/codex-model-picker/src/reset-signal-timing.mjs";
import { classifyResetSignal } from "../scripts/quota-dashboard.mjs";

const signal = (body, publishedAt = "2026-10-13T01:03:59Z", category = "reset_scheduled") => ({ body, publishedAt, category });
const now = Date.parse("2026-10-13T02:00:00Z");
const current = { ...signal("Global reset landing by EOD PST time. Enjoy"), eventId: "tibo:3" };
const history = [
  { eventId:"tibo:1", eventType:"direct_reset", scheduleKind:"day_end", announcedAt:"2026-09-12T03:20:36Z", deadlineAt:"2026-09-12T07:00:00Z", observedAt:"2026-09-12T08:09:17Z", kind:"official_completion", summary:"延后确认" },
  { eventId:"tibo:2", eventType:"direct_reset", scheduleKind:"day_end", announcedAt:"2026-10-10T22:16:20Z", deadlineAt:"2026-10-11T07:00:00Z", observedAt:"2026-10-11T04:01:09Z", kind:"official_completion", summary:"提前确认" },
];

test("day-end outlook includes early and late evidence without manufacturing a probability", () => {
  const outlook = describeResetOutlook(current, describeResetTiming(current, now), history, now);
  assert.equal(outlook.sampleCount, 2);
  assert.match(outlook.label, /12:00.*18:00/);
  assert.match(outlook.note, /提前案例.*延后确认/);
  assert.match(outlook.advice, /不是安全截止线/);
});

test("same-event own observation overrides forecasting, with no look-ahead", () => {
  const own = { ...history[1], eventId:current.eventId, announcedAt:current.publishedAt, observedAt:"2026-10-13T05:00:00Z", kind:"own_account", summary:"用户反馈" };
  const early = describeResetOutlook(current, describeResetTiming(current, now), [...history, own], now);
  assert.equal(early.sampleCount, 2);
  assert.doesNotMatch(early.label, /已恢复/);
  const later = describeResetOutlook(current, describeResetTiming(current), [...history, own], Date.parse("2026-10-13T05:10:00Z"));
  assert.match(later.label, /13:00 已恢复/);
  assert.match(later.ownObservedLabel, /13:00/);
  assert.equal(later.watchAt, null);
  assert.match(later.note, /不是全体/);
});

test("comments do not inflate event count; pending and unsupported schedules are excluded", () => {
  const repeat = { ...history[1], kind:"community_received", observedAt:"2026-10-11T05:08:22Z", summary:"网友已到账" };
  const pending = { ...history[1], eventId:"tibo:4", kind:"community_pending", summary:"网友未到账" };
  const data = [...history, repeat, repeat, pending, { ...history[0], observedAt:"invalid" }];
  assert.equal(describeResetOutlook(current, describeResetTiming(current, now), data, now).sampleCount, 2);
  for (const body of ["Reset by 10am PST", "Reset by EOD", "Banked reset credit by EOD PST"]) {
    const s = { ...current, body };
    assert.equal(describeResetOutlook(s, describeResetTiming(s, now), data, now).watchAt, null);
  }
  assert.equal(describeResetOutlook(current, describeResetTiming(current, now), [history[0]], now).watchAt, null);
});

test("current community arrival is a warning to inspect one's own account, not a global assertion", () => {
  const received = { ...history[1], eventId:current.eventId, announcedAt:current.publishedAt, observedAt:"2026-10-13T01:30:00Z", kind:"community_received" };
  const result = describeResetOutlook(current, describeResetTiming(current, now), [...history, received], now);
  assert.match(result.label, /网友反馈恢复/);
  assert.match(result.note, /对应账号/);
  assert.equal(result.watchAt, null);
});

test("PST EOD uses the announcement's source date and exposes the daylight-time ambiguity", () => {
  const result = describeResetTiming(signal("Global reset landing by EOD PST time. Enjoy"), now);
  assert.equal(result.dueAt, Date.parse("2026-10-13T08:00:00Z"));
  assert.equal(result.alternativeAt, Date.parse("2026-10-13T07:00:00Z"));
  assert.match(result.estimateLabel, /16:00 前/);
  assert.match(result.note, /15:00 前/);
  assert.match(result.publishedLabel, /09:03/);
  assert.equal(result.kind, "deadline");
  const nearMidnight = describeResetTiming(signal("Reset by EOD PST", "2026-10-13T07:30:00Z"), now);
  assert.equal(nearMidnight.dueAt, Date.parse("2026-10-13T08:00:00Z"));
  assert.equal(nearMidnight.alternativeAt, Date.parse("2026-10-14T07:00:00Z"));
});

test("PT follows daylight saving at the target day boundary", () => {
  assert.equal(describeResetTiming(signal("Reset by EOD PT"), now).dueAt, Date.parse("2026-10-13T07:00:00Z"));
  assert.equal(describeResetTiming(signal("Reset by EOD PT", "2026-11-01T08:30:00Z"), now).dueAt, Date.parse("2026-11-02T08:00:00Z"));
  assert.equal(describeResetTiming(signal("Reset by EOD PST", "2026-12-13T01:00:00Z"), now).alternativeAt, Date.parse("2026-12-13T08:00:00Z"));
});

test("explicit times, tomorrow and relative windows retain their actual anchor", () => {
  const reply = describeResetTiming(signal("Landing within the next 2 hours", "2026-10-15T04:56:07Z"), Date.parse("2026-10-15T05:30:00Z"));
  assert.equal(reply.dueAt, Date.parse("2026-10-15T06:56:07Z"));
  assert.equal(reply.kind, "deadline");
  assert.equal(describeResetTiming(signal("We will reset at 8 PM PDT"), now).dueAt, Date.parse("2026-10-13T03:00:00Z"));
  assert.equal(describeResetTiming(signal("We will reset tomorrow at 8 PM PT"), now).dueAt, Date.parse("2026-10-14T03:00:00Z"));
  const relative = describeResetTiming(signal("We will reset within 2 hours"), now);
  assert.equal(relative.dueAt, Date.parse("2026-10-13T03:03:59Z"));
  assert.equal(relative.kind, "deadline");
  const expired = describeResetTiming(signal("We will reset within 2 hours"), now + 86_400_000);
  assert.equal(expired.dueAt, relative.dueAt);
  assert.match(expired.status, /已过/);
  assert.equal(describeResetTiming(signal("Reset at 2026-10-13T14:00:00+08:00"), now).dueAt, Date.parse("2026-10-13T06:00:00Z"));
});

test("missing timezone, unsupported date, absent schedule and completion do not fabricate a forecast", () => {
  for (const body of ["Reset by EOD", "Reset soon", "Reset at 25:00 UTC", "Reset October 15 at 8 PM PT", "We will reset on Thursday at 8 PM PT"]) {
    assert.equal(describeResetTiming(signal(body), now).dueAt, null, body);
  }
  assert.equal(describeResetTiming(null, now).dueAt, null);
  assert.equal(describeResetTiming(signal("Global reset landing by EOD PST", "bad-date"), now).dueAt, null);
  const complete = describeResetTiming(signal("Put the reset in the bag. All propagated.", undefined, "reset_confirmed"), now);
  assert.equal(complete.dueAt, null);
  assert.match(complete.status, /完成公告/);
  assert.match(describeResetOutlook(signal("Done and dusted", undefined, "reset_confirmed"), complete, [], now).advice, /本轮已确认完成/);
  assert.equal(classifyResetSignal("Reset at 8 PM PDT"), "reset_scheduled");
  assert.equal(classifyResetSignal("We are resetting Codex usage limits today."), "reset_scheduled");
});
