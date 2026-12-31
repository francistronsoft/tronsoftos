import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { driveUploadStatus } from './drive-upload-status.mjs';

const show = (result, timer = 'active') => `Id=tronsoftos-rclone-backup.service\nActiveState=inactive\nResult=${result}\nExecMainExitTimestampMonotonic=900000000\nExecMainStartTimestampMonotonic=880000000\n\nId=tronsoftos-rclone-backup.timer\nActiveState=${timer}\n`;
const stamp = date => `${date.getFullYear()}/${[date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('/')} ${date.toTimeString().slice(0, 8)}`;

test('falha mostra o motivo do Google e ignora erros de execucoes antigas', async t => {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-'));
  t.after(() => fs.rmSync(logDir, { recursive: true }));
  const now = Date.now();
  const old = stamp(new Date(now - 3600_000));
  const recent = stamp(new Date(now - 110_000));
  fs.writeFileSync(path.join(logDir, 'upload.log'), `${old} ERROR : a: invalid_grant\n${recent} ERROR : b.gbk.gz: Failed to copy: googleapi: Error 403: storageQuotaExceeded\n${recent} ERROR : Attempt 3/3 failed with 1 errors\n`);
  const status = await driveUploadStatus({ run: async () => ({ stdout: show('exit-code', 'inactive') }), logDir, now, uptimeSeconds: 1000 });
  assert.equal(status.lastOk, false);
  assert.equal(status.scheduled, false);
  assert.equal(status.error.code, 'google_drive_full');
  assert.equal(Date.parse(status.lastRunAt), now - 100_000);
});

test('sem systemd fica sem leitura, nunca como sucesso', async () => {
  const status = await driveUploadStatus({ run: async () => { throw new Error('x'); }, logDir: '/nao' });
  assert.deepEqual([status.ok, status.lastOk, status.scheduled], [false, null, null]);
});

test('depois de religar, sem execucao ainda, nao inventa horario', async () => {
  const status = await driveUploadStatus({ run: async () => ({ stdout: show('success').replace(/=\d{9}/g, '=0') }), logDir: '/nao' });
  assert.deepEqual([status.lastRunAt, status.lastOk], [null, null]);
});
