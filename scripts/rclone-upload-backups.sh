#!/usr/bin/env bash
set -euo pipefail

RCLONE_BIN="${RCLONE_BIN:-/usr/bin/rclone}"
RCLONE_CONFIG="${RCLONE_CONFIG:-/opt/tronsoftos/config/rclone/rclone.conf}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"
RCLONE_BACKUP_PATH="${RCLONE_BACKUP_PATH:-tronsoftos/backups}"
RCLONE_BIND="${RCLONE_BIND:-0.0.0.0}"
RCLONE_REMOTE_RETENTION_DAYS="${RCLONE_REMOTE_RETENTION_DAYS:-}"
RCLONE_CLEANUP_BACKUP_TRASH="${RCLONE_CLEANUP_BACKUP_TRASH:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FIREBIRD_BACKUP_DIR="${FIREBIRD_BACKUP_DIR:-/opt/tronfire-storage/firebird/backups}"
NODE_ROLE="${TRONFIRE_NODE_ROLE:-${TRONSOFTOS_NODE_ROLE:-primary}}"
UPLOAD_ONLY_ROLE="${RCLONE_UPLOAD_ONLY_ROLE:-primary}"
LOG_DIR="${TRONSOFTOS_LOG_DIR:-/opt/tronsoftos/logs}/rclone"
RCLONE_SETTINGS="${TRONSOFTOS_RCLONE_SETTINGS:-${TRONSOFTOS_STATE_DIR:-/opt/tronsoftos/state}/rclone-settings.json}"
RCLONE_CONFIG_OWNER="${RCLONE_CONFIG_OWNER:-tronsoftos:tronsoftos}"

fix_rclone_config_permissions() {
  [ "$(id -u)" = "0" ] || return 0
  [ -n "${RCLONE_CONFIG:-}" ] || return 0
  [ -f "$RCLONE_CONFIG" ] || return 0
  case "$RCLONE_CONFIG" in
    /opt/tronsoftos/config/rclone/*)
      chown "$RCLONE_CONFIG_OWNER" "$RCLONE_CONFIG" 2>/dev/null || true
      chmod 600 "$RCLONE_CONFIG" 2>/dev/null || true
      ;;
  esac
}

if command -v node >/dev/null 2>&1; then
  policy_values="$(RCLONE_REMOTE="$RCLONE_REMOTE" RCLONE_REMOTE_RETENTION_DAYS="$RCLONE_REMOTE_RETENTION_DAYS" RCLONE_CLEANUP_BACKUP_TRASH="$RCLONE_CLEANUP_BACKUP_TRASH" node - "$RCLONE_SETTINGS" "$SCRIPT_DIR/../backend/src/cloud-backup-policy.mjs" <<'NODE'
const fs = require('fs');
const { cloudBackupPolicy } = require(process.argv[3]);
const exists = fs.existsSync(process.argv[2]);
const settings = exists ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : {};
const policy = cloudBackupPolicy(settings, process.env, exists);
const q = value => `'${String(value ?? '').replace(/'/g, `'\\''`)}'`;
if (exists && settings.enabled !== true) console.log('RCLONE_DISABLED=true');
console.log('RCLONE_REMOTE_RETENTION_DAYS=' + policy.remoteRetentionDays);
console.log('RCLONE_CLEANUP_BACKUP_TRASH=' + policy.cleanupBackupTrash);
for (const [env, key] of [
  ['RCLONE_BIN', 'bin'],
  ['RCLONE_CONFIG', 'config'],
  ['RCLONE_REMOTE', 'remote'],
  ['RCLONE_BACKUP_PATH', 'path'],
  ['RCLONE_BIND', 'bind'],
  ['UPLOAD_ONLY_ROLE', 'uploadOnlyRole']
]) {
  if (settings[key]) console.log(`${env}=${q(settings[key])}`);
}
NODE
)" || { echo "Falha ao ler a politica de backups; nenhuma limpeza executada." >&2; exit 65; }
  eval "$policy_values"
else
  RCLONE_REMOTE_RETENTION_DAYS="${RCLONE_REMOTE_RETENTION_DAYS:-30}"
  RCLONE_CLEANUP_BACKUP_TRASH="${RCLONE_CLEANUP_BACKUP_TRASH:-false}"
fi

if [ "${RCLONE_DISABLED:-false}" = "true" ]; then
  echo "rclone upload ignorado: configuracao desabilitada"
  exit 0
fi

if [ "$UPLOAD_ONLY_ROLE" != "any" ] && [ "$NODE_ROLE" != "$UPLOAD_ONLY_ROLE" ]; then
  echo "rclone upload ignorado: role atual $NODE_ROLE, role exigido $UPLOAD_ONLY_ROLE"
  exit 0
fi

if [ -z "${RCLONE_REMOTE:-}" ]; then
  echo "rclone upload ignorado: remote nao configurado"
  exit 0
fi

# A cleanup must never operate at Drive root or traverse outside the backup path.
while [[ "$RCLONE_BACKUP_PATH" = /* ]]; do RCLONE_BACKUP_PATH="${RCLONE_BACKUP_PATH#/}"; done
while [[ "$RCLONE_BACKUP_PATH" = */ ]]; do RCLONE_BACKUP_PATH="${RCLONE_BACKUP_PATH%/}"; done
case "/$RCLONE_BACKUP_PATH/" in
  //|*/../*|*/./*)
    echo "Pasta de backups invalida; limpeza e upload cancelados." >&2
    exit 64
    ;;
