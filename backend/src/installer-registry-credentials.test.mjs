import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveInstallerRegistryCredentials } from './installer-registry-credentials.mjs';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

function harness(files = {}) {
  const calls = [];
  return { calls, options: { candidates: ['state', 'config', 'etc'], exists: f => Object.hasOwn(files, f), readEnv: f => files[f], download: async () => { calls.push('network'); throw new Error('Network must not be used'); } } };
}

test('valid local credentials are used without accessing Bitrix, including offline mode', async () => {
  for (const offline of [false, true]) {
    const h = harness({ state: { GHCR_USER: 'synthetic', GHCR_TOKEN: 'synthetic-test-token' } });
    const c = await resolveInstallerRegistryCredentials({ ...h.options, offline });
    assert.equal(c.source, 'state');assert.equal(c.registry, 'ghcr.io');assert.equal(c.username, 'synthetic');
    assert.deepEqual(h.calls, []);
  }
});

test('incomplete cache does not hide valid credentials from the kit configuration', async () => {
  const h = harness({ state: { GHCR_USER: 'incomplete' }, config: { TRONSOFTOS_GHCR_USER: 'kit-user', TRONSOFTOS_GHCR_TOKEN: 'synthetic', TRONSOFTOS_GHCR_REGISTRY: 'ghcr.io' } });
  assert.equal((await resolveInstallerRegistryCredentials(h.options)).source, 'config');assert.deepEqual(h.calls, []);
});

test('offline installation with no complete local credentials never attempts a download', async () => {
  const h = harness({ state: { GHCR_USER: 'incomplete' } });
  assert.equal(await resolveInstallerRegistryCredentials({ ...h.options, offline: true }), null);assert.deepEqual(h.calls, []);
});

test('online installation preserves the remote fallback when local credentials are absent', async () => {
  const files = {};const h = harness(files);
  h.options.download = async () => { h.calls.push('network');files.state = { GHCR_USER: 'synthetic', GHCR_TOKEN: 'synthetic' };return 'state'; };
  assert.equal((await resolveInstallerRegistryCredentials(h.options)).source, 'state');assert.deepEqual(h.calls, ['network']);
});

test('remote failures are reported only when credentials actually require a download', async () => {
  const h = harness();const errors = [];
  await assert.rejects(resolveInstallerRegistryCredentials({ ...h.options, onDownloadError: e => errors.push(e.message) }), /Network must not be used/);
  assert.equal(errors.length, 1);
  assert.equal(await resolveInstallerRegistryCredentials({ ...h.options, download: null }), null);
});

test('wizard uses local plaintext or encrypted credentials without invoking curl', { skip: process.platform !== 'linux' }, () => {
  const wizard = fs.readFileSync(new URL('../../scripts/configure-wizard.sh', import.meta.url), 'utf8');
  const begin = wizard.indexOf('download_installer_secrets() {');
  const end = wizard.indexOf('\ndecrypt_installer_secret()', begin);
  const fn = wizard.slice(begin, end);
  for (const values of [
    { TRONSOFTOS_GHCR_USER: 'test', TRONSOFTOS_GHCR_TOKEN: 'synthetic' },
    { GHCR_USER: 'test', GHCR_TOKEN_ENC: 'synthetic', GHCR_TOKEN_KEY: 'synthetic' },
    { TRONSOFTOS_OFFLINE: 'true' }
  ]) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/GHCR_|INSTALLER_SECRETS|TRONSOFTOS_OFFLINE/.test(key)) delete env[key];
    const out = execFileSync('bash', ['-c', `set -euo pipefail; curl() { echo UNEXPECTED_NETWORK; exit 99; }; ${fn}\ndownload_installer_secrets`], { encoding: 'utf8', env: { ...env, ...values } });
    assert.doesNotMatch(out, /UNEXPECTED_NETWORK/);
    assert.match(out, /locais|offline/);
  }
});
