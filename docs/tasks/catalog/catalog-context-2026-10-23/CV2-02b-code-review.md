# Independent CV2-02b code review

Reviewer: successor Codex Code Reviewer. Date: 2026-10-23.

## Verdict

**CHANGES REQUIRED** for findings 1–2 and the validation-record corrections in finding 3. No critical/high-severity security or data-loss issue was identified in this frontend diff. Finding 4 is a lower-priority correctness improvement. This is an independent review of the inherited implementation, not approval inferred from its implementation report or the quota-failed predecessor reviews.

Reviewed worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, HEAD `a7b7d2bca1288a55ef92cf105297988d7fef3a14`. The reviewed diff is the inherited 30 tracked files, 584 insertions / 75 deletions. Read AGENTS.md, the durable handoff, and CV2-02 sections 7–8, along with the changed source/tests and relevant existing consumers/API contracts. No app source was edited, no server was started/stopped, and no E2E/DB/storage operation was performed. Only this requested review document was written.

## Findings, in priority order

### 1. P2 — A shortcut starts with an unfiltered products query and a late tree response can override explicit navigation

**Evidence:** `apps/web/src/editor/sheets/CatalogSheet.tsx:37–58`, `:123–135`; `apps/web/src/catalog/catalog.api.ts:200–207`.

`path` always starts as `[]`, and `category` is derived exclusively from `path`. The branch effect returns while the category tree is unavailable, but `useInfiniteProducts` remains enabled and receives `category: undefined`. This differs from the former decor lock, which passed its known category slug directly to the products query. It happens on every remount's first render, including a warm-cache shortcut open, and persists while a cold tree request is pending.

**Reproduction A:** Open the whole catalogue once, close it, delay the category/branch product response, then open Decor or Lighting. The new session initially observes/requests the unfiltered catalogue. When the branch path is eventually set, `keepPreviousData` can retain those all-category cards while the branch request is pending. These cards remain actionable because the render/add handlers do not distinguish placeholder/uninitialised data. A shortcut can therefore show and place a product outside its initial branch before the user chooses All.

**Reproduction B:** On a cold editor load, delay `/categories`, open Decor, click **Tümü** while that request is pending, then release the tree response. The All handler only sets `path` to `[]`; it does not record that the user has navigated. `initializedBranch` is still unset, so the effect sets the Decor path and sends the user back to that branch. The spec's explicit All escape is lost to asynchronous initialisation.

**Necessary fix:** Give initial branch resolution an explicit state separate from the navigated path. Use the requested branch slug for the initial products query, or defer that query/card interaction until branch resolution completes. Do not infer the initial whole-tree query from an unresolved empty path. Record explicit All/Back/chip navigation so a later tree response cannot override it. Keep the existing fresh-session reset behaviour and the ability to navigate to the whole tree after initialisation. Avoid retaining unrelated unfiltered placeholder cards during this initial branch transition.

**Missing regression coverage:** The existing `CatalogSheet.test.tsx:40–51` starts without tree data but asserts only the final query after the tree arrives; its mocked products hook never exercises actual React Query cache/placeholder behaviour. Add coverage for the first query before tree arrival, All clicked before tree arrival, and an existing unfiltered cache plus delayed branch response. Verify that no out-of-branch card is actionable during initial shortcut loading. The existing tests still pass despite this issue.

### 2. P2 — Category validation errors are no longer associated with the actual selector

**Evidence:** `apps/web/src/pages/vendor/VendorProductEditPage.tsx:740–760`; `apps/web/src/components/ui/Field.tsx:263–280`.

The diff removes the former `Select.error` prop and replaces it with one unassociated paragraph after the picker grid. The shared Select derives `aria-invalid`, `aria-describedby`, the error element id, and error-border styling from that prop. Consequently, selecting a non-leaf and saving shows an error paragraph, but the actual category select is not marked invalid and does not describe the error to a screen reader. With actual-depth pickers, the old fixed `level === 2` condition is obsolete; removing the association entirely creates a regression whenever a depth-two leaf selector would previously have carried an error and leaves the new shallower cases inaccessible as well. This was also reported by the independent frontend reviewer and was checked directly against the shared Select implementation here.

