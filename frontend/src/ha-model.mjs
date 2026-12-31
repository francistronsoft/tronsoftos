// Traduz o estado do HA para as perguntas do técnico: quem atende, o reserva está pronto e o que fazer.
// Sem rede nem DOM. Leitura ausente (null) nunca vira "está tudo certo".
import { ageText, finiteNumber } from '../../apps/tronfire/frontend/database-view.mjs?v=0.1.162';

const rank = { ok: 0, unknown: 1, warning: 2, critical: 3 };
const criticalLagMinutes = 20;

export const roleText = role => ({ primary: 'Principal', standby: 'Reserva', recovery: 'Em recuperação' })[role] || 'Papel desconhecido';

export function copyReading(sync = {}) {
  const lag = finiteNumber(sync.standbyLagMinutes);
  const databases = sync.tronfireStandby;
  const total = finiteNumber(databases?.databaseCount);
  const pending = (databases?.databases || []).filter(db => String(db.standbyStatus || '').toUpperCase() !== 'READY').map(db => db.name || db.alias);
  const count = total ? `${databases.readyCount || 0} de ${total} bancos prontos` : null;
  if (!databases || databases.ok === false || total === null) return { level: 'unknown', ready: null, lag: null, pending: [], text: 'Sem leitura', detail: 'Não foi possível consultar o reserva' };
  if (sync.standbyReady === true) return { level: 'ok', ready: true, lag, pending, text: 'Pronta', detail: `${count}, cópia de ${lag === 0 ? 'agora' : `${ageText(lag * 60)} atrás`}` };
  return {
    level: lag !== null && lag >= criticalLagMinutes ? 'critical' : 'warning', ready: false, lag, pending,
    text: lag === null ? 'Nenhuma cópia' : pending.length ? 'Incompleta' : 'Atrasada',
    detail: [count, lag === null ? null : `cópia de ${ageText(lag * 60)} atrás`].filter(Boolean).join(', ') || 'O reserva ainda não recebeu os bancos'
  };
}

// "Se o principal cair agora, o que acontece?" A configuração que vale é a do reserva.
// Suspensão feita neste principal; a do reserva chega em failover.maintenanceBlock.
const heldHere = cluster => cluster.nodeRole === 'primary' && cluster.maintenance?.active === true && cluster.maintenance.mode === 'ha';

export function takeoverReading(cluster) {
  const local = cluster.nodeRole === 'primary';
  const failover = local ? cluster.peerDashboard?.cluster?.failover : cluster.failover;
  const reserveRole = local ? cluster.peerDashboard?.cluster?.nodeRole : cluster.nodeRole;
  const copy = copyReading(cluster.sync);
  const loss = copy.lag ? ` Podem faltar as vendas dos últimos ${ageText(copy.lag * 60)}.` : '';
  if (reserveRole === 'recovery') return { level: 'warning', automatic: false, text: `Ninguém assume: ${local ? 'o outro' : 'este'} servidor está em recuperação.` };
  if (local && cluster.standbyHealth?.ok === false) return { level: 'warning', automatic: false, text: 'Ninguém assume: o servidor reserva não está respondendo.' };
  if (heldHere(cluster)) return { level: 'warning', automatic: false, text: 'O reserva não assume: a troca automática está suspensa por manutenção.' };
  if (copy.ready === false) return { level: 'warning', automatic: false, text: 'O reserva não assume sozinho, porque a cópia dos bancos não está pronta.' };
  if (!failover || copy.ready === null) return { level: 'unknown', automatic: null, text: 'Não deu para confirmar: falta a leitura do servidor reserva.' };
  if (failover.maintenanceBlock?.active) return { level: 'warning', automatic: false, text: 'O reserva não assume: a troca automática está suspensa por manutenção.' };
  if (failover.enabled === false) return { level: 'warning', automatic: false, text: `A troca automática está desligada. Um técnico precisa promover o reserva.${loss}` };
  if (failover.watchdogActive === false) return { level: 'warning', automatic: false, text: 'O reserva não está vigiando o principal: falta informar o endereço dele na troca automática.' };
  return { level: 'ok', automatic: true, text: `O reserva assume sozinho em cerca de ${failover.timeoutSeconds || 60} segundos.${loss}` };
}

