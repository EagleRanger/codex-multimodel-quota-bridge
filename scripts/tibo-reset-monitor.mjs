import { loadResetState, saveResetState, mergeResetSignals } from "./reset-event-state.mjs";
import { readResetObservations } from "./reset-observations.mjs";

const PROFILE_URL = "https://x.com/thsottiaux";
export const EVENT_HISTORY_MS = 14*86400000;
export const RESET_CLASSIFICATION_VERSION = 1;
const POLL_INTERVAL_MS = 120000;

// Signal classification rules adapted from xlsophiebrighter-beep/codex-reset-scout
// (src/codex_reset_scout/classify.py), Copyright (c) 2026 xlsophiebrighter-beep.
// MIT license retained in ../vendor/codex-reset-scout/LICENSE.
const RESET_TERM = /(?:codex\s+)?(?:usage[- ]limit\s+|rate[- ]limit\s+|full\s+|hard\s+)?reset|reset(?:ting)?\s+(?:all\s+)?(?:the\s+)?(?:codex\s+)?(?:usage\s+)?limits?/i;
const EXPLICIT_RESET = [
  /(?:will|we(?:'|'|')ll|shall|should|going\s+to|about\s+to|expected\s+to|scheduled\s+to|plan(?:ned)?\s+to).{0,100}reset(?:ting)?/i,
  /reset.{0,100}(?:today|tomorrow|later|soon|incoming|imminent|next\s+(?:\d+\s+)?(?:minutes?|hours?|days?)|over\s+the\s+next|in\s+the\s+next|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm))/i,
  /(?:incoming|imminent|planned|scheduled).{0,60}reset|reset.{0,60}(?:should\s+land|will\s+land|rolling\s+out)/i,
  /(?:we\s+)?(?:are|re)(?:\s+once\s+again\s+)?\s+resetting/i,
];
const NO_RESET = [
  /(?:no|not|won(?:'|'|')t|will\s+not|isn(?:'|')t|is\s+not|aren(?:'|')t|are\s+not)\s+(?:(?:another|further|codex)\s+)*(?:full\s+|hard\s+|usage[- ]limit\s+)?resets?/i,
  /no\s+plans?\s+to.{0,50}reset|we\s+are\s+not\s+(?:planning|going)\s+to.{0,50}reset(?:ting)?/i,
  /reset.{0,40}not\s+(?:planned|coming|happening|scheduled)|this\s+is\s+not\s+(?:a\s+)?reset/i,
  /reset.{0,50}but\s+no|not\s+(?:actually\s+)?(?:announc(?:e|ing)|doing|triggering|applying).{0,40}reset/i,
];
const CREDIT_TERM = /(?:banked\s+)?reset\s+(?:cards?|credits?)|rate[- ]limit\s+reset\s+credits?|banked\s+reset/i;
const CREDIT_GRANTED = /(?:have|has|we've)\s+(?:added|granted|gifted)|(?:is|are)\s+now\s+available|you\s+can\s+(?:apply|use|redeem)\s+(?:the|your|a)\s+reset/i;
const PRE_CREDIT = /(?:will|we'll|going\s+to|plan(?:ned)?\s+to|tomorrow|later|soon|coming|grant(?:ing)?|gift(?:ing)?|add(?:ing)?|ship(?:ping)?|rolling\s+out|made\s+available|receive|get)/i;
const MILESTONE = /\d+(?:\.\d+)?\s*(?:m|million)\s+(?:daily\s+)?active\s+users?|milestone\s+(?:celebration|reward|day)/i;
const MILESTONE_HINT = /(?:tomorrow|later|soon|celebrat(?:e|es|ed|ing|ion)|reward|just\s+saying|see\s+you\s+tomorrow|might\s+be|could\s+be|stay\s+tuned|more\s+updates?)/i;

// A daily update can announce the reset in its final independent clause, after
// unrelated release news. Only assertive current-tense clauses count here;
// quotations, questions and conditions do not establish an announcement. Even
// an affirmative announcement is not completion without explicit done evidence.
function hasPresentResetAnnouncement(text) {
  const plain=text.replace(/[“"][^”"]*[”"]/g," ").replace(/‘[^’]*’/g," ")
    .replace(/(^|\s)'[^']*'(?=\s|[.!?]|$)/g," ").replace(/[’]/g,"'");
  if(!/\bDay\s+\d{1,2}\s*\/|\bcodex\b/i.test(plain) ||
      /\b(?:if|unless|would|could|might|will|tomorrow|hypothetical|example|joke|not\s+(?:really|true|confirmed|yet)|just\s+kidding|only\s+joking|or\s+is\s+(?:it|that|this)|is\s+it\s+though)\b/i.test(plain))return false;
  return [...plain.matchAll(/[^.!?;\n]+[.!?;]*/g)].some(([clause])=>{
    if(clause.includes("?"))return false;
    const statement=clause.replace(/[.!;]+$/g,"").trim();
    return /^(?:Day\s+\d{1,2}\s*\/\s*)?(?:(?:but|and|yes|indeed|so)\b[\s,:…-]*)*(?:(?:that|it)(?:'s|\s+is)|this\s+is)\s+(?:(?:a|another|the)\s+)?(?:(?:codex\s+)?(?:(?:usage|rate)[- ]?)?(?:limits?\s+)?)reset(?:\s+(?:now|again))?$/i.test(statement);
  });
}

export function classifyResetSignal(text) {
  if (!text) return null;
  text = String(text).replace(/\s+/g, " ").trim();
  const resetNegated = NO_RESET.some((pattern) => pattern.test(text));
  if (resetNegated || /\breset\b.{0,30}\b(?:not\s+(?:today|tomorrow)|cancelled|canceled)\b/i.test(text)) return null;
  if (/^(?:@\w+\s+)*(?:when|will|could|can|is|are)\b[^.!]*\bresets?\b[^.!]*\?$/i.test(text)) return null;
  if (/\breset\s+(?:my\s+|your\s+|the\s+)?(?:password|router|device)\b/i.test(text)) return null;
  if (CREDIT_TERM.test(text) && CREDIT_GRANTED.test(text)) return "credit_granted";
  if (CREDIT_TERM.test(text) && PRE_CREDIT.test(text)) return "pre_credit";
  if (!CREDIT_TERM.test(text) && hasPresentResetAnnouncement(text)) return "reset_scheduled";
  // The daily post is an announcement, not necessarily a fixed "Day N/ Reset" title.
  // A present-tense reset plus Enjoy is distinct from a future promise or a question.
  if (/\bDay\s+\d{1,2}\s*\//i.test(text) && !CREDIT_TERM.test(text) &&
      /\b(?:and\s+)?reset[.!]\s*Enjoy[.!]?/i.test(text) &&
      !/\b(?:will|would|could|might|if|tomorrow|later|not|no)\b|\?/i.test(text)) return "reset_confirmed";
  if (!resetNegated && !CREDIT_TERM.test(text) && /\breset\b.{0,100}\bit(?:['’]s|\s+is)\s+(?:now\s+)?done\b/i.test(text)) return "reset_confirmed";
  if (!resetNegated && !CREDIT_TERM.test(text) && /\bDay\s+\d{1,2}\s*\/\s*(?:(?:le|the)\s+)?(?:(?:usage|rate)[- ]?)?(?:limits?\s+)?Reset\b(?!\s+(?:button|card|credit|not|cancelled))/i.test(text)) return "reset_scheduled";
  if (!resetNegated && RESET_TERM.test(text) && /(?:have|has|had|['’]ve)\s+(?:now\s+)?reset|(?:limits?|usage)\s+(?:have|has)\s+(?:now\s+)?been\s+reset|reset.{0,100}(?:all\s+)?propagated|reset.{0,60}(?:is\s+done|completed|applied)/i.test(text)) return "reset_confirmed";
  if (!resetNegated && RESET_TERM.test(text) && /(?:global\s+reset|reset.{0,40}landing).{0,80}(?:by\s+eod|end\s+of\s+(?:the\s+)?day)|(?:will|going\s+to|scheduled\s+to).{0,80}reset/i.test(text)) return "reset_scheduled";
  if (!resetNegated && RESET_TERM.test(text) && EXPLICIT_RESET.some((pattern) => pattern.test(text))) return "reset_scheduled";
  if (!resetNegated && MILESTONE.test(text) && MILESTONE_HINT.test(text)) return "reset_hint";
  return null;
}

export function parseVerifiedTiboPost(tweet, expectedId) {
  const id = String(tweet?.id_str ?? "");
  const text = String(tweet?.text ?? "").trim();
  const publishedAt = Date.parse(tweet?.created_at ?? "");
  if (!/^\d+$/.test(id) || id !== expectedId ||
      tweet?.user?.screen_name?.toLowerCase() !== "thsottiaux" ||
      !text || !Number.isFinite(publishedAt)) throw new Error("X post identity or date mismatch");
  return { eventId: `tibo:${id}`, title: text.substring(0, 160), body: text,
    url: `https://x.com/thsottiaux/status/${id}`, publishedAt,
    verified: true,
    quoteId: /^\d+$/.test(String(tweet?.quoted_tweet?.id_str || "")) ? String(tweet.quoted_tweet.id_str) : null,
    replyToId: /^\d+$/.test(String(tweet?.in_reply_to_status_id_str ?? "")) ? String(tweet.in_reply_to_status_id_str) : null };
}

export async function fetchVerifiedTiboThread(id, read, depth = 0, seen = new Set(), embedded = null) {
  if (depth > 3 || seen.has(id)) throw new Error("Context depth/cycle limit");
  seen = new Set([...seen, id]);
  const tweet = embedded || await read(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=0`);
  const post = parseVerifiedTiboPost(tweet, id);
  const quoteId = String(tweet?.quoted_tweet?.id_str || "");
  // Follow the explicit quote/reply graph only, bounded to four posts.
  const contextId = /^\d+$/.test(quoteId) ? quoteId : post.replyToId;
  if (contextId && depth < 3 && !seen.has(contextId)) {
    try {
      const parent = await fetchVerifiedTiboThread(contextId, read, depth+1, seen, quoteId ? tweet.quoted_tweet : null);
      if (parent.publishedAt <= post.publishedAt && post.publishedAt-parent.publishedAt <= 72*3600000) post.parent = parent;
      else post.contextUnavailable = true;
    } catch { post.contextUnavailable = true; }
  }
  return post;
}

const SHORT_COMPLETION = /^(?:(?:it['’]s|it is|all)\s+(?:now\s+)?)?(?:done(?:\s+and\s+dusted)?|completed|all\s+set|it\s+(?:has\s+)?landed)[.!\s]*$/i;
const TIMING_REPLY = /\b(?:lands?|landing)\s+(?:(?:sometime\s+)?(?:today|tomorrow)\s+)?(?:within|in|by|before|at|around|no\s+later\s+than)\b/i;

export function classifyTiboPost(post, depth = 0) {
  if (!post || depth > 3) return null;
  const own = classifyResetSignal(post.body || post.title);
  if (own) return own;
  const parentCategory = post.parent && classifyTiboPost(post.parent, depth+1);
  const text = String(post.body || "");
  if (parentCategory === "reset_scheduled" && !NO_RESET.some(p => p.test(text)) &&
      !/\b(?:not|never|cancelled|delayed)\b/i.test(text) &&
      TIMING_REPLY.test(text)) return "reset_scheduled";
  const completion = SHORT_COMPLETION.test(text.trim());
  if (["reset_scheduled", "reset_confirmed"].includes(parentCategory) && completion) return "reset_confirmed";
  if (["pre_credit", "credit_granted"].includes(parentCategory) && completion) return "credit_granted";
  return null;
}

export function resetEventRoot(post) {
  let root = post;
  for (let i=0; i<3 && root?.parent && classifyTiboPost(root.parent); i++) root = root.parent;
  return root?.eventId || post.eventId;
}

function resetContextEvidence(post) {
  const result = [];
  for (let p=post.parent; p && result.length<3; p=p.parent) result.push({ url:p.url, body:p.body, publishedAt:new Date(p.publishedAt).toISOString() });
  return result;
}

export function buildTiboSignals(sources, now = Date.now()) {
  const posts = new Map();
  const score = (p,depth=0) => depth>3 ? 0 : (p.verified ? 10 : 0)+(p.parent ? 1+score(p.parent,depth+1) : 0);
  const add = (p,depth=0) => {
    if (!p || depth>3 || !Number.isFinite(p.publishedAt) ||
        p.publishedAt < now-EVENT_HISTORY_MS || p.publishedAt > now+60000) return;
    const old = posts.get(p.eventId);
    if (!old || score(p)>score(old)) posts.set(p.eventId,p);
    add(p.parent,depth+1);
  };
  for (const source of sources) for (const item of source.items) add(item);
  const recent = [...posts.values()].sort((a,b) => a.publishedAt-b.publishedAt);
  const signals = [];
  for (const item of recent) {
    let category = classifyTiboPost(item), contextPost = item, association = null;
    if (!category && item.verified && !item.parent && !item.replyToId && !item.quoteId &&
        !item.contextUnavailable && SHORT_COMPLETION.test(item.body.trim())) {
      const pending = new Map();
      for (const p of recent) {
        if (!p.verified || p.publishedAt >= item.publishedAt ||
            item.publishedAt-p.publishedAt > 24*3600000 || classifyTiboPost(p) !== "reset_scheduled") continue;
        const root = resetEventRoot(p), previous = pending.get(root);
        if (!previous || p.publishedAt>previous.publishedAt) pending.set(root,p);
      }
      const candidates = [...pending].filter(([root]) => !signals.some(s =>
        s.rootEventId === root && ["reset_confirmed","reset_contextual"].includes(s.category)));
      // A unique pending event AND its directly linked timing reply are required.
      if (candidates.length === 1) {
        const [root,p] = candidates[0];
        const competing = recent.some(other => other.verified &&
          other.publishedAt>p.publishedAt && other.publishedAt<item.publishedAt &&
          ((resetEventRoot(other)===root && /\b(?:not|never|cancelled|canceled|delayed)\b/i.test(other.body)) ||
           (resetEventRoot(other)!==root && !other.replyToId &&
            /\b(?:ship|launch|release|deploy|rolling\s+out|landing|coming|cancelled|canceled|delayed)\b/i.test(other.body))));
        const rootPost = posts.get(root);
        if (p.parent?.verified && rootPost && item.publishedAt-rootPost.publishedAt<=24*3600000 && TIMING_REPLY.test(p.body) && !competing) {
          category = "reset_contextual";
          contextPost = {...item,parent:p};
          association = {kind:"contextual",reason:"同作者24小时内唯一待完成预告及直接关联的时间说明，与后续完成帖归入同一轮。"};
        }
      }
    }
    if (!category) continue;
    signals.push({eventId:item.eventId,category,classificationVersion:RESET_CLASSIFICATION_VERSION,
      title:item.title,body:item.body || item.title,
      rootEventId:resetEventRoot(contextPost),context:resetContextEvidence(contextPost),
      url:item.url,publishedAt:new Date(item.publishedAt).toISOString(),association,
      parent:contextPost.parent ? {url:contextPost.parent.url,body:contextPost.parent.body,
        publishedAt:new Date(contextPost.parent.publishedAt).toISOString()} : null});
  }
  return {signals,recentCount:recent.length};
}

export function createTiboReader(fetchImpl = fetch) {
  const requests = new Map(), deadline = AbortSignal.timeout(16_000);
  return url => {
    if (requests.has(url)) return requests.get(url);
    if (requests.size >= 28) return Promise.reject(new Error("Tibo read budget exceeded"));
    const pending = (async () => {
      const isProfile=url===PROFILE_URL || /^https:\/\/x\.com\/thsottiaux\/status\/[0-9]+$/.test(url);
      const response = await fetchImpl(url,{headers:{Accept:isProfile ? "text/html" : "application/json","Cache-Control":"no-cache"},
        signal:AbortSignal.any([deadline,AbortSignal.timeout(6000)])});
      if (!response.ok) throw new Error("HTTP "+response.status);
      if (!response.body?.getReader) return isProfile ? response.text() : response.json();
      const reader=response.body.getReader(), chunks=[];
      let bytes=0;
      try {
        for (;;) {
          const {done,value}=await reader.read();
          if(done) break;
          bytes+=value.byteLength;
          if(bytes>2*1024*1024) throw new Error("Tibo response exceeds size limit");
          chunks.push(Buffer.from(value));
        }
        const text=Buffer.concat(chunks).toString("utf8");
        return isProfile ? text : JSON.parse(text);
      } finally { await reader.cancel().catch(()=>{}); }
    })();
    requests.set(url,pending);
    return pending;
  };
}

async function verifyIds(ids,read) {
  const results=await Promise.allSettled([...new Set(ids)].slice(0,12).map(id=>fetchVerifiedTiboThread(id,read)));
  return {items:results.filter(r=>r.status==="fulfilled").map(r=>r.value),
    verificationPartial:results.some(r=>r.status==="rejected")};
}

// X embeds its public profile timeline as JSON strings in streamed page data.
// Decode JSON only: never execute the site's scripts or use page-supplied URLs.
export function parseXProfileIds(html,now=Date.now()) {
  if(typeof html!=="string" || Buffer.byteLength(html)>2*1024*1024) throw new Error("X profile exceeds size limit");
  const posts=new Map();
  let visited=0, timelineFound=false;
  for(const block of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    if(!block[1].includes("profile_user_originals_timeline")) continue;
    for(const encoded of block[1].matchAll(/value:("(?:\\.|[^"\\])*")/g)) {
      let data;
      try {
        data=JSON.parse(encoded[1]);
        for(let i=0;i<3 && typeof data==="string";i++) data=JSON.parse(data);
      } catch {continue;}
      const owner=data?.data?.user_result_by_screen_name?.result;
      const timeline=owner?.profile_user_originals_timeline?.timeline;
      if(!timeline || owner.__typename!=="User") continue;
      timelineFound=true;
      const stack=[timeline];
      while(stack.length) {
        if(++visited>20000) throw new Error("X profile structure exceeds traversal budget");
        const value=stack.pop();
        if(!value || typeof value!=="object") continue;
        if(value.__typename==="Tweet") {
          const user=value.core?.user_results?.result;
          const name=user?.core?.screen_name || user?.legacy?.screen_name;
          const id=String(value.rest_id || "");
          const at=Number(value.details?.created_at_ms) || Date.parse(value.legacy?.created_at || "");
          if(name?.toLowerCase()==="thsottiaux" && /^\d+$/.test(id) &&
              Number.isFinite(at) && at>=now-EVENT_HISTORY_MS && at<=now+60000) posts.set(id,at);
        }
        stack.push(...Object.values(value));
      }
    }
  }
  if(!timelineFound || !posts.size) throw new Error("X profile timeline unavailable or changed");
  return [...posts].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([id])=>id);
}

export async function fetchTiboProfile(read,now=Date.now()) {
  const ids=parseXProfileIds(await read(PROFILE_URL),now);
  const verified=await verifyIds(ids,read);
  if(!verified.items.length) throw new Error("X originals unavailable");
  // Missing even one newer original must not masquerade as a complete check.
  const allVerified=verified.items.length===ids.length;
  return {...verified,feedUrl:PROFILE_URL,discoverySource:PROFILE_URL,discovery:allVerified};
}

// Profile originals omit self-replies. Read only the current reset's public
// conversation, and accept same-author descendants through explicit reply edges.
export function parseXReplyIds(html,rootId,now=Date.now()) {
  if(!/^\d+$/.test(rootId) || typeof html!=="string" || Buffer.byteLength(html)>2*1024*1024)
    throw new Error("Invalid X conversation or size limit");
  const posts=new Map();let visited=0;
  for(const block of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    for(const encoded of block[1].matchAll(/value:("(?:\\.|[^"\\])*")/g)) {
      let data;
      try {
        data=JSON.parse(encoded[1]);
        for(let i=0;i<3 && typeof data==="string";i++)data=JSON.parse(data);
      } catch {continue;}
      const stack=[data];
      while(stack.length) {
        if(++visited>20000)throw new Error("X conversation traversal budget exceeded");
        const value=stack.pop();if(!value || typeof value!=="object")continue;
        if(value.__typename==="Tweet") {
          const u=value.core?.user_results?.result,id=String(value.rest_id || "");
          const author=u?.core?.screen_name || u?.legacy?.screen_name;
          const at=Number(value.details?.created_at_ms) || Date.parse(value.legacy?.created_at || "");
          const replyTo=String(value.reply_to_results?.rest_id || value.legacy?.in_reply_to_status_id_str || "");
          if(author?.toLowerCase()==="thsottiaux" && /^\d+$/.test(id) &&
              Number.isFinite(at) && at>=now-EVENT_HISTORY_MS && at<=now+60000) {
            const old=posts.get(id);
            if(!old || (!old.replyTo && replyTo))posts.set(id,{id,at,replyTo});
          }
        }
        stack.push(...Object.values(value));
      }
    }
  }
  const root=posts.get(rootId);
  if(!root)throw new Error("X conversation root unavailable or changed");
  const connected=new Set([rootId]), result=[];
  for(let depth=0;depth<3;depth++) {
    const parents=new Set(connected);
    for(const p of [...posts.values()].sort((a,b)=>b.at-a.at)) {
      if(connected.has(p.id) || !parents.has(p.replyTo) || p.at<root.at || p.at-root.at>72*3600000)continue;
      connected.add(p.id);result.push(p);
    }
  }
  return result.sort((a,b)=>b.at-a.at).slice(0,4).map(p=>p.id);
}

export async function fetchTiboReplies(rootId,read,now=Date.now()) {
  const ids=parseXReplyIds(await read(PROFILE_URL+"/status/"+rootId),rootId,now);
  const verified=await verifyIds(ids,read);
  const belongs=post=>{
    for(let p=post,depth=0;p?.parent && depth<3;p=p.parent,depth++)
      if(p.parent.eventId==="tibo:"+rootId)return true;
    return false;
  };
  const items=verified.items.filter(belongs);
  return {items,verificationPartial:verified.verificationPartial || items.length!==ids.length,
    replyCoverageUnknown:ids.length===0,discovery:false};
}

export async function discoverResetPosts(previous=[],now=Date.now(),read=createTiboReader()) {
  const savedIds=previous.slice(0,2).flatMap(s=>[s,...(s.context || [])]).map(s=>
    String(s.eventId || "").replace(/^tibo:/,"") || String(s.url || "").split("/").pop())
    .filter(id=>/^\d+$/.test(id)).slice(0,4);
  const tasks=[fetchTiboProfile(read,now)];
  if(savedIds.length) tasks.push(verifyIds(savedIds,read).then(s=>({...s,discovery:false})));
  const results=await Promise.allSettled(tasks);
  const sources=results.filter(r=>r.status==="fulfilled").map(r=>r.value);
  const errors=results.filter(r=>r.status==="rejected").map(r=>String(r.reason?.message || r.reason));
  if(sources.some(s=>s.feedUrl===PROFILE_URL && s.verificationPartial)) errors.push("部分 X 原帖未能核验");
  const current=mergeResetSignals(previous,buildTiboSignals(sources,now).signals,now);
  // Inspect recent event conversations even when a headline looked completed;
  // classification must not gate discovery of the author's timing evidence.
  const pending=current.filter(s=>["reset_scheduled","pre_credit","reset_confirmed","reset_contextual","credit_granted"].includes(s.category) &&
    now-Date.parse(s.publishedAt)<=48*3600000).slice(0,2);
  const replies=await Promise.allSettled(pending.map(s=>fetchTiboReplies((s.rootEventId || s.eventId).slice(5),read,now)));
  for(const result of replies) {
    if(result.status==="fulfilled")sources.push(result.value);
    else errors.push("X 时间回复读取失败: "+String(result.reason?.message || result.reason));
  }
  const repliesFailed=replies.some(r=>r.status==="rejected" || r.value.verificationPartial);
  if(repliesFailed && !errors.some(e=>e.startsWith("X 时间回复")))errors.push("部分 X 时间回复未能核验");
  const replyCoverageUnknown=sources.some(s=>s.replyCoverageUnknown);
  if(replyCoverageUnknown)errors.push("尚未读到本人时间回复；不代表尚未发布");
  return {sources,errors,discoveryOk:sources.some(s=>s.discovery) && !repliesFailed,
    partial:results.some(r=>r.status==="rejected") || sources.some(s=>s.verificationPartial) || repliesFailed || replyCoverageUnknown};
}

// One owner of checks, cache and persistence. Quota reads never invoke this loop.
export function createResetMonitor({
  discover=discoverResetPosts,load=loadResetState,save=saveResetState,
  observations=readResetObservations,clock=Date.now,
}={}) {
  let snapshot=null,inflight=null,initial=null;
  const init=()=>initial ||= (async()=>{
    const signals=mergeResetSignals(await load(),[],clock());
    snapshot={fetchedAt:0,signals,sourceHealth:{ok:false,checkedAt:null,lastSuccessAt:null}};
  })();
  const read=async({force=false}={})=>{
    await init();
    if(inflight) return inflight;
    if(!force && snapshot.fetchedAt && clock()-snapshot.fetchedAt<POLL_INTERVAL_MS)
      return {...snapshot,cached:true};
    inflight=(async()=>{
      const previous=snapshot,started=clock();
      const [discovery,observation]=await Promise.allSettled([
        Promise.resolve().then(()=>discover(previous.signals,started)),Promise.resolve().then(()=>observations()),
      ]);
      const found=discovery.status==="fulfilled" ? discovery.value :
        {sources:[],errors:[String(discovery.reason?.message || discovery.reason)],discoveryOk:false,partial:true};
      const history=observation.status==="fulfilled" ? observation.value : {ok:false,observations:[]};
      const checked=clock(),{signals:newSignals,recentCount}=buildTiboSignals(found.sources,checked);
      const signals=mergeResetSignals(previous.signals,newSignals,checked);
      const priorKey=previous.signals.map(s=>s.eventId+":"+s.category).join("|");
      const nextKey=signals.map(s=>s.eventId+":"+s.category).join("|");
      const status=!found.discoveryOk ? "failed" : priorKey!==nextKey && newSignals.length ? "updated" : "unchanged";
      snapshot={fetchedAt:checked,signals,cached:false,refresh:{status,durationMs:checked-started},
        sourceHealth:{ok:found.discoveryOk,partial:found.partial,coverageComplete:false,
          checkedAt:new Date(checked).toISOString(),
          lastSuccessAt:found.discoveryOk ? new Date(checked).toISOString() : previous.sourceHealth.lastSuccessAt,
          historyRetained:signals.length>0 && !newSignals.some(s=>s.eventId===signals[0].eventId),
          detail:found.errors.join("; "),verifiedPosts:recentCount,
          sources:found.sources.filter(s=>s.discovery).map(s=>s.discoverySource)},
        timingObservations:history.observations,observationHealth:{ok:history.ok}};
      // A failed check may verify an old original, but never erases previous events.
      if(JSON.stringify(previous.signals)!==JSON.stringify(signals)) {
        try { await save(signals); snapshot.persistenceHealth={ok:true}; }
        catch { snapshot.persistenceHealth={ok:false}; }
      }
      return snapshot;
    })();
    try { return await inflight; } finally { inflight=null; }
  };
  return {read};
}
