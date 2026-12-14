import 'dotenv/config';
import cron from 'node-cron';
import { backupValidationFailurePolicy } from './validation-failure-policy.js';
import { cleanupBackupLogs } from './backup-log-retention.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { PrismaClient } from '@prisma/client';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const prisma = new PrismaClient();
let nextBackupLogCleanupAt = 0;
const execFileAsync = promisify(execFile);
const FIREBIRD_BIN = process.env.FIREBIRD_BIN || '/usr/local/firebird/bin';
const FIREBIRD_CONTAINER = process.env.FIREBIRD_CONTAINER || 'tronfire_firebird25';
const FIREBIRD_PASSWORD = process.env.FIREBIRD_PASSWORD || 'masterkey';
const FIREBIRD_EXEC_MODE = String(process.env.FIREBIRD_EXEC_MODE || 'container').toLowerCase();
const TRONFIRE_DEPLOYMENT_MODE = String(process.env.TRONFIRE_DEPLOYMENT_MODE || 'simple').toLowerCase();
const TRONFIRE_NODE_ROLE = String(process.env.TRONFIRE_NODE_ROLE || 'primary').toLowerCase();
const TRONSOFTOS_NODE_NAME = String(process.env.TRONSOFTOS_NODE_NAME || '').trim();
const FIREBIRD_HOST = process.env.FIREBIRD_HOST || (FIREBIRD_EXEC_MODE === 'host' || FIREBIRD_EXEC_MODE === 'direct' ? 'localhost' : 'host.docker.internal');
const HOST_PROC_ROOT = process.env.HOST_PROC_ROOT || '/host/proc';
const HOST_SYS_ROOT = process.env.HOST_SYS_ROOT || '/host/sys';
const FIREBIRD_HOST_TARGET = 'firebird_host';
const TRONSOFTOS_STATE_DIR = process.env.TRONSOFTOS_STATE_DIR || '/opt/tronsoftos/state';
const TRONSOFTOS_API_URL = String(process.env.TRONSOFTOS_API_URL || 'http://host.docker.internal:8080').replace(/\/+$/, '');
const HA_SYNC_ACTIVE_FILE = process.env.TRONSOFTOS_HA_SYNC_ACTIVE_FILE || `${TRONSOFTOS_STATE_DIR}/ha-sync.active`;
const CLUSTER_LOCK_FILE = process.env.TRONSOFTOS_CLUSTER_LOCK || `${TRONSOFTOS_STATE_DIR}/cluster-lock.json`;
const CLUSTER_SECRETS_FILE = process.env.TRONSOFTOS_CLUSTER_SECRETS || `${TRONSOFTOS_STATE_DIR}/cluster-secrets.env`;
const DEFAULT_BACKUP_FREQUENCY_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_BACKUP_FREQUENCY_MINUTES, 30);
const DEFAULT_BACKUP_RETENTION_DAYS = normalizePositiveMinutes(process.env.TRONFIRE_BACKUP_RETENTION_DAYS, 30);
const BACKUP_TIMEOUT_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_BACKUP_TIMEOUT_MINUTES, 120, 30, 1440);
const BACKUP_VALIDATION_TIMEOUT_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_BACKUP_VALIDATION_TIMEOUT_MINUTES, 45, 15, 240);
const BACKUP_VALIDATION_MODE = String(process.env.TRONFIRE_BACKUP_VALIDATION_MODE || 'daily').toLowerCase();
const BACKUP_VALIDATION_HOUR = normalizeHour(process.env.TRONFIRE_BACKUP_VALIDATION_HOUR, 4);
const BACKUP_VALIDATION_WINDOW_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_BACKUP_VALIDATION_WINDOW_MINUTES, 120, 30, 720);
const BACKUP_VALIDATION_MAX_AGE_HOURS = normalizePositiveMinutes(process.env.TRONFIRE_BACKUP_VALIDATION_MAX_AGE_HOURS, 168, 6, 336);
const BACKUP_RESTORE_VALIDATION_WINDOW = String(process.env.TRONFIRE_BACKUP_RESTORE_VALIDATION_WINDOW || '03:00-06:00').trim();
const BACKUP_RESTORE_VALIDATION_WEEKDAY = String(process.env.TRONFIRE_BACKUP_RESTORE_VALIDATION_WEEKDAY || 'monday').trim();
const FIREBIRD_SWEEP_ENABLED = !['0', 'false', 'off', 'disabled', 'never'].includes(String(process.env.TRONFIRE_FIREBIRD_SWEEP_ENABLED || 'true').toLowerCase());
const FIREBIRD_SWEEP_CRON = String(process.env.TRONFIRE_FIREBIRD_SWEEP_CRON || '0 6,15 * * *').trim();
const FIREBIRD_SWEEP_TIMEZONE = String(process.env.TRONFIRE_FIREBIRD_SWEEP_TIMEZONE || process.env.TZ || 'America/Sao_Paulo').trim();
const FIREBIRD_SWEEP_TIMEOUT_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_FIREBIRD_SWEEP_TIMEOUT_MINUTES, 180, 30, 720);
const FIREBIRD_SWEEP_RETRY_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_FIREBIRD_SWEEP_RETRY_MINUTES, 10, 1, 120);
const FIREBIRD_SWEEP_MAX_RETRIES = normalizePositiveMinutes(process.env.TRONFIRE_FIREBIRD_SWEEP_MAX_RETRIES, 6, 1, 24);
const FIREBIRD_QUERY_TIMEOUT_SECONDS = normalizePositiveMinutes(process.env.TRONFIRE_FIREBIRD_QUERY_TIMEOUT_SECONDS, 20, 5, 600);
const FIREBIRD_HEALTH_COOLDOWN_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_FIREBIRD_HEALTH_COOLDOWN_MINUTES, 10, 1, 120);
const ORPHANED_BACKUP_MIN_AGE_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_BACKUP_ORPHANED_MIN_AGE_MINUTES, 5, 1, 60);
const FIREBIRD_SESSION_RETENTION_DAYS = 30;
const FIREBIRD_SESSION_INTERVAL_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_FIREBIRD_SESSION_INTERVAL_MINUTES, 5, 1, 60);
let lastSessionCollectionAt = 0;
const FIREBIRD_UNRESPONSIVE_FAILURE_THRESHOLD = normalizePositiveMinutes(process.env.TRONFIRE_FIREBIRD_UNRESPONSIVE_FAILURES, 5, 1, 10);
const FIREBIRD_RESTORE_GRACE_MINUTES = normalizePositiveMinutes(process.env.TRONFIRE_FIREBIRD_RESTORE_GRACE_MINUTES, 5, 1, 60);
const CONFIGURED_RUNNING_BACKUP_TTL_MINUTES = Number(process.env.TRONFIRE_BACKUP_RUNNING_TTL_MINUTES || 60);
const RUNNING_BACKUP_TTL_MINUTES = Number.isFinite(CONFIGURED_RUNNING_BACKUP_TTL_MINUTES)
  ? Math.max(CONFIGURED_RUNNING_BACKUP_TTL_MINUTES, 30)
  : 60;
const RUNNING_BACKUP_TTL_MS = RUNNING_BACKUP_TTL_MINUTES * 60 * 1000;
const BACKUP_TIMEOUT_MS = BACKUP_TIMEOUT_MINUTES * 60 * 1000;
const BACKUP_VALIDATION_TIMEOUT_MS = BACKUP_VALIDATION_TIMEOUT_MINUTES * 60 * 1000;
const FIREBIRD_SWEEP_TIMEOUT_MS = FIREBIRD_SWEEP_TIMEOUT_MINUTES * 60 * 1000;
const FIREBIRD_SWEEP_RETRY_MS = FIREBIRD_SWEEP_RETRY_MINUTES * 60 * 1000;
const ORPHANED_BACKUP_MIN_AGE_MS = ORPHANED_BACKUP_MIN_AGE_MINUTES * 60 * 1000;
const FIREBIRD_PROCESS_NAMES = new Set(['fbguard', 'fbserver', 'fb_inet_server', 'fb_smp_server', 'firebird']);
const METRIC_CONTAINERS = [
  'tronfire_firebird25',
  'tronfire_postgres',
  'tronfire_redis',
  'tronfire_backend',
  'tronfire_worker'
].filter(name => FIREBIRD_EXEC_MODE === 'container' || name !== FIREBIRD_CONTAINER);
const FIREBIRD_ROUTINE_LOCK_KEY = '__firebird_global__';
const FIREBIRD_TOOL_CHECK_TTL_MS = 60 * 60 * 1000;
let backupRunning = false;
let scheduledSweepRunning = false;
let scheduledSweepRetryTimer = null;
let scheduledSweepRetryCount = 0;
let sessionCollectionRunning = false;
let firebirdToolCheckPromise = null;
let firebirdToolsCheckedAt = 0;
const firebirdSessionFailureCounts = new Map();
const databaseRoutineLocks = new Map();
const firebirdCircuitBreakers = new Map();

function normalizePositiveMinutes(value, fallback, min = 1, max = 10080) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function normalizeHour(value, fallback = 4) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.min(23, Math.round(number)));
}

function haSyncActive() {
  try {
    const stat = fs.statSync(HA_SYNC_ACTIVE_FILE);
    return Date.now() - stat.mtimeMs < 1000 * 60 * 60 * 2;
  } catch {
    return false;
  }
}

function firebirdExecOptions(timeout = 60_000, maxBuffer = 1024 * 1024 * 5) {
  const firebirdHome = process.env.FIREBIRD || '/usr/local/firebird';
  const firebirdLib = process.env.FIREBIRD_LIB || '/usr/local/firebird/lib';
  const currentLdPath = process.env.LD_LIBRARY_PATH || '';
  return {
    timeout,
    maxBuffer,
    env: {
      ...process.env,
      FIREBIRD: firebirdHome,
      LD_LIBRARY_PATH: [firebirdLib, currentLdPath].filter(Boolean).join(':')
    }
  };
}

async function docker(args, timeout = 60_000) {
  const { stdout, stderr } = await execFileAsync('docker', args, { timeout, maxBuffer: 1024 * 1024 * 10 });
  return { stdout, stderr };
}

async function localExec(args, timeout = 60_000) {
  const [command, ...commandArgs] = args;
  const { stdout, stderr } = await execFileAsync(command, commandArgs, { timeout, maxBuffer: 1024 * 1024 * 10 });
  return { stdout, stderr };
}

async function dockerExec(args, timeout = 60_000, operationClass = 'manual') {
  if (FIREBIRD_EXEC_MODE === 'host') {
    return runHostFirebirdShell(args, timeout, operationClass);
  }
  if (FIREBIRD_EXEC_MODE === 'direct') {
    const [command, ...commandArgs] = args;
    const { stdout, stderr } = await execFileAsync(command, commandArgs, firebirdExecOptions(timeout));
    return { stdout, stderr };
  }
  const { stdout, stderr } = await execFileAsync('docker', ['exec', FIREBIRD_CONTAINER, ...args], { timeout, maxBuffer: 1024 * 1024 * 5 });
  return { stdout, stderr };
}

