import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeeperOutageTracker } from '../vendor/codex-model-picker/src/keeper-lifecycle.mjs';

test('closed debug port errors expire rather than keeping the helper alive forever', () => {
  let time = 0;
  const tracker = createKeeperOutageTracker({ now: () => time });
  assert.equal(tracker.unreachable(), false);
  time = 59_999;
  assert.equal(tracker.unreachable(), false);
  time = 60_000;
  assert.equal(tracker.unreachable(), true);
});

test('a recovered renderer resets the outage deadline; mixed empty/error checks share one deadline', () => {
  let time = 0;
  const tracker = createKeeperOutageTracker({ timeoutMs: 10, now: () => time });
  tracker.unreachable();
  time = 9;
  tracker.healthy();
  assert.equal(tracker.unreachable(), false);
  time = 18;
  assert.equal(tracker.unreachable(), false);
  time = 19;
  assert.equal(tracker.unreachable(), true);
});
