#!/usr/bin/env bash
# Escolhe o instalador: mantem a versao ja instalada; servidor novo recebe o Firebird 5.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SCRIPT_DIR/firebird-common.sh"
major="$(firebird_target_major)"
if [ "$major" = 5 ]; then exec bash "$SCRIPT_DIR/install-firebird5-host.sh"; fi
exec bash "$SCRIPT_DIR/install-firebird25-host.sh"
