import assert from "node:assert/strict";
import test from "node:test";
import {
  parseXReplyIds, fetchTiboReplies, discoverResetPosts, buildTiboSignals,
  classifyTiboPost, parseVerifiedTiboPost, createResetMonitor,
} from "../scripts/tibo-reset-monitor.mjs";
import { mergeResetSignals } from "../scripts/reset-event-state.mjs";
import { describeResetTiming } from "../vendor/codex-model-picker/src/reset-signal-timing.mjs";
import { describeResetCheck } from "../vendor/codex-model-picker/src/reset-presentation.mjs";

const ROOT = "2113162277688070445";
const REPLY = "2113162413008884099";
const NOW = Date.parse("2026-10-22T07:00:00Z");
const PROFILE = "https://x.com/thsottiaux";
const rootRaw = {
  id_str: ROOT, user: { screen_name: "thsottiaux" }, created_at: "2026-10-22T06:55:22Z",
  text: "Day 17/ Bet you thought we forgot, but no, it’s reset day today.\n\nAlso good time to remind you to get Daybreak Blue access, it only takes 15 mins and you don’t want to have to do it in the middle of an incident.",
};
const replyRaw = {
  id_str: REPLY, user: { screen_name: "thsottiaux" }, created_at: "2026-10-22T06:55:54Z",
  text: "Lands tomorrow before 10am PST.", in_reply_to_status_id_str: ROOT,
};
const rootPost = () => parseVerifiedTiboPost(rootRaw, ROOT);
const official = (id, text, parent = ROOT, at = "2026-10-22T06:56:00Z", author = "thsottiaux") => ({
  id_str: id, user: { screen_name: author }, created_at: at, text,
  ...(parent ? { in_reply_to_status_id_str: parent } : {}),
});
const pageTweet = (raw, overrides = {}) => ({
  __typename: "Tweet", rest_id: raw.id_str,
  core: { user_results: { result: { core: { screen_name: raw.user.screen_name } } } },
  details: { created_at_ms: Date.parse(raw.created_at), full_text: "Untrusted page text" },
  legacy: { in_reply_to_status_id_str: raw.in_reply_to_status_id_str }, ...overrides,
});
const streamed = data => "<script>sink({value:" + JSON.stringify(JSON.stringify(data)) + "})</script>";
const conversation = raws => streamed({ conversation: raws.map(raw => pageTweet(raw)) });
const profile = raws => streamed({ data: { user_result_by_screen_name: { result: {
  __typename: "User", profile_user_originals_timeline: { timeline: { instructions: raws.map(raw => pageTweet(raw)) } },
} } } });
function fixtureReader({ pages = new Map([[ROOT, conversation([rootRaw, replyRaw])]]),
  originals = [rootRaw, replyRaw], profileRaw = [rootRaw], failedIds = [] } = {}) {
  const calls = [];
  const byId = new Map(originals.map(raw => [raw.id_str, raw]));
  const read = async url => {
    calls.push(url);
    if (url === PROFILE) return profile(profileRaw);
    if (url.startsWith(PROFILE + "/status/")) {
      const id = url.slice((PROFILE + "/status/").length);
      if (!pages.has(id)) throw Error("Fixture conversation unavailable");
      const page = pages.get(id);
      if (page instanceof Error) throw page;
      return page;
    }
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, "https://cdn.syndication.twimg.com/tweet-result");
    const id = parsed.searchParams.get("id");
    if (failedIds.includes(id) || !byId.has(id)) throw Error("Fixture original unavailable: " + id);
    return byId.get(id);
  };
  return { read, calls };
}

test("conversation finds direct and nested self-replies only through explicit edges", () => {
  const nested = official("300", "Lands within 2 hours.", REPLY);
  const ids = parseXReplyIds(conversation([nested, rootRaw, replyRaw]), ROOT, NOW);
  assert.deepEqual(ids, ["300", REPLY]);
});

test("conversation excludes other authors, unrelated same-author posts and wrong roots", () => {
  const outsider = official("301", "Lands before 10am PST.", ROOT, undefined, "someone_else");
  const viaOutsider = official("302", "Lands before 10am PST.", "301");
  const unrelated = official("303", "Lands before 10am PST.", null);
  const wrongRoot = official("304", "Lands before 10am PST.", "999");
  assert.deepEqual(parseXReplyIds(conversation([rootRaw, outsider, viaOutsider, unrelated, wrongRoot, replyRaw]), ROOT, NOW), [REPLY]);
});

test("reply discovery enforces age, future, 72h and three-edge bounds", () => {
  const chain = [official("311", "One", ROOT), official("312", "Two", "311"),
    official("313", "Three", "312"), official("314", "Four", "313")];
  const future = official("315", "Future", ROOT, "2026-10-22T08:00:00Z");
  const tooLate = official("316", "Late", ROOT, "2026-10-25T07:00:00Z");
  const beforeRoot = official("317", "Earlier", ROOT, "2026-10-22T06:00:00Z");
  assert.deepEqual(new Set(parseXReplyIds(conversation([rootRaw, ...chain, future, tooLate, beforeRoot]), ROOT, NOW)), new Set(["311", "312", "313"]));
});

