// Leitura e textos da pagina do banco. Sem acesso a rede nem ao DOM.

export const databaseTabs = [
  ['summary', 'Resumo'],
  ['transactions', 'Transações'],
  ['sessions', 'Sessões'],
  ['backups', 'Backups'],
  ['maintenance', 'Manutenção']
];

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

// #databases/<id>/<aba>
export function parseDatabaseRoute(hash) {
  const match = String(hash || '').split('?')[0].match(/^#databases\/([^/]+)(?:\/([^/]+))?$/);
  if (!match) return null;
  const tab = databaseTabs.some(([id]) => id === match[2]) ? match[2] : 'summary';
  try { return { id: decodeURIComponent(match[1]), tab }; } catch { return null; }
}

export function databaseHref(id, tab = 'summary') {
  return `#databases/${encodeURIComponent(id)}/${tab}`;
}

// Leitura ausente (null, vazia) nao e zero.
export function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function integerText(value) {
  const number = finiteNumber(value);
  return number === null ? 'Sem leitura' : number.toLocaleString('pt-BR');
}

export function gapReading(health, classified) {
  const oldest = finiteNumber(health?.oldestTransaction);
  const next = finiteNumber(health?.nextTransaction);
  if (oldest === null || next === null) return { gap: null, level: 'unknown' };
  const gap = Math.max(0, next - oldest);
  const critical = finiteNumber(classified?.criticalThreshold) ?? 1_000_000;
  const warning = finiteNumber(classified?.warningThreshold) ?? 500_000;
  return { gap, level: gap >= critical ? 'critical' : gap >= warning ? 'warning' : 'ok', warning, critical };
}

export function ageText(seconds) {
  const total = finiteNumber(seconds);
  if (total === null) return '-';
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days} ${days === 1 ? 'dia' : 'dias'}${hours ? ` e ${hours}h` : ''}`;
  if (hours > 0) return `${hours}h${minutes ? ` ${minutes}min` : ''}`;
  return total < 60 ? 'menos de 1 min' : `${minutes} min`;
}

const levelRank = { ok: 0, unknown: 1, warning: 2, critical: 3 };

export function backupReading(db, now = Date.now()) {
  if (!db.backupEnabled) return { level: db.isPrimary ? 'warning' : 'ok', text: 'Backup automático desligado', nextAt: null };
  if (!db.lastBackupAt) return { level: 'warning', text: 'Nenhum backup concluído ainda', nextAt: null };
  const last = new Date(db.lastBackupAt).getTime();
  const frequency = (finiteNumber(db.backupFrequencyMinutes) || 30) * 60_000;
  const ageMinutes = (now - last) / 60_000;
  // Tolera um ciclo perdido: o backup pode esperar outra operacao terminar.
  const late = now - last > frequency * 2 + 15 * 60_000;
  return {
    level: late ? 'warning' : 'ok',
    text: late ? `Backup atrasado: o último terminou há ${ageText(ageMinutes * 60)}` : `Último backup há ${ageText(ageMinutes * 60)}`,
    nextAt: last + frequency
  };
}

export function databaseVerdict(db, diagnostic, { alerts = [], servesBackups = true, now = Date.now() } = {}) {
  const reasons = [];
  const add = (level, text, tab) => reasons.push({ level, text, tab });
  const gap = gapReading(diagnostic?.transactionHealth, diagnostic?.transactionGap);
  if (diagnostic?.ok === false) add('critical', 'O banco não respondeu a consulta', 'maintenance');
  else if (!diagnostic && db.status === 'ERROR') add('critical', 'A ultima validação encontrou erro', 'maintenance');
  if (diagnostic?.ok) {
    if (gap.level === 'unknown') add('unknown', 'Gap de transações sem leitura', 'transactions');
    else if (gap.level !== 'ok') add(gap.level, `Gap de ${integerText(gap.gap)} transações`, 'transactions');
  }
  if (!diagnostic && db.status !== 'ERROR') add('unknown', 'Sem leitura do banco agora', 'summary');
  if (alerts.some(alert => alert?.details?.kind === 'DATABASE_MISSING_ACTIVE_INDEXES' && alert.details.databaseId === db.id)) {
    add('critical', 'Tabelas importantes sem índice ativo', 'maintenance');
  }
  const backup = backupReading(db, now);
  if (servesBackups && backup.level !== 'ok') add(backup.level, backup.text, 'backups');
  reasons.sort((a, b) => levelRank[b.level] - levelRank[a.level]);
  const level = reasons[0]?.level || 'ok';
  const label = { ok: 'Tudo certo', unknown: 'Sem leitura', warning: 'Atenção', critical: 'Crítico' }[level];
  return { level, label, color: levelColor(level), reasons };
}

export function levelColor(level) {
  return { ok: 'success', unknown: 'secondary', warning: 'warning', critical: 'danger' }[level] || 'secondary';
}

export function programName(value) {
  const name = String(value || '').split(/[\\/]/).pop().trim();
  return name || 'Programa não informado';
}

export function machineName(value) {
  // O Firebird 2.5 anexa a porta: 192.168.0.5/51123
  return String(value || '').split('/')[0].trim() || 'próprio servidor';
}

// Horario local do servidor, sem fuso: exibe como veio.
export function serverTimeText(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]} ${match[4]}:${match[5]}` : '-';
}

