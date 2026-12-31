import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { pipeline } from 'node:stream/promises';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import cors from '@fastify/cors';
import { prisma } from './prisma.js';
import { createSession, makeToken, requireAuth, requireAdmin, requireOperator, verifyPassword, hashPassword, sha256 } from './security.js';
import { audit } from './audit.js';
import { AsyncProbeCache } from './async-probe-cache.js';
import { validateBackupFilename, releasePreparedRestore, claimPreparedRestore, restorePreparationMessage } from './restore-upload-policy.js';
import { connectionSummaryFromSnapshot, connectionSnapshotMaxAgeMs } from './connection-snapshot.js';
import { analyzeTransactionHolders, parseTransactionHolders, transactionHoldersSql } from './transaction-holders.js';
import { gapMetricScope, loadMetricHistory } from './metric-history.js';
import { databaseCompanyIdentity, databaseDiagnostics, runPreflight } from './preflight.js';
import { docker, dockerExec } from './shell.js';
import {
  readCloudflareTunnelSettings,
  startCloudflareTunnel,
  stopCloudflareTunnel,
  writeCloudflareTunnelSettings
} from './cloudflare-tunnel.js';

const app = Fastify({ logger: true, bodyLimit: 1024 * 1024 * 1024 });
const storageRoot = process.env.STORAGE_ROOT || '/opt/tronsoftOS/storage/tronfire';
const defaultTemplatePath = process.env.FIREBIRD_TEMPLATE_PATH || '/firebird/templates/template.fdb';
const firebirdPort = process.env.TRONFIRE_FIREBIRD_PORT || '3050';
const firebirdContainer = process.env.FIREBIRD_CONTAINER || 'tronfire_firebird25';
const firebirdLogsDir = '/firebird/logs';
const deploymentMode = String(process.env.TRONFIRE_DEPLOYMENT_MODE || 'simple').toLowerCase();
const nodeRole = String(process.env.TRONFIRE_NODE_ROLE || 'primary').toLowerCase();
const clusterLockPath = process.env.TRONSOFTOS_CLUSTER_LOCK || '/opt/tronsoftos/state/cluster-lock.json';
const clusterSecretsPath = process.env.TRONSOFTOS_CLUSTER_SECRETS || path.join(path.dirname(clusterLockPath), 'cluster-secrets.env');
const firebirdExecMode = String(process.env.FIREBIRD_EXEC_MODE || 'container').toLowerCase();
const tronsoftosApiUrl = String(process.env.TRONSOFTOS_API_URL || 'http://host.docker.internal:8080').replace(/\/+$/, '');
const defaultProductionAlias = 'erp_tronsoft';
const defaultBackupFrequencyMinutes = normalizeBackupMinutes(process.env.TRONFIRE_BACKUP_FREQUENCY_MINUTES, 30);
const defaultBackupRetentionDays = normalizeBackupMinutes(process.env.TRONFIRE_BACKUP_RETENTION_DAYS, 30);
const backupTimeoutMinutes = normalizeBackupMinutes(process.env.TRONFIRE_BACKUP_TIMEOUT_MINUTES, 120, 30, 1440);
const backupValidationTimeoutMinutes = normalizeBackupMinutes(process.env.TRONFIRE_BACKUP_VALIDATION_TIMEOUT_MINUTES, 45, 15, 240);
const firebirdQueryTimeoutSeconds = normalizeBackupMinutes(process.env.TRONFIRE_FIREBIRD_QUERY_TIMEOUT_SECONDS, 20, 5, 600);
const firebirdHealthCacheMs = normalizeBackupMinutes(process.env.TRONFIRE_FIREBIRD_HEALTH_CACHE_SECONDS, 300, 30, 1800) * 1000;
const firebirdHealthStaleMs = normalizeBackupMinutes(process.env.TRONFIRE_FIREBIRD_HEALTH_STALE_SECONDS, 900, 60, 3600) * 1000;
const firebirdAttachmentsCacheMs = normalizeBackupMinutes(process.env.TRONFIRE_FIREBIRD_ATTACHMENTS_CACHE_SECONDS, 60, 15, 300) * 1000;
const backupValidationTimeoutMs = backupValidationTimeoutMinutes * 60 * 1000;
const configuredRunningBackupTtlMinutes = Number(process.env.TRONFIRE_BACKUP_RUNNING_TTL_MINUTES || 60);
const runningBackupTtlMinutes = Number.isFinite(configuredRunningBackupTtlMinutes)
  ? Math.max(configuredRunningBackupTtlMinutes, 30)
  : 60;
const runningBackupTtlMs = runningBackupTtlMinutes * 60 * 1000;
const firebirdHealthCache = new AsyncProbeCache({ ttlMs: firebirdHealthCacheMs, staleMs: firebirdHealthStaleMs });
const firebirdAttachmentsCache = new AsyncProbeCache({ ttlMs: firebirdAttachmentsCacheMs, staleMs: firebirdAttachmentsCacheMs * 2 });
const transactionHoldersCache = new AsyncProbeCache({ ttlMs: 15_000 });
const databaseDiagnosticsCache = new AsyncProbeCache({ ttlMs: firebirdHealthCacheMs, staleMs: firebirdHealthStaleMs });

function normalizeBackupMinutes(value, fallback, min = 1, max = 10080) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

await app.register(cors, { origin: true, credentials: true });
await app.register(cookie, { secret: process.env.SESSION_SECRET || 'dev-secret-change-me' });
await app.register(multipart, { limits: { fileSize: 1024 * 1024 * 1024 * 20 } });
await app.register(fastifyStatic, { root: path.resolve('/app/frontend'), prefix: '/' });

function shouldUseSecureCookie() {
  if (String(process.env.COOKIE_SECURE || '').toLowerCase() === 'true') return true;
  if (String(process.env.COOKIE_SECURE || '').toLowerCase() === 'false') return false;
  return String(process.env.PUBLIC_URL || '').toLowerCase().startsWith('https://');
}

function setSessionCookie(reply, token) {
  reply.setCookie('tronfire_session', token, {
    path: '/', httpOnly: true, sameSite: 'lax', secure: shouldUseSecureCookie(), maxAge: 60 * 60 * 8
  });
}

function clearSessionCookie(reply) {
  reply.clearCookie('tronfire_session', {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie()
  });
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function normalizeAlias(alias) {
  const value = String(alias || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!value) throw new Error('Alias do banco nao informado');
  return value;
}

function normalizeName(name) {
  const value = String(name || '').trim();
  if (!value) throw new Error('Nome do banco nao informado');
  return value;
}

function isProductionDatabaseRequest(body = {}) {
  return body.isPrimary === true || String(body.type || '').toUpperCase() === 'PRODUCAO';
}

function databasePathForAlias(alias) {
  return `/firebird/data/${normalizeAlias(alias)}.fdb`;
}

function standbyPathForAlias(alias) {
  return `/firebird/standby/${normalizeAlias(alias)}_standby.fdb`;
}

function firebirdDbConnect(filePath) {
  const value = String(filePath || '').trim();
  if (firebirdExecMode === 'host' || firebirdExecMode === 'direct') return `localhost:${value}`;
  return value;
}

function firebirdToolBin() {
  if (firebirdExecMode === 'host' || firebirdExecMode === 'direct') {
    return process.env.FIREBIRD_HOST_BIN || '/usr/local/firebird/bin';
  }
  return process.env.FIREBIRD_BIN || '/usr/local/firebird/bin';
}

function firebirdCreateTarget(filePath) {
  const value = String(filePath || '').trim();
  if (firebirdExecMode === 'host' || firebirdExecMode === 'direct') return value;
  return firebirdDbConnect(value);
}

function backupValidationFor(logPath) {
  return {
    ok: true,
    method: 'gbak-restore-gstat',
    validatedAt: new Date().toISOString(),
    logPath
  };
}

function shellErrorText(err) {
  return [err?.stdout, err?.stderr, err?.message].filter(Boolean).join('\n').trim() || String(err);
}

function firebirdTimeoutSecondsCommand(seconds = firebirdQueryTimeoutSeconds) {
  const timeout = Math.max(5, Math.round(Number(seconds) || firebirdQueryTimeoutSeconds));
  return `if command -v timeout >/dev/null 2>&1; then timeout -k 5s ${timeout}s "$@"; else "$@"; fi`;
}

function isHaMode() {
  return deploymentMode === 'ha';
}

function isPrimaryNode() {
  return nodeRole === 'primary';
}

function normalizeNodeName(value) {
  return String(value || '').trim().toLowerCase();
}

function isServingProductionNode() {
  if (!isPrimaryNode()) return false;
  if (!isHaMode()) return true;
  try {
    const lock = JSON.parse(fs.readFileSync(clusterLockPath, 'utf8'));
    const currentNode = String(process.env.TRONSOFTOS_NODE_NAME || '').trim();
    return !lock.active_node || !currentNode || normalizeNodeName(lock.active_node) === normalizeNodeName(currentNode);
  } catch {
    return true;
  }
}

function standbyReadPathForDatabase(db) {
  if (!isHaMode() || !['standby', 'recovery'].includes(nodeRole)) return '';
  if (!['READY', 'RESTORING'].includes(String(db.standbyStatus || '').toUpperCase())) return '';
  return db.standbyPath || standbyPathForAlias(db.alias);
}

function effectiveDatabasePath(db) {
  return standbyReadPathForDatabase(db) || db.filePath;
}

function assertPrimaryWritable() {
  if (isHaMode() && !isPrimaryNode()) {
    const error = new Error(`Operacao bloqueada: no TronFire em modo ${nodeRole}`);
    error.statusCode = 409;
    error.code = 'TRONFIRE_NODE_NOT_PRIMARY';
    throw error;
  }
}

function parseEnvFile(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#') && line.includes('='))
      .reduce((acc, line) => {
        const index = line.indexOf('=');
        const key = line.slice(0, index).trim();
        const value = line.slice(index + 1).trim().replace(/^["']|["']$/g, '');
        acc[key] = value;
        return acc;
      }, {});
  } catch {
    return {};
  }
}

function internalTokenValue() {
  return parseEnvFile(clusterSecretsPath).TRONSOFTOS_INTERNAL_TOKEN || process.env.TRONSOFTOS_INTERNAL_TOKEN || '';
}

function assertInternalTronsoftos(req) {
  const internalToken = internalTokenValue();
  if (!internalToken) {
    const error = new Error('TRONSOFTOS_INTERNAL_TOKEN nao configurado');
    error.statusCode = 503;
    throw error;
  }
  const token = String(req.headers['x-tronsoftos-token'] || req.body?.tronsoftosToken || '');
  if (token !== internalToken) {
    const error = new Error('Token interno TronSoftOS invalido');
    error.statusCode = 403;
    throw error;
  }
}

function readClusterLock() {
  if (!fs.existsSync(clusterLockPath)) {
    const error = new Error(`Cluster lock nao encontrado: ${clusterLockPath}`);
    error.statusCode = 409;
    throw error;
  }
  return JSON.parse(fs.readFileSync(clusterLockPath, 'utf8'));
}

async function tronsoftosRequest(pathname, options = {}) {
  const internalToken = internalTokenValue();
  const headers = { ...(options.headers || {}) };
  if (internalToken) headers['x-tronsoftos-token'] = internalToken;
  const url = new URL(pathname, `${tronsoftosApiUrl}/`);
  const payload = options.body || null;
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, {
      method: options.method || 'GET',
      headers,
      timeout: options.timeoutMs || 0
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = {};
        try {
          body = text ? JSON.parse(text) : {};
        } catch (err) {
          err.message = `Resposta invalida do TronSoftOS: ${err.message}`;
          return reject(err);
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const error = new Error(body.error || `TronSoftOS HTTP ${res.statusCode}`);
          error.payload = body;
          error.status = res.statusCode;
          return reject(error);
        }
        resolve(body);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timeout comunicando com TronSoftOS')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runHostFirebirdScript(script, timeoutMs = 1000 * 60 * 60 * 4, operationClass = 'manual') {
  const result = await tronsoftosRequest('/api/host/firebird/script', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ script, timeoutMs, operationClass, origin: 'backend' }),
    timeoutMs: timeoutMs + 60_000
  });
  if (operationClass === 'monitor' && result.ok === false) {
    const error = new Error(result.error || 'Sonda Firebird falhou');
    error.deferred = result.deferred === true;
    error.statusCode = 503;
    error.payload = result;
    throw error;
  }
  return result;
}

async function runFirebirdShellScript(cmd, timeoutMs = 1000 * 60 * 60 * 4, operationClass = 'manual') {
  if (firebirdExecMode === 'host' || firebirdExecMode === 'direct') {
    return runHostFirebirdScript(`# TronFire host Firebird script\n${cmd}\n`, timeoutMs, operationClass);
  }
  return dockerExec(['sh', '-lc', cmd], { timeout: timeoutMs });
}

