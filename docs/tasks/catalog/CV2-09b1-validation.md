# CV2-09b1 — Validation record (recess editor store and UX)

Date: 2026-10-27. Branch `feature/catalog-v2`, base `58f2683` (09a2). Implemented by a Claude Sonnet agent against
[CV2-09b1-recess-editor.md](CV2-09b1-recess-editor.md) §1-§6 and the five 09a2 carry-over duties (§5). Uncommitted: the
orchestrator reviews and commits. Rendering and shaders are 09b2 and are not touched. No server, DB, Redis, bucket or
tmux pane was touched; no application server was started or restarted.

## 1. What was implemented

| Spec item | Where |
| --- | --- |
| `supportGuest` recess-aware (load resnap, drag, commit, bundle, replace, rotate) | `editor.store.ts` `supportGuestDetailed` (+ thin `supportGuest`). Recessed guest goes through `recessPlacement` (margin, clearance, derived base, pair overlap, four-opening cap, `withRootGeometry`/per-query override); ordinary path unchanged. A positive request the engine cannot honour (`recessPlacementReason`) is never supported as an ordinary guest. |
| Duty 1: `recessCutoutsByHost(scene, dims, floorPolygon, recessRootGeometryMapOf(products))` | `recessSelectors.ts` `selectRecessCutouts`. Memoised on `scene.items` + `products` + floor polygon; structurally stable (an unchanged host entry keeps its object identity; the shared `EMPTY_RECESS_FEED` is returned when nothing is recessed, always while the gate is off). `selectHostRecessCutouts(hostId)` per host. |
| Duty 2: recess-aware load/drag/commit resnap | Same `supportGuest`. Load relevels a supported depth-1 guest to `baseY` with no dirty flag/history; an unsupported saved pose is kept and reported by the validator. |
| Duty 3: `surfaceSpot` followed by `recessPlacement` | `recessSpot` (exported): centre, then row-major current-map cell centres (16x16 fallback), same rotation convention; every probe is the full `recessPlacement` query after the cheap `recessGeometry` filter. `candidates` uses it for recessed guests; `surfaceSpot` is unchanged for ordinary guests. |
| Duty 4: `hostDims` through `withRootGeometry` | `recessSpot`, the clamp in `supportGuestDetailed`, the bundle `surfaceContainsPoint` test and `surfaceRepickAvailable`. |
| Duty 5: grouped stacked `recess-overlap`; lazy/memoised override map | `issues.ts` `groupIssues` (one entry per host, items merged, `pairs` count), used by `EditorPage`. `dimsOf` and `recessRootGeometryMapOf` are built once per `products` identity (WeakMap). |
| Deferred add/repick, host list = hosts with a valid spot, ranking by camera-target distance then id | `pickSurface` (module function used by `startSurfacePick` and `addItem`). `SurfacePick.spots` hold `topY` for recessed guests. |
| Ray plane is the physical top, never `baseY` (C20) | `rayPlanesOf` (cached per candidate list) feeds `surfaceRayHit` in `previewSurface` and `moveSurfaceGuest`; `surfaceGrabPlaneY` feeds the pointer-down grab plane in `PlacedItemMesh.Draggable`. Engine `surfaceRayHit` unchanged. |
| Preview mask only for the active host, derived, gone on cancel/mode/sheet exit with no history/dirty change | `selectRecessPreview` (memoised on pick/items/products). Consumed by 09b2. |
| Drag: host-local 3 cm clamp, recheck siblings and cap, reparent keeps world rotation, one undo | `moveSurfaceGuest` -> `supportGuest(..., clamp = same host)`; a failing candidate is ignored (last valid position kept). |
| Cap/pair refusal before commit, lower-UUID newcomer never ejects an existing sink | `recessPlacement` inside every path; tests below. |
| Direct-guest carry and atomic relevel on root move/rotate/anchor change, raised floor, room change | `carryAndRelevel`: `carryGuests` plus recess re-base of direct recessed guests; `refuse=true` for `moveItem`, `setRotation`, `setItemAnchor` (nothing committed, notice with the reason); `refuse=false` for `setRoom` (history/future too). Wall kitchen/vanity with a recessed child refuses with `wallHost`. |
| Replacement: capability per guest, atomic | `replaceItem`: recessed child needs `acceptsRecessed`, ordinary child needs `carriesItems`; refusal returns the recess reason key (catalogue stays open with it). The product cache and history change only when the replacement is accepted. |
| Bundles: all-or-nothing, unique fellow root from authored XZ, member-order independent | `addBundle`: a recessed member tries every fellow root; zero or several fitting roots refuse the whole bundle. Ordinary members keep first-fit. |
| Mount/delete/notices | No SURFACE height handle (unchanged). Existing nested refusal kept. `MountSwitch` and the toolbar repick button offer SURFACE for a recessed product only while a spot exists (`surfaceRepickAvailable`); ordinary products are never gated. `removeItem` now also clears the selection/hover of removed children. `requestRemoveItem` was already conditional on children; unchanged. |
| Notices | `recessNotices.ts` (`recessNoticeKey`, `recessIssueKey`), `issueText(t, issue, recessGuestIds)`, TR/EN `editor.recess.noHost` and `editor.recess.reasons.{depth,shape,margin,clearance,hostDisabled,wallHost,overlap,size,limit,height,support,host}`. Shared reasons (`base-height`, support, graph) get recess copy only for a recessed guest; capability downgrade and `ITEM_OVERLAP` keep their keys; no new `IssueCode`. |
| Mobile primary URL | `mapMobileAssetUrls`: `currentValidatedAsset.glbUrl` is never replaced; a positive-depth guest keeps its primary url in `asset`/`assetVersions`; every other product keeps today's mapping. |
| Gate | Everything keys on the server-resolved fields through `isRecessGuest(dims)` / `recessPlacementReason`. With `resolvedRecessDepth=0, recessEligible=false, recessPlacementReason=null` no recess path is reachable (tests with populated raw metadata). |