export function servers(cluster) {
  const vip = cluster.vipStatus || {};
  const peer = cluster.peerDashboard?.ok ? cluster.peerDashboard : null;
  const holder = vip.reachable ? vip.holder || {} : {};
  const here = {
    name: cluster.nodeName || 'Este servidor', role: cluster.nodeRole, here: true, online: true,
    address: vip.vip ? vip.localPresent === true : null,
    version: cluster.build?.version || null
  };
  const knownByAddress = holder.nodeName && holder.nodeName !== cluster.nodeName;
  const health = cluster.standbyHealth;
  const watched = cluster.nodeRole === 'standby' && cluster.failover?.watchdogActive;
  const other = {
    name: peer?.cluster?.nodeName || (knownByAddress ? holder.nodeName : null) || (cluster.nodeRole === 'primary' ? cluster.sync?.standbyHost : cluster.guard?.activeNode) || 'Outro servidor',
    role: peer?.cluster?.nodeRole || (knownByAddress ? holder.nodeRole : null) || (cluster.nodeRole === 'primary' ? 'standby' : 'primary'),
    here: false,
    online: health ? health.ok === true : watched ? !cluster.failover.primaryDownSince : knownByAddress ? true : null,
    address: !vip.vip || !vip.reachable ? null : Boolean(knownByAddress),
    version: health?.version || peer?.build?.version || (knownByAddress ? holder.version : null) || null
  };
  // Principal sempre primeiro, para o desenho ser o mesmo nos dois servidores.
  return here.role !== 'primary' && other.role === 'primary' ? [other, here] : [here, other];
}

const tab = (id, label) => ({ tab: id, label });
const recoverySteps = active => [
  `Não confirme nem promova este servidor. Quem deve atender é ${active}.`,
  `Abra o painel de ${active} e veja se a loja está vendendo normalmente.`,
  'Neste servidor, use "Trocar servidor" para colocá-lo em recuperação.',
  `Em ${active}, na aba "Cópia para o reserva", informe o IP deste servidor e clique em "Sincronizar agora".`,
  'Quando todos os bancos estiverem prontos, mude o papel deste servidor para Reserva, em "Configuração".'
];