function parseEnvFile(filePath) {
  try {
    return Object.fromEntries(
      fs.readFileSync(filePath, 'utf8')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#') && line.includes('='))
        .map(line => {
          const index = line.indexOf('=');
          return [line.slice(0, index).trim(), line.slice(index + 1).trim().replace(/^['"]|['"]$/g, '')];
        })
    );
  } catch {
    return {};
  }
}

function internalTokenValue() {
  return process.env.TRONSOFTOS_INTERNAL_TOKEN || parseEnvFile(CLUSTER_SECRETS_FILE).TRONSOFTOS_INTERNAL_TOKEN || '';
}

function shellCommandFromArgs(args = []) {
  if (args[0] === 'sh' && args[1] === '-lc') return String(args[2] || '');
  const [command, ...commandArgs] = args;
  return [command, ...commandArgs].map(shQuote).join(' ');
}

function postJsonLong(urlString, body, headers = {}, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const data = JSON.stringify(body);
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, {
      method: 'POST',
      headers: {
        ...headers,
        'content-length': Buffer.byteLength(data)
      }
    }, (res) => {
      const chunks = [];
      res.setEncoding('utf8');
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = chunks.join('');
        let payload = {};
        try {
          payload = text ? JSON.parse(text) : {};
        } catch (err) {
          const error = new Error(`Resposta invalida do TronSystem: ${err.message}`);
          error.statusCode = res.statusCode;
          error.body = text.slice(0, 1000);
          reject(error);
          return;
        }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, payload });
      });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Tempo limite excedido na chamada HTTP host apos ${Math.round(timeoutMs / 60000)} min`));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function runHostFirebirdShell(args, timeoutMs = 60_000, operationClass = 'manual') {
  const token = internalTokenValue();
  if (!token) throw new Error('TRONSOFTOS_INTERNAL_TOKEN nao configurado');
  const response = await postJsonLong(
    `${TRONSOFTOS_API_URL}/api/host/firebird/script`,
    {
      script: `# TronFire host Firebird script\n${shellCommandFromArgs(args)}\n`,
      timeoutMs, operationClass, origin: 'worker'
    },
    {
      'content-type': 'application/json',
      'x-tronsoftos-token': token
    },
    timeoutMs + 120_000
  );
  const payload = response.payload || {};
  if (Number(payload.monitorSlowFailures) >= 2) {
    await createAlertOnce('FIREBIRD_MONITOR_SLOW', 'WARNING', 'Duas sondagens Firebird consecutivas excederam o limite de duracao. Verifique o ambiente sem disparar novas consultas.');
  } else if (payload.monitorSlowFailures === 0 && payload.ok !== false) {
    await resolveActiveAlertsByType('FIREBIRD_MONITOR_SLOW');
  }
  if (!response.ok) {
    const error = new Error(payload.error || `TronSoftOS HTTP ${response.status}`);
    error.payload = payload;
    error.deferred = payload.deferred === true;
    throw error;
  }
  if (payload.ok === false) {
    const error = new Error(payload.error || 'Script Firebird falhou no host');
    error.payload = payload;
    error.deferred = payload.deferred === true;
    error.stdout = payload.stdout || '';
    error.stderr = payload.stderr || '';
    throw error;
  }
  return {
    stdout: stripHostScriptControlOutput(payload.stdout || ''),
    stderr: payload.stderr || ''
  };
}

function stripHostScriptControlOutput(stdout = '') {
  return String(stdout || '')
    .split(/\r?\n/)
    .filter((line) => {
      try {
        const parsed = JSON.parse(line);
        return !(parsed?.ok === true && String(parsed?.script || '').includes('tronsoftos-firebird-'));
      } catch {
        return true;
      }
    })
    .join('\n');
}

function isPrimaryNode() {
  return TRONFIRE_NODE_ROLE === 'primary';
}

function isServingProductionNode() {
  if (!isPrimaryNode()) return false;
  if (TRONFIRE_DEPLOYMENT_MODE !== 'ha') return true;
  try {
    const lock = JSON.parse(fs.readFileSync(CLUSTER_LOCK_FILE, 'utf8'));
    return !lock.active_node || !TRONSOFTOS_NODE_NAME || lock.active_node === TRONSOFTOS_NODE_NAME;
  } catch {
    return true;
  }
}

function databaseOperationActive(db, now = new Date()) {
  if (String(db.operationStatus || 'IDLE').toUpperCase() !== 'RUNNING') return false;
  if (!db.operationExpiresAt) return true;
  return new Date(db.operationExpiresAt) > now;
}

function databaseInPostRestoreGrace(db, now = new Date()) {
  const operationKind = String(db?.operationKind || '').toUpperCase();
  if (!operationKind.includes('RESTORE')) return false;
  const startedAt = db?.operationStartedAt ? new Date(db.operationStartedAt).getTime() : 0;
  if (!Number.isFinite(startedAt) || !startedAt) return false;
  return now.getTime() - startedAt < FIREBIRD_RESTORE_GRACE_MINUTES * 60 * 1000;
}

