import {
  ageText, backupReading, databaseHref, databaseTabs, databaseVerdict, finiteNumber, gapReading, integerText,
  levelColor, machineName, parseDatabaseRoute, programName, serverTimeText, transactionsPanel
} from './database-view.mjs?v=0.1.160';
import { attentionItems, attentionPanel, chartsFor, dashboardCards, historyChart, latestReadings } from './dashboard-view.mjs?v=0.1.160';

const tronsoftosProxyBase = window.location.pathname.startsWith('/tronfire') ? '/tronfire' : '';
const tronsoftosEmbedded = new URLSearchParams(window.location.search).get('embed') === '1';

function apiUrl(path) {
  const value = String(path || '');
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith('/api/')) return `${tronsoftosProxyBase}${value}`;
  return value;
}

if (tronsoftosEmbedded) {
  document.body.classList.add('tronsoftos-embedded');
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(apiUrl(path), { credentials: 'include', headers, ...options });
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    const err = new Error(payload.error || 'Erro na API');
    err.status = res.status;
    err.code = payload.code;
    err.payload = payload;
    throw err;
  }
  return res.json();
}

async function apiForm(path, form) {
  const res = await fetch(apiUrl(path), { method: 'POST', credentials: 'include', body: form });
  if (!res.ok) throw new Error((await res.json()).error || 'Erro no upload');
  return res.json();
}

function apiFormProgress(path, form, onProgress, operationToken) {
  const xhr = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    xhr.open('POST', apiUrl(path));
    xhr.withCredentials = true;
    if (operationToken) xhr.setRequestHeader('x-restore-operation-token', operationToken);
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100), event.loaded, event.total);
      }
    };
    xhr.onload = () => {
      let payload;
      try { payload = JSON.parse(xhr.responseText || '{}'); }
      catch (_) { reject(new Error('Resposta invalida durante o upload')); return; }
      if (xhr.status >= 200 && xhr.status < 300) resolve(payload);
      else {
        const err = new Error(payload.error || 'Erro no upload');
        err.status = xhr.status;
        err.payload = payload;
        reject(err);
      }
    };
    xhr.onerror = () => reject(new Error('Falha de rede durante o upload'));
    xhr.onabort = () => reject(new Error('Upload cancelado pelo usuario'));
    xhr.send(form);
  });
  return { promise, abort: () => xhr.abort() };
}

const loginPage = document.getElementById('loginPage');
const appPage = document.getElementById('appPage');
const content = document.getElementById('content');
let currentUser = null;
let activeDatabaseConnectionsTimer = null;
let currentDatabasePage = null;

function applyTheme(theme) {
  const mode = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-bs-theme', mode);
  document.body.classList.toggle('theme-dark', mode === 'dark');
  localStorage.setItem('tronfire_theme', mode);
  const btn = document.getElementById('btnThemeToggle');
  if (btn) btn.title = mode === 'dark' ? 'Usar tema claro' : 'Usar tema escuro';
}

applyTheme(localStorage.getItem('tronfire_theme') || 'light');

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function showApp(user) {
  currentUser = user;
  loginPage.classList.add('hidden'); appPage.classList.remove('hidden');
  document.getElementById('userName').textContent = `${user.name} (${user.role})`;
  document.querySelectorAll('a[href="#databases"], a[href="#uploads"], a[href="#backups"], a[href="#logs"], a[href="#settings"]').forEach(link => {
    link.closest('li').classList.toggle('hidden', user.role === 'CONSULTA');
  });
  route();
}
function showLogin() { currentUser = null; appPage.classList.add('hidden'); loginPage.classList.remove('hidden'); }

function appDialog({ title, message, confirmText = 'Confirmar', cancelText = 'Cancelar', variant = 'primary', showCancel = true, requireText = '' }) {
  return new Promise(resolve => {
    const backdrop = document.createElement('div');
    backdrop.className = 'app-dialog-backdrop';
    backdrop.innerHTML = `<div class="app-dialog app-dialog-${escapeHtml(variant)}" role="dialog" aria-modal="true">
      <div class="card-header"><h3 class="card-title">${escapeHtml(title)}</h3></div>
      <div class="card-body">
        <div class="app-dialog-body">${escapeHtml(message)}</div>
        ${requireText ? `<label class="form-label mt-3">Para confirmar, digite <strong>${escapeHtml(requireText)}</strong><input class="form-control mt-1" data-dialog-text autocomplete="off"></label>` : ''}
      </div>
      <div class="card-footer d-flex justify-content-end gap-2">
        ${showCancel ? `<button class="btn btn-outline-secondary" data-dialog-cancel>${escapeHtml(cancelText)}</button>` : ''}
        <button class="btn btn-${variant}" data-dialog-confirm>${escapeHtml(confirmText)}</button>
      </div>
    </div>`;
    document.body.appendChild(backdrop);
    const close = value => {
      backdrop.remove();
      resolve(value);
    };
    const confirmButton = backdrop.querySelector('[data-dialog-confirm]');
    const typed = backdrop.querySelector('[data-dialog-text]');
    if (typed) {
      confirmButton.disabled = true;
      typed.oninput = () => { confirmButton.disabled = typed.value.trim().toLowerCase() !== requireText.toLowerCase(); };
    }
    confirmButton.onclick = () => close(true);
    backdrop.querySelector('[data-dialog-cancel]')?.addEventListener('click', () => close(false));
    backdrop.addEventListener('keydown', event => {
      if (event.key === 'Escape') close(false);
    });
    backdrop.tabIndex = -1;
    (typed || backdrop).focus();
  });
}

function appAlert(title, message, variant = 'primary') {
  return appDialog({ title, message, confirmText: 'OK', variant, showCancel: false });
}

document.getElementById('btnLogin').onclick = async () => {
  try {
    loginError.textContent = '';
    const credentials = { email: loginEmail.value, password: loginPassword.value };
    let out;
    try {
      out = await api('/api/auth/login', { method: 'POST', body: JSON.stringify(credentials) });
    } catch (err) {
      if (err.code !== 'ACTIVE_SESSION') throw err;
      const ok = await appDialog({
        title: 'Sessao ativa encontrada',
        message: `${err.message}\n\nDeseja entrar mesmo assim e encerrar a sessao anterior?`,
        confirmText: 'Entrar e encerrar anterior',
        cancelText: 'Cancelar',
        variant: 'danger'
      });
      if (!ok) return;
      out = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ ...credentials, force: true }) });
    }
    showApp(out.user);
  } catch (err) { loginError.textContent = err.message; }
};

document.getElementById('btnLogout').onclick = async () => {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } finally {
    location.hash = '#dashboard';
    showLogin();
  }
};

document.getElementById('btnThemeToggle').onclick = () => {
  const next = document.body.classList.contains('theme-dark') ? 'light' : 'dark';
  applyTheme(next);
};

function badge(type) {
  const map = { PRODUCAO: 'success', LEGADO_CONSULTA: 'secondary', HOMOLOGACAO: 'warning', TEMPLATE: 'info', ARQUIVADO: 'dark' };
  return `<span class="badge bg-${map[type] || 'secondary'}">${escapeHtml(type)}</span>`;
}

function operationBadge(db) {
  if (db.operationStatus !== 'RUNNING') return '<span class="badge bg-success">Livre</span>';
  const label = db.operationKind || 'Operacao';
  return `<span class="badge bg-warning text-dark" title="${escapeHtml(db.operationMessage || '')}">${escapeHtml(label)}</span>`;
}

function haOperationWarning(haStatus) {
  if (haStatus?.deploymentMode !== 'ha' || haStatus?.nodeRole !== 'primary') return '';
  return `<div class="alert alert-warning mb-3">
    Ambiente HA primary detectado. Restore, migracao e manutencao automatica colocam o banco em manutencao operacional e bloqueiam backup/sync/restore HA desse banco ate finalizar.
  </div>`;
}

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatInteger(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toLocaleString('pt-BR') : '-';
}

function formatBytes(value) {
  let bytes = num(value);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit += 1;
  }
  return `${bytes.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function operationToken() {
  return new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 17);
}

function logPathFor(prefix, alias, token) {
  const safeAlias = String(alias || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `/firebird/logs/${prefix}_${safeAlias}_${token}.log`;
}

function renderVerboseBox(target, title, logPath) {
  target.innerHTML = `<div class="mt-3">
    <div class="d-flex align-items-center justify-content-between mb-2">
      <div class="d-flex align-items-center gap-2">
        <strong>${escapeHtml(title)}</strong>
        <span class="badge bg-primary" data-log-status>em andamento</span>
      </div>
      <code>${escapeHtml(logPath)}</code>
    </div>
    <pre class="log-preview mb-0">Aguardando inicio do log...</pre>
  </div>`;
  return target.querySelector('.log-preview');
}

function setVerboseStatus(output, text, variant = 'primary') {
  const status = output.closest('.mt-3')?.querySelector('[data-log-status]');
  if (!status) return;
  status.className = `badge bg-${variant}`;
  status.textContent = text;
}

function appendVerbose(output, text) {
  output.textContent = `${output.textContent}${text}`;
  output.scrollTop = output.scrollHeight;
}

async function finishVerbose(logPath, output, finalText, variant = 'success') {
  try {
    const data = await api(`/api/logs/tail?path=${encodeURIComponent(logPath)}`);
    if (data.exists) {
      output.textContent = data.content || 'Log finalizado sem conteudo.';
    }
  } catch (_) {
    // Mantem o ultimo conteudo do polling se o tail final nao responder.
  }
  appendVerbose(output, `\n\n${finalText}`);
  setVerboseStatus(output, variant === 'success' ? 'concluido' : 'falhou', variant);
}

function formatDateTime(value) {
  if (!value) return 'nao informado';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

function renderRestoreBlocked(target, err, context = {}) {
  const payload = err.payload || {};
  const operation = payload.operation || {};
  const backup = payload.runningBackup || {};
  const isBackup = payload.code === 'DATABASE_BACKUP_IN_PROGRESS';
  const title = isBackup ? 'Restore nao iniciado: backup em andamento' : 'Restore nao iniciado: operacao em andamento';
  const details = [
    context.uploadPath ? `<div><strong>Arquivo enviado:</strong> <code>${escapeHtml(context.uploadPath)}</code></div>` : '',
    `<div><strong>Banco:</strong> ${escapeHtml(payload.databaseName || operation.databaseName || context.databaseName || 'nao informado')}</div>`,
    `<div><strong>Motivo:</strong> ${escapeHtml(err.message)}</div>`,
    isBackup ? `<div><strong>Backup iniciado em:</strong> ${escapeHtml(formatDateTime(backup.startedAt))}</div>` : '',
    isBackup && backup.logPath ? `<div><strong>Log do backup:</strong> <code>${escapeHtml(backup.logPath)}</code></div>` : '',
    operation.operationKind ? `<div><strong>Operacao ativa:</strong> ${escapeHtml(operation.operationKind)}</div>` : '',
    operation.operationStartedAt ? `<div><strong>Inicio da operacao:</strong> ${escapeHtml(formatDateTime(operation.operationStartedAt))}</div>` : '',
    operation.operationExpiresAt ? `<div><strong>Expira em:</strong> ${escapeHtml(formatDateTime(operation.operationExpiresAt))}</div>` : ''
  ].filter(Boolean).join('');

  target.innerHTML = `<div class="alert alert-warning mt-3">
    <div class="fw-bold mb-2">${escapeHtml(title)}</div>
    <div class="mb-2">A restauracao ainda nao foi executada. Aguarde a rotina atual terminar e clique novamente em restaurar.</div>
    <div class="small">${details}</div>
  </div>`;
}

async function releaseRestorePrepare(operationToken) {
  if (!operationToken) return;
  try {
    await api('/api/restores/release', { method: 'POST', body: JSON.stringify({ operationToken }) });
  } catch (_) {
    // A reserva expira sozinha pelo TTL se a liberacao best-effort falhar.
  }
}

function startLogPolling(logPath, output) {
  let active = true;
  setVerboseStatus(output, 'em andamento', 'primary');
  const tick = async () => {
    if (!active) return;
    try {
      const data = await api(`/api/logs/tail?path=${encodeURIComponent(logPath)}`);
      output.textContent = data.exists ? (data.content || 'Log criado, aguardando novas linhas...') : 'Aguardando criacao do log...';
      output.scrollTop = output.scrollHeight;
    } catch (err) {
      output.textContent = err.message;
    }
  };
  tick();
  const timer = setInterval(tick, 1500);
  return () => {
    active = false;
    clearInterval(timer);
  };
}

function formatDuration(seconds) {
  const total = Math.max(num(seconds), 0);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}



function percentColorClass(value) {
  const current = num(value);
  if (current >= 90) return 'crit';
  if (current >= 75) return 'warn';
  return 'ok';
}

function polar(cx, cy, r, angle) {
  const rad = (angle - 90) * Math.PI / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arcPath(cx, cy, r, startAngle, endAngle) {
  const start = polar(cx, cy, r, endAngle);
  const end = polar(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? 0 : 1;
  return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
}


function lineChart(points, suffix = '', options = {}) {
  if (!points.length) {
    return `<svg class="zbx-chart" viewBox="0 0 520 180" role="img"><text class="axis-text" x="18" y="92">Sem dados coletados ainda</text></svg>`;
  }
  const width = 520;
  const height = 180;
  const pad = { top: 16, right: 16, bottom: 24, left: 42 };
  const minT = Math.min(...points.map(p => p.t));
  const maxT = Math.max(...points.map(p => p.t));
  const hardMax = options.max ?? null;
  const maxV = hardMax ?? Math.max(...points.map(p => p.v), options.warn || 0, options.crit || 0, 1);
  const minV = options.min ?? Math.min(...points.map(p => p.v), 0);
  const spanT = Math.max(maxT - minT, 1);
  const spanV = Math.max(maxV - minV, 1);
  const chartW = width - pad.left - pad.right;
  const chartH = height - pad.top - pad.bottom;
  const yFor = value => pad.top + chartH - ((value - minV) / spanV) * chartH;
  const coords = points.map(p => {
    const x = pad.left + ((p.t - minT) / spanT) * chartW;
    const y = yFor(p.v);
    return [x, y];
  });
  const line = coords.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${coords[coords.length - 1][0].toFixed(1)},${height - pad.bottom} L${coords[0][0].toFixed(1)},${height - pad.bottom} Z`;
  const grid = [0, .25, .5, .75, 1].map(step => {
    const y = pad.top + chartH * step;
    const value = maxV - spanV * step;
    return `<line class="grid" x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}"></line><text class="axis-text" x="6" y="${(y + 3).toFixed(1)}">${value.toFixed(value >= 10 ? 0 : 1)}${suffix}</text>`;
  }).join('');
  const warn = options.warn ? `<line class="warn-line" x1="${pad.left}" y1="${yFor(options.warn).toFixed(1)}" x2="${width - pad.right}" y2="${yFor(options.warn).toFixed(1)}"></line>` : '';
  const crit = options.crit ? `<line class="crit-line" x1="${pad.left}" y1="${yFor(options.crit).toFixed(1)}" x2="${width - pad.right}" y2="${yFor(options.crit).toFixed(1)}"></line>` : '';
  const firstLabel = new Date(minT).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const lastLabel = new Date(maxT).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `<svg class="zbx-chart" viewBox="0 0 ${width} ${height}" role="img">
    ${grid}
    ${warn}${crit}
    <path class="area" d="${area}"></path>
    <path class="line" d="${line}"></path>
    <text class="axis-text" x="${pad.left}" y="${height - 7}">${firstLabel}</text>
    <text class="axis-text" x="${width - pad.right - 42}" y="${height - 7}">${lastLabel}</text>
    <text class="axis-text" x="${width - pad.right - 86}" y="13">max ${maxV.toFixed(1)}${suffix}</text>
  </svg>`;
}



