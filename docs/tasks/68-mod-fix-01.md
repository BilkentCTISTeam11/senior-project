Status: done — Codex did part A and started B before its usage limit; Claude finished B and did E, a Claude sub-agent did C+D (see commit messages)

# 68 — MOD-FIX-01 implementation (one part per dispatch)

Spec: `docs/tasks/catalog/MOD-FIX-01-test-findings.md` rev 2. Branch `fix/mod-findings` in
`/Users/dilara/Desktop/Senior Project-worktrees/mod` (already checked out). Implement **only the part named in the
dispatch** (A, B, C, D or E), exactly as the spec says, then stop.

## Rules
- Run checks **one at a time, never in parallel**, only the scoped ones in the spec's "Checks per part". Never run the
  full web / api / engine suites, never `pnpm -r` anything except `pnpm -r typecheck`, and only after the needed
  package builds have finished.
- Do not restart or kill the dev servers (tmux `renoda:mod` panes; API 3301, web 5474). Do not touch any database.
- No commits, no push. Do not edit `.env`, `pnpm-lock.yaml`, migrations, or files outside the part's scope.
- Tests are part of the part: add/adjust the tests the spec lists.
- If the spec is wrong or ambiguous against the code, stop and say so in the report instead of improvising.

## Report
Append a section `## Part <X>` to `docs/tasks/68-mod-fix-01.report.md`: files changed, what each change does, the exact
check commands with pass/fail counts, and open questions. Then print `REPORT READY: 68-<X>`.