export function gapExplanation(data) {
  const gap = finiteNumber(data?.gap);
  if (gap === null) return 'O Firebird não informou as transações nesta leitura. Atualize para tentar de novo.';
  const holder = data.holders?.[0];
  const held = finiteNumber(data.heldGap) || 0;
  const classified = data.transactionGap || {};
  const high = classified.severity === 'WARNING' || classified.severity === 'CRITICAL';
  if (holder && held > 0 && (high || held >= gap / 2)) {
    const who = `${programName(holder.remoteProcess)}, em ${machineName(holder.remoteAddress)}`;
    const since = `aberto há ${ageText(holder.ageSeconds)}`;
    if (!high) return `O gap está normal. A transação mais antiga é de ${who}, ${since}.`;
    if (held < gap / 2) return `A maior parte do gap ja pode ser limpa pelo sweep. O restante, ${integerText(held)}, está preso por ${who}, ${since}.`;
    return `O gap está preso por ${who}, ${since}. Depois de fechar esse programa e rodar o sweep, o gap deve cair para cerca de ${integerText(holder.gapAfterClosing)}.`;
  }
  if (high) return 'Nenhum programa está segurando o gap. O próximo sweep deve reduzi-lo.';
  return 'O gap está normal, e nenhum programa está segurando a limpeza.';
}

export function transactionsPanel(data) {
  const reading = gapReading(data?.health, data?.transactionGap);
  const color = levelColor(reading.level);
  const holders = data?.holders || [];
  const health = data?.health || {};
  const stat = (label, value) => `<div class="col-6 col-lg"><div class="subheader">${label}</div><div>${integerText(value)}</div></div>`;
  return `
    <div class="card mb-3"><div class="card-body">
      <div class="d-flex flex-wrap align-items-center gap-3">
        <div><div class="subheader">Gap de transações</div><div class="h1 mb-0">${integerText(reading.gap)}</div></div>
        <span class="badge bg-${color}">${{ ok: 'Normal', warning: 'Atenção', critical: 'Crítico', unknown: 'Sem leitura' }[reading.level]}</span>
        ${reading.level === 'unknown' ? '' : `<span class="text-muted small">Atenção a partir de ${integerText(reading.warning)}; crítico a partir de ${integerText(reading.critical)}.</span>`}
      </div>
      <p class="mt-3 mb-0">${escapeHtml(gapExplanation(data))}</p>
    </div></div>
    <div class="card mb-3">
      <div class="card-header"><div><h3 class="card-title">Quem segura a limpeza</h3><div class="text-muted small">Do mais antigo para o mais novo. Fechar só o segundo não adianta enquanto o primeiro estiver aberto.</div></div></div>
      <div class="table-responsive"><table class="table table-vcenter mb-0">
        <thead><tr><th>Computador</th><th>Programa</th><th>Aberta ha</th><th>Desde</th><th class="text-end">Gap que segura</th><th>Gravações na transação</th></tr></thead>
        <tbody>${holders.length ? holders.slice(0, 20).map(item => `<tr>
          <td><code>${escapeHtml(machineName(item.remoteAddress))}</code></td>
          <td title="${escapeHtml(item.remoteProcess || '')}">${escapeHtml(programName(item.remoteProcess))}</td>
          <td>${escapeHtml(ageText(item.ageSeconds))}</td>
          <td>${escapeHtml(serverTimeText(item.startedAt))}</td>
          <td class="text-end">${integerText(item.heldGap)}</td>
          <td>${item.changes ? `<span class="badge bg-warning text-dark">${integerText(item.changes)}</span>` : 'Nenhuma'}</td>
        </tr>`).join('') : `<tr><td colspan="6" class="text-muted">${reading.level === 'unknown' ? 'Sem leitura.' : 'Nenhuma conexão segurando a limpeza agora.'}</td></tr>`}</tbody>
      </table></div>
      ${holders.length > 20 ? `<div class="card-footer text-muted small">Mostrando 20 de ${holders.length}.</div>` : ''}
    </div>
    <details class="card mb-3"><summary class="card-body">Detalhes técnicos</summary><div class="card-body pt-0"><div class="row g-3">
      ${stat('Oldest transaction (OIT)', health.oldestTransaction)}
      ${stat('Oldest active (OAT)', health.oldestActive)}
      ${stat('Oldest snapshot (OST)', health.oldestSnapshot)}
      ${stat('Next transaction', health.nextTransaction)}
      <div class="col-6 col-lg"><div class="subheader">Sweep automático do Firebird</div><div>${finiteNumber(health.sweepInterval) === 0 ? 'Desligado' : integerText(health.sweepInterval)}</div></div>
    </div></div></details>`;
}