function timestamp14() {
  return new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

function formatAlertDate(value) {
  if (!value) return 'sem data';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function formatAlertBytes(value) {
  const bytes = Number(value || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return 'nao informado';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${Math.round(size * 10) / 10} ${units[unit]}`;
}

function safeLogToken(value) {
  const token = String(value || '').trim();
  return /^[a-zA-Z0-9_-]{6,32}$/.test(token) ? token : timestamp14();
}

function parseDateBoundary(value, endOfDay = false) {
  if (!value) return null;
  const raw = String(value);
  const date = new Date(raw.length <= 10 ? `${raw}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}` : raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function createdAtWhere(query = {}) {
  const from = parseDateBoundary(query.from);
  const to = parseDateBoundary(query.to, true);
  const createdAt = {};
  if (from) createdAt.gte = from;
  if (to) createdAt.lte = to;
  return Object.keys(createdAt).length ? { createdAt } : {};
}

function readTail(filePath, maxBytes = 12000) {
  const stat = fs.statSync(filePath);
  const start = Math.max(0, stat.size - maxBytes);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function safeFirebirdLogName(name) {
  const value = path.basename(String(name || ''));
  if (!/^[a-zA-Z0-9_.-]+\.log$/i.test(value)) throw new Error('Nome de log invalido');
  return value;
}

function assertUploadedBackupPath(filePath) {
  const value = String(filePath || '').trim();
  if (!value.startsWith('/firebird/uploads/') || !/\.(gbk|fbk|gbk\.gz|fbk\.gz)$/i.test(value)) {
    throw new Error('Arquivo de restore invalido');
  }
  return value;
}

function isManagedBackupPath(filePath) {
  const value = String(filePath || '').trim();
  return value.startsWith('/firebird/backups/') && /\.(gbk|gbk\.gz)$/i.test(value);
}

function isReceivedBackupPath(filePath) {
  const value = String(filePath || '').trim();
  return value.startsWith('/firebird/backups/') && /\.(gbk|fbk|gbk\.gz|fbk\.gz)$/i.test(value);
}

function normalizeReceivedBackupPath(filePath) {
  const value = String(filePath || '').trim();
  const storagePrefix = `${storageRoot.replace(/\/+$/, '')}/firebird/backups/`;
  if (value.startsWith(storagePrefix)) return `/firebird/backups/${value.slice(storagePrefix.length)}`;
  return value;
}

function normalizeReceivedManifestPath(filePath) {
  const value = String(filePath || '').trim();
  const storagePrefix = `${storageRoot.replace(/\/+$/, '')}/firebird/backups/`;
  if (value.startsWith(storagePrefix)) return `/firebird/backups/${value.slice(storagePrefix.length)}`;
  return value;
}

function normalizeReceivedPhysicalPath(filePath) {
  const value = String(filePath || '').trim();
  const storagePrefix = `${storageRoot.replace(/\/+$/, '')}/firebird/restore-work/`;
  if (value.startsWith(storagePrefix)) return `/firebird/restore-work/${value.slice(storagePrefix.length)}`;
  return value;
}

function isReceivedPhysicalPath(filePath) {
  const value = String(filePath || '').trim();
  return value.startsWith('/firebird/restore-work/') && /\.fdb$/i.test(value);
}

function normalizeBackupCleanupOptions(query = {}) {
  const olderThanDays = Math.max(Number(query.olderThanDays || 7), 0);
  const keepLastPerDatabase = Math.max(Number(query.keepLastPerDatabase || 1), 0);
  const databaseId = String(query.databaseId || '').trim();
  return { olderThanDays, keepLastPerDatabase, databaseId };
}

async function backupCleanupCandidates(options = {}) {
  const { olderThanDays, keepLastPerDatabase, databaseId } = normalizeBackupCleanupOptions(options);
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
  const jobs = await prisma.backupJob.findMany({
    where: {
      status: 'SUCCESS',
      backupPath: { not: null },
      ...(olderThanDays > 0 ? { createdAt: { lt: cutoff } } : {}),
      ...(databaseId ? { databaseId } : {})
    },
    include: { database: true },
    orderBy: [{ databaseId: 'asc' }, { createdAt: 'desc' }]
  });
  const kept = new Map();
  const candidates = [];
  for (const job of jobs) {
    const count = kept.get(job.databaseId) || 0;
    kept.set(job.databaseId, count + 1);
    if (count < keepLastPerDatabase) continue;
    if (!isManagedBackupPath(job.backupPath)) continue;
    const exists = fs.existsSync(job.backupPath);
    const size = exists ? fs.statSync(job.backupPath).size : Number(job.backupSize || 0);
    candidates.push({
      id: job.id,
      databaseId: job.databaseId,
      databaseName: job.database?.name || '',
      alias: job.database?.alias || '',
      backupPath: job.backupPath,
      manifestPath: job.manifestPath,
      backupSize: String(size),
      createdAt: job.createdAt,
      exists
    });
  }
  const totalBytes = candidates.reduce((sum, item) => sum + Number(item.backupSize || 0), 0);
  return { olderThanDays, keepLastPerDatabase, databaseId, totalBytes: String(totalBytes), count: candidates.length, candidates };
}

async function syncFirebirdAliases() {
  const dbs = await prisma.managedDatabase.findMany({ where: { type: { not: 'ARQUIVADO' } } });
  const lines = [
    '# ------------------------------',
    '# List of known database aliases',
    '# Managed by TronFire',
    '# ------------------------------',
    ''
  ];
  for (const db of dbs) {
    lines.push(`${db.alias} = ${effectiveDatabasePath(db)}`);
  }
  const content = `${lines.join('\n')}\n`;
  if (firebirdExecMode !== 'container') {
    await tronsoftosRequest('/api/host/firebird/aliases', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content })
    });
    return;
  }
  await dockerExec(['sh', '-lc', `cat > /usr/local/firebird/aliases.conf <<'EOF'\n${content}EOF\n`], { timeout: 120000 });
}

function firebirdHost(req) {
  return String(process.env.TRONFIRE_LAN_HOST || req.hostname || '127.0.0.1').split(':')[0];
}

function connectionInfoForDatabase(db, req) {
  const host = firebirdHost(req);
  const port = String(firebirdPort);
  const path = effectiveDatabasePath(db);
  const usingStandbyPath = path !== db.filePath;
  return {
    databaseId: db.id,
    name: db.name,
    alias: db.alias,
    nodeRole,
    deploymentMode,
    host,
    port,
    path,
    productionPath: db.filePath,
    standbyPath: db.standbyPath || standbyPathForAlias(db.alias),
    usingStandbyPath,
    pathRole: usingStandbyPath ? 'standby_read_only' : 'production',
    user: 'SYSDBA',
    passwordSource: 'FIREBIRD_PASSWORD',
    aliasConnection: `${host}/${port}:${db.alias}`,
    aliasDefaultPort: `${host}:${db.alias}`,
    withPort: `${host}/${port}:${path}`,
    defaultPort: `${host}:${path}`
  };
}

function firebirdAttachmentText(value) {
  const text = String(value ?? '').trim();
  return text || null;
}

function parseFirebirdAttachments(stdout) {
  return String(stdout || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('TRONATT|'))
    .map(line => {
      const [attachmentId, user, remoteAddress, remoteProcess, remotePid, connectedAt, state] = line.slice('TRONATT|'.length).split('|');
      return {
        attachmentId: Number(attachmentId) || null,
        user: firebirdAttachmentText(user),
        remoteAddress: firebirdAttachmentText(remoteAddress),
        remoteProcess: firebirdAttachmentText(remoteProcess),
        remotePid: Number(remotePid) || null,
        connectedAt: firebirdAttachmentText(connectedAt),
        state: Number(state) === 1 ? 'ACTIVE' : 'IDLE'
      };
    });
}

function firebirdProbeCacheKey(db) {
  return `${db.id}:${effectiveDatabasePath(db)}`;
}

function invalidateFirebirdProbeCaches(db) {
  if (!db) {
    firebirdHealthCache.invalidate();
    firebirdAttachmentsCache.invalidate();
    transactionHoldersCache.invalidate();
    return;
  }
  const key = firebirdProbeCacheKey(db);
  firebirdHealthCache.invalidate(key);
  firebirdAttachmentsCache.invalidate(key);
  transactionHoldersCache.invalidate(key);
}

async function collectFirebirdAttachmentsForDatabase(db) {
  const databasePath = effectiveDatabasePath(db);
  const connect = firebirdDbConnect(databasePath);
  const firebirdBin = firebirdToolBin();
  const password = process.env.FIREBIRD_PASSWORD || 'masterkey';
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
    shQuote(`${firebirdBin}/isql`),
    '-q',
    '-user SYSDBA',
    `-password ${shQuote(password)}`,
    shQuote(connect)
  ].join(' ');
  const out = await runFirebirdShellScript(cmd, (firebirdQueryTimeoutSeconds + 15) * 1000, 'monitor');
  const attachments = parseFirebirdAttachments(out.stdout);
  return {
    databaseId: db.id,
    databaseName: db.name,
    databaseAlias: db.alias,
    pathRole: databasePath === db.filePath ? 'production' : 'standby_read_only',
    total: attachments.length,
    collectedAt: new Date().toISOString(),
    attachments
  };
}

async function firebirdAttachmentsForDatabase(db, options = {}) {
  return firebirdAttachmentsCache.get(
    firebirdProbeCacheKey(db),
    () => collectFirebirdAttachmentsForDatabase(db),
    options
  );
}

async function collectTransactionHolders(db) {
  const databasePath = effectiveDatabasePath(db);
  const cmd = [
    `run_with_timeout() { ${firebirdTimeoutSecondsCommand()}; };`,
    `printf %s ${shQuote(`${transactionHoldersSql}\n`)}`,
    '|',
    'run_with_timeout',
    shQuote(`${firebirdToolBin()}/isql`),
    '-q',
    '-user SYSDBA',
    `-password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')}`,
    shQuote(firebirdDbConnect(databasePath))
  ].join(' ');
  const out = await runFirebirdShellScript(cmd, (firebirdQueryTimeoutSeconds + 15) * 1000, 'monitor');
  const parsed = parseTransactionHolders(out.stdout);
  return {
    databaseId: db.id,
    databaseName: db.name,
    collectedAt: new Date().toISOString(),
    health: parsed.health,
    transactionGap: classifyTransactionHealth(parsed.health),
    ...analyzeTransactionHolders(parsed)
  };
}

const criticalIndexTables = [
  'CAIXA',
  'COMANDA',
  'ITEM_COMANDA',
  'NF_VENDA',
  'TITULO',
  'PESSOA',
  'ITEM_CARDAPIO',
  'ITEM_CARDAPIOXEMPRESA',
  'ITENS_NF',
  'PEDIDO_TELEENTREGA',
  'PRODUTO',
  'PRODUTOXEMPRESA'
];

function parseIndexHealth(stdout) {
  const totals = { total: 0, active: 0, inactive: 0 };
  const userNonConstraint = { total: 0, active: 0, inactive: 0 };
  const tables = [];
  String(stdout || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .forEach(line => {
      if (line.startsWith('TRONIDX_TOTAL|')) {
        const [, total, active, inactive] = line.split('|');
        totals.total = Number(total || 0);
        totals.active = Number(active || 0);
        totals.inactive = Number(inactive || 0);
      } else if (line.startsWith('TRONIDX_USER_NON_CONSTRAINT|')) {
        const [, total, active, inactive] = line.split('|');
        userNonConstraint.total = Number(total || 0);
        userNonConstraint.active = Number(active || 0);
        userNonConstraint.inactive = Number(inactive || 0);
      } else if (line.startsWith('TRONIDX_TABLE|')) {
        const [, tableName, total, active, inactive] = line.split('|');
        tables.push({
          tableName: firebirdAttachmentText(tableName),
          total: Number(total || 0),
          active: Number(active || 0),
          inactive: Number(inactive || 0)
        });
      }
    });
  return { ...totals, userNonConstraint, tables };
}

function numberFromGstat(stdout, label) {
  const match = String(stdout || '').match(new RegExp(`^\\s*${label}:?\\s+(\\d+)`, 'mi'));
  return match ? Number(match[1]) : null;
}

function parseGstatHeader(stdout) {
  return {
    oldestTransaction: numberFromGstat(stdout, 'Oldest transaction'),
    oldestActive: numberFromGstat(stdout, 'Oldest active'),
    oldestSnapshot: numberFromGstat(stdout, 'Oldest snapshot'),
    nextTransaction: numberFromGstat(stdout, 'Next transaction'),
    sweepInterval: numberFromGstat(stdout, 'Sweep interval')
  };
}

function transactionGapThreshold(name, fallback) {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function classifyTransactionHealth(health) {
  const oldestTransaction = Number(health?.oldestTransaction);
  const oldestActive = Number(health?.oldestActive);
  const oldestSnapshot = Number(health?.oldestSnapshot);
  const nextTransaction = Number(health?.nextTransaction);
  // Leitura ausente (null) nao e zero.
  if ((health?.oldestTransaction ?? null) === null || (health?.nextTransaction ?? null) === null || !Number.isFinite(oldestTransaction) || !Number.isFinite(nextTransaction)) {
    return { severity: 'OK', gap: null, activeGap: null, snapshotGap: null, warningThreshold: transactionGapThreshold('TRONFIRE_TRANSACTION_GAP_WARNING', 500000), criticalThreshold: transactionGapThreshold('TRONFIRE_TRANSACTION_GAP_CRITICAL', 1000000) };
  }
  const warningThreshold = transactionGapThreshold('TRONFIRE_TRANSACTION_GAP_WARNING', 500000);
  const criticalThreshold = transactionGapThreshold('TRONFIRE_TRANSACTION_GAP_CRITICAL', 1000000);
  const gap = Math.max(0, nextTransaction - oldestTransaction);
  const activeGap = Number.isFinite(oldestActive) ? Math.max(0, nextTransaction - oldestActive) : null;
  const snapshotGap = Number.isFinite(oldestSnapshot) ? Math.max(0, nextTransaction - oldestSnapshot) : null;
  const severity = gap >= criticalThreshold ? 'CRITICAL' : gap >= warningThreshold ? 'WARNING' : 'OK';
  return { severity, gap, activeGap, snapshotGap, warningThreshold, criticalThreshold };
}

function classifyIndexHealth(summary) {
  const activeRatio = summary.total > 0 ? summary.active / summary.total : 0;
  const userActiveRatio = summary.userNonConstraint.total > 0 ? summary.userNonConstraint.active / summary.userNonConstraint.total : 0;
  const criticalTables = summary.tables
    .filter(table => criticalIndexTables.includes(table.tableName) && table.total > 0 && table.active === 0)
    .map(table => table.tableName);
  return {
    severity: criticalTables.length > 0 ? 'CRITICAL' : 'OK',
    missingActiveTables: criticalTables,
    activeRatio,
    userActiveRatio
  };
}

function databaseFileSizeBytes(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return null;
  }
}

async function databaseSizeTrend(db, currentSizeBytes) {
  if (!Number.isFinite(currentSizeBytes) || currentSizeBytes <= 0) {
    return { currentSizeBytes: currentSizeBytes ?? null, previousMaxSizeBytes: null, previousMaxCollectedAt: null, sizeDropPercent: null };
  }
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const snapshots = await prisma.metricSnapshot.findMany({
    where: {
      scope: 'DATABASE',
      target: db.alias,
      fileSizeBytes: { not: null },
      createdAt: { gte: since }
    },
    orderBy: { createdAt: 'desc' },
    take: 500
  });
  const previousMax = snapshots.reduce((max, snapshot) => {
    const size = Number(snapshot.fileSizeBytes || 0);
    return size > max.size ? { size, collectedAt: snapshot.createdAt } : max;
  }, { size: 0, collectedAt: null });
  const previousMaxSizeBytes = previousMax.size;
  const sizeDropPercent = previousMaxSizeBytes > currentSizeBytes
    ? Math.round(((previousMaxSizeBytes - currentSizeBytes) / previousMaxSizeBytes) * 1000) / 10
    : 0;
  return {
    currentSizeBytes,
    previousMaxSizeBytes: previousMaxSizeBytes || null,
    previousMaxCollectedAt: previousMax.collectedAt,
    sizeDropPercent
  };
}

async function collectIndexHealthForDatabase(db) {
  const databasePath = effectiveDatabasePath(db);
  const connect = firebirdDbConnect(databasePath);
  const firebirdBin = firebirdToolBin();
  const password = process.env.FIREBIRD_PASSWORD || 'masterkey';
  const sql = [
    'SET HEADING OFF;',
    'SET LIST OFF;',
    'SELECT',
    "  'TRONIDX_TOTAL|' || COUNT(*) || '|' ||",
    "  COALESCE(SUM(CASE WHEN COALESCE(RDB$INDEX_INACTIVE, 0) = 0 THEN 1 ELSE 0 END), 0) || '|' ||",
    "  COALESCE(SUM(CASE WHEN COALESCE(RDB$INDEX_INACTIVE, 0) = 1 THEN 1 ELSE 0 END), 0)",
    'FROM RDB$INDICES;',
    'SELECT',
    "  'TRONIDX_USER_NON_CONSTRAINT|' || COUNT(*) || '|' ||",
    "  COALESCE(SUM(CASE WHEN COALESCE(I.RDB$INDEX_INACTIVE, 0) = 0 THEN 1 ELSE 0 END), 0) || '|' ||",
    "  COALESCE(SUM(CASE WHEN COALESCE(I.RDB$INDEX_INACTIVE, 0) = 1 THEN 1 ELSE 0 END), 0)",
    'FROM RDB$INDICES I',
    'WHERE COALESCE(I.RDB$SYSTEM_FLAG, 0) = 0',
    '  AND NOT EXISTS (',
    '    SELECT 1',
    '    FROM RDB$RELATION_CONSTRAINTS RC',
    '    WHERE RC.RDB$INDEX_NAME = I.RDB$INDEX_NAME',
    '  );',
    'SELECT',
    "  'TRONIDX_TABLE|' || COALESCE(REPLACE(TRIM(RDB$RELATION_NAME), '|', '/'), '') || '|' || COUNT(*) || '|' ||",
    "  COALESCE(SUM(CASE WHEN COALESCE(RDB$INDEX_INACTIVE, 0) = 0 THEN 1 ELSE 0 END), 0) || '|' ||",
    "  COALESCE(SUM(CASE WHEN COALESCE(RDB$INDEX_INACTIVE, 0) = 1 THEN 1 ELSE 0 END), 0)",
    'FROM RDB$INDICES',
    'GROUP BY RDB$RELATION_NAME',
    'ORDER BY RDB$RELATION_NAME;',
    'COMMIT;',
    'QUIT;'
  ].join('\n');
  const isqlCommand = [
    `run_with_timeout() { ${firebirdTimeoutSecondsCommand()}; };`,
    `printf %s ${shQuote(`${sql}\n`)}`,
    '|',
    'run_with_timeout',
    shQuote(`${firebirdBin}/isql`),
    '-q',
    '-user SYSDBA',
    `-password ${shQuote(password)}`,
    shQuote(connect)
  ].join(' ');
  const cmd = `${isqlCommand} && run_with_timeout ${shQuote(`${firebirdBin}/gstat`)} -h ${shQuote(databasePath)}`;
  const out = await runFirebirdShellScript(cmd, (firebirdQueryTimeoutSeconds * 2 + 15) * 1000, 'monitor');
  const summary = parseIndexHealth(out.stdout);
  const transactionHealth = parseGstatHeader(out.stdout);
  const classification = classifyIndexHealth(summary);
  const sizeTrend = await databaseSizeTrend(db, databaseFileSizeBytes(databasePath));
  const checkedAt = new Date().toISOString();
  await recordTransactionGap(db, transactionHealth);
  return {
    databaseId: db.id,
    databaseName: db.name,
    databaseAlias: db.alias,
    pathRole: databasePath === db.filePath ? 'production' : 'standby_read_only',
    totalIndexes: summary.total,
    activeIndexes: summary.active,
    inactiveIndexes: summary.inactive,
    userIndexes: summary.userNonConstraint.total,
    activeUserIndexes: summary.userNonConstraint.active,
    inactiveUserIndexes: summary.userNonConstraint.inactive,
    transactionHealth,
    transactionGap: classifyTransactionHealth(transactionHealth),
    oldestTransaction: transactionHealth.oldestTransaction,
    oldestActive: transactionHealth.oldestActive,
    oldestSnapshot: transactionHealth.oldestSnapshot,
    nextTransaction: transactionHealth.nextTransaction,
    sweepInterval: transactionHealth.sweepInterval,
    total: summary.inactive,
    severity: classification.severity,
    activeRatio: classification.activeRatio,
    userActiveRatio: classification.userActiveRatio,
    missingActiveTables: classification.missingActiveTables,
    currentSizeBytes: sizeTrend.currentSizeBytes,
    previousMaxSizeBytes: sizeTrend.previousMaxSizeBytes,
    previousMaxCollectedAt: sizeTrend.previousMaxCollectedAt,
    sizeDropPercent: sizeTrend.sizeDropPercent,
    checkedAt,
    tables: summary.tables
  };
}

// Usa a tabela de metricas existente (valor em fileSizeBytes) para nao exigir migracao.
const lastGapRecord = new Map();
async function recordTransactionGap(db, transactionHealth) {
  const { gap } = classifyTransactionHealth(transactionHealth);
  if (gap === null || Date.now() - (lastGapRecord.get(db.id) || 0) < 5 * 60_000) return;
  lastGapRecord.set(db.id, Date.now());
  try {
    await prisma.metricSnapshot.create({ data: { scope: gapMetricScope, target: db.alias, databaseId: db.id, fileSizeBytes: BigInt(gap) } });
  } catch (err) {
    app.log.warn({ err }, 'historico do gap nao gravado');
  }
}

async function indexHealthForDatabase(db, options = {}) {
  return firebirdHealthCache.get(
    firebirdProbeCacheKey(db),
    () => collectIndexHealthForDatabase(db),
    options
  );
}

function indexAuditFromHealth(health) {
  const checkedAt = health?.checkedAt || new Date().toISOString();
  if (!health || !Number.isFinite(Number(health.totalIndexes))) {
    return {
      status: 'unknown',
      checkedAt,
      error: health?.error || 'indices indisponiveis'
    };
  }
  const inactiveNames = (health.tables || [])
    .filter(table => Number(table.inactive || 0) > 0)
    .map(table => `${table.tableName} (${table.inactive} inativo${Number(table.inactive) === 1 ? '' : 's'})`)
    .slice(0, 200);
  return {
    status: Number(health.inactiveIndexes || 0) > 0 ? 'attention' : 'ok',
    checkedAt,
    totalIndexes: health.totalIndexes,
    activeIndexes: health.activeIndexes,
    inactiveIndexes: health.inactiveIndexes,
    transactionHealth: health.transactionHealth || null,
    oldestTransaction: health.oldestTransaction ?? health.transactionHealth?.oldestTransaction ?? null,
    oldestActive: health.oldestActive ?? health.transactionHealth?.oldestActive ?? null,
    oldestSnapshot: health.oldestSnapshot ?? health.transactionHealth?.oldestSnapshot ?? null,
    nextTransaction: health.nextTransaction ?? health.transactionHealth?.nextTransaction ?? null,
    sweepInterval: health.sweepInterval ?? health.transactionHealth?.sweepInterval ?? null,
    previousInactiveIndexes: null,
    inactiveDelta: 0,
    firstSnapshot: false,
    previousCheckedAt: null,
    newInactiveIndexes: [],
    reactivatedIndexes: [],
    inactiveIndexesSample: inactiveNames,
    inactiveIndexesTruncated: (health.tables || []).filter(table => Number(table.inactive || 0) > 0).length > inactiveNames.length,
    error: ''
  };
}

async function refreshInactiveIndexAlert(db, options = {}) {
  const type = `DATABASE_MISSING_ACTIVE_INDEXES_${db.alias}`;
  const legacyType = `DATABASE_INACTIVE_INDEXES_${db.alias}`;
  const health = await indexHealthForDatabase(db, options);
  await resolveActiveAlertsByType(legacyType);
  if (health.severity === 'CRITICAL') {
    const sample = health.missingActiveTables.slice(0, 6).join(', ');
    const suffix = health.missingActiveTables.length > 6 ? ` e mais ${health.missingActiveTables.length - 6}` : '';
    const sizeEvidence = health.sizeDropPercent >= 10
      ? ` Tamanho atual ${formatAlertBytes(health.currentSizeBytes)} verificado em ${formatAlertDate(health.checkedAt)}; maior recente ${formatAlertBytes(health.previousMaxSizeBytes)} em ${formatAlertDate(health.previousMaxCollectedAt)}; queda ${health.sizeDropPercent}%.`
      : '';
    const userIndexText = Number.isFinite(health.activeUserIndexes) && Number.isFinite(health.userIndexes)
      ? ` Indices comuns ativos: ${health.activeUserIndexes}/${health.userIndexes}.`
      : '';
    const message = `Banco ${db.name} parece estar sem indices funcionais: ${health.activeIndexes}/${health.totalIndexes} ativos no total.${userIndexText} Verificado em ${formatAlertDate(health.checkedAt)}. Tabelas criticas sem indice ativo: ${sample}${suffix}.${sizeEvidence}`;
    const details = {
      kind: 'DATABASE_MISSING_ACTIVE_INDEXES',
      databaseId: db.id,
      databaseName: db.name,
      databaseAlias: db.alias,
      checkedAt: health.checkedAt,
      totalIndexes: health.totalIndexes,
      activeIndexes: health.activeIndexes,
      inactiveIndexes: health.inactiveIndexes,
      userIndexes: health.userIndexes,
      activeUserIndexes: health.activeUserIndexes,
      inactiveUserIndexes: health.inactiveUserIndexes,
      transactionHealth: health.transactionHealth || null,
      oldestTransaction: health.oldestTransaction ?? health.transactionHealth?.oldestTransaction ?? null,
      oldestActive: health.oldestActive ?? health.transactionHealth?.oldestActive ?? null,
      oldestSnapshot: health.oldestSnapshot ?? health.transactionHealth?.oldestSnapshot ?? null,
      nextTransaction: health.nextTransaction ?? health.transactionHealth?.nextTransaction ?? null,
      sweepInterval: health.sweepInterval ?? health.transactionHealth?.sweepInterval ?? null,
      activeRatio: health.activeRatio,
      userActiveRatio: health.userActiveRatio,
      missingActiveTables: health.missingActiveTables,
      currentSizeBytes: health.currentSizeBytes,
      currentSizeCheckedAt: health.checkedAt,
      previousMaxSizeBytes: health.previousMaxSizeBytes,
      previousMaxSizeCollectedAt: health.previousMaxCollectedAt,
      sizeDropPercent: health.sizeDropPercent,
      pathRole: health.pathRole
    };
    const existing = await prisma.alert.findFirst({ where: { type, resolved: false } });
    if (existing) {
      await prisma.alert.update({ where: { id: existing.id }, data: { severity: 'CRITICAL', message, details } });
    } else {
      await prisma.alert.create({ data: { type, severity: 'CRITICAL', message, details } });
    }
  } else {
    await resolveActiveAlertsByType(type);
  }
  await refreshTransactionGapAlert(db, health);
  return health;
}

async function refreshTransactionGapAlert(db, health) {
  const type = `FIREBIRD_TRANSACTION_GAP_${db.alias}`;
  const transactionGap = health.transactionGap || classifyTransactionHealth(health.transactionHealth || health);
  if (transactionGap && transactionGap.gap === null) return; // Sem leitura: mantem o alerta como esta.
  if (!transactionGap || transactionGap.severity === 'OK') {
    await resolveActiveAlertsByType(type);
    return;
  }
  const transactionHealth = health.transactionHealth || {};
  const sweepText = Number(transactionHealth.sweepInterval) === 0 ? ' Auto-sweep esta desativado neste banco.' : '';
  const message = `Banco ${db.name} com gap transacional ${transactionGap.gap} entre OIT e Next. OIT ${transactionHealth.oldestTransaction ?? '-'}, OAT ${transactionHealth.oldestActive ?? '-'}, OST ${transactionHealth.oldestSnapshot ?? '-'}, Next ${transactionHealth.nextTransaction ?? '-'}.${sweepText}`;
  const details = {
    kind: 'FIREBIRD_TRANSACTION_GAP',
    databaseId: db.id,
    databaseName: db.name,
    databaseAlias: db.alias,
    checkedAt: health.checkedAt,
    transactionHealth,
    transactionGap,
    oldestTransaction: transactionHealth.oldestTransaction ?? null,
    oldestActive: transactionHealth.oldestActive ?? null,
    oldestSnapshot: transactionHealth.oldestSnapshot ?? null,
    nextTransaction: transactionHealth.nextTransaction ?? null,
    sweepInterval: transactionHealth.sweepInterval ?? null,
    gap: transactionGap.gap,
    activeGap: transactionGap.activeGap,
    snapshotGap: transactionGap.snapshotGap,
    warningThreshold: transactionGap.warningThreshold,
    criticalThreshold: transactionGap.criticalThreshold,
    pathRole: health.pathRole
  };
  const existing = await prisma.alert.findFirst({ where: { type, resolved: false } });
  if (existing) {
    await prisma.alert.update({ where: { id: existing.id }, data: { severity: transactionGap.severity, message, details } });
  } else {
    await prisma.alert.create({ data: { type, severity: transactionGap.severity, message, details } });
  }
}

async function refreshInactiveIndexAlertsForActiveDatabases() {
  const dbs = await prisma.managedDatabase.findMany({
    where: { type: { not: 'ARQUIVADO' } },
    orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }]
  });
  const results = [];
  for (const db of dbs) {
    try {
      results.push(await refreshInactiveIndexAlert(db));
    } catch (err) {
      results.push({
        databaseId: db.id,
        databaseName: db.name,
        databaseAlias: db.alias,
        total: null,
        checkedAt: new Date().toISOString(),
        error: shellErrorText(err)
      });
    }
  }
  return results;
}

