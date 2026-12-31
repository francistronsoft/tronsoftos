import test from 'node:test';
import assert from 'node:assert/strict';
import { copyReading, haSummary, haTimeline, servers, takeoverReading } from './ha-model.mjs';

const ready = { ok: true, databaseCount: 1, readyCount: 1, allReady: true, databases: [{ alias: 'A', name: 'ERP', standbyStatus: 'READY' }] };
const failover = { enabled: true, timeoutSeconds: 60, watchdogActive: true };
function cluster(over = {}) {
  return {
    mode: 'ha', nodeName: 'srv-01', nodeRole: 'primary', build: { version: '0.1.161' },
    guard: { status: 'ok', activeNode: 'srv-01', canServeProduction: true, canHoldVip: true },
    vipStatus: { vip: '10.0.0.9', reachable: true, localPresent: true, holder: { nodeName: 'srv-01', nodeRole: 'primary' } },
    sync: { status: 'success', standbyHost: '10.0.0.2', sshValidated: true, standbyReady: true, standbyLagMinutes: 2, tronfireStandby: ready },
    standbyHealth: { ok: true, version: '0.1.161' },
    peerDashboard: { ok: true, cluster: { nodeName: 'srv-02', nodeRole: 'standby', failover } },
    failover: { enabled: true, timeoutSeconds: 60, watchdogActive: false },
    ...over
  };
}
const run = over => haSummary({ cluster: cluster(over) });
const ids = summary => summary.problems.map(item => item.id);

test('tudo certo so quando a loja atende e o reserva pode assumir', () => {
  const result = run();
  assert.equal(result.headline.level, 'ok');
  assert.deepEqual(ids(result), []);
  assert.match(result.takeover.text, /60 segundos.*2 min/);
});

test('sem leitura do reserva nunca vira tudo certo', () => {
  const result = run({ peerDashboard: null });
  assert.equal(result.headline.level, 'unknown');
  assert.equal(result.takeover.automatic, null);
  const unread = run({ sync: { ...cluster().sync, tronfireStandby: { ok: false }, standbyReady: false } });
  assert.equal(unread.copy.level, 'unknown');
  assert.deepEqual(ids(unread), ['copy-unknown']);
});

test('reserva desligado: a loja atende sem protecao', () => {
  const result = run({ standbyHealth: { ok: false }, peerDashboard: null, sync: { ...cluster().sync, status: 'failed', standbyReady: false, tronfireStandby: { ok: false } } });
  assert.deepEqual(ids(result), ['reserve-offline']);
  assert.match(result.headline.text, /sem proteção/);
});

test('antigo principal que volta nao deve ser confirmado', () => {
  const result = run({
    guard: { status: 'blocked', returnedFormerPrimary: true, activeNode: 'srv-02', localActivationRequired: true, localActivationValid: false },
    vipStatus: { vip: '10.0.0.9', reachable: true, localPresent: false, holder: { nodeName: 'srv-02', nodeRole: 'primary' } }
  });
  assert.equal(result.problems[0].id, 'replaced');
  assert.match(result.problems[0].steps[0], /Não confirme/);
  assert.ok(!ids(result).includes('activation') && !ids(result).includes('address-elsewhere'));
});

test('principal que aguarda confirmacao manda conferir o outro antes', () => {
  const result = run({ guard: { status: 'blocked', activeNode: 'srv-01', localActivationRequired: true, localActivationValid: false } });
  assert.equal(result.problems[0].id, 'activation');
});

test('dois principais e o aviso mais grave', () => {
  const peer = cluster().peerDashboard;
  const result = run({ peerDashboard: { ...peer, cluster: { ...peer.cluster, nodeRole: 'primary' } } });
  assert.equal(result.problems[0].id, 'two-primaries');
  assert.equal(result.takeover.automatic, false);
  assert.equal(result.headline.level, 'critical');
});

const standby = over => cluster({
  nodeName: 'srv-02', nodeRole: 'standby', standbyHealth: undefined, peerDashboard: undefined, failover,
  guard: { status: 'standby', activeNode: 'srv-01' },
  vipStatus: { vip: '10.0.0.9', reachable: true, localPresent: false, holder: { nodeName: 'srv-01', nodeRole: 'primary' } }, ...over
});

test('no reserva, a queda mostra a contagem; sem copia pronta nao promete assumir', () => {
  const down = { ...failover, primaryDownSince: 'x', elapsedSeconds: 20, remainingSeconds: 40 };
  const vipStatus = { vip: '10.0.0.9', reachable: false };
  const ok = haSummary({ cluster: standby({ failover: down, vipStatus }) });
  assert.equal(ok.problems[0].id, 'primary-down');
  assert.match(ok.problems[0].meaning, /40 segundos/);
  assert.equal(ok.servers[0].online, false);
  const late = haSummary({ cluster: standby({ failover: down, vipStatus, sync: { ...cluster().sync, standbyReady: false, standbyLagMinutes: 90 } }) });
  assert.match(late.problems[0].meaning, /não assume/);
  assert.match(late.problems[0].steps.join(' '), /pode perder vendas/);
});

test('troca desligada, manutencao e recuperacao nao contam como protecao', () => {
  assert.equal(takeoverReading(standby({ failover: { ...failover, enabled: false } })).automatic, false);
  assert.equal(takeoverReading(standby({ failover: { ...failover, maintenanceBlock: { active: true } } })).automatic, false);
  assert.equal(takeoverReading(standby({ nodeRole: 'recovery' })).automatic, false);
});

test('suspensao feita neste principal aparece mesmo sem leitura do reserva', () => {
  const result = run({ maintenance: { active: true, mode: 'ha' }, peerDashboard: null });
  assert.deepEqual(ids(result), ['maintenance']);
  assert.equal(result.takeover.automatic, false);
});

test('copia sem data ou com banco pendente nao e pronta', () => {
  assert.equal(copyReading({ standbyLagMinutes: null, tronfireStandby: { ...ready, readyCount: 0, databases: [{ name: 'ERP', standbyStatus: 'PENDING' }] } }).text, 'Nenhuma cópia');
  assert.equal(copyReading({ standbyLagMinutes: 25, tronfireStandby: ready }).level, 'critical');
});

test('principal aparece primeiro nos dois servidores', () => {
  assert.deepEqual(servers(standby()).map(item => [item.name, item.here]), [['srv-01', false], ['srv-02', true]]);
});

test('historico junta repeticoes e ignora tipos desconhecidos', () => {
  const event = (id, type, details = {}) => ({ id, type, details, createdAt: `2026-12-31T0${id}:00:00Z` });
  const items = haTimeline([event(5, 'HA_SYNC_RECOVERED'), event(4, 'HA_SYNC_FAILED'), event(3, 'HA_SYNC_FAILED'), event(2, 'OUTRO'), event(1, 'CLUSTER_NODE_RECOVERY_MODE', { nodeName: 'srv-01' })]);
  assert.deepEqual(items.map(item => item.count), [1, 2, 1]);
  assert.match(items[2].text, /srv-01/);
});
