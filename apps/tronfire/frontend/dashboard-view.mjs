// Cartoes, avisos e graficos do dashboard do banco. Sem acesso a rede nem ao DOM.
import { ageText, backupReading, databaseHref, escapeHtml, finiteNumber, gapReading, integerText, levelColor } from './database-view.mjs?v=0.1.162';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const decimal = (value, digits = 1) => value.toLocaleString('pt-BR', { maximumFractionDigits: digits });
const percent = value => `${decimal(value)}%`;
const staleAfter = 15 * 60_000;

export const dashboardCharts = [
  { title: 'CPU e memória do Firebird', unit: percent, max: 100, series: [['fbCpu', 'CPU'], ['fbMem', 'Memória']] },
  { title: 'Gap de transações', unit: value => decimal(value, 0), limits: [[500_000, 'atenção'], [1_000_000, 'crítico']], database: true, tab: 'transactions', series: [['gap', 'Gap']], empty: 'O histórico do gap começa a ser gravado nesta versão.' },
  { title: 'Conexões no banco', unit: value => decimal(value), database: true, tab: 'sessions', series: [['conn', 'Conexões']] },
  { title: 'Duração dos backups', unit: value => `${decimal(value)} min`, bars: true, database: true, tab: 'backups', series: [['backup', 'Duração']], empty: 'Nenhum backup concluído neste período.' },
  { title: 'Espaço usado em disco', unit: percent, max: 100, limits: [[85, 'atenção'], [95, 'crítico']], series: [['diskData', 'Bancos'], ['diskBackup', 'Backups']] },
  { title: 'Tamanho do banco', unit: value => `${decimal(value, 2)} GB`, scale: GB, zoom: true, database: true, series: [['size', 'Tamanho']] },
  { title: 'Gravação em disco do servidor', unit: value => `${decimal(value, 2)} MB/s`, scale: MB, series: [['write', 'Gravação']], empty: 'Este histórico começa na versão 0.1.161.' }
];

// Bancos e backups quase sempre ficam no mesmo disco: uma linha so, em vez de duas sobrepostas.
export function chartsFor(history, hasDatabase) {
  const same = ['diskData', 'diskBackup'].every(key => history.summary[key])
    && history.points.every(point => Math.abs((point.v.diskData?.[1] ?? 0) - (point.v.diskBackup?.[1] ?? 0)) < 0.5);
  return dashboardCharts.filter(chart => hasDatabase || !chart.database)
    .map(chart => same && chart.series[0][0] === 'diskData' ? { ...chart, series: [['diskData', 'Bancos e backups']] } : chart);
}

export function clock(time, withDate = false) {
  return new Date(time).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    ...(withDate ? { day: '2-digit', month: '2-digit' } : {}),
    hour: '2-digit', minute: '2-digit'
  });
}

// Horarios redondos dentro do periodo; a partir de 1 dia, so a data.
export function timeTicks(start, end, width) {
  const minute = 60_000;
  const step = [10, 15, 30, 60, 120, 180, 240, 360, 720, 1440, 2880, 7200]
    .find(value => (end - start) / (value * minute) <= width / (value >= 1440 ? 50 : 85)) * minute || 10_080 * minute;
  const zone = 180 * minute; // America/Sao_Paulo, UTC-3
  const manyDays = clock(start, true).slice(0, 5) !== clock(end, true).slice(0, 5);
  const ticks = [];
  for (let time = Math.ceil((start - zone) / step) * step + zone; time <= end; time += step) {
    ticks.push({ time, label: step >= 1440 * minute ? clock(time, true).slice(0, 5) : clock(time, manyDays) });
  }
  return ticks;
}

function niceMax(value) {
  if (!(value > 0)) return 1;
  const unit = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 5, 10].map(factor => factor * unit).find(candidate => candidate >= value * 0.9999);
}

export function historyChart(chart, data, width = 520, latest = {}) {
  const series = chart.series.filter(([key]) => data?.summary?.[key]);
  if (!series.length) return `<div class="hist-empty">${escapeHtml(chart.empty || 'Sem leituras neste período.')}</div>`;
  const scale = chart.scale || 1;
  const step = data.stepMinutes * 60_000;
  const points = data.points;
  const height = 190;
  const pad = { top: 14, right: 12, bottom: 26, left: 62 };
  const bottom = height - pad.bottom;
  const start = points[0].t;
  const end = points.at(-1).t + step;
  const reading = (point, key) => point.v[key]?.map(value => value / scale);
  const peak = key => data.summary[key][1] / scale;
  const highest = Math.max(...series.map(([key]) => peak(key)));
  let low = 0;
  let top = Math.max(chart.max || 0, niceMax(highest));
  if (chart.zoom) {
    const lowest = Math.min(...points.flatMap(point => series.map(([key]) => reading(point, key)?.[0] ?? Infinity)));
    const margin = Math.max((highest - lowest) * 0.15, highest * 0.005) || 1;
    low = Math.max(0, lowest - margin);
    top = highest + margin;
  }
  const x = time => pad.left + (Math.min(Math.max(time, start), end) - start) / (end - start) * (width - pad.left - pad.right);
  const y = value => bottom - (Math.min(Math.max(value, low), top) - low) / (top - low) * (bottom - pad.top);
  const tone = key => `hist-s${chart.series.findIndex(([item]) => item === key) + 1}`;

  // Sem leitura: interrompe a linha em vez de ligar os pontos.
  const runs = key => points.reduce((list, point) => {
    const value = reading(point, key);
    if (!value) return list;
    const last = list.at(-1)?.at(-1);
    const next = { t: point.t, x: x(point.t + step / 2), average: y(value[0]), max: y(value[1]) };
    if (last && point.t - last.t === step) list.at(-1).push(next);
    else list.push([next]);
    return list;
  }, []);
  const line = (run, field) => run.length === 1
    ? `M${(run[0].x - 1).toFixed(1)} ${run[0][field].toFixed(1)}h2`
    : run.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)} ${point[field].toFixed(1)}`).join('');
  const band = run => `${line(run, 'max')}${[...run].reverse().map(point => `L${point.x.toFixed(1)} ${point.average.toFixed(1)}`).join('')}Z`;
  const marks = key => chart.bars
    ? runs(key).flat().map(point => {
      const size = Math.max(2, (x(start + step) - x(start)) * 0.7);
      return `<rect class="hist-bar ${tone(key)}" x="${(point.x - size / 2).toFixed(1)}" y="${point.max.toFixed(1)}" width="${size.toFixed(1)}" height="${Math.max(0, bottom - point.max).toFixed(1)}"></rect>`;
    }).join('')
    : runs(key).map(run => `${run.length > 1 ? `<path class="hist-band ${tone(key)}" d="${band(run)}"></path>` : ''}<path class="hist-line ${tone(key)}" d="${line(run, 'average')}"></path>`).join('');
  const readout = point => {
    const rows = series.filter(([key]) => point.v[key]).map(([key, label]) => {
      const [average, max] = reading(point, key);
      return `${label} ${chart.unit(average)} (máx. ${chart.unit(max)})`;
    });
    return `${clock(point.t, true)} - ${rows.join(' | ') || (chart.bars ? 'nenhum backup' : 'sem leitura')}`;
  };
  const visibleLimits = (chart.limits || []).filter(([value]) => value <= top);

  return `
    <svg class="hist-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(`${chart.title}: ${series.map(([key, label]) => `${label}, pico ${chart.unit(peak(key))}`).join('; ')}`)}">
      ${[0, 0.25, 0.5, 0.75, 1].map(part => {
        const value = low + (top - low) * part;
        return `<line class="hist-grid" x1="${pad.left}" y1="${y(value).toFixed(1)}" x2="${width - pad.right}" y2="${y(value).toFixed(1)}"></line><text class="hist-y" x="${pad.left - 6}" y="${(y(value) + 4).toFixed(1)}">${escapeHtml(chart.unit(value))}</text>`;
      }).join('')}
      ${timeTicks(start, end, width - pad.left - pad.right).map(({ time, label }) => {
        const at = x(time);
        const anchor = at > width - 45 ? 'end' : at < pad.left + 20 ? 'start' : 'middle';
        return `<line class="hist-grid" x1="${at.toFixed(1)}" y1="${pad.top}" x2="${at.toFixed(1)}" y2="${bottom}"></line><text x="${at.toFixed(1)}" y="${height - 8}" text-anchor="${anchor}">${escapeHtml(label)}</text>`;
      }).join('')}
      ${visibleLimits.map(([value, label]) => `<line class="hist-limit" x1="${pad.left}" y1="${y(value).toFixed(1)}" x2="${width - pad.right}" y2="${y(value).toFixed(1)}"></line><text x="${pad.left + 5}" y="${(y(value) - 4).toFixed(1)}">${escapeHtml(`${label} ${chart.unit(value)}`)}</text>`).join('')}
      ${series.map(([key]) => marks(key)).join('')}
      ${series.filter(([key]) => peak(key) > 0).map(([key]) => `<circle class="hist-peak ${tone(key)}" cx="${x(Math.floor(data.summary[key][2] / step) * step + step / 2).toFixed(1)}" cy="${y(peak(key)).toFixed(1)}" r="4"></circle>`).join('')}
      ${points.map(point => `<g class="hist-hit" data-hist-readout="${escapeHtml(readout(point))}"><rect x="${x(point.t).toFixed(1)}" y="0" width="${(x(point.t + step) - x(point.t)).toFixed(2)}" height="${height}"></rect><line x1="${x(point.t + step / 2).toFixed(1)}" y1="${pad.top}" x2="${x(point.t + step / 2).toFixed(1)}" y2="${bottom}"></line></g>`).join('')}
    </svg>
    <div class="hist-readout" aria-live="off">Passe o mouse ou toque no gráfico para ver cada horário</div>
    <div class="hist-stats">${series.map(([key, label]) => {
      const now = finiteNumber(latest[key]);
      return `<div><span class="text-muted">${series.length > 1 ? `<i class="hist-key ${tone(key)}"></i>${escapeHtml(label)}: ` : ''}${now === null ? '' : `agora <b>${escapeHtml(chart.unit(now / scale))}</b>, `}média ${escapeHtml(chart.unit(data.summary[key][0] / scale))}</span>
        <span>Pico <b>${escapeHtml(chart.unit(peak(key)))}</b>${peak(key) > 0 ? ` em ${escapeHtml(clock(data.summary[key][2], true))}` : ''}</span></div>`;
    }).join('')}</div>`;
}

// Leitura antiga nao vale como atual.
export function latestReadings(metrics, alias, now = Date.now()) {
  const fresh = (scope, target) => (metrics?.latest || [])
    .filter(row => row.scope === scope && (target === undefined || row.target === target) && now - new Date(row.createdAt).getTime() <= staleAfter)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
  const firebird = fresh('FIREBIRD');
  const data = fresh('SERVER', '/firebird/data');
  const backups = fresh('SERVER', '/firebird/backups');
  return {
    fbCpu: finiteNumber(firebird?.cpuPercent),
    fbMem: finiteNumber(firebird?.memoryPercent),
    uptime: finiteNumber(fresh('SERVER', 'firebird_uptime')?.uptimeSeconds),
    diskData: finiteNumber(data?.diskUsedPercent),
    diskDataFree: finiteNumber(data?.diskFreeBytes),
    diskBackup: finiteNumber(backups?.diskUsedPercent),
    diskBackupFree: finiteNumber(backups?.diskFreeBytes),
    size: finiteNumber(fresh('DATABASE', alias)?.fileSizeBytes)
  };
}

const rank = { ok: 0, unknown: 1, warning: 2, critical: 3 };

export function alertTarget(alert) {
  const id = alert?.details?.databaseId;
  if (!id) return '#alerts';
  return databaseHref(id, alert.details.kind === 'FIREBIRD_TRANSACTION_GAP' ? 'transactions' : 'maintenance');
}

export function attentionItems({ alerts = [], databases = [], backups = [], servesBackups = true, now = Date.now() }) {
  const items = alerts.map(alert => ({
    level: alert.severity === 'CRITICAL' ? 'critical' : 'warning',
    text: alert.message,
    since: new Date(alert.createdAt).getTime(),
    href: alertTarget(alert)
  }));
  for (const db of servesBackups ? databases.filter(item => item.type !== 'ARQUIVADO') : []) {
    const href = databaseHref(db.id, 'backups');
    const last = backups.find(job => job.databaseId === db.id && ['SUCCESS', 'FAILED'].includes(job.status));
    const backup = backupReading(db, now);
    if (last?.status === 'FAILED') {
      items.push({ level: 'critical', text: `${db.name}: o último backup falhou`, since: new Date(last.createdAt).getTime(), href });
    } else if (backup.level !== 'ok') {
      items.push({ level: backup.level, text: `${db.name}: ${backup.text.charAt(0).toLowerCase()}${backup.text.slice(1)}`, since: null, href });
    }
  }
  return items.sort((a, b) => rank[b.level] - rank[a.level] || (a.since || now) - (b.since || now));
}

export function attentionPanel(items, now = Date.now()) {
  if (!items.length) return '<div class="card attention-ok mb-3"><div class="card-body py-2"><span class="badge bg-success me-2">Tudo certo</span>Nenhum alerta aberto e backups em dia.</div></div>';
  const shown = items.slice(0, 6);
  return `<div class="card mb-3"><div class="card-header py-2"><h3 class="card-title">Precisa de atenção</h3><span class="badge bg-${levelColor(items[0].level)} ms-2">${items.length}</span></div>
    <div class="list-group list-group-flush">${shown.map(item => `<a class="list-group-item list-group-item-action d-flex flex-wrap align-items-center gap-2" href="${escapeHtml(item.href)}">
      <span class="badge bg-${levelColor(item.level)}">${item.level === 'critical' ? 'Crítico' : 'Atenção'}</span>
      <span class="attention-text">${escapeHtml(item.text)}</span>
      ${item.since ? `<span class="text-muted small">há ${escapeHtml(ageText((now - item.since) / 1000))}</span>` : ''}
      <span class="attention-open">Abrir</span></a>`).join('')}
      ${items.length > shown.length ? `<a class="list-group-item list-group-item-action text-muted" href="#alerts">Ver os outros ${items.length - shown.length}</a>` : ''}
    </div></div>`;
}

export function dashboardCards({ db, health, connections, latest, servesBackups = true, now = Date.now() }) {
  const freeText = value => value === null ? 'livre: sem leitura' : `${decimal(value / GB)} GB livres`;
  const diskLevel = value => value === null ? 'unknown' : value >= 95 ? 'critical' : value >= 85 ? 'warning' : 'ok';
  const disks = [['Bancos', latest.diskData, latest.diskDataFree], ['Backups', latest.diskBackup, latest.diskBackupFree]];
  const disk = [...disks].sort((a, b) => (b[1] ?? -1) - (a[1] ?? -1))[0];
  const cards = [{
    title: 'Firebird',
    level: latest.uptime === null ? 'unknown' : 'ok',
    value: latest.uptime === null ? 'Sem leitura' : `Ligado há ${ageText(latest.uptime)}`,
    detail: latest.fbCpu === null && latest.fbMem === null ? 'CPU e memória sem leitura' : `CPU ${latest.fbCpu === null ? '-' : percent(latest.fbCpu)}, memória ${latest.fbMem === null ? '-' : percent(latest.fbMem)}`
  }];
  if (db) {
    const gap = gapReading(health?.transactionHealth, health?.transactionGap);
    const backup = backupReading(db, now);
    const total = finiteNumber(connections?.total);
    const activeIndexes = finiteNumber(health?.activeIndexes);
    const indexLevel = health?.error || activeIndexes === null ? 'unknown' : health.severity === 'CRITICAL' ? 'critical' : 'ok';
    cards.push(
      servesBackups
        ? { title: 'Último backup', level: backup.level, value: db.lastBackupAt ? `Há ${ageText((now - new Date(db.lastBackupAt).getTime()) / 1000)}` : 'Nenhum', detail: !db.backupEnabled ? 'Automático desligado' : backup.nextAt ? `Próximo previsto: ${clock(backup.nextAt)}` : 'Aguardando o primeiro', href: databaseHref(db.id, 'backups') }
        : { title: 'Último backup', level: 'ok', value: 'No principal', detail: 'O servidor reserva não faz backup' },
      { title: 'Gap de transações', level: gap.level, value: integerText(gap.gap), detail: { ok: 'Normal', unknown: 'O Firebird não informou', warning: 'Atenção: ver quem segura', critical: 'Crítico: ver quem segura' }[gap.level], href: databaseHref(db.id, 'transactions') },
      { title: 'Conexões', level: total === null ? 'unknown' : 'ok', value: total === null ? 'Sem leitura' : integerText(total), detail: total === null ? 'Consulta indisponivel' : 'Programas ligados ao banco agora', href: databaseHref(db.id, 'sessions') },
      { title: 'Índices', level: indexLevel, value: activeIndexes === null ? 'Sem leitura' : `${integerText(activeIndexes)} de ${integerText(health.totalIndexes)}`, detail: indexLevel === 'critical' ? 'Tabelas importantes sem índice' : indexLevel === 'unknown' ? 'Não foi possível consultar' : 'ativos', href: databaseHref(db.id, 'maintenance') }
    );
  }
  cards.splice(Math.min(4, cards.length), 0, {
    title: 'Espaço em disco', level: diskLevel(disk[1]),
    value: disk[1] === null ? 'Sem leitura' : `${percent(disk[1])} usado`,
    detail: disk[1] === null ? '' : `${disk[0]}: ${freeText(disk[2])}`
  });
  return `<div class="row row-cards mb-3">${cards.map(card => {
    const tag = card.href ? 'a' : 'div';
    const alert = card.level === 'warning' || card.level === 'critical';
    return `<div class="col-6 col-lg-4"><${tag} class="card summary-card dash-card dash-${card.level} ${card.href ? 'text-reset text-decoration-none' : ''}" ${card.href ? `href="${escapeHtml(card.href)}"` : ''}><div class="card-body">
      <div class="d-flex justify-content-between gap-2"><div class="subheader">${card.title}</div>${alert ? `<span class="badge bg-${levelColor(card.level)}">${card.level === 'critical' ? 'Crítico' : 'Atenção'}</span>` : ''}</div>
      <div class="dash-value ${card.level === 'unknown' ? 'text-muted' : ''}">${escapeHtml(card.value)}</div>
      <div class="text-muted small">${escapeHtml(card.detail)}</div>
    </div></${tag}></div>`;
  }).join('')}</div>`;
}
