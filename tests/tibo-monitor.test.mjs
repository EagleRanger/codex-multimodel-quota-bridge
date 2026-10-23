import assert from "node:assert/strict";
import test from "node:test";
import {createResetMonitor,parseXProfileIds,fetchTiboProfile,discoverResetPosts,
  classifyResetSignal,parseVerifiedTiboPost,fetchVerifiedTiboThread,buildTiboSignals} from "../scripts/tibo-reset-monitor.mjs";
import {describeResetCheck,createResetRefreshController,nextResetCheckDelay} from "../vendor/codex-model-picker/src/reset-presentation.mjs";

const now=Date.parse("2026-10-20T07:00:00Z");
const raw={id_str:"2112432076767289678",user:{screen_name:"thsottiaux"},
  text:"Day 15/ Nevermind, we're still cooking... and reset. Enjoy.",created_at:"2026-10-20T06:33:48Z",
  quoted_tweet:{id_str:"2112268918681485431",user:{screen_name:"thsottiaux"},
    text:"Day 15/ We're cooked",created_at:"2026-10-19T19:45:28Z"}};
const item=parseVerifiedTiboPost(raw,raw.id_str);
const old={eventId:"tibo:2111566005684289735",rootEventId:"tibo:2111492673890824348",
  category:"reset_contextual",body:"Done",publishedAt:"2026-10-17T21:12:21Z",
  url:"https://x.com/thsottiaux/status/2111566005684289735"};
const found=(items=[item])=>({sources:[{items,discovery:true,discoverySource:"https://x.com/thsottiaux"}],
  errors:[],discoveryOk:true,partial:false});
const defaults={load:async()=>[],save:async()=>{},observations:async()=>({ok:true,observations:[]}),clock:()=>now};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const tweet=(id=raw.id_str,author="thsottiaux",at=Date.parse(raw.created_at))=>({
  __typename:"Tweet",rest_id:id,core:{user_results:{result:{core:{screen_name:author}}}},
  details:{created_at_ms:at,full_text:"Untrusted profile excerpt; original is authoritative"},
});
const profile=posts=>{
  const data={data:{user_result_by_screen_name:{result:{__typename:"User",
    profile_user_originals_timeline:{timeline:{instructions:posts}}}}}};
  return "<script>sink({value:"+JSON.stringify(JSON.stringify(data))+"})</script>";
};

test("real Day15 correction is completed, retains quoted prior post, and is not a fixed-title match",async()=>{
  const post=await fetchVerifiedTiboThread(raw.id_str,async()=>raw);
  const result=buildTiboSignals([{items:[post]}],now).signals[0];
  assert.equal(result.category,"reset_confirmed");
  assert.equal(result.eventId,item.eventId);
  assert.equal(result.context[0].body,"Day 15/ We're cooked");
  assert.equal(classifyResetSignal(raw.quoted_tweet.text),null);
  for(const text of [
    "Day 15/ Still cooking and no reset. Enjoy.",
    "Day 15/ Should we reset? Enjoy.",
    "Day 15/ If we reset. Enjoy.",
    "Day 15/ Reset my password. Enjoy.",
    "Day 15/ A reset card. Enjoy.",
  ]) assert.notEqual(classifyResetSignal(text),"reset_confirmed",text);
  assert.equal(classifyResetSignal("Day 15/ We will reset. Enjoy."),"reset_scheduled");
});

test("X profile parser decodes data without script execution and excludes other authors and stale posts",()=>{
  const html=profile([tweet(),tweet("1","imposter"),tweet("2","thsottiaux",now-15*86400000),
    tweet("3","thsottiaux",now+120000)])+"<script>globalThis.POISON=true</script>";
  assert.deepEqual(parseXProfileIds(html,now),[raw.id_str]);
  assert.equal(globalThis.POISON,undefined);
  assert.throws(()=>parseXProfileIds("<html>Login required</html>",now),/unavailable/);
  assert.throws(()=>parseXProfileIds(profile([]),now),/unavailable/);
  assert.throws(()=>parseXProfileIds(" ".repeat(2*1024*1024+1),now),/size limit/);
});

test("discovery uses X only and verifies original rather than profile snippet",async()=>{
  const calls=[];
  const source=await fetchTiboProfile(async url=>{
    calls.push(url);return url==="https://x.com/thsottiaux" ? profile([tweet()]) : raw;
  },now);
  assert.equal(source.items[0].body,raw.text);
  assert.equal(source.discovery,true);
  assert.ok(calls.every(url=>new URL(url).hostname==="x.com" || new URL(url).hostname==="cdn.syndication.twimg.com"));
});

test("missing original makes the check partial even if another post can be read",async()=>{
  const source=await fetchTiboProfile(async url=>{
    if(url==="https://x.com/thsottiaux")return profile([tweet(),tweet("2")]);
    if(url.includes("id=2&"))throw Error("unavailable");
    return raw;
  },now);
  assert.equal(source.items.length,1);
  assert.equal(source.discovery,false);
  assert.equal(source.verificationPartial,true);
});

test("known-original rechecks cannot turn a failed profile discovery into successful no-news",async()=>{
  const result=await discoverResetPosts([old],now,async url=>{
    if(url==="https://x.com/thsottiaux")throw Error("429");
    return {...raw,id_str:old.eventId.slice(5),text:"Done",created_at:old.publishedAt,quoted_tweet:undefined};
  });
  assert.equal(result.discoveryOk,false);
  assert.equal(result.sources[0].items.length,1);
});

