# MOD-1a: Validation (2026-11-04)

Branch `feature/mod-1a`, created from `origin/main` c2d8d123, which contains CV3-01a..03 (PR #66). Spec:
[MOD-1a-contracts.md](MOD-1a-contracts.md) rev 2.2. The commits are local; nothing is pushed.

| Part | Commit | Content |
|---|---|---|
| Specs | 649f5b77 | Merge of `docs/modular-configurator` (MOD-00 rev 2.5, MOD-0, MOD-1a, MOD-1b) |
| 1 | 2b497318 | scene-schema + scene-engine: compositions, layout, `COMPOSITION_*` codes, quota counter, share filter, payload test; web issue texts |
| 2 | (this commit) | API: `MODULAR_ENABLED`, catalogue provider (empty in 1a), per-feature flag and copy checks, save-only 422 refusals, `features.modular`, OpenAPI/client. Web: engine `isCustomFurnitureItem`, `settleOnFloor` member skip, `missingSceneCapabilities`, `features.modular` type |

## Environment
- E2E DB `keyif_mod_e2e`: new and dedicated, with all migrations of main applied and the dev seed run.
- Redis DB 13 (unused before) and bucket `keyif-mod`, set in the worktree's `.env` (gitignored).
- The owner approved this setup on 2026-11-04. No other database was touched.

## Checks (run by the implementer, then re-run by the orchestrator)
| Check | Result |
|---|---|
| `pnpm -r typecheck` | 9/9 packages, 0 errors |
| scene-schema vitest | 220/220 |
| scene-engine vitest | 1021/1021 |
| API unit (`apps/api` vitest) | 810/810 (68 files) |
| API e2e: rooms, sharing, custom-furniture-guard, modular-guard (new, 12), config-templates, messaging | 64/64 (6 files), run with `RATE_LIMIT_ENABLED=false LOG_LEVEL=error` |
| Orchestrator re-run: modular-guard + custom-furniture-guard + sharing e2e | 40/40 |
| Web vitest (whole suite) | 1301 passed, 1 skipped |
| ESLint on changed files, `--max-warnings 0` | clean |
| **Payload worst case** (CV3 fixture with 4 placements replaced by 4 × 8 compositions, uuid ids, 40-char keys) | **173,724 B** of 176,947 B (3,223 B headroom); one record 2,989 B |

- **Not run here:** `kitchen-runs.e2e`. It accepts only `keyif_cv3_e2e` or the CI database, so CI runs it.
- **api-client `check`:** it diffs against HEAD, so it is meaningful only after this commit. The client was regenerated with `openapi:export` + `generate`.

## Reviews
- **Part 1, code review: APPROVE WITH CHANGES** (1 major, 4 minor, 3 nits). All were applied. The main fix: with no
  system loaded, a moved group is a BLOCK, which closes a quota gap. The review also confirmed the join maths
  against `joins.py` (B, D, G).
- **Part 2, code/API review: APPROVE WITH CHANGES** (3 minor, 3 nits). All were applied:
  - the docs now describe the M1 behaviour;
  - `/check` reports issues and only save refuses;
  - the provider is called only for scenes with compositions;
  - the web `features` type gained `modular`;
  - two comments were added.
- **Part 2, security review: APPROVE.** It found no exploitable path for quota bypass, flag or capability bypass,
  fail-open, DoS or leakage in 1a. Follow-ups:
  - Hardening (applied): comments, plus a test that a save with an unknown system is refused before the quota
    check.
  - Two findings apply once MOD-1b binds the DB provider (probing non-public systems, and system ids in the share
    view). They are recorded in MOD-1b §6.1.

## Behaviour in 1a
- `MODULAR_ENABLED` is off by default, and no modular system exists yet.
- Any new composition is refused with 422 `COMPOSITION_SYSTEM_UNKNOWN`.
- The web does not declare `modular-v1`, so a design that holds a composition opens read-only.
- MOD-1b provides the DB tables and the provider; MOD-3 provides the editor.
