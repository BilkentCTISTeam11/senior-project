# CV2-24 rev 9: architect review (draping bedding, §4.2a, §5a, §5b, §7, §10)

- Reviewed: `docs/tasks/catalog/CV2-24-bedding-guests.md` rev 9 (commit 3892feb6, branch `feat/cv2-24-b2-gen-bedding`).
- Code: `origin/main` 534f7591. The 66-D branch `feature/editor-bedding-fit` 2dafc26e is not merged into main (6 commits ahead).
- Reviewer: independent architect sub-agent, read-only on code. Date 2026-11-14.

## Verdict: REVISE (§5a and §5b only). Step 4b may proceed.

The asset side (§4.2a) is sound. The bbox, support and drape arithmetic checks out:
- Table 4.2a-3 is correct.
- The Table 4.2a-4 hems and margins are correct.
- The pick inequalities of §4.2a.8 hold.
- The 1 250-row fit-matrix expectations (seat 0.3996 / 0.2997 from the 0.9 × H low-model rule) are correct.

Step 4b (generator, receipts, fit matrix v2, prototype) can go ahead unchanged, apart from F12.

The engine rule (§5a) needs a rev 10 before step 4e starts. Three blockers:
1. The validation rule as written lets a draped duvet float 30 cm above the bed and still validate. Acceptance test 4 asserts the opposite (F1).
2. The load and room-edit re-support undoes both the sink and the layer lift (F2).
3. Nothing constrains a drape guest's rotation relative to its bed, and the AI solver actively proposes +90° (F3).

I also recommend not redefining `footprintOf` and adding an explicit `supportFootprintOf` (F4).

## Findings

### F1. BLOCKER: the seat-range rule does not catch a floating drape guest, and acceptance test 4 contradicts it
**Evidence.** On the seat-fraction path, `validation.ts:1179-1181` only checks `y ∈ [bottom + 0.05H, bottom + 0.95H]` (± 1 cm). It never compares y with `support.topY`. With 66-D every bedding guest goes through this path, because `hostCarriesGuest` excludes bedding from `carriesItems`.

Rev 9 only moves the tested value to the rest plane `y + down`. Take a duvet saved at `y = seat` (not sunk):
- on `baza-kapitone` its rest plane is 0.52 + 0.30 = 0.82, inside [0.058, 1.098];
- on `dosemeli-cerceve` it is 0.78, inside [0.053, 1.013].

So it validates on every B1 bed. §5a.9 test 4 ("the same guest saved at `y = seat` is a `base-height` BLOCK") would fail against the rule as specified. A floating duvet is exactly the failure that §7 warns about for "4b before 4e" and for any path that misses `surfaceGuestBaseOf`. Validation is the only net, and it has a hole.

**Required change.**
- For a guest with `drapeOf(dims) !== null` (layer 0, always directly on the seat): **the rest plane must equal the seat plane** (`|y + down − support.topY| ≤ SURFACE_BASE_TOLERANCE`), otherwise `base-height` BLOCK.
- Keep the wide range only as the `sameBinding` fallback, as a WARNING. That preserves the "a fraction edit never makes a saved design unsavable" property of task 63.
- Apply the rest plane in **both** places that read y on the soft path: the seat-fraction branch, and the `sameBinding && !carries && inSeatRange(softSeatRange(...))` fallback at `validation.ts:1182-1183`.
- Use one helper `restPlaneY(item, dims)` so the editor and the server cannot drift.
- Keep test 4 as written; it then passes.

### F2. BLOCKER: load-time and room-edit re-support resets the drape sink and flattens layers
**Evidence.**
- `resupportGuests` (`ceilingCheck.ts:41-71`) puts every non-recess SURFACE guest back to `surfaceGuestBase(topY)` whenever it is more than 1 cm off.
- It runs on every editor load (66-D `editor.store.ts:1193`), on `relevelForRoom` (`ceilingCheck.ts:101`), and on the server's `adaptForLoad` room-save check.
- §5a.2 lists `ceilingCheck.ts:64` for the sink, which fixes the duvet itself.
- But nothing re-applies the 66-D layer lift there. `reseatBeddingLayers` (66-D `beddingLayers.ts:72`) is called only from store edit paths (`editor.store.ts:2246`, `:2981`), never on load.
- Today the lift is about 1 cm (a bedspread), so the bug hides inside the 1 cm tolerance. With rev 9 it becomes 5.5 cm (duvet) or 6-8 cm (throw stack). After every reload a pillow or throw that rests on the duvet is pushed down into it.
- This partly exists in 66-D already; rev 9 makes it visible and is the spec that claims "a pillow on a duvet rests at the seat plane plus 5.5 cm" (§5a.7).

