#!/usr/bin/env bash
# Funcoes comuns do Firebird no host. Use com: . scripts/firebird-common.sh
FB_HOME="${FB_HOME:-/usr/local/firebird}"
FB5_VERSION="${FIREBIRD5_VERSION:-5.0.4}"
FB5_PACKAGE_NAME="${FIREBIRD5_PACKAGE_NAME:-Firebird-5.0.4.1812-0-linux-x64.tar.gz}"
FB5_PACKAGE_URL="${FIREBIRD5_PACKAGE_URL:-https://github.com/FirebirdSQL/firebird/releases/download/v5.0.4/Firebird-5.0.4.1812-0-linux-x64.tar.gz}"
FB5_PACKAGE_SHA256="${FIREBIRD5_PACKAGE_SHA256:-ab6a15a0258f38b022be496bb5e038c14e8628ce9acd0f9a06288a3baedd917b}"

# 2, 5 ou vazio (nao instalado).
firebird_installed_major() {
  local home="${1:-$FB_HOME}"
  if [ -x "$home/bin/firebird" ]; then echo 5
  elif [ -x "$home/bin/fb_smp_server" ] || [ -x "$home/bin/fb_inet_server" ] || [ -x "$home/bin/fbserver" ]; then echo 2
  fi
}

# Um servidor existente nunca muda de versao por aqui; a troca e feita so por
# migrate-firebird25-to-5.sh.
firebird_target_major() {
  local installed
  installed="$(firebird_installed_major)"
  if [ -n "$installed" ]; then echo "$installed"; return; fi
  case "${TRONSOFTOS_FIREBIRD_MAJOR:-5}" in
    2|2.5) echo 2 ;;
    5|5.0) echo 5 ;;
    *) echo "TRONSOFTOS_FIREBIRD_MAJOR invalido: use 2.5 ou 5" >&2; return 2 ;;
  esac
}

fb5_package_ok() {
  [ -s "$1" ] && [ "$(sha256sum "$1" | awk '{print $1}')" = "$FB5_PACKAGE_SHA256" ]
}

fb5_fetch_package() {
  local dest="$1"
  fb5_package_ok "$dest" && return 0
  if [ "${TRONSOFTOS_OFFLINE:-false}" = true ]; then
    echo "Pacote Firebird 5 ausente ou invalido no modo offline: $dest" >&2; return 66
  fi
  mkdir -p "$(dirname "$dest")"
  echo "Baixando Firebird $FB5_VERSION..."
  curl -fL --retry 3 --retry-delay 2 -o "$dest.tmp" "$FB5_PACKAGE_URL" || { rm -f "${dest:?}.tmp"; return 66; }
  fb5_package_ok "$dest.tmp" || { echo "SHA256 invalido no pacote Firebird 5." >&2; rm -f "${dest:?}.tmp"; return 68; }
  mv "$dest.tmp" "$dest"
}

# Extrai o Firebird 5 em um diretorio novo, sem tocar no instalado.
fb5_extract() {
  local package="$1" dest="$2" tmp
  [ ! -e "$dest" ] || { echo "Destino ja existe: $dest" >&2; return 73; }
  tmp="$(mktemp -d)"
  tar -xzf "$package" -C "$tmp" --strip-components=1 &&
    tar -xzf "$tmp/buildroot.tar.gz" -C "$tmp" ./opt/firebird &&
    mkdir -p "$(dirname "$dest")" && cp -a "$tmp/opt/firebird" "$dest" &&
    chown -R root:root "$dest" && printf '%s\n' "$FB5_VERSION" > "$dest/TRONSOFTOS_VERSION" || { rm -rf "${tmp:?}"; return 74; }
  rm -rf "${tmp:?}"
}

fb_conf_set() {
  local file="$1" key="$2" value="$3"
  sed -i -E "/^[[:space:]]*${key}[[:space:]]*=/d" "$file"
  printf '%s = %s\n' "$key" "$value" >> "$file"
}

fb5_configure() {
  local home="$1" temp_dir="$2" conf="$1/firebird.conf" mem_kb temp_cache=134217728 pages=2048
  mem_kb="$(awk '/MemTotal:/ {print $2}' /proc/meminfo)"
  if [ "$mem_kb" -ge 12582912 ]; then temp_cache=1073741824; pages=8192
  elif [ "$mem_kb" -ge 6291456 ]; then temp_cache=536870912; pages=4096
  elif [ "$mem_kb" -ge 3145728 ]; then temp_cache=268435456; fi
  mkdir -p "$temp_dir"; chmod 0777 "$temp_dir"
  mkdir -p /tmp/firebird; chmod 1777 /tmp/firebird
  # Compatibilidade com os programas feitos para o Firebird 2.5: login antigo,
  # criptografia opcional e tipos de dados que o cliente 2.5 conhece.
  fb_conf_set "$conf" AuthServer "Srp256, Srp, Legacy_Auth"
  fb_conf_set "$conf" UserManager "Srp, Legacy_UserManager"
  fb_conf_set "$conf" WireCrypt Enabled
  fb_conf_set "$conf" DataTypeCompatibility 2.5
  # Mesmo modelo do 2.5 SuperClassic; permite nbackup e gbak locais com o servidor ativo.
  fb_conf_set "$conf" ServerMode SuperClassic
  fb_conf_set "$conf" TempCacheLimit "$temp_cache"
  fb_conf_set "$conf" DefaultDbCachePages "$pages"
  fb_conf_set "$conf" TempDirectories "$temp_dir"
}

