import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyResetSignal, classifyTiboPost, parseVerifiedTiboPost, buildTiboSignals,
  resetEventRoot, createResetMonitor,
} from "../scripts/tibo-reset-monitor.mjs";
import { mergeResetSignals } from "../scripts/reset-event-state.mjs";
import { describeResetTiming } from "../vendor/codex-model-picker/src/reset-signal-timing.mjs";
import { describeResetCheck } from "../vendor/codex-model-picker/src/reset-presentation.mjs";

const ROOT17 = "2113162277688070445";
const REPLY17 = "2113162413008884099";
const ROOT18 = "2113492187770175603";
const NOW = Date.parse("2026-10-23T05:00:00Z");
const DAY18_TEXT = "Day 18/ Decisions API is GA, OpenResponses joined the Linux Foundation, we shipped some performance improvements and Uber is going all-in on codex &amp; work. But yes… that’s a reset!";
const raw18 = {
  id_str: ROOT18, user: { screen_name: "thsottiaux" },
  created_at: "2026-10-23T04:46:19Z", text: DAY18_TEXT,
};
const post18 = () => parseVerifiedTiboPost(raw18, ROOT18);
// Synthetic explicit-completion fixture, not a claim about a real Day18 post.
const DONE18 = "9990001801";
const donePost18 = () => ({ ...parseVerifiedTiboPost({ id_str: DONE18,
  user: { screen_name: "thsottiaux" }, created_at: "2026-10-23T04:59:00Z", text: "Done.",
  in_reply_to_status_id_str: ROOT18 }, DONE18), parent: post18() });
const oldSchedule = {
  eventId: "tibo:" + REPLY17, rootEventId: "tibo:" + ROOT17, category: "reset_scheduled",
  body: "Lands tomorrow before 10am PST.", title: "Lands tomorrow before 10am PST.",
  publishedAt: "2026-10-22T06:55:54Z", url: "https://x.com/thsottiaux/status/" + REPLY17,
  context: [{ url: "https://x.com/thsottiaux/status/" + ROOT17,
    body: "Day 17/ Bet you thought we forgot, but no, it’s reset day today.", publishedAt: "2026-10-22T06:55:22Z" }],
};
const payload = (signals, ok = true) => ({ signals, sourceHealth: { ok }, refresh: { status: "unchanged" } });
const render = (signal, now, ok = true) => {
  const timing = describeResetTiming(signal, now);
  return { timing, view: describeResetCheck(payload(signal ? [signal] : [], ok), now, timing) };
};
const found = items => ({ sources: [{ items, discovery: true, discoverySource: "https://x.com/thsottiaux" }],
  errors: [], discoveryOk: true, partial: false });

test("verified real Day18 affirmative announcement is scheduled, not completed, with an independent root", () => {
  const post = post18();
  assert.equal(classifyResetSignal(DAY18_TEXT), "reset_scheduled");
  assert.equal(classifyTiboPost(post), "reset_scheduled");
  assert.equal(resetEventRoot(post), "tibo:" + ROOT18);
  const signals = buildTiboSignals([{ items: [post] }], NOW).signals;
  assert.equal(signals.length, 1);
  assert.equal(signals[0].category, "reset_scheduled");
  assert.equal(signals[0].classificationVersion, 1);
  assert.equal(signals[0].rootEventId, "tibo:" + ROOT18);
  assert.deepEqual(signals[0].context, []);
  assert.equal(signals[0].parent, null);
  assert.equal(signals[0].association, null);
  assert.equal(signals[0].publishedAt, raw18.created_at.replace("Z", ".000Z"));
});

for (const text of ["Day 18/ That's a reset!", "Day 18/ That is a reset.", "Day 18/ This is a reset!", "Day 18/ It's a reset.",
  "Day 18/ Performance improvements shipped. But yes… that’s a reset!"]) {
  test("independent affirmative clause announces but does not confirm completion: " + text, () => {
    assert.equal(classifyResetSignal(text), "reset_scheduled");
  });
}