**Required change.**
- `resupportGuests` uses `surfaceGuestBaseOf` and the engine's `beddingLayerY` for layers > 0, lowest layer first. That is the `reseatBeddingLayers` algorithm, moved into the engine so the server's `adaptForLoad` models the same load.
- Add the acceptance test: "save, reload, `relevelForRoom`: the duvet stays at `seat − 0.30`, a pillow over it at `seat + 0.055`, a throw over it at `seat + 0.055`, a pillow over the throw over the duvet at `seat + 0.055 + throw height`".
- Put the change in 4e (engine) with a 66-D item in §5b.

Related (Minor): `reseatBeddingLayers` skips layer 0. When a bed is replaced and the guest falls back to the rigid carry (uncached family, §5 "66-D behaviours"), `carryGuests` keeps the old y offset, so the duvet is not re-sunk on a bed with a different seat height. Under F1 that becomes a `base-height` BLOCK instead of a silent float, which is acceptable. A layer-aware `resupportGuests` that also re-seats layer 0 fixes it.

### F3. BLOCKER: a drape guest's rotation relative to the bed is unconstrained
**Evidence.**
- The AI layout solver tries both `angle` and `angle + π/2` for every SURFACE probe (`layout/candidates.ts:450`).
- A 160 duvet has support 1.625 × 1.42. Rotated 90° on a 160 × 200 B1 bed (bbox about 1.66 × 2.068), it passes `surfaceSupport`: 1.42 ≤ 1.70 across and 1.625 ≤ 2.108 along. It therefore validates, with its skirt hanging over the head and foot and its rolled head edge on one side.
- A 180° duvet that is moved back into the support rectangle also validates. Its foot skirt hangs 0.30 m down through the headboard.
- Rev 9 documents only the 180° case as a "limit" (§5b item 7). The 90° case is not mentioned.
- These are not visual nits. The engine would accept, and the AI would propose, scenes whose drape geometry is wrong.

**Required change.**
- A drape guest (`drapeOf !== null`) must share its host's rotation: `|wrap(guest.rotationY − hostRotation)| ≤ 1°`.
- Validation: otherwise `ANCHOR_SURFACE` BLOCK with reason `drape-rotation`, or a WARNING when `sameBinding` and the product are unchanged.
- The editor disables or snaps rotation for drape guests.
- The AI solver skips the `+π/2` probe for them.
- Add the test: 90° and 180° drape guests are refused, and a pillow or throw is unaffected.
- Remove the 180° case from §5b item 7 "documented limits".

### F4. MAJOR: redefine `footprintOf`, or add an explicit `supportFootprintOf`? Prefer the explicit one.
**Inventory of `footprintOf` callers on main** (and the 66-D additions), and what each needs for a drape guest:

| Caller | Sees a drape guest? | Needs |
|---|---|---|
| `validation.ts:921` `placedEntryOf` → `p.fp` / `p.corners` (`ROOM_BOUNDARY` :663, `OPENING_FRAME_COLLISION` :823-826, `STRUCTURE_COLLISION` :844, `surface-guests` overlap :1257, `itemIssues`) | yes | support (boundary, guests); see F6 for openings and structures |
| `validation.ts:1172` host `p.fp` passed to `softSeatSupport` / `surfaceSupport` | host side only | outer (the bed); unaffected |
| `surfacePlacement.ts:25,31` `itemSurfaceSupport` guest arg | yes | support |
| `surfacePlacement.ts:127` `clampSurfaceGuest`, `{...footprintOf(), cx: 0, cz: 0}` | yes | support **with the offset kept**; the spread drops `cz` |
| `layout/candidates.ts:70,201,588,633,638` | 201 is the host; 588-638 are FLOOR probes | unaffected |
| `layout/cohesion.ts:98`, `effective.ts:582`, `livingPair.ts:423`, `quality.ts:115`, `scoring.ts:61,295,329,424,430`, `solve.ts:129,1087,1160,1233,1259,1492`, `useZones.ts:66` | AI scoring and solving; guest entries are at most inside the host | indifferent (support is inside the bed); not verified line by line |
| `layout/scoring.ts:225` `wallFit`, `{...footprintOf(), cx: 0, cz: 0}` | FLOOR items only | unaffected, but the same centre-override pattern |
| `apps/web/src/editor/guests.ts:125` `onTopSpot` occupied siblings | yes | support |
| `apps/api/test/live/eval/seat-facing-metrics.ts` | eval only | indifferent |
| 66-D `bedding.ts:160` `beddingLayerItemOf`, `beddingFit.ts:119,121` `beddingOnTopSpot` | yes | support |

