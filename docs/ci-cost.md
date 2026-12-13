# CI cost: which jobs run when

The `CI` workflow (`.github/workflows/ci.yml`) starts with a small `changes` job that runs
`.github/scripts/classify-changes.sh`. It diffs the pull request against its base branch (three-dot, merge base, plain
`git`, no third-party actions) and decides which of the three real jobs are needed. A full run costs about 42 runner
minutes (verify ~27, api-e2e ~8, mobile-export ~7 on a hosted 2-core runner).

## What runs when

| Changed paths                                                   | verify | api-e2e | mobile-export |
| --------------------------------------------------------------- | :----: | :-----: | :-----------: |
| Only docs: `*.md` / images under `docs/`, root `README.md`, `AGENTS.md`, `CLAUDE.md`, `LICENSE`, `THIRD_PARTY_NOTICES.md` | skip | skip | skip |
| Other files under `docs/` (JSON baselines etc., read by a unit test) | run | skip | skip |
| `apps/web/**`                                                   |  run   |  skip   |     skip      |
| `apps/mobile/**`                                                |  run   |  skip   |      run      |
| `apps/api/**`, `apps/worker/**`                                 |  run   |   run   |     skip      |
| `infra/**`, `seed/**`, `tools/**`                               |  run   |   run   |     skip      |
| `packages/**`, lockfile, root `package.json`, `tsconfig*`, `eslint.config.mjs`, any other root file, `.github/**` (workflow or scripts), `.env.example`, `ml/**`, any new/unknown path | run | run | run |
| Push to `main`, `workflow_dispatch`, diff cannot be computed, empty diff | run | run | run |

Mixed changes take the union (for example web + mobile runs verify + mobile-export). Any path the script does not
positively know to be irrelevant to a job runs everything.

Skipped jobs are reported as "skipped" (not failed). If the `changes` job itself fails, the other jobs run anyway
(`needs.changes.result != 'success'`). If a branch protection rule requires these checks, GitHub counts skipped as passing.

## Forcing a full run

Actions tab -> CI -> "Run workflow" (`workflow_dispatch`) on the branch: always runs all three jobs. Pushing to `main`
also always runs all three.

## Expected savings (estimates from the job durations above, not measured)

| PR type                | before | after  | saved  |
| ---------------------- | -----: | -----: | -----: |
| docs only              | ~42    | ~1     | ~41    |
| web only               | ~42    | ~28    | ~14    |
| mobile only            | ~42    | ~35    | ~7     |
| api / worker / infra   | ~42    | ~36    | ~6     |
| packages / lockfile / root config | ~42 | ~43 | 0 (+1 for `changes`) |

Savings depend on the mix of PRs; docs-only and web-only PRs are where most minutes are saved. Further savings would need
splitting the verify job (lint / typecheck / unit tests per workspace), which this change does not do.

## Tests

`bash .github/scripts/test-changes-filter.sh` exercises the classification on example file lists and the CI-mode
fallbacks (no network). Run it after editing `classify-changes.sh`; the script change itself triggers a full CI run.