esac

mkdir -p "$LOG_DIR"
# O rclone so acrescenta linhas: guarda no maximo o registro atual e um anterior.
for log in upload retention trash-retention; do
  if [ "$(stat -c %s "$LOG_DIR/$log.log" 2>/dev/null || echo 0)" -gt 20971520 ]; then
    mv -f -- "$LOG_DIR/$log.log" "$LOG_DIR/$log.log.1"
  fi
  # O rclone roda como root; o painel precisa ler o registro para explicar a falha.
  [ -e "$LOG_DIR/$log.log" ] || (umask 027; : > "$LOG_DIR/$log.log")
  chown -h --reference="$LOG_DIR" "$LOG_DIR/$log.log" 2>/dev/null || true
done
fix_rclone_config_permissions
case "${RCLONE_REMOTE_RETENTION_DAYS:-3}" in
  ''|*[!0-9]*) RCLONE_REMOTE_RETENTION_DAYS=3 ;;
esac

cleanup_backup_trash() (
  local target="${RCLONE_REMOTE}:${RCLONE_BACKUP_PATH}"
  local candidates
  candidates="$(mktemp)" || return 1
  trap 'rm -f -- "$candidates"' EXIT
  local -a drive_args=(--bind "$RCLONE_BIND" --config "$RCLONE_CONFIG"
    --drive-trashed-only --drive-skip-shortcuts
    --log-file "$LOG_DIR/trash-retention.log" --log-level INFO)

  # Older rclone versions can miss trashed files when delete applies age filters.
  "$RCLONE_BIN" lsjson "$target" --recursive --files-only "${drive_args[@]}" |
    node -e '
const fs = require("node:fs");
const cutoff = Date.now() - Number(process.argv[1]) * 86400000;
const entries = JSON.parse(fs.readFileSync(0, "utf8"));
if (!Array.isArray(entries)) throw new Error("Invalid Drive trash listing");
const listed = new Set();
const ambiguous = new Set();
for (const { Path: file } of entries) {
  if (listed.has(file)) ambiguous.add(file);
  listed.add(file);
}
for (const { Path: file, ModTime: modified } of entries) {
  if (ambiguous.has(file)) continue;
  if (typeof file !== "string" || /[\r\n]/.test(file) ||
      file.split("/").some(part => !part || part === "." || part === "..")) continue;
  if (!/\.(?:gbk(?:\.gz)?|fbk(?:\.gz)?|manifest\.json)$/.test(file)) continue;
  if (Date.parse(modified) < cutoff) console.log(file);
}
' "$RCLONE_REMOTE_RETENTION_DAYS" >"$candidates" || return 1

  [ -s "$candidates" ] || return 0
  "$RCLONE_BIN" delete "$target" "${drive_args[@]}" \
    --drive-use-trash=false --files-from-raw "$candidates"
)

