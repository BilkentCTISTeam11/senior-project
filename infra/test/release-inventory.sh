#!/usr/bin/env bash
# Checks infra/release-inventory.sh against a stub `docker` (no Docker, database or network needed).
#
#   infra/test/release-inventory.sh
#
# Scenarios: a clean stack (exit 0, nothing flagged), a pending and a failed migration, a web image built from another
# commit, and the secret filter (no secret value of the env file may reach the output). Runs in a temporary directory
# and touches nothing else; it needs a git checkout of this repository (for HEAD and the migration list).
set -euo pipefail

# release-inventory.sh targets the ai-server (Ubuntu, bash 5); it uses associative arrays and mapfile.
if ((BASH_VERSINFO[0] < 4)); then
  echo "skip: needs bash 4 or newer (this is $BASH_VERSION)"
  exit 0
fi

repo=$(cd "$(dirname "$0")/../.." && pwd)
script="$repo/infra/release-inventory.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

head=$(git -C "$repo" rev-parse --short=12 HEAD)
mapfile -t migrations < <(ls "$repo/apps/api/prisma/migrations" | grep -E '^[0-9]{14}_')
last=${migrations[-1]}

mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
# Stub docker: answers the calls release-inventory.sh makes from files in $STUB_DIR.
set -euo pipefail
args=" $* "
case "$args" in
  *" compose "*" ps -q "*) cat "$STUB_DIR/containers" ;;
  *" compose "*" config --services "*) cat "$STUB_DIR/services" ;;
  *" compose "*" exec "*" postgres psql "*) [[ -f "$STUB_DIR/db_fail" ]] && exit 1; cat "$STUB_DIR/db_rows" ;;
  *" compose "*" exec "*" api ls "*) cat "$STUB_DIR/image_migrations" ;;
  *" image inspect "*) id=${*: -1}; cat "$STUB_DIR/revision.$id" 2>/dev/null || echo '<no value>' ;;
  *" inspect "*) cid=${*: -1}; cat "$STUB_DIR/inspect.$cid" ;;
  *) echo "stub docker: unexpected call: $*" >&2; exit 99 ;;
esac
STUB
chmod +x "$tmp/bin/docker"

# Base scenario: api, worker and web on HEAD, postgres (no label), every migration applied.
setup() {
  rm -rf "$tmp/stub"; mkdir -p "$tmp/stub"
  local s="$tmp/stub"
  printf '%s\n' c-api c-worker c-web c-pg >"$s/containers"
  printf '%s\n' postgres migrate api worker web >"$s/services"
  printf 'api\trenoda/api:%s\tsha256:aaa\trunning\t2026-12-14T10:00:00.123Z\thealthy\n' "$head" >"$s/inspect.c-api"
  printf 'worker\trenoda/api:%s\tsha256:aaa\trunning\t2026-12-14T10:00:00.123Z\t-\n' "$head" >"$s/inspect.c-worker"
  printf 'web\trenoda/web:%s\tsha256:bbb\trunning\t2026-12-14T10:00:00.123Z\t-\n' "$head" >"$s/inspect.c-web"
  printf 'postgres\tghcr.io/x/postgres:latest\tsha256:ccc\trunning\t2026-12-01T10:00:00.123Z\thealthy\n' >"$s/inspect.c-pg"
  echo "$head" >"$s/revision.sha256:aaa"
  printf '%s\n' "${migrations[@]}" migration_lock.toml >"$s/image_migrations"
  : >"$s/db_rows"
  for m in "${migrations[@]}"; do printf '%s\t2026-12-01T10:00:00\t\t1\n' "$m" >>"$s/db_rows"; done
  cat >"$tmp/env" <<'ENV'
NODE_ENV=production
POSTGRES_PASSWORD=pg-secret-value-123
JWT_ACCESS_SECRET="jwt-secret-value-456"
DATABASE_URL=postgres://keyif:db-secret-789@postgres:5432/keyif
RESEND_API_KEY=
BAKE_UPLOADS_ENABLED=true
LIGHT_PROFILES_ENABLED=true
MAIL_PROVIDER=resend
ENV
}

