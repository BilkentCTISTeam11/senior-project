#!/usr/bin/env bash
# Host matrix for infra/Caddyfile.tunnel (docs/architecture/subdomains-partner-admin.md 2.2, 2.3, 4.2; phase P4).
#
# Starts the real Caddyfile in a caddy:2 container next to a stub upstream named `api` (port 3000) that echoes the
# X-Renoda-Surface header it received, then checks status, redirect target, forwarded surface and the per-surface
# headers for every row of tables 2.2 and 2.3 with `curl -H Host:`. Each settings profile starts its own Caddy:
#
#   unset        nothing set (MOBILE_HOST only): must match today on every host, the mobile host included
#   dark         stage 1: ADMIN_HOST, PARTNER_HOST, MOBILE_SURFACE=app; renoda.app stays `all`
#   switch       stage 2: plus SURFACE_DEFAULT=consumer and LEGACY_PANEL_REDIRECTS=on
#   app-admin-off  stage 2 with the APP_ADMIN kill switch off
#   mobile-misconfig  LEGACY_PANEL_REDIRECTS=on with MOBILE_SURFACE=consumer: the mobile host still never redirects
#   landing      stage 2 plus LANDING_HOST (LP-01): the landing host serves only /srv/landing; every other host as in `switch`
#   landing-index  `landing` with LANDING_INDEXING=on: no X-Robots-Tag on the landing host, everything else unchanged
#
# Usage: infra/test/surface-matrix.sh [--caddyfile FILE] [profile ...]       (default: every profile)
#        infra/test/surface-matrix.sh --dump PROFILE [--caddyfile FILE]       (status lines only, for diffing two files)
# Needs Docker and curl. Touches nothing but its own containers and network (removed on exit). No network access
# beyond pulling caddy:2 once.
set -euo pipefail

repo=$(cd "$(dirname "$0")/../.." && pwd)
caddyfile="$repo/infra/Caddyfile.tunnel"
dump=""
profiles=()
while (($#)); do
  case $1 in
    --caddyfile) caddyfile=$(cd "$(dirname "$2")" && pwd)/$(basename "$2"); shift 2 ;;
    --dump) dump=$2; shift 2 ;;
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    *) profiles+=("$1"); shift ;;
  esac
done
[[ -n $dump ]] && profiles=("$dump")
((${#profiles[@]})) || profiles=(unset dark switch app-admin-off mobile-misconfig landing landing-index)

image=${CADDY_IMAGE:-caddy:2}
tag="renoda-surface-matrix-$$"
work=$(mktemp -d "${TMPDIR:-/tmp}/surface-matrix.XXXXXX")
cleanup() {
  docker rm -f "$tag-web" "$tag-api" >/dev/null 2>&1 || true
  docker network rm "$tag" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

R=renoda.app P=partner.renoda.app A=admin.renoda.app M=m.renoda.app L=www.renoda.app

# LP-01: compose must never pass an empty LANDING_HOST (an empty site address would take every host; see the Caddyfile).
compose="$repo/infra/docker-compose.tunnel.yml"
grep -q 'LANDING_HOST: ${LANDING_HOST:-landing.invalid}' "$compose" \
  || { echo "docker-compose.tunnel.yml must pass LANDING_HOST as \${LANDING_HOST:-landing.invalid}" >&2; exit 1; }

# The SPA build and the stub API.
mkdir -p "$work/web/assets"
echo '<!doctype html><title>SPA-SHELL</title>' >"$work/web/index.html"
echo 'console.log(1)' >"$work/web/assets/app.js"
# A landing build (LP-01): flat pages, a 404 page and a hashed asset.
mkdir -p "$work/landing/en" "$work/landing/assets"
for f in index studio satici en/index en/studio en/vendors; do echo "<!doctype html><title>LANDING-PAGE $f</title>" >"$work/landing/$f.html"; done
echo '<!doctype html><title>LANDING-404</title>' >"$work/landing/404.html"
echo 'console.log(2)' >"$work/landing/assets/a.js"
printf 'User-agent: *\nDisallow: /\n' >"$work/landing/robots.txt"
cat >"$work/Caddyfile.stub" <<'EOF'
:3000 {
	header X-Stub-Surface "{header.X-Renoda-Surface}"
	header X-Stub-Path "{path}"
	respond "STUB-API" 200
}
EOF

docker network create "$tag" >/dev/null
docker run -d --name "$tag-api" --network "$tag" --network-alias api \
  -v "$work/Caddyfile.stub:/etc/caddy/Caddyfile:ro" "$image" >/dev/null

port=""
start_web() {
  docker rm -f "$tag-web" >/dev/null 2>&1 || true
  local envs=(-e "MOBILE_HOST=$M")
  case $1 in
    unset) ;;
    dark) envs+=(-e "ADMIN_HOST=$A" -e "PARTNER_HOST=$P" -e MOBILE_SURFACE=app) ;;
    switch) envs+=(-e "ADMIN_HOST=$A" -e "PARTNER_HOST=$P" -e MOBILE_SURFACE=app -e SURFACE_DEFAULT=consumer -e LEGACY_PANEL_REDIRECTS=on) ;;
    app-admin-off) envs+=(-e "ADMIN_HOST=$A" -e "PARTNER_HOST=$P" -e MOBILE_SURFACE=app -e SURFACE_DEFAULT=consumer -e LEGACY_PANEL_REDIRECTS=on -e APP_ADMIN=off) ;;
    mobile-misconfig) envs+=(-e "ADMIN_HOST=$A" -e "PARTNER_HOST=$P" -e MOBILE_SURFACE=consumer -e SURFACE_DEFAULT=consumer -e LEGACY_PANEL_REDIRECTS=on) ;;
    landing) envs+=(-e "ADMIN_HOST=$A" -e "PARTNER_HOST=$P" -e MOBILE_SURFACE=app -e SURFACE_DEFAULT=consumer -e LEGACY_PANEL_REDIRECTS=on -e "LANDING_HOST=$L") ;;
    landing-index) envs+=(-e "ADMIN_HOST=$A" -e "PARTNER_HOST=$P" -e MOBILE_SURFACE=app -e SURFACE_DEFAULT=consumer -e LEGACY_PANEL_REDIRECTS=on -e "LANDING_HOST=$L" -e LANDING_INDEXING=on) ;;
    *) echo "unknown profile $1" >&2; exit 2 ;;
  esac
  docker run --rm "${envs[@]}" -v "$caddyfile:/etc/caddy/Caddyfile:ro" "$image" \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 \
    || { echo "caddy validate failed for profile $1" >&2; exit 1; }
  docker run -d --name "$tag-web" --network "$tag" "${envs[@]}" -p 127.0.0.1::80 \
    -v "$caddyfile:/etc/caddy/Caddyfile:ro" -v "$work/web:/srv/web:ro" -v "$work/landing:/srv/landing:ro" "$image" >/dev/null
  port=$(docker port "$tag-web" 80/tcp | head -1 | sed 's/.*://')
  for _ in $(seq 50); do
    curl -s -o /dev/null "http://127.0.0.1:$port/" -H "Host: $R" && return 0
    sleep 0.2
  done
  echo "caddy did not start" >&2; docker logs "$tag-web" >&2; exit 1
}

