# LV-8e / 8f / 8g — Design zones in the editor: floor and ceiling zones, wall zones and joinery, skylight (spec)

Status: rev 1, 2026-11-14. Implementation spec for parts 8e, 8f, 8g of `LV-8-surface-design-plan.md` (§4c) on the design layer of
`LV-8-ADR-1-design-layer.md` (owner answers 1-4 recorded; 5-6 open with defaults). Spec only; nothing is approved for coding until the
sign-offs of §8. Interaction model: `LV-8b-visual-editing.md` (reused, not re-invented).

Verification baseline: code read-only in `/Users/ulasctmac/projects/renoda-lv-specs`, branch `feature/lv-integration`, commit
**b602d42c** (ADR-1 stage 1b) with stage 1a (free colour) and the 8b plan-editing code (steps 1-3) in the same tree. "Verified" below means
read in that tree. **(unverified)** marks claims I did not confirm; they are collected in §11.

## 0. What the owner asked, and where it lands

| Owner need (his words, relayed) | Part | Answer in one line |
|---|---|---|
| select pieces of the floor, split into zones, own finish (colour or Katalog product, nearest paint "bunu satın al") | 8e | `FLOOR_ZONE` + new finish-only `CEILING_ZONE`, drawn in the plan, priced |
| same for the ceiling | 8e | `CEILING_ZONE` (finish only, one ceiling plane); `CEILING_PRESET` stays blocked (Q4) |
| "özel duvar": own colour/finish | 8f | `WALL_ZONE.finish`, drawn as bands on one wall |
| own thickness (protrusion), opening / niche | 8f | `protrusion` 1-30 cm (lining), `niche` 2-8 cm (`nicheMax`, §3.5) |
| add a NEW wall not in the scan | 8f | `NEW_WALL` (a structure), drawn in the plan |
| custom joinery (TV unit, wardrobe, shelves) | 8f | `JOINERY`: unpriced box with a finish (owner answer 2) |
| real skylight, daylight in, sky visible, catalogue-selectable | 8g | `CEILING_OPENING`, roof host only; honest light model in §4.4 |
| designed doors/windows through scanned walls | deferred | `DesignOpening` (8f.2) waits for Katalog products (owner answer 3) |
| a designed rise cannot remove a scanned podium | 8e | refused, `DESIGN_ZONE_OVERLAPS_FACT` (verified in `resolveDesign`), owner answer 1 |

### 0.1 What exists at b602d42c (verified) and what does not

- Schema (`scene-schema/src/index.ts:948-1068`): all six kinds parse; `FloorZone` (polygon 3-32, holes <= 8, `finish`, `elevation` 0-0.6),
  `WallZone` (`wallId`, `from`, `to`, `top`, `finish`, `protrusion` 0.01-0.30 XOR `niche` 0.02-0.25, `opening`), `NewWall`, `Joinery`,
  `CeilingOpening` (rect, `host`, `wellDepth`, `splay`, `productId`). `DesignOpening` is parsed only.
- Engine (`scene-engine/src/designZones.ts`, `effectiveRoom.ts`): `resolveDesign` merges floor rises into `raisedAreas`, ceiling-preset areas into
  `ceilingAreas`, `NEW_WALL` and a **full-height** protrusion lining into `structures` (a lining that stops below the ceiling is NOT a structure
  and nothing but the renderer will know it), keeps niche, joinery and ceiling openings only in `designOf(room)`. `designLayerIssues` blocks
  **every** zone `productId` (`DESIGN_ZONE_PRODUCT_UNSUPPORTED`) and every `CEILING_PRESET` (Q4). `shiftDesignZones` exists, not wired.
- Cost: `cost.ts` runs on `effectiveRoom` but `surfaceReferences` yields no zone references; its own comment says zone finishes are not
  priced. `surfaceProductIds` already lists zone product ids (verified).
- Web render: `RoomShell` builds `effectiveRoom(room, {designZones})` and draws `DesignFloorZones` (flat triangles, finish `key` colour or
  `colorHex`, **no texture, `raycast={() => null}`**). Wall zones, new walls (as structures they DO render, unfinished), joinery, ceiling
  openings do not render. `FloorPlanView` reads the stored room (8b: `draftRoom ?? room`) and draws no design zone **(unverified whether
  it draws designed rises)**. Capabilities: web declares `design-zones-v1` only; `design-walls-v1`, `design-openings-v1` are undeclared, so
  such a design opens read-only. API flags `DESIGN_*_ENABLED`, `MATERIAL_COLOR_ENABLED` exist, default false.
- Free colour (stage 1a): `normalizeColorHex`, `deltaE2000`, `nearestPaintProduct` (tiers 1/5/12, LITRE + target filter),
  `FreeColorField` inside `SurfacePicker` (`SurfaceCatalog.tsx:159`, gated by `features.materialColor`), `nearestBuiltinKey`.
- 8b (steps 1-3 coded, flag `VITE_AREA_EDIT`): engine `areaEdit.ts` (`applyDrag`, `createSnapIndex`, `handlesOf`, `releaseDrag`, labels),
  web `areaEdit.store.ts`, `areaEdit/AreaEditLayer.tsx` etc. Step 4 (3D handles) is not coded.

### 0.2 Amendments to ADR-1 this spec makes (each needs the sign-off named in §8; none is in code yet, nothing is deployed)

| # | Amendment | Why |
|---|---|---|
| A1 | Finish zones of one surface and level must **not overlap** (BLOCK `DESIGN_ZONE_OVERLAPS_ZONE`, >= 0.05 m2 floor/ceiling, >= 1 cm2 wall); "later paints over earlier" is dropped | no polygon union exists: with overlap, "base area minus zones" and zone prices are inexact. Disjoint zones make price = sum, no "Öne getir"; **one layering exception** (A5): a designed rise's own finish applies only where no finish-only zone of the same level covers it, resolved in `resolveDesign` |
| A2 | New kind `CEILING_ZONE` (finish-only, one ceiling plane) | a ceiling finish zone has no carrier: `CEILING_PRESET` is blocked by Q4 and also changes geometry |
| A3 | `WallZone` gains `bottom?` (0 <= bottom < top) | an accent panel or an upper band needs a start height |
| A4 | The `DesignOpening` family splits off: `design-wall-openings-v1` (flag `DESIGN_WALL_OPENINGS_ENABLED`); `design-openings-v1` = `CEILING_OPENING` only | else declaring `design-openings-v1` for 8g would make a wall opening editable but invisible while 8f.2 is deferred. Nothing declares the key yet, so the split is free |
| A5 | A finish zone must lie on **one level** (stored overlaps: the **earlier zone in array order wins**, the later is dropped with the code, as `designZones.ts:~253` does for rises) (`DESIGN_ZONE_SPANS_LEVELS`) and is lifted onto scanned podiums too | the stage-1b lift uses the first triangle's centroid and designed rises only: a finish over a scanned podium renders under its top |
| A6 | Niche depth capped by `nicheMax(room, wallIndex)` = wall body - 0.02 m = **0.08 m today** (body `WALL_THICKNESS` 0.10, verified `extrude.ts:40`) | a niche of exactly 10 cm leaves no back wall; the cap is one function so LV-8k (real wall thickness) changes only it |

Because stage 1b is unpushed with flags off, A2-A4 are additive edits to the schema before any deploy (`SCHEMA_VERSION` stays 1).

## 1. Shared foundation (built once in 8e, reused by 8f and 8g)