Callers that **do not** use `footprintOf` and build from raw `dims.width/depth` or `geometricSize` (always the outer bbox, whatever rev 9 does):
- the 2D plan `FloorPlanView.tsx:398-405`;
- the 3D outline `PlacedItemMesh.tsx:247` (`ItemOutline`);
- `MeasurementOverlay.tsx:192`;
- `lowestCeilingOverItem.ts:28`;
- `ceilingFit.ts:45` / `verticalFit` (outer, which is correct for the ceiling);
- `onTopSpot`'s probe at `guests.ts:142-148` (outer, centred: **missing from §5a's change list**);
- the recess paths in the store (`editor.store.ts:2691,2703`; recess only);
- `compositions.ts` (FLOOR or modular only);
- mobile `FloorPlanCanvas` (captured objects only);
- `captureChecks` (captured objects only).

**Conclusions.**
- The spec's claims "the 2D plan draws the support footprint" (§5a.4 note, §5b items 2 and 7) and "`outerFootprintOf` for the renderer, the 2D plan, the selection box and snapping" are **wrong**. Those paths never call `footprintOf`; they already draw the outer bbox. `outerFootprintOf` has no caller and should be dropped.
- Redefining `footprintOf` breaks an implicit invariant: `cx/cz == item.position`. Two existing sites override the centre with a spread (`surfacePlacement.ts:127`, `layout/scoring.ts:225`), and any future "clamp the footprint, write `cx/cz` back into `position`" round-trip would drift a drape guest by `foot/2` (2.75 cm) per edit. The behaviour change is also invisible at the ~35 call sites.
- **Required change:**
  - keep `footprintOf` as the bbox at the position;
  - add `supportFootprintOf(item, dims, polygon)` (support dims, offset centre; identical to `footprintOf` when `drapeOf` is null or `item.anchor !== 'SURFACE'`);
  - switch exactly the "support" rows above: `placedEntryOf` for SURFACE entries, the guest argument of `itemSurfaceSupport`, `clampSurfaceGuest`, `onTopSpot` occupied list **and** probe, `beddingLayerItemOf`, `beddingOnTopSpot`, and `fitsHost` through `supportDimsOf`.
- Test 2 becomes: "`footprintOf` is byte-identical for every product, and `supportFootprintOf` equals `footprintOf` for every non-drape product".
- `clampSurfaceGuest` clamps the support centre and converts back with `+foot/2` along the guest's +Z (test 10 stays).

### F5. MAJOR: the drape detection heuristic (`drapeOf`) is too loose for a leaf that vendors can fill
**Evidence.**
- `drapeOf` returns the drape when `height ≥ down + 0.005` and width and depth exceed small minima.
- The leaves are new, so today only CV2-24 products sit in them. But vendor upload and image-to-3D (CV2 task 6) can put a product into `yorgan-nevresim`.
- A folded or rolled duvet model 0.31-0.45 m tall would be sunk 0.30 m into the mattress and get a 5.5 cm narrower support footprint.
- A vendor model with a 0.50 m drop would be sunk only 0.30 m.
- `geometricSize` falls back to `Product.width/depth/height` when bounds are missing or `glbUrl` is null (`geometricSize.ts:14-22`), so `drapeOf` may judge listing dims instead of the model.
- The server uses the strict-current VALIDATED asset; the web uses the displayed asset (`productDims.ts:42`, `designs.service.ts:1037`). A version change in flight can make the two sides disagree on `drapeOf`.

