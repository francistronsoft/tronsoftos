#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_image="${PROXY_TEST_NODE_IMAGE:-node:22.23.4-bookworm}"
nginx_image="${PROXY_TEST_NGINX_IMAGE:-nginx:1.30.6-alpine}"
docker image inspect "$node_image" "$nginx_image" >/dev/null
network="tronsoftos-proxy-test-$$"
fixture="$network-fixture"
proxy="$network-proxy"
docker network create --internal "$network" >/dev/null
cleanup() {
  docker rm -f "$proxy" "$fixture" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker run -d --pull never --name "$fixture" --network "$network" \
  --network-alias qr --network-alias api --network-alias cardapio-lite \
  --network-alias tsretaguarda-api --network-alias tsgerente-api \
  --network-alias tsretaguarda-web --network-alias tsgerente-web \
  --network-alias kds-web --network-alias tron-bi \
  --mount "type=bind,src=$ROOT/scripts/test-troncomanda-proxy-fixture.cjs,dst=/fixture.cjs,readonly" \
  "$node_image" node /fixture.cjs >/dev/null
docker run -d --pull never --name "$proxy" --network "$network" --network-alias proxy \
  --mount "type=bind,src=$ROOT/apps/troncomanda/nginx-web.conf,dst=/etc/nginx/conf.d/default.conf,readonly" \
  "$nginx_image" >/dev/null
for attempt in $(seq 1 20); do
  if docker exec "$fixture" node -e 'fetch("http://proxy/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'; then break; fi
  if [ "$attempt" = 20 ]; then docker logs "$proxy"; exit 1; fi
  sleep 1
done
docker exec "$proxy" nginx -t
docker exec "$fixture" node /fixture.cjs check
