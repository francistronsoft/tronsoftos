import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Boxes,
  Briefcase,
  CheckCircle2,
  Clock,
  Cloud,
  Database,
  ExternalLink,
  FileClock,
  Gauge,
  GitBranch,
  HardDrive,
  LayoutDashboard,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Network,
  Play,
  Power,
  RefreshCw,
  Save,
  Server,
  Settings,
  ShieldCheck,
  Square,
  Sun,
  Table2,
  Terminal,
  Thermometer,
  Trash2,
  UploadCloud,
  Utensils,
  X,
  XCircle
} from 'lucide-react';
import {
  YAxis
} from 'recharts';
import { historyChart } from '../../apps/tronfire/frontend/dashboard-view.mjs?v=0.1.161';
import { attentionList, hostCharts, hostReadings, mainCards } from './dashboard-model.mjs';
import { glossary, haSummary, haTimeline, roleText } from './ha-model.mjs';
import { filterEvents, healthSummary, holdReading, powerChecks } from './maintenance-model.mjs';
import { driveSummary, filesBeyond, sizeText } from './drive-model.mjs';

const navItems = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'apps', label: 'Containers', icon: Boxes },
  { id: 'tronfire', label: 'Banco de Dados', icon: Database },
  { id: 'cluster', label: 'Cluster HA', icon: GitBranch },
  { id: 'backups', label: 'Google Drive', icon: UploadCloud },
  { id: 'drive', label: 'Compartilhamento', icon: HardDrive },
  { id: 'cloudflare', label: 'Cloudflare', icon: Cloud },
  { id: 'updates', label: 'Atualizações', icon: RefreshCw },
  { id: 'maintenance', label: 'Manutenção', icon: Power }
];

const fallbackDashboard = {
  generatedAt: new Date().toISOString(),
  cluster: {
    mode: 'loading',
    nodeName: 'local',
    nodeRole: 'loading',
    vip: 'nao configurado',
    lock: null,
    keepalived: { enabled: false, interface: null, routerId: null },
    vipStatus: null
  },
  apps: [
    {
      name: 'tronfire',
      enabled: true,
      status: 'offline',
      health: { ok: false, status: 'offline', url: 'http://127.0.0.1:8081/health' },
      containers: [
        { name: 'tronfire_backend', status: 'unknown', detail: 'aguardando backend' },
        { name: 'tronfire_worker', status: 'unknown', detail: 'aguardando backend' }
      ],
      haAware: true
    },
    {
      name: 'troncomanda',
      enabled: false,
      status: 'disabled',
      health: { ok: null, status: 'not-configured' },
      containers: [{ name: 'troncomanda', status: 'missing', detail: 'fontes pendentes' }],
      haAware: false
    }
  ],
    backups: {
    backupDir: '/opt/tronfire-storage/firebird/backups',
    rclone: { remote: null, path: null, uploadOnlyRole: 'primary' },
    quota: null,
    recentFiles: []
  },
  cloudflare: { mode: 'tunnel', tokenConfigured: false },
  systemMetrics: { latest: [], series: [] },
  hostUptimeSeconds: 0,
  alerts: [{ severity: 'warning', message: 'Backend ainda nao retornou dados reais' }]
};

async function api(path) {
  const response = await fetch(path);
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const payload = await response.json();
      message = payload.error || message;
    } catch {
      // Keep default HTTP message.
    }
    throw new Error(message);
  }
  return response.json();
}

const patchApi = (path, body) => postApi(path, body, 'PATCH');

async function postApi(path, body = {}, method = 'POST') {
  const response = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `HTTP ${response.status}`);
  }
  return response.json();
}

function statusClass(status) {
  return {
    online: 'bg-green-100 text-green-800 border-green-200',
    running: 'bg-green-100 text-green-800 border-green-200',
    primary: 'bg-green-100 text-green-800 border-green-200',
    success: 'bg-green-100 text-green-800 border-green-200',
    prepared: 'bg-sky-100 text-sky-800 border-sky-200',
    READY: 'bg-green-100 text-green-800 border-green-200',
    critical: 'bg-red-100 text-red-800 border-red-200',
    degraded: 'bg-amber-100 text-amber-800 border-amber-200',
    warning: 'bg-amber-100 text-amber-800 border-amber-200',
    atrasado: 'bg-amber-100 text-amber-800 border-amber-200',
    deferred: 'bg-amber-100 text-amber-800 border-amber-200',
    blocked: 'bg-red-100 text-red-800 border-red-200',
    'promotion-allowed': 'bg-amber-100 text-amber-800 border-amber-200',
    standby: 'bg-blue-100 text-blue-800 border-blue-200',
    receptor: 'bg-blue-100 text-blue-800 border-blue-200',
    recovery: 'bg-violet-100 text-violet-800 border-violet-200',
    disabled: 'bg-slate-100 text-slate-700 border-slate-200',
    offline: 'bg-red-100 text-red-800 border-red-200',
    missing: 'bg-red-100 text-red-800 border-red-200',
    failed: 'bg-red-100 text-red-800 border-red-200',
    error: 'bg-red-100 text-red-800 border-red-200'
  }[status] || 'bg-slate-100 text-slate-700 border-slate-200';
}

function StatusPill({ value }) {
  return <span className={`inline-flex items-center rounded border px-2 py-1 text-xs font-medium ${statusClass(value)}`}>{value || 'unknown'}</span>;
}

function formatBytes(value) {
  const size = Number(value || 0);
  if (!size) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let current = size;
  let unit = 0;
  while (current >= 1024 && unit < units.length - 1) {
    current /= 1024;
    unit += 1;
  }
  return `${current >= 10 || unit === 0 ? Math.round(current) : current.toFixed(1)} ${units[unit]}`;
}

function formatPercent(value) {
  const current = Number(value);
  return Number.isFinite(current) ? `${current.toFixed(1)}%` : '-';
}

function formatDateTime(value) {
  if (!value) return '-';
  return new Date(value).toLocaleString('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'medium',
    timeZone: 'America/Sao_Paulo'
  });
}

function formatDurationFrom(value) {
  if (!value) return '-';
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000));
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}min` : `${hours}h`;
}

function formatDurationSeconds(value) {
  const total = Math.max(0, Math.floor(Number(value || 0)));
  if (!Number.isFinite(total) || total <= 0) return '-';
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}min`;
  return `${minutes}min`;
}

