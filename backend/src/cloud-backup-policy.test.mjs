import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { cloudBackupPolicy } from './cloud-backup-policy.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = fs.readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
const freshEnv = { RCLONE_REMOTE_RETENTION_DAYS: '3', RCLONE_CLEANUP_BACKUP_TRASH: 'true' };

test('new cloud backup policy keeps three days and cleans only backup trash', () => {
  assert.deepEqual(cloudBackupPolicy(), { remoteRetentionDays: 3, cleanupBackupTrash: true });
  assert.deepEqual(cloudBackupPolicy({}, { ...freshEnv, RCLONE_REMOTE: 'gdrive' }, true), { remoteRetentionDays: 3, cleanupBackupTrash: true });
});

test('existing configured policies, opt-outs and legacy implicit defaults are preserved', () => {
  assert.deepEqual(cloudBackupPolicy({ remoteRetentionDays: 7, cleanupBackupTrash: false }, freshEnv, true), { remoteRetentionDays: 7, cleanupBackupTrash: false });
  assert.deepEqual(cloudBackupPolicy({ remoteRetentionDays: 30 }, {}, true), { remoteRetentionDays: 30, cleanupBackupTrash: false });
  assert.deepEqual(cloudBackupPolicy({}, {}, true), { remoteRetentionDays: 30, cleanupBackupTrash: false });
  assert.deepEqual(cloudBackupPolicy({}, { RCLONE_REMOTE: 'legacy' }), { remoteRetentionDays: 30, cleanupBackupTrash: false });
  assert.deepEqual(cloudBackupPolicy({ remoteRetentionDays: 'invalid' }, {}, true), { remoteRetentionDays: 30, cleanupBackupTrash: false });
});

test('OAuth/settings save preserves the current policy when an older frontend omits it', () => {
  const settings = { enabled: true, remote: 'gdrive', remoteRetentionDays: 9, cleanupBackupTrash: false };
  const context = vm.createContext({
    cloudBackupPolicy, process: { env: freshEnv }, fs: { existsSync: () => true },
    readJson: () => settings, rcloneSettingsPath: '/tmp/settings.json', defaultRcloneConfigPath: () => '/tmp/rclone.conf'
  });
  vm.runInContext(source.slice(source.indexOf('function rawRcloneSettings('), source.indexOf('function canRepairRcloneConfigPath(')), context);
  const result = context.normalizeRcloneSettings({ enabled: true, remote: 'gdrive' });
  assert.equal(result.remoteRetentionDays, 9);
  assert.equal(result.cleanupBackupTrash, false);
});

