import test from 'node:test';
import assert from 'node:assert/strict';
import { newerThan, updateSummary } from './update-model.mjs';

const found = { version: '0.1.162', buildNumber: 200, behind: 2, notes: ['0.1.163', '0.1.162', '0.1.161', '0.1.160'].map(version => ({ version, items: ['x'] })) };
const idle = { databases: [{ name: 'LOJA', operationStatus: 'IDLE' }] };
const base = (check, extra = {}) => updateSummary({ updates: { build: { version: '0.1.160' }, check, ...extra }, cluster: { mode: 'simple' }, database: idle });

test('versao nova mostra so as novidades entre a instalada e a publicada', () => {
  const result = base({ ok: true, found });
  assert.equal(result.available, true);
  assert.deepEqual(result.notes.map(item => item.version), ['0.1.162', '0.1.161']);
  assert.equal(result.blocked, false);
  assert.ok(newerThan('0.1.100', '0.1.99') && !newerThan('0.1.9', '0.1.10') && !newerThan('x', '0.1.1'));
});

test('sem consulta ou com consulta falha nunca diz que esta atualizado', () => {
  assert.equal(base({ found: null, ok: null }).headline.level, 'unknown');
  assert.equal(base({ found: null, ok: false, error: 'x' }).headline.level, 'unknown');
  assert.equal(base({ found: { ...found, behind: 0 }, ok: false }).headline.level, 'unknown');
  assert.equal(base({ found: { ...found, behind: 0 }, ok: true }).headline.level, 'ok');
});

test('backup em andamento e reserva desatualizado seguram a atualizacao', () => {
  const updates = { build: { version: '0.1.160' }, check: { ok: true, found } };
  const busy = updateSummary({ updates, cluster: { mode: 'simple' }, database: { databases: [{ name: 'LOJA', operationStatus: 'RUNNING' }] } });
  assert.equal(busy.blocked, true);
  const ha = (buildNumber, updateStatus) => updateSummary({ updates, cluster: { mode: 'ha', nodeRole: 'primary', sync: { standbyHost: '10.0.0.2' }, standbyHealth: { ok: true, buildNumber, updateStatus } }, database: idle });
  assert.match(ha(198).headline.text, /bloqueada: o servidor reserva \(standby\)/);
  assert.equal(ha(198).blocks[0].id, 'standby');
  assert.match(busy.headline.text, /bloqueada: há um backup/);
  assert.doesNotMatch(ha(200).headline.text, /bloqueada/);
  assert.deepEqual([ha(198).blocked, ha(200).blocked, ha(undefined).blocked], [true, false, true]);
  assert.match(ha(200, 'running').headline.text, /ainda está atualizando/);
  assert.match(ha(200, 'failed').headline.text, /reserva \(standby\) falhou/);
  assert.equal(updateSummary({ updates, cluster: { mode: 'ha', nodeRole: 'primary', sync: {} }, database: idle }).blocked, false);
  assert.equal(updateSummary({ updates, cluster: { mode: 'simple' }, database: null }).checks[0].state, null);
});