**Required change** (either option is acceptable; the spec must pick one):
- **(a)** Tighten the guard to the table's shape:
  - `height ∈ [down + 0.005, down + topMax]`, with `topMax` 0.07 for the duvet and 0.02 for the bedspread;
  - `width − 2·side − 0.025` within 5 mm of a mattress width in {0.90, 1.00, 1.20, 1.40, 1.60, 1.80};
  - `depth − foot` within 5 mm of an allowed support length (1.32, 1.42, 1.90);
  - and, for v1, refuse vendor uploads into the two drape leaves (admin and platform only) until per-asset metadata exists.
- **(b)** Pull the per-asset metadata alternative (§5a.1) into v1: additive nullable `Asset3D` columns, like `recessDepth`. This is one additive migration but makes the drape explicit.

Either way, §10 Q8 is **not only card text**. Decide that listing dims equal the outer bbox, because the fallback path feeds `drapeOf` and every check, and add a parity test that web and server `drapeOf` agree for the B2 products.

### F6. MAJOR: the collision table (§5a.4) misses openings and structures
**Evidence.**
- `OPENING_FRAME_COLLISION` (`validation.ts:820-826`) tests `p.fp` with `p.item.position.y` and `p.dims.height`. With the support footprint that is a mixed volume: support XZ, extruded from the hem to the top.
- `STRUCTURE_COLLISION` (`:839-852`) tests `p.corners`, so a skirt clipping into a column is silently ignored.
- Neither row is in the table.

**Required change.** Add both rows with the explicit choice:
- support footprint for both, documented as "skirt may clip a column or frame, like a wall";
- or outer footprint for these two checks and support elsewhere.

My recommendation is support everywhere for guests: the bed itself is already checked, the skirt is at most about 5 cm outside the bed bbox, and a BLOCK would make a bed flush to a column unsaveable. Put it in the §5c risk list next to walls and nightstands.

### F7. MAJOR: `drape-floor` must be gated, and the reason needs UI copy
- **Gate.** Apply the vertical admission only when `drapeOf(guest) !== null`, so "no-op without a drape model" holds by construction.
  - It needs the guest's `down` inside `softSeatSupport`, a signature change on an exported function that 66-D also calls (`bedding.ts:80`).
  - Or check it in `itemSurfaceSupport` and validation instead.
- **Path.** With 66-D, bedding never takes the `surfaceSupport` (carriesItems) path. Specify `drape-floor` on the soft-seat path only, plus a defensive BLOCK in validation if a drape guest ever reaches the carries path.
- **UI copy.** The store builds the drag-preview notice as `'editor.surface.' + result.reason` (`editor.store.ts:3529`). So `editor.surface.drape-floor` (and `drape-rotation`, F3) are needed in en and tr, besides `editor.bedding.tooLow`. `recessNotices.ts` SHARED is a `Record<string,string>`, so the widened union does not fail to compile there; map the reasons or document that they fall through to `null`.

