import test from 'node:test';
import assert from 'node:assert/strict';
import { alertDestination, attentionList, hostReadings, mainCards } from './dashboard-model.mjs';

const now = Date.parse('2026-12-31T13:00:00Z');
const ago = minutes => new Date(now - minutes * 60_000).toISOString();
const db = { id: 'a', name: 'ERP', isPrimary: true, backupEnabled: true, backupFrequencyMinutes: 30, lastBackupAt: ago(10) };
const database = (changes = {}) => ({
  databases: [db], ha: { nodeRole: 'primary' },
  indexHealth: [{ databaseId: 'a', transactionHealth: { oldestTransaction: 1, nextTransaction: 101 }, transactionGap: {} }],
  metrics: { latest: [
    { scope: 'SERVER', target: 'firebird_uptime', uptimeSeconds: '90000', createdAt: ago(2) },
    { scope: 'SERVER', target: '/firebird/data', diskUsedPercent: 40, diskFreeBytes: String(300 * 1024 ** 3), createdAt: ago(2) }] },
  ...changes
});
const drive = { rclone: { remote: 'gdrive', configConfigured: true }, quota: { ok: true, percentUsed: 98, free: 1024 ** 3, total: 50 * 1024 ** 3 } };
const card = (cards, id) => cards.find(item => item.id === id);

test('each alert leads to the screen that solves it', () => {
  assert.equal(alertDestination({ code: 'FIREBIRD_TRANSACTION_GAP_erp', details: { databaseId: 'a' } }).section, 'databases/a/transactions');
  assert.equal(alertDestination({ code: 'BACKUP_FAILED' }).section, 'backups');
  assert.equal(alertDestination({ message: 'Google Drive com 95% de uso' }).view, 'backups');
  assert.equal(alertDestination({ message: 'Standby atrasado: 40 min sem backup validado/restauravel' }).view, 'cluster');
  assert.equal(alertDestination({ message: 'App gerenciado offline' }).view, 'apps');
  assert.equal(alertDestination({ message: 'texto desconhecido' }), null);
});

test('attention joins repeats, keeps the oldest time and puts critical first', () => {
  const items = attentionList([
    { severity: 'warning', message: 'gap', code: 'X', createdAt: ago(10) },
    { severity: 'warning', message: 'gap', code: 'X', createdAt: ago(120) },
    { severity: 'critical', message: 'falha' }], database(), now);
  assert.deepEqual(items.map(item => [item.level, item.age]), [['critical', null], ['warning', '2h']]);
});

test('late backup needs attention on the primary but not on the standby', () => {
  const late = { databases: [{ ...db, lastBackupAt: ago(600) }] };
  assert.equal(attentionList([], database(late), now)[0].destination.section, 'databases/a/backups');
  assert.equal(attentionList([], database({ ...late, ha: { nodeRole: 'standby' } }), now).length, 0);
  assert.equal(card(mainCards({}, database(late), now), 'backup').level, 'warning');
});

test('cards read real values and flag a full drive', () => {
  const cards = mainCards({ backups: drive }, database(), now);
  assert.equal(card(cards, 'firebird').value, 'Ligado há 1 dia e 1h');
  assert.equal(card(cards, 'firebird').level, 'ok');
  assert.equal(card(cards, 'backup').value, 'Há 10 min');
  assert.equal(card(cards, 'drive').level, 'critical');
  assert.equal(card(cards, 'disk').detail, 'Bancos: 300 GB livres');
});

test('missing or old readings never look normal', () => {
  const cards = mainCards({ backups: { rclone: drive.rclone, quota: null } }, null, now);
  for (const item of cards) assert.deepEqual([item.level, item.value], ['unknown', 'Sem leitura']);
  assert.equal(attentionList([], null, now).length, 1);
  const old = { latest: [{ scope: 'HOST', target: 'x', cpuPercent: 3, createdAt: ago(60) }] };
  assert.equal(hostReadings(old, now).hostCpu, null);
  const noGap = mainCards({}, database({ indexHealth: [{ databaseId: 'a', error: 'x' }] }), now);
  assert.equal(card(noGap, 'firebird').detail, 'Gap sem leitura');
});