function latestPerContainer(metrics) {
  return (metrics?.latest || [])
    .filter(m => ['FIREBIRD', 'CONTAINER'].includes(m.scope))
    .filter(m => m.target !== 'tronfire_firebird25')
    .sort((a, b) => num(b.cpuPercent) - num(a.cpuPercent));
}

function alertSeverityClass(severity) {
  const value = String(severity || '').toUpperCase();
  if (value === 'CRITICAL' || value === 'HIGH') return 'danger';
  if (value === 'WARNING') return 'warning';
  return 'info';
}

function alertDetailsText(alert) {
  const details = alert?.details || {};
  if (details.kind === 'FIREBIRD_TRANSACTION_GAP') {
    const parts = [];
    const transactionHealth = details.transactionHealth || details;
    if (details.checkedAt) parts.push(`Verificado: ${new Date(details.checkedAt).toLocaleString()}`);
    parts.push(`Gap OIT/Next: ${formatInteger(details.gap ?? details.transactionGap?.gap)}`);
    parts.push(`OIT ${formatInteger(transactionHealth.oldestTransaction)}, OAT ${formatInteger(transactionHealth.oldestActive)}, OST ${formatInteger(transactionHealth.oldestSnapshot)}, Next ${formatInteger(transactionHealth.nextTransaction)}`);
    parts.push(`Sweep ${formatInteger(transactionHealth.sweepInterval)}`);
    if (details.criticalThreshold !== undefined || details.warningThreshold !== undefined) {
      parts.push(`Limites: aviso ${formatInteger(details.warningThreshold)}, critico ${formatInteger(details.criticalThreshold)}`);
    }
    return parts.join(' | ');
  }
  if (details.kind !== 'DATABASE_MISSING_ACTIVE_INDEXES') return '';
  const parts = [];
  if (details.checkedAt) parts.push(`Verificado: ${new Date(details.checkedAt).toLocaleString()}`);
  if (details.activeIndexes !== undefined && details.totalIndexes !== undefined) parts.push(`Indices ativos: ${details.activeIndexes}/${details.totalIndexes}`);
  if (details.activeUserIndexes !== undefined && details.userIndexes !== undefined) parts.push(`Indices comuns ativos: ${details.activeUserIndexes}/${details.userIndexes}`);
  const transactionHealth = details.transactionHealth || details;
  if (transactionHealth.oldestTransaction !== undefined || transactionHealth.nextTransaction !== undefined) {
    parts.push(`Transacoes: OIT ${formatInteger(transactionHealth.oldestTransaction)}, OAT ${formatInteger(transactionHealth.oldestActive)}, Next ${formatInteger(transactionHealth.nextTransaction)}`);
  }
  if (details.sizeDropPercent !== null && details.sizeDropPercent !== undefined && Number(details.sizeDropPercent) > 0) {
    parts.push(`Queda: ${details.sizeDropPercent}%`);
  }
  if (details.currentSizeCheckedAt) parts.push(`Tamanho atual em: ${new Date(details.currentSizeCheckedAt).toLocaleString()}`);
  if (details.previousMaxSizeCollectedAt) parts.push(`Maior tamanho em: ${new Date(details.previousMaxSizeCollectedAt).toLocaleString()}`);
  if (Array.isArray(details.missingActiveTables) && details.missingActiveTables.length) {
    const sample = details.missingActiveTables.slice(0, 8).join(', ');
    parts.push(`Tabelas: ${sample}${details.missingActiveTables.length > 8 ? '...' : ''}`);
  }
  return parts.join(' | ');
}



const dashboardRanges = [['day', '24 horas'], ['week', '7 dias'], ['month', '30 dias']];

function paintDashboardCharts(history, db, latest) {
  const board = document.getElementById('dashboardCharts');
  if (!board) return;
  const charts = chartsFor(history, Boolean(db));
  board.innerHTML = charts.map((chart, index) => `<div class="${index === charts.length - 1 && index % 2 === 0 ? 'col-12' : 'col-xl-6'}"><div class="card h-100"><div class="card-body">
    <div class="hist-head"><h3 class="card-title mb-0">${escapeHtml(chart.title)}</h3>${chart.tab ? `<a class="small" href="${escapeHtml(databaseHref(db.id, chart.tab))}">Ver detalhes</a>` : ''}</div>
    <div data-dashboard-chart="${index}"></div>
    ${chart.bars && history.backupFailures ? `<div class="small text-danger mt-1">${history.backupFailures} backup(s) com falha no período</div>` : ''}
  </div></div></div>`).join('');
  board.querySelectorAll('[data-dashboard-chart]').forEach(node => {
    node.innerHTML = historyChart(charts[Number(node.dataset.dashboardChart)], history, Math.max(300, Math.round(node.clientWidth)) || 520, latest);
  });
}

async function dashboard() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const range = dashboardRanges.some(([id]) => id === params.get('range')) ? params.get('range') : 'day';
  const hash = location.hash;
  const data = await api('/api/dashboard');
  if (location.hash !== hash) return;
  const databases = data.databases.filter(item => item.type !== 'ARQUIVADO');
  const db = databases.find(item => item.id === params.get('db')) || databases.find(item => item.isPrimary) || databases[0] || null;
  const link = changes => `#dashboard?${new URLSearchParams({ range, ...(db ? { db: db.id } : {}), ...changes })}`;
  const health = (data.indexHealth || []).find(item => item.databaseId === db?.id) || null;
  const connections = data.productionConnections?.databaseId === db?.id ? data.productionConnections : null;
  const latest = latestReadings(data.metrics, db?.alias);
  const gap = gapReading(health?.transactionHealth, health?.transactionGap).gap;
  const servesBackups = !['standby', 'recovery'].includes(String(data.ha?.nodeRole || '').toLowerCase());
  const topContainers = latestPerContainer(data.metrics).slice(0, 5);
  content.innerHTML = `
    <div class="dashboard-toolbar">
      <div>
        <h2 class="page-title">Dashboard</h2>
        <div class="text-muted small">${db ? escapeHtml(db.name) : 'Nenhum banco cadastrado'}</div>
      </div>
      ${databases.length > 1 ? `<select id="dashboardDatabase" class="form-select dashboard-database" aria-label="Banco">${databases.map(item => `<option value="${escapeHtml(item.id)}" ${item.id === db.id ? 'selected' : ''}>${escapeHtml(item.name)}</option>`).join('')}</select>` : ''}
    </div>
    ${attentionPanel(attentionItems({ alerts: data.alerts, databases, backups: data.backups, servesBackups }))}
    ${dashboardCards({ db, health, connections, latest, servesBackups })}
    <div class="dashboard-toolbar">
      <div><h3 class="card-title mb-0">Histórico</h3><div class="text-muted small">Linha: média. Faixa clara: máxima. Ponto: pico do período.</div></div>
      <div class="range-tabs" aria-label="Período dos gráficos">${dashboardRanges.map(([id, label]) => `<a class="btn btn-sm ${range === id ? 'btn-primary' : 'btn-ghost-primary'}" ${range === id ? 'aria-current="true"' : ''} href="${escapeHtml(link({ range: id }))}">${label}</a>`).join('')}</div>
    </div>
    <div id="dashboardCharts" class="row row-cards mb-3"><div class="col-12 text-muted">Carregando os gráficos...</div></div>
    <details class="card"><summary class="card-body">Containers do TronSystem</summary><div class="table-responsive">
      <table class="table table-sm mb-0"><thead><tr><th>Container</th><th>CPU</th><th>Memória</th></tr></thead><tbody>
        ${topContainers.length ? topContainers.map(item => `<tr><td>${escapeHtml(item.target)}</td><td>${item.cpuPercent == null ? 'Sem leitura' : `${num(item.cpuPercent).toFixed(1)}%`}</td><td>${item.memoryPercent == null ? 'Sem leitura' : `${num(item.memoryPercent).toFixed(1)}%`}</td></tr>`).join('') : '<tr><td colspan="3" class="text-muted">Sem leitura.</td></tr>'}
      </tbody></table></div></details>`;
  const picker = document.getElementById('dashboardDatabase');
  if (picker) picker.onchange = () => { location.hash = link({ db: picker.value }); };
  const board = document.getElementById('dashboardCharts');
  try {
    const history = await api(`/api/metrics/history?range=${range}&databaseId=${encodeURIComponent(db?.id || '')}`);
    if (!board.isConnected) return;
    const paint = () => paintDashboardCharts(history, db, { ...latest, gap, conn: connections?.total ?? null });
    paint();
    let width = board.clientWidth;
    const observer = new ResizeObserver(() => {
      if (!board.isConnected) return observer.disconnect();
      if (Math.abs(board.clientWidth - width) < 20) return;
      width = board.clientWidth;
      paint();
    });
    observer.observe(board);
  } catch (err) {
    if (board.isConnected) board.innerHTML = `<div class="col-12"><div class="alert alert-warning mb-0">Não foi possível carregar os gráficos: ${escapeHtml(err.message)}</div></div>`;
  }
}

for (const type of ['pointerover', 'pointerdown']) document.addEventListener(type, event => {
  const hit = event.target.closest?.('[data-hist-readout]');
  if (hit) hit.closest('[data-dashboard-chart]').querySelector('.hist-readout').textContent = hit.dataset.histReadout;
});

function connectionPanel(info) {
  return `
    <div class="card mb-3" id="connectionPanel">
      <div class="card-header"><h3 class="card-title">Conexao - ${escapeHtml(info.name)}</h3></div>
      <div class="card-body">
        ${info.usingStandbyPath ? `<div class="alert alert-info mb-3">Este no esta em ${escapeHtml(info.nodeRole)}. A conexao abaixo aponta para o banco restaurado do standby em modo somente leitura. O caminho de producao sera usado apos a promocao.</div>` : ''}
        <div class="row g-3">
          <div class="col-md-3"><div class="subheader">Servidor</div><div>${escapeHtml(info.host)}</div></div>
          <div class="col-md-2"><div class="subheader">Porta global</div><div>${escapeHtml(info.port)}</div></div>
          <div class="col-md-4"><div class="subheader">Banco</div><code>${escapeHtml(info.path)}</code></div>
          <div class="col-md-3"><div class="subheader">Usuario</div><div>${escapeHtml(info.user)}</div></div>
          ${info.usingStandbyPath ? `<div class="col-md-6"><div class="subheader">Caminho de producao apos promocao</div><code>${escapeHtml(info.productionPath)}</code></div>` : ''}
        </div>
        <div class="mt-3">
          <label class="form-label">String por alias</label>
          <div class="input-group">
            <input class="form-control" readonly value="${escapeHtml(info.aliasConnection)}">
            <button class="btn btn-outline-primary" data-copy="${escapeHtml(info.aliasConnection)}">Copiar</button>
          </div>
        </div>
        <div class="mt-3">
          <label class="form-label">String com porta explicita</label>
          <div class="input-group">
            <input class="form-control" readonly value="${escapeHtml(info.withPort)}">
            <button class="btn btn-outline-primary" data-copy="${escapeHtml(info.withPort)}">Copiar</button>
          </div>
        </div>
        <div class="mt-3">
          <label class="form-label">String usando porta padrao do Firebird</label>
          <div class="input-group">
            <input class="form-control" readonly value="${escapeHtml(info.defaultPort)}">
            <button class="btn btn-outline-primary" data-copy="${escapeHtml(info.defaultPort)}">Copiar</button>
          </div>
        </div>
        <div class="text-muted small mt-3">Senha: valor configurado em FIREBIRD_PASSWORD no .env.</div>
      </div>
    </div>`;
}

