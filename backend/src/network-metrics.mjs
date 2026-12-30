// Calculos das medicoes de rede enviadas a Central.

const rate = (after, before, key, seconds) => {
  const delta = Number(after[key]) - Number(before[key]);
  return Number.isFinite(delta) && delta >= 0 ? delta / seconds : null;
};

// Media real entre dois envios. Sem leitura anterior valida, devolve null.
export function trafficBetween(previous, current) {
  if (!previous || !current || previous.interface !== current.interface) return null;
  const seconds = (current.at - previous.at) / 1000;
  if (!(seconds >= 1) || seconds > 3600) return null;
  if (current.rxBytes < previous.rxBytes || current.txBytes < previous.txBytes) return null; // contador zerado
  const rxBytesPerSecond = rate(current, previous, 'rxBytes', seconds);
  const txBytesPerSecond = rate(current, previous, 'txBytes', seconds);
  const speed = Number(current.linkSpeedMbps) || null;
  return {
    sampleSeconds: Number(seconds.toFixed(1)),
    rxBytesPerSecond,
    txBytesPerSecond,
    rxErrorsPerSecond: rate(current, previous, 'rxErrors', seconds),
    txErrorsPerSecond: rate(current, previous, 'txErrors', seconds),
    rxDroppedPerSecond: rate(current, previous, 'rxDropped', seconds),
    txDroppedPerSecond: rate(current, previous, 'txDropped', seconds),
    // Enlace full-duplex: vale o sentido mais carregado, nao a soma.
    linkUtilizationPercent: speed
      ? Math.min(100, Math.max(rxBytesPerSecond, txBytesPerSecond) * 8 / (speed * 1_000_000) * 100)
      : null
  };
}

export function parsePingSummary(stdout = '') {
  const loss = stdout.match(/(\d+(?:[.,]\d+)?)%\s*packet loss/i);
  const rtt = stdout.match(/(?:rtt|round-trip).*?=\s*([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+)/i);
  return {
    packetLossPercent: loss ? Number(loss[1].replace(',', '.')) : null,
    latencyMs: rtt ? Number(rtt[2]) : null,
    jitterMs: rtt ? Number(rtt[4]) : null
  };
}
