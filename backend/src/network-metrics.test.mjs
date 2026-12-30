import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePingSummary, trafficBetween } from './network-metrics.mjs';

const base = { interface: 'eno1', at: 0, rxBytes: 0, txBytes: 0, rxErrors: 0, txErrors: 0, rxDropped: 1344, txDropped: 0, linkSpeedMbps: 100 };

test('averages traffic over the whole interval and uses the busiest direction', () => {
  const result = trafficBetween(base, { ...base, at: 120_000, rxBytes: 750_000_000, txBytes: 150_000_000, rxDropped: 1464 });
  assert.equal(result.rxBytesPerSecond, 6_250_000);
  assert.equal(result.linkUtilizationPercent, 50);
  assert.equal(result.rxDroppedPerSecond, 1);
  assert.equal(result.sampleSeconds, 120);
});

test('does not invent traffic without a valid previous reading', () => {
  assert.equal(trafficBetween(null, base), null);
  assert.equal(trafficBetween({ ...base, rxBytes: 10 }, { ...base, at: 120_000 }), null);
  assert.equal(trafficBetween({ ...base, interface: 'wlan0' }, { ...base, at: 120_000 }), null);
  assert.equal(trafficBetween(base, { ...base, at: 7_200_000 }), null);
});

test('reads loss and latency from ping', () => {
  assert.deepEqual(parsePingSummary('10 packets transmitted, 9 received, 10% packet loss, time 1805ms\nrtt min/avg/max/mdev = 8.8/9.7/10.7/0.4 ms'), { packetLossPercent: 10, latencyMs: 9.7, jitterMs: 0.4 });
  assert.deepEqual(parsePingSummary('10 packets transmitted, 0 received, 100% packet loss'), { packetLossPercent: 100, latencyMs: null, jitterMs: null });
});
