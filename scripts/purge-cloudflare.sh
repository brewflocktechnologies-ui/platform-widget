#!/usr/bin/env bash
# PURGE_CMD for Cloudflare: purges one URL. Needs CF_ZONE_ID and CF_API_TOKEN.
set -euo pipefail
# the token goes through stdin, not the command line
printf 'Authorization: Bearer %s\n' "$CF_API_TOKEN" |
  curl -fsS -o /dev/null -H @- -H 'Content-Type: application/json' \
    --data "{\"files\":[\"${1:?url}\"]}" "https://api.cloudflare.com/client/v4/zones/$CF_ZONE_ID/purge_cache"
