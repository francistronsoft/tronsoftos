// Regras do dashboard principal: o que precisa de atenção, para onde levar e os cartões. Sem rede nem DOM.
import { ageText, backupReading, databaseHref, finiteNumber, gapReading, integerText } from '../../apps/tronfire/frontend/database-view.mjs?v=0.1.161';
import { clock, latestReadings } from '../../apps/tronfire/frontend/dashboard-view.mjs?v=0.1.161';

const GB = 1024 ** 3;
const decimal = value => value.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const rank = { ok: 0, unknown: 1, warning: 2, critical: 3 };

export const hostCharts = [
  { title: 'CPU, memória e disco do servidor', unit: value => `${decimal(value)}%`, max: 100, series: [['hostCpu', 'CPU'], ['hostMem', 'Memória'], ['hostDisk', 'Disco']] },
  { title: 'Temperatura do servidor', unit: value => `${decimal(value)} °C`, max: 100, limits: [[70, 'atenção'], [85, 'crítica']], series: [['hostTemp', 'Temperatura']], empty: 'Este servidor não informa a temperatura.' }
];

// Tela que resolve cada alerta. `section` é a parte da tela Banco de Dados.
export function alertDestination(alert = {}) {
  const details = alert.details || {};
  const code = String(alert.code || alert.type || '');
  const message = String(alert.message || '');
  const database = section => ({ view: 'tronfire', section, label: section === 'backups' ? 'Ver backups' : 'Ver alerta' });
  if (code.startsWith('FIREBIRD_TRANSACTION_GAP_')) {
    return details.databaseId
      ? { view: 'tronfire', section: databaseHref(details.databaseId, 'transactions').slice(1), label: 'Ver quem segura o gap' }
      : database('alerts');
  }
  if (code.startsWith('BACKUP_')) return database('backups');
  if (details.databaseId) return { view: 'tronfire', section: databaseHref(details.databaseId, 'maintenance').slice(1), label: 'Abrir o banco' };
  if (code) return database('alerts');
  if (/google drive/i.test(message)) return { view: 'backups', label: 'Abrir Google Drive' };
  if (/^App gerenciado/i.test(message)) return { view: 'apps', label: 'Ver containers' };
  if (/^Disco de backup/i.test(message)) return database('backups');
  if (/versoes diferentes/i.test(message)) return { view: 'updates', label: 'Ver atualizações' };
  if (/\bHA\b|standby|primary|failover|backup validado/i.test(message)) return { view: 'cluster', label: 'Abrir Cluster HA' };
  return null;
}

// `database` nulo: o painel do banco não respondeu, então não dá para dizer que está tudo certo.
export function attentionList(alerts = [], database = null, now = Date.now()) {
  const byMessage = new Map();
  for (const alert of alerts) {
    const time = alert.createdAt ? new Date(alert.createdAt).getTime() : NaN;
    const since = Number.isFinite(time) ? time : null;
    const key = `${alert.code || ''}|${alert.message}`;
    const known = byMessage.get(key);
    if (known) {
      if (since && (!known.since || since < known.since)) known.since = since;
      continue;
    }
    byMessage.set(key, {
      key,
      level: String(alert.severity).toLowerCase() === 'critical' ? 'critical' : 'warning',
      text: alert.message || alert.title || 'Alerta sem descrição',
      since,
      destination: alertDestination(alert)
    });
  }
  const items = [...byMessage.values()];
  if (!database) items.push({ key: 'database-offline', level: 'warning', text: 'O painel do banco não respondeu: backup, gap e disco sem leitura', since: null, destination: { view: 'tronfire', section: 'dashboard', label: 'Abrir Banco de Dados' } });
  if (database && database.ha?.nodeRole !== 'standby' && database.ha?.nodeRole !== 'recovery') {
    for (const db of (database.databases || []).filter(item => item.type !== 'ARQUIVADO')) {
      const reading = backupReading(db, now);
      if (reading.level === 'ok') continue;
      items.push({ key: `backup-${db.id}`, level: reading.level, text: `${db.name}: ${reading.text.charAt(0).toLowerCase()}${reading.text.slice(1)}`, since: null, destination: { view: 'tronfire', section: databaseHref(db.id, 'backups').slice(1), label: 'Ver backups' } });
    }
  }
  return items
    .map(item => ({ ...item, age: item.since ? ageText((now - item.since) / 1000) : null }))
    .sort((a, b) => rank[b.level] - rank[a.level] || (a.since || now) - (b.since || now));
}

function percentLevel(value, warning, critical) {
  return value === null ? 'unknown' : value >= critical ? 'critical' : value >= warning ? 'warning' : 'ok';
}