function Card({ title, icon: Icon, children, action, className = '' }) {
  return (
    <section className={`rounded-lg border border-slate-200 bg-white shadow-soft ${className}`}>
      <header className="flex min-h-12 items-center justify-between border-b border-slate-100 px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          {Icon ? <Icon className="h-4 w-4 text-slate-500" /> : null}
          {title}
        </div>
        {action}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

function Stat({ label, value, detail, icon: Icon, tone = 'slate', className = 'border-slate-200 bg-white', labelClassName = 'text-slate-500', valueClassName = 'text-slate-950', detailClassName = 'text-slate-500' }) {
  const toneClass = {
    green: 'bg-green-50 text-green-700',
    amber: 'bg-amber-50 text-amber-700',
    red: 'bg-red-50 text-red-700',
    sky: 'bg-sky-50 text-sky-700',
    slate: 'bg-slate-100 text-slate-700'
  }[tone];
  return (
    <div className={`rounded-lg border p-4 shadow-soft ${className}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className={`text-xs font-medium uppercase ${labelClassName}`}>{label}</div>
          <div className={`mt-2 text-2xl font-semibold ${valueClassName}`}>{value}</div>
          <div className={`mt-1 min-h-5 text-sm ${detailClassName}`}>{detail}</div>
        </div>
        <div className={`rounded-md p-2 ${toneClass}`}>{Icon ? <Icon className="h-5 w-5" /> : null}</div>
      </div>
    </div>
  );
}

function Field({ label, value, onChange, placeholder, type = 'text', readOnly = false, autoComplete }) {
  return (
    <label className="block">
      <span className="text-xs font-medium uppercase text-slate-500">{label}</span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        readOnly={readOnly}
        autoComplete={autoComplete}
        onChange={event => onChange?.(event.target.value)}
        className={`mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100 ${readOnly ? 'bg-slate-50 text-slate-500' : ''}`}
      />
    </label>
  );
}

function Checkbox({ label, checked, onChange }) {
  return (
    <label className="flex items-center gap-2 text-sm text-slate-700">
      <input
        type="checkbox"
        checked={checked}
        onChange={event => onChange(event.target.checked)}
        className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
      />
      {label}
    </label>
  );
}

function ToggleSwitch({ label, description, icon: Icon, checked, onChange, disabled }) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-md border border-slate-200 bg-white px-3 py-3">
      <div className="flex min-w-0 items-start gap-3">
        <div className={`rounded-md p-2 ${checked ? 'bg-green-50 text-green-700' : 'bg-slate-100 text-slate-500'}`}>
          {Icon ? <Icon className="h-4 w-4" /> : null}
        </div>
        <div className="min-w-0">
          <div className="text-sm font-medium text-slate-950">{label}</div>
          {description ? <div className="mt-0.5 text-xs text-slate-500">{description}</div> : null}
        </div>
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-7 w-12 shrink-0 rounded-full transition ${checked ? 'bg-slate-950' : 'bg-slate-200'} disabled:opacity-50`}
        aria-pressed={checked}
      >
        <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition ${checked ? 'left-6' : 'left-1'}`} />
      </button>
    </div>
  );
}

function SubTabs({ items, active, onChange }) {
  return (
    <div className="flex flex-wrap gap-2 rounded-lg border border-slate-200 bg-white p-2 shadow-soft">
      {items.map(item => {
        const selected = item.id === active;
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onChange(item.id)}
            className={`inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium ${selected ? 'bg-slate-950 text-white' : 'text-slate-700 hover:bg-slate-100'}`}
          >
            {Icon ? <Icon className="h-4 w-4" /> : null}
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

const nodeModeTexts = {
  ha: ['H.A.', 'Nó com Alta disponibilidade'],
  simple: ['SIMPLES', 'Nó sem Alta disponibilidade']
};

function nodeModeText(mode) {
  return nodeModeTexts[String(mode || '').toLowerCase()] || [mode ? String(mode).toUpperCase() : 'CARREGANDO', ''];
}

function AttentionPanel({ items, loading, onOpen }) {
  const [showAll, setShowAll] = useState(false);
  if (loading && !items.length) {
    return <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 shadow-soft">Verificando o servidor...</div>;
  }
  if (!items.length) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm font-medium text-green-700">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        Tudo certo: nenhum alerta aberto.
      </div>
    );
  }
  const shown = showAll ? items : items.slice(0, 5);
  return (
    <Card title={`Precisa de atenção (${items.length})`} icon={AlertTriangle}>
      <ul className="grid gap-2">
        {shown.map(item => {
          const critical = item.level === 'critical';
          return (
            <li key={item.key} className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2 text-sm ${critical ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
              <span className="shrink-0 text-xs font-semibold uppercase">{critical ? 'Crítico' : 'Atenção'}</span>
              <span className="min-w-0 flex-1 basis-56 break-words">{item.text}</span>
              {item.age ? <span className="shrink-0 text-xs opacity-80">há {item.age}</span> : null}
              {item.destination ? (
                <button type="button" onClick={() => onOpen(item.destination)} className="shrink-0 rounded-md border border-current px-2.5 py-1 text-xs font-medium hover:opacity-75">
                  {item.destination.label}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {items.length > 5 ? (
        <button type="button" onClick={() => setShowAll(!showAll)} className="mt-3 text-sm font-medium text-sky-700 hover:underline">
          {showAll ? 'Mostrar menos' : `Mostrar os outros ${items.length - 5}`}
        </button>
      ) : null}
    </Card>
  );
}

const mainCardIcons = { firebird: Database, backup: Save, drive: Cloud, disk: HardDrive };

function MainCard({ card, loading, onOpen }) {
  const Icon = mainCardIcons[card.id];
  const problem = !loading && (card.level === 'critical' || card.level === 'warning');
  const border = !problem ? 'border-slate-200' : card.level === 'critical' ? 'border-red-500' : 'border-amber-500';
  return (
    <button type="button" onClick={() => onOpen(card.destination)} className={`flex flex-col items-stretch justify-start rounded-lg border bg-white p-4 text-left shadow-soft transition hover:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-300 ${border}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-medium uppercase text-slate-500"><Icon className="h-4 w-4" />{card.title}</span>
        {problem ? <span className={`rounded px-2 py-0.5 text-xs font-semibold ${card.level === 'critical' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800'}`}>{card.level === 'critical' ? 'Crítico' : 'Atenção'}</span> : null}
      </div>
      <div className={`mt-2 text-2xl font-semibold ${loading || card.level === 'unknown' ? 'text-slate-500' : 'text-slate-950'}`}>{loading ? 'Lendo...' : card.value}</div>
      <div className="mt-1 min-h-5 break-words text-sm text-slate-500">{loading ? '' : card.detail}</div>
    </button>
  );
}

const historyRanges = [['day', '24 horas'], ['week', '7 dias'], ['month', '30 dias']];

function HostHistory({ systemMetrics }) {
  const [range, setRange] = useState('day');
  const [width, setWidth] = useState(0);
  const container = useRef(null);
  const historyQuery = useQuery({
    queryKey: ['metrics-history', range],
    queryFn: () => api(`/api/metrics/history?range=${range}`),
    refetchInterval: 5 * 60_000,
    retry: 1
  });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  // Duas colunas a partir de 900 px, como na grade abaixo; 34 = borda e margem interna do cartao.
  const columns = width >= 900 ? 2 : 1;
  const chartWidth = Math.max(260, Math.round((width - (columns - 1) * 20) / columns) - 34);
  const latest = hostReadings(systemMetrics);
  // Montado so quando os dados mudam, para o texto sob o mouse nao voltar a cada 8 segundos.
  const charts = useMemo(() => historyQuery.data && width ? hostCharts.map(chart => historyChart(chart, historyQuery.data, chartWidth, latest)) : null,
    [historyQuery.data, width, chartWidth, latest.hostCpu, latest.hostMem, latest.hostDisk, latest.hostTemp]);
  const showReading = event => {
    const hit = event.target.closest?.('[data-hist-readout]');
    if (hit) hit.closest('[data-host-chart]').querySelector('.hist-readout').textContent = hit.dataset.histReadout;
  };
  return (
    <section ref={container} className="hist space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Histórico do servidor</h2>
          <div className="text-xs text-slate-500">Linha: média. Faixa clara: máxima. Ponto: pico do período.</div>
        </div>
        <div className="inline-flex rounded-md border border-slate-200 bg-white p-1" role="group" aria-label="Período dos gráficos">
          {historyRanges.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={range === id} onClick={() => setRange(id)} className={`rounded px-3 py-1.5 text-sm font-medium ${range === id ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{label}</button>
          ))}
        </div>
      </div>
      <div className="grid gap-5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} onPointerOver={showReading} onPointerDown={showReading}>
        {hostCharts.map((chart, index) => (
          <Card key={chart.title} title={chart.title} icon={index ? Thermometer : Gauge}>
            {charts
              ? <div data-host-chart dangerouslySetInnerHTML={{ __html: charts[index] }} />
              : <div className="hist-empty">{historyQuery.isError ? 'Não foi possível carregar o histórico.' : 'Carregando...'}</div>}
          </Card>
        ))}
      </div>
    </section>
  );
}

function DashboardView({ dashboard, loading, onOpen }) {
  const databaseQuery = useQuery({
    queryKey: ['dashboard-database'],
    queryFn: () => api('/api/dashboard/database'),
    refetchInterval: 60_000,
    retry: 1
  });
  // Uma falha na consulta nao pode deixar a leitura anterior parecendo atual.
  const database = databaseQuery.isError ? null : databaseQuery.data || null;
  const troncomandaApp = (dashboard.apps || []).find(app => app.name === 'troncomanda') || {};
  const troncomandaContainers = troncomandaApp.containers || [];
  const onlineContainers = troncomandaContainers.filter(container => container.status === 'running').length;
  const alerts = dashboard.alerts || [];
  const isHaMode = dashboard.cluster.mode === 'ha';
  const isStandbyNode = isHaMode && ['standby', 'recovery'].includes(dashboard.cluster.nodeRole);
  const sync = dashboard.cluster.sync || {};
  const standbyDbSummary = sync.tronfireStandby?.databaseCount
    ? `${sync.tronfireStandby.readyCount || 0}/${sync.tronfireStandby.databaseCount}`
    : '-';
  const syncReceiverDetail = sync.tronfireStandby?.latestValidatedAt
    ? `restore ${formatDateTime(sync.tronfireStandby.latestValidatedAt)}`
    : sync.receiver?.latestBackup?.modifiedAt
      ? `backup ${formatDateTime(sync.receiver.latestBackup.modifiedAt)}`
      : 'aguardando primary';
  const readyCount = Number(sync.tronfireStandby?.readyCount || 0);
  const databaseCount = Number(sync.tronfireStandby?.databaseCount || 0);
  const databaseProgress = databaseCount ? Math.round((readyCount / databaseCount) * 70) : 0;
  const promotionProgress = Math.min(100, databaseProgress + (sync.standbyReady ? 20 : 0) + (dashboard.cluster.guard?.canPromote ? 10 : 0));
  const promotionState = dashboard.cluster.guard?.canPromote
    ? 'promocao autorizada, aguardando acionamento'
    : sync.standbyReady
      ? 'standby pronto, promocao ainda nao executada'
      : 'standby em sincronizacao';
  const promotionDetail = dashboard.cluster.guard?.canServeProduction
    ? 'Este no ja esta servindo producao.'
    : dashboard.cluster.guard?.canPromote
      ? 'A promocao esta liberada, mas so ocorre se o watchdog detectar queda do primary ou se o tecnico acionar manualmente.'
      : 'Ainda nao houve promocao. O standby continua recebendo/validando backups e aguardando autorizacao.';
  const localBuild = dashboard.build || dashboard.cluster.build || {};
  const standbyBuild = dashboard.cluster.standbyHealth || {};
  const buildValue = build => build?.version || '-';
  const buildDetail = build => [
    build?.buildNumber ? `build ${build.buildNumber}` : null,
    build?.commit && build.commit !== 'unknown' ? `commit ${build.commit}` : null,
    build?.branch && build.branch !== 'unknown' ? build.branch : null
  ].filter(Boolean).join(' • ') || 'build nao informado';
  const buildsDifferClient = (left, right) => Boolean(
    (left?.buildNumber && right?.buildNumber && left.buildNumber !== right.buildNumber)
    || (left?.commit && right?.commit && left.commit !== right.commit)
    || (left?.version && right?.version && left.version !== right.version)
  );
  const currentMode = String(dashboard.cluster.mode || 'loading').toUpperCase();
  const [currentModeLabel, currentModeDetail] = nodeModeText(dashboard.cluster.mode);
  const currentModeTone = currentMode === 'HA' ? 'sky' : currentMode === 'SIMPLE' ? 'green' : 'slate';
  const currentModeCardClass = currentMode === 'HA'
    ? 'border-sky-700 bg-sky-600'
    : currentMode === 'SIMPLE'
      ? 'border-green-700 bg-green-600'
      : 'border-slate-700 bg-slate-600';
  const attention = loading || databaseQuery.isPending ? [] : attentionList(alerts, database);
  const cards = mainCards(dashboard, database);
  const waiting = loading || databaseQuery.isPending;
  return (
    <div className="space-y-5">
      <AttentionPanel items={attention} loading={waiting} onOpen={onOpen} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(card => <MainCard key={card.id} card={card} loading={card.id === 'drive' ? loading : waiting} onOpen={onOpen} />)}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Nó atual"
          value={currentModeLabel}
          detail={currentModeDetail}
          icon={Server}
          tone={currentModeTone}
          className={currentModeCardClass}
          labelClassName="text-white/80"
          valueClassName="text-white"
          detailClassName="text-white/80"
        />
        <Stat label="Tempo ligado" value={formatDurationSeconds(dashboard.hostUptimeSeconds)} detail="desde que o servidor iniciou" icon={FileClock} tone="green" />
        <Stat label="Containers" value={`${onlineContainers}/${troncomandaContainers.length}`} detail="aplicativos TronComanda ligados" icon={Boxes} tone={onlineContainers < troncomandaContainers.length ? 'amber' : 'slate'} />
        <Stat label="Versão do TronSystem" value={buildValue(localBuild)} detail={buildDetail(localBuild)} icon={GitBranch} tone="slate" />
      </div>
      {isHaMode ? <div className="grid gap-4 lg:grid-cols-3">
        <Stat label="Papel" value={dashboard.cluster.nodeRole} detail={dashboard.cluster.vip ? `VIP ${dashboard.cluster.vip}` : 'VIP não configurado'} icon={ShieldCheck} tone="sky" />
        {!isStandbyNode ? (
          <Stat label="Versão do standby" value={buildValue(standbyBuild)} detail={dashboard.cluster.standbyHealth?.ok ? buildDetail(standbyBuild) : dashboard.cluster.standbyHealth?.error || 'nao consultado'} icon={GitBranch} tone={dashboard.cluster.standbyHealth?.ok ? (buildsDifferClient(localBuild, standbyBuild) ? 'amber' : 'green') : 'slate'} />
        ) : null}
        {isHaMode && isStandbyNode ? (
          <Stat label="Sync recebido" value={sync.standbyReady ? 'operando' : standbyDbSummary} detail={syncReceiverDetail} icon={RefreshCw} tone={sync.standbyReady ? 'green' : 'amber'} />
        ) : isHaMode ? (
          <Stat label="Standby restaurado" value={standbyDbSummary} detail={sync.tronfireStandby?.latestValidatedAt ? `restore ${formatDateTime(sync.tronfireStandby.latestValidatedAt)}` : 'nao validado'} icon={ShieldCheck} tone={sync.standbyReady ? 'green' : 'amber'} />
        ) : null}
      </div> : null}
      {isStandbyNode ? (
        <Card title="Preparacao para promocao" icon={ShieldCheck} action={<StatusPill value={sync.standbyReady ? 'READY' : 'standby'} />}>
          <div className="grid gap-4 md:grid-cols-[1fr_220px] md:items-center">
            <div>
              <div className="text-sm font-semibold text-slate-900">{promotionState}</div>
              <div className="mt-1 text-sm text-slate-500">
                Bancos prontos {standbyDbSummary}. {promotionDetail}
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-sky-600" style={{ width: `${promotionProgress}%` }} />
              </div>
            </div>
            <div className="grid gap-2 text-sm">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2"><span className="text-slate-500">Restore</span><span className="font-medium">{readyCount}/{databaseCount || '-'}</span></div>
              <div className="flex items-center justify-between border-b border-slate-100 pb-2"><span className="text-slate-500">Defasagem</span><span className="font-medium">{sync.standbyLagMinutes === null || sync.standbyLagMinutes === undefined ? '-' : `${sync.standbyLagMinutes} min`}</span></div>
              <div className="flex items-center justify-between"><span className="text-slate-500">Promocao</span><span className="font-medium">{dashboard.cluster.guard?.canServeProduction ? 'executada' : dashboard.cluster.guard?.canPromote ? 'liberada' : 'nao executada'}</span></div>
            </div>
          </div>
        </Card>
      ) : null}
      <HostHistory systemMetrics={dashboard.systemMetrics} />
    </div>
  );
}

function AppsView({ dashboard, onAction, actionPending, actionJob }) {
  const installedBranch = (dashboard.apps || []).find(app => app.name === 'troncomanda')?.branch || 'main';
  const [troncomandaBranch, setTroncomandaBranch] = useState(installedBranch);
  useEffect(() => setTroncomandaBranch(installedBranch), [installedBranch]);
  const visibleApps = (dashboard.apps || []).filter(app => app.name !== 'tronfire');
  const containerVersionLabel = container => {
    const parts = [
      container.version ? `versao ${container.version}` : null,
      container.revision ? `rev ${container.revision}` : null,
      !container.revision && container.imageId ? `img ${container.imageId}` : null
    ].filter(Boolean);
    return parts.join(' - ');
  };
  return (
    <div className="space-y-4">
      {actionJob ? <ActionTerminal job={actionJob} /> : null}
      <div className="grid gap-4 xl:grid-cols-2">
        {visibleApps.map(app => (
          <Card key={app.name} title={app.name === 'troncomanda' ? 'Containers' : app.name} icon={Boxes} action={<StatusPill value={app.status} />}>
            {app.name === 'troncomanda' ? (
              <label className="mb-4 block text-sm">
                <span className="text-xs font-medium uppercase text-slate-500">Branch TronComanda</span>
                <select
                  value={troncomandaBranch}
                  onChange={event => setTroncomandaBranch(event.target.value)}
                  disabled={actionPending}
                  className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100 disabled:bg-slate-50 disabled:text-slate-500"
                >
                  <option value="main">main - estavel / KDS</option>
                  <option value="qa">qa - homologacao</option>
                  <option value="dev">dev - testes</option>
                </select>
              </label>
            ) : null}
            <div className="mb-4 grid gap-3 sm:grid-cols-5">
              <button disabled={actionPending} onClick={() => onAction(app.name, 'up', app.name === 'troncomanda' ? { branch: troncomandaBranch } : {})} className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"><Play className="h-4 w-4" />Instalar</button>
              <button disabled={actionPending} onClick={() => onAction(app.name, 'pull', app.name === 'troncomanda' ? { branch: troncomandaBranch } : {})} className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"><RefreshCw className="h-4 w-4" />Atualizar</button>
              <button disabled={actionPending} onClick={() => onAction(app.name, 'restart')} className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"><RefreshCw className="h-4 w-4" />Reiniciar</button>
              <button disabled={actionPending} onClick={() => onAction(app.name, 'stop')} className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"><Square className="h-4 w-4" />Parar</button>
              {app.publicUrl ? (
                <a href={app.publicUrl} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800"><ExternalLink className="h-4 w-4" />Acessar</a>
              ) : (
                <button disabled className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm font-medium opacity-50"><ExternalLink className="h-4 w-4" />Acessar</button>
              )}
            </div>
            <div className="space-y-2">
              {app.containers.map(container => (
                <div key={container.name} className="flex items-center justify-between rounded-md border border-slate-100 bg-slate-50 px-3 py-2">
                  <div>
                    <div className="text-sm font-medium text-slate-900">{container.name}</div>
                    <div className="text-xs text-slate-500">{container.detail}</div>
                    {containerVersionLabel(container) ? <div className="text-xs font-medium text-slate-700">{containerVersionLabel(container)}</div> : null}
                    {container.image ? <div className="max-w-xl truncate text-[11px] text-slate-400">{container.image}</div> : null}
                  </div>
                  <StatusPill value={container.status} />
                </div>
              ))}
            </div>
          </Card>
        ))}
      </div>
      <TroncomandaSettings />
    </div>
  );
}

function ActionTerminal({ job }) {
  const output = [job.stdout, job.stderr].filter(Boolean).join('\n').trim();
  const statusText = job.status === 'running' ? 'Executando' : job.status === 'success' ? 'Concluido' : 'Falhou';
  const done = job.status === 'success';
  const failed = job.status === 'failed';
  return (
    <Card title={`Execucao: ${job.app} ${job.action}`} icon={Terminal} action={<StatusPill value={job.status} />}>
      <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-slate-500">
        <span>{statusText}</span>
        <span className="font-mono">{job.command} {(job.args || []).join(' ')}</span>
        {job.exitCode !== null && job.exitCode !== undefined ? <span>exit {job.exitCode}</span> : null}
        {job.finishedAt ? <span>finalizado {formatDateTime(job.finishedAt)}</span> : null}
      </div>
      {done ? (
        <div className="mb-3 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
          Atualizacao concluida. O servico ja voltou; atualize a pagina para ver o build mais recente.
        </div>
      ) : null}
      {failed ? (
        <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          Atualizacao falhou. Verifique o log abaixo antes de tentar novamente.
        </div>
      ) : null}
      <pre className="max-h-80 overflow-auto rounded-md bg-slate-950 p-4 text-xs leading-relaxed text-slate-100">{output || 'Aguardando saida do comando...'}</pre>
      {job.error ? <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{job.error}</div> : null}
    </Card>
  );
}

function InlineTerminal({ job }) {
  const output = [job.stdout, job.stderr].filter(Boolean).join('\n').trim();
  const statusText = job.status === 'running' ? 'Executando' : job.status === 'success' ? 'Concluido' : 'Falhou';
  return (
    <div className="mt-4">
      <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-slate-500">
        <StatusPill value={job.status} />
        <span>{statusText}</span>
        <span className="font-mono">{job.command} {(job.args || []).join(' ')}</span>
        {job.exitCode !== null && job.exitCode !== undefined ? <span>exit {job.exitCode}</span> : null}
      </div>
      <pre className="max-h-72 overflow-auto rounded-md bg-slate-950 p-4 text-xs leading-relaxed text-slate-100">{output || 'Aguardando saida do comando...'}</pre>
      {job.error ? <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{job.error}</div> : null}
    </div>
  );
}

const noticeClass = {
  ok: 'border-green-200 bg-green-50 text-green-700',
  info: 'border-sky-200 bg-sky-50 text-sky-800',
  unknown: 'border-slate-200 bg-slate-50 text-slate-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  critical: 'border-red-200 bg-red-50 text-red-800'
};
const levelText = { ok: 'Certo', info: 'Aviso', unknown: 'Sem leitura', warning: 'Atenção', critical: 'Crítico' };

function Notice({ level = 'info', children }) {
  return <div className={`rounded-md border px-3 py-2 text-sm ${noticeClass[level]}`}>{children}</div>;
}

function Answer({ question, level, value, detail }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-soft">
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm text-slate-500">{question}</span>
        <span className={`shrink-0 rounded border px-2 py-0.5 text-xs font-semibold ${noticeClass[level]}`}>{levelText[level]}</span>
      </div>
      <div className="mt-2 break-words text-xl font-semibold text-slate-950">{value}</div>
      {detail ? <div className="mt-1 text-sm text-slate-500">{detail}</div> : null}
    </div>
  );
}

function HaServer({ server }) {
  const color = server.online === false ? 'border-red-500' : server.online === null ? 'border-slate-200' : server.role === 'primary' ? 'border-green-500' : 'border-sky-500';
  return (
    <div className={`min-w-0 flex-1 rounded-lg border-2 bg-white p-4 ${color}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Server className="h-4 w-4" />{roleText(server.role)}</span>
        {server.here ? <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">Você está aqui</span> : null}
      </div>
      <div className="mt-2 break-words text-lg font-semibold text-slate-950">{server.name}</div>
      <ul className="mt-2 grid gap-1 text-sm text-slate-600">
        <li>{server.online === null ? 'Sem leitura: não sei se está ligado' : server.online ? 'Ligado e respondendo' : 'Não responde'}</li>
        <li>{server.address === null ? 'Endereço da loja: sem leitura' : server.address ? 'Está com o endereço da loja' : server.role === 'primary' ? 'Está sem o endereço da loja' : 'Sem o endereço da loja, que fica no principal'}</li>
        <li>{server.version ? `TronSystem ${server.version}` : 'Versão: sem leitura'}</li>
      </ul>
    </div>
  );
}

function StatusHeadline({ headline }) {
  const Icon = headline.level === 'ok' ? CheckCircle2 : AlertTriangle;
  return <div className={`flex items-center gap-3 rounded-lg border px-4 py-4 text-base font-semibold ${noticeClass[headline.level]}`} role="status"><Icon className="h-6 w-6 shrink-0" />{headline.text}</div>;
}

function ProblemList({ problems, onFollow }) {
  if (!problems.length) return null;
  return (
    <Card title={problems.length === 1 ? 'O que fazer' : `O que fazer, começando pelo mais grave (${problems.length})`} icon={AlertTriangle}>
      <ol className="grid gap-4">
        {problems.map((item, index) => (
          <li key={item.id} className={`rounded-md border p-4 ${noticeClass[item.level]}`}>
            <div className="flex flex-wrap items-baseline gap-x-3"><span className="text-xs font-semibold uppercase">{levelText[item.level]}</span><span className="font-semibold">{item.title}</span></div>
            <p className="mt-1 text-sm">{item.meaning}</p>
            <details className="mt-2" open={index === 0}>
              <summary className="cursor-pointer text-sm font-semibold">Passo a passo</summary>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">{item.steps.map(step => <li key={step}>{step}</li>)}</ol>
            </details>
            {item.action ? <button type="button" onClick={() => onFollow(item.action)} className="mt-3 rounded-md border border-current px-3 py-1.5 text-sm font-medium hover:opacity-75">{item.action.label}</button> : null}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function HaSituation({ summary, onFollow, cluster, guard, networkImpact }) {
  if (!summary) return <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 shadow-soft">Verificando os dois servidores...</div>;
  const { headline, problems, primaryDown, serving, copy, takeover, servers } = summary;
  const primaryFirst = servers[0].role === 'primary';
  const technical = [
    ['Papel gravado', cluster.nodeRole], ['Conjunto (cluster ID)', cluster.identity?.clusterId || '-'],
    ['Proteção (guard)', `${guard.status || '-'}: ${guard.reason || '-'}`], ['Servidor ativo gravado', guard.activeNode || 'não definido'],
    ['Pode ficar com o endereço', guard.canHoldVip ? 'sim' : 'não'], ['Pode atender a loja', guard.canServeProduction ? 'sim' : 'não'], ['Pode ser promovido', guard.canPromote ? 'sim' : 'não'],
    ['Endereço da loja (VIP)', cluster.vip || 'não configurado'], ['Keepalived', cluster.keepalived?.enabled ? `ativo, prioridade ${cluster.keepalived.priority || '-'}` : 'não configurado'],
    ['IP real deste servidor', networkImpact.current?.cidr || '-'], ['Placa de rede', networkImpact.current?.interface || '-'],
    ['Última cópia (sync)', cluster.sync?.lastEvent?.createdAt ? `${cluster.sync.status}, ${formatDateTime(cluster.sync.lastEvent.createdAt)}` : cluster.sync?.status || '-'],
    ['Último restore conferido', formatDateTime(cluster.sync?.tronfireStandby?.latestValidatedAt)]
  ];
  return (
    <div className="space-y-5">
      <StatusHeadline headline={headline} />
      <ProblemList problems={problems} onFollow={onFollow} />
     <div className="grid gap-4 lg:grid-cols-3">
        <Answer question="Quem está atendendo a loja?" level={serving.level} value={serving.text} detail={serving.detail} />
        <Answer question="A cópia no reserva está pronta?" level={copy.level} value={copy.text} detail={copy.detail} />
        <Answer question={primaryDown ? 'O principal parou. O que acontece agora?' : 'Se o principal cair agora, o que acontece?'} level={takeover.level} value={takeover.automatic ? 'O reserva assume' : takeover.automatic === false ? (primaryDown ? 'Precisa de um técnico' : 'A loja para') : 'Não confirmado'} detail={takeover.text} />
      </div>
      <Card title="Os dois servidores" icon={Server}>
        <div className="flex flex-col items-stretch gap-3 md:flex-row md:items-center">
          <HaServer server={servers[0]} />
          <div className="shrink-0 text-center text-xs text-slate-500 md:w-28">{primaryFirst ? <><div>cópia a cada 3 min</div><div aria-hidden="true" className="text-xl md:hidden">↓</div><div aria-hidden="true" className="hidden text-xl md:block">→</div></> : 'sem principal definido'}</div>
          <HaServer server={servers[1]} />
        </div>
      </Card>
      <details className="rounded-lg border border-slate-200 bg-white p-4 shadow-soft">
        <summary className="cursor-pointer text-sm font-semibold text-slate-900">O que significa cada termo</summary>
        <dl className="mt-3 grid gap-3 text-sm md:grid-cols-2">{glossary.map(([term, text]) => <div key={term}><dt className="font-medium text-slate-950">{term}</dt><dd className="text-slate-600">{text}</dd></div>)}</dl>
      </details>
      <details className="rounded-lg border border-slate-200 bg-white p-4 shadow-soft">
        <summary className="cursor-pointer text-sm font-semibold text-slate-900">Detalhes técnicos (para o suporte)</summary>
        <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm md:grid-cols-2">{technical.map(([label, value]) => <div key={label} className="flex justify-between gap-4 border-b border-slate-100 pb-2"><dt className="text-slate-500">{label}</dt><dd className="min-w-0 break-words text-right font-medium text-slate-950">{value}</dd></div>)}</dl>
      </details>
    </div>
  );
}

const timelineDot = { ok: 'bg-green-600', info: 'bg-sky-600', warning: 'bg-amber-500', critical: 'bg-red-600' };

function HaHistory({ query }) {
  const items = haTimeline(query.data?.events || []);
  return (
    <Card title="O que aconteceu neste servidor" icon={Clock}>
      <p className="mb-4 text-sm text-slate-500">Do mais recente para o mais antigo. Cada servidor guarda o próprio histórico: em um incidente, compare com o do outro. As cópias que dão certo não aparecem.</p>
      {query.isError ? <Notice level="warning">Não foi possível carregar o histórico: {query.error.message}</Notice> : query.isPending ? <div className="text-sm text-slate-500">Carregando...</div> : items.length ? (
        <ol className="max-h-[36rem] overflow-auto">
          {items.map(item => (
            <li key={item.id} className="flex gap-3 border-b border-slate-100 py-2.5 text-sm last:border-0">
              <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${timelineDot[item.level]}`} title={levelText[item.level]} />
              <span className="w-36 shrink-0 tabular-nums text-slate-500">{formatDateTime(item.at)}</span>
              <span className="min-w-0 flex-1 break-words text-slate-900">{item.text}{item.count > 1 ? <span className="text-slate-500"> ({item.count} vezes, desde {formatDateTime(item.since)})</span> : null}</span>
            </li>
          ))}
        </ol>
      ) : <Notice level="unknown">Nenhum acontecimento registrado.</Notice>}
    </Card>
  );
}

function Check({ state, children }) {
  const Icon = state === true ? CheckCircle2 : state === false ? XCircle : AlertTriangle;
  return <li className="flex items-start gap-2"><Icon className={`mt-0.5 h-4 w-4 shrink-0 ${state === true ? 'text-green-600' : state === false ? 'text-red-600' : 'text-amber-600'}`} /><span>{children}</span></li>;
}

function HaSwitch({ summary, role, guard, reason, onReason, onAllow, onBlock, onActivate, onRecovery, pending, error, done, onOpen }) {
  if (!summary) return null;
  const other = summary.servers.find(item => !item.here);
  const here = summary.servers.find(item => item.here);
  const otherServing = other.role === 'primary' && other.online !== false;
  const otherActive = guard.returnedFormerPrimary || (other.role === 'primary' && other.address === true);
  const needReason = !String(reason || '').trim();
  const waiting = role === 'primary' && guard.localActivationRequired && !guard.localActivationValid;
  const servingHere = role === 'primary' && !waiting && !otherActive;
  return (
    <div className="space-y-5">
      <Notice level={role === 'primary' ? 'info' : 'unknown'}>Você está em <b>{here.name}</b>, que hoje é: <b>{roleText(role)}</b>. As ações abaixo valem para este servidor.</Notice>
      <label className="block rounded-lg border border-slate-200 bg-white p-4 shadow-soft">
        <span className="text-sm font-medium text-slate-900">Motivo (fica no histórico)</span>
        <input value={reason} onChange={event => onReason(event.target.value)} placeholder="Ex.: principal queimou a fonte, sem previsão de volta" className="mt-2 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100" />
        {needReason ? <span className="mt-1 block text-xs text-slate-500">Preencha para liberar os botões.</span> : null}
      </label>
      {done ? <Notice level="ok">{done}</Notice> : null}
      {error ? <Notice level="critical">Não foi feito: {error.message}</Notice> : null}
      {role === 'standby' ? (
        <Card title="Assumir a loja com este servidor" icon={GitBranch}>
          <p className="mb-3 text-sm text-slate-600">Use quando o principal parou e não vai voltar logo, ou em uma manutenção combinada. Confira antes:</p>
          <ul className="mb-4 grid gap-2 text-sm text-slate-700">
            <Check state={other.online === null ? null : !otherServing}>{other.online === null ? 'Não sei se o principal está ligado. Confira no local.' : otherServing ? `O principal (${other.name}) está respondendo. Desligue-o antes, para os dois não atenderem ao mesmo tempo.` : 'O principal não está respondendo.'}</Check>
            <Check state={summary.copy.ready}>{summary.copy.ready ? `A cópia dos bancos está pronta: ${summary.copy.detail}.` : summary.copy.ready === false ? `A cópia dos bancos não está pronta: ${summary.copy.detail}. Promover agora pode perder vendas.` : 'Não foi possível conferir a cópia dos bancos.'}</Check>
          </ul>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-md border border-slate-200 p-3 text-sm">
              <div className="font-semibold text-slate-900">1. Liberar a troca</div>
              <p className="mt-1 text-slate-600">{guard.canPromote ? 'Já está liberada.' : 'Ainda não muda nada na loja. Só destrava o passo 2.'}</p>
              <button type="button" disabled={pending || needReason} onClick={guard.canPromote ? onBlock : onAllow} className="mt-3 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">{guard.canPromote ? 'Bloquear de novo' : 'Liberar a troca'}</button>
            </div>
            <div className="text-sm">
              <div className="mb-2 font-semibold text-slate-900">2. Promover este servidor</div>
              <ConfirmAction label="Promover a principal" icon={ShieldCheck} confirmation={otherServing || summary.copy.ready !== true ? 'PROMOVER MESMO ASSIM' : 'PROMOVER'} tone={otherServing || summary.copy.ready !== true ? 'red' : 'amber'} disabled={pending || needReason || !guard.canPromote} onConfirm={onActivate} />
            </div>
          </div>
        </Card>
      ) : null}
      {role === 'primary' ? (
        <Card title="Confirmar este servidor como principal" icon={ShieldCheck}>
          {otherActive ? <Notice level="critical">Não confirme: {guard.returnedFormerPrimary ? guard.activeNode : other.name} já está atendendo a loja. Coloque este servidor em recuperação, logo abaixo.</Notice>
            : waiting ? (
              <>
                <p className="mb-3 text-sm text-slate-600">É pedido depois de religar o servidor. Antes, abra o painel do outro servidor e veja se ele não assumiu como principal.</p>
                <ConfirmAction label="Confirmar como principal" icon={ShieldCheck} confirmation="CONFIRMAR PRINCIPAL" tone="amber" disabled={pending || needReason} onConfirm={onActivate} />
              </>
            ) : <Notice level="ok">Já está confirmado e liberado para atender. Não é preciso fazer nada.</Notice>}
        </Card>
      ) : null}
      {role === 'recovery' ? <Notice level="info">Este servidor já está em recuperação. Quando a cópia dos bancos estiver pronta, mude o papel para Reserva em "Configuração".</Notice> : (
        <Card title="Colocar este servidor em recuperação" icon={XCircle}>
          <p className="mb-3 text-sm text-slate-600">Use em um servidor que voltou de uma parada enquanto o outro atendia. Ele fica bloqueado até receber uma cópia nova dos bancos.</p>
          {servingHere ? <div className="mb-3"><Notice level="critical">Este servidor está atendendo a loja. Se for colocado em recuperação agora, os caixas perdem o sistema.</Notice></div> : null}
          <ConfirmAction label="Colocar em recuperação" icon={XCircle} confirmation={servingHere ? 'PARAR A LOJA' : 'RECUPERACAO'} tone="red" disabled={pending || needReason} onConfirm={onRecovery} />
        </Card>
      )}
      <Card title="Outras situações" icon={Clock}>
        <ul className="grid gap-3 text-sm text-slate-700">
          <li><b>Vou reiniciar o principal e não quero que o reserva assuma.</b> Suspenda a troca automática em <button type="button" className="font-medium text-sky-700 underline" onClick={() => onOpen({ view: 'maintenance' })}>Manutenção</button> e reative no final.</li>
          <li><b>Quero devolver a loja ao servidor original.</b> Não é obrigatório: o reserva que assumiu pode continuar como principal. Se precisar, use o Failback em Manutenção, com a casa fechada.</li>
          <li><b>Faltou energia nos dois.</b> Ligue primeiro o principal, espere ele atender e só depois ligue o reserva.</li>
        </ul>
      </Card>
    </div>
  );
}

function ClusterView({ dashboard, loading, onOpen }) {
  const queryClient = useQueryClient();
  const cluster = dashboard.cluster;
  const identityQuery = useQuery({ queryKey: ['node-identity'], queryFn: () => api('/api/node-identity') });
  const lockQuery = useQuery({ queryKey: ['cluster-lock'], queryFn: () => api('/api/cluster/lock') });
  const guardQuery = useQuery({ queryKey: ['cluster-guard'], queryFn: () => api('/api/cluster/guard'), refetchInterval: 5000 });
  const syncQuery = useQuery({ queryKey: ['ha-sync-settings'], queryFn: () => api('/api/cluster/sync'), refetchInterval: 10000 });
  const [networkProposal, setNetworkProposal] = useState('');
  const networkImpactQuery = useQuery({
    queryKey: ['cluster-network-impact', networkProposal],
    queryFn: () => api(`/api/cluster/network-impact${networkProposal ? `?proposed=${encodeURIComponent(networkProposal)}` : ''}`),
    refetchInterval: 10000
  });
  const identity = identityQuery.data || cluster.identity || {};
  const lock = lockQuery.data || cluster.lock || {};
  const guard = guardQuery.data || cluster.guard || {};
  const networkImpact = networkImpactQuery.data || {};
  const sync = syncQuery.data || {};
  const [form, setForm] = useState(null);
  const [lockForm, setLockForm] = useState(null);
  const [syncForm, setSyncForm] = useState(null);
  const [vipForm, setVipForm] = useState(null);
  const [syncJobId, setSyncJobId] = useState(null);
  const [clusterTab, setClusterTab] = useState('situation');
  const [selectedHaLog, setSelectedHaLog] = useState('');
  const values = form || {
    clusterId: identity.clusterId || 'local',
    nodeName: identity.nodeName || cluster.nodeName || 'servidor-01',
    nodeRole: identity.nodeRole || cluster.nodeRole || 'primary',
    deploymentMode: identity.deploymentMode || cluster.mode || 'simple'
  };
  const isHaMode = values.deploymentMode === 'ha';
  const lockValues = lockForm || {
    cluster: lock.cluster || values.clusterId,
    active_node: lock.active_node || (values.nodeRole === 'primary' ? values.nodeName : ''),
    this_node: lock.this_node || values.nodeName,
    allow_promotion: lock.allow_promotion === true,
    last_valid_standby: lock.last_valid_standby || '',
    reason: lock.reason || ''
  };
  const failover = cluster.failover || {};
  const [failoverForm, setFailoverForm] = useState(null);
  const failoverValues = failoverForm || {
    enabled: failover.enabled !== false,
    timeoutSeconds: failover.timeoutSeconds || 60,
    checkIntervalSeconds: failover.checkIntervalSeconds || 5,
    primaryHealthUrl: failover.primaryHealthUrl || ''
  };
  const syncValues = syncForm || {
    enabled: true,
    standbyHost: sync.standbyHost || '',
    sshUser: sync.sshUser || 'tronsoft',
    sshPort: sync.sshPort || 22,
    autoEnabled: true,
    syncMode: sync.syncMode || 'physical',
    intervalMinutes: 3,
    remoteBackupDir: sync.remoteBackupDir || '/opt/tronfire-storage/firebird/backups',
    remoteCatalogDir: sync.remoteCatalogDir || '/tmp/tronfire-catalog',
    backupDir: sync.backupDir || '/opt/tronfire-storage/firebird/backups',
    catalogDir: sync.catalogDir || '/opt/tronsoftos/state/tronfire-catalog'
  };
  const vipValues = vipForm || {
    interfaceName: cluster.keepalived?.interface || networkImpact.current?.interface || 'eth0',
    vipCidr: cluster.vipCidr || (cluster.vip ? `${cluster.vip}/24` : ''),
    routerId: Number(cluster.keepalived?.routerId || 51),
    authPass: '',
    nodeState: cluster.keepalived?.nodeState || 'BACKUP',
    priority: Number(cluster.keepalived?.priority || (values.nodeRole === 'primary' ? 150 : 100))
  };
  const saveMutation = useMutation({
    mutationFn: payload => fetch('/api/node-identity', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(async response => {
      if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
      return response.json();
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['node-identity'] });
      queryClient.invalidateQueries({ queryKey: ['cluster-guard'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const lockMutation = useMutation({
    mutationFn: payload => fetch('/api/cluster/lock', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(async response => {
      if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
      return response.json();
    }),
    onSuccess: data => {
      setLockForm({
        cluster: data.cluster || '',
        active_node: data.active_node || '',
        this_node: data.this_node || '',
        allow_promotion: data.allow_promotion === true,
        last_valid_standby: data.last_valid_standby || '',
        reason: data.reason || ''
      });
      queryClient.invalidateQueries({ queryKey: ['cluster-lock'] });
      queryClient.invalidateQueries({ queryKey: ['cluster-guard'] });
      queryClient.invalidateQueries({ queryKey: ['node-identity'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const blockMutation = useMutation({
    mutationFn: reason => postApi('/api/cluster/promotion/block', { reason }),
    onSuccess: data => {
      setLockForm({
        cluster: data.cluster || '',
        active_node: data.active_node || '',
        this_node: data.this_node || '',
        allow_promotion: data.allow_promotion === true,
        last_valid_standby: data.last_valid_standby || '',
        reason: data.reason || ''
      });
      queryClient.invalidateQueries({ queryKey: ['cluster-lock'] });
      queryClient.invalidateQueries({ queryKey: ['cluster-guard'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const activateMutation = useMutation({
    mutationFn: reason => postApi('/api/cluster/activate-local', { reason }),
    onSuccess: data => {
      if (data.lock) {
        setLockForm({
          cluster: data.lock.cluster || '',
          active_node: data.lock.active_node || '',
          this_node: data.lock.this_node || '',
          allow_promotion: data.lock.allow_promotion === true,
          last_valid_standby: data.lock.last_valid_standby || '',
          reason: data.lock.reason || ''
        });
      }
      queryClient.invalidateQueries({ queryKey: ['cluster-lock'] });
      queryClient.invalidateQueries({ queryKey: ['cluster-guard'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const recoveryMutation = useMutation({
    mutationFn: reason => postApi('/api/cluster/recovery-local', { reason }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['node-identity'] });
      queryClient.invalidateQueries({ queryKey: ['cluster-lock'] });
      queryClient.invalidateQueries({ queryKey: ['cluster-guard'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const syncMutation = useMutation({
    mutationFn: async payload => {
      const saved = await fetch('/api/cluster/sync', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      }).then(async response => {
        if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
        return response.json();
      });
      if (saved.enabled && saved.standbyHost) {
        await postApi('/api/cluster/sync/test-ssh', saved);
        return api('/api/cluster/sync');
      }
      return saved;
    },
    onSuccess: data => {
      setSyncForm(data);
      queryClient.invalidateQueries({ queryKey: ['ha-sync-settings'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const runSyncMutation = useMutation({
    mutationFn: () => postApi('/api/cluster/sync/run'),
    onSuccess: data => {
      setSyncJobId(data.job?.id || null);
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const syncJobQuery = useQuery({
    queryKey: ['ha-sync-job', syncJobId],
    queryFn: () => api(`/api/actions/${syncJobId}`),
    enabled: !!syncJobId,
    refetchInterval: query => query.state.data?.status === 'running' ? 1200 : false
  });
  const failoverMutation = useMutation({
    mutationFn: payload => fetch('/api/cluster/failover', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(async response => {
      if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
      return response.json();
    }),
    onSuccess: data => {
      setFailoverForm(data);
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const haLogsQuery = useQuery({
    queryKey: ['ha-sync-logs', selectedHaLog],
    queryFn: () => api(`/api/cluster/sync/logs${selectedHaLog ? `?file=${encodeURIComponent(selectedHaLog)}` : ''}`),
    enabled: clusterTab === 'history',
    refetchInterval: 15000
  });
  const timelineQuery = useQuery({
    queryKey: ['ha-timeline'],
    queryFn: () => api('/api/cluster/timeline'),
    enabled: clusterTab === 'history',
    refetchInterval: 15000
  });
  const vipMutation = useMutation({
    mutationFn: payload => postApi('/api/host/network/vip', payload),
    onSuccess: data => {
      setVipForm(previous => ({ ...(previous || vipValues), vipCidr: data.vipCidr || vipValues.vipCidr, authPass: '' }));
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['cluster-network-impact'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const setValue = (key, value) => setForm(previous => ({ ...(previous || values), [key]: value }));
  const setLockValue = (key, value) => setLockForm(previous => ({ ...(previous || lockValues), [key]: value }));
  const setFailoverValue = (key, value) => setFailoverForm(previous => ({ ...(previous || failoverValues), [key]: value }));
  const setSyncValue = (key, value) => setSyncForm(previous => ({ ...(previous || syncValues), [key]: value }));
  const setVipValue = (key, value) => setVipForm(previous => ({ ...(previous || vipValues), [key]: value }));
  const canManageSync = isHaMode && (guard.canServeProduction === true || values.nodeRole === 'primary');
  const canExportPairing = isHaMode && (guard.canServeProduction === true || values.nodeRole === 'primary');
  const canImportPairing = isHaMode && !canExportPairing && ['standby', 'recovery'].includes(values.nodeRole);
  const pairingImportMutation = useMutation({
    mutationFn: content => postApi('/api/cluster/pairing-file/import', { content }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
      queryClient.invalidateQueries({ queryKey: ['cluster-guard'] });
    }
  });
  const importPairingFile = event => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => pairingImportMutation.mutate(String(reader.result || ''));
    reader.readAsText(file);
    event.target.value = '';
  };
  const roleChanged = values.nodeRole !== (identity.nodeRole || cluster.nodeRole) || values.deploymentMode !== (identity.deploymentMode || cluster.mode);
  const clusterTabs = [
    { id: 'situation', label: 'Situação', icon: Activity },
    { id: 'history', label: 'Histórico', icon: Clock },
    { id: 'promotion', label: 'Trocar servidor', icon: GitBranch },
    ...(canManageSync ? [{ id: 'sync', label: 'Cópia para o reserva', icon: RefreshCw }] : []),
    { id: 'settings', label: 'Configuração', icon: ShieldCheck }
  ];
  const activeClusterTab = clusterTabs.some(item => item.id === clusterTab) ? clusterTab : 'situation';
  const summary = loading ? null : haSummary({ ...dashboard, cluster: { ...cluster, guard } }, { networkWarnings: networkImpact.warnings || [] });
  const follow = action => {
    if (!action) return;
    if (action.view) onOpen(action);
    else setClusterTab(action.tab);
  };
  const identityForm = (
    <Card title="Identificação deste servidor" icon={ShieldCheck}>
      <form
        className="grid gap-3 md:grid-cols-2"
        onSubmit={event => {
          event.preventDefault();
          if (!roleChanged) saveMutation.mutate(values);
        }}
      >
        <Field label="Nome do conjunto (cluster)" value={values.clusterId} onChange={value => setValue('clusterId', value)} placeholder="cliente-x" />
        <Field label="Nome deste servidor" value={values.nodeName} onChange={value => setValue('nodeName', value)} placeholder="servidor-01" />
        <label className="block">
          <span className="text-xs font-medium uppercase text-slate-500">Modo</span>
          <select value={values.deploymentMode} onChange={event => setValue('deploymentMode', event.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100">
            <option value="simple">Simples</option>
            <option value="ha">H.A.</option>
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-medium uppercase text-slate-500">Papel</span>
          <select value={values.nodeRole} onChange={event => setValue('nodeRole', event.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100">
            <option value="primary">Principal (primary)</option>
            <option value="standby">Reserva (standby)</option>
            <option value="recovery">Em recuperação (recovery)</option>
          </select>
        </label>
        <div className="md:col-span-2 flex flex-wrap items-center gap-3">
          {roleChanged ? (
            <div className="grid w-full gap-3">
              <Notice level="warning">Mudar o papel ou o modo altera quem pode atender a loja. {values.nodeRole === 'primary' && identity.nodeRole !== 'primary' ? 'Para este servidor assumir a loja, não mude aqui: use "Trocar servidor", que também prepara os bancos.' : 'Confirme antes em qual servidor a loja está vendendo.'}</Notice>
              <ConfirmAction label="Salvar a mudança de papel" icon={Save} confirmation="MUDAR PAPEL" tone="amber" disabled={saveMutation.isPending} onConfirm={() => saveMutation.mutate(values)} />
            </div>
          ) : (
          <button disabled={saveMutation.isPending} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            <Save className="h-4 w-4" />
            Salvar
          </button>
          )}
          {saveMutation.isSuccess ? <span className="text-sm text-green-700">Identificação salva.</span> : null}
          {saveMutation.isError ? <span className="text-sm text-red-700">{saveMutation.error?.message}</span> : null}
        </div>
      </form>
    </Card>
  );
  if (!isHaMode) {
    return (
      <div className="space-y-5">
        <Card title="Este servidor trabalha sozinho" icon={Server}>
          <p className="text-sm text-slate-700">Não há alta disponibilidade aqui: se este servidor parar, a loja fica sem sistema até ele voltar. Os backups continuam funcionando normalmente.</p>
          <p className="mt-2 text-sm text-slate-500">Para ter um servidor reserva, é preciso instalar um segundo servidor. Não mude o modo abaixo antes disso.</p>
        </Card>
        {identityForm}
      </div>
    );
  }
  return (
    <div className="space-y-5">
      <SubTabs items={clusterTabs} active={activeClusterTab} onChange={setClusterTab} />
      {activeClusterTab === 'situation' ? <HaSituation summary={summary} onFollow={follow} cluster={cluster} guard={guard} networkImpact={networkImpact} /> : null}
      {activeClusterTab === 'history' ? (
        <div className="space-y-5">
          <HaHistory query={timelineQuery} />
          <details className="rounded-lg border border-slate-200 bg-white p-4 shadow-soft">
            <summary className="cursor-pointer text-sm font-semibold text-slate-900">Registros técnicos da cópia (para o suporte)</summary>
            <div className="mt-4">
        <div className="grid gap-5 xl:grid-cols-[360px_1fr]">
          <Card title="Logs do Sync HA" icon={Terminal} action={<StatusPill value={haLogsQuery.data?.selected?.status || 'logs'} />}>
            <div className="mb-3 text-xs text-slate-500">
              Diretorio: <span className="font-mono">{haLogsQuery.data?.logDir || '-'}</span>
            </div>
            <div className="grid max-h-[34rem] gap-2 overflow-auto pr-1">
              {(haLogsQuery.data?.files || []).map(file => {
                const selected = (haLogsQuery.data?.selected?.name || selectedHaLog) === file.name;
                return (
                  <button
                    key={file.name}
                    type="button"
                    onClick={() => setSelectedHaLog(file.name)}
                    className={`rounded-md border px-3 py-2 text-left text-sm ${selected ? 'border-slate-900 bg-slate-950 text-white' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate font-mono text-xs">{file.name}</span>
                      <StatusPill value={file.status} />
                    </div>
                    <div className={`mt-1 text-xs ${selected ? 'text-slate-300' : 'text-slate-500'}`}>
                      {formatDateTime(file.modifiedAt)} · {formatBytes(file.size)}
                    </div>
                    {file.summary ? (
                      <pre className={`mt-2 max-h-16 overflow-hidden whitespace-pre-wrap text-xs ${selected ? 'text-slate-200' : 'text-slate-500'}`}>{file.summary}</pre>
                    ) : null}
                  </button>
                );
              })}
              {haLogsQuery.data && (haLogsQuery.data.files || []).length === 0 ? (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                  Nenhum log de Sync HA encontrado ainda.
                </div>
              ) : null}
              {haLogsQuery.isError ? (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                  {haLogsQuery.error.message}
                </div>
              ) : null}
            </div>
          </Card>
          <Card title={haLogsQuery.data?.selected?.name || 'Conteudo do log'} icon={Terminal} action={<button type="button" onClick={() => haLogsQuery.refetch()} className="inline-flex items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50"><RefreshCw className="h-3.5 w-3.5" />Atualizar</button>}>
            <pre className="min-h-[34rem] max-h-[calc(100vh-18rem)] overflow-auto rounded-md bg-slate-950 p-4 font-mono text-xs leading-5 text-slate-100">
              {haLogsQuery.isLoading ? 'Carregando logs...' : (haLogsQuery.data?.content || 'Selecione um log para visualizar.')}
            </pre>
          </Card>
        </div>
            </div>
          </details>
        </div>
      ) : null}
      {activeClusterTab === 'promotion' ? (
        <HaSwitch
          summary={summary}
          role={identity.nodeRole || cluster.nodeRole}
          guard={guard}
          reason={lockValues.reason}
          onReason={value => setLockValue('reason', value)}
          onAllow={() => lockMutation.mutate({ ...lockValues, allow_promotion: true })}
          onBlock={() => blockMutation.mutate(lockValues.reason || 'promocao bloqueada pelo TronSystem')}
          onActivate={() => activateMutation.mutate(lockValues.reason)}
          onRecovery={() => recoveryMutation.mutate(lockValues.reason)}
          pending={lockMutation.isPending || blockMutation.isPending || activateMutation.isPending || recoveryMutation.isPending}
          error={lockMutation.error || blockMutation.error || activateMutation.error || recoveryMutation.error}
          done={activateMutation.isSuccess ? 'Este servidor foi confirmado como principal.' : recoveryMutation.isSuccess ? 'Este servidor foi colocado em recuperação.' : null}
          onOpen={onOpen}
        />
      ) : null}
      {activeClusterTab === 'sync' ? (
      <Card title="Cópia para o reserva (sync)" icon={RefreshCw} action={<StatusPill value={sync.sshValidated ? 'automatico' : syncValues.standbyHost ? 'SSH pendente' : 'configurar'} />}>
        <form
          className="grid gap-3 md:grid-cols-2"
          onSubmit={event => {
            event.preventDefault();
            syncMutation.mutate({ ...syncValues, enabled: true, autoEnabled: true });
          }}
        >
          <div className="md:col-span-2 rounded-md border border-slate-200 bg-slate-50 p-3">
            <div className="grid gap-3 md:grid-cols-[1fr_220px]">
              <div>
                <div className="text-sm font-medium text-slate-950">{sync.sshValidated ? 'Sincronizacao automatica ativa' : 'Sincronizacao aguardando validacao SSH'}</div>
                <div className="mt-1 text-xs text-slate-500">
                  Os bancos vão deste servidor para o reserva a cada 3 minutos, sem parar a loja.
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm">
                <div className="text-xs font-medium uppercase text-slate-500">Intervalo</div>
                <div className="mt-1 font-semibold text-slate-950">3 minutos</div>
              </div>
            </div>
            {sync.sshValidated ? null : <div className="mt-2 text-xs text-slate-500">Importe o arquivo de pareamento no reserva. A permissão é testada sozinha.</div>}
          </div>
          <label className="block">
            <span className="text-xs font-medium uppercase text-slate-500">Modo de sincronismo</span>
            <select
              value={syncValues.syncMode}
              onChange={event => setSyncValue('syncMode', event.target.value)}
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100"
            >
              <option value="physical">Rápido: envia só o que mudou (nbackup + rsync)</option>
              <option value="backup_restore">Completo: backup validado + restauração</option>
            </select>
          </label>
          <Field label="IP do servidor reserva" value={syncValues.standbyHost} onChange={value => setSyncValue('standbyHost', value)} placeholder="10.0.0.2" />
          <details className="md:col-span-2">
            <summary className="cursor-pointer text-sm font-medium text-slate-700">Opções avançadas</summary>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
          <Field label="Usuario SSH" value={syncValues.sshUser} onChange={value => setSyncValue('sshUser', value)} placeholder="tronsoft" />
          <Field label="Porta SSH" type="number" value={syncValues.sshPort} onChange={value => setSyncValue('sshPort', Number(value || 22))} placeholder="22" />
          <Field label="Backups locais" value={syncValues.backupDir} onChange={value => setSyncValue('backupDir', value)} placeholder="/opt/tronfire-storage/firebird/backups" />
          <Field label="Destino backups standby" value={syncValues.remoteBackupDir} onChange={value => setSyncValue('remoteBackupDir', value)} placeholder="/opt/tronfire-storage/firebird/backups" />
          <Field label="Catalogo local" value={syncValues.catalogDir} onChange={value => setSyncValue('catalogDir', value)} placeholder="/opt/tronsoftos/state/tronfire-catalog" />
          <Field label="Destino catalogo standby" value={syncValues.remoteCatalogDir} onChange={value => setSyncValue('remoteCatalogDir', value)} placeholder="/tmp/tronfire-catalog" />
            </div>
          </details>
          <div className="md:col-span-2 flex flex-wrap items-center gap-3">
            <button disabled={syncMutation.isPending} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              <Save className="h-4 w-4" />
              Salvar sync
            </button>
            <button type="button" disabled={runSyncMutation.isPending || syncJobQuery.data?.status === 'running' || sync.sshValidated !== true} onClick={() => runSyncMutation.mutate()} className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50">
              <RefreshCw className="h-4 w-4" />
              Sincronizar agora
            </button>
            <StatusPill value={sync.sshValidated ? 'SSH validado' : 'SSH pendente'} />
          </div>
          {syncMutation.isSuccess ? <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 md:col-span-2">Configuracao de sync salva.</div> : null}
          {runSyncMutation.isSuccess ? <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 md:col-span-2">Sync iniciado.</div> : null}
          {syncMutation.isError || runSyncMutation.isError ? <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 md:col-span-2">{syncMutation.error?.message || runSyncMutation.error?.message}</div> : null}
        </form>
        {syncJobQuery.data ? <InlineTerminal job={syncJobQuery.data} /> : null}
      </Card>
      ) : null}
      {activeClusterTab === 'settings' ? (
        <div className="space-y-5">
          <Notice level="info">Estas opções são usadas na instalação ou quando um servidor é trocado. No dia a dia, não é preciso mexer aqui.</Notice>
          <div className="grid items-start gap-5 xl:grid-cols-2">
            {identityForm}
      <Card title="Troca automática (failover)" icon={RefreshCw}>
        <form
          className="grid gap-3"
          onSubmit={event => {
            event.preventDefault();
            failoverMutation.mutate(failoverValues);
          }}
        >
          <Checkbox label="O reserva assume sozinho quando o principal cair" checked={failoverValues.enabled} onChange={value => setFailoverValue('enabled', value)} />
          <Field label="Endereço de verificação do principal (IP real, não o da loja)" value={failoverValues.primaryHealthUrl} onChange={value => setFailoverValue('primaryHealthUrl', value)} placeholder="http://192.168.1.10:8080/health" />
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Esperar antes de assumir (segundos)" type="number" value={failoverValues.timeoutSeconds} onChange={value => setFailoverValue('timeoutSeconds', Number(value || 60))} placeholder="60" />
            <Field label="Verificar a cada (segundos)" type="number" value={failoverValues.checkIntervalSeconds} onChange={value => setFailoverValue('checkIntervalSeconds', Number(value || 5))} placeholder="5" />
          </div>
          <div className="text-sm text-slate-500">{values.nodeRole === 'standby' ? 'Vale neste servidor, que é quem vigia o principal.' : 'Só tem efeito no servidor reserva. Para mudar, abra o painel dele.'}</div>
          <div className="flex flex-wrap items-center gap-3">
            <button disabled={failoverMutation.isPending} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              <Save className="h-4 w-4" />
              Salvar troca automática
            </button>
            {failoverMutation.isSuccess ? <StatusPill value="online" /> : null}
            {failoverMutation.isError ? <span className="text-sm text-red-700">{failoverMutation.error.message}</span> : null}
          </div>
        </form>
      </Card>

        <Card title="Pareamento dos dois servidores" icon={ShieldCheck}>
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="text-sm font-semibold text-slate-900">Arquivo do principal</div>
              <div className="mt-1 text-sm text-slate-500">
                {canExportPairing ? 'Exporte daqui e importe no painel do reserva. O arquivo contém senhas: não envie por mensagem e apague depois de usar.' : 'Importe aqui o arquivo exportado pelo principal. Ele contém senhas: apague depois de usar.'}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {canImportPairing ? (
                <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800">
                  <UploadCloud className="h-4 w-4" />
                  Importar arquivo
                  <input type="file" accept=".env,text/plain" className="hidden" onChange={importPairingFile} />
                </label>
              ) : null}
              {canExportPairing ? (
                <a href="/api/cluster/pairing-file" className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50">
                  <UploadCloud className="h-4 w-4" />
                  Exportar arquivo
                </a>
              ) : null}
            </div>
          </div>
          {!canExportPairing && !canImportPairing ? (
            <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
              O pareamento não está disponível na situação atual deste servidor.
            </div>
          ) : null}
          {pairingImportMutation.isSuccess ? (
            <div className="mt-4 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700">
              <div className="font-medium">{pairingImportMutation.data?.runtime?.verified ? 'Pareamento validado com sucesso.' : 'Pareamento importado.'}</div>
              <div className="mt-1">
                Chave SSH do primary: {pairingImportMutation.data?.sshKeyImported ? 'importada no authorized_keys' : 'nao encontrada no arquivo importado'}.
              </div>
              <div className="mt-1">{pairingImportMutation.data?.runtime?.verified ? 'Backend e worker recarregados. Firebird, PostgreSQL e Redis preservados.' : 'Validacao dos servicos ainda pendente.'}</div>
              {pairingImportMutation.data?.paths?.authorizedKeys ? (
                <div className="mt-1 truncate font-mono text-xs">{pairingImportMutation.data.paths.authorizedKeys}</div>
              ) : null}
              {pairingImportMutation.data?.keepalived ? (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={vipMutation.isPending}
                    onClick={() => vipMutation.mutate({
                      interfaceName: vipValues.interfaceName,
                      vipCidr: pairingImportMutation.data.keepalived.vipCidr,
                      routerId: pairingImportMutation.data.keepalived.routerId,
                      authPass: '',
                      nodeState: 'BACKUP',
                      priority: values.nodeRole === 'primary' ? 150 : 100
                    })}
                    className="inline-flex items-center justify-center gap-2 rounded-md bg-green-700 px-3 py-2 text-sm font-medium text-white hover:bg-green-800 disabled:opacity-50"
                  >
                    <Network className="h-4 w-4" />
                    Aplicar VIP importado neste no
                  </button>
                  <span className="text-xs text-green-800">
                    Usa {pairingImportMutation.data.keepalived.vipCidr}, interface {vipValues.interfaceName} e prioridade {values.nodeRole === 'primary' ? 150 : 100}.
                  </span>
                </div>
              ) : null}
              {vipMutation.isSuccess ? <div className="mt-2 text-sm font-medium">VIP aplicado. Reinicie TronSoftOS para recarregar as variaveis do no.</div> : null}
              {vipMutation.isError ? <div className="mt-2 text-sm text-red-700">{vipMutation.error.message}</div> : null}
            </div>
          ) : null}
          {pairingImportMutation.isError ? (
            <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {pairingImportMutation.error.message}
            </div>
          ) : null}
        </Card>

      <Card title="Endereço da loja (VIP)" icon={Network}>
        <form
          className="grid gap-3 md:grid-cols-2"
          onSubmit={event => {
            event.preventDefault();
          }}
        >
          <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-800 md:col-span-2">
            É o IP que os caixas usam. Endereço, Router ID e senha são iguais nos dois servidores e vêm no arquivo de pareamento. A placa de rede e a prioridade são de cada servidor.
          </div>
          <Field label="VIP/CIDR do cluster" value={vipValues.vipCidr} onChange={value => setVipValue('vipCidr', value)} placeholder="192.168.1.200/24" />
          <Field label="Router ID do cluster" type="number" value={vipValues.routerId} onChange={value => setVipValue('routerId', Number(value || 51))} placeholder="51" />
          <Field label="Senha VRRP do cluster" type="password" value={vipValues.authPass} onChange={value => setVipValue('authPass', value)} placeholder="importada do primary ou 6 a 32 caracteres" />
          <Field label="Interface local" value={vipValues.interfaceName} onChange={value => setVipValue('interfaceName', value)} placeholder="eth0, ens18" />
          <label className="block">
            <span className="text-xs font-medium uppercase text-slate-500">Papel Keepalived</span>
            <select value={vipValues.nodeState} onChange={event => setVipValue('nodeState', event.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100">
              <option value="MASTER">MASTER</option>
              <option value="BACKUP">BACKUP</option>
            </select>
          </label>
          <Field label="Prioridade local" type="number" value={vipValues.priority} onChange={value => setVipValue('priority', Number(value || 100))} placeholder="primary 150, standby 100" />
          <div className="md:col-span-2 flex flex-wrap items-center gap-3">
            <ConfirmAction label="Aplicar o endereço da loja" icon={Save} confirmation="APLICAR ENDERECO" tone="amber" disabled={vipMutation.isPending} onConfirm={() => vipMutation.mutate(vipValues)} />
            {vipMutation.isSuccess ? <StatusPill value="online" /> : null}
            {vipMutation.isError ? <span className="text-sm text-red-700">{vipMutation.error.message}</span> : null}
          </div>
          {vipMutation.data?.reloadRequired ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 md:col-span-2">
              Keepalived atualizado. Reinicie TronSoftOS e apps gerenciados para recarregar variaveis sincronizadas.
            </div>
          ) : null}
          <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 md:col-span-2">
            Normalmente o principal usa MASTER e prioridade 150; o reserva, BACKUP e prioridade 100.
          </div>
        </form>
      </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function BackupsView({ dashboard, loading, onOpen }) {
  const queryClient = useQueryClient();
  const [googleAuthPolling, setGoogleAuthPolling] = useState(false);
  const rcloneQuery = useQuery({ queryKey: ['rclone-settings'], queryFn: () => api('/api/backups/rclone') });
  const rclone = rcloneQuery.data || dashboard.backups.rclone || {};
  const driveConfigured = Boolean(rclone.remote && rclone.configConfigured);
  const centralGoogleQuery = useQuery({
    queryKey: ['central-google-oauth'],
    queryFn: () => api('/api/backups/google/central'),
    retry: false,
    refetchInterval: query => (googleAuthPolling && !driveConfigured && query.state.data?.configured !== false ? 5000 : false)
  });
  const centralGoogle = centralGoogleQuery.data || {};
  const remoteBackupsQuery = useQuery({ queryKey: ['rclone-remote-backups'], queryFn: () => api('/api/backups/rclone/remote-files'), enabled: driveConfigured, retry: false, staleTime: 30000 });
  const quota = dashboard.backups.quota;
  const uploadStatusQuery = useQuery({ queryKey: ['rclone-upload-status'], queryFn: () => api('/api/backups/rclone/upload-status'), refetchInterval: 30000 });
  const [tab, setTab] = useState('situation');
  const [rules, setRules] = useState(null);
  const [search, setSearch] = useState('');
  const googleAccountEmail = rclone.accountEmail || centralGoogle.account?.accountEmail || centralGoogle.accountEmail || '';
  const centralConnectedPendingApply = Boolean(centralGoogle.connected && !driveConfigured);
  const [downloadJobId, setDownloadJobId] = useState(null);
  const [centralApplyAttemptKey, setCentralApplyAttemptKey] = useState('');
  const values = {
    enabled: rclone.enabled || false,
    bin: rclone.bin || '/usr/bin/rclone',
    config: rclone.config || '/opt/tronsoftos/config/rclone/rclone.conf',
    remote: rclone.remote || 'gdrive',
    path: rclone.path || 'tronsoftos/backups',
    uploadOnlyRole: rclone.uploadOnlyRole || 'primary',
    bind: rclone.bind || '0.0.0.0',
    remoteRetentionDays: rclone.remoteRetentionDays || 3,
    cleanupBackupTrash: rclone.cleanupBackupTrash === true,
    configContent: ''
  };
  const refreshDrive = () => {
    for (const key of ['dashboard', 'rclone-settings', 'rclone-remote-backups', 'rclone-upload-status', 'central-google-oauth', 'events']) queryClient.invalidateQueries({ queryKey: [key] });
  };
  const centralApplyMutation = useMutation({
    mutationFn: () => postApi('/api/backups/google/central/apply', values),
    onSuccess: () => {
      setGoogleAuthPolling(false);
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['rclone-settings'] });
      queryClient.invalidateQueries({ queryKey: ['rclone-remote-backups'] });
      queryClient.invalidateQueries({ queryKey: ['central-google-oauth'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const uploadTestMutation = useMutation({
    mutationFn: async () => {
      if (!driveConfigured) {
        await postApi('/api/backups/google/central/apply', values);
      }
      return postApi('/api/backups/rclone/upload-test');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['rclone-settings'] });
      queryClient.invalidateQueries({ queryKey: ['rclone-remote-backups'] });
      queryClient.invalidateQueries({ queryKey: ['central-google-oauth'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const centralGoogleStartMutation = useMutation({
    mutationFn: () => postApi('/api/backups/google/central/start', { remote: values.remote, path: values.path }),
    onSuccess: data => {
      setGoogleAuthPolling(true);
      queryClient.invalidateQueries({ queryKey: ['events'] });
      queryClient.invalidateQueries({ queryKey: ['central-google-oauth'] });
      if (data.authUrl) window.open(data.authUrl, '_blank', 'noopener,noreferrer');
    }
  });
  // A autorizacao antiga precisa sair antes: com ela presente, a nova nao e aplicada aqui.
  const reconnectMutation = useMutation({
    mutationFn: async () => {
      await postApi('/api/backups/rclone/reset-auth');
      return postApi('/api/backups/google/central/start', { remote: values.remote, path: values.path });
    },
    onSuccess: data => {
      setGoogleAuthPolling(true);
      if (data.authUrl) window.open(data.authUrl, '_blank', 'noopener,noreferrer');
    },
    onSettled: () => refreshDrive()
  });
  const rulesMutation = useMutation({
    mutationFn: next => patchApi('/api/backups/rclone', { ...values, accountEmail: rclone.accountEmail, ...next }),
    onSuccess: () => {
      setRules(null);
      refreshDrive();
    }
  });
  const cleanupMutation = useMutation({
    mutationFn: () => postApi('/api/backups/rclone/cleanup'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['rclone-remote-backups'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const downloadMutation = useMutation({
    mutationFn: remotePath => postApi('/api/backups/rclone/download', { path: remotePath }),
    onSuccess: data => {
      setDownloadJobId(data.job?.id || null);
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const downloadJobQuery = useQuery({
    queryKey: ['rclone-download-job', downloadJobId],
    queryFn: () => api(`/api/actions/${downloadJobId}`),
    enabled: !!downloadJobId,
    refetchInterval: query => query.state.data?.status === 'running' ? 1200 : false
  });
  const centralApplyKey = `${googleAccountEmail || 'google'}|${values.remote}|${values.path}`;

  useEffect(() => {
    if (!centralConnectedPendingApply || centralApplyMutation.isPending || centralApplyAttemptKey === centralApplyKey) return;
    setCentralApplyAttemptKey(centralApplyKey);
    centralApplyMutation.mutate();
  }, [centralApplyKey, centralApplyAttemptKey, centralApplyMutation, centralConnectedPendingApply]);

  const remoteFiles = remoteBackupsQuery.data?.files || null;
  const waiting = loading || rcloneQuery.isPending || uploadStatusQuery.isPending || (driveConfigured && remoteBackupsQuery.isPending);
  const summary = driveSummary({
    rclone, quota, upload: uploadStatusQuery.data, central: centralGoogleQuery.data, centralError: centralGoogleQuery.isError,
    remoteFiles, localFiles: dashboard.backups.recentFiles || [], nodeRole: dashboard.cluster.nodeRole, loading: waiting
  });
  const { headline, problems, arrival, space, keep } = summary;
  const currentRules = { remoteRetentionDays: values.remoteRetentionDays, cleanupBackupTrash: values.cleanupBackupTrash, enabled: values.enabled, ...rules };
  const daysValid = Number.isInteger(currentRules.remoteRetentionDays) && currentRules.remoteRetentionDays >= 1 && currentRules.remoteRetentionDays <= 365;
  const beyond = daysValid && currentRules.remoteRetentionDays < values.remoteRetentionDays ? filesBeyond(remoteFiles, currentRules.remoteRetentionDays) : null;
  const deletes = Boolean((beyond && (beyond.count || !remoteFiles)) || (currentRules.cleanupBackupTrash && !values.cleanupBackupTrash));
  const shownFiles = (remoteFiles || []).filter(file => !file.name.endsWith('.manifest.json') && file.path.toLowerCase().includes(search.trim().toLowerCase()));
  const follow = action => action.view ? onOpen(action) : setTab(action.tab);
  const errorText = [centralGoogleStartMutation, centralApplyMutation, uploadTestMutation, reconnectMutation, cleanupMutation, rulesMutation].find(item => item.isError)?.error.message;
  const lastRun = uploadStatusQuery.data;

  return (
    <div className="space-y-5">
      <SubTabs
        items={[{ id: 'situation', label: 'Situação', icon: Activity }, { id: 'files', label: 'Backups no Drive', icon: Cloud }, { id: 'settings', label: 'Conta e regras', icon: Settings }]}
        active={tab}
        onChange={setTab}
      />
      {errorText ? <Notice level="critical">Não foi feito: {errorText}</Notice> : null}
      {tab === 'situation' ? (
        <>
          <StatusHeadline headline={headline} />
          {waiting ? null : <ProblemList problems={problems} onFollow={follow} />}
          {waiting ? null : (
            <div className="grid gap-4 lg:grid-cols-3">
              <Answer question="Os backups estão chegando?" level={arrival.level} value={arrival.text} detail={arrival.detail} />
              <Answer question="Há espaço no Drive?" level={space.level} value={space.text} detail={space.detail} />
              <Answer question="Por quanto tempo ficam guardados?" level={keep.level} value={keep.text} detail={keep.detail} />
            </div>
          )}
          {!waiting && space.folder !== null && space.total ? (
            <Card title="O que ocupa o Drive" icon={HardDrive}>
              <div className="flex h-3 gap-0.5 overflow-hidden rounded bg-slate-100" aria-hidden="true">
                {[[space.folder, 'bg-sky-600'], [space.trash, 'bg-amber-500'], [space.other, 'bg-slate-500']].map(([bytes, color]) => bytes ? <div key={color} className={color} style={{ width: `${bytes / space.total * 100}%` }} /> : null)}
              </div>
              <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
                {[['Backups', space.folder, 'bg-sky-600'], ['Lixeira', space.trash, 'bg-amber-500'], ['Outros arquivos da conta', space.other, 'bg-slate-500'], ['Livre', space.free, 'bg-slate-100 border border-slate-300']].map(([label, bytes, color]) => (
                  <div key={label} className="flex items-start gap-2"><span className={`mt-1 h-3 w-3 shrink-0 rounded-sm ${color}`} aria-hidden="true" /><div><dt className="text-slate-500">{label}</dt><dd className="font-semibold text-slate-950">{sizeText(bytes)}</dd></div></div>
                ))}
              </dl>
              {space.daily ? <p className="mt-3 text-sm text-slate-500">São cerca de {sizeText(space.daily)} de backup por dia.{space.maxDays >= 1 ? ` Nesse ritmo, cabem até ${space.maxDays} ${space.maxDays === 1 ? 'dia' : 'dias'} com folga.` : ''}</p> : null}
            </Card>
          ) : null}
          <Card title="Último envio automático" icon={Clock}>
            <p className="text-sm text-slate-700">
              {uploadStatusQuery.isPending ? 'Verificando...' : !lastRun?.ok ? 'Sem leitura do envio neste servidor.' : lastRun.running ? 'Enviando agora.' : lastRun.lastRunAt ? `${formatDateTime(lastRun.lastRunAt)}: ${lastRun.lastOk ? 'terminou sem erro' : 'falhou'}.` : 'Ainda não rodou desde que o servidor ligou.'}
            </p>
            {lastRun?.lastOk === false && lastRun.error ? <p className="mt-2 break-words text-sm text-slate-500">Mensagem do Google: {lastRun.error.message}</p> : null}
          </Card>
        </>
      ) : null}
      {tab === 'files' ? (
        <Card title="Backups guardados no Google Drive" icon={Cloud}>
          <p className="mb-3 text-sm text-slate-500">"Baixar" traz o arquivo para a pasta de backups deste servidor. Não restaura nem altera o banco em uso.</p>
          <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Procurar pelo nome do banco ou pela data no nome" aria-label="Procurar backup" className="mb-3 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100" />
          {remoteBackupsQuery.isError ? <Notice level="critical">Não foi possível listar o Drive: {remoteBackupsQuery.error.message}</Notice> : !driveConfigured ? <Notice level="warning">O Google Drive não está conectado.</Notice> : !remoteFiles ? <div className="text-sm text-slate-500">Carregando a lista...</div> : shownFiles.length ? (
            <>
              <div className="overflow-hidden rounded-md border border-slate-200">
                {shownFiles.slice(0, 100).map(file => (
                  <div key={file.path} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-100 px-3 py-2 text-sm last:border-0">
                    <span className="min-w-0 flex-1 basis-64 break-all font-medium">{file.path}</span>
                    <span className="w-20 text-right tabular-nums text-slate-500">{sizeText(file.size)}</span>
                    <span className="w-40 text-right tabular-nums text-slate-500">{formatDateTime(file.modifiedAt)}</span>
                    <button type="button" disabled={downloadMutation.isPending || downloadJobQuery.data?.status === 'running'} onClick={() => downloadMutation.mutate(file.path)} className="rounded-md border border-slate-200 px-2 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50">Baixar</button>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-slate-500">{shownFiles.length > 100 ? `Mostrando os 100 mais novos de ${shownFiles.length}. Use a busca para achar os outros.` : `${shownFiles.length} ${shownFiles.length === 1 ? 'backup' : 'backups'}`}</p>
            </>
          ) : <Notice level="unknown">{search ? 'Nenhum backup com esse nome.' : 'Nenhum backup no Drive.'}</Notice>}
          {downloadMutation.isError ? <div className="mt-3"><Notice level="critical">Não foi possível baixar: {downloadMutation.error.message}</Notice></div> : null}
          {downloadJobQuery.data ? <div className="mt-4"><InlineTerminal job={downloadJobQuery.data} /></div> : null}
        </Card>
      ) : null}
      {tab === 'settings' ? (
        <div className="grid items-start gap-5 xl:grid-cols-2">
          <Card title="Conta Google" icon={LogIn}>
            <dl className="grid gap-2 text-sm">
              <div className="flex flex-wrap justify-between gap-x-4"><dt className="text-slate-500">Situação</dt><dd className="font-medium text-slate-950">{driveConfigured ? 'Conectada' : centralApplyMutation.isPending ? 'Autorizada; aplicando neste servidor' : 'Não conectada'}</dd></div>
              <div className="flex flex-wrap justify-between gap-x-4"><dt className="text-slate-500">E-mail</dt><dd className="min-w-0 break-all font-medium text-slate-950">{googleAccountEmail || 'Não informado'}</dd></div>
              <div className="flex flex-wrap justify-between gap-x-4"><dt className="text-slate-500">Pasta</dt><dd className="min-w-0 break-all font-medium text-slate-950">{values.path}</dd></div>
            </dl>
            {googleAuthPolling && !driveConfigured ? <div className="mt-4"><Notice level="info">Conclua a autorização na página do Google. Esta tela se atualiza sozinha.</Notice></div> : null}
            <div className="mt-4 flex flex-wrap items-start gap-3">
              {!driveConfigured ? (
                <button type="button" disabled={centralGoogleStartMutation.isPending || centralGoogle.configured === false} onClick={() => centralGoogleStartMutation.mutate()} className="inline-flex items-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"><Cloud className="h-4 w-4" />Conectar conta Google</button>
              ) : (
                <button type="button" disabled={uploadTestMutation.isPending} onClick={() => uploadTestMutation.mutate()} className="inline-flex items-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"><UploadCloud className="h-4 w-4" />{uploadTestMutation.isPending ? 'Enviando...' : 'Fazer envio de teste'}</button>
              )}
            </div>
            {uploadTestMutation.isSuccess ? <div className="mt-3"><Notice level="ok">O teste chegou ao Drive. Ele envia só um arquivo pequeno, não os backups.</Notice></div> : null}
            {driveConfigured ? (
              <details className="mt-4 border-t border-slate-100 pt-4" open={problems.some(item => item.id === 'auth')}>
                <summary className="cursor-pointer text-sm font-semibold text-slate-900">Reconectar ou trocar a conta Google</summary>
                <p className="my-3 text-sm text-slate-600">A autorização atual é retirada e a página do Google abre para uma nova. Até você concluir, os backups ficam só neste servidor. Nada é apagado do Drive.</p>
                <ConfirmAction label="Reconectar conta Google" icon={RefreshCw} confirmation="RECONECTAR" tone="amber" disabled={reconnectMutation.isPending} onConfirm={() => reconnectMutation.mutate()} />
              </details>
            ) : null}
          </Card>
          <Card title="Regras de envio" icon={Settings}>
            <div className="grid gap-4 text-sm">
              <Checkbox label="Enviar os backups para o Google Drive" checked={currentRules.enabled} onChange={value => setRules({ ...rules, enabled: value })} />
              <Field label="Dias guardados no Drive (1 a 365)" type="number" value={rules?.remoteRetentionDays === null ? '' : currentRules.remoteRetentionDays} onChange={value => setRules({ ...rules, remoteRetentionDays: value === '' ? null : Number(value) })} />
              {space.maxDays >= 1 ? <p className="text-slate-500">Pelo tamanho atual dos backups, cabem até {space.maxDays} {space.maxDays === 1 ? 'dia' : 'dias'} com folga.</p> : null}
              <Checkbox label="Esvaziar da lixeira os backups vencidos" checked={currentRules.cleanupBackupTrash} onChange={value => setRules({ ...rules, cleanupBackupTrash: value })} />
              <p className="text-slate-500">Só apaga da lixeira backups desta pasta, mais velhos que os dias acima. As cópias do servidor não mudam.</p>
              {deletes ? <Notice level="warning">{beyond?.count ? `No próximo envio, ${beyond.count} ${beyond.count === 1 ? 'backup será apagado' : 'backups serão apagados'} do Drive (${sizeText(beyond.bytes)}), sem recuperação. ` : beyond && !remoteFiles ? 'No próximo envio, os backups mais velhos que isso serão apagados do Drive, sem recuperação. ' : ''}{currentRules.cleanupBackupTrash && !values.cleanupBackupTrash ? 'Os backups vencidos da lixeira também serão apagados de vez. ' : ''}Confira antes se há cópia no servidor.</Notice> : null}
              {!currentRules.enabled && values.enabled ? <Notice level="critical">Sem o envio, os backups ficam só neste servidor.</Notice> : null}
              {!driveConfigured ? <Notice level="unknown">Conecte a conta Google para mudar as regras.</Notice> : deletes || (!currentRules.enabled && values.enabled) ? (
                <ConfirmAction label="Salvar as regras" icon={Save} confirmation={deletes ? 'APAGAR ANTIGOS' : 'PARAR ENVIO'} tone="red" disabled={rulesMutation.isPending || !daysValid} onConfirm={() => rulesMutation.mutate(currentRules)} />
              ) : (
                <button type="button" disabled={!rules || rulesMutation.isPending || !daysValid} onClick={() => rulesMutation.mutate(currentRules)} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"><Save className="h-4 w-4" />Salvar as regras</button>
              )}
              {rulesMutation.isSuccess && !rules ? <Notice level="ok">Regras salvas. Valem a partir do próximo envio.</Notice> : null}
            </div>
          </Card>
          {driveConfigured ? (
            <details className="rounded-lg border border-red-200 bg-white p-4 shadow-soft xl:col-span-2">
              <summary className="cursor-pointer text-sm font-semibold text-red-700">Apagar todos os backups do Drive</summary>
              <p className="my-3 text-sm text-slate-700">Apaga <b>tudo</b> o que está em {values.path}{remoteFiles ? ` (${remoteFiles.length} arquivos, ${sizeText(space.folder ?? remoteFiles.reduce((sum, file) => sum + file.size, 0))})` : ''}, sem passar pela lixeira. Não dá para recuperar. Para liberar espaço, prefira reduzir os dias guardados. Depois, os backups recentes do servidor sobem de novo.</p>
              <ConfirmAction label="Apagar tudo do Drive" icon={Trash2} confirmation="APAGAR TUDO DO DRIVE" tone="red" disabled={cleanupMutation.isPending} onConfirm={() => cleanupMutation.mutate()} />
              {cleanupMutation.isSuccess ? <div className="mt-3"><Notice level="ok">{cleanupMutation.data.removed} arquivos apagados, {sizeText(cleanupMutation.data.freedBytes)} liberados.</Notice></div> : null}
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function DriveView() {
  const queryClient = useQueryClient();
  const driveQuery = useQuery({ queryKey: ['drive-settings'], queryFn: () => api('/api/drive'), refetchInterval: 15000 });
  const drive = driveQuery.data || {};
  const settings = drive.settings || {};
  const mounts = drive.mounts || [];
  const sambaShares = drive.sambaShares || [];
  const displayedSambaShares = sambaShares.length || !settings.path ? sambaShares : [{
    name: settings.shareName || 'tronsystem-drive',
    path: settings.path,
    available: false,
    authMode: settings.sambaAuthMode || 'protected',
    validUsers: settings.sambaUsername || '',
    managed: true,
    kind: 'tronsystem'
  }];
  const [form, setForm] = useState(null);
  const [shareForms, setShareForms] = useState({});
  const values = form || {
    enabled: settings.enabled || false,
    shareName: settings.shareName || 'tronsystem-drive',
    mountPath: settings.mountPath || '',
    directoryName: settings.directoryName || 'drive',
    quotaGb: settings.quotaGb || 0,
    sambaEnabled: settings.sambaEnabled !== false,
    sambaAuthMode: settings.sambaAuthMode || 'protected',
    sambaUsername: settings.sambaUsername || 'tronsystem',
    sambaPassword: ''
  };
  const selectedMount = mounts.find(item => item.target === values.mountPath) || drive.selectedMount || null;
  const setValue = (key, value) => setForm(previous => ({ ...(previous || values), [key]: value }));
  const setShareValue = (name, key, value) => setShareForms(previous => ({ ...previous, [name]: { ...(previous[name] || {}), [key]: value } }));
  const saveMutation = useMutation({
    mutationFn: payload => fetch('/api/drive', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(async response => {
      if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
      return response.json();
    }),
    onSuccess: data => {
      setShareForms({});
      setForm({
        enabled: data.settings.enabled,
        shareName: data.settings.shareName,
        mountPath: data.settings.mountPath,
        directoryName: data.settings.directoryName,
        quotaGb: data.settings.quotaGb,
        sambaEnabled: data.settings.sambaEnabled,
        sambaAuthMode: data.settings.sambaAuthMode || 'protected',
        sambaUsername: data.settings.sambaUsername || 'tronsystem',
        sambaPassword: ''
      });
      queryClient.invalidateQueries({ queryKey: ['drive-settings'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const saveShareSettings = share => {
    const shareForm = shareForms[share.name] || {};
    saveMutation.mutate({
      ...values,
      quotaGb: shareForm.quotaGb ?? settings.quotaGb ?? 0,
      sambaPassword: shareForm.sambaPassword || '',
      sambaEnabled: settings.sambaEnabled,
      sambaAuthMode: settings.sambaAuthMode || share.authMode || 'protected',
      sambaUsername: settings.sambaUsername || share.validUsers || values.sambaUsername,
      keepSambaPassword: !shareForm.sambaPassword
    });
  };
  const projectedPath = values.mountPath ? `${values.mountPath.replace(/\/+$/, '')}/${values.directoryName || 'drive'}`.replace('//', '/') : '-';
  const percent = selectedMount?.percentUsed ?? 0;

  return (
    <div className="space-y-5">
      <div className="grid gap-4 md:grid-cols-3">
        <Stat label="Compartilhamento" value={settings.enabled ? 'Ativo' : 'Desativado'} detail={settings.path || 'Nenhuma pasta configurada'} icon={HardDrive} tone={settings.enabled ? 'green' : 'slate'} />
        <Stat label="Discos encontrados" value={mounts.length} detail="pontos de montagem disponiveis" icon={Server} tone="sky" />
        <Stat label="Livre selecionado" value={selectedMount ? formatBytes(selectedMount.free) : '-'} detail={selectedMount ? `${formatBytes(selectedMount.total)} total` : 'selecione um disco'} icon={Gauge} tone={selectedMount?.free > 20 * 1024 * 1024 * 1024 ? 'green' : 'amber'} />
      </div>

      <Card title="Configurar compartilhamento" icon={HardDrive} action={<StatusPill value={settings.enabled ? 'online' : 'config'} />}>
        <div className="grid gap-5 xl:grid-cols-[1fr_0.9fr]">
          <div className="space-y-3">
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Prefira um HD ou particao dedicada para arquivos compartilhados. Evite misturar esses arquivos com banco de dados, backups do Firebird ou sistema.
            </div>
            <div className="grid gap-3">
              {driveQuery.isLoading ? (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-4 text-sm text-slate-500">Carregando discos...</div>
              ) : null}
              {!driveQuery.isLoading && mounts.length === 0 ? (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-4 text-sm text-slate-500">Nenhuma unidade foi carregada. Tente salvar para ver o erro detalhado do servidor.</div>
              ) : null}
              {mounts.map(mount => {
                const selected = mount.target === values.mountPath;
                return (
                  <button
                    key={`${mount.source}-${mount.target}`}
                    type="button"
                    onClick={() => setValue('mountPath', mount.target)}
                    className={`w-full rounded-md border p-3 text-left transition ${selected ? 'border-sky-400 bg-sky-50 ring-2 ring-sky-100' : 'border-slate-200 bg-white hover:border-slate-300'}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-950">
                          <HardDrive className="h-4 w-4 text-slate-500" />
                          {mount.target}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">{mount.source || 'origem nao identificada'} · {mount.fstype || 'fs'}</div>
                      </div>
                      <div className="text-right text-sm font-medium text-slate-950">{formatBytes(mount.free)} livre</div>
                    </div>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-200">
                      <div
                        className={`h-full rounded-full ${mount.percentUsed >= 85 ? 'bg-red-500' : mount.percentUsed >= 70 ? 'bg-amber-500' : 'bg-green-500'}`}
                        style={{ width: `${Math.min(100, Math.max(0, mount.percentUsed || 0))}%` }}
                      />
                    </div>
                    <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-slate-500">
                      <span>{formatBytes(mount.used)} usado de {formatBytes(mount.total)}</span>
                      <span>{mount.percentUsed ?? 0}% em uso</span>
                    </div>
                    {mount.warning ? <div className="mt-2 text-xs text-amber-700">{mount.warning}</div> : null}
                  </button>
                );
              })}
            </div>
          </div>

          <form
            className="space-y-4 rounded-md border border-slate-200 bg-slate-50 p-4"
            onSubmit={event => {
              event.preventDefault();
              saveMutation.mutate({ ...values, keepSambaPassword: !values.sambaPassword });
            }}
          >
            <ToggleSwitch
              label="Ativar compartilhamento"
              description="Salva a pasta escolhida para uso como compartilhamento local."
              icon={HardDrive}
              checked={values.enabled}
              onChange={value => setValue('enabled', value)}
              disabled={saveMutation.isPending}
            />
            <label className="block">
              <span className="text-xs font-medium uppercase text-slate-500">Unidade/disco</span>
              <select
                value={values.mountPath}
                onChange={event => setValue('mountPath', event.target.value)}
                disabled={saveMutation.isPending || mounts.length === 0}
                className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100 disabled:opacity-50"
              >
                <option value="">Selecione a unidade</option>
                {mounts.map(mount => (
                  <option key={`${mount.source}-${mount.target}`} value={mount.target}>
                    {mount.target} - {formatBytes(mount.free)} livre de {formatBytes(mount.total)}
                  </option>
                ))}
              </select>
            </label>
            <Field label="Nome do compartilhamento" value={values.shareName} onChange={value => setValue('shareName', value)} placeholder="tronsystem-drive" />
            <Field label="Pasta no disco" value={values.directoryName} onChange={value => setValue('directoryName', value)} placeholder="drive" />
            <Field label="Cota em GB" type="number" value={values.quotaGb} onChange={value => setValue('quotaGb', value)} placeholder="0 sem cota" />
            <ToggleSwitch
              label="Publicar via Samba"
              description="Publica a pasta na rede local para acesso por IP do servidor."
              icon={Network}
              checked={values.sambaEnabled}
              onChange={value => setValue('sambaEnabled', value)}
              disabled={saveMutation.isPending}
            />
            {values.sambaEnabled ? (
              <div className="rounded-md border border-slate-200 bg-white p-3">
                <div className="text-xs font-medium uppercase text-slate-500">Modo de acesso</div>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {[
                    { id: 'protected', label: 'Protegido', detail: 'Exige usuario e senha.' },
                    { id: 'public', label: 'Publico', detail: 'Permite acesso convidado.' }
                  ].map(option => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setValue('sambaAuthMode', option.id)}
                      className={`rounded-md border px-3 py-2 text-left text-sm transition ${values.sambaAuthMode === option.id ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'}`}
                    >
                      <div className="font-medium">{option.label}</div>
                      <div className={`mt-0.5 text-xs ${values.sambaAuthMode === option.id ? 'text-slate-300' : 'text-slate-500'}`}>{option.detail}</div>
                    </button>
                  ))}
                </div>
                {values.sambaAuthMode !== 'public' ? (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <Field label="Usuario Samba" value={values.sambaUsername} onChange={value => setValue('sambaUsername', value)} placeholder="tronsystem" autoComplete="username" />
                    <Field label="Senha Samba" type="password" value={values.sambaPassword} onChange={value => setValue('sambaPassword', value)} placeholder={settings.sambaUsername ? 'manter senha atual' : 'minimo 8 caracteres'} autoComplete="new-password" />
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm">
              <div className="text-xs font-medium uppercase text-slate-500">Caminho previsto</div>
              <div className="mt-1 break-all font-medium text-slate-950">{projectedPath}</div>
            </div>
            {selectedMount ? (
              <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600">
                Disco selecionado com {formatBytes(selectedMount.free)} livres. Uso atual: {percent}%.
              </div>
            ) : null}
            <button disabled={saveMutation.isPending} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              <Save className="h-4 w-4" />
              Salvar compartilhamento
            </button>
            {saveMutation.isSuccess ? <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700">Configuracao salva.</div> : null}
            {saveMutation.isError ? <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{saveMutation.error.message}</div> : null}
          </form>
        </div>
      </Card>

      <Card title="Pastas TronSystem no Samba" icon={Network} action={<StatusPill value={displayedSambaShares.some(share => share.available) ? 'online' : 'disabled'} />}>
        {displayedSambaShares.length === 0 ? (
          <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-4 text-sm text-slate-500">Nenhuma pasta do TronSystem publicada no Samba.</div>
        ) : (
          <div className="grid gap-3">
            {displayedSambaShares.map(share => {
              const isDriveShare = share.managed && share.name === settings.shareName;
              const status = share.available ? (share.authMode === 'public' ? 'Publico' : 'Protegido') : 'Indisponivel';
              const shareForm = shareForms[share.name] || {};
              const quotaGb = shareForm.quotaGb ?? settings.quotaGb ?? 0;
              return (
                <div key={`${share.name}-${share.path}`} className="rounded-md border border-slate-200 bg-white p-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="font-semibold text-slate-950">{share.name}</div>
                        <span className="rounded-md bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700">TronSystem</span>
                        <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${share.available ? 'bg-green-50 text-green-700' : 'bg-slate-100 text-slate-500'}`}>{status}</span>
                      </div>
                      <div className="mt-1 break-all text-sm text-slate-500">{share.path || 'sem caminho definido'}</div>
                      <div className="mt-1 text-xs text-slate-500">Cota: {Number(settings.quotaGb || 0) > 0 ? `${settings.quotaGb} GB` : 'sem cota'}</div>
                      {share.validUsers ? <div className="mt-1 text-xs text-slate-500">Usuarios: {share.validUsers}</div> : null}
                    </div>
                    {isDriveShare ? (
                      <div className="min-w-[220px]">
                        <ToggleSwitch
                          label={settings.sambaEnabled ? 'Publicado via Samba' : 'Publicar via Samba'}
                          description={settings.sambaEnabled ? 'Desative para remover da rede.' : 'Ative para exibir na rede.'}
                          icon={Network}
                          checked={settings.sambaEnabled}
                          onChange={value => saveMutation.mutate({ ...values, sambaEnabled: value, keepSambaPassword: true })}
                          disabled={saveMutation.isPending}
                        />
                      </div>
                    ) : null}
                  </div>
                  {isDriveShare ? (
                    <div className="mt-3 grid gap-3 border-t border-slate-100 pt-3 md:grid-cols-[minmax(140px,0.5fr)_minmax(180px,0.7fr)_auto]">
                      <Field
                        label="Alterar cota em GB"
                        type="number"
                        value={quotaGb}
                        onChange={value => setShareValue(share.name, 'quotaGb', value)}
                        placeholder="0 sem cota"
                      />
                      {settings.sambaAuthMode !== 'public' ? (
                        <Field
                          label="Alterar senha Samba"
                          type="password"
                          value={shareForm.sambaPassword || ''}
                          onChange={value => setShareValue(share.name, 'sambaPassword', value)}
                          placeholder="nova senha"
                          autoComplete="new-password"
                        />
                      ) : (
                        <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500">Senha indisponivel no modo publico.</div>
                      )}
                      <div className="flex items-end">
                        <button
                          type="button"
                          disabled={saveMutation.isPending}
                          onClick={() => saveShareSettings(share)}
                          className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          <Save className="h-4 w-4" />
                          Salvar ajustes
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

function CloudflareView({ dashboard }) {
  const queryClient = useQueryClient();
  const cloudflareQuery = useQuery({ queryKey: ['cloudflare-settings'], queryFn: () => api('/api/cloudflare') });
  const cloudflare = cloudflareQuery.data || dashboard.cloudflare || {};
  const [form, setForm] = useState(null);
  const values = form || {
    enabled: cloudflare.enabled || false,
    tunnelToken: ''
  };
  const saveMutation = useMutation({
    mutationFn: payload => fetch('/api/cloudflare', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(async response => {
      if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
      return response.json();
    }),
    onSuccess: data => {
      setForm({ ...data, tunnelToken: '' });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['cloudflare-settings'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const testMutation = useMutation({ mutationFn: () => postApi('/api/cloudflare/test') });
  const resetMutation = useMutation({
    mutationFn: () => postApi('/api/cloudflare/reset'),
    onSuccess: data => {
      setForm({ ...data, tunnelToken: '' });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['cloudflare-settings'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const setValue = (key, value) => setForm(previous => ({ ...(previous || values), [key]: value }));
  const busy = saveMutation.isPending || testMutation.isPending || resetMutation.isPending;
  return (
    <div className="max-w-5xl">
      <Card title="Cloudflare Tunnel" icon={Cloud} action={<StatusPill value={cloudflare.tokenConfigured ? 'online' : 'warning'} />}>
        <form
          className="grid gap-3 md:grid-cols-2"
          onSubmit={event => {
            event.preventDefault();
            saveMutation.mutate(values);
          }}
        >
          <div className="md:col-span-2">
            <Checkbox label="Habilitar Cloudflare Tunnel" checked={values.enabled} onChange={value => setValue('enabled', value)} />
          </div>
          <div className="md:col-span-2">
            <Field label="Token do Tunnel" type="password" value={values.tunnelToken} onChange={value => setValue('tunnelToken', value)} placeholder={cloudflare.tokenConfigured ? 'token ja configurado' : 'cole o token do tunnel'} autoComplete="off" />
          </div>
          <div className="flex flex-wrap items-center gap-3 md:col-span-2">
            <button disabled={busy} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              <Save className="h-4 w-4" />
              Salvar
            </button>
            <button type="button" disabled={busy} onClick={() => testMutation.mutate()} className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50">
              <RefreshCw className="h-4 w-4" />
              Validar tunnel
            </button>
            <button
              type="button"
              disabled={busy || !cloudflare.tokenConfigured}
              onClick={() => {
                if (window.confirm('Remover o token salvo e parar o connector Cloudflare Tunnel?')) {
                  resetMutation.mutate();
                }
              }}
              className="inline-flex items-center justify-center gap-2 rounded-md border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              <XCircle className="h-4 w-4" />
              Resetar token
            </button>
          </div>
          {saveMutation.isSuccess ? <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 md:col-span-2">Configuracao salva.</div> : null}
          {testMutation.isSuccess ? <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 md:col-span-2">{testMutation.data.message}</div> : null}
          {resetMutation.isSuccess ? <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 md:col-span-2">{resetMutation.data.message}</div> : null}
          {saveMutation.isError || testMutation.isError || resetMutation.isError ? <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 md:col-span-2">{saveMutation.error?.message || testMutation.error?.message || resetMutation.error?.message}</div> : null}
        </form>
      </Card>
    </div>
  );
}

function UpdatesView({ dashboard }) {
  const queryClient = useQueryClient();
  const [jobId, setJobId] = useState(null);
  const [targetBranch, setTargetBranch] = useState('main');
  const updateMutation = useMutation({
    mutationFn: payload => postApi('/api/maintenance/update', payload),
    onSuccess: data => {
      setJobId(data.job?.id || null);
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const jobQuery = useQuery({
    queryKey: ['update-job', jobId],
    queryFn: () => api(`/api/actions/${jobId}`),
    enabled: !!jobId,
    refetchInterval: query => query.state.data?.status === 'running' ? 1200 : false
  });
  const build = dashboard.build || dashboard.cluster?.build || {};
  const role = dashboard.cluster?.nodeRole || dashboard.cluster?.identity?.nodeRole || '-';
  const mode = dashboard.cluster?.mode || '-';
  const isHaMode = mode === 'ha';
  const standbyHost = dashboard.cluster?.sync?.standbyHost || '';
  const maintenanceBlock = dashboard.cluster?.failover?.maintenanceBlock || {};
  const busy = updateMutation.isPending || jobQuery.data?.status === 'running';
  const lastUpdateStatus = jobQuery.data?.status;
  const branchLabel = targetBranch === 'main' ? 'main' : 'dev';
  const branchConfirmation = `ATUALIZAR ${branchLabel.toUpperCase()}`;
  useEffect(() => {
    if (lastUpdateStatus && lastUpdateStatus !== 'running') {
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  }, [lastUpdateStatus, queryClient]);
  return (
    <div className="space-y-5">
      <div className="grid gap-4 lg:grid-cols-4">
        <Stat label="Versao atual" value={build.version || '-'} detail={build.buildNumber ? `Build ${build.buildNumber} • ${build.commit || 'commit desconhecido'}` : 'build nao informado'} icon={GitBranch} tone="slate" />
        <Stat label="Branch atual" value={build.branch || '-'} detail={build.generatedAt ? `detectado ${formatDateTime(build.generatedAt)}` : build.installedAt ? `instalado ${formatDateTime(build.installedAt)}` : 'instalacao nao informada'} icon={GitBranch} tone="sky" />
        <Stat label="Papel local" value={role} detail={mode} icon={ShieldCheck} tone={role === 'primary' ? 'green' : 'sky'} />
        <Stat label={isHaMode ? 'Standby HA' : 'Modo HA'} value={isHaMode ? (standbyHost || '-') : 'desativado'} detail={isHaMode ? (standbyHost ? 'sera bloqueado ao atualizar primary' : 'nao configurado') : 'servidor solo'} icon={Server} tone={isHaMode && standbyHost ? 'green' : 'slate'} />
      </div>

      {jobQuery.data ? <ActionTerminal job={jobQuery.data} /> : null}

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Atualizar TronSoftOS" icon={RefreshCw} action={<StatusPill value={busy ? 'running' : lastUpdateStatus || branchLabel} />}>
          <div className="space-y-3 text-sm text-slate-700">
            <label className="block">
              <span className="text-xs font-medium uppercase text-slate-500">Branch para atualizar</span>
              <select
                value={targetBranch}
                onChange={event => setTargetBranch(event.target.value)}
                disabled={busy}
                className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100 disabled:bg-slate-50 disabled:text-slate-500"
              >
                <option value="main">main - estavel</option>
                <option value="dev">dev - testes</option>
              </select>
            </label>
            <div className={`rounded-md border px-3 py-2 ${isHaMode ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-sky-200 bg-sky-50 text-sky-800'}`}>
              {isHaMode
                ? 'Em HA, atualize primeiro o standby. Ao atualizar o primary, o TronSoftOS bloqueia a promocao automatica no standby por manutencao planejada e libera novamente ao concluir.'
                : 'Servidor solo: a atualizacao sera feita somente neste host, sem bloqueio ou reativacao de failover.'}
            </div>
            <ol className="space-y-2">
              {(isHaMode ? [
                'Entrar em manutencao local',
                'Bloquear promocao automatica no standby quando este no for primary',
                `Baixar e aplicar a branch ${branchLabel}`,
                'Executar install.sh e migrations do TronFire',
                'Liberar o standby e reiniciar o servico TronSoftOS'
              ] : [
                `Baixar e aplicar a branch ${branchLabel}`,
                'Executar install.sh e migrations do TronFire',
                'Reiniciar o servico TronSoftOS'
              ]).map(item => (
                <li key={item} className="flex items-center gap-2"><span className="status-dot bg-slate-300" />{item}</li>
              ))}
            </ol>
            <ConfirmAction
              label={`Atualizar para ${branchLabel}`}
              icon={RefreshCw}
              confirmation={branchConfirmation}
              tone="amber"
              disabled={busy}
              onConfirm={({ confirmation }) => updateMutation.mutate({ confirmation, branch: targetBranch, timeoutMinutes: 30 })}
            />
            {updateMutation.isError ? <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{updateMutation.error.message}</div> : null}
          </div>
        </Card>
        {isHaMode ? <Card title="Trava de failover" icon={ShieldCheck} action={<StatusPill value={maintenanceBlock.active ? (maintenanceBlock.expired ? 'critical' : 'warning') : 'disabled'} />}>
          <div className="grid gap-3 text-sm">
            {[
              ['Status', maintenanceBlock.active ? 'ativo' : 'inativo'],
              ['Motivo', maintenanceBlock.reason || '-'],
              ['Inicio', maintenanceBlock.startedAt ? formatDateTime(maintenanceBlock.startedAt) : '-'],
              ['Limite', maintenanceBlock.expiresAt ? formatDateTime(maintenanceBlock.expiresAt) : '-'],
              ['Restante', maintenanceBlock.active && maintenanceBlock.remainingSeconds !== null ? `${maintenanceBlock.remainingSeconds}s` : '-']
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-4 border-b border-slate-100 pb-2">
                <span className="text-slate-500">{label}</span>
                <span className="text-right font-medium text-slate-950">{value}</span>
              </div>
            ))}
          </div>
          <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
            Se o prazo vencer, o standby continua sem promover automaticamente e gera alerta critico para decisao manual do tecnico.
          </div>
        </Card> : null}
      </div>
      {isHaMode ? <Card title="Ordem recomendada em HA" icon={Database}>
        <div className="grid gap-3 text-sm text-slate-700 md:grid-cols-2">
          <div className="rounded-md border border-slate-200 bg-white p-3">
            <div className="font-semibold text-slate-950">1. Standby</div>
            <div>Atualize o standby primeiro e confirme que voltou online na mesma branch/build.</div>
          </div>
          <div className="rounded-md border border-slate-200 bg-white p-3">
            <div className="font-semibold text-slate-950">2. Primary</div>
            <div>Atualize o primary depois. O standby recebe trava temporaria de failover durante a manutencao.</div>
          </div>
        </div>
      </Card> : null}
    </div>
  );
}

function EventsView() {
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [search, setSearch] = useState('');
  const eventsQuery = useQuery({ queryKey: ['events', 'history'], queryFn: () => api('/api/events?limit=500'), refetchInterval: 15000 });
  const rows = filterEvents(eventsQuery.data?.events || [], { onlyProblems, search });
  return (
    <Card title="O que aconteceu neste servidor" icon={Clock}>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Procurar" aria-label="Procurar evento" className="min-w-0 flex-1 basis-48 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100" />
        <Checkbox label="Só problemas e mudanças importantes" checked={onlyProblems} onChange={setOnlyProblems} />
      </div>
      {eventsQuery.isError ? <Notice level="critical">Não foi possível carregar: {eventsQuery.error.message}</Notice> : eventsQuery.isPending ? <div className="text-sm text-slate-500">Carregando...</div> : rows.length ? (
        <ol className="max-h-[36rem] overflow-auto">
          {rows.map(row => (
            <li key={row.id} className="flex flex-wrap gap-x-3 gap-y-1 border-b border-slate-100 py-2.5 text-sm last:border-0">
              <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${timelineDot[row.level]}`} title={levelText[row.level]} />
              <span className="w-40 shrink-0 tabular-nums text-slate-500">{formatDateTime(row.at)}</span>
              <details className="min-w-0 flex-1 basis-60">
                <summary className="cursor-pointer break-words text-slate-900">{row.text}</summary>
                <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md bg-slate-100 p-3 text-xs text-slate-700">{row.type}{'\n'}{JSON.stringify(row.details, null, 2)}</pre>
              </details>
            </li>
          ))}
        </ol>
      ) : <Notice level="unknown">{onlyProblems || search ? 'Nada encontrado com esse filtro.' : 'Nenhum evento registrado.'}</Notice>}
      <p className="mt-3 text-xs text-slate-500">Mostra os 500 mais recentes. Clique em uma linha para ver os detalhes técnicos.</p>
    </Card>
  );
}

function ConfirmAction({ label, icon: Icon, confirmation, tone = 'slate', disabled, onConfirm }) {
  const [value, setValue] = useState('');
  const ready = value.trim() === confirmation;
  const buttonClass = tone === 'red'
    ? 'bg-red-600 text-white hover:bg-red-700'
    : tone === 'amber'
      ? 'bg-amber-600 text-white hover:bg-amber-700'
      : 'bg-slate-950 text-white hover:bg-slate-800';
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
      <div className="mb-2 text-xs font-medium uppercase text-slate-500">Confirmação exigida</div>
      <Field label={`Digite ${confirmation}`} value={value} onChange={setValue} placeholder={confirmation} />
      <button
        type="button"
        disabled={disabled || !ready}
        onClick={() => {
          onConfirm({ confirmation });
          setValue('');
        }}
        className={`mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50 ${buttonClass}`}
      >
        {Icon ? <Icon className="h-4 w-4" /> : null}
        {label}
      </button>
    </div>
  );
}

function StrategyOption({ option, selected, onSelect }) {
  const tone = option.dangerous ? 'border-red-200 bg-red-50' : option.recommended ? 'border-green-200 bg-green-50' : 'border-slate-200 bg-white';
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full rounded-md border p-3 text-left transition hover:border-slate-300 ${selected ? 'ring-2 ring-slate-900' : ''} ${tone}`}
    >
      <div className="flex items-start gap-3">
        <span className={`mt-1 h-4 w-4 rounded-full border ${selected ? 'border-slate-950 bg-slate-950' : 'border-slate-300 bg-white'}`} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-slate-950">{option.label}</span>
            {option.recommended ? <span className="rounded border border-green-200 bg-green-50 px-2 py-0.5 text-xs font-medium text-green-700">Recomendado</span> : null}
            {option.dangerous ? <span className="rounded border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">Pode perder vendas</span> : null}
          </span>
          <span className="mt-1 block text-sm text-slate-600">{option.description}</span>
        </span>
      </div>
    </button>
  );
}

function FailbackAssistant({ dashboard, onPrepared }) {
  const queryClient = useQueryClient();
  const failbackQuery = useQuery({ queryKey: ['maintenance-failback'], queryFn: () => api('/api/maintenance/failback'), refetchInterval: 8000 });
  const data = failbackQuery.data || {};
  const cluster = data.cluster || dashboard.cluster || {};
  const vipStatus = cluster.vipStatus || {};
  const holder = vipStatus.holder || {};
  const strategies = data.strategies || [];
  const localAddress = data.local?.address || '';
  const remoteAddress = data.remote?.address || '';
  const [form, setForm] = useState(null);
  const values = form || {
    desiredPrimaryHost: localAddress || '',
    desiredStandbyHost: remoteAddress || '',
    strategy: 'sync_from_active',
    confirmation: ''
  };
  const selectedStrategy = strategies.find(item => item.id === values.strategy) || strategies[0] || {};
  const expectedConfirmation = values.strategy === 'force_selected_database' ? 'USAR BANCO DO SERVIDOR ESCOLHIDO' : 'PREPARAR FAILBACK';
  const confirmationReady = values.confirmation.trim() === expectedConfirmation;
  const setValue = (key, value) => setForm(previous => ({ ...(previous || values), [key]: value }));
  const mutation = useMutation({
    mutationFn: payload => postApi('/api/maintenance/failback/prepare', payload),
    onSuccess: result => {
      queryClient.invalidateQueries({ queryKey: ['maintenance'] });
      queryClient.invalidateQueries({ queryKey: ['maintenance-failback'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
      onPrepared?.(result);
    }
  });
  const maintenanceFailback = data.maintenance?.mode === 'failback' && data.maintenance?.active ? data.maintenance.failback : null;

  return (
    <div className="space-y-5">
      <Card title="Como está agora" icon={ShieldCheck} action={<StatusPill value={vipStatus.ok ? 'online' : vipStatus.reachable ? 'warning' : 'offline'} />}>
        <div className="grid gap-5 xl:grid-cols-2">
          <div className="grid gap-3 text-sm">
            {[
              ['Endereço da loja (VIP)', vipStatus.vip || cluster.vip || 'não configurado'],
              ['Quem atende a loja', holder.nodeName ? `${holder.nodeName} (${roleText(holder.nodeRole)})` : vipStatus.reachable ? 'servidor sem nome' : 'ninguém responde'],
              ['Este servidor', `${data.local?.nodeName || cluster.nodeName || '-'} (${roleText(data.local?.nodeRole || cluster.nodeRole)})`],
              ['IP deste servidor', data.local?.cidr || '-'],
              ['IP do outro servidor', remoteAddress || 'não configurado']
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-4 border-b border-slate-100 pb-2">
                <span className="text-slate-500">{label}</span>
                <span className="min-w-0 truncate text-right font-medium text-slate-950">{value}</span>
              </div>
            ))}
          </div>
          <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-800">
            Os dados certos são os do servidor que atende a loja agora. Na dúvida, use a opção recomendada, que copia a partir dele.
          </div>
        </div>
      </Card>

      <Card title="Como deve ficar" icon={GitBranch}>
        <form
          className="grid gap-4"
          onSubmit={event => {
            event.preventDefault();
            mutation.mutate(values);
          }}
        >
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="IP do servidor que será o principal" value={values.desiredPrimaryHost} onChange={value => setValue('desiredPrimaryHost', value)} placeholder="192.168.1.154" />
            <Field label="IP do servidor que será o reserva" value={values.desiredStandbyHost} onChange={value => setValue('desiredStandbyHost', value)} placeholder="192.168.1.149" />
          </div>
          <div>
            <div className="mb-2 text-xs font-medium uppercase text-slate-500">De onde vêm os dados do banco</div>
            <div className="grid gap-3">
              {strategies.map(option => (
                <StrategyOption
                  key={option.id}
                  option={option}
                  selected={values.strategy === option.id}
                  onSelect={() => setForm(previous => ({ ...(previous || values), strategy: option.id, confirmation: '' }))}
                />
              ))}
            </div>
          </div>
          {selectedStrategy.productionLocked !== false ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              A troca automática fica bloqueada até o banco ser conferido.
            </div>
          ) : (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              Perigoso: as vendas feitas no outro servidor enquanto ele atendia podem ser perdidas.
            </div>
          )}
          <Field label={`Para confirmar, digite ${expectedConfirmation}`} value={values.confirmation} onChange={value => setValue('confirmation', value)} placeholder={expectedConfirmation} />
          <div className="flex flex-wrap items-center gap-3">
            <button disabled={mutation.isPending || !confirmationReady || !values.desiredPrimaryHost || !values.desiredStandbyHost} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              <ShieldCheck className="h-4 w-4" />
              Preparar a volta
            </button>
            {mutation.isSuccess ? <StatusPill value="prepared" /> : null}
            {mutation.isError ? <span className="text-sm text-red-700">{mutation.error.message}</span> : null}
          </div>
        </form>
      </Card>

      {maintenanceFailback ? (
        <Card title="Volta preparada: próximos passos" icon={CheckCircle2} action={<StatusPill value={maintenanceFailback.productionLocked ? 'blocked' : 'warning'} />}>
          <div className="grid gap-3 text-sm">
            {[
              ['Será o principal', maintenanceFailback.desiredPrimaryHost],
              ['Será o reserva', maintenanceFailback.desiredStandbyHost],
              ['Dados do banco', maintenanceFailback.strategyLabel],
              ['Troca bloqueada até conferir', maintenanceFailback.productionLocked ? 'sim' : 'não'],
              ['Precisa conferir o banco', maintenanceFailback.requiresDatabaseValidation ? 'sim' : 'não']
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-4 border-b border-slate-100 pb-2">
                <span className="text-slate-500">{label}</span>
                <span className="text-right font-medium text-slate-950">{value}</span>
              </div>
            ))}
          </div>
          {maintenanceFailback.nextSteps?.length ? (
            <div className="mt-4 grid gap-2 text-sm">
              {maintenanceFailback.nextSteps.map((step, index) => (
                <div key={`${step}-${index}`} className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700">{step}</div>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}

function MaintenanceView({ dashboard, onOpen }) {
  const queryClient = useQueryClient();
  const maintenanceQuery = useQuery({ queryKey: ['maintenance'], queryFn: () => api('/api/maintenance'), refetchInterval: 10000 });
  const [tab, setTab] = useState('situation');
  const [jobId, setJobId] = useState(null);
  const diagnosticsQuery = useQuery({ queryKey: ['diagnostics'], queryFn: () => api('/api/diagnostics'), refetchInterval: 30000 });
  const databaseQuery = useQuery({ queryKey: ['dashboard-database'], queryFn: () => api('/api/dashboard/database'), refetchInterval: 30_000, retry: 1 });
  const actionMutation = useMutation({
    mutationFn: ({ path, confirmation }) => postApi(path, { confirmation }),
    onSuccess: data => {
      setJobId(data.job?.id || null);
      queryClient.invalidateQueries({ queryKey: ['maintenance'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const jobQuery = useQuery({
    queryKey: ['maintenance-job', jobId],
    queryFn: () => api(`/api/actions/${jobId}`),
    enabled: !!jobId,
    refetchInterval: query => query.state.data?.status === 'running' ? 1200 : false
  });
  const data = maintenanceQuery.data || {};
  const cluster = data.cluster || {};
  const sync = data.sync || {};
  const isHaMode = cluster.mode === 'ha';
  const busy = actionMutation.isPending || jobQuery.data?.status === 'running';
  const run = path => payload => actionMutation.mutate({ path, ...payload });
  const primary = cluster.nodeRole === 'primary';
  const tabs = [
    { id: 'situation', label: 'Situação', icon: Activity },
    { id: 'power', label: 'Reiniciar ou desligar', icon: Power },
    ...(isHaMode ? [{ id: 'ha', label: 'Pausar troca', icon: ShieldCheck }, { id: 'failback', label: 'Volta ao original', icon: GitBranch }] : []),
    { id: 'events', label: 'Eventos', icon: Clock },
    { id: 'settings', label: 'Ajustes', icon: Settings }
  ];
  const activeTab = tabs.some(item => item.id === tab) ? tab : 'situation';
  const health = healthSummary(diagnosticsQuery.isError ? null : diagnosticsQuery.data);
  const hold = holdReading(data);
  const power = powerChecks({ database: databaseQuery.isError ? null : databaseQuery.data, cluster, sync });
  const ready = Boolean(maintenanceQuery.data) && !maintenanceQuery.isError;

  return (
    <div className="space-y-5">
      <SubTabs items={tabs} active={activeTab} onChange={setTab} />
      {maintenanceQuery.isError ? <Notice level="critical">Não foi possível ler este servidor: {maintenanceQuery.error.message}</Notice> : null}
      {isHaMode && hold.active && !hold.canResume && activeTab !== 'ha' ? (
        <Notice level="warning">
          <b>A troca automática está pausada{hold.since ? ` desde ${formatDateTime(hold.since)}` : ''}.</b> Se o principal parar, o reserva não assume. <button type="button" className="font-semibold underline" onClick={() => setTab('ha')}>Ver detalhes</button>
        </Notice>
      ) : null}
      {jobQuery.data ? <ActionTerminal job={jobQuery.data} /> : null}
      {actionMutation.isError ? <Notice level="critical">Não foi feito: {actionMutation.error.message}</Notice> : null}

      {activeTab === 'situation' ? (
        <>
          <StatusHeadline headline={diagnosticsQuery.isPending ? { level: 'unknown', text: 'Verificando este servidor...' } : health.headline} />
          <ProblemList problems={health.problems} onFollow={onOpen} />
          <div className="grid gap-4 lg:grid-cols-3">
            <Stat label="Este servidor" value={cluster.nodeName || dashboard.cluster.nodeName || '-'} detail={isHaMode ? roleText(cluster.nodeRole) : 'Trabalha sozinho, sem reserva'} icon={Server} tone="sky" />
            <Stat label="Tempo ligado" value={formatDurationSeconds(dashboard.hostUptimeSeconds)} detail="desde a última vez que iniciou" icon={FileClock} tone="slate" />
            <Stat label="Hora do servidor" value={data.generatedAt ? new Date(data.generatedAt).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-'} detail={data.generatedAt ? new Date(data.generatedAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : 'sem leitura'} icon={Clock} tone="slate" />
          </div>
          <Card title="Verificações" icon={CheckCircle2} action={<button type="button" onClick={() => diagnosticsQuery.refetch()} disabled={diagnosticsQuery.isFetching} className="inline-flex items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />{diagnosticsQuery.isFetching ? 'Verificando' : 'Verificar de novo'}</button>}>
            {health.rows.length ? (
              <ul className="grid gap-2 text-sm">
                {health.rows.map(row => <Check key={row.id} state={row.level === 'ok' ? true : row.level === 'critical' ? false : null}><b className="font-medium text-slate-900">{row.label}</b>{row.level === 'ok' ? <span className="text-slate-500">: certo</span> : <span className="break-all text-slate-600">: {row.detail}</span>}</Check>)}
              </ul>
            ) : <Notice level="unknown">{diagnosticsQuery.isPending ? 'Verificando...' : `Sem leitura${diagnosticsQuery.error ? `: ${diagnosticsQuery.error.message}` : ''}`}</Notice>}
          </Card>
        </>
      ) : null}

      {activeTab === 'power' ? (
        <Card title="Reiniciar ou desligar este servidor" icon={Power}>
          <Notice level={power.stopsStore ? 'critical' : 'warning'}><b>{ready ? power.effect : 'Carregando os dados deste servidor...'}</b></Notice>
          <p className="mb-2 mt-4 text-sm font-medium text-slate-900">Confira antes</p>
          <ul className="mb-5 grid gap-2 text-sm text-slate-700">{power.checks.map(item => <Check key={item.id} state={item.state}>{item.text}</Check>)}</ul>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="text-sm">
              <div className="font-semibold text-slate-900">Reiniciar</div>
              <p className="mb-3 mt-1 text-slate-600">O servidor volta sozinho, normalmente em alguns minutos.{isHaMode && primary && sync.standbyHost ? ' Depois, reative a troca automática.' : ''}</p>
              <ConfirmAction label="Reiniciar o servidor" icon={RefreshCw} confirmation="REINICIAR HOST" tone="amber" disabled={busy || !ready} onConfirm={run('/api/maintenance/host/reboot')} />
            </div>
            <div className="text-sm">
              <div className="font-semibold text-slate-900">Desligar</div>
              <p className="mb-3 mt-1 text-slate-600">O servidor <b>não volta sozinho</b>. Alguém precisa apertar o botão dele na loja.</p>
              <ConfirmAction label="Desligar o servidor" icon={Power} confirmation="DESLIGAR HOST" tone="red" disabled={busy || !ready} onConfirm={run('/api/maintenance/host/poweroff')} />
            </div>
          </div>
        </Card>
      ) : null}

      {activeTab === 'ha' ? (
        <>
          <StatusHeadline headline={!ready ? { level: 'unknown', text: 'Verificando...' } : hold.active ? { level: 'warning', text: `A troca automática está pausada${hold.since ? ` desde ${formatDateTime(hold.since)}` : ''}` } : { level: 'info', text: 'Este servidor não registra nenhuma pausa na troca automática' }} />
          <Card title={hold.active ? 'Reativar a troca automática' : 'Pausar a troca automática'} icon={ShieldCheck}>
            <p className="mb-4 text-sm text-slate-600">{hold.active ? 'Reative assim que terminar a manutenção. Até lá, se o principal parar, a loja fica sem sistema.' : 'Use antes de uma manutenção no principal, para o reserva não assumir enquanto ele estiver fora. A loja não é afetada agora.'}</p>
            {!primary ? <Notice level="info">Isto é feito pelo painel do servidor principal.</Notice> : !sync.standbyHost ? <Notice level="warning">Nenhum servidor reserva está configurado.</Notice> : (
              <div className="grid items-start gap-4 md:grid-cols-2">
                {hold.active ? <ConfirmAction label="Reativar" icon={Play} confirmation="REATIVAR STANDBY" disabled={busy} onConfirm={run('/api/maintenance/standby/keepalived/start')} /> : <ConfirmAction label="Pausar" icon={Square} confirmation="SUSPENDER STANDBY" tone="amber" disabled={busy} onConfirm={run('/api/maintenance/standby/keepalived/stop')} />}
                {hold.active ? null : (
                  <details className="text-sm">
                    <summary className="cursor-pointer font-medium text-slate-700">O reserva acusa uma pausa que não aparece aqui</summary>
                    <p className="my-3 text-slate-600">Reativar é seguro: libera o reserva para assumir de novo.</p>
                    <ConfirmAction label="Reativar no reserva" icon={Play} confirmation="REATIVAR STANDBY" disabled={busy} onConfirm={run('/api/maintenance/standby/keepalived/start')} />
                  </details>
                )}
              </div>
            )}
          </Card>
          <details className="rounded-lg border border-slate-200 bg-white p-4 shadow-soft">
            <summary className="cursor-pointer text-sm font-semibold text-slate-900">Controle do endereço da loja neste servidor (Keepalived)</summary>
            <p className="my-3 text-sm text-slate-600">O Keepalived coloca o endereço da loja no servidor certo. Neste servidor, ele está: <b>{data.local?.keepalived === 'active' ? 'ativo' : data.local?.keepalived === 'inactive' ? 'parado' : 'sem leitura'}</b>. Use só com orientação do suporte ou quando a tela Cluster HA pedir.</p>
            {primary ? <div className="mb-3"><Notice level="critical">Este é o principal. Se o Keepalived parar aqui, os caixas perdem o endereço da loja.</Notice></div> : null}
            <div className="grid gap-3 md:grid-cols-2">
              <ConfirmAction label="Parar neste servidor" icon={Square} confirmation="SUSPENDER LOCAL" tone={primary ? 'red' : 'amber'} disabled={busy} onConfirm={run('/api/maintenance/local/keepalived/stop')} />
              <ConfirmAction label="Iniciar neste servidor" icon={Play} confirmation="REATIVAR LOCAL" disabled={busy} onConfirm={run('/api/maintenance/local/keepalived/start')} />
            </div>
          </details>
        </>
      ) : null}

      {activeTab === 'failback' ? (
        <>
          <Notice level="info">Não é obrigatório: o servidor que assumiu pode continuar como principal. Se precisar voltar, faça com a casa fechada. Esta tela <b>prepara e protege</b> a volta; ela não move a loja sozinha.</Notice>
          <FailbackAssistant dashboard={dashboard} />
        </>
      ) : null}
      {activeTab === 'events' ? <EventsView /> : null}
      {activeTab === 'settings' ? <SettingsView dashboard={dashboard} /> : null}
    </div>
  );
}

function NetworkSettings() {
  const queryClient = useQueryClient();
  const networkQuery = useQuery({ queryKey: ['host-network'], queryFn: () => api('/api/host/network') });
  const network = networkQuery.data;
  const currentInterface = network?.defaultInterface || network?.interfaces?.[0]?.name || 'eth0';
  const currentAddress = network?.interfaces?.find(item => item.name === currentInterface)?.addresses?.[0]?.cidr || '';
  const currentDns = network?.dns?.join(' ') || '1.1.1.1 8.8.8.8';
  const [form, setForm] = useState(null);
  const values = form || {
    interfaceName: currentInterface,
    addressCidr: currentAddress,
    gateway: network?.gateway || '',
    dns: network?.configured?.dns || currentDns,
    applyNow: false
  };
  const mutation = useMutation({
    mutationFn: payload => postApi('/api/host/network/static', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['host-network'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const setValue = (key, value) => setForm(previous => ({ ...(previous || values), [key]: value }));

  return (
    <Card title="Rede deste servidor" icon={Network} action={networkQuery.isFetching ? <StatusPill value="atualizando" /> : null}>
      <div className="grid gap-5 xl:grid-cols-[0.8fr_1.2fr]">
        <div className="space-y-3 text-sm">
          <div className="flex justify-between border-b border-slate-100 pb-2"><span className="text-slate-500">Interface atual</span><span className="font-medium">{currentInterface}</span></div>
          <div className="flex justify-between border-b border-slate-100 pb-2"><span className="text-slate-500">IP atual</span><span className="font-medium">{currentAddress || '-'}</span></div>
          <div className="flex justify-between border-b border-slate-100 pb-2"><span className="text-slate-500">Gateway</span><span className="font-medium">{network?.gateway || '-'}</span></div>
          <div className="flex justify-between gap-3 border-b border-slate-100 pb-2"><span className="text-slate-500">DNS solicitado</span><span className="min-w-0 break-words text-right font-medium">{mutation.data?.dnsState?.requested || network?.dnsState?.requested || '-'}</span></div>
          <div className="flex justify-between gap-3 border-b border-slate-100 pb-2"><span className="text-slate-500">DNS persistido</span><span className="min-w-0 break-words text-right font-medium">{network?.dnsState?.persisted || '-'}</span></div>
          <div className="flex justify-between gap-3 border-b border-slate-100 pb-2"><span className="text-slate-500">DNS ativo</span><span className="min-w-0 break-words text-right font-medium">{network?.dnsState?.active || '-'}</span></div>
          {network?.dnsState?.pending ? <div className="text-amber-700">DNS salvo difere do ativo. A interface pode precisar de reconexao ou reinicio.</div> : null}
          {networkQuery.isError ? <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-700">Nao foi possivel ler a rede do host.</div> : null}
        </div>
        <form
          className="grid gap-3 md:grid-cols-2"
          onSubmit={event => {
            event.preventDefault();
            mutation.mutate(values);
          }}
        >
          <div className="md:col-span-2"><Notice level="warning">Mudar o IP derruba os programas que usam o endereço atual, e este painel passa a abrir no endereço novo. Faça com a casa fechada.</Notice></div>
          <Field label="Interface" value={values.interfaceName} onChange={value => setValue('interfaceName', value)} placeholder="eth0" />
          <Field label="IP fixo/CIDR" value={values.addressCidr} onChange={value => setValue('addressCidr', value)} placeholder="192.168.1.50/24" />
          <Field label="Gateway" value={values.gateway} onChange={value => setValue('gateway', value)} placeholder="192.168.1.1" />
          <Field label="DNS" value={values.dns} onChange={value => setValue('dns', value)} placeholder="1.1.1.1 8.8.8.8" />
          <div className="md:col-span-2">
            <Checkbox label="Aplicar imediatamente" checked={values.applyNow} onChange={value => setValue('applyNow', value)} />
          </div>
          <div className="flex items-center gap-3 md:col-span-2">
            <button disabled={mutation.isPending} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              <Save className="h-4 w-4" />
              Salvar rede
            </button>
            {mutation.isSuccess ? <StatusPill value="online" /> : null}
            {mutation.isError ? <span className="text-sm text-red-700">{mutation.error.message}</span> : null}
          </div>
          {mutation.data?.reloadRequired ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 md:col-span-2">
              Arquivos de configuracao atualizados. Reinicie TronSoftOS e TronFire para carregar o novo IP.
            </div>
          ) : null}
          <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-800 md:col-span-2">
            Reiniciar ou recriar containers pelo TronSoftOS nao remove os dados persistentes. Firebird e PostgreSQL ficam em /opt/tronfire-storage.
          </div>
        </form>
      </div>
    </Card>
  );
}

function SmtpSettings() {
  const queryClient = useQueryClient();
  const smtpQuery = useQuery({ queryKey: ['smtp-settings'], queryFn: () => api('/api/settings/smtp') });
  const smtp = smtpQuery.data || {};
  const [form, setForm] = useState(null);
  const values = form || {
    enabled: smtp.enabled || false,
    host: smtp.host || '',
    port: smtp.port || 587,
    secure: smtp.secure || false,
    user: smtp.user || '',
    password: '',
    from: smtp.from || '',
    to: smtp.to || '',
    subjectPrefix: smtp.subjectPrefix || '[TronSoftOS]'
  };
  const mutation = useMutation({
    mutationFn: payload => fetch('/api/settings/smtp', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(async response => {
      if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
      return response.json();
    }),
    onSuccess: data => {
      setForm({ ...data, password: '' });
      queryClient.invalidateQueries({ queryKey: ['smtp-settings'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const setValue = (key, value) => setForm(previous => ({ ...(previous || values), [key]: value }));

  return (
    <Card title="SMTP / alertas por email" icon={UploadCloud} action={smtp.passwordConfigured ? <StatusPill value="online" /> : <StatusPill value="warning" />}>
      <form
        className="grid gap-3 md:grid-cols-2"
        onSubmit={event => {
          event.preventDefault();
          mutation.mutate(values);
        }}
      >
        <div className="md:col-span-2">
          <Checkbox label="Enviar alertas por email" checked={values.enabled} onChange={value => setValue('enabled', value)} />
        </div>
        <Field label="Servidor SMTP" value={values.host} onChange={value => setValue('host', value)} placeholder="smtp.exemplo.com.br" />
        <Field label="Porta" type="number" value={String(values.port)} onChange={value => setValue('port', Number(value))} placeholder="587" />
        <Field label="Usuario" value={values.user} onChange={value => setValue('user', value)} placeholder="alertas@cliente.com.br" />
        <Field label={smtp.passwordConfigured ? 'Senha nova (opcional)' : 'Senha'} type="password" value={values.password} onChange={value => setValue('password', value)} placeholder={smtp.passwordConfigured ? 'mantem atual se vazio' : ''} />
        <Field label="Remetente" value={values.from} onChange={value => setValue('from', value)} placeholder="TronSoftOS <alertas@cliente.com.br>" />
        <Field label="Destinatarios" value={values.to} onChange={value => setValue('to', value)} placeholder="suporte@revenda.com.br, cliente@empresa.com.br" />
        <Field label="Prefixo assunto" value={values.subjectPrefix} onChange={value => setValue('subjectPrefix', value)} placeholder="[TronSoftOS]" />
        <div className="flex items-center pt-6">
          <Checkbox label="SSL/TLS direto" checked={values.secure} onChange={value => setValue('secure', value)} />
        </div>
        <div className="flex items-center gap-3 md:col-span-2">
          <button disabled={mutation.isPending} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            <Save className="h-4 w-4" />
            Salvar SMTP
          </button>
          {mutation.isSuccess ? <StatusPill value="online" /> : null}
          {mutation.isError ? <span className="text-sm text-red-700">{mutation.error.message}</span> : null}
        </div>
      </form>
    </Card>
  );
}

function CentralSettings() {
  const queryClient = useQueryClient();
  const centralQuery = useQuery({ queryKey: ['central-settings'], queryFn: () => api('/api/settings/central') });
  const central = centralQuery.data || {};
  const [form, setForm] = useState(null);
  const values = form || {
    url: central.url || 'https://central.tronsoft.app.br',
    token: ''
  };
  const mutation = useMutation({
    mutationFn: payload => postApi('/api/settings/central/validate-token', payload),
    onSuccess: data => {
      setForm({ url: data.url || values.url, token: '' });
      queryClient.invalidateQueries({ queryKey: ['central-settings'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    }
  });
  const setValue = (key, value) => setForm(previous => ({ ...(previous || values), [key]: value }));

  return (
    <Card title="Central TronSystem" icon={Cloud} action={<StatusPill value={central.tokenConfigured ? 'online' : 'warning'} />}>
      <div className="grid gap-5 xl:grid-cols-[0.85fr_1.15fr]">
        <div className="space-y-3 text-sm">
          <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
            <span className="text-slate-500">Status</span>
            <span className="text-right font-medium text-slate-950">{central.tokenConfigured ? 'vinculado' : 'aguardando token'}</span>
          </div>
          <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
            <span className="text-slate-500">Central</span>
            <span className="text-right font-medium text-slate-950">{central.url || 'https://central.tronsoft.app.br'}</span>
          </div>
          <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
            <span className="text-slate-500">Instalacao</span>
            <span className="text-right font-medium text-slate-950">{central.installationId || '-'}</span>
          </div>
          <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
            <span className="text-slate-500">Validado em</span>
            <span className="text-right font-medium text-slate-950">{central.lastValidationAt ? formatDateTime(central.lastValidationAt) : '-'}</span>
          </div>
        </div>
        <form
          className="grid gap-3 md:grid-cols-2"
          onSubmit={event => {
            event.preventDefault();
            mutation.mutate(values);
          }}
        >
          <Field label="Token do cliente" type="password" value={values.token} onChange={value => setValue('token', value)} placeholder="cole o token gerado na Central" autoComplete="off" />
          <div className="flex items-center gap-3 md:col-span-2">
            <button disabled={mutation.isPending || !values.token} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              <Save className="h-4 w-4" />
              Validar token
            </button>
            {mutation.isSuccess ? <StatusPill value="online" /> : null}
            {mutation.isError ? <span className="text-sm text-red-700">{mutation.error.message}</span> : null}
          </div>
          {mutation.data?.message ? (
            <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 md:col-span-2">
              {mutation.data.message}
            </div>
          ) : null}
        </form>
      </div>
    </Card>
  );
}

function MaintenanceSshTunnelSettings() {
  const queryClient = useQueryClient();
  const cloudflareQuery = useQuery({ queryKey: ['cloudflare-settings'], queryFn: () => api('/api/cloudflare') });
  const cloudflare = cloudflareQuery.data || {};
  const [form, setForm] = useState(null);
  const values = form || {
    maintenanceSshEnabled: cloudflare.maintenanceSshEnabled || false,
    maintenanceSshHostname: cloudflare.maintenanceSshHostname || ''
  };
  const mutation = useMutation({
    mutationFn: payload => fetch('/api/cloudflare', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: cloudflare.enabled === true,
        tunnelToken: '',
        maintenanceSshEnabled: payload.maintenanceSshEnabled === true,
        maintenanceSshHostname: payload.maintenanceSshHostname || ''
      })
    }).then(async response => {
      if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
      return response.json();
    }),
    onSuccess: data => {
      setForm({
        maintenanceSshEnabled: data.maintenanceSshEnabled || false,
        maintenanceSshHostname: data.maintenanceSshHostname || ''
      });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['cloudflare-settings'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const setValue = (key, value) => setForm(previous => ({ ...(previous || values), [key]: value }));
  const busy = cloudflareQuery.isFetching || mutation.isPending;

  return (
    <Card title="Acesso remoto do suporte (SSH pelo Cloudflare)" icon={Terminal} action={<StatusPill value={values.maintenanceSshEnabled ? 'online' : 'disabled'} />}>
      <form
        className="grid gap-3 md:grid-cols-2"
        onSubmit={event => {
          event.preventDefault();
          mutation.mutate(values);
        }}
      >
        <div className="md:col-span-2">
          <Checkbox label="Permitir o acesso remoto do suporte" checked={values.maintenanceSshEnabled} onChange={value => setValue('maintenanceSshEnabled', value)} />
        </div>
        <Field label="Endereço de acesso" value={values.maintenanceSshHostname || ''} onChange={value => setValue('maintenanceSshHostname', value)} placeholder="ssh-cliente.tronsoft.app.br" />
        <Field label="Servico Cloudflare" value={cloudflare.maintenanceSshService || 'ssh://host.docker.internal:22'} readOnly />
        <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-800 md:col-span-2">
          Crie o Public Hostname no painel da Cloudflare apontando para o servico SSH acima. O token do tunnel continua na guia Cloudflare.
        </div>
        {!cloudflare.tokenConfigured ? (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 md:col-span-2">
            Configure o token do Cloudflare Tunnel antes de publicar o SSH de manutencao.
          </div>
        ) : null}
        <div className="flex items-center gap-3 md:col-span-2">
          <button disabled={busy} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            <Save className="h-4 w-4" />
            Salvar SSH
          </button>
          {mutation.isSuccess ? <StatusPill value="online" /> : null}
          {mutation.isError ? <span className="text-sm text-red-700">{mutation.error.message}</span> : null}
        </div>
      </form>
    </Card>
  );
}

function TroncomandaSettings() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ queryKey: ['troncomanda-settings'], queryFn: () => api('/api/troncomanda/settings') });
  const settings = settingsQuery.data || {};
  const [form, setForm] = useState(null);
  const [waiterForm, setWaiterForm] = useState(null);
  const waiterValues = waiterForm || {
    enabled: settings.qrWaiter?.enabled || false,
    login: settings.qrWaiter?.login || '',
    password: ''
  };
  const values = form || {
    tableRequired: settings.tableRequired || false,
    cardapioLiteEnabled: settings.cardapioLiteEnabled || false,
    retaguardaWebEnabled: settings.retaguardaWebEnabled || false,
    gerenteWebEnabled: settings.gerenteWebEnabled || false,
    kdsWebEnabled: settings.kdsWebEnabled || false,
    biEnabled: settings.biEnabled || false
  };
  const mutation = useMutation({
    mutationFn: payload => fetch('/api/troncomanda/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(async response => {
      if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
      return response.json();
    }),
    onSuccess: data => {
      setForm({
        tableRequired: data.tableRequired,
        cardapioLiteEnabled: data.cardapioLiteEnabled,
        retaguardaWebEnabled: data.retaguardaWebEnabled,
        gerenteWebEnabled: data.gerenteWebEnabled,
        kdsWebEnabled: data.kdsWebEnabled,
        biEnabled: data.biEnabled
      });
      queryClient.invalidateQueries({ queryKey: ['troncomanda-settings'] });
      queryClient.invalidateQueries({ queryKey: ['apps'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const accessTestMutation = useMutation({
    mutationFn: () => postApi('/api/troncomanda/access/test'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['apps'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const waiterMutation = useMutation({
    mutationFn: payload => fetch('/api/troncomanda/qr-waiter', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      return data;
    }),
    onSuccess: data => {
      setWaiterForm({ enabled: data.enabled, login: data.login, password: '' });
      queryClient.invalidateQueries({ queryKey: ['troncomanda-settings'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const setWaiterValue = (key, value) => setWaiterForm(previous => ({ ...(previous || waiterValues), [key]: value }));
  const setValue = (key, value) => setForm(previous => ({ ...(previous || values), [key]: value }));
  const busy = settingsQuery.isFetching || mutation.isPending || accessTestMutation.isPending || waiterMutation.isPending;
  const containerStatus = name => settings.containers?.find(item => item.name === name)?.status || '-';
  const containerVersion = name => {
    const container = settings.containers?.find(item => item.name === name);
    if (!container) return '-';
    return [container.version, container.revision ? `rev ${container.revision}` : null, !container.revision && container.imageId ? `img ${container.imageId}` : null]
      .filter(Boolean)
      .join(' - ') || '-';
  };

  return (
    <div className="space-y-5">
    <Card title="Ajustes dos containers" icon={Utensils} action={<StatusPill value={settingsQuery.isError ? 'warning' : 'config'} />}>
      <div className="grid gap-5 xl:grid-cols-[1fr_0.9fr]">
        <form
          className="space-y-3"
          onSubmit={event => {
            event.preventDefault();
            mutation.mutate(values);
          }}
        >
          <ToggleSwitch
            label="Mesa obrigatoria"
            icon={Table2}
            checked={values.tableRequired}
            onChange={value => setValue('tableRequired', value)}
            disabled={busy}
          />
          <ToggleSwitch
            label="Cardapio Lite"
            description="Liga ou para o container cardapio_lite."
            icon={BookOpen}
            checked={values.cardapioLiteEnabled}
            onChange={value => setValue('cardapioLiteEnabled', value)}
            disabled={busy}
          />
          <ToggleSwitch
            label="Retaguarda Web"
            description="Liga ou para API e web da Retaguarda."
            icon={Briefcase}
            checked={values.retaguardaWebEnabled}
            onChange={value => setValue('retaguardaWebEnabled', value)}
            disabled={busy}
          />
          <ToggleSwitch
            label="TS Gerente Web"
            description="Liga ou para API e web do Gerente."
            icon={Gauge}
            checked={values.gerenteWebEnabled}
            onChange={value => setValue('gerenteWebEnabled', value)}
            disabled={busy}
          />
          <ToggleSwitch
            label="KDS Web"
            icon={Utensils}
            checked={values.kdsWebEnabled}
            onChange={value => setValue('kdsWebEnabled', value)}
            disabled={busy}
          />
          <ToggleSwitch
            label="Tron BI"
            description="Liga ou para o BI na porta 8013, preservando os dados."
            icon={Gauge}
            checked={values.biEnabled}
            onChange={value => setValue('biEnabled', value)}
            disabled={busy}
          />

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button disabled={busy} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              <Save className="h-4 w-4" />
              Aplicar configuracao
            </button>
            <button type="button" disabled={busy} onClick={() => accessTestMutation.mutate()} className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50">
              <ExternalLink className="h-4 w-4" />
              Validar acesso
            </button>
            {mutation.isSuccess ? <StatusPill value="online" /> : null}
            {mutation.isError ? <span className="text-sm text-red-700">{mutation.error.message}</span> : null}
            {accessTestMutation.isError ? <span className="text-sm text-red-700">{accessTestMutation.error.message}</span> : null}
          </div>
          {accessTestMutation.data?.checks?.length ? (
            <div className="space-y-2 border-t border-slate-100 pt-3">
              {accessTestMutation.data.checks.map(check => (
                <div key={check.id} className="flex items-start justify-between gap-4 text-sm">
                  <span className="text-slate-600">{check.label}</span>
                  <span className={check.ok ? 'text-green-700' : 'text-red-700'}>{check.ok ? 'OK' : check.detail}</span>
                </div>
              ))}
            </div>
          ) : null}
        </form>

        <div className="space-y-3 text-sm">
          {[
            ['Cardapio Lite', containerStatus('troncomanda_cardapio_lite')],
            ['Retaguarda API', containerStatus('tsretaguarda-api')],
            ['Retaguarda Web', containerStatus('tsretaguarda-web')],
            ['Gerente API', containerStatus('tsgerente-api')],
            ['Gerente Web', containerStatus('tsgerente-web')],
            ['KDS Web', containerStatus('kds-web')],
            ['Tron BI', containerStatus('tron-bi')],
            ['QR', containerStatus('troncomanda_qr')]
          ].map(([label, value]) => {
            const containerName = {
              'Cardapio Lite': 'troncomanda_cardapio_lite',
              'Retaguarda API': 'tsretaguarda-api',
              'Retaguarda Web': 'tsretaguarda-web',
              'Gerente API': 'tsgerente-api',
              'Gerente Web': 'tsgerente-web',
              'KDS Web': 'kds-web',
              'Tron BI': 'tron-bi',
              QR: 'troncomanda_qr'
            }[label];
            return (
            <div key={label} className="flex items-center justify-between gap-4 border-b border-slate-100 pb-2">
              <span className="text-slate-500">{label}</span>
              <span className="text-right">
                <span className="block font-medium text-slate-950">{value}</span>
                <span className="block text-xs text-slate-500">{containerVersion(containerName)}</span>
              </span>
            </div>
          );})}
          {settingsQuery.isError ? (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {settingsQuery.error.message}
            </div>
          ) : null}
        </div>
      </div>
    </Card>
    <Card title="Garcom do QR nas mesas" icon={Table2}>
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        waiterMutation.mutate(waiterValues);
      }}>
        <ToggleSwitch
          label="Entrada automatica pelo QR da mesa"
          description="Usa um garcom ja cadastrado no ERP ao abrir o cardapio pelo QR."
          icon={Table2}
          checked={waiterValues.enabled}
          onChange={value => setWaiterValue('enabled', value)}
          disabled={busy || settingsQuery.isError}
        />
        {waiterValues.enabled ? <div className="grid gap-3 md:grid-cols-2">
          <Field label="Login do garcom" value={waiterValues.login} onChange={value => setWaiterValue('login', value)} autoComplete="off" />
          <Field label="Senha do garcom" type="password" value={waiterValues.password} onChange={value => setWaiterValue('password', value)} placeholder={settings.qrWaiter?.passwordConfigured ? 'manter senha atual se vazio' : 'informe a senha'} autoComplete="new-password" />
        </div> : null}
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={busy || settingsQuery.isError} className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            <Save className="h-4 w-4" /> Salvar garcom do QR
          </button>
          {waiterMutation.isSuccess ? <span className="text-sm text-green-700">Salvo. Reabra o QR da mesa para usar a configuracao.</span> : null}
          {waiterMutation.isError ? <span className="text-sm text-red-700">{waiterMutation.error.message}</span> : null}
        </div>
      </form>
    </Card>
    </div>
  );
}

function SettingsView({ dashboard }) {
  return (
    <div className="space-y-5">
      <CentralSettings />
      <MaintenanceSshTunnelSettings />
      <NetworkSettings />
    </div>
  );
}

function TronFireView({ initialSection = 'dashboard' }) {
  const [target, setTarget] = useState({ section: initialSection, visit: 0 });
  const section = target.section.split('/')[0];
  const setSection = id => setTarget(current => ({ section: id, visit: current.visit + 1 }));
  const tabs = [
    { id: 'dashboard', label: 'Dashboard', icon: Gauge },
    { id: 'databases', label: 'Bancos', icon: Database },
    { id: 'uploads', label: 'Migracao', icon: UploadCloud },
    { id: 'backups', label: 'Backups', icon: HardDrive },
    { id: 'alerts', label: 'Alertas', icon: AlertTriangle },
    { id: 'logs', label: 'Logs', icon: Terminal }
  ];
  const src = `/tronfire/?embed=1#${target.section}`;
  return (
    <div className="space-y-5">
      <SubTabs items={tabs} active={section} onChange={setSection} />
      <div className="h-[calc(100vh-10.5rem)] overflow-hidden rounded-md border border-slate-200 bg-white shadow-sm">
        <iframe
          key={target.visit}
          title="TronFire"
          src={src}
          className="h-full w-full border-0"
        />
      </div>
    </div>
  );
}

function LoginView({ onAuthenticated }) {
  const [username, setUsername] = useState('tronsoft');
  const [password, setPassword] = useState('');
  const loginMutation = useMutation({
    mutationFn: () => postApi('/api/auth/login', { username, password }),
    onSuccess: data => onAuthenticated(data.user)
  });

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-6 shadow-soft">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-md bg-panel-950 text-sky-300">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div>
            <div className="text-xl font-semibold text-slate-950">
              <span>Tron</span><span className="text-sky-600">System</span>
            </div>
            <div className="text-sm text-slate-500">Acesso tecnico</div>
          </div>
        </div>
        <form
          className="space-y-4"
          onSubmit={event => {
            event.preventDefault();
            loginMutation.mutate();
          }}
        >
          <Field label="Usuario" value={username} onChange={setUsername} autoComplete="username" />
          <label className="block">
            <span className="text-xs font-medium uppercase text-slate-500">Senha</span>
            <input
              type="password"
              value={password}
              onChange={event => setPassword(event.target.value)}
              autoComplete="current-password"
              autoFocus
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
            />
          </label>
          {loginMutation.isError ? (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {loginMutation.error.message}
            </div>
          ) : null}
          <button
            type="submit"
            disabled={loginMutation.isPending || !username || !password}
            className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-panel-950 px-4 py-2.5 text-sm font-medium text-white hover:bg-panel-800 disabled:opacity-50"
          >
            <LogIn className="h-4 w-4" />
            {loginMutation.isPending ? 'Entrando...' : 'Entrar'}
          </button>
        </form>
      </div>
    </div>
  );
}

function AuthenticatedApp({ user, onLogout }) {
  const [active, setActive] = useState('dashboard');
  const [databaseSection, setDatabaseSection] = useState('dashboard');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef(null);
  const [actionJobId, setActionJobId] = useState(null);
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('tronsoftos-theme') || 'light';
    } catch {
      return 'light';
    }
  });
  const [easterEggClicks, setEasterEggClicks] = useState(0);
  const [easterEggVisible, setEasterEggVisible] = useState(false);
  const queryClient = useQueryClient();
  const dashboardQuery = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api('/api/dashboard'),
    refetchInterval: 8000,
    retry: 1
  });
  const actionMutation = useMutation({
    mutationFn: ({ app, action, ...payload }) => postApi(`/api/apps/${app}/${action}`, payload),
    onSuccess: (data) => {
      setActionJobId(data.job?.id || null);
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    }
  });
  const actionJobQuery = useQuery({
    queryKey: ['action-job', actionJobId],
    queryFn: () => api(`/api/actions/${actionJobId}`),
    enabled: !!actionJobId,
    refetchInterval: query => query.state.data?.status === 'running' ? 1200 : false
  });
  useEffect(() => {
    if (actionJobQuery.data && actionJobQuery.data.status !== 'running') {
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    }
  }, [actionJobQuery.data?.status, queryClient]);
  const dashboard = dashboardQuery.data || fallbackDashboard;
  const appActionPending = actionMutation.isPending || actionJobQuery.data?.status === 'running';
  const activeItem = useMemo(() => navItems.find(item => item.id === active) || navItems[0], [active]);
  const haMaintenance = dashboard.cluster?.maintenance;
  const haMaintenanceActive = dashboard.cluster?.mode === 'ha' && haMaintenance?.active === true;
  const reactivateFailoverMutation = useMutation({
    mutationFn: () => postApi('/api/maintenance/standby/keepalived/start', { confirmation: 'REATIVAR STANDBY' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    }
  });
  const darkMode = theme === 'dark';

  useEffect(() => {
    try {
      localStorage.setItem('tronsoftos-theme', theme);
    } catch {
      // Theme preference is optional.
    }
  }, [theme]);

  useEffect(() => {
    if (!easterEggVisible) return undefined;
    const timer = setTimeout(() => setEasterEggVisible(false), 4500);
    return () => clearTimeout(timer);
  }, [easterEggVisible]);

  function activateEasterEgg() {
    setEasterEggClicks(current => {
      const next = current + 1;
      if (next >= 10) {
        setEasterEggVisible(true);
        return 0;
      }
      return next;
    });
  }

  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = event => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      menuButton.current?.focus();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [menuOpen]);

  function openDestination({ view, section = 'dashboard' }) {
    setDatabaseSection(section);
    setActive(view);
    setMenuOpen(false);
    window.scrollTo(0, 0);
  }

  const View = {
    dashboard: <DashboardView dashboard={dashboard} loading={!dashboardQuery.data} onOpen={openDestination} />,
    apps: <AppsView dashboard={dashboard} actionPending={appActionPending} actionJob={actionJobQuery.data} onAction={(app, action, payload = {}) => actionMutation.mutate({ app, action, ...payload })} />,
    tronfire: <TronFireView key={databaseSection} initialSection={databaseSection} />,
    cluster: <ClusterView dashboard={dashboard} loading={!dashboardQuery.data} onOpen={openDestination} />,
    backups: <BackupsView dashboard={dashboard} loading={!dashboardQuery.data} onOpen={openDestination} />,
    drive: <DriveView />,
    cloudflare: <CloudflareView dashboard={dashboard} />,
    updates: <UpdatesView dashboard={dashboard} />,
    maintenance: <MaintenanceView dashboard={dashboard} onOpen={openDestination} />
  }[active];

  return (
    <div className={`min-h-screen bg-slate-100 text-slate-950 ${darkMode ? 'theme-dark' : 'theme-light'}`}>
      {menuOpen ? <div className="fixed inset-0 z-20 bg-black/50 lg:hidden" aria-hidden="true" onClick={() => setMenuOpen(false)} /> : null}
      <aside id="menu-principal" className={`fixed inset-y-0 left-0 z-30 w-64 overflow-y-auto border-r border-panel-800 bg-panel-950 text-white lg:block ${menuOpen ? 'block' : 'hidden'}`}>
        <div className="flex h-16 items-center gap-3 border-b border-white/10 px-5">
          <button
            type="button"
            onClick={activateEasterEgg}
            aria-label="Status interno"
            className="relative h-9 w-9 shrink-0 rounded-full border-2 border-sky-300 transition hover:border-sky-200 focus:outline-none focus:ring-2 focus:ring-sky-300/60"
          >
            <span className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sky-400" />
            <span className="absolute left-1 top-1 h-5 w-5 rounded-full border-l-2 border-t-2 border-sky-300" />
          </button>
          <div>
            <div className="text-lg font-semibold leading-none tracking-normal">
              <span className="text-slate-100">Tron</span><span className="text-sky-300">System</span>
            </div>
          </div>
          <button type="button" onClick={() => setMenuOpen(false)} aria-label="Fechar menu" className="ml-auto inline-flex h-9 w-9 items-center justify-center rounded-md text-slate-300 hover:bg-white/10 hover:text-white lg:hidden">
            <X className="h-5 w-5" />
          </button>
        </div>
        <nav className="space-y-1 p-3">
          {navItems.map(item => {
            const Icon = item.icon;
            const selected = item.id === active;
            return (
              <button key={item.id} type="button" aria-current={selected ? 'page' : undefined} onClick={() => openDestination({ view: item.id })} className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm ${selected ? 'bg-white text-slate-950' : 'text-slate-300 hover:bg-white/10 hover:text-white'}`}>
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>
      </aside>
      <main className="lg:pl-64">
        <header className="sticky top-0 z-10 flex min-h-16 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
          <button ref={menuButton} type="button" onClick={() => setMenuOpen(true)} aria-label="Abrir menu" aria-expanded={menuOpen} aria-controls="menu-principal" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 lg:hidden">
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <div className="text-xs font-medium uppercase text-slate-500">{nodeModeText(dashboard.cluster.mode)[0]}</div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold text-slate-950">{activeItem.label}</h1>
              <button
                type="button"
                onClick={activateEasterEgg}
                aria-label="Status interno"
                className="inline-flex h-5 w-5 items-center justify-center rounded-full text-slate-300 transition hover:text-sky-500"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-current" />
              </button>
            </div>
          </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            {dashboardQuery.isError ? <StatusPill value="offline" /> : <StatusPill value="online" />}
            <span className="hidden sm:inline-flex"><StatusPill value={dashboard.cluster.nodeRole} /></span>
            <button
              type="button"
              onClick={() => setTheme(darkMode ? 'light' : 'dark')}
              title={darkMode ? 'Ativar tema claro' : 'Ativar tema escuro'}
              aria-label={darkMode ? 'Ativar tema claro' : 'Ativar tema escuro'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-950"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={onLogout}
              title={`Sair (${user?.name || user?.username || 'usuario'})`}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-950"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </header>
        {easterEggVisible ? (
          <div className="fixed right-4 top-20 z-30 rounded-md border border-amber-300 bg-amber-100 px-4 py-3 text-sm font-semibold text-amber-950 shadow-soft lg:right-6">
            você tem medo!
          </div>
        ) : null}
        {haMaintenanceActive ? (
          <div className="sticky top-16 z-10 border-b border-amber-300 bg-amber-100 px-4 py-3 text-sm text-amber-950 shadow-sm lg:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4" />
                Troca automática pausada há {formatDurationFrom(haMaintenance.startedAt)}: se o principal parar, o reserva{haMaintenance.standbyHost ? ` (${haMaintenance.standbyHost})` : ''} não assume.
              </div>
              <button
                type="button"
                disabled={reactivateFailoverMutation.isPending || !haMaintenance.standbyHost}
                onClick={() => reactivateFailoverMutation.mutate()}
                className="inline-flex items-center gap-2 rounded-md bg-amber-950 px-3 py-2 text-xs font-medium uppercase text-white hover:bg-amber-900 disabled:opacity-50"
              >
                <Play className="h-4 w-4" />
                Reativar
              </button>
            </div>
            {reactivateFailoverMutation.isError ? <div className="mt-2 text-xs text-red-700">{reactivateFailoverMutation.error.message}</div> : null}
          </div>
        ) : null}
        <div className="p-4 lg:p-6">{View}</div>
      </main>
    </div>
  );
}

export default function App() {
  const queryClient = useQueryClient();
  const authQuery = useQuery({
    queryKey: ['auth'],
    queryFn: async () => {
      const response = await fetch('/api/auth/me');
      if (response.status === 401) return null;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
    retry: false,
    staleTime: 60_000
  });
  const logoutMutation = useMutation({
    mutationFn: () => postApi('/api/auth/logout'),
    onSettled: () => {
      queryClient.clear();
      queryClient.setQueryData(['auth'], null);
    }
  });

  if (authQuery.isPending) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-100 text-sm text-slate-500">Verificando acesso...</div>;
  }
  if (!authQuery.data?.user) {
    return (
      <LoginView
        onAuthenticated={user => {
          queryClient.setQueryData(['auth'], { user });
        }}
      />
    );
  }
  return <AuthenticatedApp user={authQuery.data.user} onLogout={() => logoutMutation.mutate()} />;
}
