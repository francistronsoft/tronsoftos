// Quem segura o gap de transacoes. Somente leitura (tabelas MON$).

// CAST curto: sem ele cada linha sai com milhares de espacos. RIGHT preserva o nome do executavel.
const clean = column => `COALESCE(CAST(RIGHT(REPLACE(TRIM(${column}), '|', '/'), 120) AS VARCHAR(120)), '')`;
const text = (column, size) => `COALESCE(CAST(${column} AS VARCHAR(${size})), '')`;

export const transactionHoldersSql = [
  'SET HEADING OFF;',
  'SET LIST OFF;',
  "SELECT 'TRONGAP|' ||",
  `  ${text('MON$OLDEST_TRANSACTION', 20)} || '|' ||`,
  `  ${text('MON$OLDEST_ACTIVE', 20)} || '|' ||`,
  `  ${text('MON$OLDEST_SNAPSHOT', 20)} || '|' ||`,
  `  ${text('MON$NEXT_TRANSACTION', 20)} || '|' ||`,
  `  ${text('MON$SWEEP_INTERVAL', 20)}`,
  'FROM MON$DATABASE;',
  "SELECT 'TRONTRA|' ||",
  `  ${text('t.MON$TRANSACTION_ID', 20)} || '|' ||`,
  `  ${text('a.MON$ATTACHMENT_ID', 20)} || '|' ||`,
  `  ${clean('a.MON$USER')} || '|' ||`,
  `  ${clean('a.MON$REMOTE_ADDRESS')} || '|' ||`,
  `  ${clean('a.MON$REMOTE_PROCESS')} || '|' ||`,
  `  ${text('a.MON$REMOTE_PID', 20)} || '|' ||`,
  `  ${text('a.MON$TIMESTAMP', 30)} || '|' ||`,
  `  ${text('t.MON$TIMESTAMP', 30)} || '|' ||`,
  `  ${text('DATEDIFF(SECOND FROM t.MON$TIMESTAMP TO CURRENT_TIMESTAMP)', 20)} || '|' ||`,
  `  ${text('t.MON$ISOLATION_MODE', 6)} || '|' ||`,
  `  ${text('t.MON$READ_ONLY', 6)} || '|' ||`,
  `  ${text('t.MON$OLDEST_ACTIVE', 20)} || '|' ||`,
  `  ${text('t.MON$STATE', 6)} || '|' ||`,
  `  ${text('COALESCE(s.MON$RECORD_INSERTS, 0) + COALESCE(s.MON$RECORD_UPDATES, 0) + COALESCE(s.MON$RECORD_DELETES, 0)', 20)}`,
  'FROM MON$TRANSACTIONS t',
  'JOIN MON$ATTACHMENTS a ON a.MON$ATTACHMENT_ID = t.MON$ATTACHMENT_ID',
  'LEFT JOIN MON$RECORD_STATS s ON s.MON$STAT_ID = t.MON$STAT_ID AND s.MON$STAT_GROUP = 2',
  'WHERE t.MON$ATTACHMENT_ID <> CURRENT_CONNECTION',
  'ORDER BY t.MON$TRANSACTION_ID;',
  'COMMIT;',
  'QUIT;'
].join('\n');

const numberOrNull = value => {
  const raw = String(value ?? '').trim();
  return raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
};
const textOrNull = value => String(value ?? '').trim() || null;

export function parseTransactionHolders(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map(line => line.trim());
  const header = lines.find(line => line.startsWith('TRONGAP|'));
  const [oldestTransaction, oldestActive, oldestSnapshot, nextTransaction, sweepInterval] = header
    ? header.split('|').slice(1).map(numberOrNull)
    : [null, null, null, null, null];
  const transactions = lines.filter(line => line.startsWith('TRONTRA|')).map(line => {
    const p = line.split('|').slice(1);
    return {
      transactionId: numberOrNull(p[0]),
      attachmentId: numberOrNull(p[1]),
      user: textOrNull(p[2]),
      remoteAddress: textOrNull(p[3]),
      remoteProcess: textOrNull(p[4]),
      remotePid: numberOrNull(p[5]),
      connectedAt: textOrNull(p[6]),
      startedAt: textOrNull(p[7]),
      ageSeconds: numberOrNull(p[8]),
      isolationMode: numberOrNull(p[9]),
      readOnly: numberOrNull(p[10]) === 1,
      oldestActive: numberOrNull(p[11]),
      active: numberOrNull(p[12]) === 1,
      changes: numberOrNull(p[13])
    };
  });
  return {
    health: { oldestTransaction, oldestActive, oldestSnapshot, nextTransaction, sweepInterval },
    transactions
  };
}

// Transacao mais antiga que esta conexao impede de limpar. Null: nao segura nada.
export function pinnedTransaction(item) {
  if (item.transactionId === null) return null;
  const readCommitted = [2, 3, 4].includes(item.isolationMode);
  if (readCommitted) return item.readOnly ? null : item.transactionId;
  // Snapshot: enxerga o banco desde a transacao mais antiga ativa quando comecou.
  return item.oldestActive ? Math.min(item.transactionId, item.oldestActive) : item.transactionId;
}

export function analyzeTransactionHolders({ health, transactions }) {
  const { oldestTransaction, nextTransaction } = health;
  const known = oldestTransaction !== null && nextTransaction !== null;
  const byAttachment = new Map();
  for (const item of transactions) {
    const pinned = pinnedTransaction(item);
    if (pinned === null) continue;
    const current = byAttachment.get(item.attachmentId);
    const changes = (current?.changes || 0) + (item.changes || 0);
    const oldest = !current || pinned < current.pinned ? { ...item, pinned } : current;
    byAttachment.set(item.attachmentId, { ...oldest, changes, transactions: (current?.transactions || 0) + 1 });
  }
  const sorted = [...byAttachment.values()].sort((a, b) => a.pinned - b.pinned);
  const holders = sorted.map((item, index) => ({
    ...item,
    heldGap: known ? Math.max(0, nextTransaction - item.pinned) : null,
    // Gap estimado se esta e as anteriores da lista fossem fechadas e o sweep rodasse.
    gapAfterClosing: known ? Math.max(0, nextTransaction - (sorted[index + 1]?.pinned ?? nextTransaction)) : null
  }));
  const gap = known ? Math.max(0, nextTransaction - oldestTransaction) : null;
  const heldGap = known ? Math.min(gap, holders[0]?.heldGap ?? 0) : null;
  return {
    gap,
    heldGap,
    sweepableGap: known ? gap - heldGap : null,
    holders
  };
}
