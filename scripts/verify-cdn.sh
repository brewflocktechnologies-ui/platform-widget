#!/usr/bin/env bash
# A copy of platform-infra's scripts/verify-cdn.sh, for deploy.yml (that repository has no remote). Change both together.
# Checks a deployed widget CDN against the build it was uploaded from. The same script runs against the local
# stand-in and the real Cloudflare hostname.
#
#   scripts/verify-cdn.sh <base-url> <dist-root> [cache-status-header]
#
#   base-url             http://cdn.platform.localhost  or  https://widget.example.com
#   dist-root            a folder whose tree mirrors the URL paths: it holds embed/v1/... and/or ds/... and/or fonts/...
#   cache-status-header  X-Cache-Status (default, the local stand-in) or cf-cache-status (Cloudflare)
#
# Needs curl and sha256sum. Reads only; changes nothing. Exit code 1 when any check fails.
set -uo pipefail
base="${1:?base url}"; base="${base%/}"
root="${2:?dist root}"
cache_header="${3:-X-Cache-Status}"
[ -d "$root" ] || { echo "not a folder: $root" >&2; exit 2; }
failed=0; passed=0
IMMUTABLE='public, max-age=31536000, immutable'

ok()   { passed=$((passed + 1)); }
fail() { echo "FAIL  $1"; failed=$((failed + 1)); }
# is <name> <actual> <expected>
is()   { if [ "$2" = "$3" ]; then ok; else fail "$1 (expected '$3', got '$2')"; fi; }
has()  { case "$2" in *"$3"*) ok ;; *) fail "$1 (expected to contain '$3', got '$2')" ;; esac; }
header() { printf '%s' "$1" | tr -d '\r' | grep -i "^$2:" | head -1 | cut -d: -f2- | sed 's/^ *//'; }
status() { printf '%s' "$1" | head -1 | tr -d '\r' | cut -d' ' -f2; }

type_of() {
  case "$1" in
    *.js) echo 'text/javascript; charset=utf-8' ;; *.css) echo 'text/css; charset=utf-8' ;;
    *.json) echo 'application/json; charset=utf-8' ;; *.html) echo 'text/html; charset=utf-8' ;;
    *.woff2) echo 'font/woff2' ;; *) echo 'application/octet-stream' ;;
  esac
}
# The cache policy each path must carry (set on the object at upload)
cache_of() {
  case "$1" in
    embed/v1/panel.html) echo 'private, no-store' ;;
    embed/v1/loader.js) echo 'public, max-age=300' ;;
    embed/v1/assets/*|fonts/*) echo "$IMMUTABLE" ;;
    ds/*/current.json) echo 'public, max-age=60' ;;
    ds/*/*/*) echo "$IMMUTABLE" ;;
    *) echo '?' ;;
  esac
}

files=$(cd "$root" && find . -type f -not -path '*/.*' | sed 's|^\./||' | sort)
[ -n "$files" ] || { echo "no files under $root" >&2; exit 2; }

while IFS= read -r rel; do
  url="$base/$rel"
  h=$(curl -sI "$url")
  is "$rel status" "$(status "$h")" 200
  is "$rel content-type" "$(header "$h" content-type)" "$(type_of "$rel")"
  is "$rel cache-control" "$(header "$h" cache-control)" "$(cache_of "$rel")"
  is "$rel nosniff" "$(header "$h" x-content-type-options)" nosniff
  is "$rel allow-origin" "$(header "$h" access-control-allow-origin)" '*'
  is "$rel bytes equal the build" "$(curl -s --compressed "$url" | sha256sum | cut -d' ' -f1)" "$(sha256sum < "$root/$rel" | cut -d' ' -f1)"
  case "$rel" in
    embed/v1/panel.html)
      csp=$(header "$h" content-security-policy)
      has "$rel CSP script-src" "$csp" "script-src 'self'"
      has "$rel CSP frame-ancestors" "$csp" 'frame-ancestors '
      has "$rel CSP default-src" "$csp" "default-src 'none'" ;;
    *)
      # Everything but the panel is cached at the edge: a second request is a HIT
      curl -s -o /dev/null "$url"
      is "$rel cached on repeat" "$(header "$(curl -sI "$url")" "$cache_header" | tr '[:lower:]' '[:upper:]')" HIT ;;
  esac
done <<< "$files"

first=$(printf '%s\n' "$files" | grep -v 'panel.html' | head -1)
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
is "root is 404" "$(code "$base/")" 404
is "missing key is 404" "$(code "$base/embed/v1/assets/nope-00000000.js")" 404
is "a folder is 404" "$(code "$base/embed/v1/assets/")" 404
has "a missing key shows no S3 XML" "x$(curl -s "$base/nope.js" | grep -ci '<Error>\|<ListBucket')" x0
case "$(code -X POST "$base/$first")" in 2*) fail "POST is refused" ;; *) ok ;; esac
# CORS must not depend on the request or on what the cache saw first
is "allow-origin with an Origin" "$(header "$(curl -sI -H 'Origin: https://customer.example' "$base/$first")" access-control-allow-origin)" '*'
is "allow-origin without an Origin" "$(header "$(curl -sI "$base/$first")" access-control-allow-origin)" '*'
case "$first" in *.js|*.css|*.json)
  is "gzip is served on request" "$(header "$(curl -sI -H 'Accept-Encoding: gzip' "$base/$first")" content-encoding)" gzip ;;
esac

echo "$passed passed, $failed failed  ($base against $root)"
[ "$failed" -eq 0 ]
