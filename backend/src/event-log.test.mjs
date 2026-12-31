import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEventLog, isRoutineEvent } from './event-log.mjs';

const day = 24 * 60 * 60_000;
const start = Date.parse('2026-01-01T00:00:00Z');
function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'event-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'events.jsonl');
  const clock = { at: start };
  const open = () => createEventLog({ file, now: () => clock.at, ...options });
  const event = (id, extra = {}) => ({ id, type: 'X', ...extra, createdAt: new Date(clock.at).toISOString() });
  return { file, clock, open, event };
}

test('reads the newest events first across blocks, accents and damaged lines', t => {
  const { file, open, event } = setup(t);
  const log = open();
  for (let i = 0; i < 3000; i += 1) log.append(event(i, { text: 'transação é ação '.repeat(i % 9) }));
  fs.appendFileSync(file, '{"id":"cortado\n');
  log.append(event('big', { text: 'ç'.repeat(200_000) }));
  log.append(event('last'));
  const events = log.read(3002);
  assert.deepEqual(events.slice(0, 3).map(item => item.id), ['last', 'big', 2999]);
  assert.equal(events[1].text.length, 200_000);
  assert.equal(events.length, 3002);
  assert.ok(!events.some(item => item.text?.includes('\uFFFD')));
  assert.equal(log.read('abc').length, 100);
});

test('size limit keeps one previous file and never loses the newest events', t => {
  const { file, open, event } = setup(t, { maxBytes: 5000 });
  const log = open();
  for (let i = 0; i < 1000; i += 1) log.append(event(i));
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['events.jsonl', 'events.jsonl.1']);
  for (const name of [file, `${file}.1`]) assert.ok(fs.statSync(name).size < 5200);
  assert.deepEqual(log.read(60).map(item => item.id), Array.from({ length: 60 }, (_, i) => 999 - i));
});

test('age limit counts from the first event, even after a restart', t => {
  const { file, clock, open, event } = setup(t);
  open().append(event('old'));
  clock.at += 89 * day;
  open().append(event('same file'));
  assert.ok(!fs.existsSync(`${file}.1`));
  clock.at += 2 * day;
  const log = open();
  log.append(event('new file'));
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 1);
  assert.deepEqual(log.read(10).map(item => item.id), ['new file', 'same file', 'old']);
});

test('an empty file from the installer works and missing files read as empty', t => {
  const { file, open, event } = setup(t);
  assert.deepEqual(open().read(), []);
  fs.writeFileSync(file, '');
  const log = open();
  log.append(event('first'));
  assert.equal(log.read()[0].id, 'first');
});

test('only successful probes are routine', () => {
  const executed = (operationClass, origin) => isRoutineEvent('FIREBIRD_HOST_SCRIPT_EXECUTED', { operationClass, origin });
  assert.ok(executed('monitor', 'worker'));
  assert.ok(executed('manual', 'legacy'));
  for (const kind of ['backup', 'sweep', 'validation', 'manual']) assert.ok(!executed(kind, 'backend'));
  assert.ok(isRoutineEvent('FIREBIRD_MONITOR_COMPLETED', { ok: true, timedOut: false, slowFailures: 0 }));
  for (const bad of [{ ok: false }, { ok: true, timedOut: true }, { ok: true, slowFailures: 1 }]) assert.ok(!isRoutineEvent('FIREBIRD_MONITOR_COMPLETED', bad));
  for (const type of ['FIREBIRD_HOST_SCRIPT_FAILED', 'FIREBIRD_MONITOR_SLOW', 'CENTRAL_SYNC_FAILED']) assert.ok(!isRoutineEvent(type, {}));
});