trash_cleanup_failed=false
if [ "${RCLONE_REMOTE_RETENTION_DAYS:-0}" -gt 0 ]; then
  "$RCLONE_BIN" mkdir "${RCLONE_REMOTE}:${RCLONE_BACKUP_PATH}" \
    --bind "$RCLONE_BIND" \
    --config "$RCLONE_CONFIG"

  if [ "$RCLONE_CLEANUP_BACKUP_TRASH" = true ] && ! cleanup_backup_trash; then
    echo "Falha ao limpar backups vencidos na lixeira do Drive; o envio continuara." >&2
    trash_cleanup_failed=true
  fi

  "$RCLONE_BIN" delete "${RCLONE_REMOTE}:${RCLONE_BACKUP_PATH}" \
    --bind "$RCLONE_BIND" \
    --config "$RCLONE_CONFIG" \
    --min-age "${RCLONE_REMOTE_RETENTION_DAYS}d" \
    --filter "+ *.gbk" \
    --filter "+ *.fbk" \
    --filter "+ *.gbk.gz" \
    --filter "+ *.fbk.gz" \
    --filter "+ *.manifest.json" \
    --filter "- *" \
    --drive-use-trash=false \
    --drive-skip-shortcuts \
    --log-file "$LOG_DIR/retention.log" \
    --log-level INFO
fi

# The manifest is written only after gbak, compression and checksum complete.
# Select completed pairs before copying; raw files without a manifest may still be growing.
upload_list="$(mktemp)"
trap 'rm -f -- "$upload_list"' EXIT
node - "$FIREBIRD_BACKUP_DIR" "$RCLONE_REMOTE_RETENTION_DAYS" >"$upload_list" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2];
const days = Number(process.argv[3]);
const cutoff = days > 0 ? Date.now() - days * 86400000 : -Infinity;
function visit(folder) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) { visit(file); continue; }
    if (!entry.isFile() || !/\.(?:gbk|fbk)(?:\.gz)?\.manifest\.json$/.test(entry.name)) continue;
    const backup = file.slice(0, -'.manifest.json'.length);
    const relative = path.relative(root, backup);
    if (/[\r\n]/.test(relative)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (path.basename(manifest.backupPath || '') !== path.basename(backup) ||
          !/^[a-f0-9]{64}$/i.test(manifest.backupSha256 || '') ||
          !Number.isFinite(Date.parse(manifest.backupFinishedAt))) continue;
      const stat = fs.lstatSync(backup);
      if (!stat.isFile() || stat.size === 0 || stat.mtimeMs < cutoff) continue;
      console.log(relative);
      console.log(relative + '.manifest.json');
    } catch (error) {
      if (error.code && error.code !== 'ENOENT') throw error;
      // A manifest being written or a pair concurrently removed is retried next cycle.
    }
  }
}
if (fs.existsSync(root)) visit(root);
NODE

if [ -s "$upload_list" ]; then
"$RCLONE_BIN" copy "$FIREBIRD_BACKUP_DIR" "${RCLONE_REMOTE}:${RCLONE_BACKUP_PATH}" \
  --bind "$RCLONE_BIND" \
  --config "$RCLONE_CONFIG" \
  --files-from-raw "$upload_list" \
  --log-file "$LOG_DIR/upload.log" \
  --log-level INFO
fi

fix_rclone_config_permissions

if [ "$trash_cleanup_failed" = true ]; then exit 1; fi