function connectedOverDay(value) {
  const connected = new Date(String(value || '').slice(0, 19).replace(' ', 'T')).getTime();
  return Number.isFinite(connected) && Date.now() - connected > 86_400_000;
}

function databaseConnectionsPanel(data) {
  if (data?.error) {
    return `<div class="card mb-3"><div class="card-header"><h3 class="card-title">Conexoes ativas</h3></div>
      <div class="card-body"><div class="alert alert-warning mb-0">${escapeHtml(data.error)}</div></div></div>`;
  }
  const attachments = data?.attachments || [];
  return `<div class="card mb-3" id="databaseConnectionsPanel">
    <div class="card-header d-flex align-items-center justify-content-between">
      <div>
        <h3 class="card-title">Conexoes ativas</h3>
        <div class="text-muted small">Atualizacao automatica a cada 10 segundos. Consulta somente leitura.</div>
      </div>
      <span class="badge bg-primary">${escapeHtml(data?.total ?? 0)}</span>
    </div>
    <div class="table-responsive">
      <table class="table table-sm mb-0">
        <thead><tr><th>Computador</th><th>Programa</th><th>PID</th><th>Usuario</th><th>Conectado em</th><th>Estado</th></tr></thead>
        <tbody>
          ${attachments.length ? attachments.map(item => `<tr>
            <td><code>${escapeHtml(machineName(item.remoteAddress))}</code></td>
            <td title="${escapeHtml(item.remoteProcess || '')}">${escapeHtml(programName(item.remoteProcess))}</td>
            <td>${escapeHtml(item.remotePid || '-')}</td>
            <td>${escapeHtml(item.user || '-')}</td>
            <td>${escapeHtml(serverTimeText(item.connectedAt))}${connectedOverDay(item.connectedAt) ? ' <span class="badge bg-warning text-dark">mais de 1 dia</span>' : ''}</td>
            <td><span class="badge bg-${item.state === 'ACTIVE' ? 'success' : 'secondary'}">${escapeHtml(item.state)}</span></td>
          </tr>`).join('') : '<tr><td colspan="6" class="text-muted">Nenhuma conexao de usuario identificada.</td></tr>'}
        </tbody>
      </table>
    </div>
    <div class="card-footer text-muted small">Coletado em ${data?.collectedAt ? new Date(data.collectedAt).toLocaleString() : '-'}. A conexao usada pelo proprio monitor nao entra na contagem.</div>
  </div>`;
}

function stopDatabaseConnectionsPolling() {
  if (activeDatabaseConnectionsTimer) clearInterval(activeDatabaseConnectionsTimer);
  activeDatabaseConnectionsTimer = null;
}

function startDatabaseConnectionsPolling(databaseId, slot) {
  stopDatabaseConnectionsPolling();
  let loading = false;
  const refresh = async () => {
    if (loading || !slot.isConnected) return;
    loading = true;
    try {
      slot.innerHTML = databaseConnectionsPanel(await api(`/api/databases/${databaseId}/connections`));
    } catch (err) {
      slot.innerHTML = databaseConnectionsPanel({ error: err.message });
    } finally {
      loading = false;
    }
  };
  refresh();
  activeDatabaseConnectionsTimer = setInterval(refresh, 10_000);
}

function databaseConnectionHistoryPanel(data) {
  const snapshots = (data?.snapshots || []).map(item => ({
    t: new Date(item.collectedAt).getTime(),
    v: Number(item.totalConnections || 0)
  }));
  const summary = data?.summary || {};
  const sessions = data?.sessions || [];
  const topList = (items, empty) => items?.length
    ? items.map(item => `<div class="d-flex justify-content-between border-bottom py-1"><span class="text-truncate">${escapeHtml(item.value)}</span><strong>${item.count}</strong></div>`).join('')
    : `<div class="text-muted">${empty}</div>`;
  return `
    ${data?.collectionActive === false ? '<div class="alert alert-info">Coleta suspensa: este no nao esta servindo producao.</div>' : ''}
    <div class="row row-cards mb-3">
      <div class="col-sm-6 col-xl-3"><div class="card summary-card"><div class="card-body"><div class="subheader">Pico</div><div class="h2">${summary.maximumConnections ?? 0}</div></div></div></div>
      <div class="col-sm-6 col-xl-3"><div class="card summary-card"><div class="card-body"><div class="subheader">Media</div><div class="h2">${summary.averageConnections ?? 0}</div></div></div></div>
      <div class="col-sm-6 col-xl-3"><div class="card summary-card"><div class="card-body"><div class="subheader">Sessoes observadas</div><div class="h2">${summary.observedSessions ?? 0}</div></div></div></div>
      <div class="col-sm-6 col-xl-3"><div class="card summary-card"><div class="card-body"><div class="subheader">Encerradas</div><div class="h2">${summary.disconnectedSessions ?? 0}</div></div></div></div>
    </div>
    <div class="card mb-3"><div class="card-body">
      <div class="zbx-title">Quantidade de conexoes por horario</div>
      ${lineChart(snapshots)}
      <div class="zbx-subtitle mt-2">Retencao: ${escapeHtml(data?.retentionDays || 30)} dias. Amostras: ${summary.samples ?? 0}.</div>
    </div></div>
    <div class="row row-cards mb-3">
      <div class="col-lg-6"><div class="card h-100"><div class="card-header"><h3 class="card-title">IPs mais frequentes</h3></div><div class="card-body">${topList(data?.topRemoteAddresses, 'Sem dados')}</div></div></div>
      <div class="col-lg-6"><div class="card h-100"><div class="card-header"><h3 class="card-title">Executaveis mais frequentes</h3></div><div class="card-body">${topList(data?.topRemoteProcesses, 'Sem dados')}</div></div></div>
    </div>
    <div class="card"><div class="card-header"><h3 class="card-title">Sessoes do periodo</h3></div><div class="table-responsive">
      <table class="table table-sm mb-0"><thead><tr><th>IP</th><th>Executavel</th><th>Usuario</th><th>Primeira coleta</th><th>Ultima coleta</th><th>Duracao</th><th>Status</th></tr></thead>
      <tbody>${sessions.length ? sessions.map(item => `<tr>
        <td><code>${escapeHtml(item.remoteAddress || 'Nao informado')}</code></td>
        <td>${escapeHtml(item.remoteProcess || 'Nao informado')}</td>
        <td>${escapeHtml(item.user || '-')}</td>
        <td>${item.firstSeenAt ? new Date(item.firstSeenAt).toLocaleString() : '-'}</td>
        <td>${item.lastSeenAt ? new Date(item.lastSeenAt).toLocaleString() : '-'}</td>
        <td>${formatDuration(item.durationSeconds || 0)}</td>
        <td><span class="badge bg-${item.disconnectedAt ? 'secondary' : 'success'}">${item.disconnectedAt ? 'ENCERRADA' : 'ATIVA'}</span></td>
      </tr>`).join('') : '<tr><td colspan="7" class="text-muted">Nenhuma sessao registrada no periodo.</td></tr>'}</tbody></table>
    </div></div>`;
}

function databaseSessionsShell(db) {
  return `<div class="card mb-3">
    <div class="card-header d-flex flex-wrap align-items-center justify-content-between gap-2">
      <div><h3 class="card-title">Sessoes no banco</h3><div class="text-muted small">Monitoramento somente leitura do banco ${escapeHtml(db.alias)}.</div></div>
    </div>
    <div class="card-body">
      <div class="btn-group mb-3" role="group">
        <button class="btn btn-sm btn-primary" data-session-tab="active">Ativas agora</button>
        <button class="btn btn-sm btn-outline-primary" data-session-tab="history">Historico</button>
      </div>
      <div id="databaseSessionsContent"></div>
    </div>
  </div>`;
}

function bindDatabaseSessionsPanel(db, slot) {
  stopDatabaseConnectionsPolling();
  slot.innerHTML = databaseSessionsShell(db);
  const contentSlot = slot.querySelector('#databaseSessionsContent');
  const buttons = Array.from(slot.querySelectorAll('[data-session-tab]'));
  const setTab = tab => {
    buttons.forEach(button => {
      const selected = button.dataset.sessionTab === tab;
      button.classList.toggle('btn-primary', selected);
      button.classList.toggle('btn-outline-primary', !selected);
    });
  };
  const showActive = () => {
    setTab('active');
    startDatabaseConnectionsPolling(db.id, contentSlot);
  };
  const showHistory = async () => {
    stopDatabaseConnectionsPolling();
    setTab('history');
    contentSlot.innerHTML = `<div class="d-flex flex-wrap align-items-end gap-2 mb-3">
      <div class="btn-group" role="group">
        <button class="btn btn-sm btn-primary" data-history-range="day">24h</button>
        <button class="btn btn-sm btn-outline-primary" data-history-range="week">7d</button>
        <button class="btn btn-sm btn-outline-primary" data-history-range="month">30d</button>
      </div>
      <label class="small">De<input type="datetime-local" class="form-control form-control-sm" data-history-from></label>
      <label class="small">Ate<input type="datetime-local" class="form-control form-control-sm" data-history-to></label>
      <button class="btn btn-sm btn-outline-primary" data-history-custom>Consultar</button>
    </div><div id="databaseHistoryResult"><div class="text-muted">Carregando historico...</div></div>`;
    const resultSlot = contentSlot.querySelector('#databaseHistoryResult');
    const loadHistory = async query => {
      resultSlot.innerHTML = '<div class="text-muted">Carregando historico...</div>';
      try {
        resultSlot.innerHTML = databaseConnectionHistoryPanel(await api(`/api/databases/${db.id}/connections/history?${query}`));
      } catch (err) {
        resultSlot.innerHTML = `<div class="alert alert-warning">${escapeHtml(err.message)}</div>`;
      }
    };
    contentSlot.querySelectorAll('[data-history-range]').forEach(button => button.onclick = () => {
      contentSlot.querySelectorAll('[data-history-range]').forEach(item => {
        const selected = item === button;
        item.classList.toggle('btn-primary', selected);
        item.classList.toggle('btn-outline-primary', !selected);
      });
      loadHistory(`range=${encodeURIComponent(button.dataset.historyRange)}`);
    });
    contentSlot.querySelector('[data-history-custom]').onclick = () => {
      const from = contentSlot.querySelector('[data-history-from]').value;
      const to = contentSlot.querySelector('[data-history-to]').value;
      const params = new URLSearchParams();
      if (from) params.set('from', new Date(from).toISOString());
      if (to) params.set('to', new Date(to).toISOString());
      loadHistory(params.toString());
    };
    loadHistory('range=day');
  };
  slot.querySelector('[data-session-tab="active"]').onclick = showActive;
  slot.querySelector('[data-session-tab="history"]').onclick = showHistory;
  showActive();
}

function firebirdServiceCard(info) {
  info = info || {};
  const statusClass = ['running', 'active'].includes(info.status) ? 'success' : info.status === 'exited' || info.status === 'dead' || info.status === 'inactive' ? 'danger' : 'warning';
  const label = info.label || (info.mode === 'host' ? 'Servico Firebird no host' : 'Container Firebird geral');
  const name = info.mode === 'host' ? (info.service || 'firebird') : info.container;
  const warning = info.mode === 'host'
    ? 'Estas acoes sao gerais e afetam o servico Firebird 2.5.9 instalado no host Debian.'
    : 'Estas acoes sao gerais e afetam todos os bancos atendidos por este container Firebird.';
  const actions = currentUser?.role !== 'CONSULTA'
    ? `<div class="btn-list">
        <button class="btn btn-outline-success" data-firebird-action="start">Iniciar</button>
        <button class="btn btn-outline-warning" data-firebird-action="restart">Reiniciar</button>
        <button class="btn btn-outline-danger" data-firebird-action="stop">Parar</button>
      </div>`
    : '<div class="alert alert-info mb-0">Usuario de consulta nao pode iniciar, parar ou reiniciar o Firebird.</div>';
  return `<div class="card mb-3"><div class="card-body">
    <div class="d-flex flex-wrap align-items-start justify-content-between gap-3">
      <div>
        <div class="subheader">${escapeHtml(label)}</div>
        <div class="h2 mb-1"><span class="service-dot bg-${statusClass}"></span>${escapeHtml(name)}</div>
        <div class="text-muted">Status: ${escapeHtml(info.status)}${info.details ? ` - ${escapeHtml(info.details)}` : ''}</div>
      </div>
      ${actions}
    </div>
    <div class="alert alert-warning mt-3 mb-0">${escapeHtml(warning)}</div>
  </div></div>`;
}

function bindFirebirdActions(refresh) {
  document.querySelectorAll('[data-firebird-action]').forEach(btn => btn.onclick = async () => {
    const action = btn.dataset.firebirdAction;
    const labels = { start: 'iniciar', stop: 'parar', restart: 'reiniciar' };
    const ok = await appDialog({
      title: 'Confirmar acao no Firebird',
      message: `Deseja ${labels[action]} o Firebird geral?\n\nIsso afeta todos os bancos.`,
      confirmText: labels[action][0].toUpperCase() + labels[action].slice(1),
      cancelText: 'Cancelar',
      variant: action === 'stop' ? 'danger' : 'warning'
    });
    if (!ok) return;
    btn.disabled = true;
    const originalText = btn.textContent;
    btn.textContent = 'Executando...';
    try {
      await api(`/api/services/firebird/${action}`, { method: 'POST' });
      setTimeout(refresh, 900);
    } catch (err) {
      await appAlert('Falha na acao do Firebird', err.message, 'danger');
      btn.disabled = false;
      btn.textContent = originalText;
    }
  });
}

