// Traduz o diagnóstico, o efeito de desligar e os eventos do servidor. Sem rede nem DOM.
import { finiteNumber } from '../../apps/tronfire/frontend/database-view.mjs?v=0.1.162';
import { eventTexts as haTexts } from './ha-model.mjs';

const rank = { ok: 0, unknown: 1, warning: 2, critical: 3 };
const support = 'Se não resolver, avise o suporte e informe o texto em "Verificações".';
const openDatabase = { view: 'tronfire', section: 'dashboard', label: 'Abrir Banco de Dados' };

const checkGuides = {
  'tronsoftos-health': ['Painel do TronSystem'],
  'tronfire-health': ['Painel do banco', 'O painel do banco não responde', 'A loja pode continuar vendendo, mas os backups automáticos e os avisos dependem dele.', ['Em "Containers", veja se algum está parado e inicie.', support], { view: 'apps', label: 'Abrir Containers' }],
  'firebird-service': ['Firebird', 'O Firebird está parado', 'A loja fica sem sistema: nenhum programa abre o banco.', ['Abra "Banco de Dados" e use "Iniciar" no serviço Firebird.', support], openDatabase],
  'firebird-port': ['Conexão com o Firebird', 'O Firebird não aceita conexões pela rede', 'Os caixas não conseguem abrir o banco.', ['Veja em "Banco de Dados" se o serviço está ativo.', support], openDatabase],
  'firebird-login': ['Senha do Firebird', 'O TronSystem não conseguiu entrar no Firebird', 'Backups e verificações do banco podem falhar.', ['Não troque a senha por conta própria: os programas da loja usam a mesma.', support]],
  'tronfire-mode': ['Modo de trabalho', 'O painel do banco está em um modo diferente do esperado', 'Ele pode estar olhando para outro Firebird.', [support]]
};
const fileGuides = {
  'Binario isql': 'Ferramenta de consulta do Firebird', 'security2.fdb': 'Arquivo de usuários do Firebird', 'Storage /firebird': 'Pasta do Firebird',
  'Template Firebird': 'Banco modelo', 'Diretorio bancos': 'Pasta dos bancos', 'Diretorio backups': 'Pasta dos backups'
};

export function checkRows(diagnostics) {
  return (diagnostics?.checks || []).map(check => {
    const guide = checkGuides[check.id];
    const level = check.status === 'ok' ? 'ok' : check.status === 'error' ? 'critical' : 'warning';
    return { id: check.id || check.label, level, label: guide?.[0] || fileGuides[check.label] || check.label, detail: [check.detail, check.path || check.dbPath].filter(Boolean).join(' - '), guide };
  });
}

export function healthSummary(diagnostics) {
  if (!diagnostics) return { headline: { level: 'unknown', text: 'Não foi possível verificar este servidor' }, problems: [], rows: [] };
  const rows = checkRows(diagnostics);
  // Com o servico parado, a porta e a senha falham junto: mostrar so a causa.
  const stoppedFirebird = rows.some(row => row.id === 'firebird-service' && row.level === 'critical');
  const problems = rows.filter(row => row.level !== 'ok' && !(stoppedFirebird && ['firebird-port', 'firebird-login'].includes(row.id))).map(row => row.guide?.[1]
    ? { id: row.id, level: row.level, title: row.guide[1], meaning: row.guide[2], steps: row.guide[3], action: row.guide[4] || null }
    : { id: row.id, level: row.level, title: `Não encontrei: ${row.label.toLowerCase()}`, meaning: 'O TronSystem precisa deste item para cuidar do banco e dos backups.', steps: ['Não crie nem copie o arquivo à mão.', support], action: null });
  const stopped = (diagnostics.tronfire?.containers || []).filter(container => container.status !== 'running');
  if (stopped.length) problems.push({ id: 'containers', level: 'warning', title: `${stopped.length === 1 ? 'Um serviço' : `${stopped.length} serviços`} do painel do banco não ${stopped.length === 1 ? 'está' : 'estão'} rodando`, meaning: `Parado: ${stopped.map(item => item.name).join(', ')}.`, steps: ['Em "Containers", inicie o que estiver parado.', support], action: { view: 'apps', label: 'Abrir Containers' } });
  problems.sort((a, b) => rank[b.level] - rank[a.level]);
  const worst = problems[0]?.level;
  const headline = worst === 'critical' ? { level: 'critical', text: 'Este servidor tem um problema que precisa de ação' }
    : worst ? { level: 'warning', text: 'O servidor está funcionando, mas há algo para acertar' }
      : rows.length ? { level: 'ok', text: 'O servidor está funcionando normalmente' }
        : { level: 'unknown', text: 'Não foi possível verificar este servidor' };
  return { headline, problems, rows };
}

