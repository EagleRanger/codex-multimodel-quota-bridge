import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeTargetHistory } from '../vendor/codex-model-picker/src/initialization-turn.mjs';

function fixture(pages, eventStatus) {
  let listener, tick = 0, reads = 0, starts = 0, removed = false;
  const options = {
    threadId: 'target', provider: 'openai', timeoutMs: 2000,
    now: () => tick,
    subscribe: fn => { listener = fn; return () => { removed = true; }; },
    pause: async ms => { tick += ms; if (eventStatus) listener({ type: 'mcp-notification', method: 'turn/completed', params: { threadId: 'target', turn: { id: 'init', status: eventStatus } } }); },
    request: async method => {
      if (method === 'turn/start') { starts++; return { turn: { id: 'init' } }; }
      const data = pages[Math.min(reads++, pages.length - 1)];
      return { data };
    },
  };
  return { options, stats: () => ({ reads, starts, removed }) };
}

test('in-flight interrupted snapshot waits for exact native completion', async () => {
  const f = fixture([[{ id: 'init', status: 'interrupted' }]], 'completed');
  assert.equal(await initializeTargetHistory(f.options), 'materialized');
  assert.deepEqual(f.stats(), { reads: 1, starts: 1, removed: true });
});

test('completed history from another turn cannot satisfy initialization', async () => {
  const f = fixture([[{ id: 'unrelated', status: 'completed' }], [{ id: 'init', status: 'completed' }]]);
  assert.equal(await initializeTargetHistory(f.options), 'materialized');
  assert.equal(f.stats().reads, 2);
});

test('a late persisted exact completion reconciles without another turn', async () => {
  const f = fixture([[{ id: 'init', status: 'interrupted' }], [{ id: 'init', status: 'completed' }]]);
  assert.equal(await initializeTargetHistory(f.options), 'materialized');
  assert.equal(f.stats().starts, 1);
});

test('confirmed interrupted notification fails without being classified unknown', async () => {
  const f = fixture([[{ id: 'init', status: 'interrupted' }]], 'interrupted');
  await assert.rejects(initializeTargetHistory(f.options), e => /failed: interrupted/.test(e.message) && !e.initializationUncertain);
  assert.equal(f.stats().removed, true);
});

test('an unconfirmed terminal snapshot times out uncertain without replay', async () => {
  const f = fixture([[{ id: 'init', status: 'interrupted' }]]);
  await assert.rejects(initializeTargetHistory(f.options), e => e.initializationUncertain === true);
  assert.equal(f.stats().starts, 1);
  assert.equal(f.stats().removed, true);
});

test('lost start acknowledgement stays uncertain and unsubscribes', async () => {
  const f = fixture([]);
  f.options.request = async () => { throw new Error('transport timeout'); };
  await assert.rejects(initializeTargetHistory(f.options), e => e.initializationUncertain === true);
  assert.equal(f.stats().removed, true);
});
