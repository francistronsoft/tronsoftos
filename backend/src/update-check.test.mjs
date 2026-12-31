import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { assertUpdateBranch, createUpdateChecker, lastUpdate } from './update-check.mjs';

test('acha a versao nova em um repositorio real sem mexer no que esta instalado', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-upd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const origin = path.join(dir, 'origin'), local = path.join(dir, 'local');
  fs.mkdirSync(origin);
  g(origin, 'init', '-q', '-b', 'main');
  const commit = (version, notes) => {
    fs.writeFileSync(path.join(origin, 'VERSION'), `${version}\n`);
    if (notes) fs.writeFileSync(path.join(origin, 'novidades.json'), JSON.stringify(notes));
    g(origin, 'add', '.');
    g(origin, 'commit', '-q', '-m', version);
  };
  commit('0.1.1');
  g(dir, 'clone', '-q', origin, local);
  const git = async args => (await promisify(execFile)('git', ['-C', local, ...args])).stdout;
  const checker = createUpdateChecker({ git, minIntervalMs: 0 });
  assert.equal((await checker.check('main')).found.behind, 0);
  commit('0.1.2', [{ version: '0.1.2', items: ['x'] }]);
  const before = g(local, 'show-ref', 'refs/remotes/origin/main') + g(local, 'rev-parse', 'HEAD');
  const { found, ok } = await checker.check('main');
  assert.deepEqual([ok, found.version, found.behind, found.ahead, found.buildNumber, found.notes[0].items[0]], [true, '0.1.2', 1, 0, 2, 'x']);
  assert.equal(g(local, 'show-ref', 'refs/remotes/origin/main') + g(local, 'rev-parse', 'HEAD'), before);
  assert.equal(g(local, 'status', '--porcelain'), '');
});

test('falha guarda a ultima resposta e nao mostra o texto bruto; cliques seguidos nao repetem a consulta', async () => {
  let fail = false, calls = 0;
  const git = async args => {
    if (args.includes('fetch')) { calls += 1; if (fail) throw Object.assign(new Error('x'), { stderr: 'fatal: https://user:segredo@github.com: Could not resolve host' }); }
    return args.includes('rev-list') ? '1' : '0.1.2';
  };
  let time = 1e6;
  const checker = createUpdateChecker({ git, now: () => time });
  await Promise.all([checker.check('main'), checker.check('main')]);
  await checker.check('main');
  assert.equal(calls, 1);
  fail = true;
  time += 60_000;
  const state = await checker.check('main');
  assert.deepEqual([state.ok, state.found.version], [false, '0.1.2']);
  assert.match(state.error, /DNS/);
  assert.ok(!JSON.stringify(state).includes('segredo'));
});

test('cliente na main nao vai para a dev pelo painel', () => {
  assert.throws(() => assertUpdateBranch('dev', 'main'), { statusCode: 409 });
  assert.throws(() => assertUpdateBranch('main', 'dev'), { statusCode: 409 });
  assertUpdateBranch('main', 'main');
  assertUpdateBranch('main', 'unknown');
  assertUpdateBranch('dev', 'main', true);
});

test('atualizacao que ficou marcada como em andamento aparece como interrompida', () => {
  assert.equal(lastUpdate({ id: 'a', status: 'running' }, () => false).status, 'interrupted');
  assert.equal(lastUpdate({ id: 'a', status: 'running' }, () => true).status, 'running');
  assert.equal(lastUpdate(null, () => false), null);
});
