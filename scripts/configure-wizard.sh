#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SCRIPT_DIR/network-dns.sh"
DEFAULT_APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DIR="${TRONSOFTOS_APP_DIR:-$DEFAULT_APP_DIR}"
ENV_DIR="/etc/tronsoftos"
TRONSOFTOS_ENV="$ENV_DIR/tronsoftos.env"
TRONFIRE_ENV="$APP_DIR/apps/tronfire/.env"
TRONCOMANDA_ENV="$APP_DIR/apps/troncomanda/.env"
MANAGED_APPS="$APP_DIR/config/managed-apps.json"
CLUSTER_SECRETS="$APP_DIR/state/cluster-secrets.env"
NODE_IDENTITY="$APP_DIR/state/node-identity.json"
SSH_PUBLIC_KEY_PATH="$APP_DIR/state/ssh/id_ed25519.pub"
TRONSOFTOS_INSTALLER_SECRETS_URL="${TRONSOFTOS_INSTALLER_SECRETS_URL:-https://tronsoft.bitrix24.com.br/file/MhJuIFtuaVf1PtvmtsfS}"

installer_secret_key_allowed() {
  case "$1" in
    TRONSOFTOS_GHCR_REGISTRY|TRONSOFTOS_GHCR_USER|TRONSOFTOS_GHCR_TOKEN|TRONSOFTOS_GHCR_TOKEN_ENC|TRONSOFTOS_GHCR_TOKEN_KEY|TRONSOFTOS_INSTALLER_SECRETS_URL|INSTALLER_SECRETS_URL|TRONCOMANDA_CREDENTIALS_URL) return 0 ;;
    GHCR_REGISTRY|GHCR_USER|GHCR_TOKEN|GHCR_TOKEN_ENC|GHCR_TOKEN_KEY) return 0 ;;
    *) return 1 ;;
  esac
}

load_installer_secret_file() {
  local secrets_file="$1"
  [ -f "$secrets_file" ] || return 0

  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ''|\#*) continue ;;
      export\ *) line="${line#export }" ;;
    esac
    key="${line%%=*}"
    value="${line#*=}"
    [ "$key" != "$line" ] || continue
    installer_secret_key_allowed "$key" || continue
    case "$value" in
      \"*\") value="${value#\"}"; value="${value%\"}" ;;
      \'*\') value="${value#\'}"; value="${value%\'}" ;;
    esac
    printf -v "$key" '%s' "$value"
    export "$key"
  done < "$secrets_file"
}

