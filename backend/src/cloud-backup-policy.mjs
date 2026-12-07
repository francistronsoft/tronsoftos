// Existing installations without an explicit policy retain the legacy defaults.
export function cloudBackupPolicy(settings = {}, env = {}, settingsExist = false) {
  const legacy = settingsExist || Boolean(String(env.RCLONE_REMOTE || '').trim());
  const fallbackDays = legacy ? 30 : 3;
  const value = Number(settings.remoteRetentionDays ?? (env.RCLONE_REMOTE_RETENTION_DAYS || fallbackDays));
  const remoteRetentionDays = Number.isFinite(value) && value > 0 ? Math.max(1, Math.min(365, Math.round(value))) : fallbackDays;
  const explicitCleanup = env.RCLONE_CLEANUP_BACKUP_TRASH;
  const cleanupBackupTrash = typeof settings.cleanupBackupTrash === 'boolean'
    ? settings.cleanupBackupTrash
    : explicitCleanup === 'true' ? true : explicitCleanup === 'false' ? false : !legacy;
  return { remoteRetentionDays, cleanupBackupTrash };
}