function firebirdHistoryRange(query = {}) {
  const now = new Date();
  const range = ['day', 'week', 'month'].includes(query.range) ? query.range : 'day';
  const hours = { day: 24, week: 24 * 7, month: 24 * 30 }[range];
  const requestedFrom = query.from ? new Date(query.from) : null;
  const requestedTo = query.to ? new Date(query.to) : null;
  const from = requestedFrom && !Number.isNaN(requestedFrom.getTime())
    ? requestedFrom
    : new Date(now.getTime() - hours * 60 * 60 * 1000);
  const to = requestedTo && !Number.isNaN(requestedTo.getTime()) ? requestedTo : now;
  if (from >= to) throw new Error('Periodo de historico invalido');
  const earliest = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  return {
    range,
    from: from < earliest ? earliest : from,
    to: to > now ? now : to
  };
}

function countBy(items, keySelector, emptyLabel) {
  const counts = new Map();
  for (const item of items) {
    const key = keySelector(item) || emptyLabel;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([value, count]) => ({ value, count }))
    .sort((left, right) => right.count - left.count || String(left.value).localeCompare(String(right.value)))
    .slice(0, 10);
}

function serializeFirebirdSession(item) {
  if (!item) return null;
  const finishedAt = item.disconnectedAt || item.lastSeenAt || item.firstSeenAt;
  return {
    id: item.id,
    attachmentId: item.attachmentId,
    user: item.user,
    remoteAddress: item.remoteAddress,
    remoteProcess: item.remoteProcess,
    remotePid: item.remotePid,
    connectedAt: item.connectedAt,
    firstSeenAt: item.firstSeenAt,
    lastSeenAt: item.lastSeenAt,
    disconnectedAt: item.disconnectedAt,
    lastState: item.lastState,
    sourceNode: item.sourceNode,
    durationSeconds: item.firstSeenAt && finishedAt ? Math.max(0, Math.round((finishedAt - item.firstSeenAt) / 1000)) : null
  };
}

async function recentFirebirdSessions(databaseId) {
  if (!databaseId) return [];
  const sessions = await prisma.firebirdSession.findMany({
    where: {
      databaseId,
      OR: [
        { disconnectedAt: null },
        { lastSeenAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } }
      ]
    },
    orderBy: [{ disconnectedAt: { sort: 'asc', nulls: 'first' } }, { lastSeenAt: 'desc' }],
    take: 50
  });
  return sessions.map(serializeFirebirdSession).filter(Boolean);
}

async function recentFirebirdConnectionSummary(db) {
  if (!db?.id) return null;
  const snapshot = await prisma.firebirdConnectionSnapshot.findFirst({
    where: { databaseId: db.id },
    orderBy: { collectedAt: 'desc' }
  });
  return connectionSummaryFromSnapshot(db, snapshot, {
    maxAgeMs: connectionSnapshotMaxAgeMs(process.env.TRONFIRE_FIREBIRD_SESSION_INTERVAL_MINUTES)
  });
}

async function firebirdConnectionHistory(db, query = {}) {
  const period = firebirdHistoryRange(query);
  const remoteAddress = String(query.remoteAddress || '').trim();
  const remoteProcess = String(query.remoteProcess || '').trim();
  const sessionWhere = {
    databaseId: db.id,
    firstSeenAt: { lte: period.to },
    lastSeenAt: { gte: period.from },
    ...(remoteAddress ? { remoteAddress: { contains: remoteAddress, mode: 'insensitive' } } : {}),
    ...(remoteProcess ? { remoteProcess: { contains: remoteProcess, mode: 'insensitive' } } : {})
  };
  const [snapshots, sessions] = await Promise.all([
    prisma.firebirdConnectionSnapshot.findMany({
      where: { databaseId: db.id, collectedAt: { gte: period.from, lte: period.to } },
      orderBy: { collectedAt: 'asc' },
      take: 50_000
    }),
    prisma.firebirdSession.findMany({
      where: sessionWhere,
      orderBy: { lastSeenAt: 'desc' },
      take: 5_000
    })
  ]);
  const totals = snapshots.map(item => item.totalConnections);
  const average = totals.length ? totals.reduce((sum, value) => sum + value, 0) / totals.length : 0;
  return {
    databaseId: db.id,
    databaseName: db.name,
    databaseAlias: db.alias,
    period,
    collectionActive: isServingProductionNode(),
    retentionDays: 30,
    summary: {
      samples: snapshots.length,
      maximumConnections: totals.length ? Math.max(...totals) : 0,
      averageConnections: Math.round(average * 10) / 10,
      observedSessions: sessions.length,
      disconnectedSessions: sessions.filter(item => item.disconnectedAt).length
    },
    topRemoteAddresses: countBy(sessions, item => item.remoteAddress, 'Nao informado'),
    topRemoteProcesses: countBy(sessions, item => item.remoteProcess, 'Nao informado'),
    snapshots: snapshots.map(item => ({
      collectedAt: item.collectedAt,
      totalConnections: item.totalConnections,
      sourceNode: item.sourceNode
    })),
    sessions: sessions.map(serializeFirebirdSession).filter(Boolean)
  };
}

function metricRangeStart(range) {
  const now = Date.now();
  const hours = {
    day: 24,
    week: 24 * 7,
    month: 24 * 30
  }[range] || 24;
  return new Date(now - hours * 60 * 60 * 1000);
}

function serializeBigInts(value) {
  return JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item));
}

function metricKey(metric) {
  return `${metric.scope}:${metric.target}`;
}

async function loadDashboardMetrics(range = 'day') {
  const since = metricRangeStart(range);
  const metrics = await prisma.metricSnapshot.findMany({
    where: { createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' }, // As mais recentes: com 'asc' o limite devolvia so o inicio do periodo.
    take: 5000
  });
  metrics.reverse();
  const latest = new Map();
  for (const metric of metrics) latest.set(metricKey(metric), metric);
  return serializeBigInts({
    range,
    since,
    latest: Array.from(latest.values()),
    series: metrics
  });
}

async function createAlertOnce(type, severity, message) {
  const existing = await prisma.alert.findFirst({ where: { type, severity, resolved: false } });
  if (!existing) {
    await prisma.alert.create({ data: { type, severity, message } });
  }
}

async function resolveActiveAlertsByType(type) {
  await prisma.alert.updateMany({ where: { type, resolved: false }, data: { resolved: true } });
}

async function backupToolProcesses() {
  try {
    const { stdout } = await runFirebirdShellScript('ps -eo pid,args 2>/dev/null || ps aux 2>/dev/null', 10_000);
    return String(stdout || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => /\b(gbak|gzip|nbackup|gfix)\b/i.test(line));
  } catch {
    return [];
  }
}

function staleRunningBackupWhere(databaseId = null) {
  const cutoff = new Date(Date.now() - runningBackupTtlMs);
  return {
    status: 'RUNNING',
    ...(databaseId ? { databaseId } : {}),
    OR: [
      { startedAt: null },
      { startedAt: { lt: cutoff } }
    ]
  };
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
    const ageMinutes = job.startedAt ? Math.round((Date.now() - new Date(job.startedAt).getTime()) / 60000) : null;
    const message = [
      `Marcado automaticamente como FAILED: backup RUNNING sem processo ativo por mais de ${runningBackupTtlMinutes} min`,
      `origem=${reason}`,
      ageMinutes !== null ? `idade=${ageMinutes} min` : 'idade=desconhecida'
    ].join(' | ');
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
  }
  return updated;
}

function parseJsonSetting(value) {
  try {
    return JSON.parse(value || '{}');
  } catch {
    return {};
  }
}

async function readJsonSetting(key) {
  const setting = await prisma.systemSetting.findUnique({ where: { key } });
  return parseJsonSetting(setting?.value);
}

async function writeJsonSetting(key, value) {
  await prisma.systemSetting.upsert({
    where: { key },
    update: { value: JSON.stringify(value) },
    create: { key, value: JSON.stringify(value) }
  });
}

const databaseOperationTtlMs = 1000 * 60 * 60 * 6;

function databaseOperationActive(db, now = new Date()) {
  if (String(db.operationStatus || 'IDLE').toUpperCase() !== 'RUNNING') return false;
  if (!db.operationExpiresAt) return true;
  return new Date(db.operationExpiresAt) > now;
}

