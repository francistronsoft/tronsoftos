import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMetricHistory } from './metric-history.js';

const now = Date.parse('2026-12-31T12:05:00Z');
const at = text => Date.parse(text) / 1000;

test('keeps the peak time and shows buckets without readings as empty', () => {
  const data = buildMetricHistory([
    { key: 'fbCpu', bucket: at('2026-12-31T11:30:00Z'), average: 10, maximum: 40, peakAt: at('2026-12-31T11:34:00Z') },
    { key: 'fbCpu', bucket: at('2026-12-31T12:00:00Z'), average: 20, maximum: 30, peakAt: at('2026-12-31T12:01:00Z') }
  ], { range: 'day', now });
  assert.equal(data.points.length, 4);
  assert.deepEqual(data.points[1].v, {});
  assert.deepEqual(data.summary.fbCpu, [15, 40, Date.parse('2026-12-31T11:34:00Z')]);
});

test('no readings produces no summary', () => {
  const data = buildMetricHistory([], { range: 'month', now });
  assert.deepEqual(data.summary, {});
  assert.equal(data.points.length, 1);
});

test('never returns more points than the period holds', () => {
  const data = buildMetricHistory([{ key: 'gap', bucket: 0, average: 1, maximum: 1, peakAt: 0 }], { range: 'week', now });
  assert.equal(data.points.length, 169);
});
