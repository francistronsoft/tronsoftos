import test from 'node:test';
import assert from 'node:assert/strict';
import { assertStandbyFirst, currentUpdateStatus, standbyUpdateState } from './update-order.mjs';

test('so libera o principal com o reserva instalado na versao nova', () => {
  const state = health => standbyUpdateState(health, 200);
  assert.equal(state({ ok: true, buildNumber: 200, updateStatus: 'success' }), 'ready');
  assert.equal(state({ ok: true, buildNumber: 201 }), 'ready');
  assert.equal(state({ ok: true, buildNumber: 199 }), 'outdated');
  assert.equal(state({ ok: true, buildNumber: 200, updateStatus: 'running' }), 'updating');
  assert.equal(state({ ok: true, buildNumber: 200, updateStatus: 'failed' }), 'failed');
  assert.deepEqual([state(null), state({ ok: false }), state({ ok: true }), standbyUpdateState({ ok: true, buildNumber: 200 }, null)], Array(4).fill('unknown'));
});

test('o servidor recusa a ordem errada, so no principal com reserva', () => {
  const run = (buildNumber, extra = {}) => assertStandbyFirst({ identity: { deploymentMode: 'ha', nodeRole: 'primary' }, standbyHost: '10.0.0.2', health: { ok: true, buildNumber }, targetBuild: 200, ...extra });
  assert.throws(() => run(199), { statusCode: 409 });
  assert.throws(() => run(200, { health: { ok: false } }), { statusCode: 409 });
  run(200);
  run(199, { identity: { deploymentMode: 'ha', nodeRole: 'standby' } });
  run(199, { identity: { deploymentMode: 'simple', nodeRole: 'primary' } });
  run(199, { standbyHost: '' });
});

test('falha antiga deixa de contar depois de uma instalacao nova', () => {
  const failed = { status: 'failed', finishedAt: '2026-12-31T10:00:00Z' };
  assert.equal(currentUpdateStatus(failed, '2026-12-31T09:59:00Z'), 'failed');
  assert.equal(currentUpdateStatus(failed, '2026-12-31T11:00:00Z'), null);
  assert.equal(currentUpdateStatus({ status: 'success' }, null), 'success');
  assert.equal(currentUpdateStatus(null), null);
});