function databaseOperationPayload(db) {
  return {
    databaseId: db.id,
    databaseName: db.name,
    operationStatus: db.operationStatus || 'IDLE',
    operationKind: db.operationKind || null,
    operationToken: db.operationToken || null,
    operationStartedAt: db.operationStartedAt || null,
    operationExpiresAt: db.operationExpiresAt || null,
    operationMessage: db.operationMessage || null
  };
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

async function requestHaProtectionForDatabaseOperation(db, operation) {
  if (!isHaMode() || nodeRole !== 'primary') return null;
  const reason = `${operation} em andamento no banco ${db.alias}`;
  const calls = [
    ['block-promotion', '/api/cluster/promotion/block', { reason }],
    ['stop-standby-failover', '/api/maintenance/standby/keepalived/stop', { confirmation: 'SUSPENDER STANDBY', reason }]
  ];
  const results = [];
  for (const [name, endpoint, body] of calls) {
    try {
      const response = await fetch(`${tronsoftosApiUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(internalTokenValue() ? { 'x-tronsoftos-token': internalTokenValue() } : {})
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000)
      });
      results.push({ name, ok: response.ok, status: response.status });
    } catch (err) {
      results.push({ name, ok: false, error: err.message });
    }
  }
  if (results.some(item => item.ok === false)) {
    await createAlertOnce(`HA_OPERATION_PROTECTION_FAILED_${db.alias}`, 'WARNING', `Nao foi possivel confirmar protecao HA automatica para ${db.name}`);
  }
  return results;
}

async function replyIfDatabaseOperationActive(db, reply, message = null) {
  const fresh = await clearExpiredDatabaseOperation(db);
  if (databaseOperationActive(fresh)) {
    return reply.code(409).send({
      error: message || `Ja existe uma operacao em andamento para o banco ${fresh.name}. Aguarde finalizar antes de iniciar outra operacao.`,
      code: 'DATABASE_OPERATION_IN_PROGRESS',
      operation: databaseOperationPayload(fresh)
    });
  }
  return null;
}

async function acquireDatabaseOperationLock(req, db, operation, reply, options = {}) {
  const fresh = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: db.id } });
  if (databaseOperationActive(await clearExpiredDatabaseOperation(fresh))) {
    const current = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: db.id } });
    if (options.existingToken && current.operationToken === options.existingToken && current.operationKind === operation) {
      if (operation === 'RESTORE') {
        const claimed = await claimPreparedRestore(prisma, current, {
          operationMessage: options.message,
          operationExpiresAt: new Date(Date.now() + databaseOperationTtlMs)
        });
        if (!claimed) {
          reply.code(409).send({ code: 'DATABASE_OPERATION_IN_PROGRESS', error: 'A reserva mudou ou a restauracao ja foi iniciada.', operation: databaseOperationPayload(current) });
          return null;
        }
        const refreshed = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: current.id } });
        return operationLockHandle(current, refreshed, {
          token: refreshed.operationToken, operation, databaseId: refreshed.id,
          databaseName: refreshed.name, startedAt: refreshed.operationStartedAt?.toISOString?.() || null,
          expiresAt: refreshed.operationExpiresAt?.toISOString?.() || null
        }, null);
      }
      const refreshed = await prisma.managedDatabase.update({
        where: { id: current.id },
        data: {
          operationMessage: options.message || current.operationMessage,
          operationExpiresAt: new Date(Date.now() + databaseOperationTtlMs)
        }
      });
      const lock = {
        token: refreshed.operationToken,
        operation,
        databaseId: refreshed.id,
        databaseName: refreshed.name,
        user: req.user?.name || req.user?.email || 'desconhecido',
        startedAt: refreshed.operationStartedAt?.toISOString?.() || null,
        expiresAt: refreshed.operationExpiresAt?.toISOString?.() || null
      };
      return operationLockHandle(current, refreshed, lock, null);
    }
    return reply.code(409).send({
      error: `Ja existe uma operacao em andamento para o banco ${current.name}. Aguarde finalizar antes de iniciar ${operation.toLowerCase()}.`,
      code: 'DATABASE_OPERATION_IN_PROGRESS',
      operation: databaseOperationPayload(current)
    }) && null;
  }
  await markStaleRunningBackupsFailed(db.id, `before-${operation.toLowerCase()}`);
  const runningBackup = await prisma.backupJob.findFirst({
    where: { databaseId: db.id, status: 'RUNNING' },
    orderBy: { startedAt: 'desc' }
  });
  if (runningBackup) {
    reply.code(409).send({
      error: `Existe backup em andamento para o banco ${fresh.name}. Aguarde finalizar antes de iniciar ${operation.toLowerCase()}.`,
      code: 'DATABASE_BACKUP_IN_PROGRESS',
      databaseId: fresh.id,
      databaseName: fresh.name,
      runningBackup: {
        id: runningBackup.id,
        status: runningBackup.status,
        startedAt: runningBackup.startedAt,
        backupPath: runningBackup.backupPath,
        logPath: runningBackup.logPath
      }
    });
    return null;
  }
  const now = new Date();
  const token = options.token || makeToken();
  const lock = {
    token,
    operation,
    databaseId: fresh.id,
    databaseName: fresh.name,
    user: req.user?.name || req.user?.email || 'desconhecido',
    startedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + databaseOperationTtlMs).toISOString()
  };
  const data = {
    operationStatus: 'RUNNING',
    operationKind: operation,
    operationToken: token,
    operationStartedAt: now,
    operationExpiresAt: new Date(now.getTime() + databaseOperationTtlMs),
    operationMessage: options.message || `${operation} em andamento`
  };
  if (options.markStandbyMaintenance !== false && isHaMode() && nodeRole === 'primary') {
    data.standbyStatus = 'MAINTENANCE';
  }
  const lockedDb = await prisma.managedDatabase.update({ where: { id: fresh.id }, data });
  const haProtection = options.markStandbyMaintenance !== false
    ? await requestHaProtectionForDatabaseOperation(fresh, operation)
    : null;
  return operationLockHandle(fresh, lockedDb, lock, haProtection);
}

function operationLockHandle(previousDatabase, database, lock, haProtection) {
  return {
    lock,
    previousDatabase,
    database,
    haProtection,
    release: async () => {
      const latest = await prisma.managedDatabase.findUnique({ where: { id: database.id } });
      if (latest?.operationToken === lock.token) {
        await prisma.managedDatabase.update({
          where: { id: database.id },
          data: {
            operationStatus: 'IDLE',
            operationKind: null,
            operationToken: null,
            operationStartedAt: null,
            operationExpiresAt: null,
            operationMessage: null
          }
        }).catch(() => {});
      }
    },
    releaseWith: async (extraData = {}) => {
      const latest = await prisma.managedDatabase.findUnique({ where: { id: database.id } });
      if (latest?.operationToken === lock.token) {
        await prisma.managedDatabase.update({
          where: { id: database.id },
          data: {
            ...extraData,
            operationStatus: 'IDLE',
            operationKind: null,
            operationToken: null,
            operationStartedAt: null,
            operationExpiresAt: null,
            operationMessage: null
          }
        }).catch(() => {});
      }
    }
  };
}

async function ensureDatabaseFromTemplate(filePath) {
  assertPrimaryWritable();
  const target = String(filePath || '').trim();
  if (!target) throw new Error('Caminho do banco nao informado');
  const cmd = [
    'set -e',
    `target=${shQuote(target)}`,
    `template=${shQuote(defaultTemplatePath)}`,
    `case "$target" in /firebird/data/*.[fF][dD][bB]) ;; *) echo "Use um caminho /firebird/data/*.fdb"; exit 64;; esac`,
    'test -f "$template"',
    'if [ -e "$target" ]; then echo "Arquivo de banco ja existe: $target"; exit 65; fi',
    'mkdir -p "$(dirname "$target")"',
    'cp "$template" "$target"',
    'chmod 0666 "$target"',
    `LD_LIBRARY_PATH="${process.env.FIREBIRD_LIB || '/usr/local/firebird/lib'}:$LD_LIBRARY_PATH" ${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat -h "$target" >/tmp/tronfire_create_check.log 2>&1 || { rc=$?; cat /tmp/tronfire_create_check.log; rm -f "$target"; exit $rc; }`
  ].join('; ');
  await dockerExec(['sh', '-lc', cmd], { timeout: 120000 });
}

function backupManifestFor(db, backupPath, sha, validation = null) {
  return {
    databaseId: db.id,
    databaseAlias: db.alias,
    databaseName: db.name,
    sourceNode: process.env.TRONSOFTOS_NODE_NAME || process.env.HOSTNAME || 'unknown',
    backupPath,
    backupSha256: sha,
    backupFinishedAt: new Date().toISOString(),
    firebirdVersion: '2.5.9',
    productionPath: db.filePath,
    standbyPath: db.standbyPath || standbyPathForAlias(db.alias),
    validation
  };
}

function writeBackupManifest(db, backupPath, sha, validation = null) {
  const manifestPath = `${backupPath}.manifest.json`;
  fs.writeFileSync(manifestPath, `${JSON.stringify(backupManifestFor(db, backupPath, sha, validation), null, 2)}\n`);
  return manifestPath;
}

function readBackupManifest(manifestPath) {
  const value = String(manifestPath || '').trim();
  if (!value.startsWith('/firebird/backups/') || !value.endsWith('.manifest.json')) {
    throw new Error('Manifesto de backup invalido');
  }
  return JSON.parse(fs.readFileSync(value, 'utf8'));
}

function backupValidationStatus(job) {
  try {
    if (!job.manifestPath || !fs.existsSync(job.manifestPath)) return null;
    return readBackupManifest(job.manifestPath).validation || null;
  } catch {
    return null;
  }
}

async function uploadBackupJobToExternal(req, db, jobId, backupPath) {
  await prisma.backupJob.update({
    where: { id: jobId },
    data: { driveStatus: 'TRONSOFTOS', driveErrorMessage: null }
  });
  await audit(req, 'BACKUP_EXTERNAL_MANAGED_BY_TRONSOFTOS', { entityType: 'backup', entityId: jobId, details: { database: db.alias, backupPath } });
  return { skipped: true, managedBy: 'TronSoftOS' };
}

function firebirdTimeoutCommand(minutes) {
  const timeout = Math.max(1, Math.round(Number(minutes) || backupTimeoutMinutes));
  return `if command -v timeout >/dev/null 2>&1; then timeout -k 30s ${timeout}m "$@"; else "$@"; fi`;
}

async function validateBackupRestore(db, backupPath, logPath, token = timestamp14()) {
  const bin = process.env.FIREBIRD_BIN || '/usr/local/firebird/bin';
  const password = shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey');
  const gbak = shQuote(`${bin}/gbak`);
  const gstat = shQuote(`${bin}/gstat`);
  const tempRestorePath = `/firebird/restore-work/${db.alias}_backup_validate_${token}.fdb`;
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
    `run_with_timeout() { ${firebirdTimeoutCommand(backupValidationTimeoutMinutes)}; }`,
    `run_with_timeout ${gbak} -c -v -user SYSDBA -password ${password} "$restore_src" ${shQuote(firebirdCreateTarget(tempRestorePath))} >> "$log" 2>&1 || fail 82 "Falha ao restaurar backup para validacao"`,
    'if [ "$restore_src" != "$backup" ]; then rm -f "$restore_src" || true; fi',
    'test -f "$restore" || fail 83 "Restore de validacao terminou sem arquivo restaurado"',
    `${gstat} -h "$restore" >> "$log" 2>&1 || fail 84 "Falha no gstat do backup restaurado"`,
    'rm -f "$restore"',
    'echo "[validacao] backup aprovado" >> "$log"'
  ].join('\n');
  await runFirebirdShellScript(cmd, backupValidationTimeoutMs + 60_000);
  return backupValidationFor(logPath);
}

function quarantineInvalidBackup(backupPath, manifestPath = null) {
  const moved = [];
  try {
    fs.mkdirSync('/firebird/quarantine', { recursive: true });
    for (const filePath of [backupPath, manifestPath].filter(Boolean)) {
      if (!fs.existsSync(filePath)) continue;
      const target = `/firebird/quarantine/${path.basename(filePath)}`;
      fs.renameSync(filePath, target);
      moved.push(target);
    }
  } catch {
    // Keep the original error path; quarantine is best effort.
  }
  return moved;
}

async function withSoftTimeout(promise, ms, fallback) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise(resolve => {
        timer = setTimeout(() => resolve(typeof fallback === 'function' ? fallback() : fallback), ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

app.get('/health', async () => ({ ok: true, app: 'TronFire', version: '0.1.0', deploymentMode, nodeRole }));

app.post('/api/internal/auth/verify', async (req, reply) => {
  assertInternalTronsoftos(req);
  const username = String(req.body?.username || '').toLowerCase().trim();
  const password = String(req.body?.password || '');
  const user = await prisma.user.findUnique({ where: { email: username } });
  if (!user || !user.active || !['ADMIN', 'TECNICO'].includes(user.role) || !(await verifyPassword(password, user.passwordHash))) {
    await prisma.auditLog.create({
      data: {
        action: 'TRONSOFTOS_LOGIN_FAILED',
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'] || '',
        details: { username }
      }
    });
    return reply.code(401).send({ error: 'Credenciais invalidas' });
  }
  await prisma.auditLog.create({
    data: {
      userId: user.id,
      action: 'TRONSOFTOS_LOGIN_OK',
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'] || '',
      details: { username }
    }
  });
  return { user: { username: user.email, name: user.name, role: user.role } };
});

app.post('/api/auth/login', async (req, reply) => {
  const { email, password } = req.body || {};
  const user = await prisma.user.findUnique({ where: { email: String(email || '').toLowerCase().trim() } });
  if (!user || !user.active || !(await verifyPassword(String(password || ''), user.passwordHash))) {
    await prisma.auditLog.create({ data: { action: 'LOGIN_FAILED', ipAddress: req.ip, userAgent: req.headers['user-agent'] || '', details: { email } } });
    return reply.code(401).send({ error: 'Credenciais inválidas' });
  }
  const operatorRoles = ['ADMIN', 'TECNICO'];
  const singleOperatorSession = process.env.SINGLE_OPERATOR_SESSION !== 'false' && operatorRoles.includes(user.role);
  const activeSession = await prisma.session.findFirst({
    where: {
      revokedAt: null,
      expiresAt: { gt: new Date() },
      ...(singleOperatorSession ? { user: { role: { in: operatorRoles } } } : { userId: user.id })
    },
    orderBy: { createdAt: 'desc' },
    include: { user: true }
  });
  if (activeSession && !req.body?.force) {
    return reply.code(409).send({
      error: singleOperatorSession
        ? `Ja existe um operador conectado: ${activeSession.user?.name || activeSession.user?.email || 'desconhecido'}`
        : 'Usuario ja possui uma sessao ativa',
      code: 'ACTIVE_SESSION',
      activeUser: activeSession.user ? { name: activeSession.user.name, email: activeSession.user.email, role: activeSession.user.role } : null,
      activeSince: activeSession.createdAt,
      lastIp: activeSession.ipAddress
    });
  }
  if (activeSession && req.body?.force && singleOperatorSession) {
    await prisma.session.updateMany({
      where: { revokedAt: null, expiresAt: { gt: new Date() }, user: { role: { in: operatorRoles } } },
      data: { revokedAt: new Date() }
    });
  }
  const token = await createSession(user, req);
  setSessionCookie(reply, token);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await audit({ ...req, user }, 'LOGIN_OK');
  return { ok: true, user: { id: user.id, name: user.name, email: user.email, role: user.role } };
});

app.post('/api/auth/logout', async (req, reply) => {
  const token = req.cookies.tronfire_session;
  if (token) {
    const session = await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
    if (session && !session.revokedAt) {
      await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      await audit({ ...req, user: session.user }, 'LOGOUT');
    }
  }
  clearSessionCookie(reply);
  return { ok: true };
});

app.get('/api/auth/me', { preHandler: requireAuth }, async (req) => ({ user: { id: req.user.id, name: req.user.name, email: req.user.email, role: req.user.role } }));

app.get('/api/settings/cloudflare-tunnel', { preHandler: requireOperator }, async () => {
  return readCloudflareTunnelSettings(prisma, docker);
});

app.patch('/api/settings/cloudflare-tunnel', { preHandler: requireAdmin }, async (req) => {
  const setting = await writeCloudflareTunnelSettings(prisma, req.body || {}, req.user, docker);
  await audit(req, 'CLOUDFLARE_TUNNEL_UPDATED', {
    entityType: 'setting',
    entityId: 'CLOUDFLARE_TUNNEL',
    details: { enabled: setting.enabled, publicUrl: setting.publicUrl, tokenConfigured: setting.tokenConfigured }
  });
  return setting;
});

app.post('/api/settings/cloudflare-tunnel/:action', { preHandler: requireAdmin }, async (req, reply) => {
  const action = String(req.params.action || '').toLowerCase();
  try {
    if (action === 'start') {
      const out = await startCloudflareTunnel(prisma, docker);
      await audit(req, 'CLOUDFLARE_TUNNEL_STARTED', { entityType: 'container', entityId: out.container, details: { publicUrl: out.publicUrl } });
      return out;
    }
    if (action === 'stop') {
      const out = await stopCloudflareTunnel(prisma, docker);
      await audit(req, 'CLOUDFLARE_TUNNEL_STOPPED', { entityType: 'container', entityId: out.container });
      return out;
    }
    return reply.code(400).send({ error: 'Acao invalida' });
  } catch (err) {
    return reply.code(400).send({ error: err.message });
  }
});

app.get('/api/settings/google-drive', { preHandler: requireOperator }, async (req) => {
  return {
    enabled: false,
    connected: false,
    managedBy: 'TronSoftOS',
    message: 'Backup em nuvem gerenciado pelo TronSoftOS'
  };
});

app.patch('/api/settings/google-drive', { preHandler: requireOperator }, async () => {
  return {
    enabled: false,
    connected: false,
    managedBy: 'TronSoftOS',
    message: 'Backup em nuvem gerenciado pelo TronSoftOS'
  };
});

app.post('/api/settings/google-drive/test', { preHandler: requireOperator }, async () => {
  return { ok: false, managedBy: 'TronSoftOS', message: 'Teste rclone/Google Drive deve ser feito no TronSoftOS' };
});

app.post('/api/settings/google-drive/oauth/start', { preHandler: requireOperator }, async (req, reply) => {
  return reply.code(410).send({ error: 'Google Drive e rclone agora sao configurados no TronSoftOS' });
});

app.get('/api/settings/google-drive/oauth/callback', async (req, reply) => {
  reply.type('text/html; charset=utf-8').send('<!doctype html><meta charset="utf-8"><title>TronFire</title><body style="font-family:Arial,sans-serif;margin:40px"><h2>Google Drive gerenciado pelo TronSoftOS</h2><p>Configure o backup em nuvem no painel TronSoftOS.</p></body>');
});

app.get('/api/preflight', { preHandler: requireAuth }, async () => {
  const result = await runPreflight();
  return {
    ...result,
    databases: (result.databases || []).map(item => ({ ...item, transactionGap: classifyTransactionHealth(item.transactionHealth) }))
  };
});

async function databaseDashboard() {
  const [dbsResult, backupsResult, metricsResult] = await Promise.allSettled([
    prisma.managedDatabase.findMany({ orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }] }),
    prisma.backupJob.findMany({ orderBy: { createdAt: 'desc' }, take: 40, include: { database: true } }),
    // Os graficos usam /api/metrics/history; aqui basta a ultima leitura de cada item.
    loadDashboardMetrics('day').then(result => ({ ...result, series: [] }))
  ]);
  const dbs = dbsResult.status === 'fulfilled' ? dbsResult.value : [];
  const backups = backupsResult.status === 'fulfilled' ? backupsResult.value : [];
  const metrics = metricsResult.status === 'fulfilled' ? metricsResult.value : { latest: [], series: [], error: shellErrorText(metricsResult.reason) };
  const indexHealth = await withSoftTimeout(
    refreshInactiveIndexAlertsForActiveDatabases(),
    8000,
    () => dbs.map(db => ({
      databaseId: db.id,
      databaseName: db.name,
      databaseAlias: db.alias,
      total: null,
      checkedAt: new Date().toISOString(),
      error: 'Leitura de indices demorou demais; abra Bancos > Detalhes > Validar para consultar este banco.'
    }))
  ).catch(err => dbs.map(db => ({
    databaseId: db.id,
    databaseName: db.name,
    databaseAlias: db.alias,
    total: null,
    checkedAt: new Date().toISOString(),
    error: shellErrorText(err)
  })));
  const activeAlerts = await prisma.alert.findMany({ where: { resolved: false }, orderBy: { createdAt: 'desc' }, take: 50 }).catch(() => []);
  const productionDatabase = dbs.find(db => db.isPrimary) || dbs.find(db => db.type === 'PRODUCAO') || null;
  let productionConnections = null;
  if (productionDatabase) {
    try {
      productionConnections = await recentFirebirdConnectionSummary(productionDatabase)
        || await firebirdAttachmentsForDatabase(productionDatabase);
    } catch (err) {
      productionConnections = {
        databaseId: productionDatabase.id,
        databaseName: productionDatabase.name,
        databaseAlias: productionDatabase.alias,
        total: null,
        collectedAt: new Date().toISOString(),
        error: shellErrorText(err)
      };
    }
  }
  return {
    databases: dbs,
    alerts: activeAlerts,
    backups: backups.map(j => ({ ...j, backupSize: j.backupSize?.toString() })),
    metrics,
    productionConnections,
    indexHealth,
    ha: { deploymentMode, nodeRole }
  };
}

app.get('/api/dashboard', { preHandler: requireAuth }, databaseDashboard);

app.get('/api/internal/dashboard', async (req) => {
  assertInternalTronsoftos(req);
  return databaseDashboard();
});

app.get('/api/internal/metrics/history', async (req) => {
  assertInternalTronsoftos(req);
  return loadMetricHistory(prisma, { range: reqQueryRange(req), database: null });
});

function reqQueryRange(req) {
  return ['day', 'week', 'month'].includes(req?.query?.range) ? req.query.range : 'day';
}

app.get('/api/metrics/history', { preHandler: requireAuth }, async (req) => {
  const databaseId = String(req.query?.databaseId || '');
  const database = databaseId ? await prisma.managedDatabase.findUnique({ where: { id: databaseId } }) : null;
  return loadMetricHistory(prisma, { range: reqQueryRange(req), database });
});

app.get('/api/metrics/dashboard', { preHandler: requireAuth }, async (req) => loadDashboardMetrics(reqQueryRange(req)));

app.get('/api/internal/metrics/dashboard', async (req) => {
  assertInternalTronsoftos(req);
  return loadDashboardMetrics(reqQueryRange(req));
});

app.get('/api/internal/company-identity', async (req) => {
  assertInternalTronsoftos(req);
  return databaseCompanyIdentity();
});

app.get('/api/internal/database-version', async (req) => {
  assertInternalTronsoftos(req);
  const databases = await databaseDiagnosticsCache.get('managed-databases', databaseDiagnostics);
  const activeDatabases = await prisma.managedDatabase.findMany({
    where: { type: { not: 'ARQUIVADO' } },
    orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }]
  });
  const managedById = new Map(activeDatabases.map(db => [db.id, db]));
  const databasesWithHealth = [];
  for (const database of databases) {
    const managedDatabase = managedById.get(database.id) || null;
    let indexHealth = null;
    if (managedDatabase) {
      try {
        indexHealth = await indexHealthForDatabase(managedDatabase);
        await refreshTransactionGapAlert(managedDatabase, indexHealth);
      } catch (err) {
        indexHealth = {
          databaseId: managedDatabase.id,
          databaseName: managedDatabase.name,
          databaseAlias: managedDatabase.alias,
          total: null,
          checkedAt: new Date().toISOString(),
          error: shellErrorText(err)
        };
      }
    }
    const indexAudit = indexHealth ? indexAuditFromHealth(indexHealth) : null;
    const firebirdSessions = managedDatabase ? await recentFirebirdSessions(managedDatabase.id) : [];
    databasesWithHealth.push({
      id: database.id || managedDatabase?.id || null,
      name: database.name || managedDatabase?.name || null,
      alias: database.alias || managedDatabase?.alias || null,
      databaseName: database.name || managedDatabase?.name || null,
      databaseAlias: database.alias || managedDatabase?.alias || null,
      pathRole: database.pathRole || null,
      ok: database.ok !== false,
      version: database.version || null,
      schemaVersion: database.version || null,
      versaoBanco: database.version || null,
      licensedUnit: database.licensedUnit || null,
      fileSizeBytes: database.fileSizeBytes ?? null,
      sizeMb: database.fileSizeBytes ? Math.round((Number(database.fileSizeBytes) / 1024 / 1024) * 10) / 10 : null,
      error: database.error || '',
      versionError: database.versionError || '',
      licensedUnitError: database.licensedUnitError || '',
      transactionHealth: indexHealth?.transactionHealth || database.transactionHealth || null,
      transactionGap: indexHealth?.transactionGap || null,
      firebirdSessions,
      indexHealth,
      indexAudit
    });
  }
  const database = databasesWithHealth.find(db => db.pathRole === 'production' && db.version && db.version !== 'Erro')
    || databasesWithHealth.find(db => db.version && db.version !== 'Erro')
    || databasesWithHealth[0]
    || null;
  let indexHealth = database?.indexHealth || null;
  if (!indexHealth && database?.id) {
    try {
      const managedDatabase = managedById.get(database.id);
      if (managedDatabase) indexHealth = await indexHealthForDatabase(managedDatabase);
    } catch (err) {
      indexHealth = {
        databaseId: database.id,
        databaseName: database.name,
        databaseAlias: database.alias,
        total: null,
        checkedAt: new Date().toISOString(),
        error: shellErrorText(err)
      };
    }
  }
  const indexAudit = indexHealth ? indexAuditFromHealth(indexHealth) : null;
  return {
    version: database?.version || null,
    databaseName: database?.name || null,
    databaseAlias: database?.alias || null,
    fileSizeBytes: database?.fileSizeBytes ?? null,
    sizeMb: database?.fileSizeBytes ? Math.round((Number(database.fileSizeBytes) / 1024 / 1024) * 10) / 10 : null,
    transactionHealth: indexHealth?.transactionHealth || database?.transactionHealth || null,
    transactionGap: indexHealth?.transactionGap || null,
    firebirdSessions: Array.isArray(database?.firebirdSessions) ? database.firebirdSessions : [],
    indexHealth,
    indexAudit,
    databases: databasesWithHealth
  };
});

app.get('/api/alerts', { preHandler: requireAuth }, async (req) => {
  const status = String(req.query?.status || 'active');
  const where = {
    ...createdAtWhere(req.query),
    ...(status === 'active' ? { resolved: false } : status === 'resolved' ? { resolved: true } : {})
  };
  return prisma.alert.findMany({ where, orderBy: { createdAt: 'desc' }, take: 250 });
});

app.get('/api/internal/alerts', async (req) => {
  assertInternalTronsoftos(req);
  await refreshInactiveIndexAlertsForActiveDatabases();
  return prisma.alert.findMany({ where: { resolved: false }, orderBy: { createdAt: 'desc' }, take: 20 });
});

app.patch('/api/alerts/:id/resolve', { preHandler: requireOperator }, async (req) => {
  const alert = await prisma.alert.update({ where: { id: req.params.id }, data: { resolved: true } });
  await audit(req, 'ALERT_RESOLVED', { entityType: 'alert', entityId: alert.id, details: { type: alert.type, severity: alert.severity } });
  return alert;
});

app.get('/api/services/firebird', { preHandler: requireOperator }, async () => {
  if (firebirdExecMode !== 'container') {
    try {
      const info = await tronsoftosRequest('/api/host/firebird');
      return { ...info, container: null, label: 'Servico Firebird no host' };
    } catch (err) {
      return {
        mode: 'host',
        container: null,
        service: process.env.FIREBIRD_SERVICE || 'firebird',
        status: 'unknown',
        details: `Falha consultando TronSoftOS: ${err.message}`,
        logs: '',
        label: 'Servico Firebird no host'
      };
    }
  }
  let status = 'unknown';
  let details = '';
  try {
    const { stdout } = await docker(['inspect', firebirdContainer, '--format', '{{.State.Status}}']);
    status = stdout.trim() || status;
  } catch (err) {
    details = err.message;
  }
  let logs = '';
  try {
    const out = await docker(['logs', '--tail', '120', firebirdContainer], { timeout: 120000, maxBuffer: 1024 * 1024 * 2 });
    logs = `${out.stdout || ''}${out.stderr || ''}`.trim();
  } catch (err) {
    logs = `Nao foi possivel ler logs do container: ${err.message}`;
  }
  return { mode: 'container', container: firebirdContainer, status, details, logs, label: 'Container Firebird geral' };
});

app.post('/api/services/firebird/:action', { preHandler: requireOperator }, async (req, reply) => {
  const action = String(req.params.action || '').toLowerCase();
  if (!['start', 'stop', 'restart'].includes(action)) return reply.code(400).send({ error: 'Acao invalida' });
  if (firebirdExecMode !== 'container') {
    const result = await tronsoftosRequest(`/api/host/firebird/${action}`, { method: 'POST' });
    await audit(req, `FIREBIRD_HOST_${action.toUpperCase()}`, { entityType: 'service', entityId: result.service || 'firebird' });
    return result;
  }
  await docker([action, firebirdContainer], { timeout: action === 'restart' ? 180000 : 120000, maxBuffer: 1024 * 1024 * 2 });
  await audit(req, `FIREBIRD_CONTAINER_${action.toUpperCase()}`, { entityType: 'container', entityId: firebirdContainer });
  return { ok: true, action, container: firebirdContainer };
});

app.get('/api/logs', { preHandler: requireOperator }, async (req) => {
  const source = String(req.query?.source || 'all');
  const from = parseDateBoundary(req.query?.from);
  const to = parseDateBoundary(req.query?.to, true);
  const logs = [];

  if (['all', 'firebird'].includes(source) && fs.existsSync(firebirdLogsDir)) {
    for (const entry of fs.readdirSync(firebirdLogsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.log$/i.test(entry.name)) continue;
      const filePath = path.join(firebirdLogsDir, entry.name);
      const stat = fs.statSync(filePath);
      if (from && stat.mtime < from) continue;
      if (to && stat.mtime > to) continue;
      logs.push({
        id: `firebird:${entry.name}`,
        source: 'firebird',
        name: entry.name,
        createdAt: stat.mtime,
        size: stat.size,
        preview: readTail(filePath)
      });
    }
  }

  if (['all', 'audit'].includes(source)) {
    const auditLogs = await prisma.auditLog.findMany({
      where: createdAtWhere(req.query),
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { user: true }
    });
    logs.push(...auditLogs.map(item => ({
      id: `audit:${item.id}`,
      source: 'audit',
      name: item.action,
      createdAt: item.createdAt,
      user: item.user?.name || null,
      details: item.details,
      preview: JSON.stringify({
        usuario: item.user?.name || 'sistema',
        acao: item.action,
        entidade: item.entityType,
        detalhes: item.details
      }, null, 2)
    })));
  }

  return logs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 300);
});

app.get('/api/logs/firebird/:name', { preHandler: requireOperator }, async (req) => {
  const fileName = safeFirebirdLogName(req.params.name);
  const filePath = path.join(firebirdLogsDir, fileName);
  if (!filePath.startsWith(`${firebirdLogsDir}${path.sep}`) || !fs.existsSync(filePath)) throw new Error('Log nao encontrado');
  const stat = fs.statSync(filePath);
  return { name: fileName, size: stat.size, modifiedAt: stat.mtime, content: readTail(filePath, 80000) };
});

app.get('/api/logs/tail', { preHandler: requireOperator }, async (req, reply) => {
  const filePath = String(req.query?.path || '');
  if (!filePath.startsWith('/firebird/logs/') || !/\.log$/i.test(filePath)) {
    return reply.code(400).send({ error: 'Caminho de log invalido' });
  }
  if (!fs.existsSync(filePath)) return { exists: false, content: '' };
  const stat = fs.statSync(filePath);
  return { exists: true, size: stat.size, modifiedAt: stat.mtime, content: readTail(filePath, 80000) };
});

app.get('/api/databases', { preHandler: requireOperator }, async () => prisma.managedDatabase.findMany({ orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }] }));

app.get('/api/databases/:id/connection', { preHandler: requireOperator }, async (req) => {
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  return connectionInfoForDatabase(db, req);
});

app.get('/api/databases/:id/connections', { preHandler: requireOperator }, async (req) => {
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  return firebirdAttachmentsForDatabase(db);
});

app.get('/api/databases/:id/transactions', { preHandler: requireOperator }, async (req) => {
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  return transactionHoldersCache.get(firebirdProbeCacheKey(db), () => collectTransactionHolders(db), { allowStale: false });
});

app.get('/api/databases/:id/connections/history', { preHandler: requireOperator }, async (req) => {
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  return firebirdConnectionHistory(db, req.query || {});
});

app.post('/api/databases', { preHandler: requireOperator }, async (req, reply) => {
  assertPrimaryWritable();
  const body = req.body || {};
  const name = normalizeName(body.name);
  const isProduction = isProductionDatabaseRequest(body);
  const productionCount = await prisma.managedDatabase.count({
    where: {
      OR: [
        { isPrimary: true },
        { type: 'PRODUCAO' }
      ]
    }
  });
  const requestedAlias = normalizeAlias(body.alias || (isProduction && productionCount === 0 ? defaultProductionAlias : ''));
  if (isProduction && productionCount === 0 && requestedAlias !== defaultProductionAlias) {
    return reply.code(400).send({ error: `O primeiro banco de producao deve usar obrigatoriamente o alias ${defaultProductionAlias}` });
  }
  const alias = isProduction && productionCount === 0 ? defaultProductionAlias : requestedAlias;
  const filePath = databasePathForAlias(alias);
  const existing = await prisma.managedDatabase.findFirst({
    where: { OR: [{ alias }, { filePath }] }
  });
  if (existing) {
    return reply.code(409).send({ error: `Banco ja cadastrado para o alias ${alias}` });
  }
  await ensureDatabaseFromTemplate(filePath);
  if (body.isPrimary) {
    await prisma.managedDatabase.updateMany({ where: { isPrimary: true }, data: { isPrimary: false, type: 'LEGADO_CONSULTA', accessMode: 'READ_ONLY' } });
  }
  const db = await prisma.managedDatabase.create({
    data: {
      name,
      alias,
      filePath,
      standbyPath: body.standbyPath || standbyPathForAlias(alias),
      standbyStatus: isHaMode() ? 'PENDING' : 'DISABLED',
      standbyRequiredForPromotion: body.standbyRequiredForPromotion !== false,
      type: body.type || 'HOMOLOGACAO',
      accessMode: body.accessMode || 'READ_WRITE',
      isPrimary: !!body.isPrimary,
      backupEnabled: !!body.backupEnabled,
      backupFrequencyMinutes: normalizeBackupMinutes(body.backupFrequencyMinutes, defaultBackupFrequencyMinutes),
      retentionDays: normalizeBackupMinutes(body.retentionDays, defaultBackupRetentionDays)
    }
  });
  await syncFirebirdAliases();
  await audit(req, 'DATABASE_CREATED', { entityType: 'database', entityId: db.id, details: db });
  return reply.code(201).send(db);
});

app.post('/api/databases/sync-aliases', { preHandler: requireAdmin }, async () => {
  assertPrimaryWritable();
  await syncFirebirdAliases();
  return { ok: true };
});

app.post('/api/databases/:id/mark-primary', { preHandler: requireAdmin }, async (req) => {
  assertPrimaryWritable();
  const id = req.params.id;
  const target = await prisma.managedDatabase.findUniqueOrThrow({ where: { id } });
  const productionCount = await prisma.managedDatabase.count({
    where: {
      id: { not: id },
      OR: [
        { isPrimary: true },
        { type: 'PRODUCAO' }
      ]
    }
  });
  if (productionCount === 0 && target.alias !== defaultProductionAlias) {
    throw new Error(`O primeiro banco de producao deve usar obrigatoriamente o alias ${defaultProductionAlias}`);
  }
  await prisma.managedDatabase.updateMany({ where: { isPrimary: true }, data: { isPrimary: false, type: 'LEGADO_CONSULTA', accessMode: 'READ_ONLY' } });
  const db = await prisma.managedDatabase.update({ where: { id }, data: { isPrimary: true, type: 'PRODUCAO', accessMode: 'READ_WRITE', backupEnabled: true } });
  await audit(req, 'DATABASE_MARKED_PRIMARY', { entityType: 'database', entityId: id });
  return db;
});

app.patch('/api/databases/:id/backup-settings', { preHandler: requireOperator }, async (req) => {
  const body = req.body || {};
  const current = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  const backupEnabled = !!body.backupEnabled;
  const backupFrequencyMinutes = normalizeBackupMinutes(body.backupFrequencyMinutes, current.backupFrequencyMinutes || defaultBackupFrequencyMinutes);
  const retentionDays = normalizeBackupMinutes(body.retentionDays, current.retentionDays || defaultBackupRetentionDays);
  const scheduleChanged = current.backupEnabled !== backupEnabled || current.backupFrequencyMinutes !== backupFrequencyMinutes || current.retentionDays !== retentionDays;
  const db = await prisma.managedDatabase.update({
    where: { id: req.params.id },
    data: {
      backupEnabled,
      backupFrequencyMinutes,
      retentionDays,
      ...(scheduleChanged && backupEnabled ? { backupScheduleUpdatedAt: new Date() } : {})
    }
  });
  await audit(req, 'BACKUP_SETTINGS_UPDATED', { entityType: 'database', entityId: db.id, details: { backupEnabled: db.backupEnabled, backupFrequencyMinutes: db.backupFrequencyMinutes, retentionDays: db.retentionDays, scheduleChanged } });
  return db;
});

app.post('/api/databases/:id/validate', { preHandler: requireOperator }, async (req, reply) => {
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  const targetPath = effectiveDatabasePath(db);
  try {
    await runFirebirdShellScript(`test -f ${shQuote(targetPath)} && ${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h ${shQuote(targetPath)} >/tmp/tronfire_gstat.txt 2>&1`, 120000);
    const indexHealth = await refreshInactiveIndexAlert(db, { force: true, allowStale: false });
    const updated = await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ONLINE', lastCheckAt: new Date() } });
    await audit(req, 'DATABASE_VALIDATED', { entityType: 'database', entityId: db.id });
    return { ok: true, database: updated, indexHealth };
  } catch (err) {
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ERROR', lastCheckAt: new Date() } });
    return reply.code(500).send({ ok: false, error: err.message });
  }
});

app.post('/api/databases/:id/disable-indexes', { preHandler: requireOperator }, async (req, reply) => {
  assertPrimaryWritable();
  if (req.body?.confirmed !== true) {
    return reply.code(400).send({ error: 'Confirmacao obrigatoria para desativar indices' });
  }
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  const databaseSizeBefore = fs.existsSync(db.filePath) ? fs.statSync(db.filePath).size : null;
  const lockHandle = await acquireDatabaseOperationLock(req, db, 'DISABLE_INDEXES_MAINTENANCE', reply, {
    message: 'Manutencao de desativacao de indices em andamento'
  });
  if (reply.sent) return;
  const stamp = safeLogToken(req.body?.logToken);
  const rawBackupPath = `/firebird/backups/${db.alias}_indexes_disabled_${stamp}.gbk`;
  const backupPath = `${rawBackupPath}.gz`;
  const safetyCopyPath = `/firebird/restore-work/${db.alias}_before_disable_indexes_${stamp}.fdb`;
  const restoredPath = `/firebird/restore-work/${db.alias}_indexes_disabled_${stamp}.fdb`;
  const logPath = `/firebird/logs/disable_indexes_${db.alias}_${stamp}.log`;
  const job = await prisma.backupJob.create({
    data: { databaseId: db.id, status: 'RUNNING', startedAt: new Date(), backupPath, sourceNode: process.env.TRONSOFTOS_NODE_NAME || null, targetAlias: db.alias, logPath }
  });
  try {
    const bin = process.env.FIREBIRD_BIN || '/usr/local/firebird/bin';
    const password = shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey');
    const connect = shQuote(firebirdDbConnect(db.filePath));
    const gfix = shQuote(`${bin}/gfix`);
    const gbak = shQuote(`${bin}/gbak`);
    const gstat = shQuote(`${bin}/gstat`);
    const isql = shQuote(`${bin}/isql`);
    const sql = [
      'SET HEADING OFF;',
      'SET LIST OFF;',
      'SET TERM ^ ;',
      'EXECUTE BLOCK RETURNS (LINE VARCHAR(80)) AS',
      'DECLARE VARIABLE IDX VARCHAR(63);',
      'DECLARE VARIABLE DISABLED INTEGER;',
      'BEGIN',
      '  DISABLED = 0;',
      '  FOR',
      '    SELECT TRIM(I.RDB$INDEX_NAME)',
      '    FROM RDB$INDICES I',
      '    WHERE COALESCE(I.RDB$SYSTEM_FLAG, 0) = 0',
      '      AND COALESCE(I.RDB$INDEX_INACTIVE, 0) = 0',
      '      AND NOT EXISTS (',
      '        SELECT 1',
      '        FROM RDB$RELATION_CONSTRAINTS RC',
      '        WHERE RC.RDB$INDEX_NAME = I.RDB$INDEX_NAME',
      '      )',
      '    INTO :IDX',
      '  DO',
      '  BEGIN',
      `    EXECUTE STATEMENT 'ALTER INDEX "' || REPLACE(IDX, '"', '""') || '" INACTIVE';`,
      '    DISABLED = DISABLED + 1;',
      '  END',
      "  LINE = 'TRONIDX_DISABLED|' || CAST(DISABLED AS VARCHAR(20));",
      '  SUSPEND;',
      'END^',
      'SET TERM ; ^',
      'COMMIT;',
      'QUIT;'
    ].join('\n');
    const cmd = [
      'set -e',
      `db_file=${shQuote(db.filePath)}`,
      `db=${connect}`,
      `raw_backup=${shQuote(rawBackupPath)}`,
      `backup=${shQuote(backupPath)}`,
      `safety=${shQuote(safetyCopyPath)}`,
      `restored=${shQuote(restoredPath)}`,
      `log=${shQuote(logPath)}`,
      'fail() { code="$1"; shift; echo "$*"; test -f "$log" && cat "$log"; exit "$code"; }',
      `cleanup() { ${gfix} -online -user SYSDBA -password ${password} "$db" >/dev/null 2>&1 || true; }`,
      'trap cleanup EXIT',
      'mkdir -p /firebird/backups /firebird/restore-work /firebird/logs',
      'test -f "$db_file" || fail 60 "Banco de origem nao encontrado: $db_file"',
      'rm -f "$raw_backup" "$backup" "$restored" || fail 61 "Nao foi possivel limpar arquivos temporarios"',
      'echo "[1/8] Copia fisica de seguranca antes de desativar indices" > "$log"',
      'cp -p "$db_file" "$safety" || fail 62 "Nao foi possivel criar copia fisica de seguranca: $safety"',
      'echo "[2/8] Colocando banco em modo manutencao" >> "$log"',
      `${gfix} -shut -force 0 -user SYSDBA -password ${password} "$db" >> "$log" 2>&1 || true`,
      'echo "[3/8] Desativando indices nao vinculados a constraints" >> "$log"',
      `printf %s ${shQuote(`${sql}\n`)} | ${isql} -q -user SYSDBA -password ${password} "$db" >> "$log" 2>&1 || fail 63 "Falha ao desativar indices"`,
      'echo "[4/8] Gerando backup logico com os indices inativos" >> "$log"',
      `${gbak} -b -g -v -user SYSDBA -password ${password} "$db" "$raw_backup" >> "$log" 2>&1 || fail 64 "Falha ao gerar backup logico com indices inativos"`,
      'gzip -f "$raw_backup" || fail 65 "Falha ao compactar backup logico"',
      'echo "[5/8] Restaurando backup em arquivo temporario com indices inativos" >> "$log"',
      'restore_src="/tmp/tronfire_disable_indexes_${RANDOM}.gbk"',
      'gzip -dc "$backup" > "$restore_src" || fail 66 "Falha ao descompactar backup para restore"',
      `${gbak} -c -inactive -v -user SYSDBA -password ${password} "$restore_src" ${shQuote(firebirdCreateTarget(restoredPath))} >> "$log" 2>&1 || fail 67 "Falha ao restaurar banco sem indices ativos"`,
      'rm -f "$restore_src"',
      'test -f "$restored" || fail 68 "Restore terminou, mas arquivo restaurado nao foi encontrado: $restored"',
      'chmod 0666 "$restored" || fail 69 "Nao foi possivel ajustar permissao do banco restaurado"',
      'echo "[6/8] Validando banco restaurado" >> "$log"',
      `${gstat} -h "$restored" >> "$log" 2>&1 || fail 70 "Falha ao validar banco restaurado com gstat"`,
      'echo "[7/8] Substituindo banco original pelo restaurado sem indices ativos" >> "$log"',
      `${gfix} -shut -force 0 -user SYSDBA -password ${password} "$db" >> "$log" 2>&1 || true`,
      'mv -f "$restored" "$db_file" || fail 71 "Nao foi possivel substituir banco original"',
      'chmod 0666 "$db_file" || fail 72 "Nao foi possivel ajustar permissao do banco final"',
      'echo "[8/8] Colocando banco final online e coletando status" >> "$log"',
      `${gfix} -online -user SYSDBA -password ${password} "$db" >> "$log" 2>&1 || true`,
      `${gstat} -h "$db_file" >> "$log" 2>&1 || fail 73 "Falha ao validar banco final com gstat"`,
      `printf 'TRONIDX_DB_SIZE_AFTER|%s\\n' "$(stat -c %s "$db_file")" >> "$log"`,
      `printf 'TRONIDX_BACKUP_SIZE|%s\\n' "$(stat -c %s "$backup")" >> "$log"`
    ].join('; ');
    const out = await runFirebirdShellScript(cmd, 1000 * 60 * 60 * 4);
    const logText = fs.existsSync(logPath) ? readTail(logPath, 64_000) : out.stdout || '';
    const disabledIndexes = Number(logText.match(/TRONIDX_DISABLED\|(\d+)/)?.[1] || 0);
    invalidateFirebirdProbeCaches(db);
    const indexHealth = await refreshInactiveIndexAlert(db, { force: true, allowStale: false });
    const databaseSizeAfter = Number(logText.match(/TRONIDX_DB_SIZE_AFTER\|(\d+)/)?.[1] || 0) || (fs.existsSync(db.filePath) ? fs.statSync(db.filePath).size : null);
    const backupSize = Number(logText.match(/TRONIDX_BACKUP_SIZE\|(\d+)/)?.[1] || 0);
    const updated = await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ONLINE', lastCheckAt: new Date(), lastBackupAt: new Date() } });
    await prisma.backupJob.update({
      where: { id: job.id },
      data: { status: 'SUCCESS', finishedAt: new Date(), backupSize: backupSize ? BigInt(backupSize) : null }
    });
    await syncFirebirdAliases();
    await audit(req, 'DATABASE_INDEXES_DISABLED', {
      entityType: 'database',
      entityId: db.id,
      details: { backupPath, safetyCopyPath, restoredPath, logPath, disabledIndexes, indexHealth, databaseSizeBefore, databaseSizeAfter }
    });
    await lockHandle.releaseWith({ standbyStatus: isHaMode() ? 'PENDING' : lockHandle.previousDatabase.standbyStatus });
    return {
      ok: true,
      database: updated,
      disabledIndexes,
      indexHealth,
      backupPath,
      backupSize: backupSize ? String(backupSize) : null,
      safetyCopyPath,
      databaseSizeBefore: databaseSizeBefore?.toString?.() ?? null,
      databaseSizeAfter: databaseSizeAfter?.toString?.() ?? null,
      logPath
    };
  } catch (err) {
    const error = shellErrorText(err);
    await prisma.backupJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', finishedAt: new Date(), errorMessage: error }
    });
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ERROR', lastCheckAt: new Date() } });
    await audit(req, 'DATABASE_INDEXES_DISABLE_FAILED', { entityType: 'database', entityId: db.id, details: { backupPath, safetyCopyPath, restoredPath, logPath, error } });
    await lockHandle.releaseWith({ standbyStatus: lockHandle.previousDatabase.standbyStatus });
    return reply.code(500).send({ error: `Falha ao desativar indices: ${error}`, backupPath, safetyCopyPath, logPath });
  }
});

app.post('/api/databases/:id/online', { preHandler: requireOperator }, async (req, reply) => {
  assertPrimaryWritable();
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  const logPath = `/firebird/logs/gfix_online_${db.alias}_${timestamp14()}.log`;
  try {
    const cmd = [
      'set -e',
      `db_file=${shQuote(db.filePath)}`,
      `db=${shQuote(firebirdDbConnect(db.filePath))}`,
      `log=${shQuote(logPath)}`,
      'test -f "$db_file"',
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gfix`)} -online -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} "$db" > "$log" 2>&1`,
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h "$db_file" >> "$log" 2>&1`
    ].join('; ');
    await runFirebirdShellScript(cmd, 120000);
    invalidateFirebirdProbeCaches(db);
    const updated = await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ONLINE', lastCheckAt: new Date() } });
    await audit(req, 'DATABASE_GFIX_ONLINE', { entityType: 'database', entityId: db.id, details: { logPath } });
    return { ok: true, database: updated, logPath };
  } catch (err) {
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ERROR', lastCheckAt: new Date() } });
    await audit(req, 'DATABASE_GFIX_ONLINE_FAILED', { entityType: 'database', entityId: db.id, details: { logPath, error: err.message } });
    return reply.code(500).send({ error: `Falha ao executar gfix -online: ${err.message}`, logPath });
  }
});

app.post('/api/databases/:id/integrity-check', { preHandler: requireOperator }, async (req, reply) => {
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  const stamp = timestamp14();
  const logPath = `/firebird/logs/integrity_${db.alias}_${stamp}.log`;
  try {
    const cmd = [
      'set -e',
      `db_file=${shQuote(db.filePath)}`,
      `db=${shQuote(firebirdDbConnect(db.filePath))}`,
      `log=${shQuote(logPath)}`,
      'test -f "$db_file"',
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gfix`)} -v -full -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} "$db" > "$log" 2>&1`,
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h "$db_file" >> "$log" 2>&1`
    ].join('; ');
    await runFirebirdShellScript(cmd, 1000 * 60 * 20);
    const updated = await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ONLINE', lastCheckAt: new Date() } });
    await audit(req, 'DATABASE_INTEGRITY_OK', { entityType: 'database', entityId: db.id, details: { logPath } });
    return { ok: true, database: updated, logPath };
  } catch (err) {
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ERROR', lastCheckAt: new Date() } });
    await createAlertOnce(`DATABASE_INTEGRITY_ERROR_${db.alias}`, 'CRITICAL', `Erro de integridade no banco ${db.name}`);
    await audit(req, 'DATABASE_INTEGRITY_ERROR', { entityType: 'database', entityId: db.id, details: { logPath, error: err.message } });
    return reply.code(500).send({ error: `Integridade com erro: ${err.message}`, logPath });
  }
});

app.post('/api/databases/:id/auto-maintenance', { preHandler: requireOperator }, async (req, reply) => {
  assertPrimaryWritable();
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.id } });
  const databaseSizeBefore = fs.existsSync(db.filePath) ? fs.statSync(db.filePath).size : null;
  const lockHandle = await acquireDatabaseOperationLock(req, db, 'AUTO_MAINTENANCE', reply, {
    message: 'Manutencao automatica em andamento'
  });
  if (reply.sent) return;
  const stamp = safeLogToken(req.body?.logToken);
  const rawBackupPath = `/firebird/backups/${db.alias}_maintenance_${stamp}.gbk`;
  const backupPath = `${rawBackupPath}.gz`;
  const manifestPath = `${backupPath}.manifest.json`;
  const safetyCopyPath = `/firebird/restore-work/${db.alias}_before_maintenance_${stamp}.fdb`;
  const repairedPath = `/firebird/restore-work/${db.alias}_repaired_${stamp}.fdb`;
  const logPath = `/firebird/logs/maintenance_${db.alias}_${stamp}.log`;
  const job = await prisma.backupJob.create({
    data: { databaseId: db.id, status: 'RUNNING', startedAt: new Date(), backupPath, manifestPath, sourceNode: process.env.TRONSOFTOS_NODE_NAME || null, targetAlias: db.alias, logPath }
  });

  try {
    const bin = process.env.FIREBIRD_BIN || '/usr/local/firebird/bin';
    const password = shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey');
    const gfix = shQuote(`${bin}/gfix`);
    const gbak = shQuote(`${bin}/gbak`);
    const gstat = shQuote(`${bin}/gstat`);
    const cmd = [
      'set -e',
      `db_file=${shQuote(db.filePath)}`,
      `db=${shQuote(firebirdDbConnect(db.filePath))}`,
      `raw_backup=${shQuote(rawBackupPath)}`,
      `backup=${shQuote(backupPath)}`,
      `safety=${shQuote(safetyCopyPath)}`,
      `repaired=${shQuote(repairedPath)}`,
      `log=${shQuote(logPath)}`,
      'fail() { code="$1"; shift; echo "$*"; test -f "$log" && cat "$log"; exit "$code"; }',
      'mkdir -p /firebird/backups /firebird/restore-work /firebird/logs',
      'test -f "$db_file" || fail 60 "Banco de origem nao encontrado: $db_file"',
      'rm -f "$raw_backup" "$backup" "$repaired" || fail 61 "Nao foi possivel limpar arquivos temporarios da manutencao"',
      'echo "[1/7] Copia fisica de seguranca antes da manutencao" > "$log"',
      'cp -p "$db_file" "$safety" || fail 62 "Nao foi possivel criar copia fisica de seguranca: $safety"',
      'echo "[2/7] Colocando banco em modo manutencao, quando suportado" >> "$log"',
      `${gfix} -shut -force 0 -user SYSDBA -password ${password} "$db" >> "$log" 2>&1 || true`,
      'echo "[3/7] Tentando corrigir paginas danificadas com gfix -mend" >> "$log"',
      `${gfix} -mend -full -user SYSDBA -password ${password} "$db" >> "$log" 2>&1 || true`,
      'echo "[4/7] Gerando backup logico com gbak -g" >> "$log"',
      `${gbak} -b -g -v -user SYSDBA -password ${password} "$db" "$raw_backup" >> "$log" 2>&1 || fail 63 "Falha ao gerar backup logico de manutencao"`,
      'gzip -f "$raw_backup" || fail 64 "Falha ao compactar backup de manutencao"',
      'echo "[5/7] Restaurando backup logico em arquivo temporario" >> "$log"',
      'restore_src="/tmp/tronfire_maintenance_${RANDOM}.gbk"',
      'gzip -dc "$backup" > "$restore_src" || fail 65 "Falha ao descompactar backup de manutencao"',
      `${gbak} -c -v -user SYSDBA -password ${password} "$restore_src" ${shQuote(firebirdCreateTarget(repairedPath))} >> "$log" 2>&1 || fail 66 "Falha ao restaurar banco reparado"`,
      'rm -f "$restore_src"',
      'test -f "$repaired" || fail 67 "Restore terminou, mas banco reparado nao foi encontrado: $repaired"',
      'chmod 0666 "$repaired" || fail 68 "Nao foi possivel ajustar permissao do banco reparado"',
      'echo "[6/7] Validando banco restaurado" >> "$log"',
      `${gstat} -h "$repaired" >> "$log" 2>&1 || fail 69 "Falha ao validar banco reparado com gstat"`,
      'echo "[7/7] Substituindo banco original pelo restaurado validado" >> "$log"',
      `${gfix} -shut -force 0 -user SYSDBA -password ${password} "$db" >> "$log" 2>&1 || true`,
      'mv -f "$repaired" "$db_file" || fail 70 "Nao foi possivel substituir banco original pelo reparado"',
      'chmod 0666 "$db_file" || fail 71 "Nao foi possivel ajustar permissao do banco reparado final"',
      `${gfix} -online -user SYSDBA -password ${password} "$db" >> "$log" 2>&1 || true`,
      `${gstat} -h "$db_file" >> "$log" 2>&1 || fail 72 "Falha ao validar banco final com gstat"`
    ].join('; ');
    await runFirebirdShellScript(cmd, 1000 * 60 * 60 * 4);
    invalidateFirebirdProbeCaches(db);
    const { stdout: sizeOut } = await dockerExec(['stat', '-c', '%s', backupPath]);
    const databaseSizeAfter = fs.existsSync(db.filePath) ? fs.statSync(db.filePath).size : null;
    const { stdout: shaOut } = await dockerExec(['sha256sum', backupPath]);
    const sha = shaOut.trim().split(/\s+/)[0];
    const validation = await validateBackupRestore(db, backupPath, logPath, stamp);
    writeBackupManifest(db, backupPath, sha, validation);
    await prisma.managedDatabase.update({
      where: { id: db.id },
      data: { status: 'ONLINE', lastCheckAt: new Date(), lastBackupAt: new Date() }
    });
    const done = await prisma.backupJob.update({
      where: { id: job.id },
      data: { status: 'SUCCESS', finishedAt: new Date(), backupSize: BigInt(sizeOut.trim()), sha256: sha }
    });
    await syncFirebirdAliases();
    await audit(req, 'DATABASE_AUTO_MAINTENANCE_FINISHED', {
      entityType: 'database',
      entityId: db.id,
      details: { backupPath, safetyCopyPath, repairedPath, logPath, databaseSizeBefore, databaseSizeAfter }
    });
    await lockHandle.releaseWith({ standbyStatus: isHaMode() ? 'PENDING' : lockHandle.previousDatabase.standbyStatus });
    const drive = await uploadBackupJobToExternal(req, db, job.id, backupPath);
    return {
      ok: true,
      databaseId: db.id,
      backupPath,
      backupSize: done.backupSize?.toString(),
      databaseSizeBefore: databaseSizeBefore?.toString?.() ?? null,
      databaseSizeAfter: databaseSizeAfter?.toString?.() ?? null,
      safetyCopyPath,
      logPath,
      drive
    };
  } catch (err) {
    const error = shellErrorText(err);
    const quarantined = quarantineInvalidBackup(backupPath, manifestPath);
    await prisma.backupJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', finishedAt: new Date(), errorMessage: error }
    });
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { status: 'ERROR', lastCheckAt: new Date() } });
    await createAlertOnce(`DATABASE_AUTO_MAINTENANCE_FAILED_${db.alias}`, 'CRITICAL', `Manutencao automatica falhou: ${db.name}`);
    await audit(req, 'DATABASE_AUTO_MAINTENANCE_FAILED', {
      entityType: 'database',
      entityId: db.id,
      details: { backupPath, safetyCopyPath, repairedPath, logPath, error, quarantined }
    });
    await lockHandle.releaseWith({ standbyStatus: lockHandle.previousDatabase.standbyStatus });
    return reply.code(500).send({ error, backupPath, safetyCopyPath, logPath });
  }
});

app.post('/api/backups/:databaseId/run', { preHandler: requireOperator }, async (req, reply) => {
  assertPrimaryWritable();
  const db = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: req.params.databaseId } });
  if (await replyIfDatabaseOperationActive(db, reply, `Banco ${db.name} esta em manutencao/migracao. Backup manual bloqueado ate finalizar a operacao.`)) return;
  const stamp = safeLogToken(req.body?.logToken);
  const rawBackupPath = `/firebird/backups/${db.alias}_${stamp}.gbk`;
  const backupPath = `${rawBackupPath}.gz`;
  const manifestPath = `${backupPath}.manifest.json`;
  const logPath = `/firebird/logs/backup_${db.alias}_${stamp}.log`;
  const job = await prisma.backupJob.create({ data: { databaseId: db.id, status: 'RUNNING', startedAt: new Date(), backupPath, manifestPath, sourceNode: process.env.TRONSOFTOS_NODE_NAME || null, targetAlias: db.alias, logPath } });
  try {
    const cmd = `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gbak`)} -b -v -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} ${shQuote(firebirdDbConnect(db.filePath))} ${shQuote(rawBackupPath)} > ${shQuote(logPath)} 2>&1 && gzip -f ${shQuote(rawBackupPath)}`;
    await runFirebirdShellScript(cmd, 1000 * 60 * 60 * 4);
    const { stdout: sizeOut } = await dockerExec(['stat','-c','%s', backupPath]);
    const { stdout: shaOut } = await dockerExec(['sha256sum', backupPath]);
    const sha = shaOut.trim().split(/\s+/)[0];
    writeBackupManifest(db, backupPath, sha, { skipped: true, reason: 'manual_backup_without_restore_validation' });
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { lastBackupAt: new Date() } });
    const done = await prisma.backupJob.update({ where: { id: job.id }, data: { status: 'SUCCESS', finishedAt: new Date(), backupSize: BigInt(sizeOut.trim()), sha256: sha } });
    await audit(req, 'BACKUP_FINISHED', { entityType: 'backup', entityId: job.id, details: { database: db.alias } });
    const drive = await uploadBackupJobToExternal(req, db, job.id, backupPath);
    const updated = await prisma.backupJob.findUniqueOrThrow({ where: { id: job.id } });
    return { ...updated, backupSize: updated.backupSize?.toString(), drive };
  } catch (err) {
    const quarantined = quarantineInvalidBackup(backupPath, manifestPath);
    await prisma.backupJob.update({ where: { id: job.id }, data: { status: 'FAILED', finishedAt: new Date(), errorMessage: err.message } });
    await prisma.alert.create({ data: { type: 'BACKUP_FAILED', severity: 'CRITICAL', message: `Backup falhou: ${db.name}` } });
    await audit(req, 'BACKUP_FAILED', { entityType: 'backup', entityId: job.id, details: { error: err.message, quarantined } });
    throw err;
  }
});

app.get('/api/backups', { preHandler: requireOperator }, async (req) => {
  const databaseId = String(req.query?.databaseId || '');
  const jobs = await prisma.backupJob.findMany({ ...(databaseId ? { where: { databaseId } } : {}), include: { database: true }, orderBy: { createdAt: 'desc' }, take: 50 });
  return jobs.map(j => ({ ...j, backupSize: j.backupSize?.toString(), validation: backupValidationStatus(j) }));
});

app.get('/api/backups/cleanup/preview', { preHandler: requireOperator }, async (req) => {
  return backupCleanupCandidates(req.query || {});
});

app.post('/api/backups/cleanup', { preHandler: requireAdmin }, async (req) => {
  const preview = await backupCleanupCandidates(req.body || {});
  const deleted = [];
  const failed = [];
  for (const item of preview.candidates) {
    try {
      if (item.exists) fs.rmSync(item.backupPath, { force: true });
      if (item.manifestPath && isManagedBackupPath(item.manifestPath)) fs.rmSync(item.manifestPath, { force: true });
      await prisma.backupJob.delete({ where: { id: item.id } });
      deleted.push(item);
    } catch (err) {
      failed.push({ ...item, error: err.message });
    }
  }
  await audit(req, 'BACKUP_CLEANUP_EXECUTED', {
    entityType: 'backup',
    entityId: 'cleanup',
    details: {
      olderThanDays: preview.olderThanDays,
      keepLastPerDatabase: preview.keepLastPerDatabase,
      deleted: deleted.length,
      failed: failed.length,
      totalBytes: preview.totalBytes
    }
  });
  return { ok: failed.length === 0, deletedCount: deleted.length, failedCount: failed.length, totalBytes: preview.totalBytes, deleted, failed };
});

app.get('/api/backups/:id/download', { preHandler: requireOperator }, async (req, reply) => {
  const job = await prisma.backupJob.findUniqueOrThrow({ where: { id: req.params.id } });
  if (job.status !== 'SUCCESS' || !job.backupPath) return reply.code(404).send({ error: 'Backup nao disponivel para download' });
  if (!job.backupPath.startsWith('/firebird/backups/') || !/\.(gbk|gbk\.gz)$/i.test(job.backupPath)) {
    return reply.code(400).send({ error: 'Caminho de backup invalido' });
  }
  if (!fs.existsSync(job.backupPath)) return reply.code(404).send({ error: 'Arquivo de backup nao encontrado' });
  const filename = path.basename(job.backupPath).replace(/[^a-zA-Z0-9_.-]/g, '_');
  reply.header('Content-Type', 'application/octet-stream');
  reply.header('Content-Disposition', `attachment; filename="${filename}"`);
  return reply.send(fs.createReadStream(job.backupPath));
});

app.get('/api/uploads', { preHandler: requireOperator }, async () => {
  const dir = '/firebird/uploads';
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(gbk|fbk|gbk\.gz|fbk\.gz)$/i.test(entry.name))
    .map(entry => {
      const filePath = path.join(dir, entry.name);
      const stat = fs.statSync(filePath);
      return {
        name: entry.name,
        path: filePath,
        size: stat.size,
        modifiedAt: stat.mtime
      };
    })
    .sort((a, b) => new Date(b.modifiedAt) - new Date(a.modifiedAt));
});

app.post('/api/uploads/gbk', { preHandler: requireOperator }, async (req) => {
  let dest;
  try {
    const file = await req.file();
    if (!file) throw Object.assign(new Error('Arquivo nao enviado'), { statusCode: 400 });
    validateBackupFilename(file.filename);
    const safeName = file.filename.replace(/[^a-zA-Z0-9_.-]/g, '_');
    dest = `/firebird/uploads/${Date.now()}_${safeName}`;
    const hash = crypto.createHash('sha256');
    file.file.on('data', chunk => hash.update(chunk));
    await pipeline(file.file, fs.createWriteStream(dest));
    if (file.file.truncated) throw Object.assign(new Error('Arquivo excede o limite de upload'), { statusCode: 413 });
    const digest = hash.digest('hex');
    await audit(req, 'GBK_UPLOADED', { details: { filename: file.filename, dest, sha256: digest } });
    return { ok: true, path: dest, sha256: digest };
  } catch (err) {
    if (dest) await fs.promises.unlink(dest).catch(() => {});
    const released = await releasePreparedRestore(prisma, req.headers['x-restore-operation-token']);
    if (released) await audit(req, 'RESTORE_PREPARE_RELEASED', { entityType: 'database', entityId: released.id, details: { reason: 'upload_failed' } });
    throw err;
  }
});

app.post('/api/restores/prepare', { preHandler: requireOperator }, async (req, reply) => {
  assertPrimaryWritable();
  const body = req.body || {};
  if (body.filename !== undefined) validateBackupFilename(body.filename);
  const targetDb = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: body.databaseId } });
  const token = makeToken();
  const lockHandle = await acquireDatabaseOperationLock(req, targetDb, 'RESTORE', reply, {
    token,
    message: restorePreparationMessage
  });
  if (reply.sent) return;
  await audit(req, 'RESTORE_PREPARED', { entityType: 'database', entityId: targetDb.id, details: { token } });
  return { ok: true, operation: databaseOperationPayload(lockHandle.database) };
});

app.post('/api/restores/release', { preHandler: requireOperator }, async (req) => {
  const body = req.body || {};
  const token = String(body.operationToken || '');
  if (!token) return { ok: true, released: false };
  const db = await releasePreparedRestore(prisma, token);
  if (!db) return { ok: true, released: false };
  await audit(req, 'RESTORE_PREPARE_RELEASED', { entityType: 'database', entityId: db.id, details: { token } });
  return { ok: true, released: true };
});

app.post('/api/restores/from-upload', { preHandler: requireOperator }, async (req, reply) => {
  assertPrimaryWritable();
  const body = req.body || {};
  const sourcePath = assertUploadedBackupPath(body.uploadPath);
  const targetDb = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: body.databaseId } });
  const lockHandle = await acquireDatabaseOperationLock(req, targetDb, 'RESTORE', reply, {
    existingToken: body.operationToken ? String(body.operationToken) : null,
    message: 'Restore/migracao manual em andamento'
  });
  if (reply.sent) return;
  const stamp = safeLogToken(body.logToken);
  const tempRestorePath = `/firebird/restore-work/${targetDb.alias}_restore_${stamp}.fdb`;
  const currentBackupPath = `/firebird/restore-work/${targetDb.alias}_before_restore_${stamp}.fdb`;
  const logPath = `/firebird/logs/restore_${targetDb.alias}_${stamp}.log`;

  try {
    const restoreSteps = [
      'set -e',
      `src=${shQuote(sourcePath)}`,
      `temp_dest=${shQuote(tempRestorePath)}`,
      `target=${shQuote(targetDb.filePath)}`,
      `target_conn=${shQuote(firebirdExecMode === 'host' || firebirdExecMode === 'direct' ? `localhost:${targetDb.filePath}` : firebirdDbConnect(targetDb.filePath))}`,
      `current_backup=${shQuote(currentBackupPath)}`,
      `log=${shQuote(logPath)}`,
      'fail() { code="$1"; shift; echo "$*"; test -f "$log" && cat "$log"; exit "$code"; }',
      'test -f "$src" || fail 60 "Arquivo de origem nao encontrado: $src"',
      'rm -f "$temp_dest" || fail 61 "Nao foi possivel remover restore temporario anterior: $temp_dest"',
      'restore_src="$src"',
      `case "$src" in *.gz) restore_src=${shQuote(`/tmp/tronfire_restore_${targetDb.alias}_${stamp}.gbk`)}; gzip -dc "$src" > "$restore_src" || fail 62 "Falha ao descompactar backup: $src" ;; esac`,
      `${shQuote(`${firebirdExecMode === 'host' || firebirdExecMode === 'direct' ? '/usr/local/firebird/bin' : (process.env.FIREBIRD_BIN || '/usr/local/firebird/bin')}/gbak`)} -c -v -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} "$restore_src" ${shQuote(firebirdExecMode === 'host' || firebirdExecMode === 'direct' ? tempRestorePath : firebirdCreateTarget(tempRestorePath))} > "$log" 2>&1 || fail 66 "Falha no gbak restore"`,
      'if [ "$restore_src" != "$src" ]; then rm -f "$restore_src" || true; fi',
      'test -f "$temp_dest" || fail 63 "Restore terminou, mas o arquivo temporario nao foi encontrado: $temp_dest"',
      'chmod 0666 "$temp_dest" || fail 64 "Nao foi possivel ajustar permissao do banco restaurado: $temp_dest"',
      `${shQuote(`${firebirdExecMode === 'host' || firebirdExecMode === 'direct' ? '/usr/local/firebird/bin' : (process.env.FIREBIRD_BIN || '/usr/local/firebird/bin')}/gstat`)} -h "$temp_dest" >> "$log" 2>&1 || fail 67 "Falha ao validar banco restaurado com gstat"`,
      `${shQuote(`${firebirdExecMode === 'host' || firebirdExecMode === 'direct' ? '/usr/local/firebird/bin' : (process.env.FIREBIRD_BIN || '/usr/local/firebird/bin')}/gfix`)} -shut -force 0 -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} "$target_conn" >> "$log" 2>&1 || true`,
      'if [ -f "$target" ]; then cp -p "$target" "$current_backup" || fail 68 "Nao foi possivel criar copia de seguranca atual: $current_backup"; fi',
      'mv -f "$temp_dest" "$target" || fail 69 "Nao foi possivel substituir banco de destino: $target"',
      'chmod 0666 "$target" || fail 70 "Nao foi possivel ajustar permissao do banco final: $target"',
      `${shQuote(`${firebirdExecMode === 'host' || firebirdExecMode === 'direct' ? '/usr/local/firebird/bin' : (process.env.FIREBIRD_BIN || '/usr/local/firebird/bin')}/gfix`)} -online -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} "$target_conn" >> "$log" 2>&1 || true`,
      `${shQuote(`${firebirdExecMode === 'host' || firebirdExecMode === 'direct' ? '/usr/local/firebird/bin' : (process.env.FIREBIRD_BIN || '/usr/local/firebird/bin')}/gstat`)} -h "$target" >> "$log" 2>&1 || fail 71 "Falha ao validar banco final com gstat"`
    ];
    const cmd = restoreSteps.join('; ');
    await runFirebirdShellScript(cmd, 1000 * 60 * 60 * 4);
    invalidateFirebirdProbeCaches(targetDb);
    const db = await prisma.managedDatabase.update({
      where: { id: targetDb.id },
      data: {
        status: 'ONLINE',
        lastCheckAt: new Date()
      }
    });
    await syncFirebirdAliases();
    await audit(req, 'RESTORE_FINISHED', { entityType: 'database', entityId: db.id, details: { targetDatabaseId: targetDb.id, sourcePath, targetPath: targetDb.filePath, currentBackupPath, logPath } });
    await lockHandle.releaseWith({ standbyStatus: isHaMode() ? 'PENDING' : lockHandle.previousDatabase.standbyStatus });
    return reply.code(200).send({ ok: true, database: db, sourcePath, targetPath: targetDb.filePath, currentBackupPath, logPath });
  } catch (err) {
    const error = shellErrorText(err);
    await prisma.alert.create({ data: { type: 'RESTORE_FAILED', severity: 'CRITICAL', message: `Restore falhou: ${targetDb.name}` } });
    await audit(req, 'RESTORE_FAILED', { entityType: 'database', entityId: targetDb.id, details: { sourcePath, targetPath: targetDb.filePath, tempRestorePath, logPath, error } });
    await lockHandle.releaseWith({ standbyStatus: lockHandle.previousDatabase.standbyStatus });
    return reply.code(500).send({ error, logPath });
  }
});

app.get('/api/ha/status', async () => {
  const databases = await prisma.managedDatabase.findMany({
    where: { type: { not: 'ARQUIVADO' } },
    orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }]
  });
  let clusterLock = null;
  if (fs.existsSync(clusterLockPath)) {
    try { clusterLock = JSON.parse(fs.readFileSync(clusterLockPath, 'utf8')); }
    catch (err) { clusterLock = { error: err.message }; }
  }
  return {
    ok: true,
    deploymentMode,
    nodeRole,
    firebirdExecMode: process.env.FIREBIRD_EXEC_MODE || 'container',
    clusterLockPath,
    clusterLock,
    databases: databases.map(db => ({
      id: db.id,
      name: db.name,
      alias: db.alias,
      productionPath: db.filePath,
      standbyPath: db.standbyPath || standbyPathForAlias(db.alias),
      standbyStatus: db.standbyStatus,
      standbyRequiredForPromotion: db.standbyRequiredForPromotion,
      lastStandbyBackupAt: db.lastStandbyBackupAt,
      lastStandbyValidatedAt: db.lastStandbyValidatedAt,
      lastStandbyBackupSha256: db.lastStandbyBackupSha256,
      operationStatus: db.operationStatus || 'IDLE',
      operationKind: db.operationKind || null,
      operationStartedAt: db.operationStartedAt || null,
      operationExpiresAt: db.operationExpiresAt || null,
      operationMessage: db.operationMessage || null
    }))
  };
});

app.post('/api/ha/standby/restore', async (req, reply) => {
  assertInternalTronsoftos(req);
  if (!isHaMode() || nodeRole === 'primary') {
    return reply.code(409).send({ error: 'Restore standby permitido apenas em no HA standby/recovery' });
  }
  const body = req.body || {};
  const sourcePath = normalizeReceivedBackupPath(body.backupPath);
  if (!isReceivedBackupPath(sourcePath)) return reply.code(400).send({ error: 'backupPath invalido' });
  const manifestPath = body.manifestPath ? normalizeReceivedManifestPath(body.manifestPath) : '';
  const manifest = manifestPath ? readBackupManifest(manifestPath) : null;
  if (!manifest?.validation?.ok) return reply.code(400).send({ error: 'backup sem validacao de restore aprovada' });
  const alias = normalizeAlias(body.databaseAlias || manifest?.databaseAlias || path.basename(sourcePath).split('_').slice(0, -1).join('_'));
  const db = await prisma.managedDatabase.findUnique({ where: { alias } });
  if (!db) return reply.code(404).send({ error: `Banco nao cadastrado para alias ${alias}` });
  const currentDb = await clearExpiredDatabaseOperation(db);
  if (databaseOperationActive(currentDb) || String(currentDb.standbyStatus || '').toUpperCase() === 'MAINTENANCE') {
    await audit(req, 'HA_STANDBY_RESTORE_SKIPPED_MAINTENANCE', { entityType: 'database', entityId: db.id, details: databaseOperationPayload(currentDb) });
    return {
      ok: true,
      skipped: true,
      reason: 'database_operation_in_progress',
      database: databaseOperationPayload(currentDb)
    };
  }
  const lockHandle = await acquireDatabaseOperationLock(req, currentDb, 'HA_STANDBY_RESTORE', reply, { markStandbyMaintenance: false });
  if (reply.sent) return;

  const stamp = safeLogToken(body.logToken);
  const standbyPath = db.standbyPath || standbyPathForAlias(db.alias);
  const tempRestorePath = `/firebird/restore-work/${db.alias}_standby_restore_${stamp}.fdb`;
  const logPath = `/firebird/logs/standby_restore_${db.alias}_${stamp}.log`;
  const previousStandby = {
    standbyPath: db.standbyPath,
    standbyStatus: db.standbyStatus,
    lastStandbyBackupAt: db.lastStandbyBackupAt,
    lastStandbyValidatedAt: db.lastStandbyValidatedAt,
    lastStandbyBackupSha256: db.lastStandbyBackupSha256
  };

  try {
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { standbyStatus: 'RESTORING' } });
    const cmd = [
      'set -e',
      `src=${shQuote(sourcePath)}`,
      `temp_dest=${shQuote(tempRestorePath)}`,
      `standby=${shQuote(standbyPath)}`,
      `standby_conn=${shQuote(firebirdDbConnect(standbyPath))}`,
      `log=${shQuote(logPath)}`,
      `expected_sha=${shQuote(manifest?.backupSha256 || '')}`,
      'fail() { code="$1"; shift; echo "$*"; test -f "$log" && cat "$log"; exit "$code"; }',
      'mkdir -p /firebird/standby /firebird/restore-work /firebird/logs || fail 60 "Nao foi possivel criar diretorios de standby"',
      'test -f "$src" || fail 61 "Arquivo de backup recebido nao encontrado: $src"',
      'if [ -n "$expected_sha" ]; then actual_sha="$(sha256sum "$src" | awk \'{print $1}\')"; [ "$actual_sha" = "$expected_sha" ] || fail 71 "SHA256 do backup recebido nao confere"; fi',
      'rm -f "$temp_dest" || fail 62 "Nao foi possivel remover restore standby temporario anterior: $temp_dest"',
      'restore_src="$src"',
      `case "$src" in *.gz) restore_src=${shQuote(`/tmp/tronfire_standby_restore_${db.alias}_${stamp}.gbk`)}; gzip -dc "$src" > "$restore_src" || fail 63 "Falha ao descompactar backup standby: $src" ;; esac`,
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gbak`)} -c -v -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} "$restore_src" ${shQuote(firebirdCreateTarget(tempRestorePath))} > "$log" 2>&1 || fail 66 "Falha no gbak restore standby"`,
      'if [ "$restore_src" != "$src" ]; then rm -f "$restore_src" || true; fi',
      'test -f "$temp_dest" || fail 64 "Restore standby terminou, mas arquivo temporario nao foi encontrado: $temp_dest"',
      'chmod 0666 "$temp_dest" || fail 65 "Nao foi possivel ajustar permissao do standby temporario"',
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h "$temp_dest" >> "$log" 2>&1 || fail 67 "Falha ao validar standby restaurado com gstat"`,
      'mv -f "$temp_dest" "$standby" || fail 68 "Nao foi possivel substituir banco standby: $standby"',
      'chmod 0666 "$standby" || fail 69 "Nao foi possivel ajustar permissao do standby final"',
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gfix`)} -mode read_only -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} "$standby_conn" >> "$log" 2>&1 || true`,
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h "$standby" >> "$log" 2>&1 || fail 70 "Falha ao validar standby final com gstat"`
    ].join('; ');
    await runFirebirdShellScript(cmd, 1000 * 60 * 60 * 4);
    invalidateFirebirdProbeCaches(db);
    const sha = manifest?.backupSha256 || null;
    await lockHandle.releaseWith({
        standbyPath,
        standbyStatus: 'READY',
        lastStandbyBackupAt: manifest?.backupFinishedAt ? new Date(manifest.backupFinishedAt) : new Date(),
        lastStandbyValidatedAt: new Date(),
        lastStandbyBackupSha256: sha
    });
    const updated = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: db.id } });
    await syncFirebirdAliases();
    await audit(req, 'HA_STANDBY_RESTORED', { entityType: 'database', entityId: db.id, details: { sourcePath, manifestPath: manifestPath || null, standbyPath, logPath } });
    return { ok: true, database: updated, standbyPath, logPath };
  } catch (err) {
    const error = shellErrorText(err);
    const failureData = previousStandby.standbyStatus === 'READY'
      ? previousStandby
      : { standbyStatus: 'INVALID' };
    await lockHandle.releaseWith(failureData);
    await createAlertOnce(`HA_STANDBY_RESTORE_FAILED_${db.alias}`, 'CRITICAL', `Restore HA do standby falhou: ${db.name}`);
    await audit(req, 'HA_STANDBY_RESTORE_FAILED', { entityType: 'database', entityId: db.id, details: { sourcePath, standbyPath, logPath, error } });
    return reply.code(500).send({ error, logPath });
  }
});

app.post('/api/ha/standby/physical-restore', async (req, reply) => {
  assertInternalTronsoftos(req);
  if (!isHaMode() || nodeRole === 'primary') {
    return reply.code(409).send({ error: 'Restore fisico standby permitido apenas em no HA standby/recovery' });
  }
  const body = req.body || {};
  const sourcePath = normalizeReceivedPhysicalPath(body.physicalPath);
  if (!isReceivedPhysicalPath(sourcePath)) return reply.code(400).send({ error: 'physicalPath invalido' });
  const alias = normalizeAlias(body.databaseAlias || path.basename(sourcePath).replace(/_physical_\d+\.fdb$/i, '').replace(/\.fdb$/i, ''));
  const db = await prisma.managedDatabase.findUnique({ where: { alias } });
  if (!db) return reply.code(404).send({ error: `Banco nao cadastrado para alias ${alias}` });
  const currentDb = await clearExpiredDatabaseOperation(db);
  if (databaseOperationActive(currentDb) || String(currentDb.standbyStatus || '').toUpperCase() === 'MAINTENANCE') {
    await audit(req, 'HA_STANDBY_PHYSICAL_RESTORE_SKIPPED_MAINTENANCE', { entityType: 'database', entityId: db.id, details: databaseOperationPayload(currentDb) });
    return {
      ok: true,
      skipped: true,
      reason: 'database_operation_in_progress',
      database: databaseOperationPayload(currentDb)
    };
  }
  const lockHandle = await acquireDatabaseOperationLock(req, currentDb, 'HA_STANDBY_PHYSICAL_RESTORE', reply, { markStandbyMaintenance: false });
  if (reply.sent) return;

  const stamp = safeLogToken(body.logToken);
  const standbyPath = db.standbyPath || standbyPathForAlias(db.alias);
  const logPath = `/firebird/logs/standby_physical_${db.alias}_${stamp}.log`;
  const previousStandby = {
    standbyPath: db.standbyPath,
    standbyStatus: db.standbyStatus,
    lastStandbyBackupAt: db.lastStandbyBackupAt,
    lastStandbyValidatedAt: db.lastStandbyValidatedAt,
    lastStandbyBackupSha256: db.lastStandbyBackupSha256
  };

  try {
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { standbyStatus: 'RESTORING' } });
    const cmd = [
      'set -e',
      `temp_src=${shQuote(sourcePath)}`,
      `standby=${shQuote(standbyPath)}`,
      `standby_conn=${shQuote(firebirdDbConnect(standbyPath))}`,
      `log=${shQuote(logPath)}`,
      'fail() { code="$1"; shift; echo "$*" | tee -a "$log"; test -f "$log" && cat "$log"; exit "$code"; }',
      'mkdir -p /firebird/standby /firebird/logs || fail 60 "Nao foi possivel criar diretorios de standby"',
      'test -f "$temp_src" || fail 61 "Arquivo fisico recebido nao encontrado: $temp_src"',
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/nbackup`)} -F "$temp_src" >> "$log" 2>&1 || fail 62 "Falha no nbackup -F do standby"`,
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h "$temp_src" >> "$log" 2>&1 || fail 63 "Falha ao validar standby fisico com gstat"`,
      'mv -f "$temp_src" "$standby" || fail 64 "Nao foi possivel substituir banco standby: $standby"',
      'chmod 0666 "$standby" || fail 65 "Nao foi possivel ajustar permissao do standby final"',
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gfix`)} -mode read_only -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} "$standby_conn" >> "$log" 2>&1 || true`,
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h "$standby" >> "$log" 2>&1 || fail 66 "Falha ao validar standby final com gstat"`
    ].join('; ');
    await runFirebirdShellScript(cmd, 1000 * 60 * 60);
    invalidateFirebirdProbeCaches(db);
    await lockHandle.releaseWith({
      standbyPath,
      standbyStatus: 'READY',
      lastStandbyBackupAt: new Date(),
      lastStandbyValidatedAt: new Date(),
      lastStandbyBackupSha256: `physical:${stamp}`
    });
    const updated = await prisma.managedDatabase.findUniqueOrThrow({ where: { id: db.id } });
    await syncFirebirdAliases();
    await audit(req, 'HA_STANDBY_PHYSICAL_RESTORED', { entityType: 'database', entityId: db.id, details: { sourcePath, standbyPath, logPath } });
    return { ok: true, database: updated, standbyPath, logPath };
  } catch (err) {
    const error = shellErrorText(err);
    const failureData = previousStandby.standbyStatus === 'READY'
      ? previousStandby
      : { standbyStatus: 'INVALID' };
    await lockHandle.releaseWith(failureData);
    await createAlertOnce(`HA_STANDBY_PHYSICAL_RESTORE_FAILED_${db.alias}`, 'CRITICAL', `Restore fisico HA do standby falhou: ${db.name}`);
    await audit(req, 'HA_STANDBY_PHYSICAL_RESTORE_FAILED', { entityType: 'database', entityId: db.id, details: { sourcePath, standbyPath, logPath, error } });
    return reply.code(500).send({ error, logPath });
  }
});

app.post('/api/ha/standby/validate', async (req, reply) => {
  assertInternalTronsoftos(req);
  const alias = normalizeAlias(req.body?.databaseAlias);
  const db = await prisma.managedDatabase.findUnique({ where: { alias } });
  if (!db) return reply.code(404).send({ error: `Banco nao cadastrado para alias ${alias}` });
  const standbyPath = db.standbyPath || standbyPathForAlias(db.alias);
  const logPath = `/firebird/logs/standby_validate_${db.alias}_${timestamp14()}.log`;
  const backupSha256 = req.body?.backupSha256 ? String(req.body.backupSha256) : '';
  const backupFinishedAt = req.body?.backupFinishedAt ? new Date(req.body.backupFinishedAt) : null;
  try {
    const cmd = [
      'set -e',
      `db=${shQuote(standbyPath)}`,
      `log=${shQuote(logPath)}`,
      'test -f "$db"',
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h "$db" > "$log" 2>&1`
    ].join('; ');
    await runFirebirdShellScript(cmd, 120000);
    invalidateFirebirdProbeCaches(db);
    const data = { standbyStatus: 'READY', lastStandbyValidatedAt: new Date() };
    if (backupSha256) data.lastStandbyBackupSha256 = backupSha256;
    if (backupFinishedAt && !Number.isNaN(backupFinishedAt.getTime())) data.lastStandbyBackupAt = backupFinishedAt;
    const updated = await prisma.managedDatabase.update({ where: { id: db.id }, data });
    await audit(req, 'HA_STANDBY_VALIDATED', { entityType: 'database', entityId: db.id, details: { standbyPath, logPath } });
    return { ok: true, database: updated, standbyPath, logPath };
  } catch (err) {
    await prisma.managedDatabase.update({ where: { id: db.id }, data: { standbyStatus: 'INVALID' } });
    return reply.code(500).send({ error: err.message, logPath });
  }
});

app.post('/api/ha/standby/promote', async (req, reply) => {
  assertInternalTronsoftos(req);
  if (!isHaMode() || !['standby', 'recovery'].includes(nodeRole)) {
    return reply.code(409).send({ error: 'Promocao permitida apenas em no HA standby/recovery' });
  }
  if (req.body?.confirmation !== 'PROMOTE_STANDBY') {
    return reply.code(400).send({ error: 'Confirmacao explicita PROMOTE_STANDBY obrigatoria' });
  }
  const lock = readClusterLock();
  if (!lock.allow_promotion) return reply.code(409).send({ error: 'cluster-lock nao permite promocao' });
  if (lock.this_node && process.env.TRONSOFTOS_NODE_NAME && normalizeNodeName(lock.this_node) !== normalizeNodeName(process.env.TRONSOFTOS_NODE_NAME)) {
    return reply.code(409).send({ error: 'cluster-lock pertence a outro no', lock });
  }

  const dbs = await prisma.managedDatabase.findMany({
    where: { type: { not: 'ARQUIVADO' }, standbyRequiredForPromotion: true },
    orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }]
  });
  const notReady = dbs.filter(db => db.standbyStatus !== 'READY' || !db.standbyPath || databaseOperationActive(db));
  if (notReady.length) {
    return reply.code(409).send({ error: 'Nem todos os bancos obrigatorios estao prontos para promocao', databases: notReady.map(db => ({ alias: db.alias, standbyStatus: db.standbyStatus, operationStatus: db.operationStatus, operationKind: db.operationKind })) });
  }

  const stamp = timestamp14();
  const promoted = [];
  for (const db of dbs) {
    const backupCurrent = `/firebird/restore-work/${db.alias}_before_promote_${stamp}.fdb`;
    const logPath = `/firebird/logs/promote_${db.alias}_${stamp}.log`;
    const cmd = [
      'set -e',
      `prod=${shQuote(db.filePath)}`,
      `standby=${shQuote(db.standbyPath)}`,
      `backup_current=${shQuote(backupCurrent)}`,
      `log=${shQuote(logPath)}`,
      'fail() { code="$1"; shift; echo "$*" | tee -a "$log"; exit "$code"; }',
      'mkdir -p /firebird/data /firebird/restore-work /firebird/logs',
      'test -f "$standby" || fail 70 "Banco standby nao encontrado para promocao: $standby"',
      'firebird_was_active=0',
      'if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet firebird.service; then firebird_was_active=1; systemctl stop firebird.service || fail 71 "Nao foi possivel parar Firebird local antes da promocao"; fi',
      'cleanup() { if [ "$firebird_was_active" = "1" ]; then systemctl start firebird.service >/dev/null 2>&1 || true; fi; }',
      'trap cleanup EXIT',
      'if [ -f "$prod" ]; then mv "$prod" "$backup_current"; fi',
      'mv "$standby" "$prod" || fail 72 "Nao foi possivel mover banco standby para producao: $standby -> $prod"',
      'chmod 0666 "$prod" || fail 73 "Nao foi possivel ajustar permissao do banco promovido"',
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gfix`)} -mode read_write -user SYSDBA -password ${shQuote(process.env.FIREBIRD_PASSWORD || 'masterkey')} "$prod" >> "$log" 2>&1 || fail 74 "Falha ao colocar banco promovido em read_write"`,
      `${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h "$prod" >> "$log" 2>&1 || fail 75 "Falha ao validar banco promovido com gstat"`,
      `attrs="$(${shQuote(`${process.env.FIREBIRD_BIN || '/usr/local/firebird/bin'}/gstat`)} -h "$prod" | awk '/Attributes/ {print; exit}')"`,
      'echo "$attrs" >> "$log"',
      'echo "$attrs" | grep -qi "read only" && fail 76 "Banco promovido ainda esta read_only; VIP/producao nao deve ser liberado"',
      'cleanup',
      'trap - EXIT'
    ].join('; ');
    await runFirebirdShellScript(cmd, 1000 * 60 * 20);
    invalidateFirebirdProbeCaches(db);
    await prisma.managedDatabase.update({
      where: { id: db.id },
      data: { standbyStatus: 'PROMOTED', status: 'ONLINE', lastCheckAt: new Date(), accessMode: 'READ_WRITE' }
    });
    promoted.push({ alias: db.alias, productionPath: db.filePath, previousProductionBackup: backupCurrent, accessMode: 'READ_WRITE', logPath });
  }
  invalidateFirebirdProbeCaches();
  await syncFirebirdAliases();
  await audit(req, 'HA_STANDBY_PROMOTED', { entityType: 'cluster', entityId: lock.cluster || 'cluster', details: { lock, promoted } });
  return { ok: true, promoted, lock };
});

app.post('/api/users', { preHandler: requireAdmin }, async (req) => {
  const { name, email, password, role } = req.body || {};
  const user = await prisma.user.create({ data: { name, email: String(email).toLowerCase(), passwordHash: await hashPassword(password), role: role || 'TECNICO' } });
  await audit(req, 'USER_CREATED', { entityType: 'user', entityId: user.id });
  return { id: user.id, name: user.name, email: user.email, role: user.role };
});

app.get('/api/audit', { preHandler: requireAdmin }, async () => prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { user: true } }));

app.setErrorHandler((error, req, reply) => {
  req.log.error(error);
  reply.code(error.statusCode || 500).send({ error: error.message || 'Erro interno' });
});

await markStaleRunningBackupsFailed(null, 'backend-startup').catch(err => {
  app.log.warn({ err }, 'falha ao limpar backups RUNNING antigos na inicializacao');
});

await app.listen({ host: '0.0.0.0', port: 8080 });