async function loadDatabaseContext() {
  const [dbsResult, diagnosticResult, firebirdResult, haResult, alertsResult] = await Promise.allSettled([
    api('/api/databases'),
    api('/api/preflight'),
    api('/api/services/firebird'),
    api('/api/ha/status'),
    api('/api/alerts?status=active')
  ]);
  const value = (result, fallback) => result.status === 'fulfilled' ? result.value : fallback;
  const failure = (label, result) => result.status === 'rejected' ? `${label}: ${result.reason?.message || 'falha na API'}` : '';
  const dbs = value(dbsResult, []);
  const haStatus = value(haResult, null);
  const alertList = value(alertsResult, []);
  return {
    dbs: Array.isArray(dbs) ? dbs : [],
    dbsFailed: dbsResult.status === 'rejected',
    diagnosticById: new Map((value(diagnosticResult, {}).databases || []).map(item => [item.id, item])),
    firebirdInfo: value(firebirdResult, { mode: 'host', service: 'firebird', status: 'unknown', details: firebirdResult.reason?.message || 'Status indisponivel', logs: '', label: 'Servico Firebird' }),
    haStatus,
    alerts: Array.isArray(alertList) ? alertList : [],
    servesBackups: !['standby', 'recovery'].includes(String(haStatus?.nodeRole || '').toLowerCase()),
    warnings: [failure('Bancos', dbsResult), failure('Diagnostico', diagnosticResult), failure('Servico Firebird', firebirdResult)].filter(Boolean)
  };
}

function databaseVerdictFor(db, context) {
  return databaseVerdict(db, context.diagnosticById.get(db.id), { alerts: context.alerts, servesBackups: context.servesBackups });
}

function fileSizeText(diagnostic) {
  const size = finiteNumber(diagnostic?.fileSizeBytes);
  return size === null ? 'Sem leitura' : formatBytes(size);
}

async function databases() {
  currentDatabasePage = null;
  content.innerHTML = '<div class="page-header"><h2 class="page-title">Bancos</h2></div><div class="text-muted">Carregando bancos e status do Firebird...</div>';
  const context = await loadDatabaseContext();
  if ((location.hash || '').split('?')[0] !== '#databases') return; // Saiu da tela enquanto carregava.
  const { dbs, diagnosticById, warnings } = context;
  const hasProductionDatabase = dbs.some(db => db.isPrimary || db.type === 'PRODUCAO');
  content.innerHTML = `
    <div class="page-header d-flex flex-row align-items-center justify-content-between"><h2 class="page-title">Bancos</h2>
      <button id="btnToggleCreateDb" class="btn btn-outline-primary" type="button" aria-expanded="false">Criar banco</button></div>
    ${warnings.length ? `<div class="alert alert-warning mb-3">${escapeHtml(warnings.join(' | '))}</div>` : ''}
    <div id="createDatabaseCard" class="card mb-3 ${dbs.length || context.dbsFailed ? 'hidden' : ''}"><div class="card-body">
      <h3>Criar banco</h3>
      <div class="row g-2">
        <div class="col-md"><input id="dbName" class="form-control" placeholder="Nome do cliente" aria-label="Nome do cliente"></div>
        <div class="col-md"><input id="dbAlias" class="form-control" placeholder="erp_tronsoft" aria-label="Alias" value="${hasProductionDatabase ? '' : 'ERP_TRONSOFT'}" ${hasProductionDatabase ? '' : 'readonly'}></div>
        <div class="col-md"><select id="dbType" class="form-select" aria-label="Tipo"><option value="PRODUCAO">Producao</option><option value="LEGADO_CONSULTA">Legado/Consulta</option><option value="HOMOLOGACAO">Homologacao</option></select></div>
        <div class="col-auto"><button id="btnAddDb" class="btn btn-primary">Criar</button></div>
        <div class="col-12"><div class="form-text">O primeiro banco de producao usa obrigatoriamente o alias erp_tronsoft.</div></div>
        <div class="col-12"><div id="dbError" class="text-danger small mt-2"></div></div>
      </div>
    </div></div>
    <div class="card mb-3"><div class="table-responsive"><table class="table table-vcenter table-hover database-list mb-0">
      <thead><tr><th>Banco</th><th>Situacao</th><th>Tamanho</th><th>Gap</th><th>Ultimo backup</th><th>Operacao</th></tr></thead>
      <tbody>${dbs.length ? dbs.map(db => {
        const diagnostic = diagnosticById.get(db.id);
        const verdict = databaseVerdictFor(db, context);
        const gap = gapReading(diagnostic?.transactionHealth, diagnostic?.transactionGap);
        const backup = backupReading(db);
        const tone = level => ['warning', 'critical'].includes(level) ? `text-${levelColor(level)} fw-bold` : '';
        return `<tr data-open-database="${escapeHtml(databaseHref(db.id))}">
          <td><a href="${escapeHtml(databaseHref(db.id))}" class="fw-bold">${escapeHtml(db.name)}</a><div class="text-muted small">${escapeHtml(db.alias)} ${badge(db.type)}</div></td>
          <td><span class="status-dot bg-${verdict.color}"></span>${escapeHtml(verdict.label)}${verdict.reasons[0] ? `<div class="text-muted small">${escapeHtml(verdict.reasons[0].text)}${verdict.reasons.length > 1 ? ` e mais ${verdict.reasons.length - 1}` : ''}</div>` : ''}</td>
          <td>${fileSizeText(diagnostic)}</td>
          <td class="${tone(gap.level)}">${integerText(gap.gap)}</td>
          <td class="${context.servesBackups ? tone(backup.level) : ''}">${db.lastBackupAt ? escapeHtml(formatDateTime(db.lastBackupAt)) : 'Nenhum'}${db.backupEnabled ? '' : '<div class="text-muted small">Automatico desligado</div>'}</td>
          <td>${operationBadge(db)}</td>
        </tr>`;
      }).join('') : `<tr><td colspan="6" class="text-muted">${context.dbsFailed ? 'Nao foi possivel carregar os bancos.' : 'Nenhum banco cadastrado.'}</td></tr>`}</tbody>
    </table></div></div>
    ${firebirdServiceCard(context.firebirdInfo)}`;

  document.querySelectorAll('[data-open-database]').forEach(row => row.onclick = event => {
    if (!event.target.closest('a')) location.hash = row.dataset.openDatabase;
  });
  btnToggleCreateDb.onclick = () => {
    const hidden = createDatabaseCard.classList.toggle('hidden');
    btnToggleCreateDb.setAttribute('aria-expanded', String(!hidden));
    if (!hidden) dbName.focus();
  };
  const syncAliasLock = () => {
    const firstProduction = !hasProductionDatabase && dbType.value === 'PRODUCAO';
    dbAlias.readOnly = firstProduction;
    if (firstProduction) {
      dbAlias.value = 'ERP_TRONSOFT';
    } else if (dbAlias.value === 'ERP_TRONSOFT') {
      dbAlias.value = '';
    }
  };
  dbType.onchange = syncAliasLock;
  syncAliasLock();

  btnAddDb.onclick = async () => {
    try {
      dbError.textContent = '';
      const isProduction = dbType.value === 'PRODUCAO';
      const isPrimary = isProduction && !hasProductionDatabase;
      const alias = !hasProductionDatabase && isProduction ? 'ERP_TRONSOFT' : dbAlias.value;
      await api('/api/databases', { method:'POST', body: JSON.stringify({ name: dbName.value, alias, type: dbType.value, isPrimary, accessMode: dbType.value === 'LEGADO_CONSULTA' ? 'READ_ONLY':'READ_WRITE', backupEnabled: isProduction }) });
      databases();
    } catch (err) {
      dbError.textContent = err.message;
    }
  };
  bindFirebirdActions(databases);
}

function databaseSummaryPanel(db, context) {
  const diagnostic = context.diagnosticById.get(db.id);
  const verdict = databaseVerdictFor(db, context);
  const gap = gapReading(diagnostic?.transactionHealth, diagnostic?.transactionGap);
  const backup = backupReading(db);
  const path = diagnostic?.path || db.filePath;
  const usingStandbyPath = diagnostic?.pathRole === 'standby_read_only' || path !== db.filePath;
  const stat = (label, value, detail, tab) => `<div class="col-sm-6 col-xl-3"><a class="card summary-card text-reset text-decoration-none" href="${escapeHtml(databaseHref(db.id, tab))}"><div class="card-body">
    <div class="subheader">${label}</div><div class="h2 mb-1">${value}</div><div class="text-muted small">${detail}</div></div></a></div>`;
  const field = (label, value) => `<div class="col-md-4"><div class="subheader">${label}</div><div class="text-break">${value}</div></div>`;
  return `
    ${verdict.reasons.length ? `<div class="card mb-3"><div class="card-header"><h3 class="card-title">Precisa de atencao</h3></div><div class="list-group list-group-flush">
      ${verdict.reasons.map(item => `<a class="list-group-item list-group-item-action" href="${escapeHtml(databaseHref(db.id, item.tab))}"><span class="status-dot bg-${levelColor(item.level)}"></span>${escapeHtml(item.text)}</a>`).join('')}
    </div></div>` : '<div class="alert alert-success mb-3">O banco responde, o gap esta normal e o backup esta em dia.</div>'}
    ${diagnostic?.error ? `<div class="alert alert-danger mb-3">${escapeHtml(diagnostic.error)}</div>` : ''}
    ${usingStandbyPath ? `<div class="alert alert-info mb-3">Este standby esta exibindo os dados do arquivo restaurado em <code>${escapeHtml(path)}</code>. O arquivo de producao <code>${escapeHtml(db.filePath)}</code> so sera substituido na promocao.</div>` : ''}
    <div class="row row-cards mb-3">
      ${stat('Tamanho', fileSizeText(diagnostic), `Versao do banco ${escapeHtml(diagnostic?.version || 'sem leitura')}`, 'summary')}
      ${stat('Gap de transacoes', integerText(gap.gap), 'Ver quem segura', 'transactions')}
      ${stat('Ultimo backup', db.lastBackupAt ? escapeHtml(formatDateTime(db.lastBackupAt)) : 'Nenhum', context.servesBackups ? escapeHtml(backup.text) : 'Feito no servidor principal', 'backups')}
      ${stat('Operacao', operationBadge(db), db.operationStartedAt ? `Desde ${escapeHtml(formatDateTime(db.operationStartedAt))}` : 'Nenhuma em andamento', 'maintenance')}
    </div>
    <div class="card mb-3"><div class="card-header"><h3 class="card-title">Cadastro</h3></div><div class="card-body"><div class="row g-3">
      ${field('Empresa', escapeHtml(diagnostic?.licensedUnit || 'Sem leitura'))}
      ${field('Alias', escapeHtml(db.alias))}
      ${field('Tipo', `${badge(db.type)}${db.isPrimary ? ' Banco de producao' : ''}`)}
      ${field('Arquivo', `<code>${escapeHtml(path)}</code>`)}
      ${db.standbyPath ? field('Arquivo no standby', `<code>${escapeHtml(db.standbyPath)}</code>`) : ''}
      ${db.standbyStatus && db.standbyStatus !== 'DISABLED' ? field('Situacao do standby', escapeHtml(db.standbyStatus)) : ''}
      ${field('Ultima validacao', db.lastCheckAt ? escapeHtml(formatDateTime(db.lastCheckAt)) : 'Nunca')}
    </div></div></div>
    <button class="btn btn-outline-secondary mb-3" data-detail-connection="${escapeHtml(db.id)}">Dados de conexao</button>
    <div id="detailConnectionSlot"></div>`;
}

function databaseBackupsPanel(db, context) {
  const backup = backupReading(db);
  const next = db.backupEnabled && context.servesBackups && backup.nextAt ? new Date(Math.max(backup.nextAt, Date.now())) : null;
  return `
    <div class="card mb-3"><div class="card-header"><h3 class="card-title">Backup automatico</h3></div><div class="card-body">
      <p class="${backup.level === 'warning' && context.servesBackups ? 'text-warning fw-bold' : 'text-muted'}">${context.servesBackups ? escapeHtml(backup.text) : 'O backup e feito no servidor principal.'}${next ? `. Proximo previsto: ${escapeHtml(formatDateTime(next))}` : ''}</p>
      <div class="d-flex flex-wrap align-items-end gap-3">
        <label class="form-check mb-2"><input class="form-check-input" type="checkbox" data-backup-enabled ${db.backupEnabled ? 'checked' : ''}><span class="form-check-label">Ligado</span></label>
        <label class="small text-muted">Frequencia<div class="input-group"><input class="form-control" type="number" min="1" max="10080" data-backup-frequency value="${escapeHtml(db.backupFrequencyMinutes || 30)}"><span class="input-group-text">min</span></div></label>
        <label class="small text-muted">Guardar no servidor<div class="input-group"><input class="form-control" type="number" min="1" max="365" data-backup-retention value="${escapeHtml(db.retentionDays || 30)}"><span class="input-group-text">dias</span></div></label>
        <button class="btn btn-primary" data-save-backup>Salvar</button>
        <button class="btn btn-outline-success" data-detail-backup="${escapeHtml(db.id)}" title="Gera backup e disponibiliza para download, sem restaurar o banco.">Fazer backup agora</button>
      </div>
      <div class="text-danger small mt-2" data-backup-error></div>
    </div></div>
    <div class="card mb-3"><div class="card-header"><h3 class="card-title">Ultimos backups</h3></div><div id="databaseBackupList"><div class="card-body text-muted">Carregando...</div></div></div>`;
}