pass=0 fail=0
# check HOST PATH EXPECT [HEADER=VALUE ...]
#   EXPECT: spa | asset | api=SURFACE (proxied, stub saw SURFACE) | 404 | 302=LOCATION | robots=deny | robots=partner
#   EXPECT (LP-01): landing (a landing page) | landing404 (the landing 404 page with status 404) | landing-asset
#   HEADER checks: xfo=VALUE (X-Frame-Options), cc=VALUE (Cache-Control), ct=VALUE (Content-Type), csp=VALUE
#   (Content-Security-Policy), xrt=VALUE (X-Robots-Tag; empty = absent)
# Every request carries a forged `X-Renoda-Surface: forged`; api=SURFACE therefore also proves Caddy overwrote it.
check() {
  local host=$1 path=$2 expect=$3; shift 3
  local out code body hdr got=""
  out=$(curl -s --path-as-is -o "$work/body" -D "$work/hdr" -w '%{http_code}' \
    -H "Host: $host" -H 'X-Renoda-Surface: forged' "http://127.0.0.1:$port$path")
  code=$out body=$(cat "$work/body") hdr=$(tr -d '\r' <"$work/hdr")
  local loc stub xfo cc ct csp xrt
  loc=$(sed -n 's/^[Ll]ocation: //p' <<<"$hdr")
  stub=$(sed -n 's/^[Xx]-[Ss]tub-[Ss]urface: //p' <<<"$hdr")
  xfo=$(sed -n 's/^[Xx]-[Ff]rame-[Oo]ptions: //p' <<<"$hdr" | paste -sd, -)
  cc=$(sed -n 's/^[Cc]ache-[Cc]ontrol: //p' <<<"$hdr" | paste -sd, -)
  ct=$(sed -n 's/^[Cc]ontent-[Tt]ype: //p' <<<"$hdr" | paste -sd, -)
  csp=$(sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: //p' <<<"$hdr" | paste -sd, -)
  xrt=$(sed -n 's/^[Xx]-[Rr]obots-[Tt]ag: //p' <<<"$hdr" | paste -sd, -)
  if [[ $body == STUB-API ]]; then got="api=$stub"
  elif [[ $code == 404 && $body == *LANDING-404* ]]; then got=landing404
  elif [[ $code == 200 && $body == *LANDING-PAGE* ]]; then got=landing
  elif [[ $code == 200 && $body == 'console.log(2)' ]]; then got=landing-asset
  elif [[ $code == 404 ]]; then got=404
  elif [[ $code == 302 ]]; then got="302=$loc"
  elif [[ $code == 200 && $body == *SPA-SHELL* ]]; then got=spa
  elif [[ $code == 200 && $body == 'console.log(1)' ]]; then got=asset
  elif [[ $code == 200 && $body == *'Disallow: /vendor'* ]]; then got=robots=partner
  elif [[ $code == 200 && $body == *'Disallow: /'* ]]; then got=robots=deny
  else got="$code?"; fi
  if [[ -n $dump ]]; then printf '%-20s %-42s %s xfo=%s cc=%s\n' "$host" "$path" "$got" "$xfo" "$cc"; return; fi
  local ok=1 extra
  [[ $got == "$expect" ]] || ok=0
  for extra in "$@"; do
    case $extra in
      xfo=*) [[ $xfo == "${extra#xfo=}" ]] || ok=0 ;;
      cc=*) [[ $cc == "${extra#cc=}" ]] || ok=0 ;;
      ct=*) [[ $ct == "${extra#ct=}" ]] || ok=0 ;;
      csp=*) [[ $csp == "${extra#csp=}" ]] || ok=0 ;;
      xrt=*) [[ $xrt == "${extra#xrt=}" ]] || ok=0 ;;
    esac
  done
  if ((ok)); then pass=$((pass + 1))
  else fail=$((fail + 1)); printf 'FAIL [%s] %s %s: want %s %s, got %s xfo=%s cc=%s\n' "$profile" "$host" "$path" "$expect" "$*" "$got" "$xfo" "$cc"; fi
}