export function haProblems(dashboard, { networkWarnings = [] } = {}) {
  const cluster = dashboard.cluster;
  const { nodeRole: role, guard = {}, sync = {}, failover = {}, vipStatus: vip = {} } = cluster;
  const primary = role === 'primary';
  const holder = vip.reachable ? vip.holder || {} : {};
  const otherHolds = holder.nodeName && holder.nodeName !== cluster.nodeName ? holder.nodeName : null;
  const peerRole = cluster.peerDashboard?.cluster?.nodeRole;
  const copy = copyReading(sync);
  const list = [];
  const add = (id, level, title, meaning, steps, action = null) => list.push({ id, level, title, meaning, steps, action });

  const active = guard.returnedFormerPrimary ? guard.activeNode : null;
  const replaced = primary && (active || (otherHolds && holder.nodeRole === 'primary' ? otherHolds : null));
  if (replaced) {
    add('replaced', 'critical', `${replaced} assumiu como principal no lugar deste servidor`,
      'O banco daqui pode estar desatualizado. Se os dois atenderem ao mesmo tempo, as vendas ficam divididas entre dois bancos.',
      recoverySteps(replaced), tab('promotion', 'Abrir Trocar servidor'));
  } else if (primary && peerRole === 'primary') {
    add('two-primaries', 'critical', 'Os dois servidores se consideram o principal',
      'As vendas podem ficar divididas entre dois bancos.',
      ['Não reinicie nem promova nenhum dos dois agora.', 'Descubra em qual deles estão as vendas de hoje. É esse que deve continuar como principal.', 'No outro, use "Trocar servidor" para colocá-lo em recuperação.', 'Na dúvida, chame o suporte antes de mexer.'],
      tab('promotion', 'Abrir Trocar servidor'));
  } else if (primary && guard.localActivationRequired && !guard.localActivationValid) {
    add('activation', 'critical', 'Este principal espera a sua confirmação para atender',
      'Depois de religar, ele não assume a loja até alguém confirmar que o outro servidor não assumiu no lugar dele.',
      ['Abra o painel do outro servidor pelo IP dele.', 'Se ele aparece como Principal, não confirme este aqui.', 'Se ele aparece como Reserva, ou não chegou a assumir, confirme este servidor em "Trocar servidor".'],
      tab('promotion', 'Abrir Trocar servidor'));
  }

  if (role === 'standby' && failover.primaryDownSince) {
    const takeover = takeoverReading(cluster);
    const remaining = finiteNumber(failover.remainingSeconds);
    add('primary-down', 'critical', `O principal não responde há ${failover.elapsedSeconds < 60 ? `${failover.elapsedSeconds} segundos` : ageText(failover.elapsedSeconds || 0)}`,
      takeover.automatic ? `Este reserva assume sozinho${remaining ? ` em ${remaining} segundos` : ' a qualquer momento'}. Não é preciso promover à mão.` : takeover.text,
      takeover.automatic
        ? ['Aguarde a troca terminar.', 'Depois, confira no caixa se o sistema abre e se as últimas vendas aparecem.', 'Não religue o antigo principal na rede sem acompanhar pelo painel dele.']
        : ['Veja se o principal está ligado e com o cabo de rede.', 'Se ele voltar, não promova este servidor.', copy.ready === false ? 'A cópia daqui não está pronta: promover agora pode perder vendas. Chame o suporte.' : 'Se ele não voltar, promova este servidor em "Trocar servidor".'],
      tab('promotion', 'Abrir Trocar servidor'));
  } else if (vip.vip && !vip.reachable) {
    add('address-down', 'critical', `Ninguém responde pelo endereço da loja (${vip.vip})`,
      'Os caixas e celulares podem estar sem sistema.',
      ['Confira no caixa se o sistema abre.', 'Veja se os dois servidores estão ligados e com o cabo de rede.', primary ? 'Se este é o principal e não há outro aviso acima, veja "Manutenção → Keepalived", que controla esse endereço.' : 'Abra o painel do principal pelo IP dele e veja o aviso que aparece lá.'],
      { view: 'maintenance', label: 'Abrir Manutenção' });
  } else if (vip.vip && role !== 'primary' && vip.localPresent) {
    add('address-reserve', 'critical', 'O endereço da loja está neste servidor, que não é o principal',
      'Os caixas podem estar tentando usar um servidor que não está liberado para atender.',
      ['Veja se o principal está ligado e se a rede dele funciona.', 'Se o principal está bem, pare o Keepalived deste servidor em "Manutenção", para o endereço voltar.', 'Se o principal parou de vez, siga "Trocar servidor".'],
      { view: 'maintenance', label: 'Abrir Manutenção' });
  } else if (vip.vip && primary && !replaced && !vip.localPresent && !list.length) {
    add('address-elsewhere', 'critical', 'Este é o principal, mas o endereço da loja não está nele',
      'Os caixas podem estar falando com o servidor errado.',
      ['Abra o painel do outro servidor pelo IP dele e veja o papel que ele mostra.', 'Se ele é Reserva, pare o Keepalived dele em "Manutenção", para o endereço voltar para cá.'],
      { view: 'maintenance', label: 'Abrir Manutenção' });
  }
  if (!vip.vip) add('no-address', 'warning', 'O endereço da loja (VIP) não foi configurado', 'Sem ele, os caixas não mudam sozinhos para o reserva.', ['Informe o endereço em "Configuração", nos dois servidores.'], tab('settings', 'Abrir Configuração'));

  if (role === 'recovery') {
    add('recovery', 'warning', 'Este servidor está em recuperação', 'É uma proteção: ele não atende a loja nem assume no lugar do principal até receber uma cópia nova dos bancos.',
      ['No principal, na aba "Cópia para o reserva", confira se o IP deste servidor está certo e sincronize.', copy.ready ? 'Os bancos já estão prontos. Mude o papel deste servidor para Reserva, em "Configuração".' : 'Quando todos os bancos estiverem prontos, mude o papel para Reserva, em "Configuração".'],
      tab('settings', 'Abrir Configuração'));
  }

  const reserveOffline = primary && sync.standbyHost && cluster.standbyHealth?.ok === false;
  if (primary && !sync.standbyHost) {
    add('no-reserve', 'warning', 'Nenhum servidor reserva foi configurado', 'Se este servidor parar, ninguém assume.', ['Faça o pareamento do reserva em "Configuração".', 'Depois informe o IP dele em "Cópia para o reserva".'], tab('settings', 'Abrir Configuração'));
  } else if (reserveOffline) {
    add('reserve-offline', 'warning', 'O servidor reserva não responde', 'A loja continua atendendo por este servidor, mas sem proteção.',
      [`Veja se o reserva (${sync.standbyHost}) está ligado e com o cabo de rede.`, 'Se estiver ligado, abra o painel dele pelo IP. Se o painel não abrir, reinicie só o reserva.', 'Quando ele voltar, a cópia é retomada sozinha em até 3 minutos.'], tab('history', 'Ver histórico'));
  } else if (primary && sync.sshValidated !== true) {
    add('ssh', 'warning', 'Este servidor ainda não tem permissão para copiar para o reserva', 'Sem isso, o reserva não recebe os bancos.', ['Em "Configuração", exporte o arquivo de pareamento deste servidor.', 'No reserva, importe esse arquivo. A permissão é testada sozinha a cada minuto.'], tab('settings', 'Abrir Configuração'));
  } else if (sync.status === 'failed') {
    add('sync-failed', copy.level === 'critical' ? 'critical' : 'warning', 'A última cópia para o reserva falhou',
      copy.ready ? 'A cópia anterior ainda serve. O sistema tenta de novo a cada 3 minutos.' : 'O reserva está sem uma cópia recente para assumir.',
      ['Espere 3 minutos e veja se o aviso some sozinho.', 'Se continuar, veja o motivo em "Histórico".', 'Confira também se o reserva tem espaço em disco.'], tab('history', 'Ver o motivo'));
  } else if (copy.ready === false && role !== 'recovery') {
    add('copy', copy.level, copy.lag === null ? 'O reserva ainda não recebeu os bancos' : `A cópia do reserva está ${copy.pending.length ? 'incompleta' : 'atrasada'}`,
      copy.pending.length ? `Falta preparar: ${copy.pending.join(', ')}.` : 'Se o principal parar agora, as vendas mais recentes podem se perder.',
      primary ? ['Em "Cópia para o reserva", clique em "Sincronizar agora".', 'Se não resolver, veja o motivo em "Histórico".'] : ['A cópia é enviada pelo principal. Abra o painel dele e veja o aviso que aparece lá.'],
      primary ? tab('sync', 'Abrir Cópia') : tab('history', 'Ver histórico'));
  } else if (copy.ready === null && role !== 'recovery') {
    add('copy-unknown', 'warning', 'Não foi possível conferir a cópia do reserva', 'Sem essa leitura, não dá para garantir que o reserva pode assumir.', ['Abra o painel do reserva pelo IP dele e veja se o Banco de Dados responde.'], tab('history', 'Ver histórico'));
  }

  const setting = primary ? cluster.peerDashboard?.cluster?.failover : failover;
  const block = failover.maintenanceBlock?.active ? failover.maintenanceBlock : setting?.maintenanceBlock?.active ? setting.maintenanceBlock : { active: heldHere(cluster) };
  if (block?.active) {
    add('maintenance', block.expired ? 'critical' : 'warning', block.expired ? 'A manutenção passou do prazo e a troca automática continua suspensa' : 'A troca automática está suspensa por manutenção',
      'Enquanto isso, o reserva não assume se o principal cair.', ['Se a manutenção já terminou, reative a troca automática em "Manutenção".'], { view: 'maintenance', label: 'Abrir Manutenção' });
  } else if (setting?.enabled === false) {
    add('failover-off', 'warning', 'A troca automática está desligada', 'Se o principal cair, a loja fica parada até um técnico promover o reserva.', ['Se não foi de propósito, ligue de novo em "Configuração", no servidor reserva.'], tab('settings', 'Abrir Configuração'));
  }
  const [a, b] = [cluster.build, cluster.standbyHealth];
  if (b?.ok && ((a?.buildNumber && b.buildNumber && a.buildNumber !== b.buildNumber) || (a?.version && b.version && a.version !== b.version))) {
    add('version', 'warning', 'Os dois servidores estão em versões diferentes', `Este está na ${a.version || a.buildNumber} e o outro, na ${b.version || b.buildNumber}.`, ['Atualize o que ficou para trás, começando pelo reserva.'], { view: 'updates', label: 'Abrir Atualizações' });
  }
  for (const item of networkWarnings.filter(warning => warning.level === 'danger')) {
    add(`network-${item.message}`, 'warning', 'O endereço da loja não combina com a rede deste servidor', item.message, ['Confira o endereço em "Configuração".'], tab('settings', 'Abrir Configuração'));
  }
  return list.sort((x, y) => rank[y.level] - rank[x.level]);
}

