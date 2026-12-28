import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudflareTunnelStatus, tunnelRoutes } from './cloudflare-tunnel-status.mjs';

const settings = { enabled: true, tokenConfigured: true };
const config = {
  version: 3,
  config: { ingress: [
    { hostname: 'SSH-loja.example.com', path: null, service: 'ssh://192.168.1.252:22', originRequest: { http2Origin: false } },
    { hostname: 'loja.example.com', path: null, service: 'http://user:segredo@troncomanda_web:80' },
    { hostname: '', path: null, service: 'http_status:404' }
  ] }
};
const docker = stdout => async () => ({ stdout });

function server(responses) {
  const calls = [];
  return {
    calls,
    fetcher: async url => {
      calls.push(url);
      if (!(url in responses)) throw new Error('connection refused');
      return { json: async () => responses[url] };
    }
  };
}

test('reports the routes and active connections of the running tunnel', async () => {
  const { fetcher } = server({
    'http://172.18.0.3:20241/ready': { status: 200, readyConnections: 4 },
    'http://172.18.0.3:20241/config': config
  });
  const status = await cloudflareTunnelStatus({ settings, run: docker('true tronfire_net 172.18.0.3 172.19.0.4 \n'), fetcher });
  assert.equal(status.running, true);
  assert.equal(status.connections, 4);
  assert.deepEqual(status.routes, [
    { hostname: 'ssh-loja.example.com', path: '', service: 'ssh://192.168.1.252:22' },
    { hostname: 'loja.example.com', path: '', service: 'http://troncomanda_web:80' }
  ]);
  assert.doesNotMatch(JSON.stringify(status), /segredo/);
});

test('tries the next metrics port and uses loopback on the host network', async () => {
  const { fetcher } = server({
    'http://127.0.0.1:20242/ready': { status: 200, readyConnections: 1 },
    'http://127.0.0.1:20242/config': config
  });
  const status = await cloudflareTunnelStatus({ settings, run: docker('true host \n'), fetcher });
  assert.equal(status.connections, 1);
  assert.equal(status.routes.length, 2);
});

test('a tunnel refused by Cloudflare keeps the routes unknown instead of empty', async () => {
  const { fetcher } = server({
    'http://172.18.0.3:20241/ready': { status: 503, readyConnections: 0 },
    'http://172.18.0.3:20241/config': { version: -1, config: { ingress: [{ hostname: '', service: 'http_status:503' }] } }
  });
  const status = await cloudflareTunnelStatus({ settings, run: docker('true tronfire_net 172.18.0.3 \n'), fetcher });
  assert.deepEqual([status.running, status.connections, status.routes], [true, 0, null]);
});

test('missing or restarting container never throws', async () => {
  const { fetcher, calls } = server({});
  const missing = await cloudflareTunnelStatus({ settings, run: async () => { throw new Error('No such object'); }, fetcher });
  const restarting = await cloudflareTunnelStatus({ settings, run: docker('false tronfire_net \n'), fetcher });
  for (const status of [missing, restarting]) assert.deepEqual([status.running, status.routes], [false, null]);
  assert.equal(calls.length, 0);
});

test('disabled tunnel or missing token has no routes and does not query docker', async () => {
  const run = async () => { throw new Error('must not run'); };
  assert.deepEqual((await cloudflareTunnelStatus({ settings: { enabled: false, tokenConfigured: true }, run })).routes, []);
  assert.deepEqual((await cloudflareTunnelStatus({ settings: { enabled: true }, run })).routes, []);
  assert.equal(tunnelRoutes(null), null);
});