async function clearExpiredDatabaseOperation(db) {
  const now = new Date();
  if (!db?.id || !db.operationExpiresAt || String(db.operationStatus || 'IDLE').toUpperCase() !== 'RUNNING') return db;
  if (new Date(db.operationExpiresAt) > now) return db;
  return prisma.managedDatabase.update({
    where: { id: db.id },
    data: {
      operationStatus: 'IDLE',
      operationKind: null,
      operationToken: null,
      operationStartedAt: null,
      operationExpiresAt: null,
      operationMessage: null
    }
  });
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function firebirdDbConnect(filePath) {
  const value = String(filePath || '').trim();
  if (FIREBIRD_EXEC_MODE === 'host' || FIREBIRD_EXEC_MODE === 'direct') return `${FIREBIRD_HOST}:${value}`;
  return value;
}

function firebirdSessionDate(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  const parsed = new Date(text.replace(' ', 'T'));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseFirebirdSessions(stdout) {
  return String(stdout || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('TRONATT|'))
    .map(line => {
      const [attachmentId, user, remoteAddress, remoteProcess, remotePid, connectedAt, state] = line.slice('TRONATT|'.length).split('|');
      return {
        attachmentId: Number(attachmentId) || null,
        user: String(user || '').trim() || null,
        remoteAddress: String(remoteAddress || '').trim() || null,
        remoteProcess: String(remoteProcess || '').trim() || null,
        remotePid: Number(remotePid) || null,
        connectedAtText: String(connectedAt || '').trim(),
        connectedAt: firebirdSessionDate(connectedAt),
        state: Number(state) === 1 ? 'ACTIVE' : 'IDLE'
      };
    });
}

async function queryFirebirdSessions(db) {
  const sql = [
    'SET HEADING OFF;',
    'SET LIST OFF;',
    'SELECT',
    "  'TRONATT|' ||",
    "  CAST(MON$ATTACHMENT_ID AS VARCHAR(20)) || '|' ||",
    "  COALESCE(REPLACE(TRIM(MON$USER), '|', '/'), '') || '|' ||",
    "  COALESCE(REPLACE(TRIM(MON$REMOTE_ADDRESS), '|', '/'), '') || '|' ||",
    "  COALESCE(REPLACE(TRIM(MON$REMOTE_PROCESS), '|', '/'), '') || '|' ||",
    "  COALESCE(CAST(MON$REMOTE_PID AS VARCHAR(20)), '') || '|' ||",
    "  COALESCE(CAST(MON$TIMESTAMP AS VARCHAR(30)), '') || '|' ||",
    '  CAST(MON$STATE AS VARCHAR(10))',
    'FROM MON$ATTACHMENTS',
    'WHERE MON$ATTACHMENT_ID <> CURRENT_CONNECTION',
    'ORDER BY MON$TIMESTAMP;',
    'COMMIT;',
    'QUIT;'
  ].join('\n');
  const cmd = [
    `run_with_timeout() { ${firebirdTimeoutSecondsCommand()}; };`,
    `printf %s ${shQuote(`${sql}\n`)}`,
    '|',
    'run_with_timeout',
    shQuote(`${FIREBIRD_BIN}/isql`),
    '-q',
    '-user SYSDBA',
    `-password ${shQuote(FIREBIRD_PASSWORD)}`,
    shQuote(firebirdDbConnect(db.filePath))
  ].join(' ');
  const { stdout } = await dockerExec(['sh', '-lc', cmd], (FIREBIRD_QUERY_TIMEOUT_SECONDS + 15) * 1000, 'monitor');
  return parseFirebirdSessions(stdout);
}

async function collectFirebirdSessionHistory() {
  if (!isServingProductionNode() || sessionCollectionRunning) return;
  if (Date.now() - lastSessionCollectionAt < FIREBIRD_SESSION_INTERVAL_MINUTES * 60000) return;
  lastSessionCollectionAt = Date.now();
  sessionCollectionRunning = true;
  let db = null;
  try {
    db = await prisma.managedDatabase.findFirst({
      where: {
        type: { not: 'ARQUIVADO' },
        OR: [{ isPrimary: true }, { type: 'PRODUCAO' }]
      },
      orderBy: [{ isPrimary: 'desc' }, { updatedAt: 'asc' }]
    });
    if (!db) return;
    db = await clearExpiredDatabaseOperation(db);
    if (databaseOperationActive(db) || databaseInPostRestoreGrace(db)) {
      firebirdSessionFailureCounts.delete(db.id);
      firebirdCircuitBreakers.delete(circuitKey(db));
      return;
    }
    if (databaseRoutineActive(db) || firebirdCircuitOpen(db)) return;
    const sessions = await withDatabaseRoutineLock(db, 'session-history', () => queryFirebirdSessions(db));
    if (!sessions) return;
    const now = new Date();
    const sourceNode = process.env.TRONSOFTOS_NODE_NAME || null;
    const sessionKeys = [];

    await prisma.firebirdConnectionSnapshot.create({
      data: { databaseId: db.id, totalConnections: sessions.length, sourceNode, collectedAt: now }
    });

    for (const session of sessions) {
      const rawKey = [db.id, sourceNode || '', session.attachmentId || '', session.connectedAtText, session.remoteAddress || '', session.remotePid || ''].join('|');
      const sessionKey = crypto.createHash('sha256').update(rawKey).digest('hex');
      sessionKeys.push(sessionKey);
      await prisma.firebirdSession.upsert({
        where: { sessionKey },
        create: {
          sessionKey,
          databaseId: db.id,
          attachmentId: session.attachmentId,
          user: session.user,
          remoteAddress: session.remoteAddress,
          remoteProcess: session.remoteProcess,
          remotePid: session.remotePid,
          connectedAt: session.connectedAt,
          firstSeenAt: now,
          lastSeenAt: now,
          disconnectedAt: null,
          lastState: session.state,
          sourceNode
        },
        update: {
          user: session.user,
          remoteAddress: session.remoteAddress,
          remoteProcess: session.remoteProcess,
          remotePid: session.remotePid,
          connectedAt: session.connectedAt,
          lastSeenAt: now,
          disconnectedAt: null,
          lastState: session.state,
          sourceNode
        }
      });
    }

    await prisma.firebirdSession.updateMany({
      where: {
        databaseId: db.id,
        disconnectedAt: null,
        ...(sessionKeys.length ? { sessionKey: { notIn: sessionKeys } } : {})
      },
      data: { disconnectedAt: now }
    });

    const cutoff = new Date(now.getTime() - FIREBIRD_SESSION_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    await Promise.all([
      prisma.firebirdConnectionSnapshot.deleteMany({ where: { collectedAt: { lt: cutoff } } }),
      prisma.firebirdSession.deleteMany({ where: { lastSeenAt: { lt: cutoff } } })
    ]);
    firebirdSessionFailureCounts.delete(db.id);
    await resolveActiveAlertsByType(`FIREBIRD_UNRESPONSIVE_${db.alias}`);
  } catch (err) {
    if (err.deferred) return;
    console.error('[worker] firebird session history error', err.message);
    if (db?.id && db?.alias) {
      const failures = (firebirdSessionFailureCounts.get(db.id) || 0) + 1;
      firebirdSessionFailureCounts.set(db.id, failures);
      if (isFirebirdConnectivityError(err) && failures >= FIREBIRD_UNRESPONSIVE_FAILURE_THRESHOLD) {
        await createAlertOnce(
          `FIREBIRD_UNRESPONSIVE_${db.alias}`,
          'CRITICAL',
          `Firebird sem resposta: ${db.name} (${firebirdConnectionFailureMessage(err)})`
        );
      }
    }
  } finally {
    sessionCollectionRunning = false;
  }
}

function firebirdCreateTarget(filePath) {
  return firebirdDbConnect(filePath);
}

function backupStamp() {
  return new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

function parsePercent(value) {
  const parsed = Number(String(value || '').replace('%', '').trim().replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function parseBytes(value) {
  const text = String(value || '').trim();
  if (!text || text === '0B') return 0n;
  const match = text.match(/^([\d.,]+)\s*([kmgtp]?i?b|b)$/i);
  if (!match) return null;
  const amount = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(amount)) return null;
  const unit = match[2].toLowerCase();
  const factors = {
    b: 1,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
    tb: 1000 ** 4,
    pb: 1000 ** 5,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
    pib: 1024 ** 5
  };
  return BigInt(Math.round(amount * (factors[unit] || 1)));
}

function parsePair(value) {
  const [left, right] = String(value || '').split('/').map(part => part.trim());
  return [parseBytes(left), parseBytes(right)];
}

function bigIntOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  try { return BigInt(value); } catch { return null; }
}

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8').trim();
}

function listHostFirebirdPids() {
  if (!fs.existsSync(HOST_PROC_ROOT)) return [];
  const pids = [];
  for (const entry of fs.readdirSync(HOST_PROC_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
    try {
      const comm = readText(`${HOST_PROC_ROOT}/${entry.name}/comm`);
      if (FIREBIRD_PROCESS_NAMES.has(comm)) pids.push(entry.name);
    } catch {
      // Process may have exited between readdir and read.
    }
  }
  return pids;
}

function readHostCpuJiffies() {
  const firstLine = fs.readFileSync(`${HOST_PROC_ROOT}/stat`, 'utf8').split(/\r?\n/)[0] || '';
  return firstLine.split(/\s+/).slice(1).reduce((sum, value) => sum + Number(value || 0), 0);
}

function readProcessJiffies(pid) {
  const stat = fs.readFileSync(`${HOST_PROC_ROOT}/${pid}/stat`, 'utf8');
  const end = stat.lastIndexOf(')');
  const fields = stat.slice(end + 2).trim().split(/\s+/);
  return Number(fields[11] || 0) + Number(fields[12] || 0);
}

function readProcessStartJiffies(pid) {
  const stat = fs.readFileSync(`${HOST_PROC_ROOT}/${pid}/stat`, 'utf8');
  const end = stat.lastIndexOf(')');
  const fields = stat.slice(end + 2).trim().split(/\s+/);
  return Number(fields[19] || 0);
}

function readHostMemTotalBytes() {
  const meminfo = fs.readFileSync(`${HOST_PROC_ROOT}/meminfo`, 'utf8');
  const match = meminfo.match(/^MemTotal:\s+(\d+)\s+kB/m);
  return match ? BigInt(match[1]) * 1024n : null;
}

function readHostMemAvailableBytes() {
  const meminfo = fs.readFileSync(`${HOST_PROC_ROOT}/meminfo`, 'utf8');
  const available = meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m)?.[1];
  if (available) return BigInt(available) * 1024n;
  const free = meminfo.match(/^MemFree:\s+(\d+)\s+kB/m)?.[1] || '0';
  const buffers = meminfo.match(/^Buffers:\s+(\d+)\s+kB/m)?.[1] || '0';
  const cached = meminfo.match(/^Cached:\s+(\d+)\s+kB/m)?.[1] || '0';
  return BigInt(Number(free) + Number(buffers) + Number(cached)) * 1024n;
}

function readHostCpuSample() {
  const firstLine = fs.readFileSync(`${HOST_PROC_ROOT}/stat`, 'utf8').split(/\r?\n/)[0] || '';
  const fields = firstLine.split(/\s+/).slice(1).map(value => Number(value || 0));
  const idle = (fields[3] || 0) + (fields[4] || 0);
  const total = fields.reduce((sum, value) => sum + value, 0);
  return { idle, total };
}

function readHostTemperatureCelsius() {
  const candidates = [];
  const addCandidate = (value, preferred = false) => {
    if (!Number.isFinite(value)) return;
    const celsius = value > 1000 ? value / 1000 : value;
    if (celsius >= 0 && celsius <= 115) candidates.push({ value: celsius, preferred });
  };
  try {
    const thermalRoot = `${HOST_SYS_ROOT}/class/thermal`;
    for (const item of fs.readdirSync(thermalRoot, { withFileTypes: true })) {
      if (!item.isDirectory() || !item.name.startsWith('thermal_zone')) continue;
      const tempPath = `${thermalRoot}/${item.name}/temp`;
      if (!fs.existsSync(tempPath)) continue;
      const typePath = `${thermalRoot}/${item.name}/type`;
      const type = fs.existsSync(typePath) ? fs.readFileSync(typePath, 'utf8').trim().toLowerCase() : '';
      const raw = Number(fs.readFileSync(tempPath, 'utf8').trim());
      addCandidate(raw, /cpu|core|pkg|package|x86|acpi/.test(type));
    }
  } catch {
    // Some VMs and hosts do not expose thermal sensors to containers.
  }
  try {
    const hwmonRoot = `${HOST_SYS_ROOT}/class/hwmon`;
    for (const item of fs.readdirSync(hwmonRoot, { withFileTypes: true })) {
      if (!item.isDirectory() && !item.isSymbolicLink()) continue;
      const deviceRoot = `${hwmonRoot}/${item.name}`;
      for (const fileName of fs.readdirSync(deviceRoot)) {
        if (!/^temp\d+_input$/.test(fileName)) continue;
        const sensorName = fileName.replace(/_input$/, '');
        const labelPath = `${deviceRoot}/${sensorName}_label`;
        const label = fs.existsSync(labelPath) ? fs.readFileSync(labelPath, 'utf8').trim().toLowerCase() : '';
        const namePath = `${deviceRoot}/name`;
        const name = fs.existsSync(namePath) ? fs.readFileSync(namePath, 'utf8').trim().toLowerCase() : '';
        const raw = Number(fs.readFileSync(`${deviceRoot}/${fileName}`, 'utf8').trim());
        addCandidate(raw, /cpu|core|pkg|package|x86|k10temp|coretemp|acpi/.test(`${label} ${name}`));
      }
    }
  } catch {
    // hwmon is optional and commonly absent inside virtual machines.
  }
  const preferred = candidates.filter(candidate => candidate.preferred).map(candidate => candidate.value);
  const values = preferred.length ? preferred : candidates.map(candidate => candidate.value);
  return values.length ? Math.round(Math.max(...values) * 10) / 10 : null;
}

async function readSensorsTemperatureCelsius() {
  try {
    const { stdout } = await execFileAsync('sensors', ['-u'], { timeout: 10_000, maxBuffer: 1024 * 1024 });
    const values = [];
    for (const match of stdout.matchAll(/temp\d+_input:\s*([+-]?\d+(?:\.\d+)?)/g)) {
      const celsius = Number(match[1]);
      if (Number.isFinite(celsius) && celsius >= 0 && celsius <= 115) values.push(celsius);
    }
    return values.length ? Math.round(Math.max(...values) * 10) / 10 : null;
  } catch {
    return null;
  }
}

function readProcessRssBytes(pid) {
  const status = fs.readFileSync(`${HOST_PROC_ROOT}/${pid}/status`, 'utf8');
  const match = status.match(/^VmRSS:\s+(\d+)\s+kB/m);
  return match ? BigInt(match[1]) * 1024n : 0n;
}

function readProcessIoBytes(pid) {
  try {
    const io = fs.readFileSync(`${HOST_PROC_ROOT}/${pid}/io`, 'utf8');
    const read = io.match(/^read_bytes:\s+(\d+)/m)?.[1] || '0';
    const write = io.match(/^write_bytes:\s+(\d+)/m)?.[1] || '0';
    return { readBytes: BigInt(read), writeBytes: BigInt(write) };
  } catch {
    return { readBytes: 0n, writeBytes: 0n };
  }
}

async function createAlertOnce(type, severity, message) {
  const existing = await prisma.alert.findFirst({ where: { type, severity, resolved: false } });
  if (!existing) {
    await prisma.alert.create({ data: { type, severity, message } });
  }
}

async function resolveActiveAlertsByType(type) {
  await prisma.alert.updateMany({
    where: { type, resolved: false },
    data: { resolved: true }
  });
}

function firebirdConnectionFailureMessage(err) {
  const message = String(err?.message || err || '').toLowerCase();
  if (message.includes('internal error')) return 'erro interno do Firebird';
  if (message.includes('socket hang up')) return 'conexao interrompida';
  if (message.includes('timeout') || message.includes('errno = 110') || message.includes('timed out')) return 'timeout de conexao';
  if (message.includes('connection refused') || message.includes('errno = 111')) return 'conexao recusada';
  if (message.includes('unavailable') || message.includes('unable to complete network request')) return 'falha de conexao';
  return 'consulta de monitoramento falhou';
}

function circuitKey(db) {
  return db?.id || db?.alias || String(db?.filePath || 'unknown');
}

function firebirdCircuit(db) {
  return firebirdCircuitBreakers.get(circuitKey(db)) || { failures: 0, degradedUntil: 0, reason: '' };
}

function firebirdCircuitOpen(db) {
  const state = firebirdCircuit(db);
  if (!state.degradedUntil || Date.now() >= state.degradedUntil) return false;
  return state;
}

function isFirebirdTimeoutError(err) {
  const message = String(err?.message || err || '').toLowerCase();
  return err?.killed || err?.signal || err?.code === 'ETIMEDOUT' || message.includes('timeout') || message.includes('tempo limite');
}

function isFirebirdConnectivityError(err) {
  const message = String(err?.message || err || '').toLowerCase();
  return isFirebirdTimeoutError(err)
    || message.includes('internal error')
    || message.includes('socket hang up')
    || message.includes('errno = 110')
    || message.includes('errno = 111')
    || message.includes('connection refused')
    || message.includes('unable to complete network request')
    || message.includes('unavailable');
}

async function markFirebirdSuccess(db) {
  firebirdCircuitBreakers.delete(circuitKey(db));
  if (db?.alias) {
    await resolveActiveAlertsByType(`FIREBIRD_DEGRADED_${db.alias}`);
  }
}

async function markFirebirdFailure(db, err, context) {
  if (!db?.id) return;
  if (databaseInPostRestoreGrace(db)) return;
  const key = circuitKey(db);
  const current = firebirdCircuit(db);
  const failures = current.failures + 1;
  const reason = firebirdConnectionFailureMessage(err);
  const data = { failures, reason, degradedUntil: current.degradedUntil || 0 };
  if (isFirebirdConnectivityError(err) && (failures >= FIREBIRD_UNRESPONSIVE_FAILURE_THRESHOLD || isFirebirdTimeoutError(err))) {
    data.degradedUntil = Date.now() + FIREBIRD_HEALTH_COOLDOWN_MINUTES * 60 * 1000;
    await prisma.managedDatabase.update({
      where: { id: db.id },
      data: { status: 'DEGRADED', lastCheckAt: new Date() }
    }).catch(() => {});
    await createAlertOnce(
      `FIREBIRD_DEGRADED_${db.alias}`,
      'CRITICAL',
      `Firebird degradado em ${db.name}: ${reason}. Rotinas automaticas pausadas por ${FIREBIRD_HEALTH_COOLDOWN_MINUTES} min. Origem: ${context}`
    );
  }
  firebirdCircuitBreakers.set(key, data);
}

async function recordValidationFailure(db, err, windowKey) {
  if (!db?.id) return;
  const reason = firebirdConnectionFailureMessage(err);
  const policy = backupValidationFailurePolicy({ reason, windowKey });
  await createAlertOnce(
    `BACKUP_VALIDATION_FAILED_${db.alias}`,
    'CRITICAL',
    `Validacao do backup falhou para ${db.name}: ${reason}. Backup colocado em quarentena; novas validacoes serao evitadas ate a proxima janela semanal.`
  );
  if (policy.windowKey) {
    console.warn(`[worker] validacao bloqueada para ${db.alias} na janela ${policy.windowKey}: ${policy.reason}`);
  }
}

function activeRoutineLock(key) {
  const active = databaseRoutineLocks.get(key);
  if (!active) return false;
  if (Date.now() - active.startedAt < 60 * 60 * 1000) return active;
  databaseRoutineLocks.delete(key);
  return false;
}

function databaseRoutineActive(db) {
  return activeRoutineLock(FIREBIRD_ROUTINE_LOCK_KEY) || activeRoutineLock(circuitKey(db));
}

function setDatabaseRoutineLock(db, routine) {
  const lock = { routine, databaseAlias: db?.alias || null, startedAt: Date.now() };
  databaseRoutineLocks.set(FIREBIRD_ROUTINE_LOCK_KEY, lock);
  databaseRoutineLocks.set(circuitKey(db), lock);
}

function clearDatabaseRoutineLock(db, routine) {
  for (const key of [FIREBIRD_ROUTINE_LOCK_KEY, circuitKey(db)]) {
    const current = databaseRoutineLocks.get(key);
    if (current?.routine === routine) databaseRoutineLocks.delete(key);
  }
}

async function withDatabaseRoutineLock(db, routine, fn) {
  const key = circuitKey(db);
  const active = activeRoutineLock(FIREBIRD_ROUTINE_LOCK_KEY) || activeRoutineLock(key);
  if (active) {
    console.log(`[worker] ${routine} ignorado: Firebird ja possui rotina ${active.routine} em andamento${active.databaseAlias ? ` para ${active.databaseAlias}` : ''}`);
    return null;
  }
  const circuit = firebirdCircuitOpen(db);
  if (circuit) {
    const remainingMinutes = Math.ceil((circuit.degradedUntil - Date.now()) / 60000);
    console.log(`[worker] ${routine} adiado: ${db.alias} em estado degradado por mais ${remainingMinutes} min (${circuit.reason})`);
    return null;
  }
  setDatabaseRoutineLock(db, routine);
  try {
    const result = await fn();
    await markFirebirdSuccess(db);
    return result;
  } catch (err) {
    if (!err.deferred) await markFirebirdFailure(db, err, routine);
    throw err;
  } finally {
    clearDatabaseRoutineLock(db, routine);
  }
}

async function backupToolProcesses() {
  try {
    const { stdout } = await dockerExec(['sh', '-lc', 'ps -eo pid,args 2>/dev/null || ps aux 2>/dev/null'], 10_000);
    return String(stdout || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => /\b(gbak|gzip|nbackup|gfix)\b/i.test(line));
  } catch {
    return [];
  }
}

function staleRunningBackupWhere(databaseId = null) {
  const cutoff = new Date(Date.now() - RUNNING_BACKUP_TTL_MS);
  return {
    status: 'RUNNING',
    ...(databaseId ? { databaseId } : {}),
    OR: [
      { startedAt: null },
      { startedAt: { lt: cutoff } }
    ]
  };
}

function orphanedRunningBackupWhere(databaseId = null) {
  const cutoff = new Date(Date.now() - ORPHANED_BACKUP_MIN_AGE_MS);
  return {
    status: 'RUNNING',
    ...(databaseId ? { databaseId } : {}),
    OR: [
      { startedAt: null },
      { startedAt: { lt: cutoff } }
    ]
  };
}

function commandTimeoutMessage(err, phase, timeoutMinutes) {
  const timedOut = err?.killed || err?.signal === 'SIGTERM' || err?.code === 'ETIMEDOUT';
  if (!timedOut) return err?.message || String(err);
  return `Tempo limite excedido na ${phase} apos ${timeoutMinutes} min`;
}

function firebirdTimeoutCommand(minutes) {
  const timeout = Math.max(1, Math.round(Number(minutes) || BACKUP_TIMEOUT_MINUTES));
  return `if command -v timeout >/dev/null 2>&1; then timeout -k 30s ${timeout}m "$@"; else "$@"; fi`;
}

function firebirdTimeoutSecondsCommand(seconds = FIREBIRD_QUERY_TIMEOUT_SECONDS) {
  const timeout = Math.max(5, Math.round(Number(seconds) || FIREBIRD_QUERY_TIMEOUT_SECONDS));
  return `if command -v timeout >/dev/null 2>&1; then timeout -k 5s ${timeout}s "$@"; else "$@"; fi`;
}

async function markStaleRunningBackupsFailed(databaseId = null, reason = 'stale-running-backup-cleanup') {
  const staleJobs = await prisma.backupJob.findMany({
    where: staleRunningBackupWhere(databaseId),
    include: { database: true },
    orderBy: { startedAt: 'asc' }
  });
  if (!staleJobs.length) return [];

  const processes = await backupToolProcesses();
  if (processes.length) {
    await createAlertOnce(
      'BACKUP_RUNNING_STALE_WITH_PROCESS',
      'WARNING',
      `Backup RUNNING antigo preservado porque ainda ha processo Firebird ativo (${processes.length})`
    );
    return [];
  }

  const finishedAt = new Date();
  const updated = [];
  for (const job of staleJobs) {
    const quarantined = quarantineInvalidBackup(job.backupPath, job.manifestPath);
    const ageMinutes = job.startedAt ? Math.round((Date.now() - new Date(job.startedAt).getTime()) / 60000) : null;
    const message = [
      `Marcado automaticamente como FAILED: backup RUNNING sem processo ativo por mais de ${RUNNING_BACKUP_TTL_MINUTES} min`,
      `origem=${reason}`,
      ageMinutes !== null ? `idade=${ageMinutes} min` : 'idade=desconhecida',
      quarantined.length ? `quarentena=${quarantined.join(', ')}` : null
    ].filter(Boolean).join(' | ');
    const currentError = String(job.errorMessage || '').trim();
    const errorMessage = currentError ? `${currentError}\n${message}` : message;
    updated.push(await prisma.backupJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', finishedAt, errorMessage }
    }));
    await createAlertOnce(
      `BACKUP_RUNNING_ORPHANED_${job.database?.alias || job.databaseId}`,
      'WARNING',
      `Backup antigo em andamento foi encerrado automaticamente: ${job.database?.name || job.databaseId}`
    );
    console.warn(`[worker] backup RUNNING antigo marcado como FAILED: ${job.id} ${job.database?.alias || job.databaseId}`);
  }
  return updated;
}

async function markOrphanedRunningBackupsFailed(databaseId = null, reason = 'orphaned-running-backup-cleanup') {
  const orphanedJobs = await prisma.backupJob.findMany({
    where: orphanedRunningBackupWhere(databaseId),
    include: { database: true },
    orderBy: { startedAt: 'asc' }
  });
  if (!orphanedJobs.length) return [];

  const processes = await backupToolProcesses();
  if (processes.length) return [];

  const finishedAt = new Date();
  const updated = [];
  for (const job of orphanedJobs) {
    const quarantined = quarantineInvalidBackup(job.backupPath, job.manifestPath);
    const ageMinutes = job.startedAt ? Math.round((Date.now() - new Date(job.startedAt).getTime()) / 60000) : null;
    const message = [
      `Marcado automaticamente como FAILED: backup RUNNING sem processo ativo`,
      `origem=${reason}`,
      ageMinutes !== null ? `idade=${ageMinutes} min` : 'idade=desconhecida',
      quarantined.length ? `quarentena=${quarantined.join(', ')}` : null
    ].filter(Boolean).join(' | ');
    const currentError = String(job.errorMessage || '').trim();
    const errorMessage = currentError ? `${currentError}\n${message}` : message;
    updated.push(await prisma.backupJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', finishedAt, errorMessage }
    }));
    await createAlertOnce(
      `BACKUP_RUNNING_ORPHANED_${job.database?.alias || job.databaseId}`,
      'WARNING',
      `Backup antigo em andamento foi encerrado automaticamente: ${job.database?.name || job.databaseId}`
    );
    console.warn(`[worker] backup RUNNING sem processo ativo marcado como FAILED: ${job.id} ${job.database?.alias || job.databaseId}`);
  }
  return updated;
}