export function haSummary(dashboard, options) {
  const cluster = dashboard.cluster;
  const vip = cluster.vipStatus || {};
  const problems = haProblems(dashboard, options);
  // Com dois candidatos a principal, a cópia e a troca automática não protegem ninguém.
  const conflict = problems.some(item => ['replaced', 'two-primaries'].includes(item.id));
  const copy = conflict ? { level: 'warning', ready: false, lag: null, pending: [], text: 'Não vale agora', detail: 'Primeiro defina qual servidor é o principal' } : copyReading(cluster.sync);
  const takeover = conflict ? { level: 'warning', automatic: false, text: 'Não há reserva até um dos dois voltar a receber a cópia.' } : takeoverReading(cluster);
  const holder = vip.holder || {};
  const serving = !vip.vip ? { level: 'unknown', text: 'Sem leitura', detail: 'O endereço da loja não foi configurado' }
    : !vip.reachable ? { level: 'critical', text: 'Ninguém', detail: `${vip.vip} não responde` }
      : { level: holder.nodeRole === 'primary' ? 'ok' : 'critical', text: holder.nodeName || 'Servidor sem nome', detail: `${roleText(holder.nodeRole)}, em ${vip.vip}` };
  const worst = problems[0]?.level;
  const storeOk = serving.level === 'ok';
  const headline = worst === 'critical' ? { level: 'critical', text: storeOk ? 'A loja está atendendo, mas é preciso agir agora' : 'A loja pode estar parada. É preciso agir agora' }
    : worst === 'warning' ? { level: 'warning', text: takeover.automatic ? 'A loja está protegida, mas há algo para acertar' : storeOk ? 'A loja está atendendo, mas sem proteção completa' : 'Há algo para acertar' }
      : takeover.automatic && storeOk ? { level: 'ok', text: 'Tudo certo: a loja está atendendo e o reserva está pronto' }
        : { level: 'unknown', text: 'Não foi possível confirmar a proteção da loja' };
  return { headline, problems, primaryDown: Boolean(cluster.failover?.primaryDownSince), serving, copy, takeover, servers: servers(cluster) };
}

