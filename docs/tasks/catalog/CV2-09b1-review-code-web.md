# CV2-09b1 — Independent code and web/editor review

Date: 2026-10-27. Reviewer: independent code/web reviewer (did not write the code). Scope: uncommitted 09b1 changes under
`apps/web` (9 modified files, 9 new test/e2e/helper files) and `CV2-09b1-validation.md`, against `CV2-09b1-recess-editor.md`
(incl. the §5 09a2 carry-over duties), `CV2-09-recessed-items.md`, `CV2-09-architect-review.md` and the as-built 09a2
(`58f2683`, `CV2-09a2-validation.md`). Track `CV2-05a7d-*` ignored. No file edited except this one; nothing committed; no
server/DB touched.

## Verdict: ACCEPT WITH FIXES

The slice is well built: `supportGuestDetailed` is a clean seam, the atomic carry/refuse design (`carryAndRelevel`) is right,
the gate-off path is structurally identical to today for ordinary items, the ray-plane/base-height split (C20) is done
properly, and the 101 new tests are real (real store, real validator, no mocks of either). One functional problem (R1) is
real and should be fixed before commit because it makes the picker/drag lock a valid sink in place on an ordinary 2 m
worktop. It only matters with the gate on, which cannot ship before 09b2 anyway, so it is not a gate-off risk.

Verified by me (2026-10-27, from `/Users/ulasctmac/projects/keyif-catalog-v2`):

- `pnpm typecheck`: exit 0, all packages.
- `pnpm lint` (`eslint . --max-warnings 0`): exit 0, no output.
- `apps/web` `vitest run`: 51 files, 504 tests passed (matches the validation record).
- Not run: Playwright e2e (needs the runner, see R6), `pnpm build`, the other packages' unit suites.

## Findings

Severity: HIGH = fix before commit; MEDIUM = fix before the gate flip / 09b2 release (or consciously defer);
LOW = small or doc; NIT = optional.

### R1 — HIGH — A valid placed sink cannot be dragged, repicked or re-mounted when `recessSpot` finds no grid probe

- `apps/web/src/editor/editor.store.ts` `recessSpot` (~:672–:710), `candidates` (~:711–:733), `setDragging` (:1141), `surfaceRepickAvailable` (~:741).
- Scenario (by analysis of the code and the cell geometry; not executed, no test covers it): 2.0 m worktop (x 2.0..4.0),
  sink A (0.6 m) at x=2.35, sink B at x=3.0, both valid. The user selects A and starts to drag. `setDragging(true)` calls
  `candidates(..., guest=A, preserveRotation)`, which calls `recessSpot` for the host with A excluded from siblings. The centre
  probe (3.0) overlaps B. The 16x16 cell centres are 2.0625, 2.1875, ... 3.9375 (no heightMap, `n` falls back to 16):
  left of B the legal window is x in [2.33, 2.40] (cells 2.3125 fails margin, 2.4375 overlaps B), right of B it is [3.60, 3.67]
  (cells 3.5625 and 3.6875 both miss). `recessSpot` returns null, so the host drops out of `surfaceDragSpots`,
  `surfaceRayHit` has no plane, `moveSurfaceGuest` returns at `if (!hit) return`, and A cannot be moved at all although its
  current pose is valid. The same null hides the toolbar repick button (`PlacedItemMesh.tsx:142`) and disables SURFACE in the
  mount switch (`MountSwitch.tsx:44`) for a sink that already stands there.
- The existing drag test (`editor.recess.store.test.ts:292`) only drags a lone sink, whose centre probe always passes, so it
  cannot see this.
- Fix: in `candidates`/`recessSpot`, for a guest already parented to `host.id` first probe the guest's own current pose
  (`recessPlacement` at `guest.position` x/z, same rotation) and return it when supported. That alone removes the lock-out.
  Add a store test with the layout above (drag A while B is at the centre). Also see R2.

### R2 — MEDIUM — The spot search is too coarse for the common 2 m worktop; implementer open question 1 (answer: yes, add a bounded improvement now)