async function collectContainerMetrics() {
  if (!METRIC_CONTAINERS.length) return;
  try {
    const { stdout } = await docker(['stats', '--no-stream', '--format', '{{json .}}', ...METRIC_CONTAINERS], 120_000);
    const rows = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (const row of rows) {
      const item = JSON.parse(row);
      const target = item.Name || item.Container || 'unknown';
      const [memoryUsageBytes, memoryLimitBytes] = parsePair(item.MemUsage);
      const [netInputBytes, netOutputBytes] = parsePair(item.NetIO);
      const [blockInputBytes, blockOutputBytes] = parsePair(item.BlockIO);
      await prisma.metricSnapshot.create({
        data: {
          scope: target === FIREBIRD_CONTAINER ? 'FIREBIRD' : 'CONTAINER',
          target,
          cpuPercent: parsePercent(item.CPUPerc),
          memoryUsageBytes,
          memoryLimitBytes,
          memoryPercent: parsePercent(item.MemPerc),
          netInputBytes,
          netOutputBytes,
          blockInputBytes,
          blockOutputBytes
        }
      });
      const mem = parsePercent(item.MemPerc) || 0;
      if (target === FIREBIRD_CONTAINER && mem >= 95) {
        await createAlertOnce('FIREBIRD_MEMORY_CRITICAL', 'CRITICAL', `Firebird com memoria critica: ${mem.toFixed(1)}%`);
      } else if (target === FIREBIRD_CONTAINER && mem >= 85) {
        await createAlertOnce('FIREBIRD_MEMORY_WARNING', 'WARNING', `Firebird com memoria em atencao: ${mem.toFixed(1)}%`);
      }
    }
  } catch (err) {
    console.error('[worker] container metrics error', err.message);
  }
}