function firebirdCard(database, now) {
  if (!database) return { id: 'firebird', title: 'Firebird', level: 'unknown', value: 'Sem leitura', detail: 'O painel do banco não respondeu', destination: { view: 'tronfire', section: 'dashboard' } };
  const latest = latestReadings(database.metrics, null, now);
  const databases = (database.databases || []).filter(item => item.type !== 'ARQUIVADO');
  const gaps = (database.indexHealth || []).filter(item => databases.some(db => db.id === item.databaseId))
    .map(item => ({ id: item.databaseId, ...gapReading(item.transactionHealth, item.transactionGap) }))
    .sort((a, b) => rank[b.level] - rank[a.level] || (b.gap ?? 0) - (a.gap ?? 0));
  const worst = gaps[0];
  const uptime = latest.uptime;
  const level = worst && rank[worst.level] >= rank.warning ? worst.level : uptime === null ? 'unknown' : 'ok';
  return {
    id: 'firebird', title: 'Firebird', level,
    value: uptime === null ? 'Sem leitura' : `Ligado há ${ageText(uptime)}`,
    detail: !worst || worst.gap === null ? 'Gap sem leitura' : `Gap de ${integerText(worst.gap)} transações`,
    destination: worst && rank[worst.level] >= rank.warning
      ? { view: 'tronfire', section: databaseHref(worst.id, 'transactions').slice(1) }
      : { view: 'tronfire', section: 'dashboard' }
  };
}

function backupCard(database, now) {
  const card = { id: 'backup', title: 'Último backup', destination: { view: 'tronfire', section: 'backups' } };
  if (!database) return { ...card, level: 'unknown', value: 'Sem leitura', detail: 'O painel do banco não respondeu' };
  if (['standby', 'recovery'].includes(database.ha?.nodeRole)) return { ...card, level: 'ok', value: 'No principal', detail: 'O servidor reserva não faz backup' };
  const databases = (database.databases || []).filter(item => item.type !== 'ARQUIVADO');
  if (!databases.length) return { ...card, level: 'unknown', value: 'Sem banco', detail: 'Nenhum banco cadastrado' };
  // Com mais de um banco, mostra o que está em pior situação.
  const worst = databases.map(db => ({ db, reading: backupReading(db, now), at: db.lastBackupAt ? new Date(db.lastBackupAt).getTime() : 0 }))
    .sort((a, b) => rank[b.reading.level] - rank[a.reading.level] || Number(b.db.backupEnabled) - Number(a.db.backupEnabled) || a.at - b.at)[0];
  const next = !worst.db.backupEnabled ? 'Automático desligado'
    : worst.reading.level !== 'ok' ? 'Atrasado'
      : `Próximo previsto: ${clock(worst.reading.nextAt)}`;
  return {
    ...card, level: worst.reading.level,
    value: worst.at ? `Há ${ageText((now - worst.at) / 1000)}` : 'Nenhum',
    detail: databases.length > 1 ? `${worst.db.name}: ${next.charAt(0).toLowerCase()}${next.slice(1)}` : next,
    destination: { view: 'tronfire', section: databaseHref(worst.db.id, 'backups').slice(1) }
  };
}

function driveCard(backups = {}) {
  const card = { id: 'drive', title: 'Google Drive', destination: { view: 'backups' } };
  const quota = backups.quota;
  if (!backups.rclone?.remote || !backups.rclone?.configConfigured) return { ...card, level: 'warning', value: 'Não configurado', detail: 'Os backups ficam só neste servidor' };
  if (!quota) return { ...card, level: 'unknown', value: 'Sem leitura', detail: 'Aguardando o Google Drive' };
  if (quota.ok === false) return { ...card, level: 'warning', value: 'Falha', detail: quota.error || 'Não foi possível consultar o espaço' };
  const used = finiteNumber(quota.percentUsed);
  if (used === null) return { ...card, level: 'ok', value: `${decimal(Number(quota.used || 0) / GB)} GB usados`, detail: 'A conta não informa um limite' };
  return { ...card, level: percentLevel(used, 90, 97), value: `${decimal(used)}% usado`, detail: `${decimal(Number(quota.free) / GB)} GB livres de ${decimal(Number(quota.total) / GB)} GB` };
}

function diskCard(dashboard, database, now) {
  const latest = latestReadings({ latest: [...(database?.metrics?.latest || []), ...(dashboard.systemMetrics?.latest || [])] }, null, now);
  const disks = [['Bancos', latest.diskData, latest.diskDataFree], ['Backups', latest.diskBackup, latest.diskBackupFree]]
    .filter(item => item[1] !== null).sort((a, b) => b[1] - a[1]);
  const card = { id: 'disk', title: 'Espaço em disco', destination: { view: 'tronfire', section: 'dashboard' } };
  if (!disks.length) return { ...card, level: 'unknown', value: 'Sem leitura', detail: 'Aguardando a próxima coleta' };
  const [name, used, free] = disks[0];
  return { ...card, level: percentLevel(used, 85, 95), value: `${decimal(used)}% usado`, detail: free === null ? name : `${name}: ${decimal(free / GB)} GB livres` };
}

export function mainCards(dashboard, database, now = Date.now()) {
  return [firebirdCard(database, now), backupCard(database, now), driveCard(dashboard.backups), diskCard(dashboard, database, now)];
}

export function hostReadings(systemMetrics, now = Date.now()) {
  const row = (systemMetrics?.latest || []).find(item => item.scope === 'HOST' && item.target && now - new Date(item.createdAt).getTime() <= 15 * 60_000) || {};
  return { hostCpu: finiteNumber(row.cpuPercent), hostMem: finiteNumber(row.memoryPercent), hostDisk: finiteNumber(row.diskUsedPercent), hostTemp: finiteNumber(row.temperatureCelsius) };
}