download_installer_secrets() {
  if [ "${TRONSOFTOS_OFFLINE:-false}" = true ]; then
    echo "Instalacao offline: credenciais de registro serao configuradas posteriormente."
    return 0
  fi
  if [ -n "${TRONSOFTOS_GHCR_USER:-${GHCR_USER:-}}" ] && {
    [ -n "${TRONSOFTOS_GHCR_TOKEN:-${GHCR_TOKEN:-}}" ] || {
      [ -n "${TRONSOFTOS_GHCR_TOKEN_ENC:-${GHCR_TOKEN_ENC:-}}" ] &&
      [ -n "${TRONSOFTOS_GHCR_TOKEN_KEY:-${GHCR_TOKEN_KEY:-}}" ];
    }
  }; then
    echo "Usando credenciais privadas locais da instalacao."
    return 0
  fi
  local url="${TRONSOFTOS_INSTALLER_SECRETS_URL:-${INSTALLER_SECRETS_URL:-${TRONCOMANDA_CREDENTIALS_URL:-}}}"
  [ -n "$url" ] || return 0

  local dest="$APP_DIR/state/installer-secrets.env"
  local cookie_jar
  cookie_jar="$(mktemp)"
  mkdir -p "$APP_DIR/state"
  chmod 700 "$APP_DIR/state"
  echo "Baixando credenciais privadas da instalacao..."
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --retry-delay 2 -c "$cookie_jar" -b "$cookie_jar" -o "$dest.tmp" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$dest.tmp" "$url"
  else
    echo "Aviso: curl/wget indisponivel; nao foi possivel baixar credenciais privadas." >&2
    rm -f "$cookie_jar"
    return 0
  fi
  if ! grep -Eq '^(TRONSOFTOS_GHCR_|GHCR_)' "$dest.tmp" && grep -q '/download?token=' "$dest.tmp"; then
    local href base_url
    href="$(grep -o 'href="[^"]*/download?token=[^"]*"' "$dest.tmp" | head -n1 | sed 's/^href="//;s/"$//')"
    base_url="$(printf '%s' "$url" | sed -E 's#^(https?://[^/]+).*$#\1#')"
    if [ -n "$href" ] && command -v curl >/dev/null 2>&1; then
      case "$href" in
        http*) curl -fsSL --retry 3 --retry-delay 2 -c "$cookie_jar" -b "$cookie_jar" -o "$dest.tmp" "$href" ;;
        /*) curl -fsSL --retry 3 --retry-delay 2 -c "$cookie_jar" -b "$cookie_jar" -o "$dest.tmp" "$base_url$href" ;;
      esac
    fi
  fi
  rm -f "$cookie_jar"
  if ! grep -Eq '^(TRONSOFTOS_GHCR_|GHCR_)' "$dest.tmp"; then
    echo "Aviso: credenciais privadas baixadas nao parecem estar em formato .env. Verifique o link do Bitrix." >&2
    rm -f "$dest.tmp"
    return 0
  fi
  mv "$dest.tmp" "$dest"
  chmod 600 "$dest"
  load_installer_secret_file "$dest"
}

decrypt_installer_secret() {
  local encrypted="$1"
  local key="$2"
  if [ -z "$encrypted" ] || [ -z "$key" ]; then
    return 1
  fi
  SECRET_ENC="$encrypted" SECRET_KEY="$key" node -e '
const crypto = require("crypto");
const payload = JSON.parse(Buffer.from(process.env.SECRET_ENC, "base64").toString("utf8"));
const key = crypto.createHash("sha256").update(process.env.SECRET_KEY).digest();
const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(payload.iv, "base64"));
decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
process.stdout.write(Buffer.concat([decipher.update(Buffer.from(payload.data, "base64")), decipher.final()]).toString("utf8"));
'
}

if [ "$(id -u)" -ne 0 ]; then
  echo "Execute como root: sudo scripts/configure-wizard.sh" >&2
  exit 77
fi

for secrets_file in "$APP_DIR/config/installer-secrets.env" "$ENV_DIR/installer-secrets.env" "$APP_DIR/state/installer-secrets.env"; do
  load_installer_secret_file "$secrets_file"
done
download_installer_secrets

ask() {
  local label="$1"
  local default="${2:-}"
  local value
  if [ -n "$default" ]; then
    read -r -p "$label [$default]: " value
    echo "${value:-$default}"
  else
    read -r -p "$label: " value
    echo "$value"
  fi
}

ask_secret() {
  local label="$1"
  local value
  read -r -s -p "$label (ENTER para gerar): " value
  echo >&2
  if [ -n "$value" ]; then
    echo "$value"
  else
    openssl rand -base64 32 | tr -d '\n'
  fi
}

env_value() {
  local file="$1"
  local key="$2"
  local line=""
  [ -f "$file" ] || return 0
  line="$(grep "^$key=" "$file" | tail -n1 || true)"
  [ -n "$line" ] || return 0
  printf '%s\n' "${line#*=}"
}

running_service_env_value() {
  local key="$1"
  local pid=""
  local line=""
  pid="$(systemctl show -p MainPID --value tronsoftos 2>/dev/null || true)"
  [ -n "$pid" ] && [ "$pid" != "0" ] && [ -r "/proc/$pid/environ" ] || return 0
  line="$(tr '\0' '\n' < "/proc/$pid/environ" | grep "^$key=" | tail -n1 || true)"
  [ -n "$line" ] || return 0
  printf '%s\n' "${line#*=}"
}

existing_secret_value() {
  local key="$1"
  local value=""
  value="$(env_value "$TRONSOFTOS_ENV" "$key")"
  value="${value:-$(running_service_env_value "$key")}"
  value="${value:-$(env_value "$TRONFIRE_ENV" "$key")}"
  value="${value:-$(env_value "$CLUSTER_SECRETS" "$key")}"
  printf '%s' "$value"
}

yes_no() {
  local label="$1"
  local default="${2:-n}"
  local value
  read -r -p "$label [${default}]: " value
  value="${value:-$default}"
  case "$value" in
    s|S|sim|SIM|y|Y|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

choose_node_role() {
  local value
  while true; do
    echo "Papel deste no:" >&2
    echo "  1) primary" >&2
    echo "  2) standby" >&2
    echo "  3) recovery" >&2
    printf "Escolha [1]: " >&2
    read -r value
    value="${value:-1}"
    case "$value" in
      1|primary) echo "primary"; return 0 ;;
      2|standby) echo "standby"; return 0 ;;
      3|recovery) echo "recovery"; return 0 ;;
      *) echo "Opcao invalida. Digite 1, 2 ou 3." >&2 ;;
    esac
  done
}

command_exists() {
  command -v "$1" >/dev/null 2>&1
}

new_uuid() {
  if command_exists uuidgen; then
    uuidgen | tr '[:upper:]' '[:lower:]'
  else
    openssl rand -hex 16 | sed 's/^\(........\)\(....\)\(....\)\(....\)\(............\)$/\1-\2-\3-\4-\5/'
  fi
}

detect_default_iface() {
  { ip route get 1.1.1.1 2>/dev/null || true; } | awk '{for (i=1;i<=NF;i++) if ($i=="dev") {print $(i+1); exit}}'
}

detect_secondary_iface() {
  local primary_iface="$1"
  local iface
  for iface_path in /sys/class/net/*; do
    iface="$(basename "$iface_path")"
    [ "$iface" != "lo" ] || continue
    [ "$iface" != "$primary_iface" ] || continue
    [ -e "$iface_path/device" ] || continue
    echo "$iface"
    return 0
  done
  return 1
}

detect_default_ipv4_cidr() {
  local iface="$1"
  if [ -n "$iface" ]; then
    ip -o -4 addr show dev "$iface" scope global 2>/dev/null | awk '{print $4; exit}'
  fi
}

detect_default_gateway() {
  ip route show default 2>/dev/null | awk '{print $3; exit}'
}

detect_dns_servers() {
  awk '/^nameserver / {print $2}' /etc/resolv.conf 2>/dev/null | paste -sd' ' -
}

ipv4_without_cidr() {
  echo "${1%%/*}"
}

same_ipv4_prefix_hint() {
  local cidr="$1"
  local ip="${cidr%%/*}"
  local prefix="${cidr#*/}"
  if [ "$ip" != "$cidr" ] && [ "$prefix" = "24" ]; then
    echo "${ip%.*}.X/$prefix"
  else
    echo "mesma sub-rede/VLAN do IP fixo dos servidores"
  fi
}

