# OPS-01 R2 — explicit END_USER plan for the imported owner account (implementation task)

Worktree: `/Users/ulasctmac/projects/keyif-mobile` (branch feature/mobile-m7, HEAD 47fc97e).
Tool: `tools/ops/owner-import/{cli.mts,core.mts,core.test.mts,README.md}`. Spec:
`docs/tasks/mobile/OPS-01-owner-content-import.md`.

## Decision (owner, 2026-10-24)

The owner has 9 rooms and 9 designs. The default END_USER plan (`user_free`) allows 1 room and 1 design. The
owner authorised assigning a higher plan to **the owner's own imported account**. The app already lets a user switch
plans with no payment: `POST /users/me/plan` → `EntitlementsService.switchUserPlan` (main
`apps/api/src/entitlements/entitlements.service.ts:106`). It cancels the active subscriptions and creates one
on the chosen END_USER plan with `aiAllowanceRemaining = plan.aiAllowance`. The import must produce exactly
the state that switch would produce. Chosen plan: `user_premium_annual` (seed: 10 rooms, 30 designs,
capture and AI enabled).

## Required change

1. **`snapshot` stage.** Read an optional plan code from `KEYIF_IMPORT_PLAN_CODE`.
   - It must match `^[a-z0-9_]{1,64}$`.
   - Unset: keep today's behaviour exactly. Select the single default END_USER plan, or fail with
     `DefaultPlanAmbiguous`.
   - Set: select `id, code, room_quota, design_quota, ai_allowance` from `plan_definitions` where
     `code = $1 AND audience = 'END_USER'`. Use a parameterised query. Anything other than exactly one row
     fails with `ImportPlanUnknown`.
   - Store `code` and a `source: 'default' | 'explicit'` in `CatalogSnapshot.plan`, and emit both.
2. **SQL (`generateSql`).** The generated SQL re-checks the plan inside the transaction:
   - Explicit: `SELECT … INTO STRICT … WHERE id = <id> AND code = <code> AND audience = 'END_USER'`.
   - Default: today's two default checks, unchanged.
   - Both: the subscription insert stays as is (`gen_random_uuid()`, `ACTIVE`, `expires_at NULL`,
     allowance = plan allowance).
   - Use literal quoting through the existing `literal()` helper. Add no `ON CONFLICT`.
3. **Quota report (`build`).** Uses the selected plan, as today. Add the plan code to the `quota` emit line.
4. **`verify`.** Additionally assert that the single subscription's plan `code` equals the snapshot plan code.
   Error: `VerifyPlanMismatch`.
5. **`apply` regenerate-and-compare** must still detect any change; the snapshot file feeds it, so nothing
   bypasses it.
6. **Tests (`core.test.mts`).**
   - explicit plan SQL contains the id+code+audience check and no `is_default` predicate;
   - default plan SQL is byte-identical to before, using the existing fixture snapshot;
   - a plan code with quote or SQL characters is rejected by the validator;
   - the quota line is computed against the explicit plan.
   - Run the tool's test command from the README, plus the repo typecheck/lint that covers `tools/ops`, if one
     exists.
7. **README.** Document the variable and the owner decision in one short section. Append an "R2" section
   to the spec file with implementation notes.

## Local dry run (authorised DB only)

After the tests pass, re-run the documented local dry run against `keyif_ops_import` only, with
`KEYIF_IMPORT_PLAN_CODE=user_premium_annual`. The source export is `keyif_mobile`, read-only, exactly as the
README documents. Record in the spec:
- the counts;
- the plan code;
- `rooms_over_quota`/`designs_over_quota` (expected 0);
- the verify result.

Never touch `keyif_mobile` beyond the existing read-only export. No other DB, no live, no R2, no network
writes.

## Restrictions

- Edit only the four tool files and the spec append.
- Preserve unrelated changes; `docs/tasks/ORCHESTRATOR-*.md` are not yours.
- No commit, push, deploy or migration.
- Report in Turkish: changed files, test output, dry-run numbers and open questions.

## Review fixes (independent review, Grok 4.7, verified by the root, 2026-10-24)

Verdict GO for safety; three test-adequacy gaps must be closed before commit:

1. **The validator is untested.** `core.test.mts:388` tests a copied regex, not the code. Move the
   plan-code validation into an exported `core.mts` function, e.g. `parsePlanCode(value)`, that returns
   the code or undefined, or throws `ImportPlanCodeInvalid`. `cli.mts` must use it. Tests call it with
   valid, empty, quote, semicolon, uppercase, 65-character and unicode values.
2. **The default SQL is not compared byte-for-byte.** `core.test.mts:378` only checks substrings. Add a
   golden comparison:
   - generate the default-path SQL from the existing fixture with the **pre-R2** `core.mts` (git
     `47fc97e`, e.g. a one-off script that runs `git show 47fc97e:tools/ops/owner-import/core.mts`);
   - commit the resulting `.sql` string as a test fixture, or as its sha256 if size matters;
   - assert that the R2 default-path output is byte-identical to it.
3. **The quota test duplicates the arithmetic.** `core.test.mts:402` never runs `build`. Extract the
   quota computation that `build()` emits (plan code, rooms/designs, quotas, over-quota counts, null =
   unlimited) into an exported `core.mts` function. `build()` must call it. Test it for explicit plan,
   default plan, null quotas and exceeded quotas.

Re-run the tests, eslint and `git diff --check`. No new dry run is needed unless the SQL output changes;
if it does, report it. Report in Turkish.
