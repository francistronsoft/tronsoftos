// Diz se há versão nova, o que muda e se dá para atualizar agora. Sem rede nem DOM.
import { standbyUpdateState } from '../../backend/src/update-order.mjs';
import { finiteNumber } from '../../apps/tronfire/frontend/database-view.mjs?v=0.1.162';

const parts = version => String(version || '').split('.').map(Number);
export function newerThan(left, right) {
  const a = parts(left), b = parts(right);
  if ([...a, ...b].some(value => !Number.isFinite(value))) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
}

export const updateAvailable = updates => (finiteNumber(updates?.check?.found?.behind) || 0) > 0;

export function updateSummary({ updates, cluster = {}, database }) {
  const check = updates?.check || {};
  const found = check.found;
  const installed = updates?.build?.version || null;
  const available = updateAvailable(updates);
  const same = available && found.version === installed;
  const notes = available ? found.notes.filter(note => newerThan(note.version, installed) && !newerThan(note.version, found.version)) : [];
  const last = updates?.last || null;
  const running = last?.status === 'running';
  const headline = running ? { level: 'info', text: 'Atualização em andamento' }
    : !found ? { level: 'unknown', text: check.error ? 'Não foi possível verificar se há versão nova' : 'Ainda não verifiquei se há versão nova' }
      : available ? { level: 'info', text: same ? `Há correções novas para a versão ${installed}` : `Há uma versão nova: ${found.version}` }
        : check.ok ? { level: 'ok', text: 'Este servidor está atualizado' }
          : { level: 'unknown', text: 'Estava atualizado na última verificação, mas a de agora falhou' };

  const working = (database?.databases || []).filter(item => item.operationStatus && item.operationStatus !== 'IDLE');
  const blocks = [];
  if (working.length) blocks.push({ id: 'work', title: 'há um backup ou manutenção de banco em andamento', steps: ['Espere terminar. A tela libera a atualização sozinha em até 30 segundos.', 'Acompanhe em Banco de Dados.'] });
  const checks = [
    { id: 'work', state: !database ? null : working.length === 0, text: !database ? 'Não sei se há backup em andamento: o painel do banco não respondeu.' : working.length ? `Há backup ou manutenção em andamento em ${working.map(item => item.name || item.alias).join(', ')}. Espere terminar.` : 'Nenhum backup ou manutenção de banco em andamento.' }
  ];
  if (cluster.mode === 'ha') {
    if (cluster.nodeRole === 'primary' && !cluster.sync?.standbyHost) checks.push({ id: 'standby', state: null, text: 'Nenhum servidor reserva está configurado neste principal.' });
    else if (cluster.nodeRole === 'primary') {
      const state = standbyUpdateState(cluster.standbyHealth, found?.buildNumber);
      const name = cluster.peerDashboard?.cluster?.nodeName;
      const open = `Abra o painel do servidor reserva${name ? ` (${name})` : ''}.`;
      const back = 'Volte a esta tela. Quando o reserva estiver na versão nova, a atualização do principal é liberada.';
      const why = 'Se o principal falhar durante a atualização, é o reserva que assume a loja. Por isso ele precisa estar na versão nova primeiro.';
      const block = {
        outdated: [`o servidor reserva (standby) ainda está na versão ${cluster.standbyHealth?.version || 'antiga'}`, [open, `No reserva, entre em Atualizações e atualize para a ${found?.version}.`, back]],
        updating: ['o servidor reserva (standby) ainda está atualizando', ['Espere a atualização do reserva terminar.', back]],
        failed: ['a última atualização do servidor reserva (standby) falhou', [open, 'No reserva, entre em Atualizações, veja o motivo da falha e atualize de novo.', back]],
        unknown: ['não consegui confirmar a versão do servidor reserva (standby)', ['Confira se o reserva está ligado e com o cabo de rede conectado.', 'Em Cluster HA, veja se os dois servidores estão se comunicando.', back]]
      }[state];
      if (block && found) blocks.push({ id: 'standby', title: block[0], steps: block[1], why });
      checks.push({ id: 'standby', state: state === 'ready' ? true : state === 'unknown' ? null : false, text: {
        ready: 'O reserva já está na versão nova.',
        outdated: 'O reserva ainda está na versão antiga. Atualize primeiro o reserva, pelo painel dele.',
        updating: 'O reserva ainda está atualizando. Espere terminar.',
        failed: 'A última atualização do reserva falhou. Corrija o reserva primeiro.',
        unknown: 'Não consegui ler a versão do reserva.'
      }[state] });
    } else checks.push({ id: 'order', state: true, text: 'Este é o servidor certo para começar: atualize o reserva antes do principal.' });
  }
  // Interromper um backup ou inverter a ordem do HA não pode; sem leitura do banco, só avisa.
  const blocked = running || blocks.length > 0;
  if (available && !running && blocks.length) {
    headline.level = 'warning';
    headline.text = `Há uma versão nova: ${found.version}. A atualização está bloqueada: ${blocks.map(item => item.title).join(' e ')}`;
  }
  return { blocks, headline, available, installed, target: found?.version || null, notes, checks, blocked, running, last };
}

export function lastUpdateReading(last) {
  if (!last) return null;
  return {
    success: { level: 'ok', text: 'A última atualização terminou bem' },
    failed: { level: 'critical', text: 'A última atualização falhou' },
    interrupted: { level: 'warning', text: 'A última atualização foi interrompida antes de terminar' },
    running: { level: 'info', text: 'Atualização em andamento' }
  }[last.status] || { level: 'unknown', text: 'Sem resultado da última atualização' };
}