### F8. MAJOR: rollback order and the "4e first is always safe" claim
- 4e first is safe as a runtime no-op (with F7's gate). But 4e and 66-D both edit `validation.ts` around 1132-1183 and `softHost.ts`/`surfacePlacement.ts` imports. Q7 decides who rebases, so answer it before 4e starts, not after.
- My recommendation: 4e goes on main **after** 66-D merges, or into the 66-D PR. Two windows editing the same validation block in parallel is the larger risk, and B2 ACTIVE needs both anyway.
- **Rename to force adaptation.** Remove `surfaceGuestBase(topY)` for guests (keep a recess-only name) so that any unadapted call site, including the 66-D branch at merge, **fails to compile** instead of silently floating a duvet. That turns §5b item 3 from a checklist item into a compiler check.
- **Rollback.** Once B2 is ACTIVE, rolling back 4e makes every saved draped duvet a `footprint` BLOCK, and F2's re-support floats it on load. State the order: re-HIDE the B2 duvets and bedspreads before any engine rollback; never deploy an engine without `drape.ts` while B2 is ACTIVE.

### F9. MINOR: a drape on a non-bed soft host
- The frozen soft-host v2 lists the drape leaves only on `yatak` and `cocuk-karyolasi`, so sofas take only `battaniye`, which has no drape. That is correct.
- The soft-host rules stay admin-editable. If an admin adds `yorgan-nevresim` to `kanepe`, the engine would sink and drape a duvet over a sofa front.
- Either restrict `drapeOf` to hosts whose category is in {`yatak`, `cocuk-karyolasi`}, or document it as an admin-only misconfiguration.

### F10. MINOR: stacked guests and the head edge
- The layer arithmetic in §5a.7 is correct: `y + down + height − down = seat + top`.
- But 66-D's `beddingLayerItemOf` already gives the right top when y is known (`y + outer h = seat − down + top + down`). The change matters only for the `y ?? seatY` branch. Say so, so the implementer does not "fix" it twice.
- Duvet head edge at `zmin + D − Lt ≥ zmin + 0.62` against the pillow zone end `zmin + 0.60`: no overlap, so the pillow rests at the seat. The bedspread (1.90) does overlap the pillows, which rest at `seat + 0.010`. Both match the spec.

### F11. MINOR: listing, catalogue and importer
- No Prisma, DTO or API change is needed for v1 as specified, and no stored scene holds a drape product (the leaves are new and B2 is not imported). "No migration" therefore holds for v1.
- The drift tripwire (one JSON, pytest and vitest) is good. Add that the table carries a `version` and that a future change to a number needs a scene migration note, because stored y values encode `down` (with F1 a changed `down` becomes a `base-height` BLOCK or WARNING on stored scenes).

### F12. MINOR: fit-matrix parity must not be circular
- The Python `fit_fixture` must derive the support footprint from `drape-table-v1.json` and the outer `w/l/outerH`, the same way the TS side derives it through `drapeOf`.
- If it reads its own `supportW/supportL` from the generator intent, both sides agree trivially.
- Assert in pytest that `supportW == w − 2·side` and `supportL == l − foot` from the table, and give the TS test only the outer dims (as §4.2a.8 already says).
- Add rows for the 90° rotation refusal (F3) to the engine tests, not to the fixture.

## Answers to the questions asked
1. **`footprintOf` redefinition.** Safe for the current callers in practice: the drawing paths never used it, and the AI scoring only sees guest boxes that lie inside the host. But it is fragile (the centre-override spreads, an invisible behaviour change, `outerFootprintOf` without callers). Use an explicit `supportFootprintOf` at seven choke points (F4).
2. **Vertical model.**
   - Correct: the sinking by `down`, the hem at `seat − down`, the B1 hems of 6-22 cm, the vertical admission, the bedspread refusal below 0.44 m and the synthetic-host expectations.
   - Incorrect: the range check (F1) and the re-support on load and room edit (F2).
   - Rotated host: the offset convention `dx = cz·sinθ, dz = cz·cosθ` matches `footprintCorners`.
   - Rotated guest relative to host: unconstrained (F3).
   - Throw on a sofa: unaffected.
   - Stacked guests: correct only once F2 is fixed.
3. **Ignoring the drape for walls and neighbours.** Acceptable, and it creates no invalid saved scenes. Floor pairs, the walkway and clearance are FLOOR-only. Add the two missing rows (F6). The visual clipping is a documented limit (Q4).
4. **Migration.** None needed for v1 if F5(a) is chosen; one additive migration if F5(b) is chosen. Q8 must be decided as the outer bbox (F5).
5. **Deploy and ordering.**
   - "4e first is safe" holds at runtime once F7's gate is in.
   - "Assets HIDDEN until 4e and 4f" is right.
   - Add the compile-time rename and the rollback order (F8).
   - The coupling to the unmerged 66-D is real at the source level (the same validation block), not only through data.
6. **Testability.** The 1 250-row matrix and the pick parity are sound, provided the parity is not circular (F12). Add the reload test (F2), the rotation tests (F3), the floating-duvet BLOCK (F1, the existing test 4) and the `supportFootprintOf` identity test (F4).

## Not verified
- Whether any B2 asset (rev 8 or rev 9) was imported into a scratch, e2e or live DB, and whether admins or vendors can place HIDDEN products in a design.
- The AI layout files (`solve.ts`, `scoring.ts`, `cohesion.ts` and the rest) line by line, including whether the AI propose pipeline can emit bedding guests at all.
- Mobile paths beyond `FloorPlanCanvas` and the capture files, and `snap.ts` (not read).
- Whether the vendor upload flow can target the `yorgan-nevresim` / `yatak-ortusu` leaves today.
- The generator code of step 4b. Only the spec text was reviewed: no Blender run, no tests run.
