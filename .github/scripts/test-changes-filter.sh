#!/usr/bin/env bash
# Tests the path classification of classify-changes.sh. Pure bash, no network, no git needed. Run: bash .github/scripts/test-changes-filter.sh
set -u
here="$(cd "$(dirname "$0")" && pwd)"
fail=0

# expect "<name>" "<verify>/<api>/<mobile>/<docs_only>" "<newline separated files>"
expect() {
  local name="$1" want="$2" files="$3" out got
  out=$(printf '%s' "$files" | bash "$here/classify-changes.sh" --stdin)
  got=$(printf '%s\n' "$out" | sed -n 's/^run_verify=//p;s/^run_api_e2e=//p;s/^run_mobile=//p;s/^docs_only=//p' | paste -sd/ -)
  if [ "$got" = "$want" ]; then echo "ok   $name ($got)"; else echo "FAIL $name: want $want got $got"; fail=1; fi
}

T=true F=false
expect "empty list runs everything" "$T/$T/$T/$F" ""
expect "markdown only" "$F/$F/$F/$T" $'README.md\ndocs/tasks/catalog/CV2-99.md'
expect "docs image + markdown" "$F/$F/$F/$T" $'docs/a/b/shot.png\nAGENTS.md'
expect "docs json feeds a unit test" "$T/$F/$F/$F" 'docs/tasks/catalog/CV2-20-baseline-data/x.json'
expect "web only" "$T/$F/$F/$F" 'apps/web/src/App.tsx'
expect "mobile only" "$T/$F/$T/$F" 'apps/mobile/app/index.tsx'
expect "api only" "$T/$T/$F/$F" 'apps/api/src/main.ts'
expect "worker only" "$T/$T/$F/$F" 'apps/worker/src/x.ts'
expect "infra only" "$T/$T/$F/$F" 'infra/docker-compose.ci.yml'
expect "seed only" "$T/$T/$F/$F" 'seed/catalog.json'
expect "web + docs" "$T/$F/$F/$F" $'docs/x.md\napps/web/a.ts'
expect "web + mobile" "$T/$F/$T/$F" $'apps/web/a.ts\napps/mobile/b.ts'
expect "package change = all" "$T/$T/$T/$F" 'packages/scene-schema/src/index.ts'
expect "lockfile = all" "$T/$T/$T/$F" 'pnpm-lock.yaml'
expect "root package.json = all" "$T/$T/$T/$F" 'package.json'
expect "tsconfig.base = all" "$T/$T/$T/$F" 'tsconfig.base.json'
expect "eslint config = all" "$T/$T/$T/$F" 'eslint.config.mjs'
expect ".env.example = all" "$T/$T/$T/$F" '.env.example'
expect "workflow file = all" "$T/$T/$T/$F" '.github/workflows/ci.yml'
expect "ci script = all" "$T/$T/$T/$F" '.github/scripts/classify-changes.sh'
expect "unknown top-level path = all" "$T/$T/$T/$F" 'newdir/thing.ts'
expect "markdown inside an app is not docs" "$T/$F/$F/$F" 'apps/web/README.md'
expect "docs + package = all" "$T/$T/$T/$F" $'docs/x.md\npackages/jobs/src/a.ts'

# CI mode fallbacks that must run everything (no git needed for these).
for ev in push workflow_dispatch schedule ""; do
  out=$(EVENT_NAME="$ev" BASE_REF=main bash "$here/classify-changes.sh")
  if [ "$out" = $'run_verify=true\nrun_api_e2e=true\nrun_mobile=true\ndocs_only=false' ]; then echo "ok   event '$ev' runs everything"; else echo "FAIL event '$ev'"; fail=1; fi
done
out=$(EVENT_NAME=pull_request BASE_REF="" bash "$here/classify-changes.sh")
[ "$out" = $'run_verify=true\nrun_api_e2e=true\nrun_mobile=true\ndocs_only=false' ] && echo "ok   PR without base ref runs everything" || { echo "FAIL PR no base"; fail=1; }
# A PR whose base ref does not exist: git diff fails, must run everything.
out=$(cd "$(mktemp -d)" && git init -q . && EVENT_NAME=pull_request BASE_REF=nope bash "$here/classify-changes.sh" 2>/dev/null)
[ "$out" = $'run_verify=true\nrun_api_e2e=true\nrun_mobile=true\ndocs_only=false' ] && echo "ok   unresolvable base runs everything" || { echo "FAIL bad base"; fail=1; }

exit $fail
