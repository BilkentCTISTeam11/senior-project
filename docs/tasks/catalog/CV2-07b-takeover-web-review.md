# CV2-07b independent web/editor source review

Date: 2026-10-25. Reviewer: independent Codex web/editor agent.
Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`; branch: `feature/catalog-v2`;
HEAD: `b1a876ec204108fe9426d090284a343732539ff8` plus inherited uncommitted CV2-07b WIP.

## Verdict and limits

**Source approval with two non-blocking UX nits below.** No P0/P1/P2 placement, save, focus-trap or
editor-shortcut blocker found in the reviewed web/editor source. U1/U2 are independently accepted at
source level, and U3–U8 are implemented. Final delivery acceptance still requires the isolated actual
browser/API/worker run and visual inspection; this report does not certify those.

Read AGENTS.md, the current second-takeover handoff, binding CV2-07b §6 D1–D13, review-fixes U1–U8 /
C1–C8, and validation. Historical validation claims are inherited records, not this reviewer's results.
This review ran no tests, browser, server, worker, DB, storage, pane or paid endpoint operations, and
made no repository changes. Only this report under `/private/tmp` was written. FLOOR ↔ WALL only;
SURFACE hosting / CV2-08 and SearchPage remain outside scope.

## Findings

### W1 — P3: a resolved disabled reason can remain displayed after undo

Source: `apps/web/src/editor/three/MountSwitch.tsx:52`, `:75–82`, `:144–147`;
`PlacedItemMesh.tsx:125` keeps SelectionToolbar keyed by item.id.

Concrete source-derived repro in a 4 × 3 m room:
1. Select a FLOOR product allowing FLOOR and WALL, narrower than a room wall.
2. Replace it with a dual-anchor product wider than every room wall. This replacement is allowed by
   the current anchor guard; any size validation issue is separately displayed.
3. Tap the disabled WALL option: the noWall status is stored in component state.
4. Press Ctrl/Cmd+Z while that option is focused. Undo restores the original narrower product on the
   same item.id, so the toolbar and MountSwitch remain mounted and WALL becomes enabled.
5. The old noWall `role="status"` remains visible. `notice` is cleared only in choose(), not when the
   disabling cause resolves. It clears on a successful different-anchor choice or unmount.

Impact: contradictory feedback, no blocked action or data loss. Derive/render the notice from its
current reason (or clear it when the cause changes). Add a focused reason-resolution regression if
fixed. This is source-derived, not browser-reproduced. The ordinary L-shaped test polygon is not
needed for this repro.

### W2 — P3: Discover retains unrelated cards while the mountable response is pending

Source: `apps/web/src/pages/DiscoverPage.tsx:27`, `:78–85`;
`apps/web/src/catalog/catalog.api.ts:196–200`.

Repro: load Discover with a FLOOR-only product visible, delay the next products response, then enable
Wall-mountable. useProducts returns keepPreviousData placeholder cards, while Discover renders all
products.data and checks only isPending. In placeholder state isPending is false, so the active chip
can coexist with old FLOOR-only clickable cards and no pending indication until the response arrives.
CatalogSheet already suppresses its placeholder cards (`CatalogSheet.tsx:79`).

Impact: temporary misleading filter feedback, no placement or save bypass. This is also inherited by
category changes; the new chip adds another visible instance. Use isPlaceholderData / isFetching for
truthful pending feedback or suppress stale results. The mocked DiscoverPage tests return immediate
data and do not exercise this state. Source-derived, not browser-reproduced.

## Accepted source behavior

- **D1/D2 visibility:** offersMountSwitch requires both FLOOR and WALL in effective anchors plus a
  FLOOR/WALL item. WALL+SURFACE alone and legacy single-anchor payloads do not qualify.
  SelectedItemToolbar renders it in editing modes including FLOOR_PLAN and hides the toolbar in
  walkthrough, open sheets and wall-pick, matching the binding clarification.
- **U1 keyboard propagation:** only four arrow keys are stopped and prevented. Ctrl/Cmd+Z, save,
  Escape, Delete/Backspace and R reach EditorPage's window handler; button targets are not excluded
  as text entry. The handler itself refuses R on WALL items. Store setItemAnchor makes same-anchor
  and dragging requests no-ops, without history entries. Arrow moves focus to the enabled other
  option before choosing it. Native buttons supply Enter/Space activation.
- **U2 accessibility/reasons:** labelled radiogroup, radio roles, aria-checked and one roving tab stop;
  disabled states use aria-disabled so touch activation can explain them. Only disabled options have
  title and aria-describedby, linked to existing sr-only reason text; tapping the other disabled
  anchor shows a status line. noWall/carriesItems reasons are current derived values. Actual assistive
  technology announcement is not proven; W1 concerns the separate stored visual status.
- **U3 toolbar source:** short TR/EN labels with full accessible names; p-0 group, h-full/min-w-8
  segments; control follows variant/light/height/rotation controls and precedes Replace/Delete.
  Existing flex-wrap, maxWidth and ResizeObserver clamp remain intact. Action order matches U3;
  physical stability, wrapping and touch usability require rendered proof.
- **U4/U8 state:** branch identity reset includes mountableOnly, while category navigation preserves
  the toggle; catalogSession remounts an explicit open. Dragging subscription disables both options
  immediately, with store backstop. The transient drag reason intentionally has no status text.
- **Catalog D8/D11:** chip is always present only in add mode; query combines mountable=true with
  q/category/has3d and infinite-page query identity. Replacement uses allowsAnchor from the live item
  anchor in EditorPage, suppresses chip and bundles, excludes current product; store independently
  checks allowedAnchors before replacement. Placeholder cards are suppressed on changed queries.
- **U5/U6/U7:** badges are at top-right in a vertical stack under 3D in both card implementations;
  decorative BrickWall icons are hidden from AT. Discover chip immediately follows Tümü, with a
  divider before categories; toggle composes with category and hides curated modules while active.
  TR/EN chip, badge, empty-state, full/short mount labels and reason strings exist, including required
  English Wall-mountable and revised Turkish carriesItems copy.
- **C1/C2 web drag:** wall-face branch ignores too-short walls and falls through; fallback uses
  clamped pointer position for candidate inward-side test and wallMountPoint for depth/end clamp.
  C7 store ceiling sampling and C8 URL parsing are present; engine/store algorithm acceptance is
  primarily the parallel code review's responsibility.

## Test-source assessment (not executed)

MountSwitch.test.tsx covers editing-mode visibility, effective anchor gating, roles/tab order,
short/full labels, click + ArrowLeft focus/history, disabled description/status, window propagation
and dragging. Its shortcut test observes propagation, not the actual EditorPage command effects.
No reason-resolution test covers W1, and no real AT/browser semantics are proven by jsdom.
CatalogSheet tests use the real query URL for mountable and real placeholder behavior, cover branch
reset and replacement allowsAnchor/no chip. Discover tests cover toggle/category/empty-state/module
visibility/order but mock useProducts and ProductGrid, so cannot prove W2 or actual badge layout.

Prepared mount-switch.spec.ts creates its own dual-anchor TV and FLOOR-only bookcase through HTTP,
then exercises floor → wall, server PUT/GET save, undo/redo, ArrowLeft focus, wall → floor save,
mountable request/card/badge/empty-state. It waits for each PUT response (C4), owns the FLOOR-only
fixture (C5), and best-effort removes its design and both listings (C6). Both mobile and desktop
projects select this spec; isolated configuration must explicitly point at web5274/API3101, DB
keyif_catalog_e2e and Redis6. This review did not execute it or certify environmental safety.

## Required runtime evidence before final acceptance

1. Execute the prepared spec in both isolated mobile Pixel7 and desktop projects, with actual worker
   generation and both server saves. Record outcomes and failures truthfully.
2. Capture successful FLOOR and WALL toolbar screenshots at phone/desktop sizes, with a variant-bearing
   dual-anchor product as well as TV: inspect wrapping, action order, input/radio visibility, clipping,
   dragging near viewport edges and toolbar reclamping when rotation becomes height controls.
   Current Playwright config captures screenshots only on failure; a successful E2E alone supplies
   no visual proof.
3. Real keyboard flow after radio click/focus: Tab/Shift+Tab, Space/Enter, all arrows, Ctrl/Cmd+Z /
   redo, Ctrl/Cmd+S, Escape, Delete, R; ensure each editor command actually occurs and group arrows do
   not leak to canvas/camera. Prepared E2E covers only ArrowLeft and separate undo/redo buttons.
4. Tap no-wall disabled option on phone and inspect readable status without toolbar clipping; inspect
   children refusal only as compatibility safety (hostedSurface remains future scope). Check W1 if
   addressed. A real screen-reader announcement check is required before claiming AT verification.
5. Inspect CatalogSheet and Discover in TR/EN: chip position/state, combined filters, branch reset,
   empty state, badges under 3D, no image/text overlap; delay products response to assess W2.
6. Actual emulation is not native phone/WebView certification; do not claim it as such.

## SHA-256 review snapshot

Hashes below identify read sources at report generation. No runtime artifact is represented.

| File | SHA-256 |
| --- | --- |
| `AGENTS.md` | `5e6a34a84952bb15f3cb4b2e42f46db11ae71a6e62a8ba602c86df419c01de1d` |
| `docs/tasks/catalog/CATALOG-CODEX-HANDOFF-2026-10-25.md` | `f7779c1820e16c414c25d9c56a090be58e1258c8d8d023c9809680c900d0eac6` |
| `docs/tasks/catalog/CV2-07b-mount-editor.md` | `c1f4b425a3939546fc43045205437a155b56293bcabe2279982d4e5a6bcf2fd2` |
| `docs/tasks/catalog/CV2-07b-review-fixes.md` | `5d9f4439841fe48d58a148cbbe9f087f4380e8c7b34e5df582f9fd5e8a8e5b3a` |
| `docs/tasks/catalog/CV2-07b-validation.md` | `7df2e4000ecff8afcc671e7fa8d15248c92531cb9787fae6f7ad32924dea1871` |
| `apps/web/src/editor/three/MountSwitch.tsx` | `0027ac5d68f2c0cb2b630473f0737bb2a50a5e5ec0302a400eb8d2ad48c62568` |
| `apps/web/src/editor/three/MountSwitch.test.tsx` | `dda3b42e6de641b1dff5875385c627e6e6541d376e7fee483d1add13003c1090` |
| `apps/web/src/editor/three/PlacedItemMesh.tsx` | `a37be576cac21e525f92c3a084d667a774543a1559296c201b1a871a97f7b213` |
| `apps/web/src/editor/EditorPage.tsx` | `239c4c4a5cb0b79ce0623745718359c34a435156e76ce2b876a4cc41b6f53133` |
| `apps/web/src/editor/editor.store.ts` | `5728186efdd45e02bf42db2d5dbf44d7d88ad9f55e3c6ccd655b4bef75417d35` |
| `apps/web/src/editor/editor.mount.test.ts` | `e2b171bd41dd00bf107398e6fd31ba8e9e52cdd523db66e425109fad8c2504cb` |
| `apps/web/src/editor/sheets/CatalogSheet.tsx` | `372167f52a656670846688ce74f1a4bb11bce9f91e124b2497f374fb321ba361` |
| `apps/web/src/editor/sheets/CatalogSheet.test.tsx` | `b3a7e03f100b8c2dcf6fc263ad80f5280e77d63dba19f223e6dbea8726eeabc7` |
| `apps/web/src/pages/DiscoverPage.tsx` | `41366701e78e80a371fe31258a042c29b128b24893f57d7dd115d2ab6a528c92` |
| `apps/web/src/pages/DiscoverPage.test.tsx` | `05e1f6483d9bbfadb57e666c8b57fb4274007173d2165838ad215b19ca81f0ef` |
| `apps/web/src/components/catalog/ProductCard.tsx` | `c5000341dcd2a99bea09a7300c0ca76b856be14695210d59ff94f2c99bff9b03` |
| `apps/web/src/components/ui/Chip.tsx` | `9fbee9ac8e558d83cf1be888b076e39cfd6477af12d20997b3d66468f4762569` |
| `apps/web/src/catalog/catalog.api.ts` | `6bfe2d9073deb60c8d5eb28737dd7cf6e5469991df0a5326787ba948286d8974` |
| `apps/web/src/catalog/catalog.api.test.ts` | `658c7ae32b8b3e39ca7dec235c706e439600e52a574e8b15a53320847ce5cd4f` |
| `apps/web/src/i18n/locales/tr.json` | `2b83017b31d18fcf42bc3e775cd18102061d395dc29666cd14a88ab1d479dbdf` |
| `apps/web/src/i18n/locales/en.json` | `a8e2422f934ff26f6ef138b1e1f7971ae2db8dc47cf20c82f04e6479e733d617` |
| `apps/web/e2e/mount-switch.spec.ts` | `920930e812dcb0981b4dbf6f9056356887847a7bc0e9c37af2c86a94919d074e` |
| `apps/web/playwright.config.ts` | `367554661a05733c976241cb6432c90eb11bd55c547c51b5b29d2ee7f448d7a4` |
| `packages/scene-engine/src/wallMount.ts` | `658b7f452dfb85f17e15f9fb8a7c5463561b33454dbaebc5dba438881ef60486` |
| `packages/scene-engine/src/wallMount.test.ts` | `e0d7b745323a1aa46a59e14b5a99f4578db7b31be2e141bf9afc300088f88750` |


## Follow-up — narrow T1/T2 acceptance, 2026-10-25

**Both P3 findings W1/T1 and W2/T2 are resolved at source level. No new blocker found in the
four-file incremental scope. Source approval now has no remaining finding from this review.**
Actual desktop/mobile E2E, rendered visuals and real assistive-technology behavior remain pending;
all original runtime limits still apply.

- **W1/T1 accepted:** MountSwitch now stores item id, target option and untranslated cause rather
  than stale translated copy. The status renders only when that item's current disabling cause
  still matches, the target differs from its current anchor, and dragging is inactive. Restoring the
  fitting product by undo makes cause null, immediately removing the old status; existing radio DOM,
  focus, aria-disabled and describedby logic remain intact. Text is translated at render time.
- The regression uses the real store replace/undo operations on the same item id, checks that the
  focused radio DOM survives, verifies old status and disabled/description attributes disappear,
  then successfully switches to WALL. A second regression covers a changed disabling cause requiring
  a fresh tap. These directly cover the reported source-derived failure and a related state change.
- **W2/T2 accepted:** Discover suppresses visible cards and empty state while mountable is active
  and isPlaceholderData is true, showing loading instead. Once real filtered data arrives, it shows
  the actual cards or actual empty result. Query/category state and unfiltered category behavior
  remain unchanged, consistent with the narrow fix scope.
- Discover regressions now render observable product links with controlled placeholder responses;
  they assert stale link removal, active chip/loading, no premature empty state, and later filtered
  links or resolved empty data. A separate case covers empty placeholder data and toggle-off. These
  verify component rendering against the hook contract, not real React Query networking or browser
  layout; that limit is explicit in the test source.

Read only the four owned source/test files and the appended T1/T2 validation section. Validation
records implementation-run focused tests (13), web typecheck, scoped lint and diff-check success;
this independent follow-up did not rerun those commands or inspect their logs and does not claim
independently executed passes. No source edits, new agents, browser/server/DB/storage/pane actions.

### Follow-up SHA-256 snapshot

The following supersedes only these four rows of the initial review snapshot; the earlier hashes
remain historical evidence of the reviewed pre-fix source.

| File | SHA-256 |
| --- | --- |
| `apps/web/src/editor/three/MountSwitch.tsx` | `c72d5eef03bb1da33355f56974740ceaa4ec1fac2eb7d3c032c7647a295ac9ce` |
| `apps/web/src/editor/three/MountSwitch.test.tsx` | `94e458c1a077f2898345e42fe341f493ac39be885d490597fc4d845eff7f6986` |
| `apps/web/src/pages/DiscoverPage.tsx` | `73de3a8a9edc5f5f3fd311bb6b6c6e2bec0d038d05cd3f5cdf7b5fa9f31aebca` |
| `apps/web/src/pages/DiscoverPage.test.tsx` | `5a8f78af86091afbd2019bb52afe4bed23987e634f9a2596b80c776e2dca902c` |


## Final scoped runtime / visual closure — 2026-10-25

**Accepted for the reviewed CV2-07b web/editor scope.** Prior source findings W1/T1 and W2/T2
remain resolved; the actual isolated E2E evidence and seven directly viewed screenshots reveal no
new shipping blocker. This supersedes earlier statements that the prepared E2E and all rendered
visual evidence were pending, within the explicit coverage below.

### Actual run evidence inspected

Run directory: `/private/tmp/catalog-takeover-20261025/run-275012c1-20de-4c4a-b032-e7b750a5a817`.
I read `playwright.log` and `evidence.json`; I did not start or rerun any process. The log records
**2 passed (23.7s)**, one mobile Pixel7 Chromium project and one desktop project for the prepared
mount-switch scenario. The inspected evidence records test exit 0 / passed true; API3101,
web5274, keyif_catalog_e2e, Redis6 and keyif-catalog; ready isolated stack; four generated product
fixtures marked DELETED, two designs deleted, no new designs remaining; shutdownComplete true
and all four tracked process groups gone. These are observations of the run record, not new DB or
process probes. Active queue counts are zero in postflight; existingBlockedWorkers is recorded as
1, so this review does not describe all Redis state as empty.

Given the previously reviewed test source, this actual pass covers TV add, FLOOR → WALL and
WALL → FLOOR, both PUT/GET server saves, anchor/height/wall-index assertions, undo/redo buttons,
ArrowLeft selection/focus, and mountable request / positive TV card / negative bookcase empty
state / toggle off. Root separately reports fresh web268/engine268, focused13, typecheck and lint
passes; this final review did not inspect those logs and does not represent them as my executions.

### Directly viewed visual evidence

Used view_image on every entry of `visuals/verified-index.json`, including resolved desktop floor
and chip frames rather than the earlier loading frames. Indexed viewport sizes: mobile412×839,
desktop1280×720, Turkish UI.

- Mobile FLOOR: readable Zemin / Duvar labels; drag handle, rotate pair, angle input, mount group,
  Replace and Delete all fit in the visible toolbar without clipping or overflow.
- Mobile WALL: Zemin / Duvar remain visible, Duvar is selected; the 75cm height field replaces
  rotation controls; Replace/Delete remain visible and toolbar remains inside the viewport.
- Mobile catalogue: active Montelenebilir chip is visible beneath the category row; resolved TV
  card is visible with 3D above Duvara monte at top-right, without badge or card-text overlap.
- Desktop FLOOR-after-save: saved status is visible; Zemin is selected and rotation controls,
  mount control and Replace/Delete fit inside the toolbar.
- Desktop WALL: Duvar is selected; 75cm field appears, rotation controls are absent, and actions fit.
- Desktop filtered TV result: active chip, search text and resolved TV card are visible, with the
  mount badge below 3D.
- Desktop filtered empty result: active chip remains visible and the expected Turkish mountable
  empty message is readable; no stale product card appears.

No visible wrapping/clipping, missing mount label/action or badge overlap blocker appears in these
specific frames. The mobile toolbar fits on one row for this tested TV; this is not a claim about
all variant-rich products, arbitrary viewport sizes or toolbar dragging positions.

### Remaining limits (not new delivery blockers)

These screenshots are of CatalogSheet / editor, not Discover. Discover's delayed-placeholder fix
has source/component regression acceptance, not a directly viewed browser screenshot. Real
screen-reader announcements, English visual layout, native phone/WebView behavior, all camera
modes, disabled-reason visual layout, and the entire keyboard-shortcut matrix were not independently
exercised here. Actual E2E checks ArrowLeft focus and undo/redo buttons; it does not prove every
shortcut after radio focus. Preserve these limits in the delivery summary, without describing the
feature as fully AT/native/browser-matrix certified.

No browser interaction, tests, server/worker, DB/storage or source changes occurred in this review;
only this report was appended.

### Final evidence hashes

| Artifact | SHA-256 |
| --- | --- |
| `/private/tmp/catalog-takeover-20261025/run-275012c1-20de-4c4a-b032-e7b750a5a817/playwright.log` | `5285f961e50b8815c188afb3a3c26e000f4ee549a2b9c975c4cb26e2ef74501a` |
| `/private/tmp/catalog-takeover-20261025/run-275012c1-20de-4c4a-b032-e7b750a5a817/evidence.json` | `b7768dcb5e251ebd2a886329321d97bdd47a7ec19fdea5bc8a3d1c34fa6dc148` |
| `/private/tmp/catalog-takeover-20261025/visuals/verified-index.json` | `0797d9c0d8175338c707b946011be8bd4ed306e5b418d699652edca4dc693bba` |
| `/private/tmp/catalog-takeover-20261025/visuals/desktop-floor-saved.jpeg` | `979bf75985edf422482a8b62c4b3a97896ba183f5b799830840be34eb96efc2d` |
| `/private/tmp/catalog-takeover-20261025/visuals/desktop-wall.jpeg` | `f1e1c5806fa86cb2f28d84b6d4686bb97f34ac10dd2a2c522c5c944396d2a5a0` |
| `/private/tmp/catalog-takeover-20261025/visuals/desktop-chip-tv.jpeg` | `24cd8b305210cc9a38f38e069551af6d7fd63da94532a561b1e6c01cef17a448` |
| `/private/tmp/catalog-takeover-20261025/visuals/mobile-floor.jpeg` | `d2d352ef811a70845ff0348befc3685d0e41b6d7d0376070ccd90087b0b0da4c` |
| `/private/tmp/catalog-takeover-20261025/visuals/mobile-wall.jpeg` | `0d638e4c29e3195f6c157df7522bdca2c26d47f409fa8a59b878986e614cbcb3` |
| `/private/tmp/catalog-takeover-20261025/visuals/mobile-chip.jpeg` | `3fc0f994f85a9439e2300d77306606aaa43cf03e7ffc3d55919931e4bb1d306f` |
| `/private/tmp/catalog-takeover-20261025/visuals/desktop-chip-empty.jpeg` | `c3d4923b8677572ae76c754a658c56b5cbc947857035cac789af7329213d1e3d` |
