#!/usr/bin/env bash
# Release inventory for the demo stack (launch review O01 / R-001, docs/ops/release-record.md).
#
#   infra/release-inventory.sh                       # what is running now
#   infra/release-inventory.sh --reviewed 3f097e3b   # plus the gap between a reviewed commit and what runs
#
# Run it on the ai-server from the deployment checkout, as a member of the docker group, after infra/deploy.sh. It
# prints one Markdown record to stdout: the checkout, every running service with its image, image id and build
# revision, the database migration state (applied, failed, pending, unknown), the non-secret settings of
# infra/.env.production (secret values are never printed, only whether they are set) and the app versions. With
# --reviewed it also lists the commits and migrations between the reviewed commit and the running API revision.
#
# Read-only: it runs `git` (no fetch, no checkout), `docker inspect`, `docker compose ps`, one `ls` inside the api
# container and one SELECT on _prisma_migrations in a READ ONLY transaction. It changes no container, file or row.
# Exit code 0 when the record shows nothing to fix, 1 when it found a problem (failed or pending migration, a
# service whose revision differs from the API's, a service not running), 2 on a usage error.
set -euo pipefail

usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; }

reviewed=""
env_file=""
while (($#)); do
  case $1 in
    --reviewed) [[ $# -ge 2 ]] || { usage >&2; exit 2; }; reviewed=$2; shift 2 ;;
    --env-file) [[ $# -ge 2 ]] || { usage >&2; exit 2; }; env_file=$2; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repo"
env_file=${env_file:-infra/.env.production}
[[ -f "$env_file" ]] || { echo "missing $env_file (run this on the deployment checkout)" >&2; exit 2; }

compose=(docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file "$env_file")
problems=()
problem() { problems+=("$1"); }

# env_value KEY: the last value of KEY in the env file, quotes stripped ("" when absent).
env_value() {
  sed -n "s/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}$1=//p" "$env_file" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

# Names whose values are secrets or addresses with credentials: only "set" or "empty" is printed for them.
secret_re='(KEY|SECRET|TOKEN|PASSWORD|PASS|CREDENTIAL|PRIVATE|EMAIL|DSN)|_URL$|^DATABASE|^REDIS'

echo "# Release inventory"
echo
echo "- Taken: $(date -u +%Y-%m-%dT%H:%M:%SZ) on $(hostname)"

# --- Checkout ---------------------------------------------------------------------------------------------------
head_sha=$(git rev-parse HEAD)
head_tag=$(git describe --tags --exact-match HEAD 2>/dev/null || true)
dirty=$(git status --porcelain --untracked-files=no | wc -l | tr -d ' ')
echo "- Checkout: \`$head_sha\`${head_tag:+ (tag \`$head_tag\`)}, $dirty locally changed tracked files"
[[ "$dirty" == 0 ]] || problem "the checkout has $dirty locally changed tracked files (deploy.sh refuses those)"

# --- Services ---------------------------------------------------------------------------------------------------
echo
echo "## Services"
echo
echo "| Service | State | Health | Started | Image | Image id | Revision |"
echo "| --- | --- | --- | --- | --- | --- | --- |"
api_revision=""
declare -A revisions=()
mapfile -t containers < <("${compose[@]}" ps -q 2>/dev/null || true)
if ((${#containers[@]} == 0)); then
  echo "| (none running) | | | | | | |"
  problem "no service of the stack is running"
fi
for c in "${containers[@]}"; do
  [[ -n "$c" ]] || continue
  IFS=$'\t' read -r service image image_id state started health < <(docker inspect -f \
    '{{index .Config.Labels "com.docker.compose.service"}}{{"\t"}}{{.Config.Image}}{{"\t"}}{{.Image}}{{"\t"}}{{.State.Status}}{{"\t"}}{{.State.StartedAt}}{{"\t"}}{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' "$c")
  revision=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image_id" 2>/dev/null || true)
  # Images without the label (web, blender, postgres) carry the commit only in their tag (deploy.sh: IMAGE_TAG).
  if [[ -z "$revision" || "$revision" == "<no value>" ]]; then
    tag=${image##*:}
    if [[ "$image" == renoda/* && "$tag" =~ ^[0-9a-f]{7,40}$ ]]; then revision="$tag (tag)"; else revision="-"; fi
  fi
  short_id=${image_id#sha256:}
  echo "| $service | $state | $health | ${started%%.*} | \`$image\` | \`${short_id:0:12}\` | $revision |"
  [[ "$state" == running ]] || problem "service $service is $state"
  [[ "$health" == - || "$health" == healthy ]] || problem "service $service health is $health"
  if [[ "$service" == api ]]; then api_revision=${revision%% (tag)}; fi
  if [[ "$revision" != - ]]; then revisions[$service]=${revision%% (tag)}; fi
done
# Long-running services of the stack (the default profile, without the one-shot `migrate`) that have no container.
seen=" "
for c in "${containers[@]}"; do
  [[ -n "$c" ]] || continue
  seen+="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$c") "
done
while read -r s; do
  [[ -z "$s" || "$s" == migrate || "$seen" == *" $s "* ]] && continue
  echo "| $s | not running | - | - | - | - | - |"
  problem "service $s has no running container"
done < <("${compose[@]}" config --services 2>/dev/null || true)
if [[ -n "$api_revision" ]]; then
  for s in "${!revisions[@]}"; do
    [[ "${revisions[$s]}" == "$api_revision" ]] || problem "service $s runs revision ${revisions[$s]}, the api runs $api_revision"
  done
  [[ "$head_sha" == "$api_revision"* ]] || problem "the checkout ($head_sha) is not the revision the api runs ($api_revision)"
else
  problem "the api is not running or its image has no revision label, so the running commit is unknown"
fi

# --- Migrations -------------------------------------------------------------------------------------------------
echo
echo "## Database migrations"
echo
pg_user=$(env_value POSTGRES_USER); pg_user=${pg_user:-keyif}
pg_db=$(env_value POSTGRES_DB); pg_db=${pg_db:-keyif}
sql="SELECT migration_name, coalesce(to_char(finished_at,'YYYY-MM-DD\"T\"HH24:MI:SS'),''), coalesce(to_char(rolled_back_at,'YYYY-MM-DD\"T\"HH24:MI:SS'),''), applied_steps_count FROM _prisma_migrations ORDER BY started_at"
if db_rows=$("${compose[@]}" exec -T -e PGOPTIONS='-c default_transaction_read_only=on' postgres \
    psql -U "$pg_user" -d "$pg_db" -v ON_ERROR_STOP=1 -AtF $'\t' -c "$sql" 2>/dev/null); then
  db_ok=1
else
  db_ok=0
  echo "The database could not be read (postgres not running, or the table is missing)."
  problem "the migration table could not be read"
fi
# Migrations the running api image carries (what `migrate deploy` applied); the checkout's as a fallback.
if image_migrations=$("${compose[@]}" exec -T api ls /app/api/prisma/migrations 2>/dev/null); then
  source_label="the running api image"
else
  image_migrations=$(ls apps/api/prisma/migrations)
  source_label="the checkout (api container not reachable)"
fi
expected=$(grep -E '^[0-9]{14}_' <<<"$image_migrations" | sort || true)
if ((db_ok)); then
  applied=$(awk -F'\t' '$2 != "" && $3 == "" {print $1}' <<<"$db_rows" | sort -u)
  failed=$(awk -F'\t' '$2 == "" && $3 == "" {print $1}' <<<"$db_rows" | sort -u)
  rolled=$(awk -F'\t' '$3 != "" {print $1}' <<<"$db_rows" | sort -u)
  pending=$(comm -23 <(printf '%s\n' "$expected") <(printf '%s\n' "$applied") | sed '/^$/d')
  unknown=$(comm -13 <(printf '%s\n' "$expected") <(printf '%s\n' "$applied") | sed '/^$/d')
  count() { sed '/^$/d' <<<"$1" | wc -l | tr -d ' '; }
  echo "- Applied: $(count "$applied"); in $source_label: $(count "$expected")"
  echo "- Last applied: \`$(tail -n 1 <<<"$applied")\`"
  echo "- Failed (started, never finished): $(count "$failed")"
  echo "- Rolled back: $(count "$rolled")"
  echo "- Pending (in the image, not applied): $(count "$pending")"
  echo "- Unknown (applied, not in the image): $(count "$unknown")"
  for list in failed pending unknown; do
    [[ -n "${!list}" ]] || continue
    echo
    echo "$list:"
    sed 's/^/- /' <<<"${!list}"
  done
  [[ -z "$failed" ]] || problem "$(count "$failed") migration(s) started and never finished"
  [[ -z "$pending" ]] || problem "$(count "$pending") migration(s) of the image are not applied"
  [[ -z "$unknown" ]] || problem "$(count "$unknown") applied migration(s) are not in the running image (a newer build ran here)"
fi

# --- Settings ---------------------------------------------------------------------------------------------------
echo
echo "## Settings ($env_file)"
echo
echo "Keys of infra/.env.production.example that this file leaves out run on the code default (apps/api/src/config/env.schema.ts)."
echo "Secret values are never printed."
echo
echo "| Key | Value |"
echo "| --- | --- |"
mapfile -t keys < <({ sed -n 's/^\([A-Z][A-Z0-9_]*\)=.*/\1/p' infra/.env.production.example; \
  sed -n 's/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}\([A-Z][A-Z0-9_]*\)=.*/\2/p' "$env_file"; } | awk '!seen[$0]++')
for k in "${keys[@]}"; do
  if ! grep -qE "^[[:space:]]*(export[[:space:]]+)?$k=" "$env_file"; then
    v="(not set: code default)"
  elif [[ "$k" =~ $secret_re ]]; then
    [[ -n "$(env_value "$k")" ]] && v="(secret, set)" || v="(secret, empty)"
  else
    v=$(env_value "$k"); v=${v:-(empty)}; v=${v//|/\\|}
  fi
  echo "| $k | $v |"
done

# --- App versions -----------------------------------------------------------------------------------------------
echo
echo "## App versions (checkout)"
echo
for p in apps/api apps/web apps/worker apps/mobile apps/landing; do
  [[ -f "$p/package.json" ]] || continue
  echo "- $p: $(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$p/package.json" | head -n 1)"
done
if [[ -f apps/mobile/app.config.ts ]]; then
  echo "- mobile app (app.config.ts): $(sed -n "s/^  version: '\(.*\)',$/\1/p" apps/mobile/app.config.ts | head -n 1)"
fi

# --- Gap to the reviewed commit ---------------------------------------------------------------------------------
if [[ -n "$reviewed" ]]; then
  echo
  echo "## Gap from the reviewed commit"
  echo
  target=${api_revision:-$head_sha}
  if ! rev_sha=$(git rev-parse --verify --quiet "$reviewed^{commit}") || ! tgt_sha=$(git rev-parse --verify --quiet "$target^{commit}"); then
    echo "Commit $reviewed or $target is not in this checkout (git fetch origin first)."
    problem "the reviewed commit or the running commit is not in the checkout"
  else
    echo "- Reviewed: \`$rev_sha\`"
    echo "- Running: \`$tgt_sha\`"
    if [[ "$rev_sha" == "$tgt_sha" ]]; then
      echo "- Same commit: nothing between them."
    else
      if git merge-base --is-ancestor "$rev_sha" "$tgt_sha"; then rel="the running commit is newer"
      elif git merge-base --is-ancestor "$tgt_sha" "$rev_sha"; then rel="the running commit is OLDER than the reviewed one"
      else rel="the two commits are on different branches"; fi
      echo "- Relation: $rel"
      echo
      echo "Commits (first parent):"
      echo
      git log --first-parent --format='- `%h` %s' "$rev_sha...$tgt_sha" | head -n 200
      echo
      echo "Migrations added or removed:"
      echo
      changes=$(git diff --name-status "$rev_sha" "$tgt_sha" -- apps/api/prisma/migrations | sed -n 's#^\([AD]\)\tapps/api/prisma/migrations/\([^/]*\)/migration.sql$#- \1 `\2`#p')
      echo "${changes:-- none}"
    fi
  fi
fi

# --- Verdict ----------------------------------------------------------------------------------------------------
echo
echo "## Problems"
echo
if ((${#problems[@]} == 0)); then
  echo "None found."
  exit 0
fi
printf -- '- %s\n' "${problems[@]}"
exit 1
