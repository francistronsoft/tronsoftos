import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { firebirdVersion } from './firebird-version.mjs';

function root(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbver-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text, { mode: 0o755 });
  return dir;
}

test('identifica a versao do Firebird do host', () => {
  assert.equal(firebirdVersion(root({ 'bin/fb_smp_server': '' })), '2.5.9');
  assert.equal(firebirdVersion(root({ 'bin/firebird': '', TRONSOFTOS_VERSION: '5.0.4\n' })), '5.0.4');
  assert.equal(firebirdVersion(root({ 'bin/firebird': '' })), '5.0');
});

test('instalador mantem a versao existente e usa o 5 em servidor novo', { skip: process.platform === 'win32' }, () => {
  const script = new URL('../../scripts/firebird-common.sh', import.meta.url).pathname;
  const target = (home, major = '') => spawnSync('bash', ['-c', `. "${script}"; firebird_target_major`], {
    encoding: 'utf8', env: { PATH: process.env.PATH, FB_HOME: home, TRONSOFTOS_FIREBIRD_MAJOR: major }
  }).stdout.trim();
  assert.equal(target(root({ 'bin/fb_smp_server': '#!/bin/sh\n' }), '5'), '2');
  assert.equal(target(root({ 'bin/firebird': '#!/bin/sh\n' }), '2.5'), '5');
  assert.equal(target(root({})), '5');
  assert.equal(target(root({}), '2.5'), '2');
});
