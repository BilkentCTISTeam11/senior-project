# CV2-08a1 — Independent code review

Reviewer: Codex Code Reviewer sub-agent. Date: 2026-10-26.
Base: `52a3c82`. Latest verdict: **Phase 1 and final Phase 2 source APPROVE — no blocking findings**.
Phase 1 covers the reviewed data-definition source, generated SQL and pinned execution harness.
Phase 2 API/admin/editor metadata propagation and fixes are reviewed and accepted on the final
snapshot, as recorded below. Final browser/runtime delivery acceptance remains separate.
No database, migration, seed, network, browser or service operation was performed by this reviewer.

## Reviewed source

Read current AGENTS.md, CV2-08a1-support-capability.md and architect A1–A7. Inspected:

- CategoryPlacementRule in apps/api/prisma/schema.prisma;
- live role table, strict optional capability in packages/catalog-manifest/src/schema.ts, and
  support-capability.test.ts;
- separate category-support-v1.json snapshot, genCategorySupport.ts, generated migration
  20261025190000_catalog_support_capability and category-support.test.ts;
- seedPlacementRules and mock-only placement-seed.test.ts;
- /private/tmp/catalog-cv2-08a1/db-check.cjs, referenced 07b-env.cjs, and relevant Prisma configuration;
- implementation phase-1 handback, scoped check logs and preservation evidence.

Only this review document was written. Other agents' edits, main-owned untracked assets and source
files were preserved. The previous interrupted review delivered no verdict; this dated report is the
completed phase-1 review.

## Correctness and compatibility

1. **Default and legacy input:** the new persisted Boolean is NOT NULL/default false. The role input
   uses z.boolean().optional(), so an omitted old field keeps its parsed shape and invalid Boolean
   substitutes are rejected. Seed explicitly resolves absence to false.
2. **Exact policy set:** an independent parsed comparison verified 97 explicit live Booleans,
   exactly the 19 approved true host slugs, and no change to any other role/anchor/origin value versus
   base52a3c82. The separate frozen support snapshot matches the current live role table.
3. **Migration scope:** only true object-role entries produce targeted rows. SQL looks up canonical
   leaves, skips missing/non-leaf categories with NOTICE, adds the default-false column, and upserts
   only approved hosts. Existing conflicts update carries_items/updated_at; anchor/default/fixture
   choices are retained. New host rules use frozen anchors/default plus fixture NONE and obey the
   default-in-allowed constraint. No product, asset, licence or account row is touched.
4. **Historical migrations:** the existing 07a migration, frozen placement v1 snapshot and its
   generator have no git diff. The new pure generator owns its own snapshot/output path and quotes
   SQL literals. Data DML is separated from one-time DDL for an idempotent rollback probe.
5. **Seed preserves admin state:** createMany with skipDuplicates remains the only write; repeated
   seed calls cannot re-enable a previously disabled host. Missing-field false, explicit false and
   true are covered by the new mock-delegate tests.
6. **Behavioral boundary:** at this review snapshot no API runtime, shared engine behavior, editor
   placement or web UI source was changed. New guest placement/relaxed validation is not implied.

The separate frozen snapshot and targeted conflict assignment make the existing admin settings
preservation explicit and reviewable without coupling this slice to the later geometry work.

## Execution harness review

The reviewed db-check.cjs supports only probe/deploy plus the two explicit catalogue DB names. The
referenced environment helper validates loopback/PostgreSQL5432, excludes connection overrides,
allowlists the child environment and clears PG*/NODE_OPTIONS. The runner also checks current_database
and public schema before writes and requires the exact reviewed SQL SHA through its execution gate.

- Probe is e2e-only. It starts a transaction, creates owned temporary shadow tables and sets a local
  search path so the reviewed unqualified SQL operates on those tables. It verifies the exact true
  host set, custom WALL anchors/default and SCONCE preservation, frozen missing-host defaults/NONE,
  excluded false defaults, missing/non-leaf skipping and repeated targeted DML, then rolls back in
  finally. It now reads expected insertion values from the frozen support snapshot directly.
- Deployment first checks all 27 historical rows are completed, not rolled back, uniquely named,
  exactly equal to the old folder set and checksum-matched. Only the reviewed 28th migration may be
  pending. It saves private before evidence, runs only Prisma migrate deploy with the sanitized
  target environment, then checks completed history, exact host flag set, old anchor/default/fixture
  preservation, no unapproved inserted rules and unchanged non-host timestamps.
- The migration child owns a detached process group. Interruption is checked before launch and
  cannot produce a passed result. Bounded TERM/KILL cleanup checks the group's disappearance
  independently of leader exit; evidence is persisted in finally. No shared service is targeted.
- No reset, seed, storage or live deployment command is present. Temp directories/files use private
  modes. An interrupted/partially applied migration must be diagnosed from evidence rather than
  treated as passed or automatically retried with destructive repair.

## Evidence and limits

