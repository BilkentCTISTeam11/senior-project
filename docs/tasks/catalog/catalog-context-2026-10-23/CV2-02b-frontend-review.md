# Independent CV2-02b frontend/editor/mobile review

Date: 2026-10-23
Reviewer: successor Codex Frontend Developer sub-agent, independently reviewing inherited work.
Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`
Base HEAD: `a7b7d2bca1288a55ef92cf105297988d7fef3a14`
Verdict: **NEEDS WORK** before local commit. No P0/P1 issue found. Address the P2 findings below, then review the fix diff and run the targeted regression tests.

## Scope and limits

Read the applicable `AGENTS.md`, `CATALOG-CODEX-HANDOFF-2026-10-23.md`, CV2-02 sections 7–8 and the complete application/test diff against HEAD. Inspected adjacent category API hooks, Sheet/focus handling, editor store lifecycle, vendor form validation, admin write controls, mobile chips/i18n and unchanged lighting E2E assertions.

Application review was read-only. No application files were edited. No servers, browser sessions, E2E, migrations, seeds, databases or object storage were started or changed. Only this review report was written under `/private/tmp`. Findings below are source-derived reproductions unless explicitly described as executed tests. The original Claude quota failures delivered no review verdict; this report is a new Codex review.

## P2 findings

### F1 — An explicit All choice during asynchronous branch loading is overwritten

Location: `apps/web/src/editor/sheets/CatalogSheet.tsx:39–55`, with All handler at line 124.

Reproduction: open the decor shortcut in a fresh session while `/categories` is delayed. The sheet starts with `path=[]`, renders All as active and permits clicking it. Click All before the tree resolves. The handler only calls `setPath([])`; `initializedBranch` remains undefined. When the tree arrives, the effect unconditionally sets the decor path and switches the user's selected whole-tree scope back to decor. The same applies to any explicit navigation available from stale category data before a requested branch is resolved. This violates free All/Back navigation.

The unresolved path also yields `category: undefined` for the initial products query despite an explicit shortcut branch. Cached or fast whole-tree results can therefore be shown while the tree is pending. `useInfiniteProducts` uses `keepPreviousData` (`catalog.api.ts:200–207`), so those unrelated cards can remain clickable after the category parameter changes. This is a user-visible wrong-scope selection risk, not just an extra request. The separate code reviewer identified the same issue; this review confirms its UI/navigation impact by source inspection, without claiming an executed race test.

Minimal fix: model requested initial scope separately from explicit user navigation. Query the supplied branch slug immediately, or gate the products query/rendering until scope resolution; do not expose unfiltered selectable cards as the initial branch result. All/Back/child handlers must mark an explicit user choice so later tree arrival cannot reapply the original shortcut. Do not mark a missing branch permanently initialized before it can be resolved from refreshed data.

Missing meaningful tests: delay tree resolution and verify the initial products scope/cards remain branch-only; click All before resolution and assert it stays whole-tree after arrival; cover stale nonempty cached tree missing the target followed by a fresh tree that contains it. Preserve the current same-branch session reset and All-after-refetch tests.

### F2 — Open shortcut paths retain stale category objects across tree/localisation updates

Location: `apps/web/src/editor/sheets/CatalogSheet.tsx:37–54`.

Reproduction: initialize a decor branch with a child whose `productCount` is 1. Refetch the tree with that child removed/hidden or changed to `productCount=0`. `initializedBranch` matches the unchanged branch, so the effect returns without updating `path`; `chipNodes` is derived from the old node's children. The now-hidden/empty child remains rendered. Names and breadcrumb labels likewise remain from the old localised tree when `useCategoryTree` produces new English/Turkish names. Free navigation must survive a refetch, but preserving complete old `CategoryNode` objects also preserves stale display data. Manual descendant navigation had a related latent snapshot issue before this diff; automatic shortcut initialization now puts even the default shortcut branch into that state.

Minimal fix: retain navigation identity (slugs or IDs), and derive the current breadcrumb/chip nodes from the latest tree. Keep user navigation unchanged on ordinary refetches; refresh names, children and counts independently from initialization. Handle removed nodes consistently without resurrecting their old subtree.

Missing meaningful tests: stay in an initialized shortcut while tree data changes, asserting old/hidden/now-empty children disappear and newly populated children appear; use distinct TR/EN names and assert breadcrumb/chip labels refresh without losing the selected scope or re-locking All/Back.

### F3 — Vendor category errors lose their control association and invalid state

Location: `apps/web/src/pages/vendor/VendorProductEditPage.tsx:742–760`.

Reproduction: leave category incomplete (including a selected parent with an unselected required child), complete other required fields and click Save draft. `validate()` sets `errors.categoryId`, but no rendered Select receives `error`, `aria-invalid` or `aria-describedby`. The new detached paragraph has no live/alert role or association. A keyboard/screen-reader user returning to the category picker cannot identify that field as invalid or hear its error through the control. This is a regression for supported depth-two selections: the previous third Select received `errors.categoryId`. The reusable Select already provides error styling, `aria-invalid` and an error ID/description when passed `error` (`components/ui/Field.tsx:260–281`).

Minimal fix: attach `errors.categoryId` to the last currently rendered category picker (the required unresolved level), or explicitly connect an identified shared error to the relevant control(s). Avoid a duplicate detached copy when using the reusable Select's error UI. Preserve one-/two-/three-picker actual-depth behavior.

Missing meaningful test: submit an incomplete root/child selection, assert the relevant picker is invalid and references the rendered error, select a valid leaf and assert the invalid state clears. Include a depth-two tree to preserve the previous accessibility behavior.

## Non-blocking observations / test improvements

- `apps/mobile/src/catalog/CategoryFilters.tsx:24,27` displays raw `name`; the mobile `useCategories()` hook does not localise `nameEn`. In English mode real root/child category names therefore remain Turkish. This is inherited from the mobile catalogue rather than introduced by the structural refactor; do not claim the new tests establish category-name localisation. They set English but use identical `name`/`nameEn` fixtures. A shared localised-name helper plus distinct-language fixtures would close that existing gap. The new roomType resource strings themselves match the 13 reviewed values in both languages.
- `apps/web/e2e/category-tree.spec.ts:7–20` checks absent empty chips before a positive category-readiness assertion on Discover, search suggestions and Map. An absent category row can satisfy those negatives. Wait for a known nonempty root/suggestion to be visible on each surface before checking empty ones. The search-filter branch already has a positive lighting assertion.
- Add a UI test for room-type chips in the category create form if extending coverage: current admin E2E creates via API and exercises edit/PATCH only. Source inspection found correct `type=button`, `aria-pressed`, own-tag dirty detection and explicit empty-array submission; no concrete create/submit defect found.
- Incoming deeper mobile slugs resolve to the proper root while preserving the original single slug, but only immediate children are offered, as specified. The immediate ancestor child is not selected for a deeper incoming slug; this is a presentational limitation, not a new blocker or request to add another row.

## Reviewed behaviors with no additional finding

- Asynchronous undefined→tree branch resolution builds the complete root-to-target breadcrumb, including deeper targets. Empty branch targets can show the empty state and retain All/Back. Empty ordinary chips are filtered by count. Above F1/F2 are the remaining lifecycle/refetch exceptions.
- `catalogSession` increments on every explicit whole-tree/branch/replacement open and is used as the CatalogSheet key. Repeated same-branch opens remount navigation/search state. `openCatalog` exits replacement; `openSheet` and `startReplace` clear the branch. Existing anchor-mode query and bundle/current-product exclusions remain intact. No additional replacement state leak found by source inspection.
- Decor retains its rail menu key and dialog title; lighting retains its existing menu/dialog name and opens the lighting branch through the new localised action. Floor/wall/ceiling/openings behavior is outside this change.
- Nonempty public root filtering is present in all four named web surfaces and mobile home. Vendor category helpers retain empty categories and support root leaves, depth-one leaves and depth-two leaves without phantom pickers; the lighting root check remains intact.
- Admin room-type edits send only changed own tags, include explicit clearing, preserve read-only write guards, and show compact own-tag counts. New labels exist in TR/EN.
- Mobile root/child changes preserve one slug, allow child→parent→All, switch child rows on root change, hide empty rows and use the existing minimum 44px Chip with button role and selected accessibility state. No native screen-reader/device check was performed.

## Audit of changed existing E2E assertions

- `catalog.spec.ts`: Keyif→Renoda disclaimer expectation matches the current copy. It still asserts the disclaimer, placement action, dimensions and vendor navigation.
- `editor.spec.ts`: selecting the named single chandelier and single nightstand avoids a four-item bundle determined by sort order. It still requires two distinct vendors, nonzero running total, two vendor subtotals, undo/redo, save/reload and exactly two saved items. No weakened placement assertion was introduced. This is more seed-name-coupled, but deterministic and meaningful for the intended flow.
- `vendor-products.spec.ts`: pending-vendor lookup now consumes the actual paginated `items` shape and searches by email; New product now targets the actual button; selector traversal follows the actual leaf path and asserts the next obsolete picker is absent. Publish/deactivate/delete checks remain. Replacing the fixed length-3 expectation is correct for the reviewed variable-depth contract.
- `lighting.spec.ts` is unchanged against HEAD. The mobile canvas-color skip and numerical color/brightness assertions were already present; this diff does not weaken them.

## Fresh executed checks

1. `pnpm --filter @keyif/web test src/editor/sheets/CatalogSheet.test.tsx src/editor/editor.store.test.ts src/pages/vendor/categorySelection.test.ts` — PASS: 3 files, 84 tests.
2. `pnpm --filter @keyif/mobile test --runInBand src/__tests__/categoryFilters.test.tsx` — PASS: 1 suite, 4 tests.
3. `git diff HEAD --check` — PASS (exit 0).

These passing tests do not cover F1–F3 and do not establish browser/native/manual QA. No full lint/typecheck/workspace suite or E2E was rerun by this reviewer.

## Validation-document prerequisite

`docs/tasks/catalog/CV2-02b-validation.md` still prematurely claims independent reviews completed and inaccurately describes `.env` provenance. Correct this as already recorded in the takeover handoff. Record the recovered aggregate as 29 passed / 1 skipped / 2 failed, followed by a separate vendor-only 2/2 pass; the 31 passing cases come from separate runs, not a single uninterrupted passing aggregate. Keep original results historical and label fresh checks separately. No claim of physical-phone QA is justified by mobile Playwright emulation.
