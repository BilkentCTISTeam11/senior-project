# CV2-07b implementation validation

Date: 2026-10-25. Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`.
Branch: `feature/catalog-v2`; starting HEAD: `dc96556` (committed spec).
Binding specification: `CV2-07b-mount-editor.md`, §6 D1–D13 overriding §1–§5.
Implemented by a **Claude implementation agent** (Codex quota exhausted until 10-30). No commit, push,
deploy, server start/stop, DB/Redis/storage command or Playwright run was made. The untracked
`CV2-03-assets-handoff.md` and `assets/` were left untouched.

## Implementation

- **Shared wall helper (D3)** — new `packages/scene-engine/src/wallMount.ts`:
  `nearestMountWall(walls, centre, back, width)` (candidates: length ≥ width, inward side holds the
  centre; ranked by distance from the back-face midpoint to the segment; ties within 1 cm → lowest
  index), `backFaceMidpoint`, `alongWall`, `wallMountPoint` (clamp inside the wall ends, centre
  `depth/2` in front), `clampPointToPolygon` (point unchanged inside the room, else the nearest point
  on the outline; exact for concave rooms). The editor drag snap (`PlacedItemMesh.tsx`, floor-plane
  fallback) uses it: side test on the pointer point clamped into the room (C2), ranking from the back
  face at the pointer, current wall kept when nothing qualifies. The wall-face drag branch uses
  `wallMountPoint` and ignores a wall face shorter than the item, falling through to the snap (C1).
- **Store `setItemAnchor(itemId, 'FLOOR' | 'WALL'): boolean`** (`editor.store.ts`), one `commit()`:
  - FLOOR → WALL: wall from the helper; position = foot point on that wall clamped to its ends,
    `depth/2` inward; `rotationY = normalizeAngle(atan2(n.x, n.z))` (D5); bottom =
    `pinnedHeight` for fixed-height items, else `defaultWallMountHeight(categorySlug, height,
    lowestCeilingOver(...))` — min `ceilingElevationAt` over centre + footprint corners (D4).
  - WALL → FLOOR: angle = `placedItemRotationY(item)` normalised; 0.02 m step along the inward
    normal; then the extracted floor pipeline `settleOnFloor` (snap → `clampFootprintToPolygon` →
    `y = floorElevationAt`), shared with `moveItem` (D6). Invalid `wallIndex` → stored angle kept,
    no step. `wallIndex` removed.
  - Refusals (return false, no history): no room/scene, unknown item/product, target = current anchor,
    current anchor not FLOOR/WALL, target not in `allowedAnchors ?? [anchorType]`, item with
    children (`parentItemId`), drag in progress, no wall long enough (D12/D13). BLOCKs such as
    OPENING_FRAME_COLLISION / STRUCTURE_COLLISION are not refused; the issue chips show them.
- **`moveItem`** uses `settleOnFloor` for FLOOR/SURFACE; CEILING keeps its polygon clamp. Small
  behavioural note: the floor elevation is now read at the clamped position (before: pre-clamp).
- **`addItem` (D9)**: WALL-default items take `defaultWallMountHeight` (ayna/tablo centre 1.50,
  televizyon centre 1.10, duvar-rafi bottom 1.20, …; fallback 1.40) under `lowestCeilingOver` the
  footprint on its wall (C7). `addBundle` keeps the 1.4 base
  (comment added). No existing unit test depended on the ayna/tablo heights; new tests cover them.
- **`replaceItem` (D8)**: store guard (no-op unless `allowedAnchors ?? [anchorType]` contains the
  item anchor); WALL items re-projected onto their wall for the new depth/width; `maxY` from
  `lowestCeilingOver` the new footprint (C7); bottom `min(y, maxY)`, CEILING `maxY`, fixed-height
  items (spots, curtains) their `pinnedHeight`. CatalogSheet prop `anchorType` → `allowsAnchor`, query
  `?allowsAnchor=<item anchor>` in replace mode; EditorPage passes the item anchor.
- **Toolbar (D1/D2)**: new `apps/web/src/editor/three/MountSwitch.tsx`, rendered in
  `SelectionToolbar` at the end, just before Replace/Delete (U3). Shown when `allowedAnchors ⊇ {FLOOR,
  WALL}` and the item is on FLOOR/WALL, wherever the toolbar shows (hidden only in walkthrough).
  `role="radiogroup"` labelled "Yerleşim/Placement", two `role="radio"` buttons (visible "Zemin" /
  "Duvar", accessible names "Zemine koy" / "Duvara monte et"; `h-full min-w-8`, group `p-0`),
  `aria-checked`, roving `tabIndex`, arrow keys move + choose; only arrow keys are stopped, so
  Ctrl/Cmd+Z, Ctrl+S, Escape, Delete and R still reach the editor (U1). A disabled option (no wall
  long enough; item carrying children) is `aria-disabled` with `title` + `aria-describedby` reason,
  and tapping it shows the reason in a `role="status"` line (U2); enabled options have no title. Both
  options are disabled while a drag is in progress (U8, no reason line). Rotation controls / height field / height handle / wall
  drag already follow `item.anchor`.
- **Chip and badge (D11)**: web `ProductQuery` gains `mountable`/`allowsAnchor` (also read by
  `fromSearchParams`, C8), `ProductCard` gains `mountable`. "Montelenebilir" toggle chip in
  CatalogSheet (add mode only; combined with category, search, has3d, pagination; reset together with
  the navigation on a rail branch change, U4) and DiscoverPage (local state like `category`; right after
  "Tümü", then a divider before the categories, U6; curated home modules hidden while it is on).
  Empty-state text when the chip is on. Wall-mount badge (BrickWall icon + text) top-right under the 3D
  badge on CatalogSheet cards and `ProductCardView` (U5). SearchPage untouched.
- **D10**: `proxyTexture.ts` glyph and `Lights.tsx` unchanged. Remaining `product.anchorType` reads
  in the editor are the product default (addItem/addBundle), `dimsOf`, the light `FixtureDims`, and the
  `allowedAnchors` fallback — none where the item anchor is meant.
- **i18n**: tr/en `editor.mount.{label,floor,wall,floorShort,wallShort,noWall,carriesItems}`,
  `catalog.{mountable,mountableBadge,emptyMountable}`; en chip "Wall-mountable", tr carriesItems
  "Üzerinde başka eşya varken yerleşimi değiştirilemez." (U7). No analytics events.

## Review fixes (2026-10-25)

Independent reviews: **independent Code Reviewer** (approve with small fixes, C1–C8) and
**independent web/editor reviewer** (ship after U1/U2; U1–U8). Orchestrator: **Claude**. All items of
`CV2-07b-review-fixes.md` are applied (details folded into the sections above):
U1 arrow-only propagation stop · U2 status line + `aria-describedby` on the disabled radio, no title on
enabled options · U3 short labels / full accessible names / `min-w-8` / `p-0` / position before
Replace · U4 chip reset on branch change · U5 badge under 3D · U6 Discover chip after "Tümü" with a
divider · U7 copy · U8 disabled while dragging · C1 short wall under the pointer falls through · C2
pointer clamped into the room for the side test (+ engine L-room hop tests) · C3 `moveItem` order test
· C4 e2e waits for the PUT after both saves · C5 e2e creates its own floor-only bookcase (`kitaplik`)
· C6 e2e cleanup also deletes the design, errors explicitly ignored · C7 `lowestCeilingOver` in
`replaceItem` and `addItem` · C8 `fromSearchParams`. `apps/worker` was not touched (its test fix is
`fce92a0`). No new independent re-review is claimed here.

## Tests added

- `packages/scene-engine/src/wallMount.test.ts` (8): back-face midpoint, back-face ranking, 1 cm
  tie → lowest index, short-wall and outward-side exclusion in an L-shaped room, null when nothing
  fits, wall-end clamp; C2: pointer past a wall stays on it, L-room inner wall reached in one move
  (inside point unchanged, outside point projected onto the outline).
- `apps/web/src/editor/editor.mount.test.ts` (18): FLOOR → WALL wall/offset/rotation/table height +
  one undo step restoring anchor/wallIndex/rotation/position exactly; wall-end clamp; dropped-ceiling
  clamp via a footprint corner (1.20 instead of 1.45); L-room inner wall, short-wall fallback, refusal
  when no wall fits; WALL → FLOOR rotation (3π/2), step + snap, wallIndex cleared, undo exact;
  raised-floor WALL → FLOOR (y = 0.15, no BLOCK); invalid wallIndex; FLOOR → WALL → FLOOR with no BLOCK
  and two undo entries; refusals (same anchor, floor-only product, CEILING item, unknown item, drag,
  children); deeper replacement on a wall has no WALL_PENETRATION; wider/taller replacement clamp;
  replace guard; addItem heights (ayna 1.07, duvar-rafi 1.20, fallback 1.40). Review fixes (+3):
  C7 addItem wall cabinet and taller replacement clamped via a footprint corner under a dropped area;
  C3 `moveItem` reads the floor at the clamped point (platform 0.15 m).
- `apps/web/src/editor/three/MountSwitch.test.tsx` (6): visibility in ORBIT/TOP_DOWN/TOP_3D/
  DOLLHOUSE/ELEVATION/FLOOR_PLAN and not in WALKTHROUGH; absent for floor-only, wall+surface and
  legacy (no allowedAnchors) products; radio-group semantics, short labels vs accessible names, no
  title/describedby on enabled options, click and ArrowLeft switching with focus and one undo step
  each; disabled wall option with describedby reason and status line on tap (U2); editor shortcuts
  propagate, arrows do not (U1); disabled while dragging (U8).
- `CatalogSheet.test.tsx` (+2): chip sends `mountable=true` (asserted on the real request URL),
  combines with category, toggles off; replace mode sends `allowsAnchor` and shows no chip; a rail
  branch change resets the chip (U4).
- `apps/web/src/pages/DiscoverPage.test.tsx` (2): chip toggles `mountable`, combines with category,
  hides home modules, mountable empty state; chip order right after "Tümü" (U6).
- `catalog.api.test.ts` (+2): `mountable`/`allowsAnchor` round-trip through the URL (C8).

## Commands and results (2026-10-25, rerun after the review fixes)

| Command | Result |
| --- | --- |
| `pnpm --filter './packages/*' build` | exit 0 |
| `pnpm --filter @keyif/web typecheck` | exit 0 |
| `pnpm --filter @keyif/scene-engine exec vitest run` | 18 files, 268 tests passed |
| `pnpm --filter @keyif/web exec vitest run` | 30 files, 263 tests passed (was 27/230 before 07b) |
| `pnpm lint` | exit 0 (`eslint . --max-warnings 0`) |
| `tsc --noEmit --strict … e2e/mount-switch.spec.ts` (standalone) | exit 0 |

## Prepared, not run: `apps/web/e2e/mount-switch.spec.ts`

Runs in both Playwright projects (mobile Pixel 7, desktop). It creates its own fixtures over HTTP
only: vendor registration → admin approval (`admin@keyif.local`) → leaves from `/categories` → a TV
1.2 × 0.08 × 0.7 m under `televizyon` and a floor-only bookcase 0.9 × 0.3 × 1.8 m under `kitaplik`,
each with a photo and `assets/parametric` polled to VALIDATED, then activated. Then a customer room
4.2 × 3.6 m: add the TV from the catalogue (badge visible), radio group checks, switch to wall (turn
controls gone, height field shown), save (waits for the PUT response) → server scene WALL /
wallIndex 0 / z ≈ 0.04 / y ≈ 0.75; undo/redo; ArrowLeft back to the floor, save (PUT awaited) →
FLOOR, no wallIndex, y = 0; chip on → request with `mountable=true`, TV listed, the fixture bookcase
gives the mountable empty state, chip off → bookcase listed. `finally` deletes the design and
deactivates + deletes both fixtures, ignoring cleanup errors explicitly.

Requirements for the orchestrator-run isolated stack (API 3101 / web 5274 / keyif_catalog_e2e):
migrated + seeded DB (admin user, v2 tree, CV2-07a placement rules), **worker running** (parametric
model generation), MinIO reachable for the photo/model.

## Limits and open points

- No browser/visual check was made (no server started, Playwright not run); the e2e spec and the
  mobile toolbar layout (wrapping with the two text options) still need the isolated run.
- The drag snap's side test uses the pointer point clamped into the room (C2): a pointer just past a
  wall stays on that wall, and an L-room inner wall is reachable in one move.
- Fixed-height items (spots, perde) keep `pinnedHeight` (centre ceiling only), matching
  `pinFixedItems`; no FLOOR+WALL category is fixed-height today.
- Behaviour changes worth noting: the drag snap skips walls shorter than the item; `moveItem` reads
  the floor height after the room clamp; `addItem`/`replaceItem` heights can now be lower than before
  next to a dropped-ceiling edge (corner sampling).
- Raw (non-A-04) M3 assets keep the known origin gap (D7); no render offset was added.
- The e2e asserts wallIndex 0 for the room-centre drop; `/rooms/rect` builds its polygon with
  `rectangularRoomPolygon` (`rooms.service.ts`), so wall 0 is z = 0 (checked in code, not by a run).
- No re-review of the review fixes is claimed; the isolated e2e run remains with the orchestrator.

## Second-takeover T1/T2 implementation — Codex, 2026-10-25

Entry verified: branch `feature/catalog-v2`, HEAD
`44c75f82b5de3c065002da8ad2f5319f1b4e7a90` (parent recovery commit), current AGENTS second-takeover
section, 2026-10-25 handoff, binding §6 D1–D13, U1–U8/C1–C8 and both takeover reviews.
Inherited 07b remains Claude implementation/orchestration; only these T1/T2 changes are Codex work.
Historical results above are retained unchanged.

Changed application files only:
- `apps/web/src/editor/three/MountSwitch.tsx`: notice stores item id, option and untranslated cause;
  render requires the same current cause for that item/option, a non-current target and no active
  drag. Text is translated at render. A resolved no-wall cause or a changed cause hides the old
  notice. Existing radio, focus, arrow-only propagation and described-by behavior is retained.
- `apps/web/src/editor/three/MountSwitch.test.tsx`: actual store replace with a 5 m-wide product,
  disabled WALL tap, then undo to the original fitting product on the same item id; verifies status
  disappears, the focused DOM radio survives, disabled/describedby clear and WALL switching works.
  Another regression changes no-wall to carrying-children and requires a new tap for that cause.
- `apps/web/src/pages/DiscoverPage.tsx`: while mountable is active and products are placeholder data,
  hide both cards and empty state, showing loading until actual data arrives. Guard is scoped to
  mountable; query/category state, Search and pagination code are unchanged.
- `apps/web/src/pages/DiscoverPage.test.tsx`: controlled hook responses model delayed
  keepPreviousData, with rendered product links. Tests observe floor-only link removal while chip
  stays active/loading, then actual filtered links or resolved empty state. Empty placeholder data
  cannot show an early empty state. Unfiltered category behavior and toggle-off remain covered.

Actual scoped commands (all exit 0; final source checked):

| Command | Result | Log under `/private/tmp/catalog-takeover-20261025/` |
| --- | --- | --- |
| `pnpm --filter @keyif/web exec vitest run src/editor/three/MountSwitch.test.tsx src/pages/DiscoverPage.test.tsx` | 2 files, 13 tests passed (8 MountSwitch + 5 Discover) | `07b-fix-tests.log` |
| `pnpm --filter @keyif/web typecheck` | exit 0 | `07b-fix-typecheck.log` |
| `pnpm exec eslint apps/web/src/editor/three/MountSwitch.tsx apps/web/src/editor/three/MountSwitch.test.tsx apps/web/src/pages/DiscoverPage.tsx apps/web/src/pages/DiscoverPage.test.tsx --max-warnings 0` | exit 0 | `07b-fix-lint.log` |
| `git diff --check` | exit 0 | `07b-fix-diffcheck.log` |

Preservation evidence: entry hashes of all 29 modified/untracked WIP files are retained in
`07b-fix-entry-hashes.json`; only the four owned application files and this appended validation
record differ from entry. Other inherited source/tests, main-owned asset handoff and asset bytes
are unchanged. `07b-fix-only.patch` records the four-file incremental diff against entry, excluding
inherited changes. No engine/store/API/drag/E2E source was edited.

Ready for parent's independent fix review. No independent acceptance or actual browser/visual/E2E
pass is claimed by this implementation. No DB/storage/Redis/HTTP/server/worker/SSH/paid action,
new agent/model switch, commit/push/PR/deploy occurred. Parent owns isolated E2E and commit.

## Second-takeover actual runtime evidence — 2026-10-25

Root recovered the original context in44c75f8 before continuation. Independent Code/web reviews
accepted the inherited C/U fixes; two P3 UI follow-ups T1/T2 were implemented in verified%81 and
independently web-source accepted. Current full scoped suites: **web30files/268tests**, engine
18files/268tests, both exit0. API+worker builds exit0; scoped13UI tests/typecheck/lint also exit0.
Logs under /private/tmp/catalog-takeover-20261025, distinct from inherited Claude results above.

Old reset/seed launcher was read and rejected for reuse (DROP public); no reset/seed/migration
ran. New read-only preflight verifies27exact migration checksums, categoryrules, existing testadmin,
closed OBJECT admission and emptyRedis6queues/noexistingconsumer. Runtime wrapper/environment/
preflight sources were root-read and independently reviewed. Initial runner HOLD found design
soft-delete handling and detached-process cleanup/signal race; both were corrected and re-reviewed.
Approved stack SHA2564da08c77088eb6b9fc53c665631350c64612945a6eac82a46280a7bb641ba9bf.

Actual parent command:
`CV2_E2E_STACK_REVIEWED=1 node /private/tmp/catalog-takeover-20261025/07b-stack.cjs`.
Result: **2/2 Playwright passed (mobile Pixel7 Chromium emulation+desktop),23.7s; exit0/no signal**.
Only API3101/web5274/keyif_catalog_e2e/Redis6/keyif-catalog were used. Owned detached API/worker/
Vite groups started and stopped; no existing service/pane restart. Worker generated only current
fixture parametric models, no paid/SSH/Blender/R2/live action. Existing app bucket/CORS bootstrap
effects were allowed with configured+dev5273/test5274origins preserved.

Run directory /private/tmp/catalog-takeover-20261025/run-275012c1-20de-4c4a-b032-e7b750a5a817.
Its exclusive0600 evidence.json was read: testExit0/no signal, no interruption/failure, allfour new
products statusDELETED+tombstones, both new designs tombstoned/no live newdesigns, postflight27
migrations/closedgate/empty runnablequeue verified, shutdownComplete=true and allfour owned
process groups gone. Accounts/rooms/audit/softdeleted rows/storage objects remain according to
normal e2e semantics; this is not full rollback or a zero-write check.

Trace ZIPs were retained privately (contain test auth/network data; do not commit raw traces).
Root extracted and visually inspected actual Turkish UI frames at412x839 and1280x720: FLOOR/WALL
selected toolbar, shortlabels/heightfield/replace/delete fit without clipping; mountable chip and
3D/mount badges readable; filtered TV and empty-bookcase state visible. Frame paths and timestamps
are /private/tmp/catalog-takeover-20261025/visuals/verified-index.json. Initial time-nearest desktop
frames that still showed loading/pre-add were not treated as proof of the resolved state; later
verified frames were selected. No real phone, AT/screenreader or English-browser pass is claimed.

Post-run catalogueAPI3100/categories and web5273HTTP200; M8 listeners3000/5173/8081 retained;
test3101/5274closed. UI fixes and actualrun await final independent evidence/visual acceptance
before local commit. No push/PR/deploy or main-owned assetinput change.

## Final independent acceptance

Code review accepts final source/provided local runtime evidence; only the four T1/T2 files differ
from its inherited19-file snapshot (final composite SHA256d7b76330abb124aaa67c390fe3a59e45da951a2db2788a729342c146cec8a1d2).
Web/editor reviewer directly viewed allseven verified frames and accepts bounded Turkish412x839/
1280x720source/runtime/visual scope with no visible blocker. Both complete reports are preserved
in CV2-07b-takeover-code-review.md and CV2-07b-takeover-web-review.md; exact runner history is
CV2-07b-stack-review.md. Neither reviewer executed tests/services; root-run and source-only roles
remain explicit. No additional source fix or broad suite was requested before local commit.

A separate read-only post-shutdown preflight1f33b525-2219-4842-857e-38cb9f9e60dd verifies
zeroRedis6blockedconsumers and zero runnable/delayed jobs,27migrations/rules/closedgate retained.
This complements the run's pre-shutdown expected one owned consumer; completed job records and
test fixture tombstones are retained, so it is not an empty-Redis/full-rollback claim.
Allfive main-owned handoff/asset input hashes still match the entry snapshot.

Authorship: original07b implementation/orchestration/review fixes are inheritedClaude work; current
recovery, independent follow-ups, T1/T2 and actual runtime evidence are Codex continuation. Local
07b delivery retains the legitimate inheritedClaude co-author trailer. No push/PR/deploy/R2/liveDB.
