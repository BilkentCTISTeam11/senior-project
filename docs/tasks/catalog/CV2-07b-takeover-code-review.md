# CV2-07b independent code review — 2026-10-25

Verdict: **APPROVE source and test design, pending isolated runtime/visual evidence.** No substantive
must-fix defect found in the reviewed CV2-07b application diff. This is independent acceptance of
the actual review fixes, not acceptance inferred from inherited unit counts. No tests, database,
storage, servers, panes, browser, or external services were operated by this reviewer. Only this
report was written. `git diff --check` completed with exit 0.

## Reviewed snapshot and scope

- Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`.
- HEAD: `b1a876ec204108fe9426d090284a343732539ff8`.
- Application snapshot SHA256: `428de96e6637a8e25fdf99f8cf056ae543cc2dfffe6b6cd763a7ab261923c025`.
- Hash definition: SHA256 of the UTF-8 per-file lines `sha256 + two spaces + repo-relative path + LF`,
  sorted by path, covering the 19 modified/untracked application files listed below.
- Read the entire tracked application diff and all seven new application/test files. AGENTS.md and
  the 2026-10-25 handoff were read for the current workflow. Asset handoff/data are outside this review.
- Binding decisions read: CV2-07b §6 D1–D13; CV2-07 umbrella §5; CV2-05a4 origin policy;
  CV2-07b-review-fixes and inherited CV2-07b-validation. The latter remains an inherited record.

## Findings

No blocker or required source correction found.

🟡 **Optional test robustness: register cleanup IDs as soon as resources exist.**
`apps/web/e2e/mount-switch.spec.ts:100` creates the product ID, but the outer cleanup list is updated
only when `publishProduct` returns successfully (`:192`, `:200`). If photo upload, model polling or
activation fails, that draft product is omitted from the final cleanup. Similarly `setupDesign` creates a design at `:152` but returns its cleanup data only after
page navigation/localStorage setup. Consider an on-created callback or fixture cleanup registry that
records each ID immediately after creation. This is a local isolated-test hygiene improvement; the
successful fixture path and later assertion failures already clean registered products/designs.
Cleanup HTTP statuses are intentionally ignored under C6; `.catch(ignore)` additionally ignores
transport exceptions. No successful-cleanup claim is warranted without the isolated run.

🟡 **Optional regression coverage: mount onto a known opening/structure.**
`apps/web/src/editor/editor.mount.test.ts` asserts no BLOCK on valid mounts and round trips, but does
not directly pin D3's intentional behavior for a switch into an opening frame or structure: the
switch must apply, add exactly one undo step, and leave validation blocked. Consider one targeted
store regression for each existing validator issue. Source inspection confirms that `setItemAnchor`
uses normal `commit` validation without bypass, and `DesignsService.save` rejects `!validation.ok`
with `PLACEMENT_BLOCKED`, so this is a coverage suggestion rather than a detected save bypass.

## Decision and previous-fix acceptance

- D1/D2: control requires allowed FLOOR and WALL plus current FLOOR/WALL; it appears through the
  existing SelectedItemToolbar gate, including FLOOR_PLAN and excluding WALKTHROUGH.
- D3: shared pure nearest-wall helper filters by width and inward half-plane, ranks back-face-to-
  segment distance, and chooses the lowest index within 1 cm of the minimum. Wall-face drag skips
  too-short walls (C1); floor-plane fallback tests the polygon-clamped pointer point (C2). L-room,
  short-wall, tie, and outside-pointer cases have focused engine tests. No extra global collision-
  avoiding wall-selection policy was introduced; collision blocks remain intentional.
- D4/D5: category height uses centre/corner minimum ceiling; wall facing uses the inward normal.
  Invalid wallIndex on WALL→FLOOR preserves the stored angle and skips the initial inward step.
  Fixed-height items retain pinnedHeight's existing centre-ceiling policy; this documented limit
  is not silently treated as new corner-aware pinning.
- D6/D13: WALL→FLOOR steps 2 cm then shares snap→polygon-clamp→local-floor settlement with moveItem.
  Raised floors are preserved. A single commit creates one history entry and marks dirty; same
  anchor, unsupported anchor, children, missing data, and active dragging refuse before commit.
  Store tests assert exact undo restoration, raised-floor settlement, valid round trips and clamp-
  before-floor ordering (C3), rather than merely duplicating helper outputs.
- D7: no GLB render-time origin correction was added. The depth/2 policy agrees with normalized
  editor_bbox_bottom_center assets; raw non-A-04/M3 origin gaps remain explicitly unsupported here.
  Existing stored scene anchors and their previous-anchor compatibility baseline remain intact.
- D8: replacement checks allowedAnchors (legacy fallback to anchorType), preserves the current
  anchor/wall, reprojects using replacement width/depth, and clamps the existing bottom beneath the
  new footprint's minimum ceiling. The deeper-replacement test checks absence of WALL_PENETRATION.
  CatalogSheet and EditorPage consistently use allowsAnchor, with replace mode excluding bundles.
- D9/D10: addItem uses category wall heights with corner-min ceiling (C7); addBundle retains the
  authored 1.4 m base and offsets. Lights/proxy glyph behavior was left as frozen by D10.
- D11: mountable chip composes with category/search/has3d and pagination via the complete query key;
  replace mode uses allowsAnchor and has no mountable chip. Discover keeps local filter state and
  hides curated modules while filtering. URL reading includes both parameters (C8). The card badge,
  empty state, and tr/en strings match the requested behavior.
- D12: parent children guard is in the store, not only the control.
- U1/U2/U8: only radio arrow keys stop propagation; disabled wall reason is linked by aria-describedby
  and shown as status on tap; dragging disables both choices. Tests cover propagation and refusal.
  U3–U7 source changes are present (short labels/full names, placement before Replace/Delete, branch
  reset, stacked badges, Discover order, copy). Actual small-screen fit remains a visual QA question.

## Test-source and E2E acceptance

The new engine/store/component/query tests assert meaningful observable geometry, history, semantics
and query behavior. Existing shared validation/server code was inspected to confirm BLOCK-save and
anchor compatibility semantics. No new API e2e is required by D13.

The prepared Playwright test is source-approved for the authorised isolated stack: it creates its
own TV and floor-only bookcase (C5), publishes worker-generated parametric assets, saves WALL and
FLOOR states through real server PUTs, registers each response wait before clicking Save (C4), then
reads persisted scene data. Assertions cover wallIndex, mounting offset/height, undo/redo, keyboard
radio selection, cleared floor wallIndex, and a real mountable=true request with positive/negative
catalogue results. Registered design deletion precedes fixture deactivation/deletion in finally
(C6). Success still depends on isolated migrations/seed, worker, storage and browser execution.

No build, typecheck, lint, unit, E2E, desktop/mobile screenshot, physical phone, live API, or native
app pass is claimed by this review. The inherited validation record's reported engine268/web263
passes were read but not rerun. The orchestrator must still establish runtime evidence, including
mobile and desktop toolbar layout, before final delivery/commit acceptance.

## File hashes

```text
920930e812dcb0981b4dbf6f9056356887847a7bc0e9c37af2c86a94919d074e  apps/web/e2e/mount-switch.spec.ts
658c7ae32b8b3e39ca7dec235c706e439600e52a574e8b15a53320847ce5cd4f  apps/web/src/catalog/catalog.api.test.ts
6bfe2d9073deb60c8d5eb28737dd7cf6e5469991df0a5326787ba948286d8974  apps/web/src/catalog/catalog.api.ts
c5000341dcd2a99bea09a7300c0ca76b856be14695210d59ff94f2c99bff9b03  apps/web/src/components/catalog/ProductCard.tsx
239c4c4a5cb0b79ce0623745718359c34a435156e76ce2b876a4cc41b6f53133  apps/web/src/editor/EditorPage.tsx
e2b171bd41dd00bf107398e6fd31ba8e9e52cdd523db66e425109fad8c2504cb  apps/web/src/editor/editor.mount.test.ts
5728186efdd45e02bf42db2d5dbf44d7d88ad9f55e3c6ccd655b4bef75417d35  apps/web/src/editor/editor.store.ts
b3a7e03f100b8c2dcf6fc263ad80f5280e77d63dba19f223e6dbea8726eeabc7  apps/web/src/editor/sheets/CatalogSheet.test.tsx
372167f52a656670846688ce74f1a4bb11bce9f91e124b2497f374fb321ba361  apps/web/src/editor/sheets/CatalogSheet.tsx
dda3b42e6de641b1dff5875385c627e6e6541d376e7fee483d1add13003c1090  apps/web/src/editor/three/MountSwitch.test.tsx
0027ac5d68f2c0cb2b630473f0737bb2a50a5e5ec0302a400eb8d2ad48c62568  apps/web/src/editor/three/MountSwitch.tsx
a37be576cac21e525f92c3a084d667a774543a1559296c201b1a871a97f7b213  apps/web/src/editor/three/PlacedItemMesh.tsx
a8e2422f934ff26f6ef138b1e1f7971ae2db8dc47cf20c82f04e6479e733d617  apps/web/src/i18n/locales/en.json
2b83017b31d18fcf42bc3e775cd18102061d395dc29666cd14a88ab1d479dbdf  apps/web/src/i18n/locales/tr.json
05e1f6483d9bbfadb57e666c8b57fb4274007173d2165838ad215b19ca81f0ef  apps/web/src/pages/DiscoverPage.test.tsx
41366701e78e80a371fe31258a042c29b128b24893f57d7dd115d2ab6a528c92  apps/web/src/pages/DiscoverPage.tsx
84c20757a224a2a5f2d24dcc97114737ba3bbbbfe4d37573765e90e0a980d8be  packages/scene-engine/src/index.ts
e0d7b745323a1aa46a59e14b5a99f4578db7b31be2e141bf9afc300088f88750  packages/scene-engine/src/wallMount.test.ts
658b7f452dfb85f17e15f9fb8a7c5463561b33454dbaebc5dba438881ef60486  packages/scene-engine/src/wallMount.ts
```

## Final bounded evidence closure — 2026-10-25

Current verdict: **APPROVE CV2-07b source and the provided local runtime evidence; no blocking
code-review finding remains.** This supersedes the earlier pending-runtime qualification for the
reviewed scenario. Local commit may proceed under the existing workflow. No push/deploy/live or
physical-phone acceptance is added. This reviewer read artifacts only and ran no tests/services.

### Final source acceptance

Current HEAD is `44c75f82b5de3c065002da8ad2f5319f1b4e7a90` (root recovery commit). Comparing all
19 initially reviewed application hashes confirms only the four T1/T2 UI files changed. Engine,
store, drag, API and E2E source retain their original reviewed bytes. Current application snapshot
SHA256, using the original manifest algorithm: `d7b76330abb124aaa67c390fe3a59e45da951a2db2788a729342c146cec8a1d2`.

Read `07b-fix-only.patch` in full. Notice state is now tied to item/target/current untranslated
disabling cause and hidden when resolved/changed/dragging; focused radio DOM and normal switching
remain intact. Discover hides placeholder cards/empty state while mountable is active until resolved
data arrives. Added tests observe stale-link removal, actual resolved/empty results, undo/focus and
cause replacement. These scoped corrections are accepted; no new substantive issue found. The
independent web reviewer owns visual/source acceptance of that UI scope. Original 07b remains Claude
implementation/orchestration; these small T1/T2 fixes are Codex work.

### Runtime artifacts read and accepted

Run: `run-275012c1-20de-4c4a-b032-e7b750a5a817`. Read evidence.json, playwright.log, the final web/engine logs, API/worker build
logs, scoped test/typecheck/lint logs, the appended current validation record, and the verified visual
frame index. evidence.json mode verified as `0o600`; SHA256
`b7768dcb5e251ebd2a886329321d97bdd47a7ec19fdea5bc8a3d1c34fa6dc148`.

- Playwright log reports mobile Pixel 7 Chromium emulation and desktop, 2/2 passed in 23.7 seconds.
  Evidence confirms test exit0/no signal, passed=true, no failure/interruption. The previously
  source-reviewed test therefore exercised both persisted WALL/FLOOR saves and filter assertions.
- Preflight/postflight retain local DB keyif_catalog_e2e, Redis6, API3101/web5274 and keyif-catalog.
  Both verify 27 migration checksums, closed OBJECT gate and category rules. Postflight runnable
  queue counts are all zero; expected one owned blocked worker was observed before shutdown.
- Four new products are DELETED with tombstones; two new designs are tombstoned with no live new
  design remaining. All four owned process groups report groupGone=true; shutdownComplete=true.
  These are actual artifact assertions, not a claim of total DB/storage rollback.
- Fresh full logs show web 30 files/268 tests and engine 18 files/268 tests passed. Scoped T1/T2 logs
  show 13 tests passed. Build/typecheck logs contain successful compilation/no type errors; scoped
  lint log is empty. Root recorded exit0 for those commands; this reviewer did not rerun them.
- The visual index records Turkish UI frames at 412×839 and 1280×720. Root/web peer's actual frame
  inspection supplies visual acceptance; this code review did not independently inspect raw images
  or open private traces. No English browser, screenreader/AT, real phone or native pass is inferred.

The two optional suggestions in the initial review remain nonblocking: capture fixture IDs sooner
for failed setup cleanup, and add direct switch-into-opening/structure BLOCK regression tests. The
successful run does not prove those failure-path tests. Known raw M3 origin and fixed-height
centre-ceiling limitations remain as frozen in the binding spec. Raw auth-bearing traces stay private
and must not enter the commit. No further blocking code-review work remains for this change.

Final changed-file hashes:

```text
94e458c1a077f2898345e42fe341f493ac39be885d490597fc4d845eff7f6986  apps/web/src/editor/three/MountSwitch.test.tsx
c72d5eef03bb1da33355f56974740ceaa4ec1fac2eb7d3c032c7647a295ac9ce  apps/web/src/editor/three/MountSwitch.tsx
5a8f78af86091afbd2019bb52afe4bed23987e634f9a2596b80c776e2dca902c  apps/web/src/pages/DiscoverPage.test.tsx
73de3a8a9edc5f5f3fd311bb6b6c6e2bec0d038d05cd3f5cdf7b5fa9f31aebca  apps/web/src/pages/DiscoverPage.tsx
```
