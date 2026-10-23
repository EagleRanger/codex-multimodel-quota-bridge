import assert from "node:assert/strict";
import test from "node:test";
import { parseVerifiedTiboPost, classifyTiboPost, buildTiboSignals, discoverResetPosts,
  fetchTiboReplies, createResetMonitor } from "../scripts/tibo-reset-monitor.mjs";
import { mergeResetSignals } from "../scripts/reset-event-state.mjs";
import { describeResetTiming } from "../vendor/codex-model-picker/src/reset-signal-timing.mjs";
import { describeResetCheck } from "../vendor/codex-model-picker/src/reset-presentation.mjs";

const ROOT = "2113492187770175603", REPLY = "2113492502355562875";
const NOW = Date.parse("2026-10-23T05:00:00Z"), PROFILE = "https://x.com/thsottiaux";
const rawRoot = { id_str: ROOT, user: { screen_name: "thsottiaux" }, created_at: "2026-10-23T04:46:19Z",
  text: "Day 18/ Decisions API is GA, OpenResponses joined the Linux Foundation, we shipped some performance improvements and Uber is going all-in on codex &amp; work. But yes… that’s a reset!" };
const rawReply = { id_str: REPLY, user: { screen_name: "thsottiaux" }, created_at: "2026-10-23T04:47:34Z",
  text: "Landing tomorrow before 10am PST together with a small ship.", in_reply_to_status_id_str: ROOT };
const root = () => parseVerifiedTiboPost(rawRoot, ROOT);
const reply = () => ({ ...parseVerifiedTiboPost(rawReply, REPLY), parent: root() });
const rootSignal = () => ({ eventId: "tibo:" + ROOT, rootEventId: "tibo:" + ROOT,
  category: "reset_scheduled", title: rawRoot.text.substring(0, 160), body: rawRoot.text,
  publishedAt: rawRoot.created_at, url: PROFILE + "/status/" + ROOT, context: [] });
const mistakenCache = () => ({ ...rootSignal(), category: "reset_confirmed" });
const signals = () => buildTiboSignals([{ items: [root(), reply()] }], NOW).signals;
const viewFor = (signal, now = NOW) => {
  const timing = describeResetTiming(signal, now);
  return { timing, view: describeResetCheck({ signals: [signal], sourceHealth: { ok: true } }, now, timing) };
};
const streamed = data => "<script>sink({value:" + JSON.stringify(JSON.stringify(data)) + "})</script>";
const pageTweet = raw => ({ __typename: "Tweet", rest_id: raw.id_str,
  core: { user_results: { result: { core: { screen_name: raw.user.screen_name } } } },
  details: { created_at_ms: Date.parse(raw.created_at), full_text: "Non-authoritative page excerpt" },
  legacy: { in_reply_to_status_id_str: raw.in_reply_to_status_id_str } });
function reader({ fakeReplyAuthor = false, failPage = false } = {}) {
  const calls = [];
  const read = async url => {
    calls.push(url);
    if (url === PROFILE) return streamed({ data: { user_result_by_screen_name: { result: { __typename: "User",
      profile_user_originals_timeline: { timeline: { instructions: [pageTweet(rawRoot)] } } } } } });
    if (url === PROFILE + "/status/" + ROOT) {
      if (failPage) throw Error("Fixture page unavailable");
      return streamed({ conversation: [pageTweet(rawRoot), pageTweet(rawReply)] });
    }
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, "https://cdn.syndication.twimg.com/tweet-result");
    const id = parsed.searchParams.get("id");
    if (id === ROOT) return rawRoot;
    if (id === REPLY) return fakeReplyAuthor ? { ...rawReply, user: { screen_name: "imposter" } } : rawReply;
    throw Error("Unexpected fixture URL: " + url);
  };
  return { calls, read };
}

test("real Day18 timing reply stays scheduled and belongs to the Day18 announcement", () => {
  assert.equal(classifyTiboPost(root()), "reset_scheduled");
  assert.equal(classifyTiboPost(reply()), "reset_scheduled");
  const result = signals();
  assert.equal(result.length, 2);
  assert.ok(result.every(s => s.classificationVersion === 1));
  assert.ok(result.every(s => s.rootEventId === "tibo:" + ROOT && s.category === "reset_scheduled"));
  assert.equal(result.at(-1).eventId, "tibo:" + REPLY);
  assert.equal(result.at(-1).context[0].body, rawRoot.text);
});