- `editor.store.ts` `recessSpot` ~:700–:710.
- Scenario: the implementer's case. A 2.0 m worktop with a centred 0.6 m sink reports "no suitable worktop" for a second
  sink although [2.33..2.40] / [3.60..3.67] are legal. The 3 cm margin plus 0.6 m guest plus 0.6 m sibling leaves a 7 cm
  window and the cell pitch is 12.5 cm. Because the host list must equal the hosts with a valid spot (spec §2, S-01 tests),
  this blocks add, repick and (R1) drag. A worktop with 4 openings is rare; one sink plus a hob on 2 m is the default kitchen.
- Should it go in now? Yes. It is confined to the pure `recessSpot` helper, does not touch gate-off, and 09b1 cannot ship
  without it in any useful form because 09b1 and 09b2 release together. It needs a one-line amendment of the spec's
  "centre then row-major cells (16x16)" rule (and the test at `:164`, which asserts only non-overlap, still holds).
- Concrete bounded design, all in host-local axes then rotated exactly like the current code:
  1. Current pose first (R1) when the guest is already on this host.
  2. Centre (as today).
  3. Sibling-adjacent probes. For each sibling (at most 3, sorted by id so the result is order independent; a 4th sibling means
     the cap already fails), compute the sibling's host-local centre and half extents and the guest's half extents for the
     probe rotation. Emit centres at `sx +/- (shx + ghx + gap)` and `sz +/- (shz + ghz + gap)`, each with the other
     coordinate equal to the sibling's and, second, to 0 (host centre line). Use `gap` about 1-2 cm (the overlap test allows
     touching at `RECESS_OVERLAP_EPSILON`, but touching cutouts look like one hole). At most 3 x 8 = 24 probes.
  4. Edge-flush probes: `lx = +/-(W/2 - RECESS_MARGIN - ghx)` and `lz = +/-(D/2 - RECESS_MARGIN - ghz)` (4 corners plus the 4
     edge midpoints with the other axis at 0, 8 probes). Clamping to those limits is what makes a 3 cm margin reachable at all.
  5. Fallback grid, deterministic and finer: pitch `clamp(ceil(W / 0.05), 16, 48)` cells per axis (5 cm), probes ordered by
     distance from the host centre then row then column, not row-major (row-major always lands in the back-left corner, which is
     a bad default). Hard cap 48 x 48 = 2304 probes; in practice use the cheap `recessGeometry` filter first as today.
  6. Performance: precompute the sibling footprints once per `recessSpot` call and run the full `recessPlacement` only on the
     first survivor of each stage (confirm; if it fails keep scanning). Today every grid probe that passes `recessGeometry` but
     overlaps a sibling pays a full `recessPlacement`, and `recessPlacement` calls `recessGroups(scene, products)` (O(items) plus a
     sort) each time, so a failing host with many items costs probes x items.
  7. Tests: 2 m worktop + centred sink -> a second sink is offered at a legal adjacent spot and the host stays in the list; the
     R1 drag layout; determinism under shuffled `scene.items`; a host with 3 siblings still finds the 4th slot; a genuinely full
     host returns null; and every returned spot passes `recessPlacement`.
- Ranking note: the picker still ranks hosts by camera-target distance; this only changes which spot is previewed first.

### R3 — MEDIUM — Gate-off inertness is true by construction, but the tests that claim it are partly mis-titled and thin

- `editor.recess.store.test.ts:44–:88`.
- What I verified in code: with the resolved triple `0/false/null`, `isRecessGuest` is false everywhere; `hostEligible` takes the
  `carriesItems` branch; `supportGuestDetailed` takes the old ordinary path; `candidates` calls `surfaceSpot`; `pickSurface`
  gives the old `editor.surface.noHost`; `addItem` only re-adds a cached product when `resolvedRecessDepth > 0` or a reason is
  set; `surfaceGrabPlaneY` returns `position.y`; `rayPlanesOf` returns the same array; `mapMobileAssetUrls` keeps today's mapping;
  `selectRecessCutouts` returns `EMPTY_RECESS_FEED`; `carryAndRelevel` reduces to `carryGuests` plus one `Map` build and a loop
  that `continue`s. I found no reachable recess path with the gate off.