fb5_env() { local home="$1"; shift; env FIREBIRD="$home" LD_LIBRARY_PATH="$home/lib" "$@"; }

fb5_set_sysdba() {
  local home="$1" password="$2"
  case "$password" in *"'"*|'') echo "Senha SYSDBA vazia ou com aspas nao e aceita." >&2; return 2 ;; esac
  printf "create or alter user SYSDBA password '%s' using plugin Srp;\ncreate or alter user SYSDBA password '%s' using plugin Legacy_UserManager;\ncommit;\n" "$password" "$password" |
    fb5_env "$home" "$home/bin/isql" -q -b -user SYSDBA security.db
}

fb5_replace_udfs() {
  local home="$1" db="$2"
  fb5_env "$home" "$home/bin/isql" -q -b -user SYSDBA -i "$home/misc/upgrade/udf/udf_replace.sql" "$db"
}

fb5_icu_ready() { ldconfig -p | grep -q 'libicuuc\.so\.'; }

fb5_ensure_icu() {
  local pkg tmp
  fb5_icu_ready && return 0
  if [ "${TRONSOFTOS_OFFLINE:-false}" = true ]; then
    . "$(dirname "${BASH_SOURCE[0]}")/offline-support.sh"
    pkg="$(apt-cache pkgnames libicu | grep -E '^libicu[0-9]+$' | sort -V | tail -1)"
    [ -n "$pkg" ] && offline_apt_get install -y "$pkg"
  else
    apt-get update || true
    pkg="$(apt-cache pkgnames libicu | grep -E '^libicu[0-9]+$' | sort -V | tail -1)"
    if ! { [ -n "$pkg" ] && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$pkg"; } && grep -q '^VERSION_ID="11"' /etc/os-release; then
      # Parte dos pacotes do Debian 11 so existe hoje no repositorio historico (assinado).
      tmp="$(mktemp -d)"; chmod 755 "$tmp"
      printf 'deb http://archive.debian.org/debian bullseye main\ndeb http://archive.debian.org/debian-security bullseye-security main\n' > "$tmp/sources.list"
      mkdir -p "$tmp/lists/partial"
      local opts=(-o "Dir::Etc::sourcelist=$tmp/sources.list" -o Dir::Etc::sourceparts=- -o "Dir::State::lists=$tmp/lists" -o Acquire::Check-Valid-Until=false)
      apt-get "${opts[@]}" update && DEBIAN_FRONTEND=noninteractive apt-get "${opts[@]}" install -y --no-install-recommends libicu67 || true
      rm -rf "${tmp:?}"
    fi
  fi
  ldconfig
  fb5_icu_ready || { echo "Biblioteca libicu nao encontrada; o Firebird 5 nao abre bancos sem ela." >&2; return 69; }
}

fb5_write_service() {
  cat > /etc/systemd/system/firebird.service <<EOF
[Unit]
Description=Firebird $FB5_VERSION
After=network.target

[Service]
Type=simple
Environment=FIREBIRD=/usr/local/firebird
ExecStart=/usr/local/firebird/bin/fbguard -forever
ExecStop=/bin/kill -TERM \$MAINPID
Restart=always
RestartSec=5
LimitNOFILE=65536
LimitCORE=infinity

[Install]
WantedBy=multi-user.target
EOF
}

# Restaura o template do backup .fbk em formato do Firebird 5.
fb5_build_template() {
  local home="$1" fbk_gz="$2" dest="$3" tmp
  tmp="$(mktemp -d)"
  gzip -dc "$fbk_gz" > "$tmp/t.fbk" &&
    fb5_env "$home" "$home/bin/gbak" -c -user SYSDBA "$tmp/t.fbk" "$tmp/t.fdb" &&
    fb5_replace_udfs "$home" "$tmp/t.fdb" &&
    install -m 0666 "$tmp/t.fdb" "$dest" || { rm -rf "${tmp:?}"; echo "Falha ao preparar o template do Firebird 5." >&2; return 75; }
  rm -rf "${tmp:?}"
}