## 2. Deviations from the spec text, with reasons

1. **New test file names.** The 09a2 file `editor.recess.test.ts` is kept as is; the store acceptance tests are in
   `editor.recess.store.test.ts` (plus `recessUI.test.tsx`, shared `recessTestKit.ts`). Reason: that file already carries
   the S-02/S-04 parity tests with its own fixtures. `recessSelectors.test.ts`, `recessNotices.test.ts`, `issues.test.ts`
   are as in the spec. The listed existing surface test files were not edited: no behaviour they pin changed (they all pass).
2. **`recessSelectors.ts` also exports `selectRecessPreview` and `recessGuestIdsOf`** (preview mask for the active host;
   ids that drive the recess-aware issue copy). Not wired into `PlacedItemMesh` (render is 09b2); 09b1 touches
   `PlacedItemMesh.tsx` only for the toolbar repick button and the pointer-down grab plane.
3. **`export interface EditorState`** (store). Needed so the shared test kit's exported `state()` can be declared
   (TS4023); additive, no behaviour.
4. **`dimsOf` is memoised per `products` identity**, not only the root-geometry map. Callers only read it. The spec
   asks for lazy/memoised override map; the shared dims had the same per-frame allocation on the drag path.
5. **Mobile mapping covers recessed guests, not roots.** The only gate-aware per-product signal is
   `resolvedRecessDepth`; `acceptsRecessed` is not gated by the API, so keying roots on it would change touch behaviour
   of every worktop while the gate is off. Roots therefore keep the legacy `asset` mapping; recess consumers read
   `currentValidatedAsset.glbUrl`, which is never mapped (09b2 renders that field).
6. **`replaceItem` no longer adds the product to the cache on a refusal** (previously it did, before any check). The spec
   requires no partial product-cache update on refusal; for ordinary items the observable difference is only that a refused
   replacement leaves the cache alone.
7. **`removeItem` clears selection/hover of every removed child** (spec §3). This is also in effect for ordinary
   hosts; it only replaces a dangling `selectedId` with `null`.
8. **MountSwitch sr-only reason ids** are per anchor (`<id>-WALL`, `<id>-SURFACE`) because two disabled causes can now
   exist. The WALL reason text and behaviour are unchanged; the hidden span is no longer rendered for an anchor the
   product does not offer.