- Weaknesses in the tests: (a) the test named "a saved ordinary-top basin loads untouched and a basin at baseY is the legacy
  base-height BLOCK" never asserts the BLOCK (second half only checks the y and `dirty === false`); (b) the test named "ordinary
  placement works the same through drag, rotate and host move" has no drag (`moveSurfaceGuest`/`setDragging`) and rotates a tap
  only; (c) nothing exercises `replaceItem`, `addBundle`, `setItemAnchor` or `removeItem` with gate-off products, and these are
  exactly the functions whose bodies were restructured.
- Fix: assert the legacy `base-height` issue; add gate-off cases for a surface drag (`setDragging(true)`, `moveSurfaceGuest`,
  one undo), replace of host and guest, a bundle with a tap, release to FLOOR, and delete with children. A cheap strong option is
  a differential test: run the same action list against the old pure behaviour captured as expected values (positions, history length,
  validation issues) with gate-off products.

### R4 — MEDIUM — `PlacementNotice` auto-dismisses after 4 s but the new corrective copy is 100-170 characters

- `apps/web/src/editor/PlacementNotice.tsx` (unchanged, 4000 ms timer) with the new `editor.recess.*` strings used through
  `placementNotice` (rotate, move root, setItemAnchor, placeSurface, addItem refusals).
- Scenario: the user rotates a sink and gets "Move it at least 3 cm in from the edge..."; the more complex strings (`noHost`,
  `hostDisabled`, `limit`) take well over 4 s to read at normal speed, and a screen-reader user is on a live region that is
  gone before the announcement ends on some readers. WCAG 2.2.1 (timing adjustable) is the relevant criterion. There is a close
  button but no way to extend.
- Fix: for recess keys (`startsWith('editor.recess.')`) keep the notice until the next action or at least about 10 s, or scale the
  timeout with text length (about 60 ms per character, min 4 s). Test with fake timers.

### R5 — MEDIUM — The toolbar repick button disappears silently; MountSwitch pattern is better and should be mirrored

- `apps/web/src/editor/three/PlacedItemMesh.tsx:142` and `:279`.
- Scenario: `repickAvailable` false removes the button from the DOM. A keyboard/SR user gets no explanation (MountSwitch, a few
  lines away, deliberately uses `aria-disabled` + `aria-describedby` + a notice on press for the same situation), the toolbar
  reflows, and if the button had focus when the scene changed (undo/redo, another tab action) focus is dropped to `body`. It also
  hides the control from touch users who then cannot learn why.
- Fix: keep the button, set `aria-disabled` with the `editor.recess.noHost` reason (title + describedby), and have the click set
  `placementNotice` instead of starting a pick. (Combine with R1: for an existing guest the button should be enabled whenever its own
  pose or any spot is valid.)

### R6 — MEDIUM — The e2e spec is meaningful in structure but step 2 will likely fail as written, and the mobile project does not test touch drag

- `apps/web/e2e/recessed-placement.spec.ts:178–:184` (hob), `:187–:197` (drag).
- Hob target: worktop 2.0 m with the sink centred. The hob is 0.58 m wide, tapped at `worktop.x + 0.7`. Its centre may not exceed
  `1.0 - 0.03 - 0.29 = 0.68`, and `previewSurface` does not clamp, so `recessPlacement` returns `recess-margin`, `pick.reason` is
  set and the Place button is disabled (the run would time out at the click). The legal x-window for the hob is only
  [0.59, 0.68] (9 cm), which at the mobile viewport (about 2 cm per pixel under the overhead camera) is also a flaky tap target.
  Fix the fixture/scene rather than the tolerance: tap the first sink at `x - 0.5` and the hob at `x + 0.4`, or make the fixture
  worktop 3.0 m.
- Mobile drag uses `page.mouse`, so the Pixel 7 project never exercises the pointer/touch path (`pointerup`-only touch, orbit passing).
  Use `page.touchscreen` through CDP `Input.dispatchTouchEvent`, or state in the header that mobile covers add/save/reload only.