function databaseBackupRows(jobs) {
  const status = { SUCCESS: ['success', 'Concluido'], FAILED: ['danger', 'Falhou'], RUNNING: ['primary', 'Em andamento'], PENDING: ['secondary', 'Na fila'] };
  if (!jobs.length) return '<div class="card-body text-muted">Nenhum backup registrado para este banco.</div>';
  return `<div class="table-responsive"><table class="table table-vcenter mb-0"><thead><tr><th>Data</th><th>Situacao</th><th>Duracao</th><th>Tamanho</th><th>Arquivo</th></tr></thead><tbody>${jobs.slice(0, 20).map(job => {
    const [color, label] = status[job.status] || ['secondary', job.status];
    const seconds = job.startedAt && job.finishedAt ? (new Date(job.finishedAt) - new Date(job.startedAt)) / 1000 : null;
    return `<tr><td>${escapeHtml(formatDateTime(job.createdAt))}</td>
      <td><span class="badge bg-${color}">${escapeHtml(label)}</span>${job.errorMessage ? `<div class="text-danger small text-break">${escapeHtml(job.errorMessage)}</div>` : ''}</td>
      <td>${escapeHtml(ageText(seconds))}</td><td>${job.backupSize ? formatBytes(job.backupSize) : '-'}</td>
      <td class="text-break small">${job.status === 'SUCCESS' && job.backupPath ? `<a href="${escapeHtml(apiUrl(`/api/backups/${job.id}/download`))}">${escapeHtml(programName(job.backupPath))}</a>` : escapeHtml(job.backupPath ? programName(job.backupPath) : '-')}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}

function databaseMaintenancePanel(db, context) {
  const id = escapeHtml(db.id);
  const action = (title, text, button) => `<div class="list-group-item d-flex flex-wrap align-items-center justify-content-between gap-3"><div class="database-action-text"><div class="fw-bold">${title}</div><div class="text-muted small">${text}</div></div>${button}</div>`;
  return `
    ${haOperationWarning(context.haStatus)}
    <div class="card mb-3"><div class="card-header"><h3 class="card-title">Verificar e liberar</h3></div><div class="list-group list-group-flush">
      ${action('Validar banco', 'Le o cabecalho do banco e confere os indices. Nao interrompe o uso.', `<button class="btn btn-outline-primary" data-detail-validate="${id}">Validar</button>`)}
      ${action('Liberar banco bloqueado', 'Use quando o sistema nao conecta ou aceita um usuario so, porque o banco ficou em modo manutencao (gfix -online).', `<button class="btn btn-outline-primary" data-detail-online="${id}">Liberar</button>`)}
      ${db.isPrimary ? '' : action('Tornar este o banco de producao', 'O banco de producao atual passa a ser legado, somente leitura.', `<button class="btn btn-outline-warning" data-detail-primary="${id}">Tornar producao</button>`)}
    </div></div>
    <div class="card border-danger mb-3"><div class="card-header"><div><h3 class="card-title text-danger">Acoes que param o banco</h3><div class="text-muted small">Ninguem consegue usar o sistema enquanto elas rodam. Faca com a casa fechada.</div></div></div><div class="list-group list-group-flush">
      ${action('Manutencao automatica', 'Gera backup, restaura em area temporaria, valida e troca o banco pelo restaurado.', `<button class="btn btn-outline-danger" data-detail-maintenance="${id}">Manutencao automatica</button>`)}
      ${action('Desativar indices', 'Troca o banco por uma copia sem indices. Deixa o sistema lento; so para investigacao.', `<button class="btn btn-outline-danger" data-detail-disable-indexes="${id}">Desativar indices</button>`)}
    </div></div>`;
}

async function connectedNowText(db) {
  try {
    const data = await api(`/api/databases/${db.id}/connections`);
    const list = data.attachments || [];
    if (!list.length) return 'Nenhum programa conectado na ultima leitura.';
    return `Conectados na ultima leitura (${list.length}):\n${list.slice(0, 8).map(item => `- ${programName(item.remoteProcess)} em ${machineName(item.remoteAddress)}`).join('\n')}${list.length > 8 ? `\n- e mais ${list.length - 8}` : ''}`;
  } catch {
    return 'Nao foi possivel ler quem esta conectado agora.';
  }
}

function bindDatabaseActions(root, db, operationSlot, refresh) {
  root.querySelectorAll('[data-detail-connection]').forEach(btn => btn.onclick = async () => {
    const slot = root.querySelector('#detailConnectionSlot');
    if (slot.innerHTML) { slot.innerHTML = ''; return; }
    try {
      slot.innerHTML = connectionPanel(await api(`/api/databases/${db.id}/connection`));
    } catch (err) {
      slot.innerHTML = `<div class="alert alert-warning">${escapeHtml(err.message)}</div>`;
    }
    slot.querySelectorAll('[data-copy]').forEach(copy => copy.onclick = async () => {
      await navigator.clipboard.writeText(copy.dataset.copy);
      copy.textContent = 'Copiado';
      setTimeout(() => { copy.textContent = 'Copiar'; }, 1200);
    });
  });
  root.querySelectorAll('[data-save-backup]').forEach(btn => btn.onclick = async () => {
    const error = root.querySelector('[data-backup-error]');
    error.textContent = '';
    btn.disabled = true;
    try {
      await api(`/api/databases/${db.id}/backup-settings`, { method: 'PATCH', body: JSON.stringify({
        backupEnabled: root.querySelector('[data-backup-enabled]').checked,
        backupFrequencyMinutes: Number(root.querySelector('[data-backup-frequency]').value || 30),
        retentionDays: Number(root.querySelector('[data-backup-retention]').value || 30)
      }) });
      btn.textContent = 'Salvo';
      setTimeout(refresh, 600);
    } catch (err) {
      error.textContent = err.message;
      btn.disabled = false;
    }
  });
  root.querySelectorAll('[data-detail-primary]').forEach(btn => btn.onclick = async () => {
    const ok = await appDialog({
      title: 'Tornar banco de producao',
      message: `${db.name} (${db.alias}) passa a ser o banco de producao.\n\nO banco de producao atual passa a ser legado, somente leitura. O backup automatico sera ligado neste banco.`,
      confirmText: 'Tornar producao',
      variant: 'danger',
      requireText: db.alias
    });
    if (!ok) return;
    try {
      btn.disabled = true;
      await api(`/api/databases/${db.id}/mark-primary`, { method: 'POST' });
      refresh();
    } catch (err) {
      await appAlert('Nao foi possivel trocar o banco de producao', err.message, 'danger');
      btn.disabled = false;
    }
  });
  root.querySelectorAll('[data-detail-validate]').forEach(btn => btn.onclick = async () => {
    try {
      btn.disabled = true;
      btn.textContent = 'Validando...';
      const out = await api(`/api/databases/${btn.dataset.detailValidate}/validate`, { method:'POST' });
      const health = out.indexHealth;
      const indexLine = health
        ? `\nIndices totais: ${health.activeIndexes}/${health.totalIndexes} ativos, ${health.inactiveIndexes} inativos.\nIndices comuns: ${health.activeUserIndexes ?? '-'}/${health.userIndexes ?? '-'} ativos.`
        : '';
      const transactionHealth = health?.transactionHealth || health;
      const transactionLine = transactionHealth
        ? `\nTransacoes: OIT ${formatInteger(transactionHealth.oldestTransaction)}, OAT ${formatInteger(transactionHealth.oldestActive)}, OST ${formatInteger(transactionHealth.oldestSnapshot)}, Next ${formatInteger(transactionHealth.nextTransaction)}, Sweep ${formatInteger(transactionHealth.sweepInterval)}.`
        : '';
      const sizeLine = health?.sizeDropPercent
        ? `\nQueda de tamanho: ${health.sizeDropPercent}% em relacao ao maior tamanho recente.`
        : '';
      await appAlert('Validacao concluida', `gstat -h executado e alerta de indices reavaliado.${indexLine}${transactionLine}${sizeLine}`, health?.severity === 'CRITICAL' ? 'warning' : 'success');
      refresh();
    } catch (err) {
      await appAlert('Falha na validacao', err.message, 'danger');
      btn.disabled = false;
      btn.textContent = 'Validar';
    }
  });
  root.querySelectorAll('[data-detail-online]').forEach(btn => btn.onclick = async () => {
    const ok = await appDialog({
      title: 'Liberar banco bloqueado',
      message: `Isso vai executar gfix -online no banco ${db.name} (${db.alias}).\n\nUse quando o ERP conecta, mas o banco ficou em modo shutdown/maintenance ou limitado a uma conexao ativa.`,
      confirmText: 'Executar',
      cancelText: 'Cancelar',
      variant: 'warning'
    });
    if (!ok) return;
    try {
      btn.disabled = true;
      btn.textContent = 'Executando...';
      const out = await api(`/api/databases/${btn.dataset.detailOnline}/online`, { method: 'POST' });
      await appAlert('Banco colocado online', `gfix -online executado.\nLog: ${out.logPath}`, 'success');
      refresh();
    } catch (err) {
      await appAlert('Falha no gfix -online', `${err.message}\nLog: ${err.payload?.logPath || 'Nao informado'}`, 'danger');
      btn.disabled = false;
      btn.textContent = 'Liberar';
    }
  });
  root.querySelectorAll('[data-detail-backup]').forEach(btn => btn.onclick = async () => {
    const token = operationToken();
    const logPath = logPathFor('backup', db.alias, token);
    const verbose = renderVerboseBox(operationSlot, 'Backup em andamento...', logPath);
    const stopPolling = startLogPolling(logPath, verbose);
    try {
      btn.disabled = true;
      btn.textContent = 'Backup...';
      const out = await api(`/api/backups/${btn.dataset.detailBackup}/run`, { method:'POST', body: JSON.stringify({ logToken: token }) });
      stopPolling();
      await finishVerbose(logPath, verbose, `Backup concluido.\n${JSON.stringify(out, null, 2)}`);
      const downloadUrl = out?.id ? apiUrl(`/api/backups/${out.id}/download`) : '';
      if (downloadUrl) {
        operationSlot.insertAdjacentHTML('afterbegin', `
          <div class="alert alert-success mt-3 d-flex align-items-center justify-content-between gap-3 flex-wrap">
            <div><strong>Backup gerado.</strong><br><span class="small">Arquivo: ${escapeHtml(out.backupPath || '')} - ${formatBytes(out.backupSize || 0)}</span></div>
            <a class="btn btn-sm btn-success" href="${downloadUrl}">Download do backup</a>
          </div>`);
      }
      setTimeout(() => { refresh(); }, 1200);
    } catch (err) {
      stopPolling();
      await finishVerbose(logPath, verbose, `Erro no backup: ${err.message}`, 'danger');
      btn.disabled = false;
      btn.textContent = 'Fazer backup agora';
    }
  });
  root.querySelectorAll('[data-detail-maintenance]').forEach(btn => btn.onclick = async () => {
    const connected = await connectedNowText(db);
    const ok = await appDialog({
      title: 'Confirmar manutencao automatica',
      message: 'A manutencao automatica vai colocar o banco em modo manutencao, criar copia de seguranca, gerar GBK, restaurar e substituir o arquivo original pelo restaurado validado.\n\nEm HA primary, suspenda o failover no standby pelo TronSoftOS antes de continuar.\n\nExecute com usuarios fora do sistema. Deseja continuar?' + `\n\n${connected}`,
      requireText: db.alias,
      confirmText: 'Executar manutencao',
      cancelText: 'Cancelar',
      variant: 'danger'
    });
    if (!ok) return;
    const token = operationToken();
    const logPath = logPathFor('maintenance', db.alias, token);
    const verbose = renderVerboseBox(operationSlot, 'Manutencao automatica em andamento...', logPath);
    const stopPolling = startLogPolling(logPath, verbose);
    try {
      btn.disabled = true;
      btn.textContent = 'Manutencao...';
      const out = await api(`/api/databases/${btn.dataset.detailMaintenance}/auto-maintenance`, { method: 'POST', body: JSON.stringify({ logToken: token }) });
      stopPolling();
      await finishVerbose(logPath, verbose, `Manutencao concluida.\nTamanho antes: ${formatBytes(out.databaseSizeBefore)}\nTamanho depois: ${formatBytes(out.databaseSizeAfter)}\nBackup: ${out.backupPath}\nCopia anterior: ${out.safetyCopyPath}`);
      await appAlert('Manutencao concluida', `Tamanho antes: ${formatBytes(out.databaseSizeBefore)}\nTamanho depois: ${formatBytes(out.databaseSizeAfter)}\nBackup: ${out.backupPath}\nCopia anterior: ${out.safetyCopyPath}\nLog: ${out.logPath}`, 'success');
      refresh();
    } catch (err) {
      stopPolling();
      await finishVerbose(logPath, verbose, `Erro na manutencao: ${err.message}`, 'danger');
      await appAlert('Falha na manutencao', `${err.message}\nLog: ${err.payload?.logPath || 'Nao informado'}\nCopia anterior: ${err.payload?.safetyCopyPath || 'Nao informada'}`, 'danger');
      btn.disabled = false;
      btn.textContent = 'Manutencao automatica';
    }
  });
  root.querySelectorAll('[data-detail-disable-indexes]').forEach(btn => btn.onclick = async () => {
    const connected = await connectedNowText(db);
    const ok = await appDialog({
      title: 'Desativar indices do Firebird',
      message: `Isso vai colocar o banco ${db.name} (${db.alias}) em manutencao, criar copia fisica de seguranca, desativar indices, gerar GBK, restaurar em um novo FDB com indices inativos e substituir o arquivo original pelo restaurado validado.\n\nUse apenas para manutencao/teste investigativo, com usuarios fora do sistema. O banco pode ficar muito lento ate os indices serem recriados.\n\nDeseja continuar?` + `\n\n${connected}`,
      requireText: db.alias,
      confirmText: 'Executar fluxo',
      cancelText: 'Cancelar',
      variant: 'danger'
    });
    if (!ok) return;
    const token = operationToken();
    const logPath = logPathFor('disable_indexes', db.alias, token);
    const verbose = renderVerboseBox(operationSlot, 'Fluxo de banco sem indices em andamento...', logPath);
    const stopPolling = startLogPolling(logPath, verbose);
    try {
      btn.disabled = true;
      btn.textContent = 'Manutencao...';
      const out = await api(`/api/databases/${btn.dataset.detailDisableIndexes}/disable-indexes`, { method: 'POST', body: JSON.stringify({ confirmed: true, logToken: token }) });
      stopPolling();
      const health = out.indexHealth;
      await finishVerbose(logPath, verbose, `Fluxo concluido.\nIndices desativados: ${out.disabledIndexes}\nTamanho antes: ${formatBytes(out.databaseSizeBefore)}\nTamanho depois: ${formatBytes(out.databaseSizeAfter)}\nBackup: ${out.backupPath}\nCopia anterior: ${out.safetyCopyPath}`, 'success');
      await appAlert('Banco restaurado sem indices ativos', `Indices desativados nesta execucao: ${out.disabledIndexes}\nIndices comuns ativos agora: ${health?.activeUserIndexes ?? '-'} de ${health?.userIndexes ?? '-'}\nIndices totais ativos agora: ${health?.activeIndexes ?? '-'} de ${health?.totalIndexes ?? '-'}\nTamanho antes: ${formatBytes(out.databaseSizeBefore)}\nTamanho depois: ${formatBytes(out.databaseSizeAfter)}\nBackup: ${out.backupPath}\nCopia anterior: ${out.safetyCopyPath}\nLog: ${out.logPath}`, 'warning');
      refresh();
    } catch (err) {
      stopPolling();
      await finishVerbose(logPath, verbose, `Erro no fluxo sem indices: ${err.message}`, 'danger');
      await appAlert('Falha ao executar fluxo sem indices', `${err.message}\nLog: ${err.payload?.logPath || 'Nao informado'}\nCopia anterior: ${err.payload?.safetyCopyPath || 'Nao informada'}`, 'danger');
      btn.disabled = false;
      btn.textContent = 'Desativar indices';
    }
  });
}