test("Day18 tomorrow is publication-local tomorrow, giving Beijing 10/24 02:00 with 01:00 alternative", () => {
  const latest = mergeResetSignals([], signals(), NOW)[0];
  const { timing, view } = viewFor(latest);
  assert.equal(timing.dueAt, Date.parse("2026-10-23T18:00:00Z"));
  assert.equal(timing.alternativeAt, Date.parse("2026-10-23T17:00:00Z"));
  assert.equal(timing.kind, "deadline");
  assert.equal(timing.expired, false);
  assert.match(timing.estimateLabel, /10[/-]24 02:00.*前/);
  assert.match(timing.note, /10[/-]24 01:00.*前/);
  assert.equal(view.showTiming, true);
  assert.equal(view.showForecast, true);
  assert.equal(view.completed, false);
  assert.match(view.summary, /10[/-]24 02:00.*前/);
  assert.doesNotMatch(view.summary, /12:46|12:47|已确认重置完成/);
});

test("the real reply remains visible after its deadline without claiming receipt or moving its time", () => {
  const latest = mergeResetSignals([], signals(), NOW)[0];
  const { timing, view } = viewFor(latest, Date.parse("2026-10-24T05:00:00Z"));
  assert.equal(timing.dueAt, Date.parse("2026-10-23T18:00:00Z"));
  assert.equal(timing.expired, true);
  assert.equal(view.expired, true);
  assert.equal(view.showTiming, true);
  assert.equal(view.showForecast, false);
  assert.equal(view.completed, false);
  assert.match(view.summary, /已过.*10[/-]24 02:00.*前/);
  assert.match(timing.status + " " + timing.note, /待.*确认|尚未.*确认/);
});

test("offline original verification discovers the actual Day18 reply, not page text", async () => {
  const { read, calls } = reader();
  const found = await discoverResetPosts([], NOW, read);
  assert.equal(found.discoveryOk, true);
  assert.equal(found.partial, false);
  const merged = mergeResetSignals([], buildTiboSignals(found.sources, NOW).signals, NOW);
  assert.equal(merged[0].eventId, "tibo:" + REPLY);
  assert.equal(merged[0].body, rawReply.text);
  assert.equal(viewFor(merged[0]).view.showTiming, true);
  assert.ok(calls.includes(PROFILE + "/status/" + ROOT));
  assert.ok(calls.some(url => url.includes("id=" + REPLY + "&")));
});

test("cached false completion cannot prevent discovery and replacement by verified Day18 timing", async () => {
  const previous = [mistakenCache()];
  const { read, calls } = reader();
  const found = await discoverResetPosts(previous, NOW, read);
  assert.ok(calls.includes(PROFILE + "/status/" + ROOT));
  const merged = mergeResetSignals(previous, buildTiboSignals(found.sources, NOW).signals, NOW);
  assert.equal(merged[0].eventId, "tibo:" + REPLY);
  assert.equal(merged[0].category, "reset_scheduled");
  assert.equal(merged[0].classificationVersion, 1);
  const { timing, view } = viewFor(merged[0]);
  assert.equal(view.completed, false);
  assert.equal(view.showTiming, true);
  assert.equal(view.showForecast, true);
  assert.equal(timing.dueAt, Date.parse("2026-10-23T18:00:00Z"));
});

test("higher semantic version can reclassify the identical event ID", () => {
  const newer = { ...rootSignal(), classificationVersion: 1 };
  const merged = mergeResetSignals([mistakenCache()], [newer], NOW);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].category, "reset_scheduled");
  assert.equal(merged[0].classificationVersion, 1);
});

test("missing or explicitly older semantic version cannot reverse the correction on the same event", () => {
  const current = { ...rootSignal(), classificationVersion: 1 };
  for (const stale of [mistakenCache(), { ...mistakenCache(), classificationVersion: 0 }]) {
    const merged = mergeResetSignals([current], [stale], NOW);
    assert.equal(merged[0].category, "reset_scheduled");
    assert.equal(merged[0].classificationVersion, 1);
  }
});

