#!/usr/bin/env bash
# Instala o Firebird 5 em servidor sem Firebird, ou confere um Firebird 5 existente.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${TRONSOFTOS_APP_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
. "$SCRIPT_DIR/firebird-common.sh"
STORAGE_ROOT="${STORAGE_ROOT:-/opt/tronfire-storage}"
ASSETS="$APP_DIR/apps/tronfire/docker/firebird5"
PASSWORD="${FIREBIRD_PASSWORD:-masterkey}"
ROOT="$STORAGE_ROOT/firebird"

[ "$(id -u)" -eq 0 ] || { echo "Execute como root." >&2; exit 77; }
installed="$(firebird_installed_major)"
if [ "$installed" = 2 ]; then
  echo "Este servidor usa Firebird 2.5. Para trocar, use scripts/migrate-firebird25-to-5.sh" >&2
  exit 78
fi

for dir in data backups uploads templates standby restore-work quarantine logs scripts tmp; do
  mkdir -p "$ROOT/$dir"; chmod 0777 "$ROOT/$dir"
done
[ -e /firebird ] || ln -s "$ROOT" /firebird
fb5_ensure_icu

if [ -z "$installed" ]; then
  [ ! -e /opt/firebird ] || { echo "/opt/firebird ja existe, mas nao foi reconhecido. Nada foi alterado." >&2; exit 73; }
  fb5_fetch_package "$ASSETS/$FB5_PACKAGE_NAME"
  fb5_extract "$ASSETS/$FB5_PACKAGE_NAME" /opt/firebird
  fb5_configure /opt/firebird "$ROOT/tmp"
  fb5_set_sysdba /opt/firebird "$PASSWORD"
  ln -sfn /opt/firebird /usr/local/firebird
else
  echo "Firebird 5 ja instalado; configuracao e servico preservados."
fi

if ! fb5_env "$FB_HOME" "$FB_HOME/bin/gstat" -h "$ROOT/templates/template.fdb" 2>/dev/null | grep -q 'ODS version.*13'; then
  fb5_build_template "$FB_HOME" "$ASSETS/template.fbk.gz" "$ROOT/templates/template.fdb"
fi
for tool in gbak gfix gstat isql; do ln -sf "$FB_HOME/bin/$tool" "/usr/bin/$tool"; done
cat > /etc/sysctl.d/99-tronsoftos-firebird-core.conf <<'EOF'
kernel.core_pattern=/firebird/logs/core.firebird.%e.%p.%t
kernel.core_uses_pid=1
EOF
sysctl -q -p /etc/sysctl.d/99-tronsoftos-firebird-core.conf >/dev/null 2>&1 || true

if [ -z "$installed" ]; then
  fb5_write_service
  systemctl daemon-reload
fi
systemctl enable --now firebird.service
for _ in $(seq 1 15); do
  if printf 'select 1 from rdb$database;\n' | fb5_env "$FB_HOME" "$FB_HOME/bin/isql" -q -b -user SYSDBA -password "$PASSWORD" "localhost:$ROOT/templates/template.fdb" >/dev/null 2>&1; then
    echo "Firebird $(cat "$FB_HOME/TRONSOFTOS_VERSION" 2>/dev/null || echo 5) pronto em $FB_HOME"
    exit 0
  fi
  sleep 1
done
echo "Firebird 5 iniciado, mas o login SYSDBA falhou." >&2
exit 69