9. **Playwright e2e written; first version not executed.** Superseded: it ran after the review fixes, see "Review fixes" below.
10. No change to `CatalogSheet.tsx`, `SurfacePicker.tsx` or `SurfacePlacementUI.tsx`: card hydration through
    `fetchProductsBatch` and the refusal notice (`t(result.reason)`, catalogue stays open) already exist, and the picker
    banner already renders `pick.reason`. Both are covered by new tests (`recessUI.test.tsx`).

## 3. Verification (exact results)

Run from `/Users/ulasctmac/projects/keyif-catalog-v2` on 2026-10-27.

- `pnpm build`: exit 0 (api swc 209 files, web `tsc -b && vite build`, worker, mobile, packages).
- `pnpm typecheck`: exit 0 for every package.
- `pnpm lint` (`eslint . --max-warnings 0`): exit 0, also run on `apps/web/e2e/recessed-placement.spec.ts` alone.
- `pnpm test` (all unit suites): exit 0.

| Suite | Files | Tests |
| --- | --- | --- |
| web (`apps/web`) | 51 | **504** (was 403 at 09a2: +101) |
| scene-engine | 26 | 435 (unchanged) |
| api | 30 | 431 (unchanged) |
| worker | 16 | 174 (unchanged) |
| catalog-manifest | 4 | 182 |
| mobile | 40 suites | 473 (unchanged) |
| scene-schema | 2 | 16 |
| api-client | 1 | 13 |
| jobs | none | no tests |

New web tests by file: `editor.recess.store.test.ts` 51, `recessSelectors.test.ts` 9, `recessNotices.test.ts` and
`issues.test.ts` 33 together, `recessUI.test.tsx` 5, `editor.api.test.ts` +4.

Both gate states are tested: gate off (resolved triple `0/false/null` with populated raw metadata and a worktop that
only accepts recess: ordinary pick/placement/drag/rotate/carry unchanged, no `topY`, no preview, shared empty cutout feed,
no recess ids, old `editor.surface.noHost`, a saved ordinary-top basin loads untouched, legacy `base-height` for a
basin at `baseY`); gate on: deferred add/cancel, host list vs keyboard/ranking, spots that avoid existing sinks, four-opening
cap with a lower-UUID newcomer, `baseY` vs ray top, clamp, reparent keeping world rotation, one drag undo/redo, rotate/move/
raised floor/room relevel, wall-unit refusal, host and guest replacement success/refusal atomic, bundles (order
independent, no/ambiguous/margin refusal, vanity + basin + tap on the vanity), conditional confirm with light restoration,
load/relevel/overflow/downgrade/baseline promotion/stale client, tap over an opening warns once, graph safety (nested,
duplicate, unknown product, cloned references), mount transitions, walkthrough refusal, selectors (S-03), i18n coverage.

## 4. Playwright e2e: not executed

`apps/web/e2e/recessed-placement.spec.ts` (desktop + mobile projects: worktop + basin + hob, ordinary tap on a vanity,
drag, delete/undo, save through the real API, reload; inset basin + tap both on the vanity) is written and lists in
Playwright (`playwright test --list`: 4 tests), but was **not run**. It needs a reviewed isolated runner: API 3101 with
`RECESS_ENABLED=true`, web 5274, `keyif_catalog_e2e`, Redis DB 6, bucket `keyif-catalog`, and an orchestrator-owned fixture
module (`/private/tmp/catalog-cv2-09b1/fixtures.cjs`, contract in the spec header, modelled on the unexecuted-until-reviewed
08b runner). Writing and starting that runner unreviewed would breach the "inspect any script before it writes to a
database" and reviewed-harness rules, so it was left for the orchestrator. The spec uses no seed product.

## 5. Open questions and risks for the orchestrator

