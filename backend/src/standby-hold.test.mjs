import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { standbyHold } from './standby-hold.mjs';

test('o curl real entrega o bloqueio com o token, sem expor o token no comando', async t => {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => { received.push([req.method, req.url, req.headers['x-tronsoftos-token'], JSON.parse(body)]); res.end('{}'); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const hold = standbyHold('stop', { token: 'se"gre\\do', port: server.address().port, reason: 'antes de "reboot"', timeoutMinutes: 60 });
  assert.ok(!hold.remoteCommand.includes('gre'));
  assert.match(hold.remoteCommand, /^curl .*&& sudo -n systemctl stop keepalived\.service$/);
  await new Promise((resolve, reject) => {
    const child = execFile('curl', ['-fsS', '--max-time', '15', '--config', '-'], error => error ? reject(error) : resolve());
    child.stdin.end(hold.input);
  });
  assert.deepEqual(received, [['POST', '/api/maintenance/failover-block', 'se"gre\\do', { reason: 'antes de "reboot"', timeoutMinutes: 60 }]]);
});

test('reativar liga o keepalived antes de liberar a troca; sem token nada e feito', () => {
  const hold = standbyHold('start', { token: 'x', port: 8080, reason: 'fim' });
  assert.match(hold.remoteCommand, /^sudo -n systemctl start keepalived\.service && curl/);
  assert.match(hold.input, /failover-clear/);
  assert.throws(() => standbyHold('stop', { token: '', port: 8080 }), /TOKEN/);
});