for (const text of [
  "That's a reset?", "Is this a reset?", "Day 18/ That’s a reset, right?",
  "That's not a reset.", "That is not a reset.", "This isn't a reset.", "It's not a reset.",
  "If that’s a reset, we should announce it.", "If this is a reset, enjoy it.",
  "Maybe that’s a reset.", "Perhaps this is a reset.",
  "Tomorrow, that’s a reset.", "That will be a reset.", "We plan to say that’s a reset tomorrow.",
  'Someone said "that’s a reset!"', 'Day 18/ The phrase "that’s a reset" is not an announcement.',
  "A user asked: ‘that’s a reset?’", "Someone said that's a reset, but we have not confirmed it.",
  "`That’s a reset!` is an example, not an announcement.",
  "If we finish tomorrow, that is a reset.", "That’s a reset! Or is it?",
  "That’s a reset password link.", "This is a reset card.", "It's a reset credit.",
  "That’s a reset button for your router.",
  "That’s a reset! Not really.",
]) {
  test("does not confirm non-announcement: " + text, () => {
    assert.notEqual(classifyResetSignal(text), "reset_confirmed");
    assert.notEqual(classifyTiboPost({ ...post18(), body: text, title: text }), "reset_confirmed");
    const contextual = "Day 18/ " + text;
    assert.notEqual(classifyResetSignal(contextual), "reset_confirmed", contextual);
    assert.notEqual(classifyTiboPost({ ...post18(), body: contextual, title: contextual }), "reset_confirmed", contextual);
  });
}

for (const text of ["That's a reset!", "That is a reset.", "This is a reset!", "It's a reset."]) {
  test("bare affirmation without Day or Codex subject stays unconfirmed: " + text, () => {
    assert.notEqual(classifyResetSignal(text), "reset_confirmed");
    assert.notEqual(classifyTiboPost({ ...post18(), body: text, title: text }), "reset_confirmed");
  });
}

test("merge selects the new independent Day18 announcement without inventing completion", () => {
  const incoming = buildTiboSignals([{ items: [post18()] }], NOW).signals;
  const merged = mergeResetSignals([oldSchedule], incoming, NOW);
  assert.equal(merged[0].eventId, "tibo:" + ROOT18);
  assert.equal(merged[0].rootEventId, "tibo:" + ROOT18);
  assert.equal(merged[0].category, "reset_scheduled");
  assert.ok(merged.some(s => s.eventId === oldSchedule.eventId));
  assert.notEqual(merged[0].rootEventId, oldSchedule.rootEventId);
  const { timing, view } = render(merged[0], NOW);
  assert.equal(view.completed, false);
  assert.equal(view.showForecast, true);
  assert.equal(view.showTiming, true);
  assert.equal(view.expired, false);
  assert.equal(timing.expired, false);
  assert.equal(timing.dueAt, null);
  assert.match(view.summary, /预告/);
  assert.doesNotMatch(view.summary, /已确认重置完成|02:00|01:00/);
});

test("future announcement shows its deadline without confusing publication with arrival", () => {
  const { timing, view } = render(oldSchedule, Date.parse("2026-10-22T16:00:00Z"));
  assert.equal(timing.expired, false);
  assert.equal(view.expired, false);
  assert.equal(view.completed, false);
  assert.equal(view.showTiming, true);
  assert.equal(view.showForecast, true);
  assert.equal(timing.dueAt, Date.parse("2026-10-22T18:00:00Z"));
  assert.match(view.summary, /10[/-]23 02:00.*前/);
  assert.doesNotMatch(view.summary, /14:55|已确认|时间已过/);
});

test("the earlier DST alternative alone does not expire the later literal PST deadline", () => {
  const { timing, view } = render(oldSchedule, Date.parse("2026-10-22T17:30:00Z"));
  assert.equal(timing.alternativeAt, Date.parse("2026-10-22T17:00:00Z"));
  assert.equal(timing.expired, false);
  assert.equal(view.showForecast, true);
});

test("at the deadline an unconfirmed announcement expires without becoming completion", () => {
  const { timing, view } = render(oldSchedule, Date.parse("2026-10-22T18:00:00Z"));
  assert.equal(timing.expired, true);
  assert.equal(view.expired, true);
  assert.equal(view.completed, false);
  assert.equal(view.showTiming, true);
  assert.equal(view.showForecast, false);
  assert.match(view.summary, /已过/);
  assert.match(view.summary, /10[/-]23 02:00.*前/);
  assert.match(timing.status + " " + timing.note, /待.*确认|尚未.*确认/);
  assert.doesNotMatch(view.summary, /已确认重置完成|已有完成公告/);
  assert.equal(oldSchedule.category, "reset_scheduled");
});

test("expired timing remains anchored and visible as evidence but not a renewed prediction", () => {
  const first = render(oldSchedule, Date.parse("2026-10-22T18:00:01Z"));
  const later = render(oldSchedule, NOW);
  assert.equal(later.timing.dueAt, first.timing.dueAt);
  assert.equal(later.timing.alternativeAt, first.timing.alternativeAt);
  assert.equal(later.timing.expired, true);
  assert.equal(later.view.showTiming, true);
  assert.equal(later.view.showForecast, false);
  assert.match(later.view.summary, /已过/);
  assert.match(later.timing.status + " " + later.timing.note, /待.*确认|尚未.*确认/);
});

