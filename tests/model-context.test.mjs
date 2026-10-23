import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectModelContext } from '../scripts/model-context.mjs';
import { createModelContextGate } from '../vendor/codex-model-picker/src/model-context-gate.mjs';

const resolveProvider = model => model.startsWith('glm-') ? 'zai' : model.startsWith('deepseek-') ? 'deepseek' : 'openai';
const jsonl = events => events.map(event => JSON.stringify(event)).join('\n') + '\n';
test('metadata records spanning blocks parse fully and a malformed latest context stays unknown',async()=>{
  const root=await mkdtemp(join(tmpdir(),'picker-context-blocks-'));await mkdir(join(root,'sessions'));
  const path=join(root,'sessions','rollout-blocks-fixture-id.jsonl');
  const args={codexHome:root,threadId:'fixture-id',model:'glm-5.3-flash',provider:'zai',providerForModel:resolveProvider,thread:{id:'fixture-id',path,model:'glm-5.3-flash',modelProvider:'zai',status:{type:'idle'}}};
  const header={type:'session_meta',payload:{id:'fixture-id'}};
  try{
    await writeFile(path,jsonl([header,{type:'turn_context',payload:{private:'x'.repeat(1300000),model:'glm-5.3-flash'}}]));
    assert.equal((await inspectModelContext(args)).previousModel,'glm-5.3-flash');
    await writeFile(path,jsonl([header,{type:'turn_context',payload:{model:'glm-5.3-flash'}}])+'{"type":"turn_context","payload":{"model":"gpt-6.1-sol"');
    assert.equal((await inspectModelContext(args)).status,'unknown');
    await writeFile(path,jsonl([header,{type:'turn_context',payload:{model:'glm-5.3-flash',private:'x'.repeat(9*1024*1024)}}]));
    assert.equal((await inspectModelContext(args)).status,'unknown','oversized metadata is not silently accepted');
  }finally{await rm(root,{recursive:true,force:true})}
});
for (const previousModel of ['glm-5.3-flash','gpt-6.1-sol']) test(`context metadata beyond 4 MiB of tool output still verifies ${previousModel}`, async()=>{
  const root=await mkdtemp(join(tmpdir(),'picker-context-large-'));await mkdir(join(root,'sessions'));
  const path=join(root,'sessions','rollout-large-fixture-id.jsonl');
  const history=jsonl([{type:'session_meta',payload:{id:'fixture-id'}},{type:'turn_context',timestamp:'2026-10-15T06:09:09Z',payload:{model:previousModel}},{type:'response_item',payload:{type:'function_call_output',output:'private'.repeat(900000)}}]);
  await writeFile(path,history);
  const args={codexHome:root,threadId:'fixture-id',model:'glm-5.3-flash',provider:'zai',providerForModel:resolveProvider,thread:{id:'fixture-id',path,model:'glm-5.3-flash',modelProvider:'zai',status:{type:'idle'}}};
  try{
    const state=await inspectModelContext(args);
    assert.equal(state.status,previousModel.startsWith('glm-')?'compatible':'needs_native_compaction');
    assert.equal(state.previousModel,previousModel);
    assert.equal(JSON.stringify(state).includes('private'),false);
    assert.equal((await inspectModelContext({...args,maxBytes:1024*1024})).status,'unknown','a bounded miss must stay unknown');
    assert.equal(await readFile(path,'utf8'),history,'context verification must not modify history');
  }finally{await rm(root,{recursive:true,force:true})}
});
test('native history detects prior-provider mismatch, compact boundary, truncation and identity without rewriting contents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'picker-context-'));
  await mkdir(join(root, 'sessions'));
  const path = join(root, 'sessions', 'rollout-now-fixture-id.jsonl');
  const header = { type: 'session_meta', payload: { id: 'fixture-id', base_instructions: 'private' } };
  const args = { codexHome: root, threadId: 'fixture-id', model: 'glm-5.3-flash', provider: 'zai', providerForModel: resolveProvider, thread: { id: 'fixture-id', path, model: 'glm-5.3-flash', modelProvider: 'zai', status: { type: 'idle' } } };
  try {
    const old = jsonl([header, { type: 'turn_context', timestamp: '2026-10-08T00:00:00Z', payload: { model: 'gpt-6-sol' } }]);
    await writeFile(path, old);
    let state = await inspectModelContext(args);
    assert.equal(state.status, 'needs_native_compaction');
    assert.equal(state.previousProvider, 'openai');
    assert.equal(JSON.stringify(state).includes('private'), false);
    assert.equal(await readFile(path, 'utf8'), old);
    await writeFile(path, old + jsonl([{ type: 'compacted', timestamp: '2026-10-08T01:00:00Z', payload: { message: 'private' } }]));
    assert.equal((await inspectModelContext(args)).basis, 'native_compaction');
    await writeFile(path, old + jsonl([{ type: 'compacted', timestamp: '2026-10-08T01:00:00Z' }, { type: 'turn_context', payload: { model: 'deepseek-old' } }]));
    assert.equal((await inspectModelContext({ ...args, providerForModel: () => 'zai' })).previousProvider, 'deepseek');
    await writeFile(path, jsonl([header, { type: 'turn_context', payload: { model: 'glm-5.3' } }]));
    assert.equal((await inspectModelContext(args)).status, 'compatible');
    await writeFile(path, jsonl([header]));
    assert.equal((await inspectModelContext(args)).basis, 'no_previous_context');
    await writeFile(path, jsonl([header, { type: 'event_msg', payload: { text: 'x'.repeat(2000) } }]));
    assert.equal((await inspectModelContext({ ...args, maxBytes: 100 })).status, 'unknown');
    await assert.rejects(inspectModelContext({ ...args, thread: { ...args.thread, status: { type: 'active' } } }), /正在执行/);
    await writeFile(path, jsonl([{ type: 'session_meta', payload: { id: 'other-id' } }]));
    await assert.rejects(inspectModelContext(args), /头部身份/);
    await assert.rejects(inspectModelContext({ ...args, thread: { ...args.thread, modelProvider: 'openai' } }), /不一致/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

function fixture({ mismatch = true, failure = null, drop = false, receipt: initial = null } = {}) {
  const calls = [], writes = []; let listener, repaired = false, receipt = initial;
  const at = 1700000000000;
  const gate = createModelContextGate({ now: () => at, timeoutMs: 30,
    subscribe: fn => { listener = fn; return () => { listener = null; }; },
    request: async (method, params) => {
      calls.push(method);
      if (method === 'codex/model-context/read') return repaired || !mismatch
        ? { status: 'compatible', basis: 'native_compaction', compactedAt: new Date(at + 100).toISOString() }
        : { status: 'needs_native_compaction', previousModel: 'gpt-6-sol' };
      assert.equal(method, 'thread/compact/start');
      assert.deepEqual(params, { threadId: 'target' });
      assert.equal(receipt.status, 'pending');
      if (failure === 'request') throw new Error('request lost');
      if (!drop) {
        listener({ type: 'mcp-notification', method: 'turn/completed', params: { threadId: 'other', turn: { id: 'noise' } } });
        listener({ type: 'mcp-notification', method: 'turn/started', params: { threadId: 'target', turn: { id: 'compact' } } });
        repaired = true;
        listener({ type: 'mcp-notification', method: 'turn/completed', params: { threadId: 'target', turn: { id: 'compact', status: failure === 'turn' ? 'failed' : 'completed', items: [{ type: failure === 'business' ? 'agentMessage' : 'contextCompaction' }] } } });
      }
      return {};
    },
  });
  const run = () => gate({ threadId: 'target', model: 'glm-5.3-flash', provider: 'zai', readReceipt: () => receipt, writeReceipt: value => { receipt = value; writes.push(value); } });
  return { run, calls, writes, get receipt() { return receipt; }, reconcile() { repaired = true; } };
}
test('context gate waits matching completed native compaction and readback; compatible contexts cost zero model calls', async () => {
  const f = fixture(); const result = await f.run();
  assert.equal(result.repair, 'native_compaction');
  assert.equal(f.receipt.status, 'confirmed');
  assert.deepEqual(f.calls, ['codex/model-context/read', 'thread/compact/start', 'codex/model-context/read']);
  const compatible = fixture({ mismatch: false });
  await compatible.run(); assert.deepEqual(compatible.calls, ['codex/model-context/read']);
});
for (const failure of ['request', 'turn', 'business', 'timeout']) test(`context gate retains unknown ${failure} receipt and never replays`, async () => {
  const f = fixture({ failure, drop: failure === 'timeout' });
  await assert.rejects(f.run(), error => error.contextRepairUncertain === true);
  assert.equal(f.receipt.status, 'unknown');
  if (['request', 'timeout'].includes(failure)) {
    await assert.rejects(f.run(), /尚未确认/);
    assert.equal(f.calls.filter(method => method === 'thread/compact/start').length, 1);
  }
});
test('late native compaction marker reconciles an unknown receipt without repeating mutation', async () => {
  const f = fixture({ drop: true });
  await assert.rejects(f.run()); f.reconcile();
  assert.equal((await f.run()).repair, 'reconciled');
  assert.equal(f.receipt.reconciled, true);
  assert.equal(f.calls.filter(method => method === 'thread/compact/start').length, 1);
});
