#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "Usage: start.sh <revision> <public-ip-or-hostname> [basic|editframe]" >&2
  exit 64
fi
revision=$1
address=$2
auth_mode=${3:-basic}
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

for image in api web; do
  docker image inspect "music-video-studio-$image:$revision" >/dev/null
done
test -s api.env
web_args=(-e "STUDIO_PUBLIC_ADDRESS=$address")
api_args=(--env-file "$PWD/api.env" -e "STUDIO_AUTH_MODE=$auth_mode")
case "$auth_mode" in
  basic)
    test -s users.caddy
    web_args+=(-v "$PWD/users.caddy:/etc/caddy/users.caddy:ro")
    ;;
  editframe)
    web_args+=(-e STUDIO_ROUTE_CONFIG=/etc/caddy/studio-editframe.caddy)
    api_args+=(-e "STUDIO_PUBLIC_ORIGIN=https://$address")
    docker run --rm "${api_args[@]}" "music-video-studio-api:$revision" \
      node --input-type=module -e 'import { createEditframeAuth } from "./server/editframe-auth.mjs"; createEditframeAuth();'
    ;;
  *)
    echo "Use basic or editframe authentication." >&2
    exit 64
    ;;
esac
docker network inspect music-video-studio >/dev/null 2>&1 ||
  docker network create music-video-studio >/dev/null
install -d -o 1000 -g 1000 -m 0700 /var/lib/music-video-studio

# Validate authentication and routing before replacing either container.
docker run --rm "${web_args[@]}" \
  "music-video-studio-web:$revision" caddy validate --config /etc/caddy/Caddyfile

for name in music-video-studio-web music-video-studio-api; do
  if docker container inspect "$name" >/dev/null 2>&1; then
    docker stop "$name" >/dev/null
    docker container rm "$name" >/dev/null
  fi
done

docker run -d --name music-video-studio-api --restart unless-stopped \
  --network music-video-studio --network-alias studio-api \
  "${api_args[@]}" \
  -v /var/lib/music-video-studio:/var/lib/music-video-studio \
  "music-video-studio-api:$revision"
docker run -d --name music-video-studio-web --restart unless-stopped \
  --network music-video-studio -p 80:80 -p 443:443 \
  "${web_args[@]}" \
  -v music-video-studio-tls:/data \
  "music-video-studio-web:$revision"

printf '%s\n' "$revision" > revision
