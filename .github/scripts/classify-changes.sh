#!/usr/bin/env bash
# Decides which CI jobs a change needs. Pure bash + git, no third-party tools.
#
# Usage:
#   classify-changes.sh            compute the changed files from the CI event (env below), print outcomes
#   classify-changes.sh --stdin    read the changed file list (one path per line) from stdin (used by the test script)
#
# Env (CI mode): EVENT_NAME, BASE_REF (PR base branch name).
# Output (stdout, key=value lines, appended to $GITHUB_OUTPUT by the workflow):
#   run_verify, run_api_e2e, run_mobile, docs_only   each "true" or "false"
#
# Rule of thumb: ANY doubt runs everything. Only paths that are positively known to be irrelevant to a job skip it.
set -u

all_true() {
  printf 'run_verify=true\nrun_api_e2e=true\nrun_mobile=true\ndocs_only=false\n'
}

classify_list() {
  local verify=false api=false mobile=false any=false path
  while IFS= read -r path || [ -n "$path" ]; do
    [ -z "$path" ] && continue
    any=true
    case "$path" in
      # Text docs: no job reads them (a unit test reads docs/**/CV2-20-baseline-data JSON, so non-text docs fall through below).
      docs/*.md | docs/*/*.md | docs/*/*/*.md | docs/*/*/*/*.md | docs/*/*/*/*/*.md) ;;
      docs/*.png | docs/*/*.png | docs/*/*/*.png | docs/*/*/*/*.png | docs/*/*/*/*/*.png) ;;
      docs/*.jpg | docs/*/*.jpg | docs/*/*/*.jpg | docs/*/*/*/*.jpg | docs/*/*/*/*/*.jpg) ;;
      docs/*.svg | docs/*/*.svg | docs/*/*/*.svg | docs/*/*/*/*.svg | docs/*/*/*/*/*.svg) ;;
      LICENSE | README.md | AGENTS.md | CLAUDE.md | THIRD_PARTY_NOTICES.md) ;;
      # Other docs files (JSON baselines etc.) can feed unit tests: verify only.
      docs/*) verify=true ;;
      # Web app: only the whole-repo verify job covers it (Playwright e2e is not part of CI).
      apps/web/*) verify=true ;;
      apps/mobile/*) verify=true; mobile=true ;;
      apps/api/* | apps/worker/*) verify=true; api=true ;;
      # Backend-side tooling, compose files, seed data and ops scripts: lint/typecheck/tests plus the live stack.
      infra/* | seed/* | tools/*) verify=true; api=true ;;
      # Everything else is shared or unknown: packages/**, lockfile, package.json, tsconfig, eslint config,
      # .github/**, .env.example, root dotfiles, ml/**, any new top-level path. Run everything.
      *) verify=true; api=true; mobile=true ;;
    esac
  done
  if [ "$any" = false ]; then
    all_true   # empty list = could not tell what changed
    return
  fi
  local docs_only=false
  if [ "$verify" = false ] && [ "$api" = false ] && [ "$mobile" = false ]; then docs_only=true; fi
  printf 'run_verify=%s\nrun_api_e2e=%s\nrun_mobile=%s\ndocs_only=%s\n' "$verify" "$api" "$mobile" "$docs_only"
}

if [ "${1:-}" = "--stdin" ]; then
  classify_list
  exit 0
fi

# CI mode. Push to main, manual runs and anything unexpected always run everything.
if [ "${EVENT_NAME:-}" != "pull_request" ] || [ -z "${BASE_REF:-}" ]; then
  all_true
  exit 0
fi

# Three-dot diff = changes since the merge base with the PR's base branch. --no-renames lists both old and new paths.
if ! files=$(git diff --name-only --no-renames "origin/${BASE_REF}...HEAD" 2>/dev/null); then
  echo "::warning::could not compute the diff against origin/${BASE_REF}; running everything" >&2
  all_true
  exit 0
fi
printf '%s\n' "$files" | classify_list