- Meaningful parts: it saves through the real API and asserts `validation.ok`, `parentItemId`, `position.y = top - depth`, "nothing
  saved before Place", a second reload with `Kaydet` disabled (no drift/dirty), delete confirm count text and undo restore, and the
  second test proves the tap and basin land on the vanity. The `expect(status).toContainText('/ 2')` host-count assertion is a good
  guard for the "basin is not a host" claim. Missing: a refused placement (margin/overlap) and the four-opening refusal in the real
  browser; a gate-off run of the existing 08b surface spec as the regression partner.
- What a reviewed isolated runner needs (none of it exists yet: `/private/tmp/catalog-cv2-09b1` is absent, 08b's runner is at
  `/private/tmp/catalog-cv2-08b` with `bucketCors/env/fixtures/guards/preflight.cjs` and a README, which is the model):
  1. `preflight.cjs` that refuses unless API port 3101, web 5274, DB name `keyif_catalog_e2e`, Redis DB 6, bucket `keyif-catalog` and
     `RECESS_ENABLED=true` for that API process only; it must also prove the live 3100/5273 processes and `keyif_catalog`/`keyif_mobile*` are
     untouched (compare PIDs/ports before and after).
  2. `fixtures.cjs` implementing `createFixture`/`cleanupFixture` with a per-run ledger, owner-created rows only (category, placement
     rule with `carriesItems`/`acceptsRecessed`, product, current VALIDATED asset, vendor, user, design), delete by ledger id only, no
     seed product use, and a hard guard so cleanup refuses ids not in the ledger. The `recessDepth` fixture field should be written as the
     asset recess metadata plus the placement-rule default, not a raw depth shortcut, so the 09a1 resolution path is the one exercised.
  3. The Vite proxy must target 3101 (the spec uses relative `/api/v1/...` and `baseURL`); set `E2E_BASE_URL=http://localhost:5274` and
     `webServer` undefined so Playwright does not start a dev server on the wrong port.
  4. Run desktop and mobile projects serially (config has `fullyParallel: false`), retries 0, trace on.
  5. `CV2_09B1_STACK_REVIEWED=1` set only by the runner after preflight; the absolute `require('/private/tmp/...')` is acceptable
     as a deliberate guard but should print a clear error if the module is missing.
  6. Evidence: the runner's report with test names, the project (desktop/mobile), exit code and a screenshot path; the spec's
     `recessed-restored.png` is written only by the first test.

### R7 — LOW — `addBundle` can run on a stale cached recess product and mutates the product cache before a refusal

- `editor.store.ts` ~:1286–:1289 (`newProducts` filter) and the loop at ~:1343.
- `addItem` and `replaceItem` re-hydrate a recess product from the authoritative batch (`resolvedRecessDepth > 0`), but `addBundle`
  only adds members missing from the cache. A recessed bundle member whose product was cached earlier (e.g. before the catalogue's
  current asset changed) is placed from the old geometry. Also `addProducts` runs before the all-or-nothing loop, so a refused bundle
  leaves its member products in the cache (harmless functionally, but it contradicts the spec's "no partial product-cache update" wording
  if read for bundles, and changes the `products` identity so the memoised maps rebuild).
- Open question for the API side: do `bundleMembers[].product` payloads carry `resolvedRecessDepth`/`recessEligible`/`recessPlacementReason`
  (09a1)? If they do not, a recessed bundle member is treated as ordinary and the "bundle with a recessed member" path is unreachable
  through the API (tests build the products by hand).
- Fix: apply the same re-add condition as `addItem` for recess members, and move `addProducts` after the loop succeeds (use a local
  `{...products, ...newProducts}` map for the queries).

### R8 — LOW — Mobile mapping (deviation 4): safe for ordinary items; the root side is deferred and must be an explicit 09b2 duty