async function databasePage(id, tab) {
  const page = { id, tab };
  currentDatabasePage = page;
  content.innerHTML = '<div class="page-header"><h2 class="page-title">Banco</h2></div><div class="text-muted">Carregando...</div>';
  let context = await loadDatabaseContext();
  if (currentDatabasePage !== page) return;
  let db = context.dbs.find(item => item.id === id);
  if (!db) {
    currentDatabasePage = null;
    content.innerHTML = `<div class="page-header"><h2 class="page-title">Banco</h2></div><div class="alert alert-warning">${context.dbsFailed ? 'Nao foi possivel carregar os bancos.' : 'Este banco nao esta mais cadastrado.'}</div><a href="#databases">Voltar para os bancos</a>`;
    return;
  }
  content.innerHTML = `
    <div class="database-header">
      <a href="#databases" class="small">&larr; Todos os bancos</a>
      <div class="d-flex flex-wrap align-items-center gap-3 mt-1" id="databaseHeading"></div>
      <ul class="nav nav-tabs mt-3" role="tablist">${databaseTabs.map(([key, label]) => `<li class="nav-item" role="presentation"><a class="nav-link" role="tab" data-database-tab="${key}" href="${escapeHtml(databaseHref(id, key))}">${label}</a></li>`).join('')}</ul>
    </div>
    <div id="databaseOperationSlot"></div>
    ${databaseTabs.map(([key]) => `<div role="tabpanel" data-database-panel="${key}" class="hidden mt-3"></div>`).join('')}`;
  const panel = key => content.querySelector(`[data-database-panel="${key}"]`);
  const alive = () => currentDatabasePage === page;

  const render = () => {
    const verdict = databaseVerdictFor(db, context);
    databaseHeading.innerHTML = `
      <h2 class="page-title mb-0">${escapeHtml(db.name)}</h2>
      <span class="badge bg-${verdict.color}">${escapeHtml(verdict.label)}</span>
      ${db.operationStatus === 'RUNNING' ? operationBadge(db) : ''}
      ${context.dbs.length > 1 ? `<select id="databaseSwitch" class="form-select form-select-sm w-auto ms-auto" aria-label="Trocar de banco">${context.dbs.map(item => `<option value="${escapeHtml(item.id)}" ${item.id === id ? 'selected' : ''}>${escapeHtml(item.name)} (${escapeHtml(item.alias)})</option>`).join('')}</select>` : ''}`;
    const picker = document.getElementById('databaseSwitch');
    if (picker) picker.onchange = () => { location.hash = databaseHref(picker.value, page.tab); };
    panel('summary').innerHTML = databaseSummaryPanel(db, context);
    panel('backups').innerHTML = databaseBackupsPanel(db, context);
    panel('maintenance').innerHTML = databaseMaintenancePanel(db, context);
    bindDatabaseActions(content, db, databaseOperationSlot, refresh);
  };

  const refresh = async () => {
    const next = await loadDatabaseContext();
    if (!alive()) return;
    const updated = next.dbs.find(item => item.id === id);
    if (!updated) return;
    context = next;
    db = updated;
    render();
    if (page.tab === 'backups') loadBackups();
  };

  const loadBackups = async () => {
    const slot = document.getElementById('databaseBackupList');
    try {
      const jobs = await api(`/api/backups?databaseId=${encodeURIComponent(id)}`);
      if (slot?.isConnected) slot.innerHTML = databaseBackupRows(jobs);
    } catch (err) {
      if (slot?.isConnected) slot.innerHTML = `<div class="card-body text-danger">${escapeHtml(err.message)}</div>`;
    }
  };

  const loadTransactions = () => {
    const slot = panel('transactions');
    if (!slot.innerHTML) slot.innerHTML = '<div class="text-muted">Consultando o Firebird...</div>';
    pollDatabasePanel(slot, 30_000, async () => {
      const data = await api(`/api/databases/${id}/transactions`);
      const open = slot.querySelector('details')?.open;
      const html = `${transactionsPanel(data)}<div class="text-muted small mb-3">Lido em ${escapeHtml(formatDateTime(data.collectedAt))}. Atualiza a cada 30 segundos.</div>`;
      return () => {
        slot.innerHTML = html;
        if (open) slot.querySelector('details').open = true;
      };
    });
  };

  page.showTab = key => {
    stopDatabaseConnectionsPolling();
    page.tab = key;
    content.querySelectorAll('[data-database-tab]').forEach(link => {
      const selected = link.dataset.databaseTab === key;
      link.classList.toggle('active', selected);
      link.setAttribute('aria-selected', String(selected));
    });
    content.querySelectorAll('[data-database-panel]').forEach(item => item.classList.toggle('hidden', item.dataset.databasePanel !== key));
    if (key === 'transactions') loadTransactions();
    if (key === 'sessions') bindDatabaseSessionsPanel(db, panel('sessions'));
    if (key === 'backups') loadBackups();
  };

  render();
  page.showTab(page.tab);
}

function pollDatabasePanel(slot, interval, load) {
  let loading = false;
  const refresh = async () => {
    if (loading || !slot.isConnected) return;
    loading = true;
    try {
      const apply = await load();
      if (slot.isConnected) apply();
    } catch (err) {
      if (slot.isConnected) slot.innerHTML = `<div class="alert alert-warning">Nao foi possivel ler agora: ${escapeHtml(err.message)}</div>`;
    } finally {
      loading = false;
    }
  };
  refresh();
  activeDatabaseConnectionsTimer = setInterval(refresh, interval);
}

