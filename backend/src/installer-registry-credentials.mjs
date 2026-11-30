function credentialsFromEnv(env, source) {
  const registry = String(env.TRONSOFTOS_GHCR_REGISTRY || env.GHCR_REGISTRY || 'ghcr.io').trim();
  const username = String(env.TRONSOFTOS_GHCR_USER || env.GHCR_USER || '').trim();
  const token = String(env.TRONSOFTOS_GHCR_TOKEN || env.GHCR_TOKEN || '').trim();
  return registry && username && token ? { registry, username, token, source } : null;
}

export async function resolveInstallerRegistryCredentials({ candidates, exists, readEnv, download, offline = false, onDownloadError = () => {} }) {
  for (const file of candidates) {
    if (!exists(file)) continue;
    const credentials = credentialsFromEnv(readEnv(file), file);
    if (credentials) return credentials;
  }
  if (offline || !download) return null;
  try {
    const file = await download();
    return file && exists(file) ? credentialsFromEnv(readEnv(file), file) : null;
  } catch (error) {
    onDownloadError(error);
    throw error;
  }
}
