import test from 'node:test';
import assert from 'node:assert/strict';
import { createSwitchFlow, archiveAndVerify } from '../vendor/codex-model-picker/src/switch-flow.mjs';
const intent = { sourceThreadId: 's', provider: 'zai', model: 'glm-5.3-flash' };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('waiting deduplicates and retains the latest choice without a second commit', async () => {
  let idle = false;
  const committed = [], reports = [], wakes = [];
  const flow = createSwitchFlow({ report: (s,d) => reports.push([s,d]), delay: () => new Promise(r=>wakes.push(r)),
    attempt: async (r,c) => { if (!idle) return {wait:'source_active'}; if(c.commit()) committed.push(r.model); } });
  const first = flow.submit(intent);
  assert.equal(flow.submit(intent), first);
  await tick();
  const last = flow.submit({...intent,model:'glm-5.3'});
  await tick(); idle=true; wakes.splice(0).forEach(r=>r());
  await Promise.all([first,last]);
  assert.deepEqual(committed,['glm-5.3']);
  assert.ok(reports.some(([s,d])=>s==='cancelled'&&d.reason==='superseded'));
});

test('interaction during a native read cancels before commit', async () => {
  let finishRead, writes=0;
  const flow=createSwitchFlow({report:()=>{},attempt:async(_,c)=>{
    await new Promise(r=>finishRead=r); if(c.commit()) writes++;
  }});
  const pending=flow.submit(intent); flow.cancel(); finishRead(); await pending;
  assert.equal(writes,0);
});

test('requests during commit never queue an obsolete source', async () => {
  let finish; const committed=[],reports=[];
  const flow=createSwitchFlow({report:s=>reports.push(s),attempt:async(r,c)=>{
    if(c.commit()) committed.push(r.model); await new Promise(r=>finish=r);
  }});
  const pending=flow.submit(intent); await tick();
  await flow.submit({...intent,model:'glm-5.3'}); assert.equal(flow.cancel(),false);
  finish(); await pending;
  assert.deepEqual(committed,['glm-5.3-flash']); assert.ok(reports.includes('busy'));
});

test('idle wait has a bounded deadline and releases between reads', async () => {
  let time=0,reads=0; const reports=[];
  const flow=createSwitchFlow({now:()=>time, waitMs:30,pollMs:10,delay:async ms=>{time+=ms},
    report:s=>reports.push(s),attempt:async()=>{reads++;return {wait:'target_active'}}});
  await flow.submit(intent); assert.equal(reads,4);assert.equal(reports.at(-1),'expired');
});

test('hook replacement discards delayed intent', async () => {
  let wake,reads=0;
  const flow=createSwitchFlow({report:()=>{}, delay:()=>new Promise(r=>wake=r),attempt:async()=>{reads++;return {wait:'source_active'}}});
  const pending=flow.submit(intent); await tick();flow.dispose();wake();await pending;
  await flow.submit(intent);assert.equal(reads,1);
});

test('interaction after commit suppresses presentation without replaying writes', async () => {
  let resume, mayPresent;
  const flow=createSwitchFlow({report:()=>{},attempt:async(_,c)=>{
    c.commit(); await new Promise(r=>resume=r); mayPresent=c.canPresent();
  }});
  const pending=flow.submit(intent);await tick();flow.cancel();resume();await pending;
  assert.equal(mayPresent,false);
});

function archiveFixture({lost=false,applied=true,active=false,previous=null}={}) {
  let archived=false, checkpoint=previous;
  const calls=[];
  return { calls, get checkpoint(){return checkpoint}, args: {
    threadId:'s',provider:'zai',checkpoint:x=>checkpoint=x,readCheckpoint:()=>checkpoint,
    request:async(method)=>{
      calls.push(method);
      if(method==='thread/read') return {thread:{id:'s',status:{type:active?'active':'idle'},path:archived?'C:\\a\\archived_sessions\\s.jsonl':'C:\\a\\sessions\\s.jsonl'}};
      archived=applied; if(lost) throw new Error('transport timeout'); return {};
    },
  }};
}
test('lost archive ack reconciles by native readback with one mutation',async()=>{
  const f=archiveFixture({lost:true}); await archiveAndVerify(f.args);
  assert.equal(f.checkpoint.status,'confirmed');assert.equal(f.calls.filter(x=>x==='thread/archive').length,1);
});
test('success ack without archived readback is not completion and is not blindly retried',async()=>{
  const f=archiveFixture({applied:false}); await assert.rejects(archiveAndVerify(f.args),/not confirmed/);
  assert.equal(f.checkpoint.status,'unknown');await assert.rejects(archiveAndVerify(f.args),/replay is blocked/);
  assert.equal(f.calls.filter(x=>x==='thread/archive').length,1);
});
test('active source cannot be archived',async()=>{
  const f=archiveFixture({active:true});await assert.rejects(archiveAndVerify(f.args),/active/);
  assert.deepEqual(f.calls,['thread/read']);
});
