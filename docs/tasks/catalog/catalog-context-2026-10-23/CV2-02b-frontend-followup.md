# CV2-02b — independent frontend follow-up

Date: 2026-10-23. Reviewer: successor Codex Frontend Developer sub-agent.
Base HEAD: `a7b7d2bca1288a55ef92cf105297988d7fef3a14` plus live uncommitted WIP.
Prior report: `/private/tmp/cv2-02b-independent-frontend-review.md`.

**Verdict: APPROVED for the reviewed frontend corrections. No remaining concrete blocker or new finding.** The final workspace/E2E gates and local commit remain the orchestrator's responsibility; this is not evidence of their completion or permission to publish.

## Findings closed

- **F1 / R1 — closed.** `CatalogSheet.tsx:37–59` stores selected scope as a slug independently of category-tree arrival and supplies the requested branch to the products hook immediately. All/Back/child handlers update explicit scope, so late tree arrival cannot reapply the original shortcut. A missing branch retains its requested query instead of leaking into the whole catalogue. `isPlaceholderData` now hides previous-query cards, pagination and empty-state text while showing loading, preventing cards from the previous category/search scope from remaining actionable. The real React Query regression uses cached data and delayed category/search responses, rather than only a stubbed hook.
- **F2 / R2 — closed.** The breadcrumb and child chips are derived from the latest tree for the selected slug; old CategoryNode objects are no longer retained in navigation state. Immutable name, child and count changes therefore update the open view without locking All or another selected descendant back to the initial shortcut. Missing cached targets can resolve when fresh tree data arrives. Removed/unknown selected targets no longer resurrect stale children: available roots are offered and Back reaches All. Empty targets retain the scoped query and free navigation. Changed branch props reset scope, while same-branch explicit opens continue to reset through the existing session key.
- **F3 / R3 — closed.** The last actually rendered vendor category Select receives the category error, restoring the reusable control's `aria-invalid`, `aria-describedby`, error styling and single identified message. The duplicate detached paragraph is removed. Rendered form regressions cover no category, incomplete parents, depth-one and depth-two leaves, empty categories, path shortening, and clearing the invalid state after a valid selection. The tests assert the error ID association and the lack of duplicate messages, not just text presence.
- **Public-root test readiness improvement — closed.** Discover and Map have positive nonempty-root readiness checks. Search suggestions require the focused searchbox's `aria-expanded=true` and a real nonempty category button inside its containing search form before checking empty roots there, so the Discover chip row cannot satisfy the suggestion assertion. Existing search-filter positive coverage remains. These changes do not weaken product/vendor/editor behavioral assertions.

## Fresh verification performed by this reviewer

- `pnpm --filter @keyif/web test src/editor/sheets/CatalogSheet.test.tsx src/pages/vendor/VendorProductEditPage.test.tsx` — **PASS: 2 files / 10 tests** (7 CatalogSheet + 3 rendered vendor form tests), on the final code inspected here.
- `git diff HEAD --check` — **PASS**, exit 0.

No broad repeated test suite was run. No servers, E2E, browser/native sessions, migrations, seeds, database or storage actions were performed. Application files remained read-only; only this follow-up report was written under `/private/tmp`. The targeted tests establish the covered component behavior; they do not establish physical-phone or manual accessibility QA.

## Documentation and accepted boundaries

The live validation document now correctly separates the quota-failed original reviews, successor reviews, historical 29-pass/1-skip/2-failure aggregate and separate vendor-only 2/2 pass. It corrects the predecessor `.env`/dev provenance. Its final-gates paragraph was still being populated during this review and must be completed from actual results by the orchestrator.

Inherited mobile category-name localisation and broader admin-create UI coverage remain the previously accepted nonblocking follow-ups, outside these corrections. No new concern was found in the unchanged mobile navigation/accessibility or original E2E assertion edits reviewed previously.

## Reviewed file fingerprints (SHA-256)

- `apps/web/src/editor/sheets/CatalogSheet.tsx`: `3632c1a7e6c5fc00237af528c7a20b1778885f12e53c9d16126f617bf40c4dbd`
- `apps/web/src/editor/sheets/CatalogSheet.test.tsx`: `83edcd162b33a03b106b01ead0e03930de7283afa545d754e83e95271c363a64`
- `apps/web/src/pages/vendor/VendorProductEditPage.tsx`: `782e84e5a9bdf9062b0a721cab11a121b6bf7f2ec31cb701de76dacd38245a44`
- `apps/web/src/pages/vendor/VendorProductEditPage.test.tsx`: `47f9a4477bc03c0f3e2f4802805d92011e6546fbc7672adf1a881314678d36c6`
- `apps/web/e2e/category-tree.spec.ts`: `6e73c424da28f0c5b902858edddffaf277c2bbb615988843dd6ffa54573a1f6f`