**Necessary fix:** Route `errors.categoryId` to the relevant displayed picker for the current path (including the first picker when nothing is selected), preserving its invalid/description semantics. Avoid duplicate visual messages if the shared component renders the error. Add a focused component check for invalid non-leaf/empty category submission at the supported selector depths.

### 3. P2 — The validation document records reviews and environment/run evidence inaccurately

**Evidence:** `docs/tasks/catalog/CV2-02b-validation.md:12`, `:19`, `:25`; the durable handoff's real interruption/environment record; `/tmp/cv2-02b-web-e2e-final.log:378–383`; `/tmp/cv2-02b-vendor-e2e.log:16`.

The line stating “Architect and code/web-editor reviews completed” cannot describe the inherited stop point: the original independent Code Reviewer and Frontend Developer reviews failed on quota and delivered no verdict. The current independent reviews must be recorded with their actual findings/follow-up disposition; the 02a architect approval or implementation self-review does not approve the final 02b diff.

The stack paragraph says the copied `.env` still uses a different bucket and that no `.env` changes were made. The recovery record explicitly establishes that original Claude changed the catalogue bucket URL, reseeded catalogue dev, and restarted catalogue pane %31. Do not conflate implementation Codex's narrower activity with all orchestration actions. This review did not read or expose credentials or re-verify live `.env` values; the correction is supported by the already recovered authoritative evidence.

The combined E2E statement also needs the failed run preserved: the main affected run was **29 passed / 1 skipped / 2 failed** (vendor selectors), followed by a distinct corrected vendor run of **2 passed**. “31 passed / 1 skipped” may describe coverage combined across those runs, but it was not one clean uninterrupted run. The existing paragraph omits the two failures from that exact run.

**Necessary fix:** Correct the review status and `.env` attribution, retain the exact per-run outcomes and limitations, and append successor checks with their real scope. Do not describe browser mobile emulation as physical-phone QA. These are pre-commit evidence corrections, not a request for a new environment change.

### 4. P3 — Branch navigation retains old category objects after a tree refresh

**Evidence:** `apps/web/src/editor/sheets/CatalogSheet.tsx:37`, `:42`, `:51–54`, `:121`.

After the first initialisation, the guard ignores every replacement tree for the same `branch`. `path` contains full old `CategoryNode` objects, so its breadcrumb and final node's `children` continue to come from the old tree. Example: initialise a Decor root with child A; refetch an immutable new response in which child A becomes empty and child B gains products. The active shortcut still offers old child A and never shows B until reopened. A fresh localised tree similarly leaves the stored path labels in their previous language. The old decor lock derived its root directly from the current tree, so automatic root-shortcut navigation newly inherits this stale snapshot behaviour.

**Suggested fix:** Store the navigation identity/path separately and resolve its current nodes from `categories.data`, preserving the user's location rather than replaying the initial shortcut on every refresh. Define a reasonable fallback if the currently selected path disappears. Test a replacement tree with new node objects/changed children and counts; the current refetch test uses `[...mocks.tree]`, retaining the same node objects and missing this condition.

## Explicit audit of existing E2E test edits