### 1.1 Two save paths: reuse the engine and the plan layer, not the 8b store
The 8b `areaEdit.store` owns a **room** `ListDraft` (explicit "Kaydet", one room PATCH, history reset on save). Zones are **scene** data:
they save through the design autosave and `editor.store` `commit()` (verified: "every mutation goes through commit(): undo history, dirty,
re-validate"). Therefore:
- **Reuse:** `applyDrag`, `createSnapIndex`/`snapPoint`, `handlesOf`, `labelsFor`, wall names, the plan layer's pointer handling, handle
  styles, the 12 px snap rule, 44 pt targets, second-finger cancel, lightweight preview (8b §1-§3).
- **Do not reuse:** its history, its draft, its save. A zone drag commits **once on release** as one `commit` (one undo step, the store's own
  undo), exactly like a placed-item drag. A new `useDesignZoneEdit` store holds only selection, mode, gesture and `drag` preview.
- **Engine change (8e-1):** `AreaEditKind` (`'raised' | 'ceiling'`, `areaSteps.ts:23`) gains `'floorZone' | 'ceilingZone'`. The adapter
  `zoneAsArea(zone)` presents a zone as an `EditableArea` (polygon, holes) in a scratch `EditRoom`; `releaseResult`/`commitArea` for these kinds run
  **`designLayerIssues` on the layer**, not `validateRaisedAreas` (which would refuse overlapping or elevation-less zones). Unbuildable still
  reverts with a toast; layer issues keep the edit and turn the zone red (8b §3 rule). Split/band chords are not offered for zones in the
  drag model; "split by a line" (§2.2) is a creation tool that produces polygons.
- **Decision (8e-3 review, 2026-11-14): "refused" means BLOCK, not "not added".** A zone that overlaps a scanned podium (`DESIGN_ZONE_OVERLAPS_FACT`), another zone, spans levels or planes is KEPT by `addZone`/`editZone` and drawn red with the live text; the layer BLOCK stops the save. Only unbuildable shapes (geometry, outside the room, duplicate id, caps) are reverted.
- **Re-levelling (blocking fix).** A plain `commit()` does not re-level floor items: `editor.store` ~4537-4568 only derives run poses, prunes curtains and validates; re-levelling
  happens in `setRoom` through `relevelForRoom` (~1464-1491: `settleFloorItems`, `resupportGuests`, `deriveRunPoses`, verified). So **every zone commit that changes a rise** (create, move, delete,
  `elevation` edit) runs those same steps under the new `effectiveRoom` **inside the same commit** (one undo step). Owner rule "never change existing items without approval" (8h §16): the re-level here
  applies **only to items inside the area the user's own zone edit changes**, nothing else moves; a count notice shows "N eşya yeni seviyeye taşındı" (undo restores). 8e-1 test: item on the
  floor, add a rise under it, one commit lifts it, one undo returns both; an item outside the zone is untouched.
- **Versions and room saves.** Two independent versions exist: the design autosave `baseVersion` (`designs.service` ~343) and the room PATCH `updatedAt`. Undo does not undo a saved room change. An 8b room save
  re-runs `designLayerIssues` under the new room and lists zones that became `DESIGN_ZONE_OVERLAPS_FACT` / `DESIGN_ZONE_OUTSIDE_ROOM` (WARN) in the room sheet before the owner confirms.
- The shared sheet is `DesignZoneSheet` (bottom sheet, 8b sheet rules: dragged only by its grabber).

### 1.2 Surface selection (floor, ceiling, wall): extend what exists
`ShellSelection` already has `{kind:'wall', index}`, `{kind:'floor'}`, `{kind:'ceiling'}` (verified, `shellSelection.ts`) and the 3D wall
click already computes the click point along the wall (`finishWallPick(index, along)`, verified). Flow:
1. Tap the surface (3D or plan). The existing shell toolbar gains **"Bölgele"** (Zone) when `features.designZones` (floor/ceiling) or
   `features.designWalls` (wall) is on and `VITE_AREA_EDIT` is on (the zone tools live in the 8b edit layer).
2. "Bölgele" opens `DesignZoneSheet` for that surface: the zone list (rows with badge "Tasarım", name, area, finish swatch), "Bölge ekle",
   and the finish chooser of the selected zone. Opening a row selects the zone; the plan shows its handles (floor/ceiling) or wall bands.
3. Tapping a zone fill in the plan, or the floor in 3D, selects the zone under the finger by **point-in-region on the horizontal plane** (the
   zone meshes keep `raycast = null` and 8b's smallest-area-first rule; no mesh picking, no cost per frame).
4. Wall selection from the plan: the numbered wall badges of 8b §2.1 become tap targets in zone mode.

### 1.3 The finish chooser (floor, ceiling, wall zones, new walls)
It is the existing `SurfacePicker` (Kütüphane + Katalog tabs + `FreeColorField`), unchanged except the host: `onPick(material)` writes the
zone's `finish` instead of `scene.floor`. Per target: `FLOOR` / `CEILING` / `WALL` (verified `SurfaceTarget`). Behaviour kept from stage 1a:
free colour writes `{ key: nearestBuiltinKey, colorHex }`, "Bu renk fiyatlandırılmaz", the suggestion card (`PaintSuggestion`) with
swatch pair, product, vendor, tier (EXACT/CLOSE/FAR), estimated cost, "Bunu satın al" = one explicit tap, one undo step, replaces the colour
by `{ productId, variantId?, key }`. **New in 8e:** the cost estimate on the card uses the **zone's net area** (§2.5) and the existing
`surfaceWaste`/litre rules; no paint within 12 or none declaring the target: the card is absent with the existing line (owner answer 4).
**Joinery** (8f) offers the library tab and free colour only: no Katalog tab, **no suggestion** (unpriced by owner answer 2).

### 1.4 Wall-id keying (8f; also 8g codes)
Wall zones and joinery key by `wallId` (`room.walls[i].id`, verified in `resolveDesign`). Verified: `mintWallIds` exists (`wallIds.ts`), the
API mints ids through `ensureWallIds` (`rooms.service.ts:~911`), `copyDocument` keeps wall ids (comment at `:1063`). A room **without** `walls[]`
(old scans) has no id to key by: every wall zone would be an orphan at once. So the zone sheet for a wall of such a room shows "Duvarlar
numaralanıyor" and first calls the room write that mints ids (`POST /rooms/:id/wall-ids`, `rooms.controller.ts:90-96`, `ensureWallIds`, idempotent, 409 `ROOM_CHANGED`; verified).
No wall zone can be created before ids exist (`WALL_IDS_MISSING` is a UI state, not a stored code).

### 1.5 Dependencies the three parts share
`effectiveRoom` selector and `designOf` (verified), the capability/flag machinery (§6), pricing core (§2.5, built in 8e, used by 8f for wall
zones and new-wall finishes), `Sheet`, i18n namespace `editor.design.*` (§7), the 8b perf ladder.

## 2. LV-8e — floor and ceiling zones (level + finish, priced)

### 2.1 Data
| Field | Rule |
|---|---|
| `FLOOR_ZONE` | as stage 1b: `polygon`, `holes?`, `finish?`, `elevation?` (designed level, 2-60 cm absolute, the engine rule 0.02 stays) |
| `CEILING_ZONE` (new, A2) | `{ kind, id, name?, groupId?, polygon (3-32), holes? (<= 8), finish: MaterialRef }`; finish **required**. Max **32** (`DESIGN_LIMITS.ceilingZones`); counts in the vertex total; joins family `design-zones-v1` (`designZoneFamilies`, `changedDesignZoneFamilies`, `designZoneVertexCount`, `FRAME_SHIFT_KINDS`, `shiftDesignZones` all learn it) |
| Planes | a ceiling zone must lie wholly in ONE ceiling plane of the effective room: the flat main ceiling, one ceiling area, or the frame band (the plane model of `recessCeiling.ts` / `ceilingHoles.ts`, `CeilingPlaneKey`). BLOCK `DESIGN_ZONE_SPANS_PLANES` (details: the two plane keys). A zone straddling a ceiling step is refused; the owner splits at the step. **(unverified: a ready `planeAt(point)` helper; the engine step builds it from `ceilingFaces`)** |
| Ceiling system (`ceilingSystem` is **absent from this tree**: Q4's premise is unverified) | CV2-23 `ceilingSystem` other than FLAT plus any `CEILING_ZONE`: BLOCK `DESIGN_CEILING_CONCEPT_CONFLICT` with `reason: 'FINISH_ZONE_ON_SYSTEM'` until Katalog answers Q4 (default, same as the preset rule). `CEILING_PRESET` stays blocked exactly as in stage 1b |
| Levels (A5) | a floor finish zone lies on one level: wholly inside one raised area (scanned or designed) or wholly outside all of them (`levelOfFootprint` takes rect footprints only, `floorPlacement.ts:374`, so the rule uses `overlapPieces` of the zone against each raised region; verified signature). BLOCK `DESIGN_ZONE_SPANS_LEVELS` names the raised area id. The render lift becomes that level's elevation (scanned podiums included; replaces the first-triangle-centroid rule) |
| Overlap (A1) | two finish zones of the same surface and level: BLOCK `DESIGN_ZONE_OVERLAPS_ZONE` (`overlapPieces` area >= 0.05 m2, exact pairwise; because zones are disjoint the pairwise test is the whole test). The existing rise-vs-rise rule stays |
| Rise | unchanged: `elevation` makes a designed level; overlap with a scanned raised area >= 0.05 m2 is refused (`DESIGN_ZONE_OVERLAPS_FACT`, owner answer 1); designed + scanned rises <= 32 |
| Partition semantics | zones need not cover the floor; the remainder keeps the base finish. The owner sees "Geri kalan zemin: <base finish>, 18,4 m2" in the sheet header |

### 2.2 UI flow (zone mode in the 2D plan; 8b model)
- Enter: tap the floor (or ceiling), "Bölgele". The plan shows existing zones as fills in their finish colour (new, plan layer) with the selected
  zone's handles. **Creation tools** (toolbar, each ends with the zone selected and the finish chooser open):
  1. **Dikdörtgen**: press-drag two corners (snapping of 8b §1.5: corner > wall > vertex > edge > 5 cm grid, 12 screen px).
  2. **Çiz** (free polygon): tap points, close by tapping the first point or "Bitti"; <= 32 vertices; live red/dashed when outside the room
     or self-crossing (8b one-rule: nothing projected during a drag, refused on release).
  3. **Çizgiyle böl**: draw a wall-to-wall line (the 8b step line, `deriveSplitRegion`, dashed full chord, side pick) on the whole floor or inside
     the selected zone; the chosen side becomes a zone (a split zone is replaced by two). Uses the existing chord derivation; no polygon boolean.
- Edit: corners/vertices, edge "+" vertices, body drag, "Orta açıklık ekle" (hole), "Köşeyi sil", undo/redo, "Yapış" toggle (all 8b, via the
  adapter of §1.1). Labels name the wall ("Pencere duvarından 120 cm") exactly as 8b §2.
- Level: a "Seviye" row in the sheet: off (finish only) or a 2-60 cm stepper with the resulting level text; refusal text names the podium.
- Remove: "Bölgeyi sil" (no cascade). Duplicate/reorder: not needed (A1).
- Ceiling zones: same tools on the ceiling surface; the plan shows them hatched; the sheet says "Tavan: <plane name>".

### 2.3 Render
- `DesignFloorZones` becomes `DesignSurfaceZones`: product finishes use `SurfaceMaterial` (as the base floor does, texture + variant) with UVs in
  metres; free colours plain `MeshStandardMaterial` (floor roughness 0.6, ceiling 0.95, E). Meshes are **merged per finish identity** (one mesh per
  distinct `{productId, variantId, key, colorHex}`), so 64 zones cost at most as many draw calls as distinct finishes (perf, §9).
- Height from the level rule (A5) + 3 mm lift (existing). A designed rise's riser takes the finish of the zone at its top edge midpoint (ADR §3.2,
  E) else `scene.floor`.
- Ceiling zones: triangles at the plane's height (flat: `ceilingHeight`; area: `ceilingHeight - elevation`; frame: sloped, E: finish-only on the
  frame band is refused in 8e, `DESIGN_ZONE_SPANS_PLANES` with `reason: 'FRAME_SLOPE'`), facing down, 3 mm below the plane, polygon offset.
- Plan: `FloorPlanView` draws zone fills (new) from `selectEffectiveRoom` + `designOf` (**FloorPlanView currently takes the stored room**).

### 2.4 Pricing (replaces the 8b-stage rejection)
1. `designLayerIssues`: remove `DESIGN_ZONE_PRODUCT_UNSUPPORTED` for `FLOOR_ZONE`, `CEILING_ZONE`, `WALL_ZONE`, `NEW_WALL` finishes. Keep it for `JOINERY`
   (unpriced, owner answer 2) with `details.kind`. The API enforces it through the existing `assertDesignLayer` (its `effectiveRoom` call at `designs.service` ~929 is redundant with the caller's: drop it) (BLOCK on new/changed, WARN stored).
2. `surfaceReferences(scene, room)` (room = `DesignRoom`) appends, from `designOf(room)`: floor zones, ceiling zones, wall zones and `structureFinishes`
   of `NEW_WALL` (today `surfaceReferences` only knows `scene.structureFinishes`), each as `SurfaceReference` with `zoneId` and the **net area**:
   floor/ceiling = `regionArea` (outline minus holes, verified), wall zone = span x (top - bottom) minus the scanned openings' rectangle overlap
   (axis-aligned in the wall frame), new wall = existing `structureArea`. Only refs with `productId` yield cost lines (free colour: none, unchanged).
3. **Base reduction:** `cost.ts` subtracts the zone areas from the base area of the same target: base floor = `floorArea(room)` minus the sum of floor
   zones that carry a finish (priced or free colour; a rise-only zone without finish keeps the base finish); same for ceiling and, per wall index,
   `wallArea(room, i)` minus its wall zones. Clamped at 0. The zone's net area subtracts structure footprints with `overlapPieces` (exact), so no over-reduction; overlaps below 0.05 m2 between zones are clamped (the sum may double-count them slightly, E).
4. `SurfaceCostLine` gains `zoneIds?: string[]`; lines group by `{product, variant, target}` as today, so a zone and a base finish of the same product
   merge into one line with the summed area, waste and packs once (CV2-18 rules unchanged). `CostSheet`/`SurfaceCostLines.tsx` show "Bölge: Salon
   tezgâh önü" under the line. **api-client is regenerated** (the cost shape is in the OpenAPI types) and the share view / inquiry paths that call
   `summarizeCost` get the layer by `effectiveRoom` (ADR §3.4; **(unverified: every inquiry call passes the design scene)**).
5. Unpublished or missing zone product: the zone renders its fallback `key` colour, is added to `unpriced` as `surface:zone:<id>`, never throws.
6. Product ids of zones reach the editor batch and the share view's allow-list through `surfaceProductIds` (verified, already includes zones).

### 2.5 Validators and API (codes)
New/changed: `DESIGN_ZONE_OVERLAPS_ZONE` (generalised, A1), `DESIGN_ZONE_SPANS_LEVELS`, `DESIGN_ZONE_SPANS_PLANES`, `DESIGN_CEILING_CONCEPT_CONFLICT` (+`reason`),
`DESIGN_ZONES_OVER_CAP` per new list `ceilingZones`. All follow the stored-vs-new severity rule of `designLayerIssues`. API: `changedDesignZoneFamilies`
puts `CEILING_ZONE` under `zones`; flag `DESIGN_ZONES_ENABLED` unchanged. Frame shift: `shiftDesignZones` is not wired (ADR-1 stage 2, items-and-zones decision of RoomPlan,
ADR §6.1); stage 1b already refuses a room PATCH that shifts the frame while shifting-kind zones exist (verified in the commit), so 8e-3 only adds the UI text
("Önce bölgeleri sil") and the wiring stays a precondition owned by ADR-1 stage 2.

### 2.6 Ordered plan (each step: spec-reviewed, own local commit, flags off, no push)
1. **8e-1 Engine + API, no UI:** schema A2/A5 edits, `CEILING_ZONE`, level and plane rules, A1 overlap, remove the product rejection, `surfaceReferences`/`cost`
   zone lines and base reduction, `zoneAsArea` adapter and kinds, tests (§9), api-client regen. API flag path unchanged.
2. **8e-2 Web render, list, chooser, cost:** `DesignSurfaceZones` (textures, merging, ceiling), plan fills, zone list in Ölçüler > Zeminler / Tavan with the
   "Tasarım" badge (ADR §7), `DesignZoneSheet` with the finish chooser and suggestion card, cost lines. Edit by list only (no handles yet).
3. **8e-3 Visual zone editing in the plan:** creation tools, handles via the adapter, labels, snap, undo, phone perf gate (iPhone 17 Pro, as 8b §3).
   **Flag gate (review 2026-11-14):** the web must render and price ceiling zones (and floor zone finishes) before `DESIGN_ZONES_ENABLED` is ever enabled in any environment; `apps/api/src/config/design-flags-guard.spec.ts` fails if an env example enables a `DESIGN_*` flag.

## 3. LV-8f — wall zones, new walls, joinery

### 3.1 Data (amended)
| Kind | Fields / rules |
|---|---|
| `WALL_ZONE` | stage 1b + `bottom?` (A3). One of: finish only, `protrusion` (lining 1-30 cm), `niche` (recess 2 cm to `nicheMax`, 8 cm today, A6). Zones on one wall must not overlap as rectangles in the wall frame (A1, BLOCK `WALL_ZONE_OVERLAPS_ZONE`, >= 1 cm2). Max 64 |
| `NEW_WALL` | stage 1b (`x, z, width, depth, rotationY, drop?, finish?`); `openings` stay deferred (8f.2); default depth `WALL_THICKNESS` 0.10; max 16; inside the room within 1 mm (existing) |
| `JOINERY` | stage 1b (`baseY` is relative to the level the box stands on); `finish` library key or free colour only (`productId` finish refused, §2.4); `type` presets (§3.4); max 32 |
| Lining below ceiling | a protrusion lining with `top` < ceiling (or `bottom` > 0) is **not** a structure (verified): to keep placement honest it is added to `designOf(room).obstacles` (new list, shared with joinery, §3.4) with its y range |

### 3.2 UI flows
**Wall finish zone (8f-1).** Tap a wall (3D, existing wall click with `along`) or its badge in the plan, "Bölgele". The sheet shows that wall's zone list and a
**wall strip**: a flat elevation drawing of the wall (length x ceiling height, doors/windows drawn grey, the zones as coloured rectangles). This is
the editor for walls (a vertical plane is not editable by 8b's horizontal-plane drag rule, §5). Gestures in the strip (same 44 pt handles, 12 px snap
to opening edges, wall ends, 5 cm grid, labels in cm from the named corner: "Pencere duvarında, kapı duvarından 120 cm"): press-drag a rectangle = new zone;
drag its sides = `from`/`to`/`top`/`bottom`; drag the body = move along; "Tüm duvar" and "Tavandan zemine" shortcuts. Typed cm stays an alternative.
The plan also shows the zone as a coloured stroke along the wall line; selecting a plan stroke selects the zone. Snap to scanned openings means a zone
may meet a door/window edge; a **finish** zone over an opening is allowed and simply skips the opening area (render and price); a **protrusion/niche**
over an opening is refused (`WALL_ZONE_BLOCKS_OPENING` exists; `WALL_ZONE_NICHE_OVER_OPENING` new, same test).
**Lining and niche (8f-2).** In the same sheet: "Kalınlaştır" stepper 1-30 cm (lining) or "Niş" stepper 2-8 cm; switching one clears the other
(`WALL_ZONE_PROTRUSION_AND_NICHE` schema rule). Text states the effect: "Oda 8 cm daralır" (the lining narrows the room); "Niş duvar içine açılır".
**New wall (8f-2).** Plan tool "Yeni duvar": two taps (start, end), thickness default 10 cm, height full or "Asılı" (`drop`); snapped to room walls
and corners; the wall is then selectable like a structure and its **finish** uses the chooser (target `WALL`, both faces). The existing structure
editor (columns/interior walls) is the model; whether its store can write `designZones` instead of `room.structures` is **(unverified)**; the default is a small
`useDesignZoneEdit` mode that commits a `NEW_WALL` through `commit()`.
**Joinery (8f-3).** Tool "Dolap / ünite": pick a wall, press-drag along it in the strip (or plan stroke), then a preset row: `tv-unit` (depth 0.40, height 0.55,
baseY 0.30), `wardrobe` (0.60 x 2.40, baseY 0), `shelving` (0.30 x 2.00, baseY 0.20), `bench` (0.45 x 0.45, baseY 0), `custom`. Steppers for depth (15-80 cm),
height, base height (0-2.40); the sheet says "Fiyatlandırılmaz, yalnızca tasarım kutusu". Colour: library or free colour, no suggestion.

### 3.3 Render (3D and plan)
- **Wall finish zones:** `DesignWallZones` draws pieces (zone rectangle minus scanned-opening rectangles, a pure `wallZonePieces()`) as quads 2 mm in front of
  the wall's inner face with `SurfaceMaterial` (`wall` mode, textures), polygon offset, **inside that wall's fade group** (RoomShell fades each wall by
  alpha, verified; overlays must fade with their wall; RoomPlan sign-off, one hunk). Merged per finish identity and wall.
- **Lining:** a box (span x protrusion x height) in the zone finish on its visible face and the base wall colour on the returns; a full-height lining is also
  an effective structure (verified), so `structureBaseboards` skirting runs along its face and `STRUCTURE_COLLISION` stops items. A partial lining uses `obstacles`.
- **Niche:** a blind hole in the wall: `extrudeRoom` already builds the inner face as a grid of free rectangles around opening holes (`freeGrid`, verified at
  `extrude.ts:608-670`) and `structureOpeningReveals` builds reveal faces for structures; 8f-2 adds a **blind-hole** variant (hole in the inner face, four reveal
  quads of depth `niche`, a back quad in the zone finish) fed from `designOf(room).wallZones`. This is an `extrude.ts` change owned by RoomPlan. The outer
  face is untouched (A6). **(unverified: stacking with real openings; the existing `stacked` branch at `extrude.ts:560` covers overlapping holes.)**
- **New wall:** already a structure in the effective room (renders, collides); the finish comes from `structureFinishes` of the effective room: today `RoomShell` reads
  `scene.structureFinishes` **(unverified)**, so it must also read `designOf(room).structureFinishes`.
- **Joinery:** a box with the finish; `type` unknown renders as a plain box. Plan: filled rectangle with the type label.
- Walkthrough and dollhouse: the same room object (`walkRoom` in `Viewport.tsx` is already effective, verified).

### 3.4 Collisions, placement, joinery vs runs (the CV3/modular gate)
- `designOf(room).obstacles: {zoneId, footprint, baseY, topY, kind: 'joinery' | 'lining'}[]` (joinery + partial linings), built in `resolveDesign`.
- **Validation:** `JOINERY_ITEM_OVERLAP` (BLOCK, same shape as `STRUCTURE_COLLISION`, verified at `validation.ts:845-860`): an item's footprint overlaps an
  obstacle **and** its y range [y, y+height] overlaps [baseY, topY] (so a wall-hung item above a 50 cm TV unit is fine, as the hanging-wall rule does). Rugs
  exempt like structures. Name mirrors `STRUCTURE_COLLISION`; severity BLOCK for new content, WARN stored.
- **Placement:** `resolveFloorPlacement` input gains `obstacles?` (read from `designOf` by its callers: editor store, `buildPlacedItem`, AI layout, M9 auto-apply);
  a hit returns reason `BLOCKED_JOINERY` with the input position unchanged. **M9 and RoomPlan sign off the call-site change** (8h call sites exist).
- **Runs/compositions:** `deriveRuns` sees only `structures`, so a kitchen run or modular composition can overlap a box. 8f-3 adds `JOINERY_RUN_OVERLAP` (BLOCK) beside
  the `RUN_*` codes. **8f-3 does not start before CV3/modular signs off** (ADR §8); 8f-1 and 8f-2 do not depend on it.
- Joinery over a scanned opening: `JOINERY_OVER_OPENING` exists (verified). Joinery vs joinery: BLOCK `JOINERY_OVERLAPS_JOINERY` (footprint and y range overlap).
- New walls vs facts: `NEW_WALL_BLOCKS_OPENING` (BLOCK, footprint within 5 cm of a scanned opening on a room wall) and, via the effective structures, the
  existing structure rules; a new wall crossing a scanned column: `DESIGN_ZONE_OVERLAPS_FACT` with `details.structureId`.

### 3.4a Implementation notes (8f-1, 2026-11-14)
- `JOINERY_ITEM_OVERLAP` is always BLOCK, exactly like `STRUCTURE_COLLISION` (no stored-vs-new baseline). It does refuse a save: `designs.service` answers `PLACEMENT_BLOCKED` (400) whenever `validateScene` reports any BLOCK. Kitchen-run members get `JOINERY_RUN_OVERLAP` instead (once).
- Obstacles: every joinery box and every lining that is not floor-to-ceiling (bottom > 0 or top < ceiling, 1 mm tolerance). An accent panel (finish only) is never an obstacle; a lining panel within 5 cm of the floor is, from its `bottom`. A floor-to-ceiling lining is a structure (and not an obstacle). Walkway counts obstacles whose base is under 0.5 m.
- `resolveFloorPlacement` requires `itemHeight` (number or `'unknown'`) whenever `obstacles` is passed.
- `NEW_WALL_OVERLAPS_SOLID`: a new wall overlapping an earlier new wall, floor-to-ceiling lining or joinery box (and a box over an earlier new wall/lining); the earlier zone wins.
- The 1 cm snap also covers linings, niches, joinery size/baseY and clamps a whole-wall span to the wall length (`wallIds` argument); `rotationY` of new walls snaps to 0.1 degree.
- Byte budget: a realistic full layer (product-priced wall zones, UUID wall ids) is 42.5 KB against the 34 KB budget; unchanged, RoomPlan to decide (section 9.1).
- `VITE_DECLARE_DESIGN_WALLS=1` (dev/e2e only, default off) adds `design-walls-v1` to the web's declared capabilities; no env example file exists for web flags, this line is the flag documentation.

- **Gate before the flag (8f-2/3 review, 2026-11-15):** the AI layout and M9 auto-apply call sites do NOT pass `obstacles` to `resolveFloorPlacement` yet (only the editor store and `buildPlacedItem` do). They must pass `designOf(room).obstacles` and the item's real height BEFORE `DESIGN_WALLS_ENABLED` is turned on in any environment; until then it stays off (rollback = flag off, or `VITE_DECLARE_DESIGN_WALLS=0`). Otherwise an AI/auto-placed item can land inside a box and the save is then refused (`JOINERY_ITEM_OVERLAP`).

### 3.5 Niche depth decision (A6)
The scan carries no wall thickness; the shell draws a 10 cm body (`WALL_THICKNESS`). `nicheMax(room, wallIndex) = body - 0.02` (0.08 m; the back wall stays 2 cm). Validator `WALL_ZONE_NICHE_TOO_DEEP` (BLOCK new/changed; a **stored** niche deeper than the cap WARNs and renders clamped). The schema
upper bound 0.25 stays a parse bound so stored data never fails to parse. Real thickness (LV-8k) changes only `nicheMax` (open question 2).

### 3.6 Ordered plan
1. **8f-1 Wall finish zones + selection:** schema `bottom`, `wallZonePieces`, pricing hooks (§2.4 wall part), `DesignWallZones`, wall strip editor, wall badges as targets,
   mint-wall-ids path, plan strokes. Flag `design-walls-v1` stays off for clients; the web declares the key only when 8f-3 is merged (§6), so 8f-1/2 are tested with the flag on in dev/e2e.
2. **8f-2 Lining, niche, new wall:** `designOf().obstacles` for partial linings, blind-hole niche in `extrude.ts`, new-wall tool, structure-finish read, validators.
3. **8f-3 Joinery:** boxes, presets, `JOINERY_ITEM_OVERLAP`, `BLOCKED_JOINERY`, `JOINERY_RUN_OVERLAP`; needs CV3/modular and M9 sign-off first.

## 4. LV-8g — skylight (a real ceiling opening)

### 4.1 Host model (decided)
- `host: 'ROOF'` only in 8g. `'SLAB_CUT'` is refused with `CEILING_OPENING_HOST_UNSUPPORTED` (it needs a cut in the floor of a room above, a home-level change a design must not make).
- **Top storey is an API-side fact**: `RoomDocument` has no storey field (verified). "Top" = the room's `HomeSpace` sits on the `HomeLevel` with the highest `sortOrder` of its
  home (`schema.prisma:1715-1760`, verified models), and no space on a higher level overlaps its footprint. `designs.service` checks it on a new/changed opening and returns
  `CEILING_OPENING_NOT_TOP_STOREY` (BLOCK). **(unverified: the exact join and whether a `HomeSpace` footprint overlap test exists.)** Room without a home/level: allowed with INFO `CEILING_OPENING_TOP_UNKNOWN`
  ("Çatı katı mı?"), the owner confirms, no data stored beyond the opening. The engine cannot know, so the editor receives a `ceilingExposure: 'TOP'|'COVERED'|'UNKNOWN'`
  hint in the design detail (new response field, RoomPlan/API sign-off) only to grey the tool out early; the server remains the authority. Exposure is **recomputed on every design GET** (a level added later makes a stored skylight lie): the opening then WARNs `CEILING_OPENING_NOT_TOP_STOREY` and the sky card hides.
- **Plane:** a validator choice, not an engine limit (`ceilingHolePlanes` takes any `CeilingPlaneKey`, `ceilingHoles.ts` ~145): the opening lies wholly in the flat main ceiling plane (key `flat`); sloped roofs wait for LV-8j (depends on RoomPlan P3 and LV-8k wall tops; 8k touches `stairSolidObstacles`, `homeDollhouse`, `extrude`). BLOCK `CEILING_OPENING_OVERLAPS_AREA` if it touches any ceiling area, frame band or sloped plane
  (no sloped-roof skylights; the owner is told). Rectangular only (`x, z, width, depth, rotationY`), width/depth 0.30-3.0 m (E), <= 8 per design (existing cap).
- **Clearance:** >= 0.50 m of flat ceiling to the room outline and to other openings (ADR/LV-8d C14 estimate): `CEILING_OPENING_CLEARANCE`; a ceiling-anchored item overlapping the opening polygon
  (+ 5 cm) or a recessed spot within 0.50 m: `CEILING_OPENING_ITEM` (BLOCK new, WARN stored), mount rule side.
- **Headroom/roof assumption:** the shell has a ceiling slab with a top face and 10 cm edge (`ceilingTop`, `ceilingEdge`, verified usage; thickness value **(unverified)**) and wall-body roof bands, no roof
  above them and no sloped roof. The well is a vertical shaft from the ceiling plane up to the glass; `wellDepth` (0-1.0) is the extra height above the slab top (0 = glass flush with the slab top),
  `splay` (0 = vertical, E) widens the top. Glazing at the well top; the shaft sides are opaque in the ceiling finish.

**8g-1 implementation notes (2026-11-15; RoomPlan/owner to confirm):** (a) "Top" is implemented as *no live space on a higher level overlaps the footprint* (the "highest sortOrder" clause made it vacuous); a higher level with no placed space yet gives UNKNOWN (not scanned), and a room on a basement level (elevation < 0) is never TOP (COVERED if a room lies above, else UNKNOWN). (b) Width/depth/splay bounds are validator checks (`DESIGN_ZONE_GEOMETRY`), not zod. (c) No INFO severity exists: `CEILING_OPENING_TOP_UNKNOWN` is a WARNING with `details.level: 'INFO'`. (d) `x, z` is the rectangle centre.

### 4.2 Cuts: how three sources coexist (decided)
Today three sources cut or leave the ceiling: recess holes (`ceilingHolePlanes`, circles; it **returns early when no recessed guest exists**, verified), stairwell ceiling cut (`RoomShell:705`,
`holeCount > 0 ? null : cutCeilingForStairwell(...)` = all-or-nothing, verified) and this opening.
1. A skylight is a **polygon hole** in the `flat` plane **independent of the recess early return**: new `ceilingOpeningHoles(room)` in `ceilingHoles.ts` returns polygons from `designOf(room).ceilingOpenings`;
   `ceilingHolePlanes` merges them into the `flat` plane's `holes` (its type `holes: {guestId, polygon}[]` gains an `openingId`). Recess circles and openings use the same triangulation (earcut,
   `ceilingPlaneGeometry`) and the existing clearance check, so a spot hole and a skylight coexist in one plane. Overlap of two cuts: BLOCK `CEILING_OPENING_OVERLAPS_CUT` (names both).
2. The stairwell cut cannot coexist with *any* hole source today. A ROOF-host room is the top storey and has no stair from above (stairwell ceiling rings come from a stair above, verified in
   `roomStairView.ts`), so the combination is excluded by §4.1 and guarded by a rule: BLOCK `CEILING_OPENING_STAIRWELL`, fed by the same stair data as `roomStairView` (`ceilingRings`), so the `RoomShell` ~705 all-or-nothing cut can never silently drop a skylight cut.
**8g-2 task:** `RoomShell` ~716 `holeCount > 0 ? null : cutCeilingForStairwell(...)` counts skylight holes too, so a stairwell cut would silently vanish and its dev warning says "recess holes"; fix the count/text there (the `CEILING_OPENING_STAIRWELL` rule makes the combination BLOCK for new and WARN for stored).
3. The opening also cuts the **slab top** and the **shadow caster**: `RoomShell` already feeds the caster with `ceilingCutGeos?.slabTop ?? ceilingTopGeo` (verified, line 1865). Recess holes do not cut
   the caster (they are plane geometry only). 8g-1 makes a skylight cut `ceilingTopGeo` and `ceilingEdge`'s inner line through the same earcut path and passes the cut `slabTop` to `ShadowCaster`
   whenever the room has an opening; otherwise nothing changes (a room without an opening keeps byte-identical geometry and tests).
4. Well side faces (4 quads, or 4 trapezoids with `splay`) from the hole polygon up to the glass; glass pane (transparent, `MeshPhysicalMaterial` or the existing window glass material, E).

### 4.3 Catalogue binding like windows
`OpeningSpec.openingType` is `'DOOR' | 'WINDOW'` only (verified), `operation` includes `FIXED`. A skylight product needs a Katalog value: **ask Katalog v2** for `openingType: 'WINDOW'` + `mount: 'ROOF'` (or a new
`ROOFLIGHT`), published in the catalogue listing as a window product with `clearWidth/clearHeight`. 8g-3 binds `CEILING_OPENING.productId` (schema has it) and prices it **per piece** through the existing
`openingLinePrice` (verified, `cost.ts`), one line per opening, size taken from the opening (the product's clear size must fit: `CEILING_OPENING_PRODUCT_SIZE`, BLOCK, tolerance 2 cm). Without a product
the glass is a generic pane and the opening is unpriced ("Fiyatlandırılmaz, genel cam"). Product picker = the existing window catalogue sheet filtered to ROOF-mount products. The catalogue manifest validator (`opening.ts`) fails `opening_mount_invalid` unless `mount === 'wall'`, and `OPENING_CATEGORY_TYPE` maps categories only to DOOR/WINDOW **(from the architect review; not re-read here)**: a roof-mount product needs a manifest and validator change, part of the Katalog sign-off. Until then 8g-3 does not start.

### 4.4 What "daylight in, sky visible" means today, and the minimum 8g ships (state this to the owner)
Verified: the background is a flat colour (`sceneBackground`, `Viewport.tsx:163`; no sky object anywhere). The sun is one directional light with an on-demand shadow map (`ExteriorLight`), and the
shell's caster is the slab, walls and openings (`ShadowCaster`). Window daylight is **faked**: `windowFillLights` returns one `RectAreaLight` per wall opening just inside the wall, from a fixed bucket of
0/2/4 slots with `maxWindowFills` = 4 desktop and **2 on touch** (verified); RectAreaLights cast no shadow. A sealed room is lit by a low ambient base. There is **no light transport**: no bounce, no sky
irradiance, nothing through a hole except what the sun's shadow map lets through.
The minimum for 8g (the owner must be told this before it ships, owner decision 2026-11-14 item 5 stands):
1. **Sky visible:** a procedural gradient sky card (`CanvasTexture`, no download, `MeshBasicMaterial`, no fog/tone mapping) above the opening at ceiling + 3 m, large enough to fill the view through the shaft,
   drawn only when an opening exists **and the camera is below the ceiling plane and `ceilingExposure !== 'COVERED'`**: in `TOP_3D`/dollhouse the ceiling and walls fade (`applyAlpha`, `RoomShell` ~549), so a card at ceiling+3 m would sit in front of the camera. `MOON` darkens it. The card is an isolated throwaway component (LV-8i replaces it).
2. **Sun patch:** with the caster cut (§4.2.3) the directional sun shadow map lets a patch of sun through onto the floor and items. This is real only in `SUN` mode and depends on the existing sun
   direction control; the shell's sealed-room assumption is otherwise unchanged.
3. **Sky fill:** `skylightFillLights(room, design, exterior, options)` returns the same `WindowFillLight` shape as `windowFillLights` (area light just below the glass facing down, intensity `gain x exterior
   intensity x max(sin(elevation), floor)`), counted **in the same slot buckets** (shader light count stays fixed; the largest areas win). On a phone the 2 slots are shared with windows: a room with one
   window and one skylight shows both; with 3+ sources the largest wins. Desktop 4. This is a stand-in, like the window fills.
4. Not promised: reflected light colouring walls, shadows from a clouded sky, rain, a visible roof or view of buildings, glazing tint beyond the product's colour.
`lighting.legacyPin`/optics goldens must pass unchanged when no opening exists (a room without a skylight returns `[]` fills).

### 4.5 UI flow
Select ceiling, "Tavana açıklık ekle" (greyed with the reason if `ceilingExposure = COVERED`). Plan: press-drag a rectangle (8b rect tool, snap to walls, angle snap to the nearest wall direction); steppers for
width, depth, "Kuyu yüksekliği"; rotate by 15 deg / "Duvara hizala"; glass choice "Genel cam" or catalogue (8g-3). A symbol (diagonally crossed rectangle) in the plan, row in the Tavan list with the "Tasarım" badge.
The existing 8b handles move/resize it through the same adapter (kind `ceilingOpening`, rect).

### 4.6 Ordered plan
1. **8g-1 Hole + geometry (flag `design-openings-v1`):** reserve optional `planeId?` / `roofPlaneId?` on `CEILING_OPENING` (x,z = plan projection) for LV-8i/8j; schema/limits (min sizes), validator codes, `ceilingOpeningHoles`, cut `slabTop`/caster, well and glass, plan symbol, API top-storey check and
   exposure hint, generic glass, no light yet.
2. **8g-2 Sky and light:** gradient card, `skylightFillLights` in the slot buckets, sun patch check on device, owner retest.
3. **8g-3 Catalogue binding:** Katalog's roof-mount value, picker, per-piece price, size check.

## 5. 8b step 4 (3D "Düzenle" handles): what changes
- **Sequence (revised):** build `HandleSource` over the **room lists only** in 8b step 4, **before 8e**; 8e-3 then adds the zone adapter as a second source. No rework.
- **Generic source:** `AreaEditHandles3D` takes a `HandleSource` (`{ handles: HandleSpec[], applyDrag(...) }`), first the 8b room lists, later also the zone adapter of §1.1. Floor zones, ceiling zones and
  skylight rectangles get 3D handles (horizontal drag plane, same camera rule: not editable below 75 deg from vertical, "Yukarıdan bak").
- **Draft source switch not needed for zones:** zones commit to the scene on release, so `RoomShell` already re-renders from `scene.designZones`; the planned "RoomShell takes the draft room after release"
  hunk applies to the room lists only.
- **Wall zones, lining depth, joinery: no 3D handles.** A vertical plane breaks 8b's "horizontal plane, steep look-down" drag rule. In 3D they select and open the sheet; editing is the wall strip and the plan.
- Selection by tap in 3D uses point-in-region on the plane (§1.2); the flag stays `editor.areaEdit3d`, default off.

## 6. Capabilities, flags, headers
| Key (family) | Flag (API, default false) | Required when | Declared by web in |
|---|---|---|---|
| `design-zones-v1` | `DESIGN_ZONES_ENABLED` | any `FLOOR_ZONE`, `CEILING_PRESET`, `CEILING_ZONE` | when **8e-2 merges** (a declaring build must render what it round-trips); nothing is deployed before, stage 1b declares it with the flag off |
| `design-walls-v1` | `DESIGN_WALLS_ENABLED` | any `WALL_ZONE`, `NEW_WALL`, `JOINERY` | **8f-3 merged**: a build that declares the key must render every kind the family holds (wall finish, lining, niche, new wall, joinery), else it would round-trip content it hides. 8f-1/2 stay behind the API flag; UI per step behind `features` |
| `design-openings-v1` (A4: ceiling openings only) | `DESIGN_OPENINGS_ENABLED` | any `CEILING_OPENING` | 8g-1 |
| `design-wall-openings-v1` (new, A4) | `DESIGN_WALL_OPENINGS_ENABLED` | any `DesignOpening` (wall zone `opening`, new wall `openings`) | not before 8f.2 |
| `material-color-v1` | `MATERIAL_COLOR_ENABLED` | any `colorHex` (also zone finishes, verified to include zones in 1a) | already |
Dev/e2e override `VITE_DECLARE_DESIGN_WALLS` / `VITE_DECLARE_DESIGN_OPENINGS` adds the key to `SUPPORTED_SCENE_CAPABILITIES` for the owner tests of 8f-1/2 and 8g-1 before the production declaration (default off). **A4 detection:** `changedDesignZoneFamilies` keys by `zone.kind` (`designZones.ts:~529`), so a nested `WALL_ZONE.opening` / `NEW_WALL.openings` needs explicit detection mapping to `design-wall-openings-v1`; the API `assertDesignFamily` text (`designs.service` ~898-905) says designed openings sit under `design-openings-v1`: it changes with the ADR amendment (ADR §5.1 table lists both keys).
Touch points are the same five registries as ADR §5.2 (capabilities.ts, env.schema + .env examples, `SCENE_FEATURE_CHECKS`, `assertCopyFeatures` refusals, web `SUPPORTED_SCENE_CAPABILITIES`), plus the
pinned list test. Rollout order is the ADR's: API (flags off) deployed before any client sends a key; rollback = flag off, never a schema/API revert once a layer exists. Web edit UI is gated by
`features.designZones/designWalls/designOpenings` **and** `VITE_AREA_EDIT` (zone tools live in the 8b edit layer); no new Vite flag. 8e needs **no new capability key**; old builds protect themselves as in ADR §5.3.

## 7. i18n keys (Turkish first; `editor.design.*`, new)
`zone.enter` Bölgele · `zone.add` Bölge ekle · `zone.rect` Dikdörtgen · `zone.draw` Çiz · `zone.splitLine` Çizgiyle böl · `zone.done` Bitti · `zone.delete` Bölgeyi sil · `zone.name` Bölge adı ·
`zone.remainder` Geri kalan {{surface}}: {{finish}}, {{area}} m2 · `zone.badge` Tasarım · `zone.level.title` Seviye · `zone.level.off` Yalnızca kaplama · `zone.level.value` {{cm}} cm yükseklik ·
`zone.area` {{area}} m2 · `ceilingZone.plane` Tavan: {{plane}} · `wall.strip` Duvar şeridi · `wall.all` Tüm duvar · `wall.ceilingToFloor` Tavandan zemine · `wall.ids` Duvarlar numaralanıyor ·
`wall.lining` Kalınlaştır · `wall.liningEffect` Oda {{cm}} cm daralır · `wall.niche` Niş · `wall.nicheEffect` Niş duvar içine açılır · `newWall.add` Yeni duvar · `newWall.hanging` Asılı ·
`joinery.add` Dolap / ünite · `joinery.type.{tv-unit,wardrobe,shelving,bench,custom}` · `joinery.unpriced` Fiyatlandırılmaz, yalnızca tasarım kutusu · `skylight.add` Tavana açıklık ekle ·
`skylight.well` Kuyu yüksekliği · `skylight.glass` Genel cam · `skylight.unpriced` Fiyatlandırılmaz, genel cam · `skylight.topQuestion` Çatı katı mı? · `skylight.noLightPromise` Gün ışığı yaklaşık gösterilir ·
`errors.<code>` for every code of §2.5, §3, §4 (text in the engine's English message, Turkish in i18n). Existing `editor.surfaceProducts.freeColor.*` is reused unchanged.

## 8. Sign-offs
| Owner | Signs | Parts |
|---|---|---|
| RoomPlan (editor) | A1, A5, §1.1 adapter and kinds, `RoomShell` hunks (wall fade group, structure-finish read, caster cut), `extrude.ts` niche, `FloorPlanView` fills, `ceilingHoles.ts`, `validation.ts` codes, exposure hint field, mint-wall-ids PATCH, ordering of 8b step 4 (now before 8e), re-level in commit | 8e, 8f, 8g |
| Katalog v2 | A1 pricing arithmetic, `zoneIds` on `SurfaceCostLine` + api-client, `CEILING_ZONE` vs CV2-23 (Q4), roof-mount opening value incl. manifest/validator (`opening_mount_invalid`, `OPENING_CATEGORY_TYPE`) + per-piece price, no price for joinery, `DESIGN_LIMITS.ceilingZones` | 8e, 8f, 8g-3 |
| M9 | `obstacles` input of `resolveFloorPlacement` and `BLOCKED_JOINERY` at the matcher/auto-apply call; AI creates no zones | 8f-3 |
| CV3 / modular | `JOINERY_RUN_OVERLAP`, joinery vs runs/compositions (gate before 8f-3 only) | 8f-3 |
| Native phone reader owner | `HomeRoomOpenings`, `FloorPlanCanvas` draw no zones (read-only; confirm) | 8e-8g |
| Sharing / copy owner | `assertCopyFeatures` refusals for the new keys | 8e-8g |
| RoomPlan P3 | roof planes (LV-8j), `planeId` reservation | later |
| Owner | answers in §10 (record each) | all |
Each owner records a verdict in the sign-off table at the end of this file (all open). An architect sub-agent not involved in writing reviews this spec before any coding.

## 9. Tests, performance
**Engine:** re-level in one commit (§1.1); rise finish vs finish-only zone on it (layering exception); `CEILING_ZONE` parse/round-trip/unknown-kind unchanged; A1 overlap (touching edge ok, 0.05 m2 refused); level rule (zone on scanned podium lifted, straddle refused); plane rule; product
finish accepted, joinery product refused; `surfaceReferences` zone areas (holes subtracted, wall zone minus openings), base reduction identity (base + zones = room area when zones have finishes), cost
line merge by product, packs/waste once, unpublished zone product -> `unpriced`; `wallZonePieces` property test (pieces disjoint, area = rect - openings); `obstacles` y-range overlap
(`JOINERY_ITEM_OVERLAP` incl. wall-hung item above), `BLOCKED_JOINERY`; `ceilingOpeningHoles` + recess hole coexistence, overlap -> `CEILING_OPENING_OVERLAPS_CUT`; `skylightFillLights` slot buckets (touch max 2),
no-opening room returns `[]`; goldens/`extrudeLegacyRegression`/`liveShapesUnchanged` untouched (no layer = same object). Frame-shift: `shiftDesignZones` moves `CEILING_ZONE` and openings, not wall-keyed kinds.
**API:** flag matrix per family (new/changed refused, stored saveable, removal ok), the new 422 codes, top-storey check (top, covered, no home), copy keeps wall ids and zones, share view keeps zone product ids,
`features` block, 409 for an old client, cost with zones in a share/inquiry view.
**Web:** render tests in the `RoomShell` harness (zone colour/texture, wall overlay fades with its wall, niche, lining, joinery box, skylight cut + sky card); plan fills; sheet and finish chooser incl. suggestion
(no paint / close / far, "Bunu satın al" undo); `HandleSource` adapter parity with 8b; second-finger cancel for zone drags; capability read-only banner for undeclared keys; phone-width layout.
**Performance (targets, not measured):** 64 floor zones + 32 ceiling zones render <= 12 draw calls beyond today's (merged by finish); zone drag >= 30 fps (p95 frame <= 33 ms) on the owner's iPhone 17 Pro with
32 raised + 64 ceiling areas + 64 zones; `resolveDesign` for 160 zones < 5 ms (E, as ADR); release -> settled <= 300 ms; wall strip drag has no 3D work per move. A measured JSON on the phone is a ship gate for 8e-3.

### 9.1 Limits (binding ones)
`DESIGN_ZONES_MAX` is 160 (`designZones.ts` ~12) while the per-kind caps add to 232 (64+16+64+16+32+8+32 `CEILING_ZONE`): the **binding limits are the 160 total, the 1300-vertex cap and the 30 KB layer budget**, not the per-kind caps. `ceilingZones: 32` is added to `DESIGN_LIMITS`. A realistic worst case (64 floor zones of ~8 vertices, 32 ceiling zones, 64 wall zones) fits 160 and ~1000 vertices; the byte budget is measured in 8e-1 and, if it binds, raised with the ADR owner (RoomPlan), not silently.

## 10. Open questions for the owner (defaults in force until answered)
1. **No overlapping finish zones (A1)**: zones partition the surface (no "paint over"). Default: yes. Without it prices and base areas are inexact.
2. **Niche depth** cap 8 cm (`nicheMax` = 10 cm wall body - 2 cm back wall); deeper needs real wall thickness (LV-8k). Default: 8 cm.
3. **Ceiling zones**: finish-only kind in one ceiling plane (no frame-slope bands); presets (tray etc.) stay blocked until Katalog's Q4 (ADR §14 q6). Default: as written.
4. **Joinery**: library/free colour, never priced, no paint suggestion. Default: yes (his answer 2). Should a later modular product replace it (`productId`)? Default: yes, reserved.
5. **Skylight**: roof-top storey only, flat ceiling only, no sloped roofs, light = sun patch + sky fill + gradient sky (no real light transport). OK? Default: yes.
6. **Wall zones from a start height** (`bottom`): accepted. Default: yes.
7. ADR §14 items 5 (four flags) and 6 (one ceiling concept per design) are still unanswered; defaults stay.
8. Phone: skylight and windows share 2 fill slots; with several sources the biggest wins. Acceptable? Default: yes.

### Owner answers (2026-11-14/15, kot-plan window)

1. **No overlapping finish zones: yes** (zones partition the surface).
2. **Niche depth: deeper than 10 cm wanted.** Needs the real wall-thickness model: NEW PART **LV-8k** (below). First version of 8f keeps the cap `nicheMax` = 8 cm (10 cm body minus a 2 cm back wall); the cap lifts when 8k lands.
3. Ceiling zones, joinery as unpriced box: as written. **Joinery may later be replaced by a modular product: yes, `productId` reserved.**
4. **Skylight limits NOT accepted as the final answer.** Owner: "ben render yapacak olursam bütün ışıklandırmaların çalışmasını isterim, bir de ileride çatı da bulunacak ise eğimli çatılarda da bunu koyabilmesi gerekir." So: (a) first version stays as specified (flat ceiling, roof-top storey, sun patch + sky fill + gradient sky) as an interim; (b) two NEW PARTS: **LV-8i render lighting** (all lights work in a render: window/skylight light transport, shadowed area lights, bounce; its own plan, a rendering decision for the owner: real-time GI vs a render path/ray tracing, cost, phone limits) and **LV-8j sloped roof** (a roof model, roof-plane skylights).

### New parts created by these answers (plans only, to be specced after 8e–8g)
- **LV-8i render lighting**: the whole lighting stack for the 'render' output (see §4.4 for what exists today: no light transport). Needs an owner decision on the renderer approach first.
- **LV-8j sloped roof**: a roof model above the top storey (planes, ridge, eaves) and skylights on roof planes; `host: 'ROOF'` generalised from the flat case; depends on the home/building model (RoomPlan P3).
- **LV-8k wall thickness**: real wall thickness per wall (today a 10 cm shell around the authored polygon), enabling deep niches, linings and exact net areas; touches room geometry and every reader of the wall polygon: separate spec and architect review.

## 11. Not verified in code
1. Whether `FloorPlanView` draws designed rises/zones today; every inquiry/share call passes the design scene to `summarizeCost`.
2. A ready `planeAt(point)` for ceilings; `levelOfFootprint` over a polygon; the ceiling slab thickness number; stacking of a niche hole with a real opening in `extrude.ts`.
3. The structure editor's store reuse for `NEW_WALL`; `RoomShell` reading `structureFinishes` of the effective room.
4. The HomeSpace/HomeLevel join and a footprint-overlap helper for "top storey"; the room design detail carrying a new `ceilingExposure`.
5. Whether `maxWindowFills` buckets accept a skylight light without recompiling lit materials mid-session (same bucket logic, expected yes); real device look of the sky card.
6. WKWebView pointer behaviour for the wall strip (SVG, same as 8b plan; expected to work).
7. All numbers marked E (sizes, 0.50 m clearance, tier limits, roughness, 15 deg step) are estimates until approved.

## Sign-off
| Owner | Name / date | Verdict | Notes |
|---|---|---|---|
| RoomPlan | | open | |
| Katalog v2 | | open | |
| M9 | | open | |
| CV3 / modular (joinery) | | open | gate on 8f-3 |
| Owner | | open | answers to §10 |

## 12. What only a human can test on the phone (retest list, by step)
- **8e-3:** draw a rectangle and a free polygon on the floor; split by a line; drag a corner (labels name walls); set a colour, see the paint suggestion and its cost, tap "Bunu satın al", undo; pick a
  Katalog parquet for another zone; see both in the cost sheet; a zone half on your podium is refused; ceiling zone in the plan.
- **8f-1/2:** tap a wall, draw an accent panel in the wall strip, drag its sides, colour it; lining 8 cm (room narrows), niche 6 cm in 3D; add a new wall in the plan; walls fade with their zones.
- **8f-3:** TV unit on a wall, push a sofa into it (blocked), a wall lamp above it (allowed), a kitchen run touching it (refused).
- **8g:** skylight on the top-storey room, see the sky from inside, the sun patch on the floor, switch to moon; recessed spots beside it; a covered room refuses.