function uploader(settings, additions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-backup-policy-'));
  const config = path.join(dir, 'rclone.conf'), callsFile = path.join(dir, 'calls.json'), settingsFile = path.join(dir, 'settings.json');
  fs.writeFileSync(config, '');
  const fake = path.join(dir, 'rclone-fixture');
  fs.writeFileSync(fake, [
    '#!/usr/bin/env node',
    'const fs = require("node:fs");',
    'const p = process.env.FIXTURE_CALLS;',
    'const calls = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : [];',
    'const args = process.argv.slice(2);',
    'if (args.includes("--files-from-raw")) args.push(fs.readFileSync(args[args.indexOf("--files-from-raw") + 1], "utf8"));',
    'calls.push(args); fs.writeFileSync(p, JSON.stringify(calls));',
    'if (args[0] === "lsjson") console.log(JSON.stringify([',
    '  { Path: "db/old.gbk.gz", ModTime: "2000-01-01T00:00:00Z" },',
    '  { Path: "db/old.txt", ModTime: "2000-01-01T00:00:00Z" },',
    '  { Path: "db/recent.gbk", ModTime: new Date().toISOString() },',
    '  { Path: "../outside.fbk", ModTime: "2000-01-01T00:00:00Z" }',
    ']));'
  ].join('\n'), { mode: 0o755 });
  if (settings !== undefined) fs.writeFileSync(settingsFile, typeof settings === 'string' ? settings : JSON.stringify({ enabled: true, remote: 'gdrive', path: 'tronsoftos/backups', ...settings }));
  const backups = path.join(dir, 'backups');
  fs.mkdirSync(backups);
  for (const name of ['complete.gbk.gz', 'legacy.fbk', 'writing.gbk', 'unverified.gbk.gz', 'expired.gbk.gz']) {
    fs.writeFileSync(path.join(backups, name), 'backup fixture');
  }
  for (const name of ['complete.gbk.gz', 'legacy.fbk', 'expired.gbk.gz']) {
    fs.writeFileSync(path.join(backups, name + '.manifest.json'), JSON.stringify({
      backupPath: '/firebird/backups/' + name, backupSha256: 'a'.repeat(64),
      backupFinishedAt: new Date().toISOString()
    }));
  }
  fs.utimesSync(path.join(backups, 'expired.gbk.gz'), new Date(0), new Date(0));
  fs.writeFileSync(path.join(backups, 'unverified.gbk.gz.manifest.json'), '{');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^RCLONE_|^TRONSOFTOS_(RCLONE|STATE|LOG)|^TRONFIRE_NODE_ROLE$/.test(key)) delete env[key];
  Object.assign(env, { RCLONE_BIN: fake, RCLONE_CONFIG: config, RCLONE_REMOTE: 'gdrive', TRONSOFTOS_RCLONE_SETTINGS: settingsFile, TRONSOFTOS_LOG_DIR: path.join(dir, 'logs'), FIREBIRD_BACKUP_DIR: path.join(dir, 'backups'), TRONFIRE_NODE_ROLE: 'primary', FIXTURE_CALLS: callsFile, ...additions });
  try {
    const before = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : null;
    const result = spawnSync('bash', [path.join(root, 'scripts/rclone-upload-backups.sh')], { env, encoding: 'utf8', timeout: 15000 });
    const calls = fs.existsSync(callsFile) ? JSON.parse(fs.readFileSync(callsFile, 'utf8')) : [];
    assert.equal(fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : null, before, 'uploader must never rewrite the saved policy');
    return { result, calls };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const shell = { skip: process.platform === 'win32' };
test('uploader targets only old backup files in the configured folder, including trash', shell, () => {
  const { result, calls } = uploader({ remoteRetentionDays: 3, cleanupBackupTrash: true });
  assert.equal(result.status, 0, result.stderr);
  const deletes = calls.filter(args => args[0] === 'delete');
  assert.equal(deletes.length, 2);
  for (const args of deletes) {
    assert.equal(args[1], 'gdrive:tronsoftos/backups');
    assert.ok(args.includes('--drive-use-trash=false'));
    assert.ok(args.includes('--drive-skip-shortcuts'));
  }
  const [trash, active] = deletes;
  assert.ok(trash.includes('--drive-trashed-only'));
  assert.ok(trash.includes('--files-from-raw'));
  assert.equal(trash.at(-1), 'db/old.gbk.gz\n');
  assert.ok(!active.includes('--drive-trashed-only'));
  assert.equal(active[active.indexOf('--min-age') + 1], '3d');
  assert.ok(active.includes('+ *.gbk.gz') && active.includes('+ *.manifest.json') && active.includes('- *'));
  assert.ok(!calls.some(args => args[0] === 'cleanup' || args[0] === 'purge'));
  const copy = calls.find(args => args[0] === 'copy');
  assert.ok(!copy.includes('--max-age'));
  assert.deepEqual(copy.at(-1).trim().split('\n').sort(), [
    'complete.gbk.gz', 'complete.gbk.gz.manifest.json', 'legacy.fbk', 'legacy.fbk.manifest.json'
  ]);
});

test('legacy uploader keeps its existing retention and does not enable trash cleanup', shell, () => {
  for (const [settings, days] of [[{ remoteRetentionDays: 7 }, '7d'], [{}, '30d']]) {
    const { result, calls } = uploader(settings);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(calls.filter(args => args[0] === 'delete').length, 1);
    assert.ok(!calls.some(args => args.includes('--drive-trashed-only')));
    const deletion = calls.find(args => args[0] === 'delete');
    assert.equal(deletion[deletion.indexOf('--min-age') + 1], days);
  }
});

test('Drive root, parent traversal, malformed settings and standby cannot trigger cleanup', shell, () => {
  for (const folder of ['/', '///', '.', '../backups', 'backups/../../other']) {
    const { result, calls } = uploader({ path: folder, remoteRetentionDays: 3, cleanupBackupTrash: true });
    assert.equal(result.status, 64, result.stderr);
    assert.deepEqual(calls, []);
  }
  const invalid = uploader('{broken json');
  assert.notEqual(invalid.result.status, 0);
  assert.deepEqual(invalid.calls, []);
  const standby = uploader({ remoteRetentionDays: 3, cleanupBackupTrash: true }, { TRONFIRE_NODE_ROLE: 'standby' });
  assert.equal(standby.result.status, 0);
  assert.deepEqual(standby.calls, []);
});

test('new installer environment makes the three-day policy effective even before settings are saved', shell, () => {
  const { result, calls } = uploader(undefined, freshEnv);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(calls.some(args => args.includes('--drive-trashed-only')));
  const copy = calls.find(args => args[0] === 'copy');
  assert.ok(!copy.includes('--max-age'));
});

test('PostgreSQL migration changes only the default, preserving configured backup frequencies', { skip: process.env.BACKUP_POLICY_PG_TEST !== '1' }, async () => {
  const name = 'tronsoftos-backup-policy-test-' + process.pid + '-' + Date.now();
  const docker = args => {
    const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  try {
    docker(['run', '-d', '--pull', 'never', '--name', name, '--network', 'none', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine']);
    let ready = false;
    for (let i = 0; i < 30; i++) {
      if (spawnSync('docker', ['exec', name, 'pg_isready', '-U', 'postgres'], { timeout: 5000 }).status === 0) { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert.ok(ready, 'isolated PostgreSQL did not become ready');
    const migration = fs.readFileSync(path.join(root, 'apps/tronfire/backend/prisma/migrations/0016_new_backup_frequency_30/migration.sql'), 'utf8');
    const sql = 'CREATE TABLE "ManagedDatabase" (id text PRIMARY KEY, "backupFrequencyMinutes" integer NOT NULL DEFAULT 20); INSERT INTO "ManagedDatabase" VALUES (\'legacy20\',20),(\'custom40\',40),(\'custom60\',60); ' + migration + ' INSERT INTO "ManagedDatabase" (id) VALUES (\'fresh\'); SELECT id||\':\'||"backupFrequencyMinutes" FROM "ManagedDatabase" ORDER BY id;';
    const out = docker(['exec', name, 'psql', '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
    for (const expected of ['legacy20:20', 'custom40:40', 'custom60:60', 'fresh:30']) assert.ok(out.includes(expected), out);
  } finally { spawnSync('docker', ['rm', '-f', '-v', name], { encoding: 'utf8', timeout: 20000 }); }
});
