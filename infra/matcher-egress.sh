#!/usr/bin/env bash
# M9-4 §3.1 egress step for the `matcher` container (host nftables; needs root, run by the operator on the Linux host that runs compose):
#
#   infra/matcher-egress.sh apply   [env-file]   # (re)writes the ruleset: the matcher may open TLS (443) only to the addresses of
#                                                #   S3_ENDPOINT and ASSET_PUBLIC_URL, resolved now; everything else it sends out is dropped
#   infra/matcher-egress.sh remove               # deletes the ruleset
#   infra/matcher-egress.sh check   [env-file]   # curl test from inside the running matcher: the bucket answers, anything else does not
#
# The env file is infra/.env.matcher (S3_ENDPOINT) plus ASSET_PUBLIC_URL from infra/.env.production; default: both. The matcher sits on the
# `matcher-egress` network of docker-compose.prod.yml (bridge br-kmatcher, 172.29.77.0/24, matcher 172.29.77.10, default route via that
# bridge), and its postgres and valkey traffic goes over the compose default network, which this ruleset does not touch.
# R2 and Cloudflare addresses change: run `apply` again from a timer (for example hourly) and after every deploy. The deploy check is `check`.
# The rules live in the kernel only: after a reboot the container (restart: unless-stopped) starts before them. Run `apply` from a systemd
# unit ordered Before=docker.service (a oneshot with ExecStart=/path/infra/matcher-egress.sh apply; `iifname` is a string match, so the
# bridge need not exist yet) as well as from the timer.
# Known limits, not hidden: the allow-list is IP:443 of the bucket hosts (shared Cloudflare anycast addresses, not a host name filter), and
# Docker's embedded DNS stays usable, which is a slow exfiltration channel.
#
# STATUS: written on a macOS development host and NOT run on Linux (no nftables there). The spec claims no egress restriction until
# `apply` and `check` have passed on the server and the owner has seen the result.
set -euo pipefail

BRIDGE=br-kmatcher
TABLE=keyif_matcher
CONTAINER_FILTER='label=com.docker.compose.service=matcher'

die() { echo "matcher-egress: $*" >&2; exit 1; }
var() { # var NAME FILE...: the value of NAME=... in the first file that sets it
  local name="$1" file value; shift
  for file in "$@"; do
    [[ -r "$file" ]] || continue
    value="$(grep -E "^${name}=" "$file" | tail -n1 | cut -d= -f2- || true)"
    [[ -n "$value" ]] && { printf '%s\n' "$value"; return; }
  done
}
host_of() { local u="${1#*://}"; u="${u%%/*}"; u="${u%%:*}"; printf '%s\n' "$u"; }
ipv4_of() { getent ahostsv4 "$1" | awk '{print $1}' | sort -u; }

allowed_hosts() {
  local here; here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  local files=("${1:-$here/.env.matcher}" "$here/.env.production")
  local endpoint assets
  endpoint="$(var S3_ENDPOINT "${files[@]}")"; assets="$(var ASSET_PUBLIC_URL "${files[@]}")"
  [[ -n "$endpoint" && -n "$assets" ]] || die "S3_ENDPOINT and ASSET_PUBLIC_URL must be set in ${files[*]}"
  host_of "$endpoint"; host_of "$assets"
}

apply() {
  [[ "$(id -u)" == 0 ]] || die "run as root"
  command -v nft >/dev/null || die "nft is not installed"
  local ips=() host ip
  while read -r host; do
    while read -r ip; do [[ -n "$ip" ]] && ips+=("$ip"); done < <(ipv4_of "$host")
  done < <(allowed_hosts "${1:-}")
  [[ ${#ips[@]} -gt 0 ]] || die "no IPv4 address resolved for the bucket hosts; nothing was changed"
  local set_elements; set_elements="$(printf '%s\n' "${ips[@]}" | sort -u | paste -sd, -)"
  # One atomic transaction (`add` creates it if missing, `delete` clears it, then it is defined again): a syntax error or a load failure
  # leaves the previous ruleset in place, and there is no moment without one.
  nft -f - <<RULES
add table inet $TABLE
delete table inet $TABLE
table inet $TABLE {
  set allowed_v4 { type ipv4_addr; elements = { $set_elements } }
  chain forward {
    type filter hook forward priority -10; policy accept;
    # Traffic the matcher started that leaves through its own bridge: TLS to the bucket hosts only, nothing else (DNS goes through the
    # Docker daemon's resolver, which is not forwarded traffic).
    iifname "$BRIDGE" ip daddr @allowed_v4 tcp dport 443 accept
    iifname "$BRIDGE" oifname "$BRIDGE" accept
    iifname "$BRIDGE" counter drop
  }
  chain input {
    # Traffic to the host itself (the bridge gateway: sshd, published ports, metrics) is not forwarded traffic: drop it too.
    type filter hook input priority -10; policy accept;
    iifname "$BRIDGE" ct state established,related accept
    iifname "$BRIDGE" counter drop
  }
}
RULES
  echo "matcher-egress: applied, allowed: $set_elements"
}

remove() { [[ "$(id -u)" == 0 ]] || die "run as root"; nft delete table inet "$TABLE" 2>/dev/null && echo "matcher-egress: removed" || echo "matcher-egress: nothing to remove"; }

check() {
  local id; id="$(docker ps -q --filter "$CONTAINER_FILTER" | head -n1)"
  [[ -n "$id" ]] || die "the matcher container is not running"
  # A drop shows as a connect timeout; a DNS failure (ENOTFOUND) is not proof of a block, so only a timeout counts as "blocked".
  local probe='fetch(process.argv[1],{signal:AbortSignal.timeout(8000),redirect:"manual"}).then(r=>{console.log("reachable "+r.status);process.exit(0)},e=>{const c=(e.cause&&e.cause.code)||e.name;console.log((c==="UND_ERR_CONNECT_TIMEOUT"||c==="ETIMEDOUT"||c==="TimeoutError"||c==="AbortError"?"blocked ":"error ")+c);process.exit(3)})'
  local host fail=0 out
  while read -r host; do
    out="$(docker exec "$id" node -e "$probe" "https://$host/" || true)"
    echo "allowed  $host: $out"; [[ "$out" == reachable* ]] || fail=1
  done < <(allowed_hosts "${1:-}")
  local gateway; gateway="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{if eq .IPAddress "172.29.77.10"}}{{.Gateway}}{{end}}{{end}}' "$id" 2>/dev/null || true)"
  for host in example.com 1.1.1.1 ${gateway:+"$gateway"}; do
    out="$(docker exec "$id" node -e "$probe" "https://$host/" || true)"
    echo "denied   $host: $out"; [[ "$out" == blocked* ]] || fail=1
  done
  [[ $fail == 0 ]] || die "check FAILED"
  echo "matcher-egress: check passed"
}

case "${1:-}" in
  apply) shift; apply "$@" ;;
  remove) remove ;;
  check) shift; check "$@" ;;
  *) sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac
