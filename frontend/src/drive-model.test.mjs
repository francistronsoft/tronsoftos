import test from 'node:test';
import assert from 'node:assert/strict';
import { driveSummary, filesBeyond } from './drive-model.mjs';

const now = Date.parse('2026-12-31T12:00:00Z');
const at = hours => new Date(now - hours * 3600_000).toISOString();
const backup = (hours, size = 1e9) => ({ name: `erp-${hours}.gbk.gz`, modifiedAt: at(hours), size });
const local = hours => [backup(hours), { name: `erp-${hours}.gbk.gz.manifest.json`, modifiedAt: at(hours), size: 100 }];
const base = {
  now, rclone: { enabled: true, remote: 'gdrive', configConfigured: true, remoteRetentionDays: 3, tokenStatus: { configured: true, hasRefreshToken: true } },
  quota: { ok: true, total: 60e9, used: 10e9, free: 50e9, raw: { trashed: 0 } },
  upload: { ok: true, scheduled: true, running: false, lastOk: true }, central: { connected: true },
  remoteFiles: [backup(1), backup(25), backup(49)], localFiles: [...local(1), ...local(25)]
};
const run = over => driveSummary({ ...base, ...over });
const ids = result => result.problems.map(item => item.id);

test('em dia, com espaco: tudo certo', () => {
  const result = run();
  assert.deepEqual(ids(result), []);
  assert.equal(result.headline.level, 'ok');
});

test('sem listar o Drive ou sem quota nao diz que esta certo', () => {
  assert.equal(run({ remoteFiles: null }).headline.level, 'unknown');
  assert.equal(run({ quota: null }).headline.level, 'unknown');
});

test('30 dias que nao cabem viram a causa do Drive cheio', () => {
  const remoteFiles = Array.from({ length: 8 }, (_, index) => backup(1 + index * 24, 8e9));
  const result = run({ rclone: { ...base.rclone, remoteRetentionDays: 30 }, remoteFiles, quota: { ok: true, total: 60e9, used: 60e9, free: 0, raw: { trashed: 6e9 } }, upload: { ...base.upload, lastOk: false, error: { code: 'google_drive_full', message: 'x' } } });
  assert.deepEqual(ids(result), ['full']);
  assert.match(result.problems[0].steps[0], /reduza para até 5 dias/);
  assert.match(result.problems[0].steps[1], /lixeira/);
});

test('autorizacao recusada pede uma reconexao, sem repetir a falha de envio', () => {
  const result = run({ quota: { ok: false, code: 'google_drive_auth_expired' }, remoteFiles: null, upload: { ...base.upload, lastOk: false, error: { code: 'google_drive_auth_expired' } } });
  assert.deepEqual(ids(result), ['auth']);
});

test('agendamento parado e envio desligado sao criticos', () => {
  assert.deepEqual(ids(run({ upload: { ...base.upload, scheduled: false } })), ['timer']);
  assert.deepEqual(ids(run({ rclone: { ...base.rclone, enabled: false } })), ['disabled']);
});

test('backup sem manifesto ainda esta sendo feito; o concluido ha 5 horas esta atrasado', () => {
  assert.equal(run({ localFiles: [...base.localFiles, backup(5.5)] }).headline.level, 'ok');
  assert.deepEqual(ids(run({ localFiles: [...base.localFiles, ...local(5)] })), ['late']);
});

test('servidor reserva nao acusa falta de envio', () => {
  const result = run({ nodeRole: 'standby', upload: { ...base.upload, scheduled: false }, localFiles: [] });
  assert.equal(result.headline.level, 'info');
});

test('sem backup local novo, aponta o banco e nao o Drive', () => {
  const old = [backup(30), backup(60), backup(90)];
  assert.deepEqual(ids(run({ remoteFiles: old, localFiles: local(30) })), ['local']);
});

test('conta o que sera apagado ao reduzir os dias', () => {
  assert.deepEqual(filesBeyond(base.remoteFiles, 1, now), { count: 2, bytes: 2e9 });
});