async function uploads() {
  const [dbs, serverUploads] = await Promise.all([api('/api/databases'), api('/api/uploads')]);
  content.innerHTML = `<div class="page-header"><h2 class="page-title">Migracao GBK / FBK</h2></div>
    <div class="card mb-3"><div class="card-body">
      <h3>Enviar arquivo pelo navegador</h3>
      <div class="row g-3">
        <div class="col-md-4">
          <label class="form-label">Banco escolhido</label>
          <select id="restoreDb" class="form-select">${dbs.map(d => `<option value="${d.id}" data-alias="${escapeHtml(d.alias)}">${escapeHtml(d.name)} (${escapeHtml(d.alias)})</option>`).join('')}</select>
        </div>
        <div class="col-md-8">
          <label class="form-label">Arquivo .GBK/.FBK</label>
          <input id="gbkFile" type="file" class="form-control" accept=".gbk,.fbk,.gz">
        </div>
      </div>
      <div class="progress mt-3 hidden" id="uploadProgressWrap">
        <div id="uploadProgress" class="progress-bar" style="width:0%">0%</div>
      </div>
      <div class="btn-list mt-3">
        <button id="btnGbk" class="btn btn-danger">Enviar e substituir banco escolhido</button>
        <button id="btnCancelUpload" class="btn btn-outline-secondary hidden" type="button">Cancelar upload</button>
      </div>
      <div id="gbkOut" class="mt-3"></div>
    </div></div>
    <div class="card"><div class="card-body">
      <h3>Usar arquivo ja copiado no servidor</h3>
      <div class="text-muted small mb-3">Copie o arquivo para /opt/tronfire-storage/firebird/uploads e use esta opcao para evitar upload pelo navegador.</div>
      <div class="row g-3">
        <div class="col-md-4">
          <label class="form-label">Banco escolhido</label>
          <select id="serverRestoreDb" class="form-select">${dbs.map(d => `<option value="${d.id}" data-alias="${escapeHtml(d.alias)}">${escapeHtml(d.name)} (${escapeHtml(d.alias)})</option>`).join('')}</select>
        </div>
        <div class="col-md-8">
          <label class="form-label">Arquivo no servidor</label>
          <select id="serverUploadPath" class="form-select">${serverUploads.length ? serverUploads.map(file => `<option value="${escapeHtml(file.path)}">${escapeHtml(file.name)} - ${formatBytes(file.size)} - ${new Date(file.modifiedAt).toLocaleString()}</option>`).join('') : '<option value="">Nenhum arquivo encontrado em /firebird/uploads</option>'}</select>
        </div>
      </div>
      <button id="btnServerRestore" class="btn btn-warning mt-3" ${serverUploads.length ? '' : 'disabled'}>Restaurar arquivo do servidor</button>
      <div id="serverRestoreOut" class="mt-3"></div>
    </div></div>`;
  btnGbk.onclick = async () => {
    let preparedOperationToken = null;
    try {
      if (!gbkFile.files[0]) throw new Error('Selecione um arquivo .GBK ou .FBK');
      if (!/\.(gbk|fbk)(\.gz)?$/i.test(gbkFile.files[0].name)) {
        throw new Error('Arquivo nao suportado. Envie .GBK, .FBK, .GBK.GZ ou .FBK.GZ. Arquivos .001 nao sao aceitos; use um backup completo em formato suportado.');
      }
      const selected = restoreDb.options[restoreDb.selectedIndex];
      const ok = await appDialog({
        title: 'Confirmar restauracao manual',
        message: `O arquivo sera restaurado sobre o banco: ${selected.text}.\n\nIsso substitui o banco escolhido. Confirme apenas se os usuarios estiverem fora do sistema.`,
        confirmText: 'Restaurar e substituir',
        cancelText: 'Cancelar',
        variant: 'danger'
      });
      if (!ok) {
        gbkOut.textContent = 'Restore cancelado pelo usuario.';
        return;
      }
      btnGbk.disabled = true;
      try {
        gbkOut.innerHTML = '<div class="alert alert-info mb-0"><strong>Preparando migração...</strong><br>Reservando o banco para impedir backup/sync enquanto o arquivo é enviado e restaurado.</div>';
        const prepared = await api('/api/restores/prepare', { method: 'POST', body: JSON.stringify({ databaseId: restoreDb.value, filename: gbkFile.files[0].name }) });
        preparedOperationToken = prepared.operation?.operationToken;
      } catch (err) {
        if (err.code === 'DATABASE_BACKUP_IN_PROGRESS' || err.code === 'DATABASE_OPERATION_IN_PROGRESS') {
          renderRestoreBlocked(gbkOut, err, { databaseName: selected.text });
          await appAlert('Restore nao iniciado', `${err.message}\n\nA restauracao nao foi executada. Aguarde a rotina atual finalizar e tente novamente.`, 'warning');
          btnGbk.disabled = false;
          return;
        }
        throw err;
      }
      uploadProgressWrap.classList.remove('hidden');
      uploadProgress.style.width = '0%';
      uploadProgress.textContent = '0%';
      gbkOut.textContent = 'Enviando arquivo...';
      const f = new FormData();
      f.append('file', gbkFile.files[0]);
      btnCancelUpload.classList.remove('hidden');
      const uploadRequest = apiFormProgress('/api/uploads/gbk', f, percent => {
        uploadProgress.style.width = `${percent}%`;
        uploadProgress.textContent = `${percent}%`;
        gbkOut.textContent = `Enviando arquivo... ${percent}%`;
      }, preparedOperationToken);
      btnCancelUpload.onclick = () => uploadRequest.abort();
      let uploaded;
      try {
        uploaded = await uploadRequest.promise;
      } catch (err) {
        await releaseRestorePrepare(preparedOperationToken);
        throw err;
      }
      btnCancelUpload.classList.add('hidden');
      const token = operationToken();
      const logPath = logPathFor('restore', selected.dataset.alias, token);
      const verbose = renderVerboseBox(gbkOut, 'Restaurando e substituindo o banco escolhido...', logPath);
      const stopPolling = startLogPolling(logPath, verbose);
      let restored;
      try {
        restored = await api('/api/restores/from-upload', { method: 'POST', body: JSON.stringify({ uploadPath: uploaded.path, databaseId: restoreDb.value, logToken: token, operationToken: preparedOperationToken }) });
      } catch (err) {
        if (err.status === 401) {
          stopPolling();
          await releaseRestorePrepare(preparedOperationToken);
          verbose.textContent = `Upload concluido, mas a sessao expirou antes de iniciar a restauracao.\n\nArquivo enviado: ${uploaded.path}\n\nEntre novamente no TronFire e use a opcao "Usar arquivo ja copiado no servidor" para restaurar este arquivo.`;
          setVerboseStatus(verbose, 'sessao expirada', 'warning');
          btnGbk.disabled = false;
          btnCancelUpload.classList.add('hidden');
          return;
        }
        stopPolling();
        if (err.code === 'DATABASE_BACKUP_IN_PROGRESS' || err.code === 'DATABASE_OPERATION_IN_PROGRESS') {
          await releaseRestorePrepare(preparedOperationToken);
          renderRestoreBlocked(gbkOut, err, { uploadPath: uploaded.path, databaseName: selected.text });
          await appAlert('Restore nao iniciado', `${err.message}\n\nA restauracao nao foi executada. Aguarde a rotina atual finalizar e tente novamente.`, 'warning');
          btnGbk.disabled = false;
          btnCancelUpload.classList.add('hidden');
          return;
        }
        await finishVerbose(logPath, verbose, `Erro no restore: ${err.message}`, 'danger');
        await appAlert('Falha no restore', `${err.message}\nLog: ${err.payload?.logPath || logPath}`, 'danger');
        btnGbk.disabled = false;
        btnCancelUpload.classList.add('hidden');
        return;
      }
      stopPolling();
      await finishVerbose(logPath, verbose, `Restore concluido.\n${JSON.stringify(restored, null, 2)}`);
      await appAlert('Restore concluido', `Banco substituido com sucesso.\nLog: ${restored.logPath || logPath}`, 'success');
      btnGbk.disabled = false;
    } catch (err) {
      gbkOut.textContent = err.message;
      btnGbk.disabled = false;
      btnCancelUpload.classList.add('hidden');
    } finally {
      await releaseRestorePrepare(preparedOperationToken);
    }
  };
  btnServerRestore.onclick = async () => {
    try {
      if (!serverUploadPath.value) throw new Error('Nenhum arquivo no servidor foi selecionado');
      const selected = serverRestoreDb.options[serverRestoreDb.selectedIndex];
      const file = serverUploadPath.options[serverUploadPath.selectedIndex];
      const ok = await appDialog({
        title: 'Confirmar restauracao manual',
        message: `O arquivo ${file.text} sera restaurado sobre o banco: ${selected.text}.\n\nIsso substitui o banco escolhido. Confirme apenas se os usuarios estiverem fora do sistema.`,
        confirmText: 'Restaurar e substituir',
        cancelText: 'Cancelar',
        variant: 'danger'
      });
      if (!ok) {
        serverRestoreOut.textContent = 'Restore cancelado pelo usuario.';
        return;
      }
      btnServerRestore.disabled = true;
      let preparedOperationToken = null;
      try {
        serverRestoreOut.innerHTML = '<div class="alert alert-info mb-0"><strong>Preparando migração...</strong><br>Reservando o banco para impedir backup/sync enquanto o arquivo é restaurado.</div>';
        const prepared = await api('/api/restores/prepare', { method: 'POST', body: JSON.stringify({ databaseId: serverRestoreDb.value }) });
        preparedOperationToken = prepared.operation?.operationToken;
      } catch (err) {
        if (err.code === 'DATABASE_BACKUP_IN_PROGRESS' || err.code === 'DATABASE_OPERATION_IN_PROGRESS') {
          renderRestoreBlocked(serverRestoreOut, err, { uploadPath: serverUploadPath.value, databaseName: selected.text });
          await appAlert('Restore nao iniciado', `${err.message}\n\nA restauracao nao foi executada. Aguarde a rotina atual finalizar e tente novamente.`, 'warning');
          return;
        }
        throw err;
      }
      const token = operationToken();
      const logPath = logPathFor('restore', selected.dataset.alias, token);
      const verbose = renderVerboseBox(serverRestoreOut, 'Restaurando e substituindo o banco escolhido...', logPath);
      const stopPolling = startLogPolling(logPath, verbose);
      try {
        const restored = await api('/api/restores/from-upload', { method: 'POST', body: JSON.stringify({ uploadPath: serverUploadPath.value, databaseId: serverRestoreDb.value, logToken: token, operationToken: preparedOperationToken }) });
        stopPolling();
        await finishVerbose(logPath, verbose, `Restore concluido.\n${JSON.stringify(restored, null, 2)}`);
        await appAlert('Restore concluido', `Banco substituido com sucesso.\nLog: ${restored.logPath || logPath}`, 'success');
      } catch (err) {
        stopPolling();
        if (err.code === 'DATABASE_BACKUP_IN_PROGRESS' || err.code === 'DATABASE_OPERATION_IN_PROGRESS') {
          await releaseRestorePrepare(preparedOperationToken);
          renderRestoreBlocked(serverRestoreOut, err, { uploadPath: serverUploadPath.value, databaseName: selected.text });
          await appAlert('Restore nao iniciado', `${err.message}\n\nA restauracao nao foi executada. Aguarde a rotina atual finalizar e tente novamente.`, 'warning');
          return;
        }
        await releaseRestorePrepare(preparedOperationToken);
        await finishVerbose(logPath, verbose, `Erro no restore: ${err.message}`, 'danger');
        await appAlert('Falha no restore', `${err.message}\nLog: ${err.payload?.logPath || logPath}`, 'danger');
      }
    } catch (err) {
      serverRestoreOut.textContent = err.message;
    } finally {
      btnServerRestore.disabled = false;
    }
  };
}
async function backups() {
  const [jobs, cleanupPreview] = await Promise.all([
    api('/api/backups'),
    api('/api/backups/cleanup/preview?olderThanDays=7&keepLastPerDatabase=1')
  ]);
  content.innerHTML = `<div class="page-header"><h2 class="page-title">Backups</h2></div>
    <div class="card mb-3"><div class="card-header"><h3 class="card-title">Limpeza de disco</h3></div><div class="card-body">
      <div class="row g-3 align-items-end">
        <div class="col-md-3">
          <label class="form-label">Excluir backups com mais de</label>
          <div class="input-group"><input id="cleanupDays" class="form-control" type="number" min="0" value="7"><span class="input-group-text">dias</span></div>
        </div>
        <div class="col-md-3">
          <label class="form-label">Manter por banco</label>
          <div class="input-group"><input id="cleanupKeep" class="form-control" type="number" min="0" value="1"><span class="input-group-text">ultimos</span></div>
        </div>
        <div class="col-md-6 d-flex flex-wrap gap-2">
          <button id="btnPreviewCleanup" class="btn btn-outline-primary">Calcular limpeza</button>
          <button id="btnRunCleanup" class="btn btn-danger">Executar limpeza</button>
        </div>
        <div class="col-12">
          <div id="cleanupStatus" class="small text-muted">Prévia padrão: ${cleanupPreview.count} backup(s), ${formatBytes(cleanupPreview.totalBytes)} liberáveis.</div>
          <div class="text-muted small mt-1">A limpeza remove apenas arquivos em /firebird/backups registrados como sucesso. Bancos ativos, uploads de restore e logs não são removidos.</div>
        </div>
      </div>
    </div></div>
    <div class="card"><div class="table-responsive"><table class="table"><thead><tr><th>Banco</th><th>Status</th><th>Tipo</th><th>Externo</th><th>Arquivo</th><th>Tamanho</th><th>Data</th><th>Acoes</th></tr></thead><tbody>${jobs.map(j => {
    const externalText = j.driveStatus === 'UPLOADED'
      ? `Google Drive OK${j.driveWebLink ? ` - ${escapeHtml(j.driveWebLink)}` : ''}`
      : j.driveStatus === 'TRONSOFTOS'
        ? 'TronSoftOS'
        : `${escapeHtml(j.driveStatus || 'TRONSOFTOS')}${j.driveErrorMessage ? ` - ${escapeHtml(j.driveErrorMessage)}` : ''}`;
    const validationText = j.validation?.skipped
      ? 'Backup simples'
      : j.validation?.ok
      ? `Restaurado OK${j.validation.validatedAt ? ` - ${new Date(j.validation.validatedAt).toLocaleString()}` : ''}`
      : j.status === 'SUCCESS' ? 'Nao validado' : '-';
    return `<tr><td>${escapeHtml(j.database?.name || '')}</td><td>${escapeHtml(j.status)}</td><td>${escapeHtml(validationText)}</td><td>${externalText}</td><td>${escapeHtml(j.backupPath || '')}</td><td>${formatBytes(j.backupSize || 0)}</td><td>${new Date(j.createdAt).toLocaleString()}</td><td>${j.status === 'SUCCESS' ? `<a class="btn btn-sm btn-outline-primary" href="${apiUrl(`/api/backups/${j.id}/download`)}">Download</a>` : escapeHtml(j.errorMessage || '')}</td></tr>`;
  }).join('')}</tbody></table></div></div>`;
  const cleanupQuery = () => `olderThanDays=${encodeURIComponent(cleanupDays.value || 0)}&keepLastPerDatabase=${encodeURIComponent(cleanupKeep.value || 0)}`;
  btnPreviewCleanup.onclick = async () => {
    try {
      cleanupStatus.className = 'small text-muted';
      cleanupStatus.textContent = 'Calculando...';
      const preview = await api(`/api/backups/cleanup/preview?${cleanupQuery()}`);
      cleanupStatus.className = preview.count ? 'small text-warning' : 'small text-success';
      cleanupStatus.textContent = `${preview.count} backup(s) podem ser removidos, liberando ${formatBytes(preview.totalBytes)}.`;
    } catch (err) {
      cleanupStatus.className = 'small text-danger';
      cleanupStatus.textContent = err.message;
    }
  };
  btnRunCleanup.onclick = async () => {
    try {
      const preview = await api(`/api/backups/cleanup/preview?${cleanupQuery()}`);
      if (!preview.count) {
        cleanupStatus.className = 'small text-success';
        cleanupStatus.textContent = 'Nenhum backup elegivel para limpeza.';
        return;
      }
      const ok = await appDialog({
        title: 'Confirmar limpeza de backups',
        message: `Serão removidos ${preview.count} backup(s), liberando aproximadamente ${formatBytes(preview.totalBytes)}.\n\nEsta ação remove os arquivos locais e os registros da lista de backups. Continuar?`,
        confirmText: 'Excluir backups',
        cancelText: 'Cancelar',
        variant: 'danger'
      });
      if (!ok) return;
      cleanupStatus.className = 'small text-muted';
      cleanupStatus.textContent = 'Removendo backups...';
      const out = await api('/api/backups/cleanup', {
        method: 'POST',
        body: JSON.stringify({ olderThanDays: Number(cleanupDays.value || 0), keepLastPerDatabase: Number(cleanupKeep.value || 0) })
      });
      cleanupStatus.className = out.failedCount ? 'small text-warning' : 'small text-success';
      cleanupStatus.textContent = `Limpeza concluida: ${out.deletedCount} removido(s), ${out.failedCount} falha(s), ${formatBytes(out.totalBytes)} liberados.`;
      setTimeout(backups, 1200);
    } catch (err) {
      cleanupStatus.className = 'small text-danger';
      cleanupStatus.textContent = err.message;
    }
  };
}

function queryFromFilters(ids) {
  const params = new URLSearchParams();
  for (const [key, id] of Object.entries(ids)) {
    const value = document.getElementById(id)?.value;
    if (value) params.set(key, value);
  }
  return params.toString();
}

function alertDatabaseLink(alert) {
  const id = alert?.details?.databaseId;
  if (!id || currentUser?.role === 'CONSULTA') return '';
  const tab = alert.details.kind === 'FIREBIRD_TRANSACTION_GAP' ? 'transactions' : 'summary';
  return `<div class="mt-1"><a href="${escapeHtml(databaseHref(id, tab))}">${tab === 'transactions' ? 'Ver quem segura o gap' : 'Abrir o banco'}</a></div>`;
}

async function alerts() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const status = params.get('status') || 'active';
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const data = await api(`/api/alerts?status=${encodeURIComponent(status)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  content.innerHTML = `<div class="page-header"><h2 class="page-title">Alertas</h2></div>
    <div class="card mb-3"><div class="card-body">
      <div class="row g-2 align-items-end">
        <div class="col-md-3"><label class="form-label">Status</label><select id="alertStatus" class="form-select"><option value="active">Ativos</option><option value="all">Todos</option><option value="resolved">Resolvidos</option></select></div>
        <div class="col-md-3"><label class="form-label">De</label><input id="alertFrom" type="date" class="form-control" value="${escapeHtml(from)}"></div>
        <div class="col-md-3"><label class="form-label">Ate</label><input id="alertTo" type="date" class="form-control" value="${escapeHtml(to)}"></div>
        <div class="col-md-3"><button id="btnFilterAlerts" class="btn btn-primary w-100">Filtrar</button></div>
      </div>
    </div></div>
    <div class="card"><div class="table-responsive"><table class="table"><thead><tr><th>Severidade</th><th>Mensagem</th><th>Tipo</th><th>Data</th><th>Status</th><th>Acoes</th></tr></thead><tbody>
      ${data.length ? data.map(a => {
        const details = alertDetailsText(a);
        return `<tr>
        <td><span class="badge bg-${alertSeverityClass(a.severity)}">${escapeHtml(a.severity)}</span></td>
        <td>${escapeHtml(a.message)}${details ? `<div class="text-muted small mt-1">${escapeHtml(details)}</div>` : ''}${alertDatabaseLink(a)}</td>
        <td>${escapeHtml(a.type)}</td>
        <td>${new Date(a.createdAt).toLocaleString()}</td>
        <td>${a.resolved ? 'Resolvido' : 'Ativo'}</td>
        <td>${!a.resolved && currentUser?.role !== 'CONSULTA' ? `<button class="btn btn-sm btn-outline-success" data-resolve-alert="${a.id}">Resolver</button>` : '-'}</td>
      </tr>`;
      }).join('') : '<tr><td colspan="6" class="text-muted">Nenhum alerta encontrado.</td></tr>'}
    </tbody></table></div></div>`;
  alertStatus.value = status;
  btnFilterAlerts.onclick = () => {
    const query = queryFromFilters({ status: 'alertStatus', from: 'alertFrom', to: 'alertTo' });
    location.hash = `#alerts?${query}`;
  };
  document.querySelectorAll('[data-resolve-alert]').forEach(btn => btn.onclick = async () => {
    await api(`/api/alerts/${btn.dataset.resolveAlert}/resolve`, { method: 'PATCH' });
    alerts();
  });
}