Independently executed read-only/pure checks: parsed-data comparison described above, current
historical-file git diff inspection, node --check on the reviewed DB harness, and git diff --check:
passed. No application test suite was rerun by this reviewer.

Read implementer-produced logs: phase1-manifest-tests.log reports 3 files/131 tests passed;
phase1-pure-seed-migration-tests.log reports 3 files/13 tests passed, including the historical 07a
byte-equality test. Preservation log reports the eight historical/main-input entry hashes unchanged.
These are inspected implementation execution evidence, not tests newly executed by this reviewer.

| Pinned artifact | SHA-256 |
| --- | --- |
| New migration.sql | `5c0208b0b69e373da833281a0ae901d8c1017c6fcdfa8a3600aa02be2b2b4b67` |
| db-check.cjs (initial approved revision; superseded below) | `11201667681bf801c1d851050f4a553d633c44391b7990badec7e8b182ec4a6f` |
| genCategorySupport.ts | `40229c3e068504890ec6f674d9a6e16609bf1a6f5d00b40788430f94e0276117` |
| category-support-v1.json | `a7d5c2f63830c99a317cb6a8534e7d75b58f623e24930b9401bc7b4314f0541c` |

Root may proceed with the independently reviewed rollback probe and catalogue-only additive migration
after confirming the API/security approval covers the same final harness revision. PostgreSQL and
deployment outcomes still require actual execution evidence. Phase 2 needs fresh review of the
strict raw-Boolean admin DTO, omission preservation/audit, product/server/web propagation, admin UI,
browser fixture cleanup and corresponding runtime checks before the local delivery commit.

## Harness read-type correction follow-up — 2026-10-26

Root reported the first rollback probe failed its JavaScript assertion because node-pg returned the
custom AnchorType enum array as a string (`{WALL}`), whereas the assertion expects a JavaScript
array. Root reports the finally ROLLBACK completed and no public migration was applied. This reviewer
did not execute that run and does not claim an independent PostgreSQL result.

The revised harness casts allowed_anchors to text[] in exactly three read SELECTs: public pre/post
snapshot, first temporary-table probe read and repeated-DML read. The initial SELECT * is expanded
to its existing six columns to apply the cast. This preserves the underlying stored enum array and
write statements while allowing node-pg's built-in text-array parser to produce the expected value.

Independently verified: reversing only those three SELECT edits reconstructs the exact previously
approved11201667 SHA. SQL, write predicates, transaction/rollback, isolation, migration history gates
and owned-process cleanup are unchanged. node --check passed again. **Revised harness APPROVE** for
the same phase-1 scope, with actual probe/deployment outcomes still pending execution evidence.

Current db-check.cjs SHA-256: `c3fb10d211b1c10c36ecbab344e7265531a4ef0f2663872c4935b337aa206431`.
Migration SQL remains `5c0208b0b69e373da833281a0ae901d8c1017c6fcdfa8a3600aa02be2b2b4b67`.
The older harness hash above remains historical. Phase 2 approval is unchanged: pending.

## Phase 2 source review — 2026-10-26, conditional snapshot

Status: **conditional; final snapshot and the findings below must close before final approval**.
Read the application/test delta on base52a3c82, including API/shared helper/product DTOs, generated
OpenAPI/client, server/web ProductDims mapping, admin controller/hooks/UI and new regression tests,
and the two small mobile compatibility edits. No runtime or database command was executed.
CV2-08a1-db-validation.md was read as root-produced execution evidence, not a reviewer-run check.

### Verified source paths

- productPlacement is the single capability resolver: OBJECT, not bundle, explicit rule true;
  missing/false/non-OBJECT/bundle yield false. effectiveAnchors/isMountable logic is unchanged.
- PLACEMENT_CATEGORY_SELECT now fetches the Boolean, reused by cards/detail/batch/member reads and
  DesignsService.catalogFor. The typed editor-product input includes it and each relevant product
  response spreads the helper. The three response DTOs and generated client require the Boolean;
  the admin request field remains optional in OpenAPI.
- Server dims uses the shared resolver, including bundle exclusion. Web dims copies the fetched
  field with a false fallback, and EditorProduct remains optional for old fixtures/DTOs. The sole
  validation.ts delta is an optional interface property; no validator logic or issue code changed.
- RuleDto restores the original raw JSON property before Boolean validation despite implicit
  conversion, skips only undefined, and rejects null/string/number/array/object. Conditional upsert
  spread preserves omission and persists false. Audit includes the resolved stored flag in the same
  existing transaction. Existing ADMIN/catalog authorization and mismatch-count SQL are unchanged.
- Mobile changes only copy the additive detail field into a card and add false to a typed fixture;
  no mobile interaction changes.
- Source tests cover helper resolution without changing anchors/mountability, root/member/card/
  detail propagation, disabled/missing rules, server bundle parity, real web store-to-validator
  mapping with absent false, production-equivalent raw Boolean DTO processing, omission-preserving
  upsert and transactional audit arguments. Test design is consistent with this metadata slice.

### C1 — P2: deletion can fall back to a stale true rule before invalidation finishes