const busyTexts = { RESTORE: 'restauração' };

// O que conferir antes de reiniciar ou desligar. state: true certo, false atenção, null sem leitura.
export function powerChecks({ database, cluster = {}, sync = {} }) {
  const production = finiteNumber(database?.productionConnections?.total);
  const working = (database?.databases || []).filter(item => item.operationStatus && item.operationStatus !== 'IDLE');
  const ha = cluster.mode === 'ha';
  const effect = !ha ? 'A loja fica sem sistema até este servidor voltar.'
    : cluster.nodeRole === 'primary' ? (sync.standbyHost ? 'A loja fica sem sistema até este servidor voltar. O reserva não assume: a troca automática é suspensa antes.' : 'A loja fica sem sistema até este servidor voltar.')
      : 'A loja continua no servidor principal, mas fica sem reserva até este voltar.';
  return {
    effect,
    stopsStore: !ha || cluster.nodeRole === 'primary',
    checks: [
      { id: 'connections', state: production === null ? null : production === 0, text: production === null ? 'Não sei quantos programas estão conectados. Confira na loja.' : production === 0 ? 'Nenhum programa conectado ao banco na última leitura.' : `${production} ${production === 1 ? 'conexão' : 'conexões'} no banco na última leitura. Peça para fechar os programas antes.` },
      { id: 'work', state: !database ? null : working.length === 0, text: !database ? 'Não sei se há backup em andamento. O painel do banco não respondeu.' : working.length ? `Há trabalho em andamento: ${working.map(item => `${busyTexts[item.operationStatus] || 'backup ou manutenção'} em ${item.name || item.alias}`).join(', ')}. Espere terminar.` : 'Nenhum backup ou manutenção de banco em andamento.' }
    ]
  };
}

// Suspensão da troca automática vista deste servidor.
export function holdReading({ maintenance = {}, failoverMaintenance = {}, cluster = {} }) {
  if (cluster.nodeRole === 'primary' && maintenance.active && maintenance.mode === 'ha') return { active: true, since: maintenance.startedAt || null, canResume: true };
  if (failoverMaintenance.active) return { active: true, since: failoverMaintenance.startedAt || null, canResume: false };
  return { active: false, since: null, canResume: cluster.nodeRole === 'primary' };
}