const promoted = d => d.identity?.nodeName || d.nodeName;
export const eventTexts = {
  HA_FAILOVER_PRIMARY_DOWN_DETECTED: ['critical', () => 'O principal parou de responder'],
  HA_FAILOVER_PRIMARY_RECOVERED: ['ok', () => 'O principal voltou a responder'],
  HA_FAILOVER_BLOCKED_BY_MAINTENANCE: ['warning', () => 'O principal parou durante uma manutenção, e a troca automática ficou suspensa'],
  HA_FAILOVER_AUTO_BLOCKED: ['critical', () => 'O reserva não assumiu, porque a cópia dos bancos não estava pronta'],
  HA_FAILOVER_AUTO_PROMOTING: ['warning', d => `O reserva começou a assumir${d.elapsedSeconds ? `, depois de ${ageText(d.elapsedSeconds)} sem resposta do principal` : ''}`],
  HA_FAILOVER_AUTO_PROMOTED: ['ok', () => 'O reserva assumiu a loja sozinho'],
  HA_FAILOVER_AUTO_FAILED: ['critical', d => `O reserva tentou assumir e não conseguiu${d.error ? `: ${d.error}` : ''}`],
  HA_FAILOVER_WATCHDOG_ERROR: ['warning', d => `A vigilância do principal falhou${d.error ? `: ${d.error}` : ''}`],
  HA_FAILOVER_SETTINGS_UPDATED: ['info', d => `Troca automática ${d.enabled === false ? 'desligada' : `ligada, com ${d.timeoutSeconds || 60} segundos de espera`}`],
  HA_RETURNED_PRIMARY_DETECTED_ACTIVE_PEER: ['critical', () => 'Este servidor voltou e encontrou outro atendendo no lugar dele'],
  HA_FAILBACK_PREPARED: ['warning', () => 'Foi preparada a volta ao servidor original'],
  HA_MAINTENANCE_ACTIVE: ['warning', d => `Troca automática suspensa${d.reason ? ` (${d.reason})` : ''}`],
  HA_MAINTENANCE_CLEARED: ['ok', () => 'Troca automática reativada'],
  HA_MAINTENANCE_AUTO_BEFORE_FIREBIRD: ['info', () => 'Troca automática suspensa antes de mexer no Firebird'],
  HA_MAINTENANCE_AUTO_BEFORE_FIREBIRD_FAILED: ['warning', d => `Não foi possível suspender a troca automática antes de mexer no Firebird${d.error ? `: ${d.error}` : ''}`],
  HA_SYNC_FAILED: ['warning', d => `A cópia para o reserva falhou${d.error ? `: ${d.error}` : ''}`],
  HA_SYNC_RECOVERED: ['ok', () => 'A cópia para o reserva voltou a funcionar'],
  HA_SYNC_AUTO_SKIPPED: ['warning', d => `A cópia automática não pôde começar${d.error ? `: ${d.error}` : ''}`],
  HA_SYNC_SETTINGS_UPDATED: ['info', d => `Configuração da cópia alterada${d.standbyHost ? ` (reserva: ${d.standbyHost})` : ''}`],
  HA_SYNC_SSH_VALIDATED: ['ok', () => 'Permissão para copiar para o reserva confirmada'],
  HA_SYNC_SSH_VALIDATION_FAILED: ['warning', () => 'O reserva recusou a permissão para receber a cópia'],
  CLUSTER_LOCAL_NODE_ACTIVATED: ['ok', d => `${promoted(d) || 'Este servidor'} foi confirmado como principal${d.reason ? ` (${d.reason})` : ''}`],
  CLUSTER_NODE_RECOVERY_MODE: ['warning', d => `${promoted(d) || 'Este servidor'} foi colocado em recuperação${d.reason ? ` (${d.reason})` : ''}`],
  CLUSTER_PAIRING_IMPORTED: ['info', () => 'Arquivo de pareamento importado'],
  CLUSTER_PAIRING_VALIDATION_FAILED: ['warning', d => `O pareamento não foi aceito${d.message ? `: ${d.message}` : ''}`],
  NODE_IDENTITY_UPDATED: ['info', d => `Identificação alterada${d.nodeRole ? `: agora é ${roleText(d.nodeRole)}` : ''}`],
  TRONSOFTOS_STARTED: ['info', () => 'O TronSystem deste servidor iniciou']
};