- **`catalog.spec.ts:58`: acceptable.** The no-sale-note assertion changes Keyif to Renoda. `ProductPage.tsx:244` renders `app.notASeller`, and the existing Turkish translation at `tr.json:105` is already Renoda. The required legal/product behaviour is still asserted; this only fixes an obsolete brand expectation.
- **`editor.spec.ts:72–100`: acceptable.** Selecting the seeded Kubbe Üçlü Avize and Ceviz Çekmeceli Komodin removes the assumption that the first sorted result is a single product. The seed confirms two distinct vendors (`mera-form`, `lal-ev`), valid GLBs, and CEILING/FLOOR anchors; the chandelier has colour variants. No behaviour assertion was removed. The test still checks two vendor subtotals, undo/redo, camera/measurement/menu behaviour, saved item count exactly 2, and reload totals. The conditional variant branch predates this diff. The later arbitrary third-product selection does not change the saved-count assertion because it occurs after the tested save/reload. No assertion weakening identified in these edits.
- **`vendor-products.spec.ts:17–19`, `:63`, `:71–81`: acceptable.** `/admin/vendors` currently returns a paged envelope (`admin-vendors.controller.ts:138–142`) and supports email search (`:278–284`); using `q` plus `items` makes account approval reliable without weakening the approval assertion. The live UI uses a button for New Product. `firstLeafPath` still structurally returns a leaf, so replacing a fixed path length of 3 with a nonempty path correctly supports root/depth-one leaves. The test selects every returned level and adds an assertion that an extra picker is absent. Save, photo upload, publication, deactivation and deletion assertions remain. No weakened leaf-selection requirement identified. The seeded path primarily exercises depth one; the depth-two selector rendering remains a useful additional component-test case rather than grounds to retain the obsolete three-level assertion.

## Other implementation checks

- Fresh catalogue sessions are correctly keyed by `catalogSession` in `EditorPage.tsx:321`. `openCatalog`, `openSheet('catalog')`, and `startReplace` all advance it. Opening another sheet or replacement clears `catalogBranch`; ordinary explicit add/branch opens clear `replaceItemId`. Repeated same-branch and whole-tree opens therefore remount local path/search state. I found no remaining same-branch session-reset bug in the reviewed implementation.
- Vendor selector options follow actual children, not `depth === 2`. `selectCategory` at `VendorProductEditPage.tsx:414–422` clears stale deeper selections and only sets `categoryId` when `children.length === 0`; empty category options remain available. Root, depth-one, and depth-two leaves are supported by the helper. No leaf assignment bug found in the changed selector code.
- Admin chips are based on the admin **own** `roomTypes` response, not public effective tags: `AdminCategoriesPage.tsx:223–249`, `content.api.ts:157–166`, and the API list/detail methods agree. An empty array is a real change and is included by the conditional payload. Create also sends its own selected array. The count uses the admin own array. No accidental ancestor/descendant tag writeback found. The new E2E covers adding a tag to a root; an inherited-tag child and clearing all own tags would better protect this important contract.
- Mobile filters retain a single controlled slug. The selected root is derived recursively from that slug, switching roots replaces the slug/child row, toggling a child returns to its root, and All clears it. Loading the tree later does not mutate the selected slug. Empty public roots and second-row children are filtered; vendor options remain unfiltered. No mobile root/child state-synchronisation defect found within the specified two-row scope.
- The public empty-root filters in Discover, SearchBar, SearchPage, MapPage and mobile home match the agreed scope. Web/mobile room labels include all 13 enum values in both locales. Floor/wall/opening material panels remain outside this implementation as specified.

## Verification actually performed by this reviewer

- `pnpm --filter @keyif/web test src/editor/sheets/CatalogSheet.test.tsx src/editor/editor.store.test.ts src/pages/vendor/categorySelection.test.ts` — **3 files / 84 tests passed**, exit 0.
- `pnpm --filter @keyif/mobile test --runInBand src/__tests__/categoryFilters.test.tsx` — **1 suite / 4 tests passed**, exit 0.
- `git diff --check HEAD` — clean, exit 0.
- Read the existing unit/E2E diffs and relevant historical log summaries. Historical full-suite/E2E results are identified above as inherited evidence, not reruns by this reviewer. No new lint/typecheck/full-suite/E2E/manual/phone check is claimed.

Once findings 1–2 and the validation record are corrected, re-review the concrete fix and run the corresponding regression checks before local commit. Preserve the existing isolation and no-push/PR/deploy constraints.
