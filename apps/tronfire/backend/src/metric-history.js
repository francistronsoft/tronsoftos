// Historico agrupado para os graficos: media, maxima e hora do pico por intervalo.

export const historyRanges = {
  day: { hours: 24, stepMinutes: 10 },
  week: { hours: 24 * 7, stepMinutes: 60 },
  month: { hours: 24 * 30, stepMinutes: 240 }
};

export const gapMetricScope = 'TRANSACTION_GAP';

const bucket = column => `(floor(extract(epoch from ${column}) / $2::int) * $2::int)::float8`;

// $1 inicio, $2 intervalo em segundos, $3 processo do Firebird, $4 alias do banco
export const metricHistorySql = `
WITH rows AS (
  SELECT "scope", "target", "createdAt", "cpuPercent", "memoryPercent", "temperatureCelsius", "diskUsedPercent", "fileSizeBytes", "blockOutputBytes",
    lag("blockOutputBytes") OVER w AS previous,
    extract(epoch from "createdAt" - lag("createdAt") OVER w) AS seconds
  FROM "MetricSnapshot"
  WHERE "createdAt" >= $1::timestamp
    AND (("scope" = 'FIREBIRD' AND "target" = $3)
      OR "scope" = 'HOST'
      OR ("scope" = 'SERVER' AND "target" IN ('/firebird/data', '/firebird/backups'))
      OR ("scope" IN ('DATABASE', '${gapMetricScope}') AND "target" = $4))
  WINDOW w AS (PARTITION BY "scope", "target" ORDER BY "createdAt")
), readings AS (
  SELECT 'fbCpu' AS key, "createdAt" AS at, "cpuPercent"::float8 AS value FROM rows WHERE "scope" = 'FIREBIRD'
  UNION ALL SELECT 'fbMem', "createdAt", "memoryPercent"::float8 FROM rows WHERE "scope" = 'FIREBIRD'
  UNION ALL SELECT 'hostCpu', "createdAt", "cpuPercent"::float8 FROM rows WHERE "scope" = 'HOST'
  UNION ALL SELECT 'hostMem', "createdAt", "memoryPercent"::float8 FROM rows WHERE "scope" = 'HOST'
  UNION ALL SELECT 'hostDisk', "createdAt", "diskUsedPercent"::float8 FROM rows WHERE "scope" = 'HOST'
  UNION ALL SELECT 'hostTemp', "createdAt", "temperatureCelsius"::float8 FROM rows WHERE "scope" = 'HOST'
  UNION ALL SELECT 'write', "createdAt", (("blockOutputBytes" - previous) / seconds)::float8 FROM rows
    WHERE "scope" = 'FIREBIRD' AND "blockOutputBytes" >= previous AND seconds BETWEEN 1 AND 3600
  UNION ALL SELECT CASE "target" WHEN '/firebird/data' THEN 'diskData' ELSE 'diskBackup' END, "createdAt", "diskUsedPercent"::float8 FROM rows WHERE "scope" = 'SERVER'
  UNION ALL SELECT 'size', "createdAt", "fileSizeBytes"::float8 FROM rows WHERE "scope" = 'DATABASE'
  UNION ALL SELECT 'gap', "createdAt", "fileSizeBytes"::float8 FROM rows WHERE "scope" = '${gapMetricScope}'
)
SELECT key, ${bucket('at')} AS bucket, avg(value)::float8 AS average, max(value)::float8 AS maximum,
  (extract(epoch from (array_agg(at ORDER BY value DESC, at))[1]))::float8 AS "peakAt"
FROM readings WHERE value IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2`;

// $1 inicio, $2 intervalo em segundos, $3 id do banco
export const connectionHistorySql = `
SELECT 'conn' AS key, ${bucket('"collectedAt"')} AS bucket, avg("totalConnections")::float8 AS average, max("totalConnections")::float8 AS maximum,
  (extract(epoch from (array_agg("collectedAt" ORDER BY "totalConnections" DESC, "collectedAt"))[1]))::float8 AS "peakAt"
FROM "FirebirdConnectionSnapshot" WHERE "collectedAt" >= $1::timestamp AND "databaseId" = $3 GROUP BY 2 ORDER BY 2`;

export const backupHistorySql = `
SELECT 'backup' AS key, ${bucket('"startedAt"')} AS bucket,
  avg(extract(epoch from "finishedAt" - "startedAt") / 60)::float8 AS average, max(extract(epoch from "finishedAt" - "startedAt") / 60)::float8 AS maximum,
  (extract(epoch from (array_agg("startedAt" ORDER BY "finishedAt" - "startedAt" DESC, "startedAt"))[1]))::float8 AS "peakAt"
FROM "BackupJob" WHERE "startedAt" >= $1::timestamp AND "databaseId" = $3 AND "status" = 'SUCCESS' AND "finishedAt" >= "startedAt" GROUP BY 2 ORDER BY 2`;

export function buildMetricHistory(rows, { range, now = Date.now(), backupFailures = 0 }) {
  const { hours, stepMinutes } = historyRanges[range];
  const step = stepMinutes * 60_000;
  const byTime = new Map();
  const summary = {};
  const totals = {};
  for (const row of rows) {
    const time = row.bucket * 1000;
    if (!byTime.has(time)) byTime.set(time, {});
    byTime.get(time)[row.key] = [row.average, row.maximum];
    const total = totals[row.key] ||= { sum: 0, count: 0 };
    total.sum += row.average;
    total.count += 1;
    const current = summary[row.key];
    if (!current || row.maximum > current[1]) summary[row.key] = [0, row.maximum, Math.round(row.peakAt * 1000)];
  }
  for (const [key, total] of Object.entries(totals)) summary[key][0] = total.sum / total.count;
  // Intervalo sem leitura continua na lista, vazio, para a linha mostrar a falha.
  const last = Math.floor(now / step) * step;
  const first = byTime.size ? Math.min(...byTime.keys()) : last;
  const points = [];
  for (let time = Math.max(first, last - hours * 3_600_000); time <= last; time += step) {
    points.push({ t: time, v: byTime.get(time) || {} });
  }
  return { range, stepMinutes, points, summary, backupFailures };
}

export async function loadMetricHistory(prisma, { range, database, now = Date.now() }) {
  const { hours, stepMinutes } = historyRanges[range];
  const since = new Date(now - hours * 3_600_000);
  const at = since.toISOString().replace('Z', '');
  const step = stepMinutes * 60;
  const process = await prisma.metricSnapshot.findFirst({ where: { scope: 'FIREBIRD' }, orderBy: { createdAt: 'desc' }, select: { target: true } });
  const [metrics, connections, backups, backupFailures] = await Promise.all([
    prisma.$queryRawUnsafe(metricHistorySql, at, step, process?.target || '', database?.alias || ''),
    database ? prisma.$queryRawUnsafe(connectionHistorySql, at, step, database.id) : [],
    database ? prisma.$queryRawUnsafe(backupHistorySql, at, step, database.id) : [],
    database ? prisma.backupJob.count({ where: { databaseId: database.id, status: 'FAILED', createdAt: { gte: since } } }) : 0
  ]);
  return buildMetricHistory([...metrics, ...connections, ...backups], { range, now, backupFailures });
}