- `editor.api.ts` `mapMobileAssetUrls`.
- Gate-off: unchanged for every product, because `resolvedRecessDepth` is 0/undefined, so the map branch is the old one. Tested (+4).
- Gate-on guest: keeps the primary `asset`/`assetVersions` URL (desktop GLB on touch), as the spec requires.
- Root: keeps `mobileGlbUrl` in `asset`, while `currentValidatedAsset.glbUrl` was never mapped (it was never touched by this function), so the
  claim "never replaced" is true by construction. The residual risk is a root worktop rendered from `asset.glbUrl` (mobile derivative) while the
  cutout geometry is computed from the strict-current primary asset. Implementation is fine if 09b2 renders recess roots from
  `currentValidatedAsset.glbUrl`, as the validation record says. Make that an explicit 09b2 acceptance test (touch tier, root with recess
  children renders the primary URL) rather than an assumption. Rejecting deviation 4 is not needed.

### R9 — LOW — Containment and ray plane for a recess root use listing dims and a single per-spot top

- `editor.store.ts` `moveSurfaceGuest` (:925–:945) / `previewSurface` (:857) call `surfaceRayHit(..., dimsOf(products), ...)`, whose
  `surfaceContainsPoint` uses the raw host dims, not `withRootGeometry(dims, rootGeometry)` (duty 4 says the override must be used for
  `surfaceSpot`/`clampSurfaceGuest`, which it is; the hit test itself is outside that list). For a root with no current asset the hit area is the
  listing size while the query uses listing size too, so it is consistent; for a root with a current asset of different bounds the hit area
  differs from the query area by the bounds difference. The clamp then corrects it. Also `topY` is one value per host measured at the spot
  probe, so on a heightMap host with uneven top the ray plane and the physical top at the cursor differ by the slope (same limitation as
  the ordinary spot). Document as accepted; no change needed for flat worktops.

### R10 — LOW — Refused root move or room relevel gives no feedback

- `editor.store.ts` `moveItem` (~:1520–:1534) and `setRoom` relevel (~:1960).
- A root drag whose carried recess guest no longer fits returns `s` silently while `dragging` (no notice, the root just stops); at drop there
  is no notice either. With a rigid carry plus relevel this is rare (raised-floor and clearance changes), so it is acceptable, but a one-time
  notice at `setDragging(false)` when any frame was refused would match the rotate/anchor behaviour. For `setRoom` the failure copy is dropped
  (`.scene!`) and validation reports the guest; acceptable and spec-conformant.

### R11 — NIT — Copy, TR/EN completeness

- Parity: every key used by `recessNotices.ts` exists in both `tr.json` and `en.json` (`noHost` plus `reasons.{depth,shape,margin,clearance,
  hostDisabled,wallHost,overlap,size,limit,height,support,host}`), 13 vs 13 keys, no raw reason strings, no task ids, no shader jargon.
  `recessNotices.test.ts` and `issues.test.ts` cover every mapped reason.
- `reasons.size` (EN and TR) states the problem without a corrective step ("would be too small"); suggest "Choose a smaller product or a wider
  worktop." / "Daha küçük bir ürün seçin." The `depth` text sends the end user to "tell the vendor"; consider "Choose another product." only,
  since a customer cannot act on vendor metadata.
- `margin` is also what rotation overhang produces; wording "Move it at least 3 cm in from the edge" is correct for both.
- `noHost` is shown for a full worktop and for no worktop alike; fine, but it says "Add a worktop...", which is wrong when the worktop exists
  and is full (R2 will reduce this case). A second variant for "all worktops are full" would help.

### R12 — NIT — Accessibility of the mount switch and picker (otherwise good)

- MountSwitch: per-anchor reason ids (`${reasonId}-${anchor}`) and `aria-describedby` only for the disabled option are correct;
  `aria-disabled` rather than `disabled` keeps the option focusable so it can explain itself; arrow-key group behaviour and `role=status`
  notice remain; the hidden span is no longer rendered for anchors the product does not offer. The notice is mounted on click (not a
  pre-mounted live region) so some screen readers will not announce it; the existing pattern, not a regression. Existing `MountSwitch.test.tsx`
  still passes.
