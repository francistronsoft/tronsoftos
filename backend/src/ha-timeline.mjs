const extra = new Set(['NODE_IDENTITY_UPDATED', 'TRONSOFTOS_STARTED']);
const routine = new Set(['HA_SYNC_STARTED', 'HA_SYNC_DEFERRED', 'HA_SYNC_AUTO_TRIGGERED', 'CLUSTER_LOCAL_ACTIVATION_RECORDED', 'CLUSTER_LOCAL_ACTIVATION_CLEARED']);

const relevant = type => !routine.has(type) && (/^(HA|CLUSTER)_/.test(type) || extra.has(type));

// Lido do mais novo para o mais antigo. A copia roda a cada 3 minutos: interessa quando falhou
// e a primeira que deu certo depois da falha, nao cada sucesso.
export function haTimeline(findEvents, limit = 200) {
  const recovered = new Map();
  let success = null;
  const events = findEvents(event => {
    if (event.type === 'HA_SYNC_FINISHED') {
      success = event;
      return false;
    }
    if (event.type === 'HA_SYNC_FAILED') {
      if (success) recovered.set(event.id, { id: success.id, type: 'HA_SYNC_RECOVERED', details: {}, createdAt: success.createdAt });
      success = null;
    }
    return relevant(event.type);
  }, limit);
  return events.flatMap(event => {
    const { stdout, stderr, tronfireHa, lock, tronfireRestart, ...details } = event.details || {};
    const item = { id: event.id, type: event.type, createdAt: event.createdAt, details };
    return recovered.has(event.id) ? [recovered.get(event.id), item] : [item];
  });
}
