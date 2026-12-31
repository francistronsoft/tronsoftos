import test from 'node:test';
import assert from 'node:assert/strict';
import { ageText, databaseHref, databaseVerdict, gapExplanation, gapReading, machineName, parseDatabaseRoute, programName, serverTimeText, transactionsPanel } from './database-view.mjs';

const now = Date.parse('2026-12-31T15:00:00Z');
const db = { id: 'a', name: 'ERP', isPrimary: true, backupEnabled: true, backupFrequencyMinutes: 60, lastBackupAt: '2026-12-31T14:40:00Z', status: 'ONLINE' };
const healthy = { ok: true, transactionHealth: { oldestTransaction: 100, nextTransaction: 300 } };

test('route keeps the database and falls back to the summary tab', () => {
  assert.deepEqual(parseDatabaseRoute(databaseHref('x y', 'sessions')), { id: 'x y', tab: 'sessions' });
  assert.deepEqual(parseDatabaseRoute('#databases/abc'), { id: 'abc', tab: 'summary' });
  assert.deepEqual(parseDatabaseRoute('#databases/abc/nada'), { id: 'abc', tab: 'summary' });
  assert.equal(parseDatabaseRoute('#databases'), null);
  assert.equal(parseDatabaseRoute('#databases/%E0%A4%A'), null);
});

test('a healthy database has no reasons', () => {
  assert.deepEqual(databaseVerdict(db, healthy, { now }), { level: 'ok', label: 'Tudo certo', color: 'success', reasons: [] });
});

test('a database that answers is not healthy with a high gap or a late backup', () => {
  const gap = { ok: true, transactionHealth: { oldestTransaction: 0, nextTransaction: 1_200_000 } };
  const verdict = databaseVerdict({ ...db, lastBackupAt: '2026-12-31T10:00:00Z' }, gap, { now });
  assert.equal(verdict.level, 'critical');
  assert.deepEqual(verdict.reasons.map(item => item.tab), ['transactions', 'backups']);
  assert.equal(databaseVerdict({ ...db, lastBackupAt: '2026-12-31T10:00:00Z' }, healthy, { now, servesBackups: false }).level, 'ok');
});

test('missing readings are unknown, never zero', () => {
  assert.deepEqual(gapReading({ oldestTransaction: null, nextTransaction: null }), { gap: null, level: 'unknown' });
  assert.equal(databaseVerdict(db, { ok: true, transactionHealth: null }, { now }).level, 'unknown');
  assert.equal(databaseVerdict(db, undefined, { now }).level, 'unknown');
  assert.match(transactionsPanel({ gap: null, health: {}, holders: [] }), /Sem leitura/);
  assert.doesNotMatch(transactionsPanel({ gap: null, health: {}, holders: [] }), /Normal/);
});

test('index alert only affects its own database', () => {
  const alerts = [{ details: { kind: 'DATABASE_MISSING_ACTIVE_INDEXES', databaseId: 'b' } }];
  assert.equal(databaseVerdict(db, healthy, { now, alerts }).level, 'ok');
  assert.equal(databaseVerdict({ ...db, id: 'b' }, healthy, { now, alerts }).level, 'critical');
});

test('explains who holds the gap', () => {
  const holder = { remoteProcess: 'C:\\Tron\\Retaguarda.exe', remoteAddress: '192.168.0.5/5112', ageSeconds: 3 * 86400, gapAfterClosing: 110000 };
  const text = gapExplanation({ gap: 700000, heldGap: 699000, holders: [holder], transactionGap: { severity: 'WARNING' } });
  assert.match(text, /preso por Retaguarda\.exe, em 192\.168\.0\.5, aberto há 3 dias/);
  assert.match(text, /110\.000/);
  assert.match(gapExplanation({ gap: 700000, heldGap: 0, holders: [], transactionGap: { severity: 'WARNING' } }), /sweep deve reduzi-lo/);
  assert.match(gapExplanation({ gap: 700000, heldGap: 1000, holders: [holder], transactionGap: { severity: 'WARNING' } }), /ja pode ser limpa pelo sweep\. O restante, 1\.000/);
  assert.match(gapExplanation({ gap: 20, heldGap: 20, holders: [holder], transactionGap: { severity: 'OK' } }), /gap está normal/);
});

test('escapes names sent by the workstations', () => {
  const html = transactionsPanel({ gap: 10, heldGap: 10, health: { oldestTransaction: 1, nextTransaction: 11 }, transactionGap: {}, holders: [{ remoteProcess: '<img src=x>', remoteAddress: '<b>', ageSeconds: 5, heldGap: 10, changes: 2 }] });
  assert.doesNotMatch(html, /<img|<b>/);
});

test('texts', () => {
  assert.equal(ageText(30), 'menos de 1 min');
  assert.equal(ageText(90000), '1 dia e 1h');
  assert.equal(programName('/opt/x/gbak'), 'gbak');
  assert.equal(programName(null), 'Programa não informado');
  assert.equal(machineName(null), 'próprio servidor');
  assert.equal(serverTimeText('2026-12-25 19:46:01.1'), '25/12/2026 19:46');
});
