import test from 'node:test';
import assert from 'node:assert/strict';
import { eventRow, filterEvents, healthSummary, holdReading, powerChecks } from './maintenance-model.mjs';

const check = (id, status = 'ok') => ({ id, label: id, status, detail: 'd' });

test('sem diagnostico nao diz que esta tudo bem', () => {
  assert.equal(healthSummary(undefined).headline.level, 'unknown');
  assert.equal(healthSummary({ checks: [] }).headline.level, 'unknown');
  assert.equal(healthSummary({ checks: [check('firebird-service')] }).headline.level, 'ok');
});

test('falha vira problema com passo e tela; arquivo ausente tambem', () => {
  const result = healthSummary({ checks: [{ label: 'Diretorio backups', status: 'error' }, check('firebird-service', 'error'), check('firebird-login', 'warning'), check('tronfire-mode', 'warning')], tronfire: { containers: [{ name: 'worker', status: 'exited' }] } });
  assert.equal(result.headline.level, 'critical');
  assert.deepEqual(result.problems.map(item => item.level), ['critical', 'critical', 'warning', 'warning']);
  assert.match(result.problems[0].title, /pasta dos backups/);
  assert.equal(result.problems[1].action.view, 'tronfire');
});

test('antes de desligar: conexoes, trabalho em andamento e efeito na loja', () => {
  const busy = powerChecks({ database: { productionConnections: { total: 17 }, databases: [{ name: 'LOJA', operationStatus: 'RUNNING' }] }, cluster: { mode: 'simple' } });
  assert.deepEqual(busy.checks.map(item => item.state), [false, false]);
  assert.match(busy.checks[1].text, /backup ou manutenção em LOJA/);
  assert.equal(busy.stopsStore, true);
  const unknown = powerChecks({ database: null, cluster: { mode: 'ha', nodeRole: 'standby' } });
  assert.deepEqual(unknown.checks.map(item => item.state), [null, null]);
  assert.equal(unknown.stopsStore, false);
});

test('suspensao aparece no principal e no reserva, mas so o principal reativa', () => {
  assert.deepEqual(holdReading({ maintenance: { active: true, mode: 'ha', startedAt: 'x' }, cluster: { nodeRole: 'primary' } }), { active: true, since: 'x', canResume: true });
  assert.equal(holdReading({ failoverMaintenance: { active: true }, cluster: { nodeRole: 'standby' } }).canResume, false);
});

test('eventos viram frases e os desconhecidos continuam visiveis', () => {
  assert.equal(eventRow({ type: 'FIREBIRD_HOST_RESTART' }).text, 'Firebird reiniciado pelo painel');
  assert.deepEqual([eventRow({ type: 'APP_RESTART', details: { app: 'kds' } }).text, eventRow({ type: 'NOVO_TIPO' }).text], ['kds: reiniciado', 'novo tipo']);
  assert.equal(eventRow({ type: 'TRONSOFTOS_UPDATE_UPDATE-MAIN', details: { exitCode: 1 } }).level, 'critical');
  assert.equal(filterEvents([{ type: 'LOGIN_OK' }, { type: 'X_FAILED', details: { error: 'sem rede' } }], { onlyProblems: true })[0].text, 'x failed: sem rede');
});
