import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEventLog } from './event-log.mjs';
import { haTimeline } from './ha-timeline.mjs';

test('esconde copias que deram certo, mas mostra quando a copia voltou', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-'));
  const file = path.join(dir, 'events.jsonl');
  const types = ['HA_FAILOVER_AUTO_PROMOTED', 'HA_SYNC_STARTED', 'HA_SYNC_FAILED', 'HA_SYNC_FINISHED', 'HA_SYNC_FINISHED', 'LOGIN', 'NODE_IDENTITY_UPDATED'];
  fs.writeFileSync(file, types.map((type, id) => JSON.stringify({ id, type, createdAt: `t${id}`, details: { stdout: 'x', error: 'e' } })).join('\n') + '\n');
  const log = createEventLog({ file });
  const events = haTimeline((accept, limit) => log.find(accept, limit));
  assert.deepEqual(events.map(event => [event.type, event.createdAt]), [['NODE_IDENTITY_UPDATED', 't6'], ['HA_SYNC_RECOVERED', 't3'], ['HA_SYNC_FAILED', 't2'], ['HA_FAILOVER_AUTO_PROMOTED', 't0']]);
  assert.equal(events[2].details.stdout, undefined);
  assert.equal(log.find(() => true, 100, 2).length, 2);
  fs.rmSync(dir, { recursive: true });
});