run() { # run NAME: runs the script, keeps output in $out and exit code in $rc
  set +e
  out=$(cd "$tmp" && STUB_DIR="$tmp/stub" PATH="$tmp/bin:$PATH" "$script" --env-file "$tmp/env" "$@" 2>&1)
  rc=$?
  set -e
}
fails=0
check() { # check DESCRIPTION CONDITION...
  local d=$1; shift
  if "$@"; then echo "ok   $d"; else echo "FAIL $d"; sed -n "/^## Problems/,\$p" <<<"$out" | sed "s/^/       /"; fails=$((fails + 1)); fi
}
has() { grep -qF -- "$1" <<<"$out"; }
lacks() { ! grep -qF -- "$1" <<<"$out"; }

# The script refuses a dirty checkout as a problem; the test only needs the checkout to equal the api revision.
dirty=$(git -C "$repo" status --porcelain --untracked-files=no | wc -l | tr -d ' ')

setup; run
if [[ "$dirty" == 0 ]]; then
  check "clean stack exits 0" test "$rc" = 0
  check "clean stack lists no problem" has "None found."
else
  echo "skip clean-stack exit code: the checkout has local changes"
fi
check "api revision shown" has "| api | running | healthy | 2026-12-14T10:00:00 | \`renoda/api:$head\` | \`aaa\` | $head |"
check "web revision read from its tag" has "| $head (tag) |"
check "migration counts" has "- Applied: ${#migrations[@]}; in the running api image: ${#migrations[@]}"
check "last migration" has "- Last applied: \`$last\`"
check "secret set" has "| POSTGRES_PASSWORD | (secret, set) |"
check "secret empty" has "| RESEND_API_KEY | (secret, empty) |"
check "database url hidden" has "| DATABASE_URL | (secret, set) |"
check "flag value shown" has "| LIGHT_PROFILES_ENABLED | true |"
check "missing key marked default" has "| RECESS_ENABLED | (not set: code default) |"
for secret in pg-secret-value-123 jwt-secret-value-456 db-secret-789; do
  check "secret value $secret not printed" lacks "$secret"
done

setup
sed '$d' "$tmp/stub/db_rows" >"$tmp/rows" && mv "$tmp/rows" "$tmp/stub/db_rows"   # newest migration not applied
printf '%s\t\t\t0\n' "${migrations[-2]}" >>"$tmp/stub/db_rows"          # a second row that never finished
run
check "pending migration exits 1" test "$rc" = 1
check "pending migration listed" has "- $last"
check "pending migration problem" has "1 migration(s) of the image are not applied"
check "failed migration problem" has "1 migration(s) started and never finished"

setup
printf 'web\trenoda/web:0123456789ab\tsha256:bbb\trunning\t2026-12-14T10:00:00.123Z\t-\n' >"$tmp/stub/inspect.c-web"
printf '%s\t2026-12-01T10:00:00\t\t1\n' 20990101000000_from_a_newer_build >>"$tmp/stub/db_rows"
run
check "revision mismatch exits 1" test "$rc" = 1
check "revision mismatch problem" has "service web runs revision 0123456789ab, the api runs $head"
check "unknown migration problem" has "1 applied migration(s) are not in the running image"

setup; sed '/c-worker/d' "$tmp/stub/containers" >"$tmp/c" && mv "$tmp/c" "$tmp/stub/containers"; run
check "stopped service exits 1" test "$rc" = 1
check "stopped service problem" has "service worker has no running container"
check "one-shot migrate not flagged" lacks "service migrate"

setup; touch "$tmp/stub/db_fail"; run
check "unreadable database exits 1" test "$rc" = 1
check "unreadable database problem" has "the migration table could not be read"

setup; run --reviewed HEAD
check "gap section" has "## Gap from the reviewed commit"
check "gap same commit" has "- Same commit: nothing between them."
if git -C "$repo" rev-parse --verify --quiet HEAD~1 >/dev/null; then
  run --reviewed HEAD~1
  check "gap relation" has "- Relation: the running commit is newer"
else
  echo "skip gap relation: shallow checkout without HEAD~1"
fi
run --reviewed 0000000000000000000000000000000000000000
check "unknown reviewed commit flagged" has "the reviewed commit or the running commit is not in the checkout"

run --bogus
check "unknown argument exits 2" test "$rc" = 2

if ((fails)); then echo "$fails check(s) failed"; exit 1; fi
echo "all checks passed"
