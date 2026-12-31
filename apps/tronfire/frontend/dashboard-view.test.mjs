import test from 'node:test';
import assert from 'node:assert/strict';
import { attentionItems, attentionPanel, chartsFor, dashboardCards, dashboardCharts, historyChart, latestReadings } from './dashboard-view.mjs';

const now = Date.parse('2026-12-31T13:00:00Z');
const step = 600_000;
const cpu = dashboardCharts[0];

test('chart interrupts the line where there is no reading and shows the peak time', () => {
  const data = { stepMinutes: 10, summary: { fbCpu: [20, 70, now + 60_000] }, points: [
    { t: now, v: { fbCpu: [10, 70] } }, { t: now + step, v: { fbCpu: [20, 30] } }, { t: now + 2 * step, v: {} },
    { t: now + 3 * step, v: { fbCpu: [30, 40] } }, { t: now + 4 * step, v: { fbCpu: [30, 40] } }] };
  const html = historyChart(cpu, data, 520, { fbCpu: null });
  assert.equal(html.match(/class="hist-line/g).length, 2);
  assert.match(html, /31\/12, 10:20 - sem leitura/);
  assert.match(html, /Pico <b>70%<\/b> em 31\/12, 10:01/);
  assert.doesNotMatch(html, /agora/);
  assert.doesNotMatch(html, /NaN|undefined|Infinity/);
});

test('every chart survives empty data and a single flat reading', () => {
  for (const chart of dashboardCharts) {
    assert.match(historyChart(chart, { stepMinutes: 10, summary: {}, points: [{ t: now, v: {} }] }), /hist-empty/);
    const key = chart.series[0][0];
    const html = historyChart(chart, { stepMinutes: 10, summary: { [key]: [0, 0, now] }, points: [{ t: now, v: { [key]: [0, 0] } }] });
    assert.doesNotMatch(html, /NaN|undefined|Infinity/);
  }
});

test('an old reading is not shown as current', () => {
  const latest = [{ scope: 'FIREBIRD', target: 'firebird_host', cpuPercent: 5, createdAt: new Date(now - 3_600_000).toISOString() }];
  const reading = latestReadings({ latest }, 'ERP', now);
  assert.equal(reading.fbCpu, null);
  const html = dashboardCards({ db: null, latest: reading, now });
  assert.match(html, /Sem leitura/);
  assert.doesNotMatch(html, /0%/);
});

test('attention lists the worst first and links to the screen that solves it', () => {
  const databases = [{ id: 'a', name: 'ERP', isPrimary: true, backupEnabled: true, backupFrequencyMinutes: 30, lastBackupAt: new Date(now - 60_000).toISOString() }];
  const alerts = [{ severity: 'WARNING', message: 'gap <alto>', createdAt: new Date(now - 7_200_000).toISOString(), details: { databaseId: 'a', kind: 'FIREBIRD_TRANSACTION_GAP' } }];
  const items = attentionItems({ alerts, databases, backups: [{ databaseId: 'a', status: 'FAILED', createdAt: new Date(now).toISOString() }], now });
  assert.deepEqual(items.map(item => item.href), ['#databases/a/backups', '#databases/a/transactions']);
  assert.match(attentionPanel(items, now), /gap &lt;alto&gt;.*[\s\S]*há 2h/);
  assert.equal(attentionItems({ databases, backups: [], servesBackups: false, now }).length, 0);
  assert.match(attentionPanel([], now), /Tudo certo/);
});

test('same disk for data and backups becomes one line', () => {
  const history = backup => ({ summary: { diskData: [40, 40, now], diskBackup: [backup, backup, now] }, points: [{ t: now, v: { diskData: [40, 40], diskBackup: [backup, backup] } }] });
  const disk = data => chartsFor(data, false).find(chart => chart.series[0][0] === 'diskData').series.length;
  assert.equal(disk(history(40)), 1);
  assert.equal(disk(history(70)), 2);
});
