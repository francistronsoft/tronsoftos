// Em HA o reserva atualiza primeiro. A tela e o servidor usam esta mesma regra.
const number = value => { const parsed = Number(value); return Number.isFinite(parsed) && parsed > 0 ? parsed : null; };

// ready | outdated | updating | failed | unknown
export function standbyUpdateState(health, targetBuild) {
  if (!health || health.ok === false) return 'unknown';
  // O reserva informa a versao nova assim que baixa o codigo, antes de terminar de instalar.
  if (health.updateStatus === 'running') return 'updating';
  if (['failed', 'interrupted'].includes(health.updateStatus)) return 'failed';
  const build = number(health.buildNumber), target = number(targetBuild);
  if (!build || !target) return 'unknown';
  return build >= target ? 'ready' : 'outdated';
}

// Falha antiga nao conta mais se o servidor foi instalado de novo depois dela.
export function currentUpdateStatus(last, installedAt) {
  if (!last) return null;
  if (!['failed', 'interrupted'].includes(last.status)) return last.status;
  const failedAt = Date.parse(last.finishedAt || last.startedAt || ''), installed = Date.parse(installedAt || '');
  return Number.isFinite(failedAt) && Number.isFinite(installed) && installed > failedAt ? null : last.status;
}

export function assertStandbyFirst({ identity, standbyHost, health, targetBuild }) {
  if (identity?.deploymentMode !== 'ha' || identity.nodeRole !== 'primary' || !standbyHost) return;
  const reason = {
    outdated: 'O servidor reserva ainda esta na versao antiga. Atualize primeiro o reserva, pelo painel dele.',
    updating: 'O servidor reserva ainda esta atualizando. Espere terminar.',
    failed: 'A ultima atualizacao do servidor reserva falhou. Corrija o reserva antes de atualizar o principal.',
    unknown: 'Nao consegui confirmar a versao do servidor reserva. Sem ele, a atualizacao do principal nao comeca.'
  }[standbyUpdateState(health, targetBuild)];
  if (reason) throw Object.assign(new Error(reason), { statusCode: 409 });
}