// Junta repetições seguidas; `events` vem do mais novo para o mais antigo.
export function haTimeline(events = []) {
  const items = [];
  for (const event of events) {
    const known = eventTexts[event.type];
    if (!known) continue;
    const text = known[1](event.details || {});
    const last = items.at(-1);
    if (last && last.text === text) {
      last.count += 1;
      last.since = event.createdAt;
    } else {
      items.push({ id: event.id, level: known[0], text, at: event.createdAt, since: event.createdAt, count: 1 });
    }
  }
  return items;
}

export const glossary = [
  ['Principal (primary)', 'O servidor que atende a loja. Só pode haver um.'],
  ['Reserva (standby)', 'O servidor que recebe uma cópia dos bancos e fica pronto para assumir.'],
  ['Em recuperação (recovery)', 'Servidor que voltou de uma parada. Fica bloqueado até receber uma cópia nova, para não atender com dados velhos.'],
  ['Endereço da loja (VIP)', 'O IP que os caixas e celulares usam. Ele acompanha o principal: se o reserva assume, o endereço muda junto.'],
  ['Troca automática (failover)', 'O reserva assume sozinho quando o principal para de responder.'],
  ['Volta ao servidor original (failback)', 'Devolver a loja ao antigo principal, com hora marcada. Não é obrigatório.'],
  ['Cópia para o reserva (sync)', 'O envio dos bancos do principal para o reserva, a cada 3 minutos.'],
  ['Keepalived', 'O programa que coloca o endereço da loja no servidor certo.'],
  ['Dois principais (split-brain)', 'Os dois servidores atendendo ao mesmo tempo. É o caso mais grave, porque divide as vendas entre dois bancos.']
];