- Picker: `role="status" aria-live="polite"` is always mounted, the reason copy is localised, Place is disabled while a reason exists, controls
  have `min-h-11`; verified by `recessUI.test.tsx`. Because Place is simply disabled the user must read the banner to learn why: good.
- See R4 (timer) and R5 (silent button removal).

## Focus-area answers

1. Gate-off inertness: verified by code reading (R3 lists what was checked); no reachable recess path. Tests are real but partly mis-titled and thin on
   drag/replace/bundle/mount/delete (R3).
2. `supportGuest`/`recessSpot` correctness: load resnap (supported pose releveled, unsupported saved pose kept, no dirty/history), drag
   (clamped in same host, plain candidate on a new host, last valid kept), commit (`placeSurface` re-queries and surfaces the reason), rotate
   (`supportGuestDetailed`, then carry/relevel, refusal with reason, nothing committed), carry (`carryAndRelevel` re-bases only recessed direct
   guests whose root object changed; refuse for move/rotate/anchor, not for `setRoom`; wall unit refuses with `wallHost`), replace (capability per
   guest, atomic, cache only on accept) and bundles (unique fellow root, order independent) all behave as specified. Undo/redo restores whole scene
   snapshots, so the atomic re-base is trivially undoable. The only functional defect is R1/R2. Note the bundle `fitting` list is evaluated against the
   progressively placed `items`, so two conflicting recessed members still refuse the whole bundle in either order.
3. Spot search: R1 and R2, with a concrete bounded design; recommended now.
4. Deviations: 1 (file names), 2 (extra selector exports), 3 (`export interface EditorState`) fine. 4 (mobile guest-only): safe for ordinary items,
   see R8. 5 (`replaceItem` caches only on accept): safe; every earlier refusal path returned before any observable use of the cached product, and the
   success path adds the product before `commit`, as before; the only observable change is that a refused replacement no longer grows the cache.
   6 (`removeItem` clears selection/hover of removed children): safe and it fixes a dangling-selection bug for ordinary hosts; no test removal needed.
   7 (MountSwitch per-anchor ids): safe, existing tests green. 8-9 fine. Decision: no behaviour change for ordinary items is unsafe.
5. Performance: `dimsOf`/`recessRootGeometryMapOf` WeakMap memoisation is correct (store never mutates `products`; `addProducts`/`load` create new
   objects; test pins identity and that a spread copy is a new key); no caller writes the shared map. `selectRecessCutouts` is memoised on
   `scene.items`/`products`/polygon with structural reuse, so unmoved hosts keep identity during a drag (each drag frame still recomputes
   `recessCutoutsByHost` for the whole scene once, which is expected). `rayPlanesOf` is cached per candidate list. Remaining cost is the
   `recessSpot` search (R2 point 6) and `MountSwitch`/toolbar memos that recompute `candidates` when `items` changes (guarded by `dragging`).
   Module-level single-slot caches in `recessSelectors.ts` are fine for one editor instance.
6. TR/EN: complete (R11).
7. Accessibility: R4, R5, R12.
8. e2e: R6.

## What is good

- `supportGuestDetailed` returning a reason while `supportGuest` stays a thin null-returning wrapper: ordinary callers unchanged, refusal copy
  flows to every surface.
- `carryAndRelevel` proposes the whole scene first and commits nothing on refusal; history and product cache untouched.
- `rayPlanesOf`/`surfaceGrabPlaneY` solve C20 without touching the engine's `surfaceRayHit`.
- `groupIssues` copies before mutating, `recessIssueKey` restricts shared reasons to a recess context so ordinary messages are byte-identical.
- The e2e spec is honest about not being run and refuses to run outside a reviewed runner.

## Fix list before commit

1. R1 (current pose probe + test). Strongly recommended with R2 in the same change.
2. R3 test titles/assertions (cheap) and at least a gate-off drag and replace case.
3. R6 hob offset in the spec (or fixture width), so the first reviewed run does not fail on a test error.
Before the gate flip / 09b2 release: R2, R4, R5, R7, R8 acceptance test, and the reviewed runner.