async function logs() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const source = params.get('source') || 'all';
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const data = await api(`/api/logs?source=${encodeURIComponent(source)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  content.innerHTML = `<div class="page-header"><h2 class="page-title">Logs</h2></div>
    <div class="card mb-3"><div class="card-body">
      <div class="row g-2 align-items-end">
        <div class="col-md-3"><label class="form-label">Origem</label><select id="logSource" class="form-select"><option value="all">Todos</option><option value="firebird">Firebird</option><option value="audit">Auditoria</option></select></div>
        <div class="col-md-3"><label class="form-label">De</label><input id="logFrom" type="date" class="form-control" value="${escapeHtml(from)}"></div>
        <div class="col-md-3"><label class="form-label">Ate</label><input id="logTo" type="date" class="form-control" value="${escapeHtml(to)}"></div>
        <div class="col-md-3"><button id="btnFilterLogs" class="btn btn-primary w-100">Filtrar</button></div>
      </div>
    </div></div>
    <div class="card"><div class="table-responsive"><table class="table"><thead><tr><th>Origem</th><th>Nome</th><th>Data</th><th>Tamanho</th><th>Usuario</th><th>Acoes</th></tr></thead><tbody>
      ${data.length ? data.map((item, index) => `<tr>
        <td><span class="badge bg-${item.source === 'firebird' ? 'azure' : 'secondary'}">${escapeHtml(item.source)}</span></td>
        <td>${escapeHtml(item.name)}</td>
        <td>${new Date(item.createdAt).toLocaleString()}</td>
        <td>${item.size !== undefined ? formatBytes(item.size) : '-'}</td>
        <td>${escapeHtml(item.user || '-')}</td>
        <td><button class="btn btn-sm btn-outline-primary" data-log-preview="${index}">Ver</button></td>
      </tr><tr class="hidden" data-log-row="${index}"><td colspan="6"><pre class="log-preview mb-0">${escapeHtml(item.preview || 'Sem conteudo para exibicao.')}</pre></td></tr>`).join('') : '<tr><td colspan="6" class="text-muted">Nenhum log encontrado.</td></tr>'}
    </tbody></table></div></div>`;
  logSource.value = source;
  btnFilterLogs.onclick = () => {
    const query = queryFromFilters({ source: 'logSource', from: 'logFrom', to: 'logTo' });
    location.hash = `#logs?${query}`;
  };
  document.querySelectorAll('[data-log-preview]').forEach(btn => btn.onclick = () => {
    const row = document.querySelector(`[data-log-row="${btn.dataset.logPreview}"]`);
    row?.classList.toggle('hidden');
  });
}

async function services() {
  const info = await api('/api/services/firebird');
  const statusClass = ['running', 'active'].includes(info.status) ? 'success' : info.status === 'exited' || info.status === 'dead' || info.status === 'inactive' ? 'danger' : 'warning';
  const label = info.label || (info.mode === 'host' ? 'Servico Firebird no host' : 'Container Firebird geral');
  const name = info.mode === 'host' ? (info.service || 'firebird') : info.container;
  const warning = info.mode === 'host'
    ? 'Estas acoes sao gerais e afetam o servico Firebird 2.5.9 instalado no host Debian.'
    : 'Estas acoes sao gerais e afetam todos os bancos atendidos por este container Firebird.';
  const logsTitle = info.mode === 'host' ? 'Logs/status recentes do servico' : 'Logs recentes do container';
  const actions = currentUser?.role !== 'CONSULTA'
    ? `<div class="btn-list">
        <button class="btn btn-outline-success" data-firebird-action="start">Iniciar</button>
        <button class="btn btn-outline-warning" data-firebird-action="restart">Reiniciar</button>
        <button class="btn btn-outline-danger" data-firebird-action="stop">Parar</button>
      </div>`
    : '<div class="alert alert-info mb-0">Usuario de consulta nao pode iniciar, parar ou reiniciar o Firebird.</div>';
  content.innerHTML = `<div class="page-header"><h2 class="page-title">Servicos</h2></div>
    <div class="card mb-3"><div class="card-body">
      <div class="d-flex flex-wrap align-items-start justify-content-between gap-3">
        <div>
          <div class="subheader">${escapeHtml(label)}</div>
          <div class="h2 mb-1"><span class="service-dot bg-${statusClass}"></span>${escapeHtml(name)}</div>
          <div class="text-muted">Status: ${escapeHtml(info.status)}${info.details ? ` - ${escapeHtml(info.details)}` : ''}</div>
        </div>
        ${actions}
      </div>
      <div class="alert alert-warning mt-3 mb-0">${escapeHtml(warning)}</div>
    </div></div>
    <div class="card"><div class="card-header"><h3 class="card-title">${escapeHtml(logsTitle)}</h3></div><div class="card-body"><pre class="log-preview mb-0">${escapeHtml(info.logs || 'Sem logs recentes.')}</pre></div></div>`;
  document.querySelectorAll('[data-firebird-action]').forEach(btn => btn.onclick = async () => {
    const action = btn.dataset.firebirdAction;
    const labels = { start: 'iniciar', stop: 'parar', restart: 'reiniciar' };
    const ok = await appDialog({
      title: 'Confirmar acao no Firebird',
      message: `Deseja ${labels[action]} o Firebird geral?\n\nIsso afeta todos os bancos.`,
      confirmText: labels[action][0].toUpperCase() + labels[action].slice(1),
      cancelText: 'Cancelar',
      variant: action === 'stop' ? 'danger' : 'warning'
    });
    if (!ok) return;
    btn.disabled = true;
    const originalText = btn.textContent;
    btn.textContent = 'Executando...';
    try {
      await api(`/api/services/firebird/${action}`, { method: 'POST' });
      setTimeout(() => { services(); }, 900);
    } catch (err) {
      await appAlert('Falha na acao do Firebird', err.message, 'danger');
      btn.disabled = false;
      btn.textContent = originalText;
    }
  });
}

async function settings() {
  const cloudflare = await api('/api/settings/cloudflare-tunnel');
  content.innerHTML = `<div class="page-header"><h2 class="page-title">Configuracoes</h2></div>
    <div class="card mb-3"><div class="card-header"><h3 class="card-title">Cloudflare Tunnel</h3></div><div class="card-body">
      <div class="row g-3">
        <div class="col-12">
          <div class="alert alert-info mb-0">
            Configure um Tunnel no painel da Cloudflare apontando para <code>http://backend:8080</code> e cole o token aqui quando o acesso publico do TronFire for necessario.
          </div>
        </div>
        <div class="col-12">
          <label class="form-check">
            <input id="cloudflareEnabled" class="form-check-input" type="checkbox" ${cloudflare.enabled ? 'checked' : ''}>
            <span class="form-check-label">Usar Cloudflare Tunnel para URL publica do TronFire</span>
          </label>
        </div>
        <div class="col-md-7">
          <label class="form-label">URL publica do TronFire</label>
          <input id="cloudflarePublicUrl" class="form-control" placeholder="https://cliente.seudominio.com.br" value="${escapeHtml(cloudflare.publicUrl || '')}">
        </div>
        <div class="col-md-5">
          <label class="form-label">Token do Tunnel</label>
          <input id="cloudflareToken" class="form-control" type="password" placeholder="${cloudflare.tokenConfigured ? 'Ja salvo - informe apenas para trocar' : 'Cole o token do cloudflared'}">
        </div>
        <div class="col-12 d-flex flex-wrap gap-2">
          <button id="btnSaveCloudflare" class="btn btn-primary">Salvar tunnel</button>
          <button id="btnStartCloudflare" class="btn btn-success">Iniciar tunnel</button>
          <button id="btnStopCloudflare" class="btn btn-outline-danger">Parar tunnel</button>
        </div>
        <div class="col-12">
          <div id="cloudflareStatus" class="small mt-2">Container: ${escapeHtml(cloudflare.container)} - Status: ${escapeHtml(cloudflare.status)}${cloudflare.updatedAt ? ` - Ultima alteracao: ${new Date(cloudflare.updatedAt).toLocaleString()}` : ''}</div>
          <pre class="log-preview mt-2 mb-0">${escapeHtml(cloudflare.logs || 'Sem logs recentes.')}</pre>
        </div>
      </div>
    </div></div>
    <div class="card mb-3"><div class="card-header"><h3 class="card-title">Backup em nuvem</h3></div><div class="card-body">
      <div class="alert alert-info mb-0">
        Google Drive/rclone e configurado no TronSoftOS. O TronFire mantem os backups locais e registra o status como gerenciado pelo TronSoftOS.
      </div>
    </div></div>`;
  const cloudflarePayload = () => ({
    enabled: cloudflareEnabled.checked,
    publicUrl: cloudflarePublicUrl.value.trim().replace(/^http:\/\//i, 'https://'),
    token: cloudflareToken.value
  });
  const renderCloudflareResult = result => {
    cloudflareToken.value = '';
    cloudflareStatus.className = result.status === 'running' ? 'small mt-2 text-success' : 'small mt-2 text-muted';
    cloudflareStatus.textContent = `Container: ${result.container} - Status: ${result.status}`;
  };
  btnSaveCloudflare.onclick = async () => {
    try {
      cloudflareStatus.className = 'small mt-2 text-muted';
      cloudflareStatus.textContent = 'Salvando tunnel...';
      renderCloudflareResult(await api('/api/settings/cloudflare-tunnel', { method: 'PATCH', body: JSON.stringify(cloudflarePayload()) }));
      cloudflarePublicUrl.value = cloudflarePayload().publicUrl;
    } catch (err) {
      cloudflareStatus.className = 'small mt-2 text-danger';
      cloudflareStatus.textContent = err.message;
    }
  };
  btnStartCloudflare.onclick = async () => {
    try {
      cloudflareStatus.className = 'small mt-2 text-muted';
      cloudflareStatus.textContent = 'Salvando e iniciando tunnel...';
      await api('/api/settings/cloudflare-tunnel', { method: 'PATCH', body: JSON.stringify(cloudflarePayload()) });
      renderCloudflareResult(await api('/api/settings/cloudflare-tunnel/start', { method: 'POST', body: JSON.stringify({}) }));
      cloudflarePublicUrl.value = cloudflarePayload().publicUrl;
    } catch (err) {
      cloudflareStatus.className = 'small mt-2 text-danger';
      cloudflareStatus.textContent = err.message;
    }
  };
  btnStopCloudflare.onclick = async () => {
    try {
      cloudflareStatus.className = 'small mt-2 text-muted';
      cloudflareStatus.textContent = 'Parando tunnel...';
      renderCloudflareResult(await api('/api/settings/cloudflare-tunnel/stop', { method: 'POST', body: JSON.stringify({}) }));
    } catch (err) {
      cloudflareStatus.className = 'small mt-2 text-danger';
      cloudflareStatus.textContent = err.message;
    }
  };
}

async function preflight() {
  const r = await api('/api/preflight');
  content.innerHTML = `<div class="page-header"><h2 class="page-title">Diagnostico</h2></div>
    <div class="card mb-3"><div class="card-body"><h3>${r.ok ? 'Ambiente OK' : 'Ambiente com problemas'}</h3><ul class="list-group">${r.checks.map(c => `<li class="list-group-item"><span class="status-dot bg-${c.ok ? 'success':'danger'}"></span>${escapeHtml(c.message)}</li>`).join('')}</ul></div></div>`;
}

async function route() {
  stopDatabaseConnectionsPolling();
  const hash = location.hash || '#dashboard';
  const databaseRoute = parseDatabaseRoute(hash);
  if (databaseRoute && currentDatabasePage?.id === databaseRoute.id && currentDatabasePage.showTab) return currentDatabasePage.showTab(databaseRoute.tab);
  currentDatabasePage = null;
  const baseHash = hash.split('?')[0];
  try {
    if (currentUser?.role === 'CONSULTA' && !['#dashboard', '#alerts', '#preflight'].includes(baseHash)) {
      location.hash = '#dashboard';
      return dashboard();
    }
    if (databaseRoute) return await databasePage(databaseRoute.id, databaseRoute.tab);
    if (baseHash === '#databases') return databases();
    if (baseHash === '#uploads') return uploads();
    if (baseHash === '#backups') return backups();
    if (baseHash === '#alerts') return alerts();
    if (baseHash === '#logs') return logs();
    if (baseHash === '#services') {
      location.hash = '#databases';
      return databases();
    }
    if (baseHash === '#settings') return settings();
    if (baseHash === '#preflight') return preflight();
    return dashboard();
  } catch (err) {
    content.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
  }
}

window.addEventListener('hashchange', route);
(async () => { try { const me = await api('/api/auth/me'); showApp(me.user); } catch { showLogin(); } })();