async function collectHostFirebirdMetrics() {
  if (FIREBIRD_EXEC_MODE !== 'host' && FIREBIRD_EXEC_MODE !== 'direct') return;
  try {
    const pids = listHostFirebirdPids();
    if (!pids.length) return;

    const firstProc = pids.reduce((sum, pid) => sum + readProcessJiffies(pid), 0);
    const firstHost = readHostCpuJiffies();
    await new Promise(resolve => setTimeout(resolve, 1000));
    const livePids = listHostFirebirdPids();
    const secondProc = livePids.reduce((sum, pid) => sum + readProcessJiffies(pid), 0);
    const secondHost = readHostCpuJiffies();
    const cpuPercent = secondHost > firstHost ? ((secondProc - firstProc) / (secondHost - firstHost)) * 100 : null;

    const memoryUsageBytes = livePids.reduce((sum, pid) => sum + readProcessRssBytes(pid), 0n);
    const memoryLimitBytes = readHostMemTotalBytes();
    const memoryPercent = memoryLimitBytes ? Number(memoryUsageBytes * 10000n / memoryLimitBytes) / 100 : null;
    const io = livePids.reduce((acc, pid) => {
      const item = readProcessIoBytes(pid);
      acc.readBytes += item.readBytes;
      acc.writeBytes += item.writeBytes;
      return acc;
    }, { readBytes: 0n, writeBytes: 0n });

    await prisma.metricSnapshot.create({
      data: {
        scope: 'FIREBIRD',
        target: FIREBIRD_HOST_TARGET,
        cpuPercent,
        memoryUsageBytes,
        memoryLimitBytes,
        memoryPercent,
        blockInputBytes: io.readBytes,
        blockOutputBytes: io.writeBytes
      }
    });

    const oldestStart = livePids
      .map(pid => readProcessStartJiffies(pid))
      .filter(value => Number.isFinite(value) && value > 0)
      .sort((a, b) => a - b)[0];
    if (oldestStart) {
      const uptimeSeconds = Number(readText(`${HOST_PROC_ROOT}/uptime`).split(/\s+/)[0] || 0);
      const hertz = 100;
      await prisma.metricSnapshot.create({
        data: {
          scope: 'SERVER',
          target: 'firebird_uptime',
          uptimeSeconds: BigInt(Math.max(Math.floor(uptimeSeconds - oldestStart / hertz), 0))
        }
      });
    }

    const mem = memoryPercent || 0;
    if (mem >= 95) {
      await createAlertOnce('FIREBIRD_MEMORY_CRITICAL', 'CRITICAL', `Firebird host com memoria critica: ${mem.toFixed(1)}%`);
    } else if (mem >= 85) {
      await createAlertOnce('FIREBIRD_MEMORY_WARNING', 'WARNING', `Firebird host com memoria em atencao: ${mem.toFixed(1)}%`);
    }
  } catch (err) {
    console.error('[worker] host firebird metrics error', err.message);
  }
}

async function collectHostHardwareMetrics() {
  try {
    if (!fs.existsSync(`${HOST_PROC_ROOT}/stat`) || !fs.existsSync(`${HOST_PROC_ROOT}/meminfo`)) return;
    const firstCpu = readHostCpuSample();
    await new Promise(resolve => setTimeout(resolve, 1000));
    const secondCpu = readHostCpuSample();
    const totalDelta = secondCpu.total - firstCpu.total;
    const idleDelta = secondCpu.idle - firstCpu.idle;
    const cpuPercent = totalDelta > 0 ? Math.max(0, Math.min(100, (1 - idleDelta / totalDelta) * 100)) : null;

    const memoryLimitBytes = readHostMemTotalBytes();
    const memoryAvailableBytes = readHostMemAvailableBytes();
    const memoryUsageBytes = memoryLimitBytes && memoryAvailableBytes ? memoryLimitBytes - memoryAvailableBytes : null;
    const memoryPercent = memoryLimitBytes && memoryUsageBytes !== null ? Number(memoryUsageBytes * 10000n / memoryLimitBytes) / 100 : null;
    const temperatureCelsius = readHostTemperatureCelsius() ?? await readSensorsTemperatureCelsius();

    let disk = {};
    try {
      const { stdout } = await localExec(['sh', '-lc', "df -PB1 /firebird/data | awk 'NR==2 {print $2\" \"$3\" \"$4\" \"$5}'"], 60_000);
      const [total, used, free, usedPercentText] = stdout.trim().split(/\s+/);
      disk = {
        diskTotalBytes: bigIntOrNull(total),
        diskUsedBytes: bigIntOrNull(used),
        diskFreeBytes: bigIntOrNull(free),
        diskUsedPercent: parsePercent(usedPercentText)
      };
    } catch {
      // Disk metrics are still collected separately by path; keep host CPU/memory snapshot.
    }

    await prisma.metricSnapshot.create({
      data: {
        scope: 'HOST',
        target: process.env.TRONSOFTOS_NODE_NAME || process.env.HOSTNAME || 'hardware',
        cpuPercent,
        memoryUsageBytes,
        memoryLimitBytes,
        memoryPercent,
        temperatureCelsius,
        ...disk
      }
    });

    if (memoryPercent >= 95) {
      await createAlertOnce('HOST_MEMORY_CRITICAL', 'CRITICAL', `Host com memoria critica: ${memoryPercent.toFixed(1)}%`);
    } else if (memoryPercent >= 85) {
      await createAlertOnce('HOST_MEMORY_WARNING', 'WARNING', `Host com memoria em atencao: ${memoryPercent.toFixed(1)}%`);
    }
    if (temperatureCelsius !== null && temperatureCelsius >= 85) {
      await createAlertOnce('HOST_TEMPERATURE_CRITICAL', 'CRITICAL', `Host com temperatura critica: ${temperatureCelsius.toFixed(1)} C`);
    } else if (temperatureCelsius !== null && temperatureCelsius >= 70) {
      await resolveActiveAlertsByType('HOST_TEMPERATURE_CRITICAL');
      await createAlertOnce('HOST_TEMPERATURE_WARNING', 'WARNING', `Host com temperatura em atencao: ${temperatureCelsius.toFixed(1)} C`);
    } else if (temperatureCelsius !== null) {
      await resolveActiveAlertsByType('HOST_TEMPERATURE_CRITICAL');
      await resolveActiveAlertsByType('HOST_TEMPERATURE_WARNING');
    }
  } catch (err) {
    console.error('[worker] host hardware metrics error', err.message);
  }
}

async function collectDiskMetrics() {
  try {
    const { stdout } = await localExec(['sh', '-lc', "mkdir -p /firebird/data /firebird/backups; for p in /firebird/data /firebird/backups; do df -PB1 \"$p\" | awk -v p=\"$p\" 'NR==2 {print p\" \"$2\" \"$3\" \"$4\" \"$5}'; done"], 60_000);
    const seen = new Set();
    for (const line of stdout.split(/\r?\n/).map(row => row.trim()).filter(Boolean)) {
      const [mount, total, used, free, usedPercentText] = line.split(/\s+/);
      if (!mount || seen.has(mount)) continue;
      seen.add(mount);
      const usedPercent = parsePercent(usedPercentText);
      await prisma.metricSnapshot.create({
        data: {
          scope: 'SERVER',
          target: mount,
          diskTotalBytes: bigIntOrNull(total),
          diskUsedBytes: bigIntOrNull(used),
          diskFreeBytes: bigIntOrNull(free),
          diskUsedPercent: usedPercent
        }
      });
      if (usedPercent >= 95) {
        await createAlertOnce(`DISK_CRITICAL_${mount}`, 'CRITICAL', `Disco critico em ${mount}: ${usedPercent}% usado`);
      } else if (usedPercent >= 85) {
        await createAlertOnce(`DISK_WARNING_${mount}`, 'WARNING', `Disco em atencao em ${mount}: ${usedPercent}% usado`);
      }
    }
  } catch (err) {
    console.error('[worker] disk metrics error', err.message);
  }
}

async function collectUptimeMetric() {
  if (FIREBIRD_EXEC_MODE !== 'container') return;
  try {
    const { stdout } = await docker(['inspect', FIREBIRD_CONTAINER, '--format', '{{.State.StartedAt}}'], 60_000);
    const startedAt = new Date(stdout.trim());
    if (!Number.isNaN(startedAt.getTime())) {
      const uptimeSeconds = BigInt(Math.max(Math.floor((Date.now() - startedAt.getTime()) / 1000), 0));
      await prisma.metricSnapshot.create({
        data: { scope: 'SERVER', target: 'firebird_uptime', uptimeSeconds }
      });
    }
  } catch (err) {
    console.error('[worker] uptime metrics error', err.message);
  }
}

async function collectDatabaseFileMetrics() {
  const dbs = await prisma.managedDatabase.findMany({ where: { type: { not: 'ARQUIVADO' } } });
  for (const db of dbs) {
    try {
      const { stdout } = await localExec(['stat', '-c', '%s', db.filePath], 60_000);
      await prisma.metricSnapshot.create({
        data: {
          scope: 'DATABASE',
          target: db.alias,
          databaseId: db.id,
          fileSizeBytes: BigInt(stdout.trim())
        }
      });
    } catch (err) {
      console.error('[worker] database file metrics error', db.alias, err.message);
    }
  }
}

async function cleanupOldMetrics() {
  const cutoff = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000);
  await prisma.metricSnapshot.deleteMany({ where: { createdAt: { lt: cutoff } } });
}

async function collectMetrics() {
  await collectContainerMetrics();
  await collectHostFirebirdMetrics();
  await collectHostHardwareMetrics();
  await collectDiskMetrics();
  await collectUptimeMetric();
  await collectDatabaseFileMetrics();
  await cleanupOldMetrics();
}