# Rows shared by every profile: a host whose surface is `all` behaves exactly as today.
all_host() {
  local h=$1
  check "$h" / spa xfo=SAMEORIGIN 'cc=public, max-age=0, must-revalidate'
  check "$h" /assets/app.js asset 'cc=public, max-age=0, must-revalidate'
  check "$h" /search spa
  for p in /api/v1/admin/me /api/v1/admin /api/v1/vendor/products /api/v1/auth/register /api/v1/auth/register-vendor \
    /api/v1/auth/vendor-invites/t /api/v1/auth/admin-invites/t /api/v1/auth/login /api/v1/health /api/v1/webhooks/resend /docs /docs/swagger.json \
    /robots.txt /sitemap.xml /p/some-product /v/some-vendor; do
    check "$h" "$p" api=all
  done
  for p in /admin /admin/users /admin-invite '/admin-invite?token=t' /vendor /vendor/products /register /register/vendor \
    /register/user /vendor-invite /verify-email; do
    check "$h" "$p" spa xfo=SAMEORIGIN
  done
}
# The mobile host while MOBILE_SURFACE is unset: today's rules (sign-up and /docs 404, static robots, no sitemap).
mobile_today() {
  check $M / spa xfo=SAMEORIGIN
  check $M /api/v1/admin/me api=all
  check $M /api/v1/vendor/products api=all
  check $M /api/v1/auth/admin-invites/t api=all
  check $M /api/v1/auth/login api=all
  check $M /api/v1/webhooks/resend api=all
  check $M /api/v1/auth/register 404
  check $M /api/v1/auth/register-vendor 404
  check $M /api/v1/auth/register/ 404
  check $M /docs 404
  check $M /robots.txt robots=deny
  check $M /sitemap.xml 404
  check $M /p/some-product api=all
  check $M /admin spa
  check $M /admin/users spa
  check $M /admin-invite spa
  check $M /vendor spa
  check $M /vendor/products spa
}
# The mobile host as the `app` surface (D1: admin and vendor stay; never a redirect).
mobile_app() {
  local admin=${1:-on}
  check $M / spa xfo=SAMEORIGIN
  check $M /api/v1/vendor/products api=app
  check $M /api/v1/auth/login api=app
  check $M /api/v1/webhooks/resend api=app
  check $M /api/v1/auth/register 404
  check $M /api/v1/auth/register-vendor 404
  check $M /api/v1/auth/vendor-invites/t api=app
  check $M /api/v1/auth/admin-invites/t 404
  check $M /docs 404
  check $M /robots.txt robots=deny
  check $M /sitemap.xml 404
  check $M /p/some-product api=app
  check $M /vendor spa
  check $M /vendor/products spa
  check $M /register/vendor spa
  check $M /admin-invite 404
  if [[ $admin == on ]]; then
    check $M /api/v1/admin/me api=app
    check $M /admin spa
    check $M /admin/users spa
  else
    check $M /api/v1/admin/me 404
    check $M /admin 404
    check $M /admin/users 404
  fi
}
admin_host() {
  check $A / 302=/admin
  check $A /admin spa xfo=DENY cc=no-store
  check $A /admin/users spa xfo=DENY cc=no-store
  check $A /admin-invite spa xfo=DENY
  check $A /login spa xfo=DENY cc=no-store
  check $A /assets/app.js asset 'cc=public, max-age=0, must-revalidate'
  check $A /api/v1/admin/me api=admin xfo=DENY
  check $A /api/v1/auth/login api=admin
  check $A /api/v1/auth/admin-invites/t api=admin
  check $A /api/v1/auth/admin-invites/accept api=admin
  check $A /api/v1/users/me api=admin
  check $A /api/v1/health api=admin
  check $A /api/v1/webhooks/resend api=admin
  check $A /docs api=admin
  check $A /docs/swagger.json api=admin
  check $A /api/v1/vendor/products 404
  check $A /api/v1/vendor 404
  check $A /api/v1/auth/register 404
  check $A /api/v1/auth/register/ 404
  check $A /api/v1/auth/register-vendor 404
  check $A /api/v1/auth/vendor-invites/t 404
  check $A /vendor 404
  check $A /vendor/products 404
  check $A /register 404
  check $A /register/user 404
  check $A /register/vendor 404
  check $A /vendor-invite 404
  check $A /verify-email 404
  check $A /p/some-product 404
  check $A /v/some-vendor 404
  check $A /robots.txt robots=deny
  check $A /sitemap.xml 404
  # Consumer pages on the admin host are the client router's job (P1), not Caddy's: not a default-deny list.
  check $A /search spa
}
partner_host() {
  check $P / spa xfo=SAMEORIGIN
  check $P /vendor spa
  check $P /vendor/products spa
  check $P /register spa
  check $P /register/vendor spa
  check $P /vendor-invite spa
  check $P /login spa
  check $P /api/v1/vendor/products api=partner
  check $P /api/v1/auth/register-vendor api=partner
  check $P /api/v1/auth/vendor-invites/t api=partner
  check $P /api/v1/auth/vendor-invites/accept api=partner
  check $P /api/v1/auth/login api=partner
  check $P /api/v1/users/me api=partner
  check $P /api/v1/webhooks/resend api=partner
  check $P /api/v1/admin/me 404 ct=application/json
  check $P /api/v1/admin 404
  check $P /api/v1/admin/ 404
  # Spelling variants of the admin API (Express matches case-insensitively and decodes %xx).
  check $P /api/v1/ADMIN/me 404
  check $P /API/V1/ADMIN/ME 404
  check $P /api/v1/%61dmin/me 404
  check $P /api/v1/admin%2Fme 404
  check $P /api/v1/auth/register 404
  check $P /api/v1/auth/admin-invites/t 404
  check $P /docs 404
  # A blocked page is a typed HTML 404, not an empty body a browser downloads under nosniff.
  check $P /admin 404 'ct=text/html; charset=utf-8'
  check $P /admin/users 404
  check $P /ADMIN/users 404
  check $P /admin-invite 404
  check $P /p/some-product 404
  check $P /robots.txt robots=partner
  check $P /sitemap.xml 404
  # Not filtered by Caddy (not in the API map): prefixes only, so look-alike paths are untouched.
  check $P /administrator spa
  check $P /api/v1/administrators api=partner
}
consumer_host() {
  local h=$1
  check "$h" / spa xfo=SAMEORIGIN
  check "$h" /search spa
  check "$h" /p/some-product api=consumer
  check "$h" /robots.txt api=consumer
  check "$h" /sitemap.xml api=consumer
  check "$h" /api/v1/auth/register api=consumer
  check "$h" /api/v1/auth/login api=consumer
  # Mail bounce tracking: Resend posts delivery events here; no host rule may block it on the consumer host.
  check "$h" /api/v1/webhooks/resend api=consumer
  check "$h" /api/v1/admin/me 404
  check "$h" /api/v1/Admin/me 404
  check "$h" /api/v1/vendor/products 404
  check "$h" /api/v1/auth/register-vendor 404
  check "$h" /api/v1/auth/vendor-invites/t 404
  check "$h" /api/v1/auth/admin-invites/t 404
  check "$h" /docs 404
  check "$h" /vendorx spa
}
consumer_redirects() {
  local h=$1
  check "$h" '/vendor/products?status=draft&page=2' "302=https://$P/vendor/products?status=draft&page=2"
  check "$h" /vendor "302=https://$P/vendor"
  check "$h" /register/vendor "302=https://$P/register/vendor"
  check "$h" /register/vendor/submitted "302=https://$P/register/vendor/submitted"
  check "$h" '/vendor-invite?token=abc' "302=https://$P/vendor-invite?token=abc"
  check "$h" /admin "302=https://$A/admin"
  check "$h" '/admin/users?q=a%20b' "302=https://$A/admin/users?q=a%20b"
  check "$h" '/admin-invite?token=abc' "302=https://$A/admin-invite?token=abc"
  check "$h" /register spa
}

