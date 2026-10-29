# CV2-05a2 — owner decisions and review-fix validation

Date: 2026-10-24. Base HEAD: `1501784703e08e896214d7555d127fca7cf81f34`.
Orchestrator: **Claude** (%29); implementation: Codex (%30). Status: **ready for review**, uncommitted.
Binding architecture: owner decisions A1–A7. Review: independent **Code Reviewer**, changes requested
in `CV2-05a2-review-fixes.md`; F1–F6 are applied below. No fresh reviewer approval is claimed.

## Resulting behavior

- Additive `20261024090000_catalog_kirlent_leaf` follows the ProductKind foundation. It raises for a
  missing dekorasyon, non-root dekorasyon (depth distinct from 0 or parent not null), or a conflicting
  existing kirlent parent. It inserts only the new leaf, uses parent depth + 1, sortOrder 9 and
  ON CONFLICT DO NOTHING. Correct existing rows/admin edits are untouched. No broad update/delete.
- Seed contains 114 categories / 97 leaves, adding Kirlent ve Minder / Cushions under dekorasyon,
  LIVING/BEDROOM/KIDS/OUTDOOR. Generic seed validation accepts the row; count/name/metadata assertions
  are updated. CV2-02 §9.1 records the additive M8 merge requirement. The original frozen 113-row
  input and generated catalog_v2_tree SQL remain byte-unchanged.
- Kirlent allows floor/surface, default floor. Every surface origin is bottom-centre for all three
  sources. Unknown ceiling conventions still block. Disallowed source mounts use an allowed default
  with non-blocking `information: [{code:"mount_overridden",from,to}]`; allowed mounts are retained.
  Processed facts take mount precedence for SAM/fixtures; ABO keeps its category default. Editor
  surface hosting remains outside this task.
- ABO/SAM eviye→evye alias changes only category mapping. Original lists, model/upstream identities,
  opaque family keys/registry membership are preserved. Fixture taxonomy is not implicitly aliased.
- Selection policy revision 2 uses explicit reviewed ABO IDs B073P1RDKL/B075HXBCKQ/B075YLTF7Q and
  SAM roller-blind. It records the reason `owner 2026-10-24: openings (CV2-04)` and excluded identities.
  For datasets containing the policy candidates, the matched source set must equal the reviewed set:
  an extra curated curtain, missing reviewed choice or retagged reviewed curtain raises
  selection_exclusion_mismatch. Unrelated partial/synthetic datasets remain supported. Other selected
  invalid/opening records still block; mismatched selection flags still fail. Facts do not determine
  selection artifact hashes.
- The 29-row nominal evidence file removes roller-blind and records owner provenance. Optional
  provenance is backward compatible at schemaVersion 1. --nominal-evidence retains exact-byte hash,
  kind, identity and value checks; missing processed basis is not invented. Per-axis 5% / 5mm checks
  are unchanged. A should scale uniformly, regenerating instead of stretching when proportions differ
  by more than 10%; the importer never rescales geometry.
- Turkish name/description are optional, including empty description. Present nameTr is never
  debranded and blocks when branded. Fallback debrands source copy and humanises SAM/fixture slugs;
  unusable output yields public_name_unusable. One Unicode whole-word matcher strips/blocks the
  existing tokens, amazon\s*basics and marque/marca/marchio/marke + Amazon; riveted stays intact.
  Tidy collapses separator runs and removes spaces before commas. Branded descriptions still block.
  A stored publicName differing from recomputation yields public_name_mismatch.
- taxonomyBlockers describes selected taxonomy/role failures, taxonomyQuarantine the unselected
  equivalents. Their total/selected counts are now unconditional within the already-filtered sets.

## Review fixes and regression tests

| Fix | Evidence in tests                                                                                                                                                                                                                                                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Nine exact source/expected name samples cover Amazon Basics, Marque Amazon - Movian and King , Gray. A fixture copy of all 215 curated ABO names has no denylisted tokens, separator runs or spaces before commas. Five locale/token cases verify the same matcher blocks provided nameTr and strips fallback. |
| F2  | Three exact reviewed ABO IDs replace the category-wide exclusion. Positive exact-match case plus fourth curtain, missing choice, empty reviewed choices, retagged reviewed ID and changed roller-blind status all fail closed.                                                                                 |
| F3  | SQL contract test requires the non-root dekorasyon RAISE guard before INSERT, including null-safe depth comparison.                                                                                                                                                                                            |
| F4  | Altered stored publicName blocks; an exact stored name passes; a stale name after source fallback changes blocks.                                                                                                                                                                                              |
| F5  | Existing worker CLI test verifies selected taxonomyBlockers stays empty while an excluded opening remains explicitly quarantined.                                                                                                                                                                              |
| F6  | Full 33-row SAM fixture identifies exactly the eight selected overrides by model ID. Eligible ok inputs yield eight overrides; full input also retains the two unselected review-row overrides required by A2.                                                                                                 |

The eight selected override IDs are microwave-solo-20l, microwave-grill-25l, toaster-oven,
coffee-maker-drip, coffee-machine-espresso, hob-induction-portable, hob-ceramic-77 and faucet-basin.
They all record floor→surface. Two additional unselected review rows (toaster-2-slot,
sink-kitchen-steel) also use the generic A2 rule; no mount behavior was silently removed to change the
count. All fixture copies are prepared for the implementation commit and require no A assets in CI.
A's source files were only read; their hashes remain unchanged.

## Final checks actually executed

All pnpm commands use `pnpm --config.verify-deps-before-run=false`. Every final command below exited 0;
no install or dependency repair. Logs and verification outputs are private /tmp files, mode 0600.