1. **Spot search coarseness.** The spec's deterministic search (centre, then cell centres of the map, 16x16 fallback) can
   miss free space: on a 2.0 m worktop with one centred 0.6 m basin no cell centre falls in the free 0.6-0.67 m window, so
   `addItem` reports "no suitable worktop" although there is room (a 3.0 m worktop works). Per spec the host list must
   contain exactly hosts with a valid spot. Suggested follow-up (needs an owner/spec call): add sibling-adjacent probe
   positions after the grid, or a finer fallback grid. Not changed here.
2. **e2e** needs the reviewed runner (above).
3. **`acceptsRecessed` is not gate-aware** in the API payload (09a1 by design). The picker never offers a recessed guest
   unless the guest's resolved depth is positive, so this is inert while the gate is off; mobile root mapping is therefore
   left alone (deviation 5).
4. `PlacedItemMesh` still renders the host without any cutout; do not enable the gate before 09b2 (release rule unchanged).
5. The `carryAndRelevel` check runs on every host move frame, but only does recess queries when the moved item has recessed
   children; ordinary scenes pay one `Map` build and a loop over guests.

## 6. Review fixes (independent code/web review `CV2-09b1-review-code-web.md`, ACCEPT WITH FIXES)

Applied 2026-10-27, still uncommitted. Sections 1-5 above describe the first delivery; where they differ (spot search,
e2e status, `noHost` copy, repick button) this section wins.

| Finding | Fix |
| --- | --- |
| R1 (HIGH) valid sink locked in place | `recessSpot` probes the guest's own current pose first when it already stands on that root. Test: two-sink 2 m layout (A at 2.35, B at the centre): the root stays in `surfaceDragSpots`, A drags, repick/mount switch stay available. |
| R2 bounded spot search | `recessSpot` rewritten per the review: (1) current pose, (2) centre, (3) positions flush beside each sibling (<=3 siblings by ascending id, 8 probes each, 1.5 cm gap), (4) 4 corners + 4 edge midpoints flush with the 3 cm margin, (5) ~5 cm fallback grid (16..48 cells per axis) ordered by distance from the centre, then row/column. Sibling footprints precomputed once; the cheap overlap and `recessGeometry` filters run first and the full `recessPlacement` confirms only survivors. Spec text amended in `CV2-09b1-recess-editor.md` §2. Tests: 2 m worktop + centred sink -> second sink gets a spot at 0.615 m (and places, valid); shuffled `scene.items` gives an identical spot; three siblings still find the fourth slot, four siblings find none; margin-edge case and a worktop too narrow for the margin; a rotated root/sink; every listed spot passes `recessPlacement`. |
| R3 gate-off tests | The mis-titled test now asserts the legacy `base-height` BLOCK. New gate-off cases: surface drag (`setDragging`, `moveSurfaceGuest`, one undo, no notice, both an ordinary tap and a populated-metadata basin), rotate and host move carry, `replaceItem` host and guest (refusal leaves cache and history), `addBundle` with a tap (and a refused bundle leaves the cache), `setItemAnchor` release to FLOOR, `removeItem` of a host with a selected child. Test-kit `loadScene` now resets the camera mode (the shared store singleton leaked WALKTHROUGH between tests). |
| R4 notice timing | `PlacementNotice`: `noticeDuration` keeps 4 s for every other notice and scales `editor.recess.*` notices at 60 ms per character (min 4 s, max 20 s). Tests incl. fake timers. |
| R5 repick button | Stays in the toolbar as `aria-disabled` with `title` + `aria-describedby` reason; press sets the notice instead of starting a pick. Ordinary guests and recessed guests with a spot are unchanged (no `aria-disabled`). |
| R7 bundles | `addBundle` re-hydrates recess members like `addItem`, runs on a local products map and changes the product cache only after the whole bundle is accepted. **API answer:** yes, `bundleMembers[].product` carries `resolvedRecessDepth`, `recessEligible`, `recessPlacementReason`, `acceptsRecessed` and `currentValidatedAsset` (`apps/api/src/catalog/products.service.ts:335`, `toEditorProduct(m.memberProduct, recessOn)` is the same builder as the product itself), so a recessed bundle member is reachable through the API. Side effect for ordinary bundles: a refused bundle no longer leaves its members in the cache (like deviation 6). |
| R8 | `CV2-09b2-recess-render.md` §7: 09b2 must render recess roots and positive-depth guests from `currentValidatedAsset.glbUrl` on touch and desktop, with a touch-tier acceptance test. |
| R9 | Accepted limitation, no change (hit test uses shared dims, clamp corrects; per-spot `topY` on uneven heightMap hosts). |
| R10 | A root drag frame refused by a carried recessed guest is remembered and its reason shown once at drop (`setDragging(false)`). `setRoom` stays silent (cannot be refused; validation reports). Not unit-tested: a rigid carry cannot be made to fail through the public store API without a product edit mid-drag. |
| R11 | Copy: `size` ends with a corrective step, `depth` no longer sends the customer to the vendor, new `editor.recess.noSpot` ("no free spot", used when roots that accept recess exist but are full or too small) distinct from `noHost` ("add a worktop"). `recessNoHostKey` drives add, mount switch and repick. |
| R12 | No change needed. |
| R6 e2e | Spec fixed: worktop 3.0x0.7 m, sink tapped at x-0.5, hob at x+0.7 (the old x+0.7 on a 2 m worktop was a margin refusal), delete target on a free spot, the mobile project drags with real touch events (CDP `Input.dispatchTouchEvent`) via `dragAt`. Reviewed isolated runner written in `/private/tmp/catalog-cv2-09b1/` (`env.cjs`, `preflight.cjs`, `fixtures.cjs`, `stack.cjs`, `guards.cjs`, `bucketCors.cjs`, `README.md`), modelled on 08b. |