async function uploadBackupJobToExternal(db, jobId, backupPath) {
  await prisma.backupJob.update({ where: { id: jobId }, data: { driveStatus: 'TRONSOFTOS', driveErrorMessage: null } });
  console.log(`[worker] upload externo gerenciado pelo TronSoftOS: ${db.alias} ${backupPath}`);
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function validationWindowInfo(now = new Date()) {
  const windowText = BACKUP_RESTORE_VALIDATION_WINDOW.toLowerCase();
  if (!windowText || ['off', 'false', 'disabled', 'never'].includes(windowText)) {
    return { inWindow: false, reason: 'validation_window_disabled', windowKey: localDateKey(now), window: BACKUP_RESTORE_VALIDATION_WINDOW };
  }
  if (['always', 'true', '*'].includes(windowText)) {
    return { inWindow: true, reason: 'validation_window_always', windowKey: validationPeriodKey(now), window: BACKUP_RESTORE_VALIDATION_WINDOW };
  }
  const [startText, endText] = BACKUP_RESTORE_VALIDATION_WINDOW.split('-', 2).map(item => item?.trim());
  const startMinute = parseClockMinutes(startText);
  const endMinute = parseClockMinutes(endText);
  if (startMinute === null || endMinute === null) {
    return { inWindow: false, reason: 'invalid_validation_window', windowKey: localDateKey(now), window: BACKUP_RESTORE_VALIDATION_WINDOW };
  }
  const currentMinute = now.getHours() * 60 + now.getMinutes();
  const wraps = startMinute > endMinute;
  const inWindow = wraps
    ? currentMinute >= startMinute || currentMinute < endMinute
    : currentMinute >= startMinute && currentMinute < endMinute;
  const anchor = new Date(now);
  if (wraps && currentMinute < endMinute) {
    anchor.setDate(anchor.getDate() - 1);
  }
  return {
    inWindow,
    reason: inWindow ? 'inside_window' : 'outside_window',
    windowKey: validationPeriodKey(anchor),
    window: BACKUP_RESTORE_VALIDATION_WINDOW,
    weekday: BACKUP_RESTORE_VALIDATION_WEEKDAY,
    startHour: Math.floor(startMinute / 60),
    windowMinutes: wraps ? (24 * 60 - startMinute) + endMinute : endMinute - startMinute
  };
}

function parseClockMinutes(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function parseValidationWeekdays(value) {
  const text = String(value || '').trim().toLowerCase();
  if (!text || ['off', 'false', 'disabled', 'never'].includes(text)) return { disabled: true, weekdays: new Set(), label: value };
  if (['daily', 'always', 'true', '*', 'all'].includes(text)) return { daily: true, weekdays: new Set(), label: value };
  const names = new Map([
    ['0', 0], ['sun', 0], ['sunday', 0], ['domingo', 0],
    ['1', 1], ['mon', 1], ['monday', 1], ['segunda', 1], ['segunda-feira', 1],
    ['2', 2], ['tue', 2], ['tuesday', 2], ['terca', 2], ['terça', 2], ['terca-feira', 2], ['terça-feira', 2],
    ['3', 3], ['wed', 3], ['wednesday', 3], ['quarta', 3], ['quarta-feira', 3],
    ['4', 4], ['thu', 4], ['thursday', 4], ['quinta', 4], ['quinta-feira', 4],
    ['5', 5], ['fri', 5], ['friday', 5], ['sexta', 5], ['sexta-feira', 5],
    ['6', 6], ['sat', 6], ['saturday', 6], ['sabado', 6], ['sábado', 6]
  ]);
  const weekdays = new Set();
  for (const item of text.split(/[,\s]+/).map(part => part.trim()).filter(Boolean)) {
    if (!names.has(item)) return { invalid: true, weekdays: new Set(), label: value };
    weekdays.add(names.get(item));
  }
  return { weekdays, label: value };
}

function validationWeekdayStatus(now = new Date()) {
  const policy = parseValidationWeekdays(BACKUP_RESTORE_VALIDATION_WEEKDAY);
  if (policy.disabled) return { allowed: false, reason: 'weekday_disabled', weekday: BACKUP_RESTORE_VALIDATION_WEEKDAY };
  if (policy.invalid || (!policy.daily && policy.weekdays.size === 0)) {
    return { allowed: false, reason: 'invalid_weekday', weekday: BACKUP_RESTORE_VALIDATION_WEEKDAY };
  }
  if (policy.daily) return { allowed: true, reason: 'daily', weekday: BACKUP_RESTORE_VALIDATION_WEEKDAY };
  const allowed = policy.weekdays.has(now.getDay());
  return { allowed, reason: allowed ? 'inside_weekday' : 'outside_weekday', weekday: BACKUP_RESTORE_VALIDATION_WEEKDAY };
}

function validationPeriodStart(date = new Date()) {
  const policy = parseValidationWeekdays(BACKUP_RESTORE_VALIDATION_WEEKDAY);
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (!policy.daily && policy.weekdays.size > 0) {
    let nearestOffset = 7;
    for (const weekday of policy.weekdays) {
      const offset = (start.getDay() - weekday + 7) % 7;
      if (offset < nearestOffset) nearestOffset = offset;
    }
    start.setDate(start.getDate() - nearestOffset);
  }
  return start;
}

function validationPeriodKey(date = new Date()) {
  return localDateKey(validationPeriodStart(date));
}

function validationMatchesPeriod(validation, now = new Date()) {
  if (!validation?.ok || !validation.validatedAt) return false;
  return new Date(validation.validatedAt) >= validationPeriodStart(now);
}

function readBackupValidation(job) {
  try {
    if (!job?.manifestPath || !fs.existsSync(job.manifestPath)) return null;
    return JSON.parse(fs.readFileSync(job.manifestPath, 'utf8')).validation || null;
  } catch {
    return null;
  }
}

function validationMatchesWindow(validation, windowKey) {
  if (!validation?.ok) return false;
  if (validation.windowKey && validation.windowKey === windowKey) return true;
  if (!validation.validatedAt) return false;
  return localDateKey(new Date(validation.validatedAt)) === windowKey;
}

function localDateStart(windowKey) {
  const [year, month, day] = String(windowKey || localDateKey()).split('-').map(Number);
  return new Date(year || new Date().getFullYear(), (month || 1) - 1, day || new Date().getDate());
}

async function latestValidatedBackup(db, take = 80) {
  const jobs = await prisma.backupJob.findMany({
    where: { databaseId: db.id, status: 'SUCCESS', manifestPath: { not: null } },
    orderBy: { createdAt: 'desc' },
    take
  });
  for (const job of jobs) {
    const validation = readBackupValidation(job);
    if (validation?.ok) return { job, validation };
  }
  return null;
}

async function maybeAlertValidationOverdue(db, latest) {
  const alertType = `BACKUP_VALIDATION_OVERDUE_${db.alias}`;
  const validatedAt = latest?.validation?.validatedAt ? new Date(latest.validation.validatedAt).getTime() : 0;
  const maxAgeMs = BACKUP_VALIDATION_MAX_AGE_HOURS * 60 * 60 * 1000;
  if (validatedAt && Date.now() - validatedAt <= maxAgeMs) {
    await resolveActiveAlertsByType(alertType);
    return;
  }
  const ageText = validatedAt
    ? `${Math.round((Date.now() - validatedAt) / 3600000)}h sem backup validado por restore`
    : 'sem backup validado por restore';
  await createAlertOnce(
    alertType,
    'WARNING',
    `Validacao semanal de backup pendente para ${db.name}: ${ageText}`
  );
}

async function latestValidationFailureForWindow(db, windowKey) {
  const since = localDateStart(windowKey);
  const failedJobs = await prisma.backupJob.findMany({
    where: {
      databaseId: db.id,
      status: 'FAILED',
      createdAt: { gte: since }
    },
    orderBy: { createdAt: 'desc' },
    take: 10
  });
  return failedJobs.find(job => /validacao|validation|internal error|quarentena/i.test(String(job.errorMessage || ''))) || null;
}

async function backupValidationPlan(db, now = new Date()) {
  if (BACKUP_VALIDATION_MODE === 'always') {
    return { shouldValidate: true, reason: 'validation_mode_always', windowKey: validationPeriodKey(now), mode: 'always' };
  }
  if (['never', 'off', 'disabled', 'false'].includes(BACKUP_VALIDATION_MODE)) {
    return { shouldValidate: false, reason: 'validation_mode_never', windowKey: validationPeriodKey(now), mode: 'never' };
  }
  const weekday = validationWeekdayStatus(now);
  const window = validationWindowInfo(now);
  const latest = await latestValidatedBackup(db);
  if (!weekday.allowed) {
    return {
      shouldValidate: false,
      reason: weekday.reason,
      windowKey: window.windowKey,
      latest,
      weekday: weekday.weekday,
      window: window.window
    };
  }
  if (window.inWindow) {
    if (latest && validationMatchesPeriod(latest.validation, now)) {
      await resolveActiveAlertsByType(`BACKUP_VALIDATION_OVERDUE_${db.alias}`);
      await resolveActiveAlertsByType(`BACKUP_VALIDATION_FAILED_${db.alias}`);
      return { shouldValidate: false, reason: 'already_validated_this_period', windowKey: window.windowKey, latest, weekday: weekday.weekday, window: window.window };
    }
    const failed = await latestValidationFailureForWindow(db, window.windowKey);
    if (failed) {
      await recordValidationFailure(db, new Error(failed.errorMessage || 'validacao falhou nesta janela'), window.windowKey);
      return { shouldValidate: false, reason: 'validation_failed_in_window', windowKey: window.windowKey, latest, failedJobId: failed.id, weekday: weekday.weekday, window: window.window };
    }
    return { shouldValidate: true, reason: 'weekly_validation_window', windowKey: window.windowKey, latest, weekday: weekday.weekday, window: window.window };
  }
  return {
    shouldValidate: false,
    reason: window.reason || 'outside_validation_window',
    windowKey: window.windowKey,
    latest,
    weekday: weekday.weekday,
    window: window.window,
    nextWindowHour: window.startHour,
    windowMinutes: window.windowMinutes
  };
}

async function validateBackupRestore(db, backupPath, logPath, stamp) {
  const tempRestorePath = `/firebird/restore-work/${db.alias}_backup_validate_${stamp}.fdb`;
  const cmd = [
    'set -e',
    `backup=${shQuote(backupPath)}`,
    `restore=${shQuote(tempRestorePath)}`,
    `log=${shQuote(logPath)}`,
    'fail() { code="$1"; shift; echo "$*" >> "$log"; test -f "$log" && cat "$log"; exit "$code"; }',
    'mkdir -p /firebird/restore-work /firebird/logs',
    'test -f "$backup" || fail 80 "Backup nao encontrado para validacao: $backup"',
    'rm -f "$restore"',
    'echo "[validacao] restaurando backup em area temporaria" >> "$log"',
    'restore_src="$backup"',
    'cleanup_validation() { rm -f "$restore"; if [ "${restore_src:-$backup}" != "$backup" ]; then rm -f "$restore_src" || true; fi; }',
    'trap cleanup_validation EXIT',
    'case "$backup" in *.gz) restore_src="$(mktemp /tmp/tronfire_backup_validate_XXXXXX.gbk)" || fail 81 "Falha ao criar arquivo temporario para validacao"; gzip -dc "$backup" > "$restore_src" || { rm -f "$restore_src"; fail 81 "Falha ao descompactar backup para validacao"; } ;; esac',
    `run_with_timeout() { ${firebirdTimeoutCommand(BACKUP_VALIDATION_TIMEOUT_MINUTES)}; }`,
    `run_with_timeout ${shQuote(`${FIREBIRD_BIN}/gbak`)} -c -user SYSDBA -password ${shQuote(FIREBIRD_PASSWORD)} "$restore_src" ${shQuote(firebirdCreateTarget(tempRestorePath))} >> "$log" 2>&1 || fail 82 "Falha ao restaurar backup para validacao"`,
    'if [ "$restore_src" != "$backup" ]; then rm -f "$restore_src" || true; fi',
    'test -f "$restore" || fail 83 "Restore de validacao terminou sem arquivo restaurado"',
    `run_with_timeout ${shQuote(`${FIREBIRD_BIN}/gstat`)} -h "$restore" >> "$log" 2>&1 || fail 84 "Falha no gstat do backup restaurado"`,
    'rm -f "$restore"',
    'echo "[validacao] backup aprovado" >> "$log"'
  ].join('; ');
  try {
    await dockerExec(['sh', '-lc', cmd], BACKUP_VALIDATION_TIMEOUT_MS, 'validation');
  } catch (err) {
    const message = commandTimeoutMessage(err, 'validacao do backup Firebird', BACKUP_VALIDATION_TIMEOUT_MINUTES);
    try {
      await localExec(['sh', '-lc', `printf '%s\\n' ${shQuote(message)} >> ${shQuote(logPath)}; rm -f ${shQuote(tempRestorePath)}`], 60_000);
    } catch {
      // The original validation error is the one that matters.
    }
    const validationError = new Error(`Falha na validacao do backup Firebird: ${message}`);
    validationError.phase = 'backup-validation';
    validationError.validationFailure = true;
    validationError.originalMessage = message;
    throw validationError;
  }
  return {
    ok: true,
    method: 'gbak-restore-gstat',
    validatedAt: new Date().toISOString(),
    windowKey: validationWindowInfo(new Date()).windowKey,
    logPath
  };
}

function quarantineInvalidBackup(backupPath, manifestPath = null) {
  const moved = [];
  try {
    fs.mkdirSync('/firebird/quarantine', { recursive: true });
    for (const filePath of [backupPath, manifestPath].filter(Boolean)) {
      if (!fs.existsSync(filePath)) continue;
      const target = `/firebird/quarantine/${filePath.split('/').pop()}`;
      fs.renameSync(filePath, target);
      moved.push(target);
    }
  } catch {
    // Best effort: the backup job remains FAILED even if quarantine cannot move files.
  }
  return moved;
}

async function runBackup(db, reason = 'AUTO') {
  if (!isPrimaryNode()) {
    console.log(`[worker] backup ${reason} ignorado no no ${TRONFIRE_NODE_ROLE}: ${db.alias}`);
    return;
  }
  const currentDb = await clearExpiredDatabaseOperation(db);
  if (databaseOperationActive(currentDb)) {
    console.log(`[worker] backup ${reason} ignorado: operacao ${currentDb.operationKind || 'desconhecida'} em andamento para ${db.alias}`);
    return;
  }
  if (databaseRoutineActive(db)) {
    console.log(`[worker] backup ${reason} ignorado: rotina Firebird ja em andamento para ${db.alias}`);
    return;
  }
  if (firebirdCircuitOpen(db)) {
    console.log(`[worker] backup ${reason} adiado: Firebird degradado para ${db.alias}`);
    return;
  }
  const stamp = backupStamp();
  const rawBackupPath = `/firebird/backups/${db.alias}_${stamp}.gbk`;
  const backupPath = `${rawBackupPath}.gz`;
  const manifestPath = `${backupPath}.manifest.json`;
  const logPath = `/firebird/logs/backup_${db.alias}_${stamp}.log`;
  const attemptStartedAt = new Date();
  let job = null;

  setDatabaseRoutineLock(db, `backup-${reason}`);
  try {
    await prisma.managedDatabase.update({
      where: { id: db.id },
      data: { lastBackupAttemptAt: attemptStartedAt }
    });
    job = await prisma.backupJob.create({
      data: { databaseId: db.id, status: 'RUNNING', startedAt: attemptStartedAt, backupPath, manifestPath, logPath }
    });
    const cmd = [
      `run_with_timeout() { ${firebirdTimeoutCommand(BACKUP_TIMEOUT_MINUTES)}; };`,
      'run_with_timeout',
      `${shQuote(`${FIREBIRD_BIN}/gbak`)}`,
      '-b -v',
      '-user SYSDBA',
      `-password ${shQuote(FIREBIRD_PASSWORD)}`,
      shQuote(firebirdDbConnect(db.filePath)),
      shQuote(rawBackupPath),
      `> ${shQuote(logPath)} 2>&1`,
      `&& gzip -f ${shQuote(rawBackupPath)}`
    ].join(' ');
    try {
      await dockerExec(['sh', '-lc', cmd], BACKUP_TIMEOUT_MS + 60_000, 'backup');
    } catch (err) {
      throw new Error(commandTimeoutMessage(err, 'geracao do backup Firebird', BACKUP_TIMEOUT_MINUTES));
    }
    const { stdout: sizeOut } = await localExec(['stat','-c','%s', backupPath]);
    const { stdout: shaOut } = await localExec(['sha256sum', backupPath]);
    const sha = shaOut.trim().split(/\s+/)[0];
    const validationPlan = await backupValidationPlan(db);
    const validation = validationPlan.shouldValidate
      ? await validateBackupRestore(db, backupPath, logPath, stamp)
      : {
          skipped: true,
          reason: validationPlan.reason,
          mode: 'weekly_window',
          weekday: validationPlan.weekday || BACKUP_RESTORE_VALIDATION_WEEKDAY,
          window: validationPlan.window || BACKUP_RESTORE_VALIDATION_WINDOW,
          windowKey: validationPlan.windowKey,
          nextWindowHour: validationPlan.nextWindowHour ?? null,
          windowMinutes: validationPlan.windowMinutes ?? null,
          lastValidatedAt: validationPlan.latest?.validation?.validatedAt || null
        };
    const manifest = {
      databaseId: db.id,
      databaseAlias: db.alias,
      databaseName: db.name,
      sourceNode: process.env.TRONSOFTOS_NODE_NAME || process.env.HOSTNAME || 'unknown',
      backupPath,
      backupSha256: sha,
      backupFinishedAt: new Date().toISOString(),
      firebirdVersion: '2.5.9',
      productionPath: db.filePath,
      standbyPath: db.standbyPath || `/firebird/standby/${db.alias}_standby.fdb`,
      validation
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { lastBackupAt: new Date() } });
    await prisma.backupJob.update({
      where: { id: job.id },
      data: { status: 'SUCCESS', finishedAt: new Date(), backupSize: BigInt(sizeOut.trim()), sha256: sha }
    });
    await resolveActiveAlertsByType('BACKUP_FAILED');
    if (validation?.ok) {
      await resolveActiveAlertsByType(`BACKUP_VALIDATION_FAILED_${db.alias}`);
      await resolveActiveAlertsByType(`FIREBIRD_DEGRADED_${db.alias}`);
      await resolveActiveAlertsByType(`FIREBIRD_UNRESPONSIVE_${db.alias}`);
      await markFirebirdSuccess(db);
    }
    await resolveActiveAlertsByType(`BACKUP_RUNNING_ORPHANED_${db.alias}`);
    await resolveActiveAlertsByType('BACKUP_RUNNING_STALE_WITH_PROCESS');
    if (validation?.ok) await resolveActiveAlertsByType(`BACKUP_VALIDATION_OVERDUE_${db.alias}`);
    await uploadBackupJobToExternal(db, job.id, backupPath);
    console.log(`[worker] backup ${reason} OK: ${db.alias}${validation?.ok ? ' (validado)' : ' (validacao diaria adiada)'}`);
  } catch (err) {
    if (err.validationFailure) {
      await recordValidationFailure(db, err, validationWindowInfo(new Date()).windowKey);
    } else {
      await markFirebirdFailure(db, err, `backup-${reason}`);
    }
    const quarantined = quarantineInvalidBackup(backupPath, manifestPath);
    if (job) {
      await prisma.backupJob.update({
        where: { id: job.id },
        data: { status: 'FAILED', finishedAt: new Date(), errorMessage: `${err.message}${quarantined.length ? ` | quarentena: ${quarantined.join(', ')}` : ''}` }
      });
    }
    if (err.validationFailure) {
      await createAlertOnce(
        `BACKUP_VALIDATION_FAILED_${db.alias}`,
        'CRITICAL',
        `Backup gerado, mas a validacao por restore falhou: ${db.name}. Arquivo enviado para quarentena.`
      );
    } else {
      await prisma.alert.create({ data: { type: 'BACKUP_FAILED', severity: 'CRITICAL', message: `Backup falhou: ${db.name}` } });
    }
    console.error(`[worker] backup ${reason} erro: ${db.alias}`, err.message);
  } finally {
    clearDatabaseRoutineLock(db, `backup-${reason}`);
  }
}

async function cleanupRetention(db) {
  const retentionDays = normalizePositiveMinutes(db.retentionDays, DEFAULT_BACKUP_RETENTION_DAYS);
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const latestSuccess = await prisma.backupJob.findFirst({
    where: { databaseId: db.id, status: 'SUCCESS' },
    orderBy: { createdAt: 'desc' }
  });
  const oldJobs = await prisma.backupJob.findMany({
    where: {
      databaseId: db.id,
      status: 'SUCCESS',
      createdAt: { lt: cutoff },
      ...(latestSuccess ? { id: { not: latestSuccess.id } } : {})
    },
    orderBy: { createdAt: 'asc' }
  });
  for (const job of oldJobs) {
    for (const filePath of [job.backupPath, job.manifestPath].filter(Boolean)) {
      try { await localExec(['rm', '-f', filePath], 60_000); }
      catch (err) { console.error('[worker] retention file error', filePath, err.message); }
    }
    await prisma.backupJob.delete({ where: { id: job.id } });
  }
}

async function runAutomaticBackups() {
  if (!isPrimaryNode()) return;
  if (backupRunning) return;
  if (haSyncActive()) {
    console.log('[worker] backup agendado adiado: HA sync em execucao');
    return;
  }
  backupRunning = true;
  try {
    const now = Date.now();
    if (now >= nextBackupLogCleanupAt) {
      nextBackupLogCleanupAt = now + 60 * 60 * 1000;
      try {
        const activeJobs = await prisma.backupJob.findMany({
          where: { status: { in: ['RUNNING', 'PENDING'] } },
          select: { logPath: true }
        });
        const removed = await cleanupBackupLogs('/firebird/logs', new Set(activeJobs.map(job => job.logPath)), now);
        if (removed) console.log(`[worker] backup logs expirados removidos: ${removed}`);
      } catch (error) {
        console.error('[worker] backup log retention error:', error.message);
      }
    }
    const dbs = await prisma.managedDatabase.findMany({
      where: { backupEnabled: true, type: { not: 'ARQUIVADO' } }
    });
    for (const db of dbs) {
      if (haSyncActive()) {
        console.log('[worker] backup agendado interrompido antes de iniciar novo banco: HA sync em execucao');
        break;
      }
      await cleanupRetention(db);
      await markOrphanedRunningBackupsFailed(db.id, 'before-automatic-backup');
      await markStaleRunningBackupsFailed(db.id, 'before-automatic-backup');
      const running = await prisma.backupJob.count({ where: { databaseId: db.id, status: 'RUNNING' } });
      if (running > 0) continue;
      const frequencyMinutes = normalizePositiveMinutes(db.backupFrequencyMinutes, DEFAULT_BACKUP_FREQUENCY_MINUTES);
      const frequencyMs = frequencyMinutes * 60 * 1000;
      const lastBackup = db.lastBackupAt ? new Date(db.lastBackupAt).getTime() : 0;
      const lastAttempt = db.lastBackupAttemptAt ? new Date(db.lastBackupAttemptAt).getTime() : 0;
      const scheduleUpdated = db.backupScheduleUpdatedAt ? new Date(db.backupScheduleUpdatedAt).getTime() : 0;
      const last = Math.max(lastBackup || 0, lastAttempt || 0, scheduleUpdated || 0);
      if (!last || now - last >= frequencyMs) {
        await runBackup(db);
      }
    }
  } finally {
    backupRunning = false;
  }
}

async function runFirebirdSweep(db) {
  if (!isPrimaryNode()) {
    console.log(`[worker] sweep ignorado no no ${TRONFIRE_NODE_ROLE}: ${db.alias}`);
    return { status: 'skipped', reason: `no ${TRONFIRE_NODE_ROLE}` };
  }
  if (haSyncActive()) {
    console.log(`[worker] sweep adiado: HA sync em execucao para ${db.alias}`);
    return { status: 'postponed', reason: 'HA sync em execucao' };
  }
  if (backupRunning) {
    console.log(`[worker] sweep adiado: backup em execucao para ${db.alias}`);
    return { status: 'postponed', reason: 'backup em execucao' };
  }
  const currentDb = await clearExpiredDatabaseOperation(db);
  if (databaseOperationActive(currentDb)) {
    console.log(`[worker] sweep ignorado: operacao ${currentDb.operationKind || 'desconhecida'} em andamento para ${db.alias}`);
    return { status: 'postponed', reason: `operacao ${currentDb.operationKind || 'desconhecida'} em andamento` };
  }
  if (databaseInPostRestoreGrace(currentDb)) {
    console.log(`[worker] sweep ignorado: ${db.alias} em periodo de estabilizacao apos restore`);
    return { status: 'postponed', reason: 'periodo de estabilizacao apos restore' };
  }
  if (databaseRoutineActive(db)) {
    console.log(`[worker] sweep ignorado: rotina Firebird ja em andamento para ${db.alias}`);
    return { status: 'postponed', reason: 'rotina Firebird ja em andamento' };
  }
  if (firebirdCircuitOpen(db)) {
    console.log(`[worker] sweep adiado: Firebird degradado para ${db.alias}`);
    return { status: 'postponed', reason: 'Firebird degradado' };
  }

  const stamp = backupStamp();
  const logPath = `/firebird/logs/sweep_${db.alias}_${stamp}.log`;
  const cmd = [
    'set -e',
    `db_file=${shQuote(db.filePath)}`,
    `db=${shQuote(firebirdDbConnect(db.filePath))}`,
    `log=${shQuote(logPath)}`,
    'test -f "$db_file"',
    `run_with_timeout() { ${firebirdTimeoutCommand(FIREBIRD_SWEEP_TIMEOUT_MINUTES)}; };`,
    `echo "[sweep] inicio $(date -Iseconds)" > "$log"`,
    `run_with_timeout ${shQuote(`${FIREBIRD_BIN}/gfix`)} -sweep -user SYSDBA -password ${shQuote(FIREBIRD_PASSWORD)} "$db" >> "$log" 2>&1`,
    `run_with_timeout ${shQuote(`${FIREBIRD_BIN}/gstat`)} -h "$db_file" >> "$log" 2>&1`,
    `echo "[sweep] fim $(date -Iseconds)" >> "$log"`
  ].join('\n');

  try {
    const result = await withDatabaseRoutineLock(db, 'weekly-sweep', () => dockerExec(['sh', '-lc', cmd], FIREBIRD_SWEEP_TIMEOUT_MS + 60_000, 'sweep'));
    if (!result) return { status: 'postponed', reason: 'rotina Firebird ja em andamento' };
    await resolveActiveAlertsByType(`FIREBIRD_SWEEP_FAILED_${db.alias}`);
    console.log(`[worker] sweep OK: ${db.alias}`);
    return { status: 'ok' };
  } catch (err) {
    await createAlertOnce(`FIREBIRD_SWEEP_FAILED_${db.alias}`, 'WARNING', `Sweep Firebird falhou para ${db.name}: ${err.message}`);
    console.error(`[worker] sweep erro: ${db.alias}`, err.message);
    return { status: 'error', reason: err.message };
  }
}

function scheduleSweepRetry(reason) {
  if (!FIREBIRD_SWEEP_ENABLED || !isPrimaryNode()) return;
  if (scheduledSweepRetryTimer || scheduledSweepRetryCount >= FIREBIRD_SWEEP_MAX_RETRIES) {
    if (scheduledSweepRetryCount >= FIREBIRD_SWEEP_MAX_RETRIES) {
      console.warn(`[worker] sweep programado sem nova tentativa: limite atingido apos ${reason}`);
    }
    return;
  }
  scheduledSweepRetryCount += 1;
  console.log(`[worker] sweep programado sera retentado em ${FIREBIRD_SWEEP_RETRY_MINUTES} min (${reason}, tentativa ${scheduledSweepRetryCount}/${FIREBIRD_SWEEP_MAX_RETRIES})`);
  scheduledSweepRetryTimer = setTimeout(() => {
    scheduledSweepRetryTimer = null;
    runScheduledSweeps('retry').catch((err) => console.error('[worker] sweep programado retry erro', err.message));
  }, FIREBIRD_SWEEP_RETRY_MS);
}

async function runScheduledSweeps(source = 'cron') {
  if (!FIREBIRD_SWEEP_ENABLED) return false;
  if (!isPrimaryNode()) return false;
  if (scheduledSweepRunning) {
    console.log(`[worker] sweep programado ignorado: rotina ja em execucao (${source})`);
    return false;
  }
  if (backupRunning) {
    console.log('[worker] sweep programado adiado: backup em execucao');
    scheduleSweepRetry('backup em execucao');
    return false;
  }
  if (haSyncActive()) {
    console.log('[worker] sweep programado adiado: HA sync em execucao');
    scheduleSweepRetry('HA sync em execucao');
    return false;
  }
  scheduledSweepRunning = true;
  let postponed = false;
  try {
    const dbs = await prisma.managedDatabase.findMany({
      where: { type: { not: 'ARQUIVADO' } },
      orderBy: [{ isPrimary: 'desc' }, { updatedAt: 'asc' }]
    });
    for (const db of dbs) {
      if (haSyncActive()) {
        console.log('[worker] sweep programado interrompido antes de iniciar novo banco: HA sync em execucao');
        postponed = true;
        break;
      }
      await markOrphanedRunningBackupsFailed(db.id, 'before-weekly-sweep');
      await markStaleRunningBackupsFailed(db.id, 'before-weekly-sweep');
      const runningBackup = await prisma.backupJob.count({ where: { databaseId: db.id, status: 'RUNNING' } });
      if (runningBackup > 0) {
        console.log(`[worker] sweep adiado: backup RUNNING pendente para ${db.alias}`);
        postponed = true;
        continue;
      }
      const sweep = await runFirebirdSweep(db);
      if (sweep?.status === 'postponed') {
        postponed = true;
      }
    }
  } finally {
    scheduledSweepRunning = false;
  }
  if (postponed) {
    scheduleSweepRetry('backup/HA pendente');
    return false;
  }
  if (source === 'cron') {
    scheduledSweepRetryCount = 0;
  }
  return true;
}

function resetScheduledSweepRetries() {
  scheduledSweepRetryCount = 0;
  if (scheduledSweepRetryTimer) {
    clearTimeout(scheduledSweepRetryTimer);
    scheduledSweepRetryTimer = null;
  }
}

async function runScheduledSweepsFromCron() {
  resetScheduledSweepRetries();
  const completed = await runScheduledSweeps('cron');
  if (completed) {
    scheduledSweepRetryCount = 0;
  }
}

async function checkDisk() {
  try {
    const { stdout } = await localExec(['sh','-lc',"df -P /firebird/data | awk 'NR==2 {print $5}' | tr -d '%'"]);
    const used = Number(stdout.trim());
    if (used >= 95) await createAlertOnce('DISK_CRITICAL', 'CRITICAL', `Disco critico: ${used}% usado`);
    else if (used >= 85) await createAlertOnce('DISK_WARNING', 'WARNING', `Disco em atencao: ${used}% usado`);
  } catch (err) { console.error('[worker] disk check error', err.message); }
}

async function checkDatabases() {
  if (!isPrimaryNode()) return;
  if (backupRunning) return;
  const dbs = await prisma.managedDatabase.findMany({ where: { type: { not: 'ARQUIVADO' } } });
  for (const db of dbs) {
    try {
      const currentDb = await clearExpiredDatabaseOperation(db);
      if (databaseOperationActive(currentDb)) continue;
      if (databaseInPostRestoreGrace(currentDb)) continue;
      await markOrphanedRunningBackupsFailed(db.id, 'before-database-check');
      await markStaleRunningBackupsFailed(db.id, 'before-database-check');
      const runningBackup = await prisma.backupJob.count({ where: { databaseId: db.id, status: 'RUNNING' } });
      if (runningBackup > 0) continue;
      if (databaseRoutineActive(db) || firebirdCircuitOpen(db)) continue;
      const logPath = `/firebird/logs/check_${db.alias}.log`;
      const cmd = [
        'set -e',
        `db_file=${shQuote(db.filePath)}`,
        `db=${shQuote(firebirdDbConnect(db.filePath))}`,
        `log=${shQuote(logPath)}`,
        'test -f "$db_file"',
        `run_with_timeout() { ${firebirdTimeoutSecondsCommand()}; };`,
        `printf 'select 1 from rdb$database;\\nquit;\\n' | run_with_timeout ${shQuote(`${FIREBIRD_BIN}/isql`)} -user SYSDBA -password ${shQuote(FIREBIRD_PASSWORD)} "$db" > "$log" 2>&1`,
        `run_with_timeout ${shQuote(`${FIREBIRD_BIN}/gstat`)} -h "$db_file" >> "$log" 2>&1`
      ].join('\n');
      const checkResult = await withDatabaseRoutineLock(db, 'database-check', () => dockerExec(['sh','-lc', cmd], (FIREBIRD_QUERY_TIMEOUT_SECONDS * 2 + 20) * 1000, 'monitor'));
      if (!checkResult) continue;
      await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ONLINE', lastCheckAt: new Date() } });
      await prisma.alert.updateMany({ where: { type: `DATABASE_INTEGRITY_ERROR_${db.alias}`, resolved: false }, data: { resolved: true } });
      await prisma.alert.updateMany({ where: { type: `DATABASE_HEALTH_ERROR_${db.alias}`, resolved: false }, data: { resolved: true } });
    } catch (err) {
      if (err.deferred) continue;
      await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ERROR', lastCheckAt: new Date() } });
      await createAlertOnce(`DATABASE_HEALTH_ERROR_${db.alias}`, 'CRITICAL', `Banco offline ou sem resposta no check automatico: ${db.name}`);
    }
  }
}

async function checkTools() {
  if (Date.now() - firebirdToolsCheckedAt < FIREBIRD_TOOL_CHECK_TTL_MS) return;
  if (firebirdToolCheckPromise) return firebirdToolCheckPromise;
  firebirdToolCheckPromise = (async () => {
    const cmd = `for bin in gbak gfix gstat isql; do test -x "${FIREBIRD_BIN}/$bin" || printf '%s\\n' "$bin"; done`;
    try {
      const { stdout } = await dockerExec(['sh', '-lc', cmd], 10000, 'monitor');
      const missing = String(stdout || '').split(/\r?\n/).map(value => value.trim()).filter(Boolean);
      if (missing.length) {
        await createAlertOnce('FIREBIRD_TOOL_MISSING', 'CRITICAL', `Utilitarios Firebird ausentes: ${missing.join(', ')}`);
        return;
      }
      firebirdToolsCheckedAt = Date.now();
      await resolveActiveAlertsByType('FIREBIRD_TOOL_MISSING');
      await resolveActiveAlertsByType('FIREBIRD_TOOL_CHECK_FAILED');
    } catch (err) {
      if (err.deferred) return;
      await createAlertOnce('FIREBIRD_TOOL_CHECK_FAILED', 'WARNING', 'Nao foi possivel verificar os utilitarios Firebird; confira autenticacao e comunicacao com o host');
    }
  })().finally(() => {
    firebirdToolCheckPromise = null;
  });
  return firebirdToolCheckPromise;
}

cron.schedule('*/5 * * * *', async () => {
  console.log('[worker] rotina de monitoramento');
  await checkTools();
  await checkDisk();
  await checkDatabases();
  await collectMetrics();
});

cron.schedule('* * * * *', async () => {
  console.log('[worker] rotina de backup automatico');
  await runAutomaticBackups();
});

// Keep session sampling away from the minute boundary, where backups are queued.
cron.schedule('30 * * * * *', async () => {
  await collectFirebirdSessionHistory();
});

if (FIREBIRD_SWEEP_ENABLED) {
  if (cron.validate(FIREBIRD_SWEEP_CRON)) {
    cron.schedule(FIREBIRD_SWEEP_CRON, async () => {
      console.log(`[worker] rotina de sweep Firebird programado (${FIREBIRD_SWEEP_CRON}, ${FIREBIRD_SWEEP_TIMEZONE})`);
      await runScheduledSweepsFromCron();
    }, { timezone: FIREBIRD_SWEEP_TIMEZONE });
  } else {
    console.error(`[worker] cron de sweep Firebird invalido: ${FIREBIRD_SWEEP_CRON}`);
  }
}

console.log('[worker] TronFire worker iniciado');
setTimeout(() => {
  markOrphanedRunningBackupsFailed(null, 'worker-startup').catch(err => console.error('[worker] orphaned backup cleanup error', err.message));
  markStaleRunningBackupsFailed(null, 'worker-startup').catch(err => console.error('[worker] stale backup cleanup error', err.message));
  collectMetrics().catch(err => console.error('[worker] initial metrics error', err.message));
  collectFirebirdSessionHistory().catch(err => console.error('[worker] initial session history error', err.message));
}, 5000);