| Scope                 | Command after that prefix                                                                                                                                   | Result                    | Evidence                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------- |
| Package build         | `--filter @keyif/catalog-manifest build`                                                                                                                    | ESM/CJS/declarations PASS | `/tmp/cv2-05a2-review-package-build.log`       |
| Package typecheck     | `--filter @keyif/catalog-manifest typecheck`                                                                                                                | PASS                      | `/tmp/cv2-05a2-review-package-typecheck.log`   |
| Package unit          | `--filter @keyif/catalog-manifest test`                                                                                                                     | **106 passed**            | `/tmp/cv2-05a2-review-package-tests.log`       |
| Worker build          | `--filter @keyif/worker build`                                                                                                                              | PASS                      | `/tmp/cv2-05a2-review-worker-build.log`        |
| Worker typecheck      | `--filter @keyif/worker typecheck`                                                                                                                          | PASS                      | `/tmp/cv2-05a2-review-worker-typecheck.log`    |
| Worker unit           | `--filter @keyif/worker test`                                                                                                                               | **80 passed / 8 files**   | `/tmp/cv2-05a2-review-worker-tests.log`        |
| API seed/catalog unit | `--filter @keyif/api test src/catalog prisma/seed`                                                                                                          | **62 passed / 6 files**   | `/tmp/cv2-05a2-review-api-catalog-tests.log`   |
| Scoped lint           | `exec eslint packages/catalog-manifest apps/worker apps/api/src/catalog/catalog-seed.spec.ts apps/api/prisma/seed/catalog-kirlent.test.ts --max-warnings 0` | PASS                      | `/tmp/cv2-05a2-review-lint.log`                |
| API schema export     | `--filter @keyif/api openapi:export`                                                                                                                        | PASS, preview mode        | `/tmp/cv2-05a2-review-api-client-export.log`   |
| Client generation     | `--filter @keyif/api-client generate`                                                                                                                       | PASS                      | `/tmp/cv2-05a2-review-api-client-generate.log` |
| Client parity         | `git diff --exit-code -- packages/api-client`                                                                                                               | no changes                | `/tmp/cv2-05a2-review-api-client-parity.log`   |
| Diff/frozen inputs    | `git diff --check`; frozen input/SQL comparison                                                                                                             | PASS, unchanged           | terminal                                       |

API tests emit the existing Vite native-config compatibility warning but pass. No DB-backed/e2e test
was selected. Migration tests inspect its SQL contract and guard placement/literal parity; the frozen
migration byte-equality test still passes. This is **not PostgreSQL execution** or a claim about a live
migration. No migration or seed was run. OpenAPI export uses preview mode without provider lifecycle
execution; no DB or network operation was performed.

## Repeated real-list dry-run, no processed facts

Executed `node /tmp/cv2-05a2-dry-run.cjs` against the final compiled CLI. Verification runner exit 0;
selection bootstrap exit 0; both dry-runs exit **2** for missing facts. Exact source bytes were copied
into a fresh private /tmp root with nominal evidence, without processed facts/fixture manifest/assets.
Expected totals are verification assertions only, not product-code checks.

| Observed input/result                 |                             Count |
| ------------------------------------- | --------------------------------: |
| Mapped ABO / families / curated input |               7,515 / 4,779 / 215 |
| SAM input                             |                                33 |
| Normalized / blocked / admitted       |             **7,548 / 7,548 / 0** |
| Selected ABO / SAM                    |                      **212 / 29** |
| Selected / selected blockers          |                     **241 / 241** |
| Explicit revision-2 exclusions        | 3 reviewed ABO IDs + roller-blind |
| Selected taxonomy blockers            |                             **0** |
| Canonical kirlent records             |                               222 |
| Informational mount overrides         |         10 total / **8 selected** |

Every record contains facts_missing; seedAdmissible=false, no selection_mismatch. No kirlent, eviye
or selected opening taxonomy blockers. Quarantine preserves perde 17 and stor 1, all unselected.
Processed status remains unknown without facts; all remote SAM photos remain uninspected. Missing
fixture inputs are not invented and their eventual opening candidates need separate review.

Evidence: `/tmp/cv2-05a2-dry-run-evidence.json`, `/tmp/cv2-05a2-review-dry-run.log`, and
`/tmp/cv2-05a2-real-04cEqH/`. Exact CLI argument arrays, source hashes, policy/exclusions and counts
are retained there. Repeated manifest/report/registry files are byte-identical, all mode 0600.
Original four list hashes and handoff hash match `/tmp/cv2-05a-source-before.json` before/after;
original frozen tree and SQL match HEAD bytes.

## Limits and handoff

No DB migration/seed/e2e, network, SSH, ai-server, R2/storage, paid endpoint, service change, commit,
push or deploy. No real asset, physical size, appearance, orientation or licence sufficiency verified.
Previous bundle provenance is historical: rebuild only after review and commit before any owner
server run. The descriptor-converter stop gate remains open. Independent Code Reviewer re-review is
for the orchestrator; this implementation reports evidence without claiming that approval.

## Local migration run (orchestrator Claude, 2026-10-24)

`prisma migrate deploy` applied `20261024090000_catalog_kirlent_leaf` to `keyif_catalog_e2e` and dev `keyif_catalog` (catalogue-only local DBs): `kirlent` under `dekorasyon`, depth 1, sort 9, rooms LIVING/BEDROOM/KIDS/OUTDOOR. Re-running the SQL on e2e was a no-op. Dev API: 17 roots / 97 leaves. Live (renoda.app) only through a reviewed PR + deploy with the owner's go.
