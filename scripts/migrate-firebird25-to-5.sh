#!/usr/bin/env bash
# Migra os bancos de um servidor Firebird 2.5 para o Firebird 5.
#   --check     ensaio completo em copias, com o servidor em uso; nao troca nada
#   --apply     migracao real; para o Firebird enquanto os bancos sao convertidos
#   --rollback  volta para o 2.5 e para os bancos guardados antes da migracao
#               (o que foi lancado depois da migracao fica fora desses bancos)
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${TRONSOFTOS_APP_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
. "$SCRIPT_DIR/firebird-common.sh"
MODE="${1:-}"
STORAGE_ROOT="${STORAGE_ROOT:-/opt/tronfire-storage}"
ROOT="$STORAGE_ROOT/firebird"
DATA="$ROOT/data"
KEEP="$ROOT/pre-firebird5"
ASSETS="$APP_DIR/apps/tronfire/docker/firebird5"
SERVICE_FILE=/etc/systemd/system/firebird.service
STAMP="$(date +%Y%m%d%H%M%S)"

log() { echo "[firebird5] $(date +%T) $*"; }
die() { echo "[firebird5] ERRO: $*" >&2; exit 1; }
env_file_value() { [ -f "$1" ] && grep "^$2=" "$1" | tail -n1 | cut -d= -f2- | tr -d "\"'" || true; }

[ "$(id -u)" -eq 0 ] || die "execute como root"
case "$MODE" in --check|--apply|--rollback) ;; *) sed -n 2,7p "$0"; exit 64 ;; esac
exec 9>/run/tronsoftos-firebird5.lock
flock -n 9 || die "outra migracao esta em andamento"

PASSWORD="${FIREBIRD_PASSWORD:-$(env_file_value "$APP_DIR/apps/tronfire/.env" FIREBIRD_PASSWORD)}"
PASSWORD="${PASSWORD:-masterkey}"
export ISC_USER=SYSDBA ISC_PASSWORD="$PASSWORD"
CONTAINERS=(tronfire_worker tronfire_backend)

