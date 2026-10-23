import assert from "node:assert/strict";
import test from "node:test";
import {parseVerifiedTiboPost, fetchVerifiedTiboThread, classifyTiboPost,
  classifyResetSignal, buildTiboSignals, createTiboReader} from "../scripts/quota-dashboard.mjs";
import {mergeResetSignals} from "../scripts/reset-event-state.mjs";
import {describeResetTiming, describeResetOutlook} from "../vendor/codex-model-picker/src/reset-signal-timing.mjs";

const now = Date.parse("2026-10-19T02:00:00Z");
const raw = (id,text,at,extra={}) => ({id_str:id,text,created_at:at,user:{screen_name:"thsottiaux"},...extra});
const original = raw("2111492673890824348","Day 13/ Le limit reset","2026-10-17T16:20:57Z");
const timing = raw("2111492738025959922","Landing sometime today by EOD PST","2026-10-17T16:21:13Z",{in_reply_to_status_id_str:original.id_str});
const done = raw("2111566005684289735","Done","2026-10-17T21:12:21Z");
const parse = t => parseVerifiedTiboPost(t,t.id_str);
const root = parse(original), when = {...parse(timing),parent:root}, finish = parse(done);
const infer = (items,completionIds=[finish.eventId]) => buildTiboSignals([{items,completionIds}],now).signals;
const final = items => mergeResetSignals([],infer(items),now)[0];

test("Day13 real standalone completion is associated but explicitly remains inferred", () => {
  assert.equal(classifyResetSignal(original.text),"reset_scheduled");
  assert.equal(classifyTiboPost(when),"reset_scheduled");
  assert.equal(classifyTiboPost(finish),null);
  const result = final([root,when,finish]);
  assert.equal(result.category,"reset_contextual");
  assert.equal(result.rootEventId,root.eventId);
  assert.equal(result.eventId,finish.eventId);
  assert.deepEqual(result.context.map(p=>p.body),[timing.text,original.text]);
  assert.equal(result.association.kind,"contextual");
  assert.equal(result.publishedAt,done.created_at.replace("Z",".000Z"));
  const info = describeResetTiming(result,now);
  assert.equal(info.status,"出现完成信号");
  assert.match(info.originalTiming,/EOD PST/);
  assert.match(info.estimateLabel,/10\/18 16:00/);
  assert.match(describeResetOutlook(result,info,[],now).advice,/不要再把/);
});

test("detached completion requires a unique verified pending event and linked timing", () => {
  const negatives = [
    [finish], [root,finish], [root,{...when,parent:undefined},finish],
    [root,when,{...finish,verified:false}], [root,when,{...finish,replyToId:"999"}],
    [root,when,{...finish,quoteId:"999"}], [root,when,{...finish,contextUnavailable:true}],
    [root,when,{...finish,body:"Not done"}],
    [root,when,{...finish,publishedAt:when.publishedAt-1}],
    [root,when,{...finish,publishedAt:when.publishedAt+25*3600000}],
    [root,when,finish,{...root,eventId:"tibo:99",url:"https://x.com/thsottiaux/status/99",publishedAt:root.publishedAt+1000}],
    [root,when,{...root,eventId:"tibo:98",body:"Feature release landing soon",publishedAt:when.publishedAt+1000},finish],
    [root,when,{...when,eventId:"tibo:97",body:"Not landing today, cancelled",publishedAt:when.publishedAt+1000},finish],
    [root,{...when,parent:{...root,verified:false}},finish],
  ];
  for (const items of negatives) assert.ok(!infer(items).some(s=>s.category==="reset_contextual"),JSON.stringify(items));
  assert.ok(infer([root,when,finish],[]).some(s=>s.category==="reset_contextual"),"verified context does not depend on a third-party classifier");
});

test("cards banter, follower condition, and tentative replies do not start another reset", () => {
  for (const text of [
    "People have escaped the TL and are asking me for resets on the street now. I’ll make little cards to hand out",
    "@littlelion_love We’ll see","When will there be a reset?","Day 13/ Reset card",
    "Day 13/ Le limit reset not today","Reset my password. It's done.",
  ]) assert.equal(classifyResetSignal(text),null,text);
  const joke = parse(raw("9","People ask me for resets on the street. I’ll make little cards to hand out","2026-10-18T20:34:06Z"));
  assert.equal(final([root,when,finish,joke]).eventId,finish.eventId);
});

test("richer verified context wins regardless of source order", () => {
  const shallow = {...when,parent:undefined};
  for (const sources of [[{items:[shallow]},{items:[when,finish],completionIds:[finish.eventId]}],
    [{items:[when,finish],completionIds:[finish.eventId]},{items:[shallow]}]]) {
    const s = mergeResetSignals([],buildTiboSignals(sources,now).signals,now)[0];
    assert.equal(s.category,"reset_contextual"); assert.equal(s.context.length,2);
  }
});

test("explicit unrelated links are never replaced by temporal context", async () => {
  const unrelated = raw("8","A feature rollout","2026-10-17T20:00:00Z");
  const linked = await fetchVerifiedTiboThread(done.id_str,async url => url.includes("id="+done.id_str+"&")
    ? {...done,in_reply_to_status_id_str:"8"} : unrelated);
  assert.ok(!infer([root,when,linked]).some(s=>s.category==="reset_contextual"));
  const direct = {...finish,parent:when,replyToId:when.eventId.slice(5)};
  const s = final([root,when,direct]);
  assert.equal(s.category,"reset_confirmed");
  assert.equal(s.association,null);
});

test("same event retains inference over old schedules and upgrades only with direct evidence", () => {
  const inferred = final([root,when,finish]);
  const schedule = final([root,when]);
  const confirmed = {...inferred,category:"reset_confirmed",association:null};
  assert.equal(mergeResetSignals([inferred],[schedule],now)[0].category,"reset_contextual");
  assert.equal(mergeResetSignals([confirmed],[inferred],now)[0].category,"reset_confirmed");
  assert.equal(mergeResetSignals([inferred],[confirmed],now)[0].category,"reset_confirmed");
  assert.equal(mergeResetSignals([inferred],[],now)[0].context.length,2);
});

test("own-account observation on the root survives a different completion-post ID", () => {
  const s = final([root,when,finish]);
  const record = {eventId:root.eventId,eventType:"direct_reset",kind:"own_account",
    announcedAt:original.created_at,observedAt:"2026-10-17T20:00:00Z",summary:"本人已看到恢复"};
  const result = describeResetOutlook(s,describeResetTiming(s,now),[record],now);
  assert.match(result.label,/你的反馈/);
});


test("per-poll reader deduplicates requests and bounds bytes and count", async () => {
  let count=0;
  const read = createTiboReader(async()=>{count++;return new Response('{"ok":true}');});
  const [a,b] = await Promise.all([read("same"),read("same")]);
  assert.deepEqual(a,b);assert.equal(count,1);
  for (let i=0;i<27;i++) await read("url"+i);
  await assert.rejects(read("excess"),/budget/);
  const huge = createTiboReader(async()=>new Response(" ".repeat(2*1024*1024+1)));
  await assert.rejects(huge("huge"),/size limit/);
});
