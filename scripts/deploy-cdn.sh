#!/usr/bin/env bash
# Uploads the widget build. Hashed assets are immutable (a changed one fails the deploy) and go first; panel.html and
# loader.js, the two mutable files, move last. Never `rclone sync`: every old loader keeps finding its chunks.
# Rollback: run it again from a checkout of the previous commit (`pnpm build` first).
#
#   scripts/deploy-cdn.sh <rclone-remote:bucket>
#
#   PURGE_CMD     optional; run as `$PURGE_CMD <url>` for panel.html and loader.js
#   CDN_BASE_URL  the CDN address; required with PURGE_CMD
#   DIST          build folder (default: dist). RCLONE: the rclone command (default: rclone)
set -euo pipefail
dest="${1:?usage: deploy-cdn.sh <rclone-remote:bucket>}"
[ -z "${PURGE_CMD:-}" ] || : "${CDN_BASE_URL:?PURGE_CMD needs CDN_BASE_URL}"
rclone="${RCLONE:-rclone}"
cd "${DIST:-$(dirname "$0")/../dist}"

for file in embed/v1/loader.js embed/v1/panel.html; do
  [ -f "$file" ] || { echo "not a widget build: $file is missing" >&2; exit 1; }
done
# Every asset needs a content type here: a new kind of file must not be left behind silently
other=$(find embed/v1/assets -type f ! -name '*.js' ! -name '*.css')
[ -z "$other" ] || { echo "assets of an unknown type, add them to this script: $other" >&2; exit 1; }

# put <folder> <content-type> <cache-control> <rclone args...>
put() {
  local folder="$1" type="$2" cache="$3"; shift 3
  # --s3-no-check-bucket: an R2 token scoped to one bucket may not create buckets
  "$rclone" copy "$folder" "$dest/$folder" --s3-no-check-bucket --checksum \
    --header-upload "Content-Type: $type" --header-upload "Cache-Control: $cache" "$@"
}
immutable='public, max-age=31536000, immutable'

put embed/v1/assets 'text/javascript; charset=utf-8' "$immutable" --immutable --filter '+ *.js' --filter '- *'
put embed/v1/assets 'text/css; charset=utf-8' "$immutable" --immutable --filter '+ *.css' --filter '- *'
# --ignore-times: an unchanged file is uploaded again, so it never keeps old headers
put embed/v1 'text/html; charset=utf-8' 'private, no-store' --ignore-times --filter '+ /panel.html' --filter '- *'
put embed/v1 'text/javascript; charset=utf-8' 'public, max-age=300' --ignore-times --filter '+ /loader.js' --filter '- *'

if [ -n "${PURGE_CMD:-}" ]; then
  for file in embed/v1/panel.html embed/v1/loader.js; do
    $PURGE_CMD "${CDN_BASE_URL%/}/$file"
  done
fi
