import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { googleDriveErrorDetails } from './google-drive-errors.mjs';

const units = ['tronsoftos-rclone-backup.service', 'tronsoftos-rclone-backup.timer'];
export const unitProperties = ['Id', 'ActiveState', 'Result', 'ExecMainExitTimestampMonotonic', 'ExecMainStartTimestampMonotonic'];

export function parseUnits(text) {
  return Object.fromEntries(String(text || '').split(/\n\s*\n/).map(block => Object.fromEntries(block.split('\n').filter(line => line.includes('=')).map(line => {
    const at = line.indexOf('=');
    return [line.slice(0, at), line.slice(at + 1).trim()];
  }))).filter(unit => unit.Id).map(unit => [unit.Id, unit]));
}

function tail(file, bytes = 64 * 1024) {
  let handle;
  try {
    handle = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(handle);
    const buffer = Buffer.alloc(Math.min(size, bytes));
    fs.readSync(handle, buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

// O registro do rclone nao tem fuso: usa o do servidor, o mesmo de quem gravou.
export function lastRcloneError(text, since) {
  const errors = String(text || '').split('\n').filter(line => {
    const match = /^(\d{4})\/(\d\d)\/(\d\d) (\d\d):(\d\d):(\d\d) (?:ERROR|CRITICAL|NOTICE: Failed)/.exec(line);
    if (!match) return false;
    const [, year, month, day, hour, minute, second] = match.map(Number);
    return new Date(year, month - 1, day, hour, minute, second).getTime() >= since - 1000;
  });
  // A linha final do rclone so repete a contagem; o motivo do Google e o que interessa.
  return errors.findLast(line => /googleapi|oauth2|invalid_grant|dial tcp/i.test(line)) || errors.at(-1) || null;
}

export async function driveUploadStatus({ run, logDir, now = Date.now(), uptimeSeconds = os.uptime() }) {
  let info;
  try {
    const out = await run('systemctl', ['show', ...units, `--property=${unitProperties.join(',')}`], { timeout: 5000 });
    info = parseUnits(out.stdout);
  } catch {
    return { ok: false, scheduled: null, running: null, lastRunAt: null, lastOk: null, error: null };
  }
  const [service, timer] = units.map(id => info[id]);
  const wall = value => Number(value) > 0 ? now - (uptimeSeconds * 1000 - Number(value) / 1000) : null;
  const finished = wall(service?.ExecMainExitTimestampMonotonic);
  const started = wall(service?.ExecMainStartTimestampMonotonic);
  const lastOk = finished ? service.Result === 'success' : null;
  const raw = lastOk === false ? ['upload.log', 'retention.log', 'trash-retention.log'].map(name => lastRcloneError(tail(path.join(logDir, name)), started || finished)).find(Boolean) : null;
  const details = raw ? googleDriveErrorDetails(raw) : null;
  return {
    ok: Boolean(service && timer),
    scheduled: timer ? timer.ActiveState === 'active' : null,
    running: service ? ['activating', 'active'].includes(service.ActiveState) : null,
    lastRunAt: finished ? new Date(finished).toISOString() : null,
    lastOk,
    error: details ? { code: details.code, message: details.message.slice(0, 500), activationUrl: details.activationUrl } : null
  };
}