const reason = details => details.error || details.message || '';
const withReason = text => details => `${text}${reason(details) ? `: ${reason(details)}` : ''}`;
const say = text => () => text;
const appActions = { start: 'iniciado', stop: 'parado', restart: 'reiniciado', update: 'atualizado', pull: 'baixado', up: 'iniciado', down: 'parado' };
const texts = {
  ...haTexts,
  HA_SYNC_FINISHED: ['ok', say('Cópia para o reserva concluída')],
  HA_SYNC_STARTED: ['info', say('Cópia para o reserva iniciada')],
  HA_SYNC_DEFERRED: ['info', say('Cópia para o reserva adiada: havia um backup em andamento')],
  CENTRAL_AGENT_STARTED: ['info', say('Comunicação com a Central iniciada')],
  CENTRAL_SYNC_FAILED: ['warning', withReason('A Central não recebeu os dados')],
  CENTRAL_TOKEN_VALIDATED: ['ok', say('Token da Central validado')],
  CENTRAL_ALERT_SENT: ['warning', details => `Alerta enviado à Central${details.message ? `: ${details.message}` : ''}`],
  CENTRAL_ALERT_RECOVERED: ['ok', details => `Alerta encerrado na Central${details.message ? `: ${details.message}` : ''}`],
  CENTRAL_GOOGLE_OAUTH_STARTED: ['info', say('Conexão com a conta Google iniciada')],
  CENTRAL_GOOGLE_OAUTH_APPLIED: ['ok', details => `Conta Google conectada${details.accountEmail ? `: ${details.accountEmail}` : ''}`],
  GOOGLE_DRIVE_AUTH_RESET: ['warning', say('Autorização do Google Drive retirada')],
  RCLONE_SETTINGS_UPDATED: ['info', say('Regras do Google Drive alteradas')],
  RCLONE_UPLOAD_TEST_OK: ['ok', say('Envio de teste ao Google Drive funcionou')],
  RCLONE_REMOTE_CLEANUP_OK: ['warning', details => `Backups do Google Drive apagados à mão${details.removed ? ` (${details.removed} arquivos)` : ''}`],
  RCLONE_DOWNLOAD: ['info', details => details.exitCode ? 'Falha ao baixar um backup do Google Drive' : 'Backup baixado do Google Drive'],
  CLOUDFLARE_TUNNEL_READY: ['ok', say('Túnel do Cloudflare conectado')],
  CLOUDFLARE_TUNNEL_APPLY_FAILED: ['warning', withReason('O túnel do Cloudflare não subiu')],
  CLOUDFLARE_TUNNEL_TOKEN_RESET: ['warning', say('Token do Cloudflare retirado')],
  CLOUDFLARE_SETTINGS_UPDATED: ['info', say('Configuração do Cloudflare alterada')],
  FIREBIRD_HOST_START: ['ok', say('Firebird iniciado')],
  FIREBIRD_HOST_STOP: ['warning', say('Firebird parado pelo painel')],
  FIREBIRD_HOST_RESTART: ['warning', say('Firebird reiniciado pelo painel')],
  FIREBIRD_HOST_SCRIPT_EXECUTED: ['info', details => ({ backup: 'Backup do banco executado', sweep: 'Limpeza do banco (sweep) executada', validation: 'Validação do banco executada', restore: 'Restauração executada' })[details.operationClass] || 'Comando executado no Firebird'],
  FIREBIRD_MONITOR_COMPLETED: ['warning', say('Uma verificação do Firebird falhou ou demorou demais')],
  TRONSOFTOS_FRIENDLY_PORT_STARTED: ['info', details => `Acesso ao painel pela porta ${details.port || 80} iniciado`],
  TRONSOFTOS_FRIENDLY_PORT_SKIPPED: ['warning', details => `Acesso ao painel pela porta ${details.port || 80} não abriu${details.reason ? `: ${details.reason}` : ''}`],
  DRIVE_SETTINGS_UPDATED: ['warning', details => details.sambaEnabled ? `Pasta compartilhada na rede: ${details.shareName || ''}${details.sambaAuthMode === 'public' ? ' (sem senha)' : ''}` : 'Compartilhamento desligado'],
  FIREBIRD_HOST_SCRIPT_FAILED: ['warning', withReason('Um comando no Firebird falhou')],
  FIREBIRD_MONITOR_DEFERRED: ['info', say('Verificação do Firebird adiada: outra ainda estava rodando')],
  HOST_NETWORK_STATIC_CONFIGURED: ['warning', say('Rede do servidor alterada')],
  HOST_NETWORK_VIP_CONFIGURED: ['warning', say('Endereço da loja (VIP) alterado')],
  LOGIN_OK: ['info', details => `Entrada no painel${details.username || details.user ? `: ${details.username || details.user}` : ''}`],
  LOGIN_FAILED: ['warning', details => `Tentativa de entrada recusada${details.username || details.user ? `: ${details.username || details.user}` : ''}`],
  TRONSOFTOS_STARTED: ['info', say('TronSystem iniciou')],
  TRONSOFTOS_UPDATE_STARTED: ['info', say('Atualização do TronSystem iniciada')],
  MAINTENANCE_REBOOT: ['warning', details => details.exitCode ? 'O servidor não pôde ser reiniciado pelo painel' : 'Servidor reiniciado pelo painel'],
  MAINTENANCE_POWEROFF: ['warning', details => details.exitCode ? 'O servidor não pôde ser desligado pelo painel' : 'Servidor desligado pelo painel']
};

export function eventRow(event) {
  const details = event.details || {};
  const known = texts[event.type];
  const base = { id: event.id, at: event.createdAt, type: event.type, details };
  if (known) return { ...base, level: known[0], text: known[1](details) };
  const update = /^TRONSOFTOS_UPDATE_UPDATE-([A-Z]+)(_FAILED|_TIMEOUT)?$/.exec(event.type || '');
  if (update) return update[2] || Number(details.exitCode) > 0 ? { ...base, level: 'critical', text: withReason('A atualização do TronSystem falhou')(details) } : { ...base, level: 'ok', text: 'Atualização do TronSystem concluída' };
  const app = /^APP_([A-Z]+)(_FAILED)?$/.exec(event.type || '');
  if (app) {
    const name = details.app || details.name || 'Aplicativo';
    return app[2] ? { ...base, level: 'warning', text: withReason(`${name}: a ação "${app[1].toLowerCase()}" falhou`)(details) } : { ...base, level: 'info', text: `${name}: ${appActions[app[1].toLowerCase()] || app[1].toLowerCase()}` };
  }
  const failed = /FAILED|ERROR|TIMEOUT/.test(event.type || '') || Number(details.exitCode) > 0;
  return { ...base, level: failed ? 'warning' : 'info', text: withReason(String(event.type || 'Evento').toLowerCase().replaceAll('_', ' '))(failed ? details : {}) };
}

export function filterEvents(events = [], { onlyProblems = false, search = '' } = {}) {
  const term = search.trim().toLowerCase();
  return events.map(eventRow).filter(row => (!onlyProblems || rank[row.level] >= 2) && (!term || `${row.text} ${row.type}`.toLowerCase().includes(term)));
}