test("monitor retains older than 48h evidence through failure and advances once today is found",async()=>{
  let saved=[],mode="failed",time=now,calls=0;
  const m=createResetMonitor({...defaults,clock:()=>time,load:async()=>[old],save:async s=>{saved.push(s);},
    discover:async()=>{calls++;if(mode==="failed")throw Error("offline");return found();}});
  const failed=await m.read();
  assert.equal(failed.refresh.status,"failed");
  assert.equal(failed.signals[0].eventId,old.eventId);
  assert.equal(saved.length,0);
  assert.equal((await m.read()).cached,true);assert.equal(calls,1);
  mode="ok";time+=1000;
  const updated=await m.read({force:true});
  assert.equal(updated.refresh.status,"updated");
  assert.equal(updated.signals[0].eventId,item.eventId);
  assert.equal(updated.sourceHealth.lastSuccessAt,new Date(time).toISOString());
  assert.equal(saved.length,1);
  time+=1000;
  const unchanged=await m.read({force:true});
  assert.equal(unchanged.refresh.status,"unchanged");
  assert.equal(saved.length,1);
  mode="failed";time+=1000;
  const again=await m.read({force:true});
  assert.equal(again.signals[0].eventId,item.eventId);
  assert.equal(again.sourceHealth.lastSuccessAt,unchanged.sourceHealth.lastSuccessAt);
});

test("monitor coalesces forced and automatic checks and expires its cache after 120s",async()=>{
  let release,calls=0,time=now;
  const m=createResetMonitor({...defaults,clock:()=>time,discover:()=>{calls++;return new Promise(r=>{release=r;});}});
  const first=m.read(),second=m.read({force:true});await tick();
  assert.equal(calls,1);release(found());await Promise.all([first,second]);
  assert.equal((await m.read()).cached,true);
  time+=120001;const third=m.read();await tick();assert.equal(calls,2);release(found());await third;
});

test("observation or persistence problems do not erase successfully verified new posts",async()=>{
  const m=createResetMonitor({...defaults,discover:async()=>found(),observations:async()=>{throw Error("bad file");},
    save:async()=>{throw Error("readonly");}});
  const r=await m.read();
  assert.equal(r.refresh.status,"updated");
  assert.equal(r.signals[0].eventId,item.eventId);
  assert.equal(r.observationHealth.ok,false);
  assert.equal(r.persistenceHealth.ok,false);
});

test("presentation separates historical record, fresh result, failed check and completed forecast",()=>{
  const historical=describeResetCheck({signals:[old],refresh:{status:"updated"},sourceHealth:{ok:true}},now);
  assert.match(historical.summary,/上次重置/);assert.equal(historical.showForecast,false);
  assert.equal(historical.feedback,"已找回上次重置记录");
  const signal={...old,publishedAt:raw.created_at,category:"reset_confirmed"};
  const current=describeResetCheck({signals:[signal],sourceHealth:{ok:true},refresh:{status:"unchanged"}},now);
  assert.match(current.summary,/已确认重置/);assert.equal(current.showForecast,false);
  assert.match(current.summary,/10-20 14:33/);
  assert.equal(current.feedback,"已核对 · 未检出新增");
  assert.equal(describeResetCheck({signals:[signal],sourceHealth:{ok:false}},now).feedback,"刷新失败 · 已保留上次记录");
  assert.equal(describeResetCheck({signals:[{...signal,category:"reset_scheduled"}],sourceHealth:{ok:true}},now).showForecast,true);
});

test("manual refresh joining an automatic request gives feedback without duplicate work",async()=>{
  let release,calls=0;const states=[],applied=[];
  const c=createResetRefreshController({read:()=>{calls++;return new Promise(r=>{release=r;});},
    apply:p=>applied.push(p),onState:s=>states.push(s)});
  const auto=c.refresh(),manual=c.refresh(true),repeat=c.refresh(true);
  assert.equal(auto,manual);assert.equal(manual,repeat);assert.equal(calls,1);
  assert.deepEqual(states.at(-1),{busy:true,manual:true});
  release({sourceHealth:{ok:true}});await auto;
  assert.equal(applied.length,1);assert.equal(states.at(-1).busy,false);assert.equal(states.at(-1).manual,true);
});

test("bridge failure unlocks refresh, retains prior event, and timestamps this failed attempt",async()=>{
  let calls=0;const states=[];
  const c=createResetRefreshController({read:async()=>{calls++;throw Error("timeout");},
    cached:()=>({signals:[old],sourceHealth:{checkedAt:old.publishedAt}}),
    apply:()=>{},onState:s=>states.push(s),clock:()=>now});
  const r=await c.refresh(true);
  assert.equal(calls,1);assert.equal(r.signals[0],old);assert.equal(r.refresh.status,"failed");
  assert.equal(r.sourceHealth.checkedAt,new Date(now).toISOString());
  assert.equal(states.at(-1).busy,false);
  await c.refresh(true);assert.equal(calls,2);
});

test("one due time prevents manual refresh from creating a skipped poll or failure retry storm",()=>{
  assert.equal(nextResetCheckDelay({fetchedAt:now},now),120250);
  assert.equal(nextResetCheckDelay({fetchedAt:now},now+60000),60250);
  assert.equal(nextResetCheckDelay({fetchedAt:now},now+180000),1000);
  assert.equal(nextResetCheckDelay({fetchedAt:now,sourceHealth:{requestFailed:true}},now+180000),120250);
});
