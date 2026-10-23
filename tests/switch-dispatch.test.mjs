import test from 'node:test';
import assert from 'node:assert/strict';
import { ownsProviderSwitch, createSwitchDispatchClaims } from '../vendor/codex-model-picker/src/switch-dispatch.mjs';
test('auxiliary windows cannot run a native switch broadcast', () => {
  const sourceThreadId='source';
  assert.equal(ownsProviderSwitch({href:'app://-/index.html?initialRoute=%2Favatar-overlay',sourceThreadId,selectedIds:['source'],native:true}),false);
  assert.equal(ownsProviderSwitch({href:'app://-/detached-window.html?initialRoute=%2Fdetached-window',sourceThreadId,selectedIds:[],native:true}),false);
  assert.equal(ownsProviderSwitch({href:'app://-/index.html',sourceThreadId,selectedIds:['another'],native:true}),false);
  assert.equal(ownsProviderSwitch({href:'app://-/index.html',sourceThreadId,selectedIds:['source'],native:true}),true);
});
test('two serialized windows handle the same native selection only once', () => {
  let storage={}; const make=()=>createSwitchDispatchClaims({read:()=>JSON.parse(JSON.stringify(storage)),write:v=>{storage=v;}});
  const first=make(),second=make();
  const request={sourceThreadId:'s',provider:'openai',model:'gpt-6.1-sol',requestedAt:'2026-10-09T03:55:25.000Z'};
  const claimed=first.claim(request); assert.equal(claimed.accepted,true);
  first.finish(claimed.token,'completed');
  assert.equal(second.claim(request).accepted,false);
  assert.equal(second.claim({...request,requestedAt:'2026-10-09T03:56:25.000Z'}).accepted,true);
});
test('an interrupted claim is not replayed after renderer recovery', () => {
  let storage={};const options={read:()=>JSON.parse(JSON.stringify(storage)),write:v=>{storage=v;}};
  const r={sourceThreadId:'s',provider:'zai',model:'glm-5.3-flash',requestId:'req'};
  assert.equal(createSwitchDispatchClaims(options).claim(r).accepted,true);
  assert.equal(createSwitchDispatchClaims(options).claim(r).accepted,false);
});
test('storage failure prevents dispatch rather than falling back to replay', () => {
  const guard=createSwitchDispatchClaims({read:()=>({}),write(){throw Error('disk full');}});
  assert.throws(()=>guard.claim({sourceThreadId:'s',provider:'zai',model:'glm-5.3-flash',requestId:'req'}),/disk full/);
});