### Verification after the review fixes

- `pnpm build` exit 0, `pnpm typecheck` exit 0, `pnpm lint` exit 0, `pnpm test` exit 0.
- Unit tests: web **521** (51 files; 504 before the fixes, +17), scene-engine 435, api 431, worker 174, catalog-manifest 182, mobile 473,
  scene-schema 16, api-client 13 (unchanged).

### Isolated Playwright run (R6)

Runner preflight (read-only) passed before launch: database `keyif_catalog_e2e`/`public`, 29 migrations verified including
`20261027190000_catalog_recess_metadata`, approved vendor row present, Redis DB 6 asset queue idle with no consumers,
ports 3101/5274 free on IPv4 and IPv6, `RECESS_ENABLED` unset in the runner environment (passed only to the owned API
child), live listeners recorded: API 3100 pid 8235, web 5273 pid 12414.

Command: `CV2_09B1_STACK_REVIEWED=1 node /private/tmp/catalog-cv2-09b1/stack.cjs`. Result (run dir
`/private/tmp/catalog-cv2-09b1/run-2217b0d8-a56e-4a4e-a57f-49a7cf58a1d6`, `evidence.json`): `passed: true`, runner exit 0,
Playwright exit 0, **4 passed (1.3m)**, `--workers=1 --retries=0 --trace=on`, run order mobile then desktop:

1. [mobile] recessed basin and hob on a worktop, ordinary tap, drag, delete/undo, save and reload
2. [mobile] an inset basin and an ordinary tap both stand on the vanity, never the tap on the basin
3. [desktop] the same as 1
4. [desktop] the same as 2

Evidence: live listeners identical before and after (3100 pid 8235, 5273 pid 12414; 3101/5274 free after shutdown),
fixture row counts back to the all-zero baseline (users, categories, products, rooms, designs, assets), shutdown complete,
no cleanup failure, bucket CORS restored byte-for-byte (sha256 prefix `8f1247fa7ec6` before and after), post-flight
preflight ready. No other database, port, Redis DB or server was touched. Note: the API 3100 listener pid changed from
989 to 8235 between the first and second preflight (its own `nest --watch` restarted while `pnpm build` rewrote `apps/api/dist`);
it was not started, stopped or signalled by this work, and it was stable across the e2e run.

### Open items after the review fixes

- R9 limitations stay documented only.
- The e2e does not yet cover a refused placement (margin/overlap) or the four-opening refusal in the real browser, nor a gate-off
  run of the 08b surface spec as the regression partner (review suggestion, left for the orchestrator).