test("same semantic version still gives explicit completion priority", () => {
  const completed = { ...rootSignal(), category: "reset_confirmed", classificationVersion: 1 };
  const scheduled = { ...rootSignal(), classificationVersion: 1 };
  assert.equal(mergeResetSignals([completed], [scheduled], NOW)[0].category, "reset_confirmed");
  assert.equal(mergeResetSignals([scheduled], [completed], NOW)[0].category, "reset_confirmed");
});

test("a newer-version different-event timing reply cannot demote genuine completion", () => {
  // Synthetic explicit completion, deliberately a different ID from the timing reply.
  const done = { ...rootSignal(), eventId: "tibo:9991802", url: PROFILE + "/status/9991802",
    body: "Done.", category: "reset_confirmed", publishedAt: "2026-10-23T04:48:00Z" };
  const laterSchedule = { ...signals().at(-1), publishedAt: "2026-10-23T04:49:00Z" };
  const merged = mergeResetSignals([done], [laterSchedule], NOW);
  assert.equal(merged[0].eventId, done.eventId);
  assert.equal(merged[0].category, "reset_confirmed");
});

test("an explicit Done reply beats its announcement even after announcement reclassification", () => {
  const donePost = { ...parseVerifiedTiboPost({ id_str: "9991803", user: { screen_name: "thsottiaux" },
    text: "Done.", created_at: "2026-10-23T04:49:00Z", in_reply_to_status_id_str: REPLY }, "9991803"), parent: reply() };
  const incoming = buildTiboSignals([{ items: [donePost] }], NOW).signals;
  const merged = mergeResetSignals([mistakenCache()], incoming, NOW);
  assert.equal(merged[0].eventId, "tibo:9991803");
  assert.equal(merged[0].category, "reset_confirmed");
  assert.equal(merged[0].rootEventId, "tibo:" + ROOT);
  assert.equal(viewFor(merged[0]).view.showForecast, false);
  const repeated = mergeResetSignals(merged, signals(), NOW);
  assert.equal(repeated[0].eventId, "tibo:9991803");
  assert.equal(repeated[0].category, "reset_confirmed");
});

test("fake author cannot inject the real timing reply into a migrated cache", async () => {
  const { read } = reader({ fakeReplyAuthor: true });
  const found = await discoverResetPosts([mistakenCache()], NOW, read);
  assert.equal(found.partial, true);
  const merged = mergeResetSignals([mistakenCache()], buildTiboSignals(found.sources, NOW).signals, NOW);
  assert.notEqual(merged[0].eventId, "tibo:" + REPLY);
  assert.equal(merged[0].category, "reset_scheduled");
  assert.equal(viewFor(merged[0]).timing.dueAt, null);
});

test("reading recent confirmed cache conversations is not blocked by their cached category", async () => {
  const { read, calls } = reader();
  // Simulate a profile carrying only a cached completion; discovery must still inspect its thread.
  const normal = read;
  const bypass = async url => url === PROFILE ? (() => { throw Error("Fixture profile unavailable"); })() : normal(url);
  const found = await discoverResetPosts([mistakenCache()], NOW, bypass);
  assert.ok(calls.includes(PROFILE + "/status/" + ROOT));
  assert.ok(found.sources.some(source => source.items.some(item => item.eventId === "tibo:" + REPLY)));
});

test("isolated monitor migrates mistaken completion, persists timing and does not lose it on failure", async () => {
  let at = NOW, failing = false;
  const writes = [];
  const { read } = reader();
  const monitor = createResetMonitor({ load: async () => [mistakenCache()], clock: () => at,
    save: async value => writes.push(structuredClone(value)), observations: async () => ({ ok: true, observations: [] }),
    discover: async (previous, now) => {
      if (failing) throw Error("Fixture offline");
      return discoverResetPosts(previous, now, read);
    } });
  const migrated = await monitor.read();
  assert.equal(migrated.signals[0].eventId, "tibo:" + REPLY);
  assert.equal(migrated.refresh.status, "updated");
  assert.equal(writes.length, 1);
  at += 121000; failing = true;
  const failed = await monitor.read({ force: true });
  assert.equal(failed.refresh.status, "failed");
  assert.equal(failed.signals[0].eventId, "tibo:" + REPLY);
  assert.equal(failed.signals[0].category, "reset_scheduled");
  assert.equal(viewFor(failed.signals[0], at).timing.dueAt, Date.parse("2026-10-23T18:00:00Z"));
  assert.equal(writes.length, 1);
});
