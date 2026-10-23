import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeResetSignals, loadResetState, saveResetState } from "../scripts/reset-event-state.mjs";

const now = Date.parse("2026-10-15T07:30:00Z");
const planned = {eventId:"tibo:1",rootEventId:"tibo:1",category:"reset_scheduled",publishedAt:"2026-10-15T04:55:51Z",url:"https://x.com/thsottiaux/status/1"};
const done = {...planned,eventId:"tibo:3",category:"reset_confirmed",publishedAt:"2026-10-15T06:28:13Z",url:"https://x.com/thsottiaux/status/3"};

test("partial or empty refresh preserves evidence, completion advances the same event", () => {
  assert.deepEqual(mergeResetSignals([planned],[],now),[planned]);
  assert.deepEqual(mergeResetSignals([planned],[done],now),[done]);
  assert.deepEqual(mergeResetSignals([done],[planned],now),[done]);
  const next = {...planned,eventId:"tibo:4",rootEventId:"tibo:4",publishedAt:"2026-10-15T07:00:00Z",url:"https://x.com/thsottiaux/status/4"};
  assert.deepEqual(mergeResetSignals([done],[next],now),[next,done]);
  assert.equal(mergeResetSignals([done],[],now+49*3600000).length,1);
  assert.equal(mergeResetSignals([done],[],now+15*86400000).length,0);
  assert.equal(mergeResetSignals([],[{...done,url:"https://example.com"}],now).length,0);
});

test("verified state survives restart without a fresh claim about feed coverage", async () => {
  const directory = await mkdtemp(join(tmpdir(),"reset-event-test-"));
  const file = join(directory,"events.json");
  try {
    assert.deepEqual(await loadResetState(file),[]);
    await saveResetState([done],file);
    assert.deepEqual(mergeResetSignals(await loadResetState(file),[],now),[done]);
  } finally {await rm(directory,{recursive:true,force:true});}
});