test("conversation parser never executes scripts and rejects invalid or missing roots", () => {
  const poison = "<script>globalThis.TIBO_TIMING_POISON=true</script>";
  assert.deepEqual(parseXReplyIds(conversation([rootRaw, replyRaw]) + poison, ROOT, NOW), [REPLY]);
  assert.equal(globalThis.TIBO_TIMING_POISON, undefined);
  assert.throws(() => parseXReplyIds(conversation([replyRaw]), ROOT, NOW), /root unavailable/);
  assert.throws(() => parseXReplyIds(conversation([rootRaw]), "bad-id", NOW), /Invalid/);
  assert.throws(() => parseXReplyIds(" ".repeat(2 * 1024 * 1024 + 1), ROOT, NOW), /size limit/);
});

test("reply text and parent chain come from independently verified X originals", async () => {
  const { read, calls } = fixtureReader();
  const result = await fetchTiboReplies(ROOT, read, NOW);
  assert.equal(result.verificationPartial, false);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].body, replyRaw.text);
  assert.equal(result.items[0].parent.body, rootRaw.text);
  assert.ok(calls.some(url => url.includes("id=" + REPLY + "&")));
  assert.ok(calls.some(url => url.includes("id=" + ROOT + "&")));
});

test("verified nested self-reply retains the root and intermediate context", async () => {
  const nested = official("320", "Lands no later than 10am PST.", REPLY);
  const { read } = fixtureReader({ originals: [rootRaw, replyRaw, nested], pages: new Map([[ROOT, conversation([rootRaw, replyRaw, nested])]]) });
  const result = await fetchTiboReplies(ROOT, read, NOW);
  const item = result.items.find(p => p.eventId === "tibo:320");
  assert.equal(result.verificationPartial, false);
  assert.equal(item.parent.parent.eventId, "tibo:" + ROOT);
  assert.equal(buildTiboSignals([{ items: [item] }], NOW).signals.at(-1).rootEventId, "tibo:" + ROOT);
});

test("a forged page author cannot override an imposter in the original", async () => {
  const imposter = { ...replyRaw, user: { screen_name: "imposter" } };
  const { read } = fixtureReader({ originals: [rootRaw, imposter] });
  const result = await fetchTiboReplies(ROOT, read, NOW);
  assert.deepEqual(result.items, []);
  assert.equal(result.verificationPartial, true);
});

test("a page-linked reply whose original points elsewhere is not accepted", async () => {
  const elsewhere = official("999", "Nothing about resets.", null);
  const { read } = fixtureReader({ originals: [rootRaw, { ...replyRaw, in_reply_to_status_id_str: "999" }, elsewhere] });
  const result = await fetchTiboReplies(ROOT, read, NOW);
  assert.deepEqual(result.items, []);
  assert.equal(result.verificationPartial, true);
});

test("a parent with an imposter original cannot supply reset context", async () => {
  const { read } = fixtureReader({ originals: [{ ...rootRaw, user: { screen_name: "imposter" } }, replyRaw] });
  const result = await fetchTiboReplies(ROOT, read, NOW);
  assert.deepEqual(result.items, []);
  assert.equal(result.verificationPartial, true);
});

test("negated timing replies never become reset or completion signals", () => {
  for (const text of ["Not landing before 10am PST.", "Lands tomorrow before 10am PST, but no reset.",
    "Never lands before 10am PST.", "Lands tomorrow before 10am PST, delayed."]) {
    assert.equal(classifyTiboPost({ ...rootPost(), body: text, eventId: "tibo:330", parent: rootPost() }), null, text);
  }
});

test("future timing replies remain scheduled rather than confirmed", () => {
  for (const text of [replyRaw.text, "Lands no later than 10am PST.", "Landing in 2 hours."]) {
    assert.equal(classifyTiboPost({ ...rootPost(), body: text, eventId: "tibo:331", parent: rootPost() }), "reset_scheduled", text);
  }
  assert.equal(classifyTiboPost({ ...rootPost(), body: replyRaw.text, parent: undefined }), null);
});

