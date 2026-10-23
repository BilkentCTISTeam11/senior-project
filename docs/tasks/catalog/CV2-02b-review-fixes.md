# CV2-02b — independent review fixes

Date: 2026-10-23. Base `a7b7d2b`, inherited 30-file UI/test diff. The reviewed CV2-02 spec already
defines this behavior; these corrections do not introduce a new architecture or product decision.
Implementation: dedicated Codex %46. No push/PR/deploy. Preserve all WIP and other agents' edits.

## Independent reviews

Both missing reviews are now delivered by successor Codex sub-agents; the original Claude agents
ended on quota without verdict. Full reports:
[Code Reviewer](catalog-context-2026-10-23/CV2-02b-code-review.md),
[Frontend Developer](catalog-context-2026-10-23/CV2-02b-frontend-review.md).
Verdicts: **CHANGES REQUIRED / NEEDS WORK**, no P0/P1. Both reviewers separately ran the existing
targeted web 84 tests/mobile 4 tests and found these tests miss the races below. Existing catalogue,
editor and vendor E2E edits preserve behavior assertions and correctly update obsolete assumptions.

## Required corrections

1. **R1/P2 — async shortcut scope and explicit navigation.** `CatalogSheet.tsx:37–58,123–135`:
   initial empty path produces an unfiltered product query despite `branch`; old all-category cache
   may remain clickable because the infinite hook keeps previous data. Clicking All before the tree
   arrives is later overwritten by branch initialisation. Query the requested branch immediately or
   defer interaction until resolved; record explicit user navigation, and never render actionable
   cards from another query scope. Cover pending tree/early All/cache plus delayed branch response.
2. **R2/P2 — fresh tree display without navigation reset.** Same file stores old node objects in
   `path`, leaving names/children/counts stale through immutable tree refresh or locale change.
   Store navigation identity and derive latest nodes. Preserve free navigation through refetch;
   handle removed paths without resurrecting hidden data. Cover distinct TR/EN labels, changed
   children/counts, stale cached tree missing target followed by fresh data containing it.
3. **R3/P2 — accessible category error on actual picker depth.** `VendorProductEditPage.tsx:742–760`
   removed `Select.error`, losing aria-invalid/aria-describedby/error styling. Pass category errors
   to the relevant visible picker, including no selection/incomplete parent/depth-two leaf paths;
   remove duplicate detached paragraph. Verify rendered invalid state/description and clearing after
   selecting a leaf. Keep empty vendor categories and leaf-only assignment.
4. **R4/P2 — accurate validation evidence.** Correct premature independent-review completion,
   predecessor `.env`/dev reseed/restart attribution, and original exact E2E outcomes: aggregate
   29 passed/1 skipped/2 vendor failures, then separate corrected vendor 2/2. Append fresh checks
   separately; do not label browser emulation phone QA or claim review approval before follow-up.

## Small coverage improvement / boundaries

Add positive category-readiness assertions before negative empty-chip checks in the new category-tree
E2E (Discover, suggestions and Map), so absent rows cannot satisfy the test accidentally. Keep the
existing behavioral assertions. Inherited mobile category-name localisation and broader admin-create
coverage are nonblocking follow-ups, not scope for this fix. Room-type resource strings are present.

## Verification and closure

Run focused new regressions, then lint/typecheck/workspace test and the six affected Playwright specs
together on final code (two workers). Existing e2e database may be reused after read-only checks;
UI fixes do not by themselves require a destructive reset. Only catalogue e2e resources: DB
`keyif_catalog_e2e`, Redis 6, API3101/web5274, bucket `keyif-catalog`. Inspect all DB/storage scripts
before approval, verify temporary process identity before stopping, retain %31/M8 servers.

## Successor follow-up

%46 implemented R1–R4 and meaningful regressions. Original independent successor reviewers inspected
the final fix, separately from implementation self-review:
[code follow-up](catalog-context-2026-10-23/CV2-02b-code-followup.md),
[frontend follow-up](catalog-context-2026-10-23/CV2-02b-frontend-followup.md).
Both approve application corrections. Frontend reran 10 final targeted tests; code inspected actual
workspace/static/E2E logs. The final P3 search-filter positive-readiness ordering is fixed by %46;
the orchestrator inspected the diff and separate final category-tree E2E log (4 passed).

Orchestrator inspected fresh logs: lint/typecheck/workspace tests pass (web230/mobile473);
both full six-spec E2E runs end 31 passed/1 intentional skip. The final test-only assertion reorder
has a separate 4/4 run. Review findings are closed; local commit follows these checks. Exact
sequence and limitations are maintained in CV2-02b-validation.md.