disable_iface_dhcp_sources() {
  local iface="$1"
  local file tmp backup

  for file in /etc/network/interfaces /etc/network/interfaces.d/*; do
    [ -f "$file" ] || continue
    tmp="$(mktemp)"
    awk -v iface="$iface" '
      $1 == "iface" && $2 == iface && $3 == "inet" && $4 == "dhcp" {
        print "iface " iface " inet manual"
        next
      }
      { print }
    ' "$file" > "$tmp"
    if ! cmp -s "$file" "$tmp"; then
      backup="$file.tronsoftos-bak-$(date +%Y%m%d%H%M%S)"
      cp -a "$file" "$backup"
      install -m 0644 "$tmp" "$file"
    fi
    rm -f "$tmp"
  done

  if command_exists dhcpcd || [ -f /etc/dhcpcd.conf ]; then
    touch /etc/dhcpcd.conf
    if ! awk -v iface="$iface" '$1 == "denyinterfaces" { for (i = 2; i <= NF; i++) if ($i == iface) found = 1 } END { exit found ? 0 : 1 }' /etc/dhcpcd.conf; then
      {
        echo
        echo "# Managed by TronSoftOS: static IP is handled by systemd-networkd."
        echo "denyinterfaces $iface"
      } >> /etc/dhcpcd.conf
    fi
  fi
}

remove_dynamic_ipv4_addresses() {
  local iface="$1"
  local keep_cidr="$2"
  local keep_vip_cidr=""
  local cidr

  if [ -f /etc/tronsoftos/tronsoftos.env ]; then
    keep_vip_cidr="$(grep '^HA_VIP_CIDR=' /etc/tronsoftos/tronsoftos.env | tail -n1 | cut -d= -f2- || true)"
  fi

  ip -4 -o addr show dev "$iface" scope global 2>/dev/null \
    | awk -v keep="$keep_cidr" -v keep_vip="$keep_vip_cidr" '$4 != keep && (keep_vip == "" || $4 != keep_vip) { print $4 }' \
    | while read -r cidr; do
        [ -n "$cidr" ] && ip addr del "$cidr" dev "$iface" 2>/dev/null || true
      done
}

stop_iface_dhcp_client() {
  local iface="$1"

  if command_exists timeout && command_exists dhcpcd; then
    timeout 5s dhcpcd -k "$iface" >/dev/null 2>&1 || true
    timeout 5s dhcpcd -x "$iface" >/dev/null 2>&1 || true
  elif command_exists dhcpcd; then
    dhcpcd -k "$iface" >/dev/null 2>&1 || true
    dhcpcd -x "$iface" >/dev/null 2>&1 || true
  fi

  pkill -TERM -f "dhcpcd: .*${iface}" >/dev/null 2>&1 || true
  sleep 1
  pkill -KILL -f "dhcpcd: .*${iface}" >/dev/null 2>&1 || true
}

configure_static_ip() {
  local iface="$1"
  local address_cidr="$2"
  local gateway="$3"
  local dns="$4"
  local apply_now="$5"

  if command_exists nmcli; then
    local connection
    connection="$(nmcli -t -f NAME,DEVICE connection show | awk -F: -v dev="$iface" '$2==dev {print $1; exit}')"
    if [ -z "$connection" ]; then
      connection="tronsoftos-$iface"
      nmcli connection add type ethernet ifname "$iface" con-name "$connection"
    fi

    nmcli connection modify "$connection" \
      connection.interface-name "$iface" \
      ipv4.addresses "$address_cidr" \
      ipv4.method manual \
      connection.autoconnect yes
    if [ -n "$gateway" ]; then
      nmcli connection modify "$connection" ipv4.gateway "$gateway"
    else
      nmcli connection modify "$connection" ipv4.gateway ""
    fi
    if [ -n "$dns" ]; then
      nmcli connection modify "$connection" ipv4.ignore-auto-dns yes ipv4.dns "$(dns_family "$dns" 4)" ipv6.ignore-auto-dns yes ipv6.dns "$(dns_family "$dns" 6)"
    else
      nmcli connection modify "$connection" ipv4.ignore-auto-dns yes ipv4.dns "" ipv6.ignore-auto-dns yes ipv6.dns ""
    fi
    local persisted_dns
    persisted_dns="$(nmcli -e no -g ipv4.dns,ipv6.dns connection show "$connection" | sed 's/--//g')"
    persisted_dns="$(normalize_dns "$persisted_dns")" || return 1
    same_dns "$dns" "$persisted_dns" || { echo "Falha ao confirmar os DNS persistidos no NetworkManager." >&2; return 1; }
    echo "DNS persistido no NetworkManager: ${persisted_dns:-nenhum}"

    echo "IP fixo gravado no NetworkManager: conexao '$connection'."
    if [ "$apply_now" = "true" ]; then
      echo "Aplicando conexao agora. Se estiver via SSH, a sessao pode cair se o IP mudar."
      nmcli connection up "$connection"
    else
      echo "A configuracao sera aplicada ao reconectar a interface ou reiniciar o servidor."
    fi
    echo "DNS ativo na interface: $(nmcli -e no -g IP4.DNS,IP6.DNS device show "$iface" 2>/dev/null | paste -sd' ' -)"
    return 0
  fi

  if systemctl list-unit-files systemd-networkd.service >/dev/null 2>&1; then
    local network_file="/etc/systemd/network/10-tronsoftos-$iface.network"
    disable_iface_dhcp_sources "$iface"
    {
      echo "[Match]"
      echo "Name=$iface"
      echo
      if [ -z "$gateway" ]; then
        echo "[Link]"
        echo "RequiredForOnline=no"
        echo
      fi
      echo "[Network]"
      echo "DHCP=no"
      echo "Address=$address_cidr"
      if [ -n "$gateway" ]; then
        echo "Gateway=$gateway"
      fi
      for dns_server in $dns; do
        [ -n "$dns_server" ] && echo "DNS=$dns_server"
      done
    } > "$network_file"
    local persisted_dns
    persisted_dns="$(awk -F= '$1 == "DNS" {print $2}' "$network_file" | paste -sd' ' -)"
    same_dns "$dns" "$persisted_dns" || { echo "Falha ao confirmar os DNS persistidos no systemd-networkd." >&2; return 1; }
    echo "DNS persistido no systemd-networkd: ${persisted_dns:-nenhum}"

    systemctl enable systemd-networkd.service >/dev/null 2>&1 || true
    echo "IP fixo gravado em $network_file."
    if [ "$apply_now" = "true" ]; then
      echo "Aplicando somente a interface $iface pelo systemd-networkd."
      systemctl restart dhcpcd.service >/dev/null 2>&1 || true
      stop_iface_dhcp_client "$iface"
      if command_exists networkctl; then
        networkctl reload
        networkctl reconfigure "$iface"
      else
        systemctl restart systemd-networkd.service
      fi
      remove_dynamic_ipv4_addresses "$iface" "$address_cidr"
    else
      echo "A configuracao sera aplicada ao reiniciar o systemd-networkd ou o servidor."
    fi
    return 0
  fi

  echo "Nao encontrei NetworkManager nem systemd-networkd para aplicar IP fixo automaticamente."
  echo "Configure manualmente a interface $iface com $address_cidr antes de seguir em producao."
  return 1
}

line() {
  printf '%*s\n' 72 '' | tr ' ' '-'
}

mkdir -p "$ENV_DIR" "$APP_DIR/config" "$APP_DIR/state" "$APP_DIR/logs"

clear || true
line
echo "TronSoftOS - assistente de configuracao"
line
echo "Use este wizard para padronizar a instalacao inicial."
echo "Quando nao souber uma senha, pressione ENTER para gerar automaticamente."
line

DEPLOYMENT_MODE="simple"
if yes_no "Este cliente tera alta disponibilidade com 2 servidores? (s/n)" "n"; then
  DEPLOYMENT_MODE="ha"
fi

NODE_ROLE="primary"
if [ "$DEPLOYMENT_MODE" = "ha" ]; then
  NODE_ROLE="$(choose_node_role)"
fi
DEFAULT_NODE_NAME="servidor-01"
[ "$NODE_ROLE" != "standby" ] || DEFAULT_NODE_NAME="servidor-02"
NODE_NAME="$(ask "Nome deste servidor/no" "$DEFAULT_NODE_NAME")"
CLUSTER_ID="$(ask "ID do cluster/cliente" "$(printf '%s' "$NODE_NAME" | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9_.-' '-')")"
NODE_ID="$(new_uuid)"
INSTALL_ID="$(new_uuid)"

SESSION_SECRET="$(existing_secret_value "SESSION_SECRET")"
INTERNAL_TOKEN="$(existing_secret_value "TRONSOFTOS_INTERNAL_TOKEN")"

DEFAULT_IFACE="$(detect_default_iface)"
DEFAULT_IPV4_CIDR="$(detect_default_ipv4_cidr "$DEFAULT_IFACE")"
DEFAULT_SERVER_IP="$(ipv4_without_cidr "${DEFAULT_IPV4_CIDR:-127.0.0.1}")"
DEFAULT_GATEWAY="$(detect_default_gateway)"
DEFAULT_DNS="$(detect_dns_servers)"

line
echo "Rede do servidor"
echo "Informe o IP real deste Debian. Este IP deve existir na placa de rede do host."
echo "Em HA, fixe o IP real do host antes de liberar o cliente em producao."
line

SERVER_IP="$DEFAULT_SERVER_IP"
STATIC_IP_ENABLED="false"
STATIC_IP_INTERFACE="$DEFAULT_IFACE"
STATIC_IP_ADDRESS_CIDR="$DEFAULT_IPV4_CIDR"
STATIC_IP_GATEWAY="$DEFAULT_GATEWAY"
STATIC_IP_DNS="${DEFAULT_DNS:-1.1.1.1 8.8.8.8}"
STATIC_IP_APPLY_NOW="false"
SERVER_IP="$(ask "IP atual deste servidor na rede do cliente" "$DEFAULT_SERVER_IP")"
if [ "$DEPLOYMENT_MODE" = "ha" ] || yes_no "Deseja gravar IP fixo do host agora? (s/n)" "n"; then
  STATIC_IP_ENABLED="true"
  STATIC_IP_INTERFACE="$(ask "Interface do IP fixo" "${STATIC_IP_INTERFACE:-eth0}")"
  STATIC_IP_ADDRESS_CIDR="$(ask "IP fixo/mascara CIDR deste host" "${STATIC_IP_ADDRESS_CIDR:-$SERVER_IP/24}")"
  STATIC_IP_GATEWAY="$(ask "Gateway" "$STATIC_IP_GATEWAY")"
  while true; do
    DNS_INPUT="$(ask "DNS (separe por espaco ou virgula)" "$STATIC_IP_DNS")"
    if STATIC_IP_DNS="$(normalize_dns "$DNS_INPUT")" && [ -n "$STATIC_IP_DNS" ]; then break; fi
    echo "DNS invalido. Informe enderecos IP validos." >&2
  done
  SERVER_IP="$(ipv4_without_cidr "$STATIC_IP_ADDRESS_CIDR")"
  if yes_no "Aplicar IP fixo agora? Pode derrubar a sessao SSH se o IP mudar. (s/n)" "n"; then
    STATIC_IP_APPLY_NOW="true"
  fi
fi

SYNC_IP_ENABLED="false"
SYNC_IP_INTERFACE=""
SYNC_IP_ADDRESS_CIDR=""
SYNC_IP_APPLY_NOW="false"
HA_SYNC_STANDBY_HOST=""
if [ "$DEPLOYMENT_MODE" = "ha" ]; then
  line
  echo "Rede de sincronismo HA"
  echo "A segunda placa sera configurada automaticamente, sem gateway nem DNS."
  echo "Padrao fixo: primary 10.10.10.1/30 e standby 10.10.10.2/30."
  line
  SYNC_IP_INTERFACE="${HA_SYNC_INTERFACE:-$(detect_secondary_iface "$STATIC_IP_INTERFACE" || true)}"
  if [ -z "$SYNC_IP_INTERFACE" ]; then
    echo "Erro: nao foi encontrada uma segunda placa de rede diferente de $STATIC_IP_INTERFACE." >&2
    echo "Adicione/habilite a segunda interface antes de instalar o modo HA fisico." >&2
    exit 78
  fi
  if [ "$SYNC_IP_INTERFACE" = "$STATIC_IP_INTERFACE" ]; then
    echo "Erro: a interface de sincronismo nao pode ser a mesma interface principal ($STATIC_IP_INTERFACE)." >&2
    exit 78
  fi
  if ! ip link show "$SYNC_IP_INTERFACE" >/dev/null 2>&1; then
    echo "Erro: interface de sincronismo $SYNC_IP_INTERFACE nao existe neste host." >&2
    exit 78
  fi
  SYNC_IP_ENABLED="true"
  SYNC_IP_APPLY_NOW="true"
  if [ "$NODE_ROLE" = "primary" ]; then
    SYNC_IP_ADDRESS_CIDR="10.10.10.1/30"
    HA_SYNC_STANDBY_HOST="10.10.10.2"
  else
    SYNC_IP_ADDRESS_CIDR="10.10.10.2/30"
    HA_SYNC_STANDBY_HOST="10.10.10.1"
  fi
  echo "Interface detectada: $SYNC_IP_INTERFACE"
  echo "IP local de sincronismo: $SYNC_IP_ADDRESS_CIDR"
  echo "Peer HA sync: $HA_SYNC_STANDBY_HOST"
fi

FIREBIRD_MODE="host"
echo "Firebird sera instalado/usado no host Debian (servidor novo: 5.0.4; existente: versao atual)."

TRONFIRE_PANEL_PORT="8081"
TRONSOFTOS_PORT="8080"
echo "Porta do painel TronSoftOS: $TRONSOFTOS_PORT"
FIREBIRD_PORT="3050"
echo "Porta Firebird padrao: $FIREBIRD_PORT"

FIREBIRD_PASSWORD="masterkey"
POSTGRES_PASSWORD="su61613225Ts"
SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -base64 48 | tr -d '\n')}"
INTERNAL_TOKEN="${INTERNAL_TOKEN:-$(openssl rand -base64 48 | tr -d '\n')}"

RCLONE_REMOTE=""
RCLONE_PATH="tronsoftos/backups"
echo "Rclone sera configurado depois no painel do TronSoftOS."

CLOUDFLARE_RECORD_NAME=""
CLOUDFLARE_TARGET_IP=""
echo "Cloudflare sera configurado depois no painel do TronSoftOS."

HA_INTERFACE=""
HA_VIP=""
HA_VIP_CIDR=""
HA_ROUTER_ID="51"
HA_AUTH_PASS="vip123"
HA_PRIORITY="$([ "$NODE_ROLE" = "primary" ] && echo 150 || echo 100)"
if [ "$DEPLOYMENT_MODE" = "ha" ]; then
  line
  echo "VIP do HA"
  echo "Regra: IP livre na mesma sub-rede/VLAN dos dois nos HA: $(same_ipv4_prefix_hint "${STATIC_IP_ADDRESS_CIDR:-$SERVER_IP}")"
  echo "Nao use o IP real do primary nem do standby como VIP."
  line
  HA_INTERFACE="${STATIC_IP_INTERFACE:-$DEFAULT_IFACE}"
  HA_INTERFACE="$(ask "Interface do VIP/Keepalived" "$HA_INTERFACE")"
  if [ "$NODE_ROLE" = "primary" ]; then
    HA_VIP_CIDR="$(ask "VIP/CIDR do cluster" "${SERVER_IP%.*}.150/24")"
    HA_VIP="$(ipv4_without_cidr "$HA_VIP_CIDR")"
    HA_ROUTER_ID="$(ask "Router ID VRRP" "51")"
    echo "Senha VRRP padrao: $HA_AUTH_PASS"
  else
    echo "VIP/CIDR, Router ID e senha VRRP serao importados pelo arquivo de pareamento do primary."
    echo "Depois de importar o pareamento no standby, o Keepalived sera configurado como BACKUP usando a interface informada."
  fi
  echo "Prioridade Keepalived definida automaticamente: $HA_PRIORITY"
fi

cat > "$TRONSOFTOS_ENV" <<EOF
TRONSOFTOS_USER=tronsoftos
TRONSOFTOS_GROUP=tronsoftos
TRONSOFTOS_APP_DIR=$APP_DIR
TRONSOFTOS_PORT=$TRONSOFTOS_PORT
TRONSOFTOS_HEALTH_URL=http://127.0.0.1:$TRONSOFTOS_PORT/health
TRONSOFTOS_DEPLOYMENT_MODE=$DEPLOYMENT_MODE
TRONSOFTOS_CLUSTER_ID=$CLUSTER_ID
TRONSOFTOS_NODE_NAME=$NODE_NAME
TRONSOFTOS_NODE_ROLE=$NODE_ROLE
TRONSOFTOS_STATE_DIR=$APP_DIR/state
TRONSOFTOS_LOG_DIR=$APP_DIR/logs
TRONSOFTOS_CLUSTER_LOCK=$APP_DIR/state/cluster-lock.json
TRONSOFTOS_CLUSTER_SECRETS=$APP_DIR/state/cluster-secrets.env
TRONSOFTOS_FRONTEND_DIST=$APP_DIR/frontend/dist
TRONSOFTOS_NODE_IDENTITY=$APP_DIR/state/node-identity.json
TRONSOFTOS_DOCKER_CONFIG=$APP_DIR/state/docker-config

HOST_STATIC_IP_ENABLED=$STATIC_IP_ENABLED
HOST_STATIC_IP_INTERFACE=$STATIC_IP_INTERFACE
HOST_STATIC_IP_ADDRESS_CIDR=$STATIC_IP_ADDRESS_CIDR
HOST_STATIC_IP_GATEWAY=$STATIC_IP_GATEWAY
HOST_STATIC_IP_DNS="$STATIC_IP_DNS"
HOST_SYNC_IP_ENABLED=$SYNC_IP_ENABLED
HOST_SYNC_IP_INTERFACE=$SYNC_IP_INTERFACE
HOST_SYNC_IP_ADDRESS_CIDR=$SYNC_IP_ADDRESS_CIDR

HA_INTERFACE=$HA_INTERFACE
HA_VIP=$HA_VIP
HA_VIP_CIDR=$HA_VIP_CIDR
HA_ROUTER_ID=$HA_ROUTER_ID
HA_AUTH_PASS=$HA_AUTH_PASS
HA_NODE_ROLE=BACKUP
HA_PRIORITY=$HA_PRIORITY

FIREBIRD_SERVICE=firebird
FIREBIRD_DATA_DIR=/opt/tronfire-storage/firebird/data
FIREBIRD_BACKUP_DIR=/opt/tronfire-storage/firebird/backups
FIREBIRD_SYNC_MODE=physical
FIREBIRD_DB_PATTERN=*.fdb
FIREBIRD_RSYNC_TARGET=
FIREBIRD_RSYNC_SSH_USER=tronsoft
FIREBIRD_RSYNC_SSH_PORT=22
HA_SYNC_SSH_USER=tronsoft
HA_SYNC_SSH_PORT=22
HA_SYNC_MODE=physical
HA_SYNC_STANDBY_HOST=$HA_SYNC_STANDBY_HOST
HA_SYNC_REMOTE_CATALOG_DIR=/tmp/tronfire-catalog

TRONFIRE_POSTGRES_CONTAINER=tronfire_postgres
TRONFIRE_POSTGRES_DB=tronfire
TRONFIRE_POSTGRES_USER=tronfire
TRONFIRE_CATALOG_EXPORT_DIR=$APP_DIR/state/tronfire-catalog

RCLONE_BIN=/usr/bin/rclone
RCLONE_CONFIG=$APP_DIR/config/rclone/rclone.conf
RCLONE_REMOTE=$RCLONE_REMOTE
RCLONE_BACKUP_PATH=$RCLONE_PATH
RCLONE_UPLOAD_ONLY_ROLE=primary
RCLONE_REMOTE_RETENTION_DAYS=3
RCLONE_CLEANUP_BACKUP_TRASH=true
TRONSOFTOS_EXTERNAL_BACKUP_OWNER=true

CONTAINER_RUNTIME=docker
MANAGED_APPS_CONFIG=$APP_DIR/config/managed-apps.json
TRONFIRE_CONTAINER=tronfire
TRONCOMANDA_CONTAINER=troncomanda

CLOUDFLARE_API_TOKEN=
CLOUDFLARE_ZONE_ID=
CLOUDFLARE_RECORD_ID=
CLOUDFLARE_RECORD_NAME=$CLOUDFLARE_RECORD_NAME
CLOUDFLARE_RECORD_TYPE=A
CLOUDFLARE_TARGET_IP=$CLOUDFLARE_TARGET_IP
EOF

line
GHCR_REGISTRY="${TRONSOFTOS_GHCR_REGISTRY:-${GHCR_REGISTRY:-ghcr.io}}"
GHCR_USER="${TRONSOFTOS_GHCR_USER:-${GHCR_USER:-}}"
GHCR_TOKEN="${TRONSOFTOS_GHCR_TOKEN:-${GHCR_TOKEN:-}}"
GHCR_TOKEN_ENC="${TRONSOFTOS_GHCR_TOKEN_ENC:-${GHCR_TOKEN_ENC:-}}"
GHCR_TOKEN_KEY="${TRONSOFTOS_GHCR_TOKEN_KEY:-${GHCR_TOKEN_KEY:-}}"
if [ -z "$GHCR_TOKEN" ] && [ -n "$GHCR_TOKEN_ENC" ] && [ -n "$GHCR_TOKEN_KEY" ]; then
  if GHCR_TOKEN="$(decrypt_installer_secret "$GHCR_TOKEN_ENC" "$GHCR_TOKEN_KEY")"; then
    echo "Token GHCR descriptografado para login da instalacao."
  else
    echo "Aviso: nao foi possivel descriptografar token GHCR." >&2
    GHCR_TOKEN=""
  fi
fi
if [ "${TRONSOFTOS_OFFLINE:-false}" != true ] && [ -n "$GHCR_USER" ] && [ -n "$GHCR_TOKEN" ]; then
  mkdir -p "$APP_DIR/state/docker-config"
  chmod 700 "$APP_DIR/state/docker-config"
  GHCR_LOGIN_OUTPUT="$(printf '%s\n' "$GHCR_TOKEN" | DOCKER_CONFIG="$APP_DIR/state/docker-config" docker login "$GHCR_REGISTRY" -u "$GHCR_USER" --password-stdin 2>&1)" || GHCR_LOGIN_RC=$?
  if [ "${GHCR_LOGIN_RC:-0}" -eq 0 ]; then
    if id tronsoftos >/dev/null 2>&1; then
      chown -R tronsoftos:tronsoftos "$APP_DIR/state/docker-config"
    fi
    chmod 700 "$APP_DIR/state/docker-config"
    [ ! -f "$APP_DIR/state/docker-config/config.json" ] || chmod 600 "$APP_DIR/state/docker-config/config.json"
    echo "Login $GHCR_REGISTRY salvo para uso do TronSoftOS."
  else
    echo "Aviso: login $GHCR_REGISTRY falhou. A instalacao do TronSoftOS/TronFire continua." >&2
    echo "Aviso: imagens privadas do TronComanda podem falhar ao subir ate corrigir as credenciais GHCR." >&2
    echo "Resumo GHCR: $(printf '%s' "$GHCR_LOGIN_OUTPUT" | tail -n1)" >&2
  fi
  unset GHCR_LOGIN_OUTPUT GHCR_LOGIN_RC
  unset GHCR_TOKEN TRONSOFTOS_GHCR_TOKEN GHCR_TOKEN_ENC GHCR_TOKEN_KEY TRONSOFTOS_GHCR_TOKEN_ENC TRONSOFTOS_GHCR_TOKEN_KEY
else
  echo "Login GHCR nao configurado por credenciais de instalacao."
  echo "Para imagens privadas, forneca credenciais em $APP_DIR/config/installer-secrets.env antes de instalar."
fi

cat > "$TRONFIRE_ENV" <<EOF
APP_NAME=TronFire
SERVER_PLATFORM=linux-docker
APP_ROOT=$APP_DIR/apps/tronfire
STORAGE_ROOT=/opt/tronfire-storage
TRONSOFTOS_STATE_DIR=$APP_DIR/state

TRONFIRE_DEPLOYMENT_MODE=$DEPLOYMENT_MODE
TRONFIRE_NODE_ROLE=$NODE_ROLE
TRONSOFTOS_CLUSTER_ID=$CLUSTER_ID
TRONSOFTOS_NODE_NAME=$NODE_NAME
TRONSOFTOS_CLUSTER_LOCK=$APP_DIR/state/cluster-lock.json
TRONSOFTOS_CLUSTER_SECRETS=$APP_DIR/state/cluster-secrets.env
TRONSOFTOS_INTERNAL_TOKEN=$INTERNAL_TOKEN
TRONSOFTOS_EXTERNAL_BACKUP_OWNER=true

FIREBIRD_EXEC_MODE=$FIREBIRD_MODE

TRONFIRE_PANEL_PORT=$TRONFIRE_PANEL_PORT
TRONFIRE_FIREBIRD_PORT=$FIREBIRD_PORT
TRONFIRE_LAN_HOST=${HA_VIP:-$SERVER_IP}
PUBLIC_URL=http://${HA_VIP:-$SERVER_IP}:$TRONSOFTOS_PORT/tronfire
TRONFIRE_AUTH_DISABLED=true

TRONFIRE_BACKUP_VALIDATION_MODE=daily
TRONFIRE_BACKUP_FREQUENCY_MINUTES=30
TRONFIRE_BACKUP_VALIDATION_TIMEOUT_MINUTES=45
TRONFIRE_BACKUP_VALIDATION_MAX_AGE_HOURS=168
TRONFIRE_BACKUP_RESTORE_VALIDATION_WINDOW=03:00-06:00
TRONFIRE_BACKUP_RESTORE_VALIDATION_WEEKDAY=monday
TRONFIRE_FIREBIRD_SWEEP_ENABLED=true
TRONFIRE_FIREBIRD_SWEEP_CRON="0 6,15 * * *"
TRONFIRE_FIREBIRD_SWEEP_TIMEZONE=America/Sao_Paulo
TRONFIRE_FIREBIRD_SWEEP_TIMEOUT_MINUTES=180

FIREBIRD_PACKAGE_URL=https://tronsoft.bitrix24.com.br/~qQVae
FIREBIRD_TEMPLATE_URL=https://tronsoft.bitrix24.com.br/~wUw0m

FIREBIRD_PACKAGE_SHA256=
FIREBIRD_TEMPLATE_SHA256=

FIREBIRD_PASSWORD=$FIREBIRD_PASSWORD
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
SESSION_SECRET=$SESSION_SECRET

EOF

TRONCOMANDA_SECRET_KEY="$(openssl rand -base64 32 | tr -d '\n')"
cat > "$TRONCOMANDA_ENV" <<EOF
TZ=America/Sao_Paulo
TRONCOMANDA_STORAGE_ROOT=/opt/tronfire-storage/troncomanda
COMPOSE_PROFILES=cardapio,retaguarda,gerente
TRONCOMANDA_TABLE_REQUIRED=0

TRONCOMANDA_WEB_PORT=8000
TRONCOMANDA_API_PORT=9000
TSRETAGUARDA_API_PORT=9001
TSRETAGUARDA_WEB_PORT=8010
TSGERENTE_API_PORT=9002
TSGERENTE_WEB_PORT=8011
KDS_WEB_PORT=8012
KDS_WEB_IMAGE_TAG=:main
BI_PORT=8013
BI_IMAGE_TAG=:main
BI_BOOTSTRAP_ENABLED=true
BOOTSTRAP_USUARIO=
BOOTSTRAP_SENHA=
# Opcional: caminho absoluto para dados BI; vazio usa volume persistente Docker.
BI_DATA_HOST_PATH=
INGEST_API_KEY=
TRONCOMANDA_BRANCH=main
API_IMAGE_TAG=:main
TRONCOMANDA_GERENTE_API_URL=http://api:9000
TRONCOMANDA_LAN_HOST=${HA_VIP:-$SERVER_IP}
TRONCOMANDA_PUBLIC_URL=http://$SERVER_IP:8000/qr/

TRONCOMANDA_SECRET_KEY=$TRONCOMANDA_SECRET_KEY
OPENAI_API_KEY=
TRONCOMANDA_FIREBIRD_HOST=host.docker.internal
TRONCOMANDA_FIREBIRD_USER=sysdba
TRONCOMANDA_FIREBIRD_PASSWORD=$FIREBIRD_PASSWORD
TRONCOMANDA_DATABASE_ALIAS=ERP_TRONSOFT
TRONCOMANDA_DATABASE_CHARSET=win1252
EOF

mkdir -p /opt/tronfire-storage/troncomanda/qr-static
cat > /opt/tronfire-storage/troncomanda/qr-static/.env <<EOF
TABLE_REQUERID=0
EOF

cat > "$CLUSTER_SECRETS" <<EOF
SESSION_SECRET=$SESSION_SECRET
TRONSOFTOS_INTERNAL_TOKEN=$INTERNAL_TOKEN
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
FIREBIRD_PASSWORD=$FIREBIRD_PASSWORD
HA_SYNC_SSH_USER=tronsoft
HA_SYNC_MODE=physical
EOF

if [ -f "$SSH_PUBLIC_KEY_PATH" ]; then
  printf "TRONSOFTOS_SSH_PUBLIC_KEY='%s'\n" "$(cat "$SSH_PUBLIC_KEY_PATH")" >> "$CLUSTER_SECRETS"
fi
if [ -n "$HA_VIP" ]; then
  {
    printf 'HA_VIP=%s\n' "$HA_VIP"
    printf 'HA_VIP_CIDR=%s\n' "$HA_VIP_CIDR"
    printf 'HA_ROUTER_ID=%s\n' "$HA_ROUTER_ID"
    printf 'HA_AUTH_PASS=%s\n' "$HA_AUTH_PASS"
  } >> "$CLUSTER_SECRETS"
fi

cat > "$NODE_IDENTITY" <<EOF
{
  "clusterId": "$CLUSTER_ID",
  "nodeId": "$NODE_ID",
  "nodeName": "$NODE_NAME",
  "nodeRole": "$NODE_ROLE",
  "installId": "$INSTALL_ID",
  "deploymentMode": "$DEPLOYMENT_MODE",
  "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "updatedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF

if [ "$FIREBIRD_MODE" = "host" ]; then
  cat > "$MANAGED_APPS" <<EOF
{
  "apps": [
    {
      "name": "tronfire",
      "type": "compose",
      "enabled": true,
      "composeFile": "apps/tronfire/docker-compose.yml",
      "composeFiles": [
        "apps/tronfire/docker-compose.yml",
        "apps/tronfire/docker-compose.host-firebird.yml"
      ],
      "projectName": "tronfire",
      "healthUrl": "http://127.0.0.1:$TRONFIRE_PANEL_PORT/health",
      "publicUrl": "/tronfire/",
      "containers": [
        "tronfire_backend",
        "tronfire_worker",
        "tronfire_postgres",
        "tronfire_redis"
      ],
      "haAware": true
    },
    {
      "name": "troncomanda",
      "type": "compose",
      "enabled": false,
      "composeFile": "apps/troncomanda/docker-compose.yml",
      "composeFiles": ["apps/troncomanda/docker-compose.yml"],
      "projectName": "troncomanda",
      "healthUrl": "http://127.0.0.1:8000/health",
      "publicUrl": "http://$SERVER_IP:8000/qr/",
      "containers": [
        "troncomanda_web",
        "troncomanda_api",
        "troncomanda_qr",
        "troncomanda_cardapio_lite",
        "tsretaguarda-api",
        "tsretaguarda-web",
        "tsgerente-api",
        "tsgerente-web",
        "kds-web",
        "tron-bi"
      ],
      "haAware": false
    }
  ]
}
EOF
else
  cat > "$MANAGED_APPS" <<EOF
{
  "apps": [
    {
      "name": "tronfire",
      "type": "compose",
      "enabled": true,
      "composeFile": "apps/tronfire/docker-compose.yml",
      "composeFiles": ["apps/tronfire/docker-compose.yml"],
      "projectName": "tronfire",
      "healthUrl": "http://127.0.0.1:$TRONFIRE_PANEL_PORT/health",
      "publicUrl": "/tronfire/",
      "containers": [
        "tronfire_backend",
        "tronfire_worker",
        "tronfire_postgres",
        "tronfire_redis",
        "tronfire_firebird25"
      ],
      "haAware": true
    },
    {
      "name": "troncomanda",
      "type": "compose",
      "enabled": false,
      "composeFile": "apps/troncomanda/docker-compose.yml",
      "composeFiles": ["apps/troncomanda/docker-compose.yml"],
      "projectName": "troncomanda",
      "healthUrl": "http://127.0.0.1:8000/health",
      "publicUrl": "http://$SERVER_IP:8000/qr/",
      "containers": [
        "troncomanda_web",
        "troncomanda_api",
        "troncomanda_qr",
        "troncomanda_cardapio_lite",
        "tsretaguarda-api",
        "tsretaguarda-web",
        "tsgerente-api",
        "tsgerente-web",
        "kds-web",
        "tron-bi"
      ],
      "haAware": false
    }
  ]
}
EOF
fi

chmod 600 "$TRONSOFTOS_ENV" "$TRONFIRE_ENV" "$TRONCOMANDA_ENV" "$CLUSTER_SECRETS" "$NODE_IDENTITY"

line
echo "Configuracao gravada com sucesso:"
echo "- $TRONSOFTOS_ENV"
echo "- $TRONFIRE_ENV"
echo "- $TRONCOMANDA_ENV"
echo "- $MANAGED_APPS"
echo "- $CLUSTER_SECRETS"
echo "- $NODE_IDENTITY"
if [ "$STATIC_IP_ENABLED" = "true" ]; then
  echo "- IP fixo: $STATIC_IP_ADDRESS_CIDR em $STATIC_IP_INTERFACE"
  configure_static_ip "$STATIC_IP_INTERFACE" "$STATIC_IP_ADDRESS_CIDR" "$STATIC_IP_GATEWAY" "$STATIC_IP_DNS" "$STATIC_IP_APPLY_NOW" || { echo "Falha ao gravar a rede do host." >&2; exit 78; }
  echo "  DNS solicitado: $STATIC_IP_DNS"
  echo "  DNS salvo em HOST_STATIC_IP_DNS: $(env_value "$TRONSOFTOS_ENV" HOST_STATIC_IP_DNS)"
  echo "  DNS ativo (resolv.conf): $(detect_dns_servers)"
  [ "$STATIC_IP_APPLY_NOW" = "true" ] || echo "  DNS ativo pode permanecer anterior ate reconectar a interface ou reiniciar."
fi
if [ "$SYNC_IP_ENABLED" = "true" ]; then
  echo "- IP de sincronismo HA: $SYNC_IP_ADDRESS_CIDR em $SYNC_IP_INTERFACE"
  if [ "$SYNC_IP_APPLY_NOW" = "true" ]; then
    configure_static_ip "$SYNC_IP_INTERFACE" "$SYNC_IP_ADDRESS_CIDR" "" "" "true" || true
  else
    echo "  Aplique o IP de sincronismo depois pelo painel de rede do TronSoftOS ou manualmente no Debian."
  fi
fi
if [ -n "$HA_SYNC_STANDBY_HOST" ]; then
  echo "- Peer HA sync: $HA_SYNC_STANDBY_HOST"
fi
line
echo "Proximos comandos sugeridos:"
if [ "$FIREBIRD_MODE" = "host" ]; then
  echo "sudo bash $APP_DIR/scripts/install-firebird-host.sh"
fi
echo "cd $APP_DIR/apps/tronfire"
if [ "$FIREBIRD_MODE" = "host" ]; then
  echo "sudo docker compose -f docker-compose.yml -f docker-compose.host-firebird.yml up -d --build"
else
  echo "sudo docker compose up -d --build"
fi
echo "sudo systemctl restart tronsoftos"