# The landing host (LP-01): only the landing build, its CSP on every answer (the 404 page included), never the API or the SPA.
LCSP="default-src 'self'; img-src 'self' data:; media-src 'self'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'; object-src 'none'"
landing_host() {
  local xrt=$1
  check $L / landing csp="$LCSP" xfo=DENY cc=no-cache xrt="$xrt"
  check $L /studio landing csp="$LCSP" cc=no-cache
  check $L /satici landing
  check $L /en/ landing
  check $L /en/studio landing
  check $L /en/vendors landing
  check $L /studio.html landing
  check $L /assets/a.js landing-asset 'cc=public, max-age=31536000, immutable' csp="$LCSP"
  check $L /robots.txt robots=deny
  for p in /api/v1/health /api/v1/auth/login /api /docs /docs/swagger.json /admin /admin/users /vendor /vendor/products /p/x /v/y \
    /sitemap.xml /search /nope /en/nope /assets/missing.js; do
    check $L "$p" landing404 csp="$LCSP" xfo=DENY cc=no-cache xrt="$xrt" 'ct=text/html; charset=utf-8'
  done
  # Prefix rules only: /vendors is not the vendor panel (and does not exist here).
  check $L /vendors landing404
  # Host variants (port, case, trailing dot) stay on the landing site and never reach the app.
  check www.renoda.app:443 / landing csp="$LCSP"
  check WWW.RENODA.APP /api/v1/health landing404
  check "$L." / landing csp="$LCSP"
  check "$L." /api/v1/health landing404
  check "$L." /docs landing404
}

for profile in "${profiles[@]}"; do
  start_web "$profile"
  case $profile in
    unset)
      all_host $R; all_host $P; all_host $A; all_host other.example
      # Without LANDING_HOST the landing host name is just another host: today's SPA (never set the tunnel hostname first).
      all_host $L
      mobile_today ;;
    dark)
      all_host $R; all_host other.example
      admin_host; partner_host; mobile_app on ;;
    switch)
      consumer_host $R; consumer_redirects $R; consumer_host other.example
      admin_host; partner_host; mobile_app on ;;
    app-admin-off)
      consumer_host $R; consumer_redirects $R
      admin_host; partner_host; mobile_app off ;;
    mobile-misconfig)
      # Consumer rules on the mobile host (a misconfiguration), but never a redirect away from it.
      consumer_redirects $R
      check $M /vendor/products 404
      check $M /admin 404
      check $M /api/v1/auth/register 404 ;;
    landing)
      consumer_host $R; consumer_redirects $R; consumer_host other.example
      admin_host; partner_host; mobile_app on
      landing_host 'noindex, nofollow' ;;
    landing-index)
      consumer_host $R; admin_host; partner_host
      landing_host '' ;;
  esac
done

[[ -n $dump ]] && exit 0
echo "surface-matrix: $pass passed, $fail failed (${profiles[*]})"
((fail == 0))
