import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { publicQrWaiterSettings, renderQrWaiterUpdate } from './troncomanda-qr-waiter.mjs';

test('QR waiter configuration preserves table settings, comments and unrelated keys', () => {
  const before = '# QR\nTABLE_REQUERID=1\nCUSTOM=keep\n';
  const result = renderQrWaiterUpdate(before, { enabled: true, login: 'sample-waiter', password: 'test#password!' });
  assert.ok(result.content.startsWith(before));
  assert.ok(result.content.includes('servidor_senha_garcom=test#password!\n'));
  assert.deepEqual(result.settings, { enabled: true, login: 'sample-waiter', passwordConfigured: true });
  assert.ok(!JSON.stringify(result.settings).includes('test#password!'));
});

test('saving without a new password preserves it; disabling clears only waiter keys', () => {
  const before = 'TABLE_REQUERID=0\nservidor_login_garcom=existing\nservidor_senha_garcom=existing-secret\n';
  assert.equal(renderQrWaiterUpdate(before, { enabled: true, login: 'existing', password: '' }).changed, false);
  const disabled = renderQrWaiterUpdate(before, { enabled: false });
  assert.equal(disabled.settings.enabled, false);
  assert.equal(disabled.settings.passwordConfigured, false);
  assert.ok(disabled.content.includes('TABLE_REQUERID=0\n'));
  assert.ok(!disabled.content.includes('existing-secret'));
});

test('missing credentials and values unsupported by the QR parser fail before any write', () => {
  for (const body of [
    { enabled: true, login: 'sample' },
    { enabled: true, password: 'sample' },
    { enabled: 'true', login: 'sample', password: 'sample' },
    { enabled: true, login: 'sample', password: 'bad\nTABLE_REQUERID=0' },
    { enabled: true, login: 'sample', password: 'unsupported=value' },
    { enabled: true, login: 'sample', password: ' trailing-space ' }
  ]) assert.throws(() => renderQrWaiterUpdate('TABLE_REQUERID=1\n', body), { statusCode: 400 });
});

test('duplicate waiter entries are replaced without altering other keys', () => {
  const result = renderQrWaiterUpdate('TABLE_REQUERID=1\nservidor_login_garcom=first\nservidor_login_garcom=last\nservidor_senha_garcom=old\n', { enabled: true, login: 'new', password: 'new-secret' });
  assert.equal(result.content.match(/servidor_login_garcom=/g).length, 1);
  assert.ok(result.content.includes('TABLE_REQUERID=1\n'));
});

test('changing the existing table requirement keeps the QR waiter credentials', () => {
  const source = fs.readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
  const context = vm.createContext({});
  const begin = source.indexOf('function formatEnvValue(');
  vm.runInContext(source.slice(begin, source.indexOf('\nfunction writeEnvValues(', begin)), context);
  const before = 'TABLE_REQUERID=0\nservidor_login_garcom=sample\nservidor_senha_garcom=test#password!\n';
  const after = context.renderEnvValues(before, { TABLE_REQUERID: '1' });
  assert.ok(after.includes('TABLE_REQUERID=1\n'));
  assert.ok(after.includes('servidor_login_garcom=sample\n'));
  assert.ok(after.includes('servidor_senha_garcom=test#password!\n'));
});

test('API writes the persistent mounted file in place without restarting services or exposing the password', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-waiter-'));
  try {
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, 'TABLE_REQUERID=1\nCUSTOM=keep\n');
    const inode = fs.statSync(file).ino;
    const events = [];
    const context = vm.createContext({ fs, path, renderQrWaiterUpdate, troncomandaQrEnvPath: () => file, appendEvent: (...args) => events.push(args) });
    const source = fs.readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
    const begin = source.indexOf('async function writeTroncomandaQrWaiterSettings(');
    vm.runInContext(source.slice(begin, source.indexOf('\nfunction normalizedProfiles(', begin)), context);
    const result = await context.writeTroncomandaQrWaiterSettings({ enabled: true, login: 'sample', password: 'test-secret' });
    assert.equal(result.enabled, true);
    assert.equal(fs.statSync(file).ino, inode);
    assert.ok(fs.readFileSync(file, 'utf8').includes('CUSTOM=keep\n'));
    assert.ok(!JSON.stringify({ result, events }).includes('test-secret'));
    const publicSettings = publicQrWaiterSettings({ servidor_login_garcom: 'sample', servidor_senha_garcom: 'test-secret' });
    assert.equal(publicSettings.passwordConfigured, true);
    assert.ok(!Object.values(publicSettings).includes('test-secret'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
