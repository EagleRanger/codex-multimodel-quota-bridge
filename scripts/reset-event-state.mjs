import { open, mkdir, writeFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

const path = () => join(process.env.LOCALAPPDATA || "", "CodexModelPicker/tibo-event-state.json");

// Preserve verified events across partial feeds and service restarts. This cache
// does not establish personal-account receipt or freshness of the upstream feed.
export function mergeResetSignals(previous = [], incoming = [], now = Date.now()) {
  const groups = new Map();
  const valid = [...previous, ...incoming].filter(s => {
    const at = Date.parse(s?.publishedAt || "");
    return /^tibo:\d+$/.test(s?.eventId || "") && ["reset_scheduled","reset_contextual","reset_confirmed","reset_hint","pre_credit","credit_granted"].includes(s?.category) &&
        Number.isFinite(at) && at >= now-14*86400000 && at <= now+60000 &&
        s.url === "https://x.com/thsottiaux/status/"+s.eventId.slice(5);
  });
  const revision = s => Number.isSafeInteger(s.classificationVersion) && s.classificationVersion>0 ? s.classificationVersion : 0;
  const revisions = new Map();
  for (const s of valid) revisions.set(s.eventId,Math.max(revisions.get(s.eventId) || 0,revision(s)));
  for (const s of valid) {
    // A reverified identical post under a corrected classifier may repair an
    // old misclassification. A different post's schedule still cannot undo done.
    if (revision(s)<revisions.get(s.eventId))continue;
    const at = Date.parse(s.publishedAt);
    const root = /^tibo:\d+$/.test(s.rootEventId || "") ? s.rootEventId : s.eventId;
    const key = root+(["pre_credit","credit_granted"].includes(s.category) ? ":banked" : ":direct");
    const old = groups.get(key);
    const rank = x => ["reset_confirmed","credit_granted"].includes(x?.category) ? 2 : x?.category === "reset_contextual" ? 1 : 0;
    if (!old || rank(s)>rank(old) || (rank(s)===rank(old) && at>=Date.parse(old.publishedAt))) groups.set(key,s);
  }
  return [...groups.values()].sort((a,b) => Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).slice(0,24);
}

export async function loadResetState(file = path()) {
  let handle;
  try {
    handle = await open(file, "r");
    if ((await handle.stat()).size > 128*1024) return [];
    const data = JSON.parse(await handle.readFile("utf8"));
    return data.version === 1 && Array.isArray(data.signals) ? data.signals : [];
  } catch { return []; } finally { await handle?.close(); }
}

export async function saveResetState(signals, file = path()) {
  const body = JSON.stringify({ version:1, signals });
  if (Buffer.byteLength(body) > 128*1024) return;
  await mkdir(dirname(file), {recursive:true});
  const temporary = file+"."+process.pid+".tmp";
  await writeFile(temporary, body, "utf8");
  await rename(temporary, file);
}
