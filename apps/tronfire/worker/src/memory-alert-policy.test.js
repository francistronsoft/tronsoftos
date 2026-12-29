import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { memoryAlertPolicy } from './memory-alert-policy.js';

const W = 'FIREBIRD_MEMORY_WARNING';
const C = 'FIREBIRD_MEMORY_CRITICAL';
const act = value => {
  const policy = memoryAlertPolicy('FIREBIRD', value);
  return [policy.open?.type || null, policy.resolve];
};

test('opens by level and closes the other level', () => {
  assert.deepEqual(act(86.2), [W, [C]]);
  assert.deepEqual(act(95), [C, [W]]);
});

test('closes both when memory recovers, but not while it hovers near the limit', () => {
  assert.deepEqual(act(0.4), [null, [C, W]]);
  assert.deepEqual(act(79.9), [null, [C, W]]);
  assert.deepEqual(act(82), [null, [C]]);
});

test('a failed reading neither opens nor closes alerts', () => {
  for (const value of [null, undefined, NaN]) assert.deepEqual(act(value), [null, []]);
});

test('every memory alert in the worker goes through the policy', () => {
  const worker = readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(worker, /createAlertOnce\('(FIREBIRD|HOST)_MEMORY/);
  assert.equal(worker.match(/await applyMemoryAlert\(/g).length, 3);
});