The W1 fix currently clears the submitted category's draft in Rules' delete onSuccess callback.
However, useCatalogMutation in apps/web/src/admin/products.api.ts launches invalidation with
`void qc.invalidateQueries`, so mutation completion does not await the replacement overview. When
the cached rule still has carriesItems=true, clearing the draft selects that old true value again;
save is enabled as soon as mutation pending becomes false. A user recreating the rule before the
GET completes can submit the old true capability, despite successful deletion.

The new resolveDelete unit helper removes the mocked query rule before invoking onSuccess, so it
does not model that interval. Use a bounded fix on the placement deletion path, such as removing
the submitted rule from its query cache or keeping the mutation pending until its invalidation
finishes. Cover deletion success while the previous true query row is still present/delayed, and
retain the existing category-switch and failed-delete cases. No broader admin mutation rewrite is
needed. Finding sent to root before final source acceptance.

### Known web-review fixture finding

The reviewed browser fixture still navigates to /admin/placement, while router.tsx registers
/admin/products/placement. This is the web review's W2 setup blocker and already assigned for
correction; no browser failure is claimed here. W1/W2 and the delayed-invalidation interval must be
checked again on the completed snapshot. Actual browser/visual checks and final pure check results
remain separate execution prerequisites, not inferred from this source review.

### C1 source correction inspected; final regression/snapshot pending

The targeted useDeletePlacementRule hook now awaits cancellation of the exact placement query,
removes only the successfully deleted submitted rule from that query's cache, and awaits catalog
invalidation before its mutation settles. usePlacement propagates the QueryClient AbortSignal to
the API request. These changes prevent both a pre-delete GET restoring stale true data and the
enabled-save interval while an authoritative refresh is pending. Existing 409 invalidation behavior
and failure preservation are retained. Other catalog mutation hooks are unchanged.

This is an appropriate bounded source fix for C1. Final closure still requires the promised real
QueryClient delayed-GET regression and completed snapshot. Root's one-line catalog-seed.spec.ts
correction was also inspected: the existing exact createMany expectation now includes the required
carriesItems:false field for kanepe, with no assertion weakening or application change. Root's
root-api-final-repeat.log reports 25 files/275 passing tests; this reviewer read that log and did
not execute the API suite. Final delivery remains conditional as stated above.

### C1 regression acceptance — 2026-10-26

**C1 closed.** Read AdminPlacementPage.query.test.tsx, the real placement hooks and current page
handlers together. The new test uses an actual QueryClient/QueryClientProvider and real page/hooks,
mocking only transport/auth/layout. Its transport deliberately ignores cancellation and returns the
pre-delete true snapshot late. Assertions prove the cancelled signal, deletion of only the submitted
cached row, preservation of the other category, disabled save while authoritative GET is delayed,
no PUT during that interval, and false recreation only after the completed delete/refetch. The
second success variant preserves another category's edited draft during completion. Failure500
and conflict409 variants retain existing cache/draft and check the original conflict invalidation.

This regression exercises the cache/mutation integration that the original UI-only mock omitted;
it does not mirror the fix using a pre-cleared mock overview. Root/implementer log
review-fix-tests-corrected.log reports the four real-query scenarios plus seven existing UI cases:
2 files/11 tests passed. This reviewer read that evidence and did not rerun tests.

W2 source closure is also verified: admin-support.spec.ts uses /admin/products/placement and
viewport screenshots. The owned fixture now requires rule204 after a successful create and only
permits absent404 if initial setup never created a rule, then always attempts category cleanup.
No existing category/rule, model or storage write is introduced.

The complete application source pass has no remaining blocking code finding. Source acceptance is
**APPROVE, pending the root's completed final-format snapshot check**; browser/runtime outcomes and
the separate API-security/web acceptance remain delivery prerequisites. A read-only snapshot of all
changed/new application files is saved at /private/tmp/catalog-cv2-08a1/code-review-source.json for
that final comparison. The earlier conditional/finding sections above are historical, closed by
this acceptance except for that final snapshot and execution evidence. No final delivery or browser
pass is implied by this source approval.

## Final source acceptance — 2026-10-26

**APPROVE.** Root confirmed the implementer is idle with final
/private/tmp/catalog-cv2-08a1/review-fix-handback.md delivered. The reviewer read that handback; root
then rehashed all 37 application files from code-review-source.json and reported changed=[] after
the last formatting step. The final source is therefore byte-identical to the reviewed snapshot,
whose composite SHA-256 is
`fa7c626609478feaace9b3a18cdf4b6c73688725ac08a7592078104bf7dc0f19`.
This closes the final-format condition above. C1 and the known W1/W2 source findings are closed;
no blocking code finding remains. No source file or test was changed/run by this reviewer during
this final acceptance step.

Root reports full API275 and web282 passing checks, with browser fixture/runner source separately
approved by API-security and web reviewers. Isolated browser execution is next, so this code review
does not claim a completed browser run, visual pass, live deployment or final delivery result.
