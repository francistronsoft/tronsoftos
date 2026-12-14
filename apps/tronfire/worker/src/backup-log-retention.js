import { readdir, lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const backupLogName = /^backup_.+_\d{14}\.log$/;
const retentionMs = 30 * 24 * 60 * 60 * 1000;

export async function cleanupBackupLogs(directory, activePaths, now = Date.now()) {
  const entries = await readdir(directory, { withFileTypes: true });
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !backupLogName.test(entry.name)) continue;
    const file = join(directory, entry.name);
    if (activePaths.has(file)) continue;
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.mtimeMs >= now - retentionMs) continue;
      await unlink(file);
      removed++;
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('[worker] backup log retention error', file, error.message);
    }
  }
  return removed;
}
