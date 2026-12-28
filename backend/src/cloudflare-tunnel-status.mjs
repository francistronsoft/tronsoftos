// O proprio cloudflared publica, na porta de metricas do container, as rotas que
// recebeu da Cloudflare (/config) e as conexoes ativas (/ready). Nenhuma das duas
// respostas contem o token do tunnel.
const CONTAINER = 'tronsoftos_cloudflared';
const METRICS_PORTS = [20241, 20242, 20243, 20244, 20245];
const MAX_ROUTES = 100;

function safeService(value) {
  return String(value || '').replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1').slice(0, 300);
}

export function tunnelRoutes(payload) {
  const ingress = payload?.config?.ingress;
  if (!Array.isArray(ingress) || !(Number(payload.version) >= 0)) return null;
  return ingress
    .filter(rule => rule?.hostname)
    .map(rule => ({
      hostname: String(rule.hostname).toLowerCase().slice(0, 253),
      path: String(rule.path?.Regexp || (typeof rule.path === 'string' ? rule.path : '')).slice(0, 200),
      service: safeService(rule.service)
    }))
    .slice(0, MAX_ROUTES);
}

async function containerAddresses(run) {
  const { stdout } = await run('docker', ['inspect', CONTAINER, '--format',
    '{{.State.Running}} {{.HostConfig.NetworkMode}} {{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}'], { timeout: 10_000 });
  const [running, networkMode, ...ips] = stdout.trim().split(/\s+/);
  if (running !== 'true') return [];
  return networkMode === 'host' ? ['127.0.0.1'] : ips.filter(Boolean);
}

async function readJson(fetcher, url) {
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(2000) });
    return await response.json();
  } catch {
    return null;
  }
}

export async function cloudflareTunnelStatus({ settings = {}, run, fetcher = fetch }) {
  const status = {
    enabled: settings.enabled === true,
    tokenConfigured: settings.tokenConfigured === true,
    running: false,
    connections: 0,
    routes: null,
    collectedAt: new Date().toISOString()
  };
  if (!status.enabled || !status.tokenConfigured) return { ...status, routes: [] };
  let addresses = [];
  try {
    addresses = await containerAddresses(run);
  } catch {
    return status;
  }
  status.running = addresses.length > 0;
  // Um endereco basta: todas as redes do container chegam ao mesmo processo.
  for (const port of addresses.length ? METRICS_PORTS : []) {
    const base = `http://${addresses[0]}:${port}`;
    const ready = await readJson(fetcher, `${base}/ready`);
    if (!ready) continue;
    status.connections = Math.max(0, Number(ready.readyConnections) || 0);
    status.routes = tunnelRoutes(await readJson(fetcher, `${base}/config`));
    break;
  }
  return status;
}