containers() {
  local action="$1" name
  command -v docker >/dev/null || return 0
  for name in "${CONTAINERS[@]}"; do
    docker inspect "$name" >/dev/null 2>&1 && docker "$action" "$name" >/dev/null || true
  done
}
server_processes() { pgrep -x 'fbguard|firebird|fb_smp_server|fb_inet_server|fbserver' >/dev/null; }
stop_server() {
  systemctl stop firebird.service
  for _ in $(seq 1 30); do server_processes || return 0; sleep 1; done
  echo "Firebird nao parou em 30 segundos" >&2; return 1
}
login_ok() {
  local home="$1" db="$2"
  for _ in $(seq 1 20); do
    printf 'select 1 from rdb$database;\n' | fb5_env "$home" "$home/bin/isql" -q -b "localhost:$db" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

restore_25() {
  local state="$1" real f
  real="$(cat "$state/home")"
  # So e preciso parar o servidor se arquivos ja foram trocados.
  if [ -d "$real-2.5.9" ] || [ -n "$(ls -A "$state/old")" ]; then
    systemctl stop firebird.service || true
    for _ in $(seq 1 30); do server_processes || break; sleep 1; done
    server_processes && { echo "Firebird ainda ativo; retorno interrompido" >&2; return 1; }
  fi
  if [ -d "$real-2.5.9" ]; then
    [ ! -e "$real" ] || mv "$real" "$real-5-$STAMP"
    mv "$real-2.5.9" "$real"
  fi
  mkdir -p "$state/fb5-data"
  for f in "$state"/old/*; do
    [ -e "$f" ] || continue
    [ ! -e "$DATA/$(basename "$f")" ] || mv "$DATA/$(basename "$f")" "$state/fb5-data/"
    mv "$f" "$DATA/"
  done
  [ ! -f "$state/template.fdb" ] || cp -p "$state/template.fdb" "$ROOT/templates/template.fdb"
  cp -p "$state/firebird.service" "$SERVICE_FILE"
  systemctl daemon-reload
  systemctl start firebird.service
  while read -r f; do [ -z "$f" ] || systemctl enable --now "$f"; done < "$state/timers"
  containers restart
  mv "$state/ACTIVE" "$state/ROLLED_BACK"
}

if [ "$MODE" = --rollback ]; then
  state="$(ls -d "$KEEP"/*/ 2>/dev/null | while read -r d; do [ -f "$d/ACTIVE" ] && echo "${d%/}"; done | tail -1 || true)"
  [ -n "$state" ] || die "nenhuma migracao ativa para desfazer"
  restore_25 "$state"
  login_ok "$FB_HOME" "$ROOT/templates/template.fdb" || die "2.5 restaurado, mas o login nao respondeu"
  log "Firebird 2.5 de volta. Os bancos do Firebird 5 ficaram em $state/fb5-data"
  exit 0
fi

# ---- conferencias
[ "$(firebird_installed_major)" = 2 ] || die "o servidor nao esta no Firebird 2.5"
[ "$(env_file_value /etc/tronsoftos/tronsoftos.env TRONSOFTOS_DEPLOYMENT_MODE)" != ha ] ||
  die "servidor com HA: principal e reserva precisam ser migrados juntos; este script ainda nao faz isso"
OLD_REAL="$(readlink -f "$FB_HOME")"
[ ! -e "$OLD_REAL-2.5.9" ] || die "$OLD_REAL-2.5.9 ja existe"
mapfile -t DBS < <(find "$DATA" -maxdepth 1 -type f -iname '*.fdb' | sort)
[ "${#DBS[@]}" -gt 0 ] || die "nenhum banco em $DATA"
while IFS= read -r path; do
  path="$(readlink -f "$path" 2>/dev/null || true)"
  [ -f "$path" ] || continue
  case "$path" in "$(readlink -f "$ROOT")"/*) ;; *) die "ha alias para banco fora de $DATA: $path" ;; esac
done < <(sed -nE 's/^[[:space:]]*[^#=]+=[[:space:]]*(.*[^[:space:]])[[:space:]]*$/\1/p' "$FB_HOME/aliases.conf" 2>/dev/null | grep -vi '/examples/')
total=0; for db in "${DBS[@]}"; do total=$((total + $(stat -c %s "$db"))); done
free=$(($(df -Pk "$ROOT" | awk 'NR==2 {print $4}') * 1024))
[ "$free" -gt $((total * 5 / 2)) ] || die "espaco insuficiente: livres $((free/1048576)) MB, necessarios $((total*5/2/1048576)) MB"
[ -f "$SERVICE_FILE" ] || die "$SERVICE_FILE nao encontrado"
fb5_ensure_icu
fb5_fetch_package "$ASSETS/$FB5_PACKAGE_NAME"

WORK="$KEEP/work-$STAMP"
mkdir -p "$WORK"; chmod 700 "$KEEP" "$WORK"
clean_work() { rm -rf "${WORK:?}"; }
trap clean_work EXIT
NEW="$WORK/firebird"
fb5_extract "$ASSETS/$FB5_PACKAGE_NAME" "$NEW"
fb5_configure "$NEW" "$ROOT/tmp"
fb5_set_sysdba "$NEW" "$PASSWORD"
# A senha de outros usuarios do 2.5 nao e recuperavel: avisar antes da troca.
users="$(printf 'display\nquit\n' | fb5_env "$FB_HOME" "$FB_HOME/bin/gsec" -user SYSDBA -password "$PASSWORD" 2>/dev/null | sed 's/GSEC>//g' | awk 'seen && NF {print $1} /^-+/ {seen=1}' | grep -vix sysdba || true)"
[ -z "$users" ] || log "ATENCAO: usuarios alem do SYSDBA, que precisarao ser recriados: $(echo $users)"

counts() { # home conexao
  local home="$1" db="$2" sql="$WORK/counts.sql"
  printf "set heading off;\nselect 'select ''' || trim(rdb\$relation_name) || '|'' || count(*) from \"' || trim(rdb\$relation_name) || '\";' from rdb\$relations where coalesce(rdb\$system_flag,0)=0 and rdb\$view_blr is null order by rdb\$relation_name;\n" |
    fb5_env "$home" "$home/bin/isql" -q -b "$db" | grep '^select' > "$sql"
  { echo 'set heading off;'; cat "$sql"; } | fb5_env "$home" "$home/bin/isql" -q -b "$db" | sed 's/[[:space:]]*$//' | grep '|' | sort
}

convert() { # origem destino nome
  local src="$1" dst="$2" name="$3" fbk="$WORK/$3.fbk" t0 t1 t2 t3
  t0=$(date +%s)
  fb5_env "$FB_HOME" "$FB_HOME/bin/gbak" -b -g "$src" "$fbk" || return 1
  t1=$(date +%s)
  fb5_env "$NEW" "$NEW/bin/gbak" -c ${FIREBIRD5_GBAK_RESTORE_OPTIONS:-} -v "$fbk" "$dst" > "$WORK/$name.restore.log" 2>&1 ||
    { grep -iE 'error|warning' "$WORK/$name.restore.log" | head -20 >&2; return 1; }
  t2=$(date +%s)
  rm -f "${WORK:?}/${name:?}.fbk"
  fb5_replace_udfs "$NEW" "$dst" || return 1
  fb5_env "$NEW" "$NEW/bin/gfix" -v -full "$dst" > "$WORK/$name.validate.log" 2>&1 && [ ! -s "$WORK/$name.validate.log" ] ||
    { cat "$WORK/$name.validate.log" >&2; return 1; }
  if printf "set heading off;\nselect 'UDF pendente: ' || trim(rdb\$function_name) from rdb\$functions where rdb\$module_name is not null and coalesce(rdb\$system_flag,0)=0;\n" |
    fb5_env "$NEW" "$NEW/bin/isql" -q -b "$dst" | grep 'UDF pendente'; then
    echo "funcoes externas sem substituto em $name" >&2; return 1
  fi
  t3=$(date +%s)
  log "$name: backup $((t1-t0))s, restauracao $((t2-t1))s, validacao $((t3-t2))s"
}

if [ "$MODE" = --check ]; then
  for db in "${DBS[@]}"; do
    start=$(date +%s); name="$(basename "$db")"
    log "ensaio de $name ($(($(stat -c %s "$db")/1048576)) MB)"
    convert "localhost:$db" "$WORK/$name" "$name" || die "o ensaio de $name falhou; nada foi alterado"
    tables=$(counts "$NEW" "$WORK/$name" | wc -l)
    log "$name convertido em $(($(date +%s)-start))s, $tables tabelas, $(($(stat -c %s "$WORK/$name")/1048576)) MB"
    rm -f "${WORK:?}/${name:?}"
  done
  log "ensaio concluido; o Firebird 2.5 continua em uso e nada foi trocado"
  exit 0
fi

# ---- migracao
if command -v docker >/dev/null && docker inspect tronfire_postgres >/dev/null 2>&1; then
  running="$(docker exec tronfire_postgres psql -U tronfire -d tronfire -Atc "SELECT count(*) FROM \"BackupJob\" WHERE status='RUNNING'" 2>/dev/null || echo '?')"
  [ "$running" = 0 ] || die "backup em andamento (ou estado desconhecido: $running); tente depois"
fi
STATE="$KEEP/$STAMP"
mkdir -p "$STATE/old" "$STATE/new"; chmod 700 "$STATE"
echo "$OLD_REAL" > "$STATE/home"
cp -p "$SERVICE_FILE" "$STATE/firebird.service"
[ ! -f "$ROOT/templates/template.fdb" ] || cp -p "$ROOT/templates/template.fdb" "$STATE/template.fdb"
# A manutencao noturna instalada nos clientes conhece so o fb_smp_server.
systemctl list-units --type=timer --state=active --no-legend --plain '*firebird-nightly*' 2>/dev/null | awk '{print $1}' > "$STATE/timers" || true

undo() {
  local rc=$?
  trap - ERR INT TERM EXIT
  set +e
  [ "$rc" -ne 0 ] || rc=1
  log "falha; voltando ao Firebird 2.5"
  rm -rf "${STATE:?}/new"
  if restore_25 "$STATE"; then log "Firebird 2.5 e bancos originais de volta"; else log "RETORNO INCOMPLETO: arquivos em $STATE"; fi
  clean_work
  exit "$rc"
}
touch "$STATE/ACTIVE"
trap undo ERR INT TERM EXIT
while read -r timer; do [ -z "$timer" ] || { systemctl disable --now "$timer"; log "agendamento $timer desligado: precisa ser adaptado ao Firebird 5"; }; done < "$STATE/timers"
containers stop
stop_server
log "Firebird 2.5 parado; convertendo ${#DBS[@]} banco(s)"
for db in "${DBS[@]}"; do
  name="$(basename "$db")"
  convert "$db" "$STATE/new/$name" "$name"
  counts "$FB_HOME" "$db" > "$WORK/$name.25"
  counts "$NEW" "$STATE/new/$name" > "$WORK/$name.5"
  [ -s "$WORK/$name.25" ]
  cmp "$WORK/$name.25" "$WORK/$name.5"
  chown --reference="$db" "$STATE/new/$name"; chmod --reference="$db" "$STATE/new/$name"
  log "$name convertido; $(wc -l < "$WORK/$name.5") tabelas com o mesmo numero de registros"
done
for db in "${DBS[@]}"; do mv "$db" "$STATE/old/"; mv "$STATE/new/$(basename "$db")" "$db"; done
{ echo; grep -vE '/examples/|\$\(' "$OLD_REAL/aliases.conf" || true; } >> "$NEW/databases.conf"
mv "$OLD_REAL" "$OLD_REAL-2.5.9"
mv "$NEW" "$OLD_REAL"
[ -x "$FB_HOME/bin/firebird" ]
fb5_build_template "$FB_HOME" "$ASSETS/template.fbk.gz" "$ROOT/templates/template.fdb"
fb5_write_service
systemctl daemon-reload
systemctl enable --now firebird.service
for db in "${DBS[@]}"; do login_ok "$FB_HOME" "$db"; done
containers start
trap - ERR INT TERM EXIT
rmdir "$STATE/new"
clean_work
log "Firebird $FB5_VERSION em uso. Bancos 2.5 guardados em $STATE/old"