test("failed refresh keeps expiration visible while distinguishing the source failure", () => {
  const { timing, view } = render(oldSchedule, NOW, false);
  assert.equal(timing.expired, true);
  assert.equal(view.expired, true);
  assert.equal(view.completed, false);
  assert.equal(view.showForecast, false);
  assert.match(view.summary, /已过/);
  assert.match(timing.status + " " + timing.note, /待.*确认|尚未.*确认/);
  assert.match(view.feedback, /刷新失败.*保留/);
});

test("historical expired announcements keep their exact timing but never re-open forecast", () => {
  const { view } = render(oldSchedule, Date.parse("2026-10-25T07:00:00Z"));
  assert.equal(view.historical, true);
  assert.equal(view.completed, false);
  assert.equal(view.showTiming, true);
  assert.match(view.summary, /已过.*10[/-]23 02:00.*前/);
  assert.equal(view.showForecast, false);
});

test("no announcement has no expired state, timing panel or completion", () => {
  const { timing, view } = render(null, NOW);
  assert.equal(timing.expired, false);
  assert.equal(view.expired, false);
  assert.equal(view.completed, false);
  assert.equal(view.showTiming, false);
  assert.equal(view.showForecast, false);
});

test("isolated lifecycle advances future to expired to an explicit Done fixture without false completion", async () => {
  let at = Date.parse("2026-10-22T16:00:00Z"), mode = "old";
  const saves = [];
  const monitor = createResetMonitor({ clock: () => at, load: async () => [oldSchedule],
    save: async signals => saves.push(structuredClone(signals)),
    observations: async () => ({ ok: true, observations: [] }),
    discover: async () => mode === "new" ? found([donePost18()]) : found([]) });
  const future = await monitor.read();
  assert.equal(render(future.signals[0], at).view.showForecast, true);
  at = Date.parse("2026-10-22T18:01:00Z");
  const expired = await monitor.read({ force: true });
  assert.equal(expired.signals[0].category, "reset_scheduled");
  assert.equal(render(expired.signals[0], at).view.expired, true);
  assert.equal(render(expired.signals[0], at).view.showForecast, false);
  assert.equal(saves.length, 0);
  at = NOW; mode = "new";
  const confirmed = await monitor.read({ force: true });
  assert.equal(confirmed.refresh.status, "updated");
  assert.equal(confirmed.signals[0].eventId, "tibo:" + DONE18);
  assert.equal(confirmed.signals[0].rootEventId, "tibo:" + ROOT18);
  const finalView = render(confirmed.signals[0], at).view;
  assert.equal(finalView.completed, true);
  assert.equal(finalView.showTiming, false);
  assert.equal(finalView.showForecast, false);
  assert.match(finalView.summary, /已确认重置完成/);
  assert.equal(saves.length, 1);
});

test("source failure and then stale announcement data cannot roll explicit completion back", async () => {
  let at = NOW, mode = "new";
  const monitor = createResetMonitor({ clock: () => at, load: async () => [oldSchedule], save: async () => {},
    observations: async () => ({ ok: true, observations: [] }), discover: async () => {
      if (mode === "failed") throw Error("Fixture offline");
      return mode === "new" ? found([donePost18()]) : found([post18()]);
    } });
  const initial = await monitor.read();
  assert.equal(initial.signals[0].eventId, "tibo:" + DONE18);
  const lastSuccessAt = initial.sourceHealth.lastSuccessAt;
  at += 121000; mode = "failed";
  const failed = await monitor.read({ force: true });
  assert.equal(failed.refresh.status, "failed");
  assert.equal(failed.sourceHealth.lastSuccessAt, lastSuccessAt);
  assert.equal(failed.signals[0].eventId, "tibo:" + DONE18);
  const failedView = render(failed.signals[0], at, false).view;
  assert.equal(failedView.completed, true);
  assert.equal(failedView.showForecast, false);
  assert.equal(failedView.showTiming, false);
  at += 121000; mode = "stale";
  const stale = await monitor.read({ force: true });
  assert.equal(stale.signals[0].eventId, "tibo:" + DONE18);
  assert.equal(stale.signals[0].category, "reset_confirmed");
  assert.equal(stale.refresh.status, "unchanged");
});