test("real Day17 case discovers, classifies, merges and resolves tomorrow in publication-local date", async () => {
  const { read, calls } = fixtureReader();
  const discovered = await discoverResetPosts([], NOW, read);
  assert.equal(discovered.discoveryOk, true);
  assert.equal(discovered.partial, false);
  const built = buildTiboSignals(discovered.sources, NOW).signals;
  assert.equal(built.length, 2);
  assert.ok(built.every(s => s.category === "reset_scheduled" && s.rootEventId === "tibo:" + ROOT));
  const merged = mergeResetSignals([], built, NOW);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].eventId, "tibo:" + REPLY);
  assert.equal(merged[0].context[0].body, rootRaw.text);
  const timing = describeResetTiming(merged[0], NOW);
  assert.equal(timing.kind, "deadline");
  assert.equal(new Date(timing.dueAt).toISOString(), "2026-10-22T18:00:00.000Z");
  assert.equal(new Date(timing.alternativeAt).toISOString(), "2026-10-22T17:00:00.000Z");
  assert.match(timing.estimateLabel, /10[/-]23 02:00.*前/);
  assert.match(timing.note, /10[/-]23 01:00.*前/);
  const presentation = describeResetCheck({ signals: merged, sourceHealth: { ok: true }, refresh: { status: "updated" } }, NOW, timing);
  assert.match(presentation.summary, /重置预告.*10[/-]23 02:00.*前/);
  assert.doesNotMatch(presentation.summary, /14:55/);
  assert.ok(calls.includes(PROFILE + "/status/" + ROOT));
});

test("refresh does not move the original timing deadline or local tomorrow date", async () => {
  const { read } = fixtureReader();
  const found = await discoverResetPosts([], NOW, read);
  const signal = mergeResetSignals([], buildTiboSignals(found.sources, NOW).signals, NOW)[0];
  const first = describeResetTiming(signal, NOW);
  const refreshed = describeResetTiming(signal, Date.parse("2026-10-24T07:00:00Z"));
  assert.equal(refreshed.dueAt, first.dueAt);
  assert.equal(refreshed.alternativeAt, first.alternativeAt);
  assert.match(refreshed.status, /已过/);
});

test("Daybreak's incidental 15 mins does not become the root reset deadline", () => {
  const timing = describeResetTiming({ ...rootPost(), category: "reset_scheduled", publishedAt: rootRaw.created_at }, NOW);
  assert.equal(timing.kind, "unknown");
  assert.equal(timing.dueAt, null);
  assert.equal(timing.alternativeAt, null);
});

test("before and no later than are deadlines while around is an estimate", () => {
  for (const [phrase, kind] of [["before", "deadline"], ["no later than", "deadline"], ["around", "estimate"]]) {
    const timing = describeResetTiming({ body: `Lands tomorrow ${phrase} 10am PST.`, category: "reset_scheduled", publishedAt: replyRaw.created_at }, NOW);
    assert.equal(timing.kind, kind);
    assert.equal(new Date(timing.dueAt).toISOString(), "2026-10-22T18:00:00.000Z");
  }
});

test("failed conversation page is explicitly partial, not complete no-news", async () => {
  const { read } = fixtureReader({ pages: new Map([[ROOT, Error("Fixture page failure")]]) });
  const result = await discoverResetPosts([], NOW, read);
  assert.equal(result.partial, true);
  assert.equal(result.discoveryOk, false);
  assert.match(result.errors.join(";"), /时间回复.*Fixture page failure/);
  assert.equal(buildTiboSignals(result.sources, NOW).signals[0].eventId, "tibo:" + ROOT);
});

test("captured timing reply with unavailable original is explicitly partial", async () => {
  const { read } = fixtureReader({ failedIds: [REPLY] });
  const result = await discoverResetPosts([], NOW, read);
  assert.equal(result.partial, true);
  assert.equal(result.discoveryOk, false);
  assert.match(result.errors.join(";"), /时间回复/);
});

test("conversation containing only the root cannot claim complete reply coverage", async () => {
  const { read } = fixtureReader({ pages: new Map([[ROOT, conversation([rootRaw])]]) });
  const result = await discoverResetPosts([], NOW, read);
  assert.equal(result.partial, true);
  // Reading a valid page succeeded; incomplete reply coverage is not a network failure.
  assert.equal(result.discoveryOk, true);
  assert.match(result.errors.join(";"), /时间回复/);
});

test("isolated monitor stores the timing reply once and preserves it through refresh", async () => {
  let at = NOW;
  const writes = [];
  const { read } = fixtureReader();
  const monitor = createResetMonitor({ load: async () => [], save: async signals => writes.push(signals),
    observations: async () => ({ ok: true, observations: [] }), clock: () => at,
    discover: (previous, now) => discoverResetPosts(previous, now, read) });
  const first = await monitor.read();
  assert.equal(first.refresh.status, "updated");
  assert.equal(first.signals[0].eventId, "tibo:" + REPLY);
  const firstDue = describeResetTiming(first.signals[0], at).dueAt;
  at += 121000;
  const second = await monitor.read({ force: true });
  assert.equal(second.refresh.status, "unchanged");
  assert.equal(describeResetTiming(second.signals[0], at).dueAt, firstDue);
  assert.equal(writes.length, 1);
});
