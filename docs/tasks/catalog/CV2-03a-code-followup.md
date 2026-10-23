# Independent CV2-03a harness follow-up

Date: 2026-10-23. Reviewer: successor Codex Code Reviewer.

## Verdict

**APPROVE for orchestrator-controlled execution of the exact reviewed isolated catalogue-e2e harness.** All three initial harness findings are resolved in the revised source. No remaining must-fix issue was identified by this source review. This approves the script's code/recovery/isolation design; it does not claim database checks have passed, approve a dev/live migration, or replace the required final runtime/generated/API parity review before local commit.

Reviewed worktree `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, HEAD `fbc41e73437f90d0cf986124fb34c117986141f3`. Read the entire revised `apps/api/test/product-kind.migration-check.ts`, its dedicated Vitest config, updated validation record and current status; production schema/SQL were unchanged from the initial review. The initial complete assessment is `/private/tmp/cv2-03a-code-review.md`.

No app source was edited and no database connection, migration, test execution, client generation, server action or broad check was started. This report is the only write.

## Corrections confirmed

### Safe first-deploy and repeat paths

`product-kind.migration-check.ts:126–177` now distinguishes a genuinely pending migration from an already-applied migration. First deploy requires exactly that migration pending, no target history record and no pre-existing kind type/column/function. It invokes migrate deploy once using the verified local `keyif_catalog_e2e` URL. Repeat mode requires `pending=[]`, skips the deploy command entirely and explicitly logs that its results are **not** original first-deploy preservation evidence.

Both modes reject unfinished/unrolled-back history and validate one exact target history record with the committed SHA-256 checksum, started/finished timestamps, no rollback and applied_steps_count=1 (`:35–44`). The repeat therefore cannot silently accept a modified migration or rerun a successful schema change. No history repair, checksum rewrite, reset, seed or automatic retry was introduced.

Before any fixture, `verifyMetadata()` (`:46–74`) checks the two enum labels/order, public kind column/type/default/NOT NULL, exact validated admission CHECK, enabled unconditional BEFORE UPDATE OF kind row trigger and its attached public trigger function/language/body. The trigger type bitmask 19 corresponds to ROW + BEFORE + UPDATE. The column identity is checked against its actual attribute number. This verifies concrete deployed structure/function logic instead of relying only on history or a matching trigger name.

### Genuine deploy-preservation evidence survives later fixture failures

`product-kind.migration-check.ts:146–171` writes unique/exclusively created mode-0600 before/after JSON evidence artifacts for the first deployment only. They contain fixed DB/schema/migration/checksum metadata, observation timestamps and table fingerprints; no credentials or row payloads. The after artifact records equality, and the code asserts before/after equality inside beforeAll, before metadata checks, Prisma construction and fixture tests. An error later in the suite no longer makes that migration-preservation check unreachable.

Repeat mode takes only a fresh current-run baseline, using it for fixture/no-op cleanup preservation; it creates no first-deploy artifacts and does not overwrite prior ones. If deploy succeeds but the process dies before after-evidence capture, the validation document correctly says that a later successful repeat cannot reconstruct the missing original proof. This is truthful failure handling rather than retrospective proof creation.

### Clone SKU collision removed

The clone expression at `:96–100` explicitly overrides `sku` to SQL/JSON null in addition to unique fixture ids/slugs. It no longer duplicates a representative live vendor SKU subject to `products_vendor_id_sku_live_key`. Existing source rows and production SKU policy are unchanged. The intended later SURFACE admission failure will no longer be masked by an earlier OBJECT fixture's unique-SKU error.

### Malformed URL error sanitised

The parser at `:108–114` catches native invalid-URL errors and throws a fixed configuration message without input/cause. The local-host whitelist, forced e2e pathname, cleared URL search options and actual DB/schema identity assertion still precede DB writes. Captured Prisma output remains suppressed on deploy failure. The specific credential-bearing parser-error finding is resolved without weakening target verification.

## Unchanged checks and scope

The transaction/savepoint recovery and seven real-database cases remain as reviewed initially: DB default without kind, ordinary Prisma default plus nested rollback, exact SURFACE/null/unknown SQLSTATEs, rollback after a later admission failure, immutable-kind rejection and same-kind no-op preservation. Per-fixture UUID/exact-row checks and rollback/finally handling remain; no broad deletion or surface-admission bypass was added.

The dedicated config remains outside ordinary DB-free/unit and API E2E discovery and does not run ordinary E2E global setup. Production SQL still uses the additive OBJECT-only admission gate and immutable-kind trigger; no public route/DTO/consumer work was added. The updated validation record accurately explains first-deploy versus repeat evidence and states that DB execution/generation/API/parity checks are pending.

## Required execution evidence after this gate

The orchestrator can now run the exact opt-in command documented in CV2-03a-validation.md against the guarded local catalogue-e2e database, retain its first-deploy artifacts/log and execute the safe repeat mode as separate constraint-verification evidence. If history, metadata, preservation or a fixture fails, inspect and report that exact state; this review grants no reset/repair/reapply permission.

Record actual results, then perform the planned scoped Prisma generation/lint/API typecheck/unit/OpenAPI-client parity checks and final independent evidence review. Existing dev-schema/generated-client and watcher constraints in the validation record remain for orchestration to handle; no dev service restart or migration was approved here.

**Reviewer verification:** complete revised source/config/document inspection and `git diff --check HEAD` completed cleanly (exit 0). The latter covers the tracked schema diff; new untracked SQL/harness/config were read directly. No executed PostgreSQL, test, API, generation, live-service or deployment success is claimed by this follow-up.

## Final evidence inspection — application review closed

The earlier paragraphs record the pre-execution gate. After authorised execution by the dedicated implementation/orchestration process, I inspected the actual logs, evidence artifacts and completed validation record, without executing any DB/test/server/generation command myself.

**Final verdict: APPROVE the reduced CV2-03a implementation and its recorded verification evidence for the local-commit workflow.** The production SQL/harness source remains within the approved scope and the initial three findings are closed. Update the review-fixes document's remaining historical “Pending” line to reflect this completed evidence review before committing. This application review does not authorise a dev/live migration or certify local development API availability.

### Evidence directly read

- `/tmp/cv2-03a-migration-check.log` ends with **1 file / 7 tests passed**, 977 ms, start 14:46:26 local time.
- `/tmp/cv2-03a-migration-check-repeat.log` independently ends with **1 file / 7 tests passed**, 325 ms, start 14:46:41 local time. Together with the reviewed first/repeat branches, this verifies that the safe already-applied path can execute the real invariant cases instead of failing at the original pending-only guard.
- Read the exact first-deploy evidence pair `/private/tmp/cv2-03a-first-deploy-c5f37a61-3a3c-4ec1-9b61-799a55963fce.before.json` and `.after.json`. Both files actually have mode **0600**. They identify `keyif_catalog_e2e/public` and migration `20261023080000_product_kind_foundation`; timestamps are **2026-10-23T11:46:26.261Z** and **11:46:26.883Z**. Their fingerprints are equal for all seven named tables: products, categories, vendor_profiles, product_images, product_variants, assets_3d and bundle_members. The after artifact records `preservationMatches: true`.
- Independently recomputed SHA-256 from the current migration SQL: **`0e932a6ade08a9d4ba3cba3812b02587ab827b84cf7bb69a63ee98ef6b0d60a6`**. It matches both evidence artifacts' expected checksum. The harness's successful metadata/history cases also assert the actual deployed history checksum and constraint/trigger structure; this review did not reconnect to the database to repeat those queries.
- `/tmp/cv2-03a-prisma-generate.log` confirms Prisma Client **7.10.0** generated into the ignored local generated-client directory.
- `/tmp/cv2-03a-api-unit.log` ends with **7 files / 28 DB-free unit tests passed**.
- `/tmp/cv2-03a-openapi-client-parity.log` contains the API build with **204 files / 0 type issues**, OpenAPI export and API-client generation/check pipeline. A separate read-only `git diff --exit-code HEAD -- packages/api-client` executed by this reviewer completed with exit 0, corroborating no generated public-client contract difference.
- Read `/tmp/cv2-03a-api-typecheck.log` and the quiet API lint log. Their exit-0 outcome is recorded by the orchestrator/completed validation document; their quiet log contents alone are not independent execution-status evidence. I did not rerun these commands.

The migration test logs contain terminal pass summaries but suppress the passing-run console.info mode/path messages. The first-deploy provenance is retained in the unique JSON evidence pair and distinct invocation times, rather than in nonexistent printed mode labels. The completed validation document now explicitly records this limitation accurately.

### What the evidence establishes and its limits

The first-deploy artifacts establish preservation of the entire captured seven-table baseline, with the new kind column deliberately excluded from the product fingerprint and separately asserted OBJECT. Passing real-DB cases establish default/NOT NULL/enum/admission behaviour, exact immutable-trigger rejection, full fixture rollback and same-kind direct SQL no-op preservation. The second run proves repeatability of the corrected constraint-verification path; its session baseline is not retroactively presented as first-deployment evidence.

The generation, scoped API checks and unchanged generated OpenAPI/client diff support the closed schema-only compatibility boundary. No SURFACE row was admitted; no surface authoring, material assets, nullable dimensions, scenes, UI or live behaviour was implemented or certified. No broad web/mobile/browser rerun was warranted by this unchanged scope, and none is claimed.

The current validation record separates script review, first deployment, repeat verification and later generation/static/unit/parity work, records the actual exits/counts/artifacts, and discloses the passing-run logger/config warnings and operational limits. The review-fixes document still describes the evidence phase as pending at the instant read; closing that bookkeeping line and linking this actual final review are the remaining record updates, not unresolved application-source defects.

The local generated-client versus unmigrated dev-schema mismatch remains the orchestrator's separately acknowledged operational task. No dev migration, service restart or health claim is covered by this final application approval. No push/PR/deploy is authorised. This reviewer performed only read-only file/log/hash/diff inspection and report writing during final evidence review.
