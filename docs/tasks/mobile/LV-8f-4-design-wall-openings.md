# LV-8f-4 — designed wall openings: a frame-only window or balcony door that exists in ONE design

Status: spec rev 1 draft, not reviewed (2026-11-16). Requested by M9 (owner decision relayed 2026-11-16: a detected curtain with no opening behind
it asks "Arkasında pencere ya da balkon kapısı var mı?"; "Evet" adds the opening to THAT design only, scanned room facts unchanged, then the curtain hangs
on its rail). Builds on `LV-8-ADR-1-design-layer.md` (ADR) and `LV-8efg-design-zones-spec.md` (S8). File:line = `feature/lv-next` (7ac8ad6e); `@m9` =
`/renoda-m9-7b` (read only). **Owner note:** this reverses owner answer 3 of 2026-11-14 ("designed doors/windows through a scanned wall: deferred") for
FRAME-ONLY wall openings; catalogue door/window products stay deferred (§8).

## 1. What exists today (verified)

- **Stub only.** `DesignOpeningSchema` (`scene-schema/src/index.ts:991-1001`: `id, along` = centre, `width, height, sillHeight, productId?`, comment "nothing merges or
  renders it") sits on `WALL_ZONE.opening` (`:1054`) and `NEW_WALL.openings` (`:1076`). `resolveDesign` (`scene-engine/src/designZones.ts:325`) never reads it; it reads
  scanned `room.openings` only to refuse zones (`openingsOn` `:354`, lining `:476-495`, niche `:500-510`, new wall `:575-587`, joinery `:626-633`) and appends only
  raised/ceiling areas, structures and frame to the merged room (`:666-672`). `effectiveRoom.ts:27-35` strips `dz:` entries from `raisedAreas/ceilingAreas/structures` only.
- **Gating today.** `designZoneFamilies` (`scene-schema/src/designZones.ts:98-112`) maps ANY `WALL_ZONE` to `walls` (so `design-walls-v1`/`DESIGN_WALLS_ENABLED`) and a nested
  opening or `CEILING_OPENING` to `design-openings-v1`/`DESIGN_OPENINGS_ENABLED` (`capabilities.ts:25,52-54`; `designs.service.ts:1076-1097`, the skylight flag: `hasSkylight` `:255`,
  `ceilingExposure` `:290`). Web declares walls by default and openings only with `VITE_DECLARE_DESIGN_OPENINGS=1` (`editor.api.ts:283-300`). S8 A4 (`LV-8efg:53,344`) already
  decided a separate `design-wall-openings-v1`/`DESIGN_WALL_OPENINGS_ENABLED`; it is not coded (no such key in `SCENE_CAPABILITIES`).
- **Rails are pure over the room they are handed:** `openingOfRail` (`curtainRails.ts:175`), `openingHeadUnder` (`:199`), `railHeight` (`:221`), `railForOpening` (`:234`),
  `railOverOpening` (`:279`), `normaliseCurtainRails` (`:303`) read `room.openings` of their argument, so they work on an effective opening if every caller passes the effective room.
  `CurtainRailSchema` (`index.ts:680-700`) has no `createdByItemId` and (plain `z.object`) strips unknown keys; `@m9 index.ts:701` adds it, `@m9 match/matchCurtain.ts:24-61`
  (`hangMatchedCurtain`: needs `room.openings`) writes it, `@m9 editor.store.ts:2388` (`withoutItems`) removes the rail with the item.
- **Validation** reads the room `validateScene` made effective on its first line (`validation.ts:1084`): door arcs/fronts/frames `:608-632`, walkway `:1517`, `CURTAIN_NOT_ON_WINDOW` (WARN)
  `:802-815`, `CURTAIN_NOT_ON_RAIL` (BLOCK, needs only a rail on the wall) `:820-828`, opening product rules `:1642-1720`. Overlap rule for scanned openings: `apertureRectanglesOverlap`
  (`openings.ts:20`), refused by the room PATCH as `OPENING_OVERLAP` (`rooms.service.ts:~1280`); above-ceiling: `roomOpeningsAboveCeiling` (`validation.ts:377`), room PATCH 400 `OPENING_ABOVE_CEILING` (`rooms.service.ts:611,877`).
- **Rendering.** `extrudeRoom` cuts holes from `room.openings ?? []` of the room it gets (`extrude.ts:533`, stacked grid `:634-657`); `RoomShell` gives it `shellRoom = effectiveRoom(...)` (`RoomShell.tsx:621,637`).
  A scanned opening with no product is drawn by `OpeningTransition`→`OpeningMesh` (procedural frame + glass, `RoomShell.tsx:434,1854`; look from `scene.openings` by id, `openings.ts:41-55`).
  The public share page renders through the same `EditorShell` (`pages/SharePage.tsx:9,90`), so it merges client-side.
- **Daylight.** `renderDaylight` already reads `effectiveRoom` (`renderDaylight.ts:225`) and gives a WINDOW `exposure: 'OUTSIDE'`, a DOOR `'UNKNOWN'` (`:261`); a DOOR admits daylight only when open, fitted
  with glazing or finish style `GLAZED` (`lighting.ts:1341-1353`). The live view's `Lights.tsx:211-212` gets the RAW room (`Viewport.tsx:185`).

## 2. A. Data model — decision: a NEW zone kind `WALL_OPENING`, not `WALL_ZONE.opening`

Why not reuse `WALL_ZONE.opening`: a wall zone is a finish/protrusion/niche rectangle (`WallZoneSchema` `:1042`); the opening would be nested in it, carry no type/kind, and
the family map marks it `walls` too, so it would need `DESIGN_WALLS_ENABLED` (off; AI layout still ignores joinery obstacles). A zone kind of its own is independent of the walls flags and capability.
Why not `DESIGN_OPENINGS_ENABLED`: it is the skylight's (8g retest and 8g-3 Katalog work pending); sharing it would tie M9's rollout to them. So: capability **`design-wall-openings-v1`**, flag
**`DESIGN_WALL_OPENINGS_ENABLED`** (S8 A4 made real); the nested stubs (`WALL_ZONE.opening`, `NEW_WALL.openings`) move to the same key and a NEW or CHANGED nested opening is a layer BLOCK
`DESIGN_NESTED_OPENING_UNSUPPORTED` (WARN when stored), so no design can hold content that a declaring build hides. `design-openings-v1` = `CEILING_OPENING` only.

```ts
// scene-schema/src/index.ts next to CeilingOpeningSchema (:1099); union :1137; DESIGN_ZONE_KINDS designZones.ts:8; type export near :1148
export const WallOpeningSchema = z.object({
  ...ZoneBase,                                  // id (DESIGN_ZONE_ID, no ':'), name?, groupId?
  kind: z.literal('WALL_OPENING'),
  wallId: z.string().regex(WALL_ID_PATTERN),    // the design layer keys walls by id (survives wall-index shifts); M9 has wallIndex: converted by the helper (§4)
  type: z.enum(['WINDOW', 'DOOR']),             // geometry class = RoomOpening.type; DOOR incl. a balcony door to the floor (sillHeight 0). PASSAGE/OPENING: not this slice
  openingKind: OpeningKindSchema.optional(),    // = RoomOpening.kind; ignored when it does not fit `type` (kindAllowed, index.ts:89), like a scanned one
  along: zoneM.nonnegative(),                   // CENTRE, metres from the wall start (as DesignOpening.along, ADR §2.2); effective offset = along - width/2
  width: zoneM.positive(), height: zoneM.positive(), sillHeight: zoneM.nonnegative(),
  swing: SwingDirectionSchema.optional(),       // absent = NONE (no arc, no swing rule)
  productId: z.string().uuid().optional(),      // RESERVED slot for the Katalog door/window product; any value is refused (DESIGN_ZONE_PRODUCT_UNSUPPORTED, as JOINERY)
  createdByItemId: z.string().min(1).max(64).optional(), // provenance: the M9 item whose placement asked for it (removed with its owner, §4)
}).loose();                                     // known kinds are .loose() so a newer client's fields round-trip
```
- **Strictness/limits.** Zod holds structure only (a stored scene must keep parsing, `DESIGN_LIMITS` rule `designZones.ts:19-21`). Validator numbers in `WALL_OPENING_LIMITS` (all **E**): width 0.40-5.0, height 0.40-3.5,
  sill 0-2.5, `sill + height <= ceilingHeight` (the 61-H rule). Count `DESIGN_LIMITS.wallOpenings = 8` per design (M9 asks one per wall); counts in the 160 container cap; vertices 2 (like `WALL_ZONE`, `designZoneVertexCount` `:78`).
- **Bytes.** ~0.2 kB per zone with a uuid `createdByItemId`; 8 = ~1.9 kB on the measured 31.3 kB worst case of the 34 kB budget (`designZones.ts:36-41`) = 33.2 kB: extend the `payload.test.ts` worst-case fixture; raise the budget only if it measures over.
- **Effective id: `dz:<zoneId>`** (one opening per zone; the ADR's `dz:<zoneId>:<id>` stays for the nested form when 8f.2 ships). Stable: derived from the stored zone id, independent of array order, other zones and undo.
- **Wall ids.** Without `room.walls` ids every wall zone is an orphan (`wallIndexOf` trusts ids only when `walls.length === polygon.length`, `designZones.ts:328`). New rooms get ids at creation (`rooms.service.ts:1228`); old rooms only after
  `POST /rooms/:id/wall-ids` (`rooms.service.ts:999-1010`) or the ops backfill (`worker/src/wall-ids-backfill.ts`, dry-run default, owner go; live state unknown). The helper returns `WALL_IDS_MISSING`; minting is a room write: owner question Q2.

## 3. B. Engine

- **`resolveDesign`.** Candidates are collected in the main loop (`:661` pattern) and checked in a pass after it, like skylights (`:680`), against: wall existence, scanned openings, earlier designed openings, and every designed SOLID accepted before
  (lining/niche rects `acceptedWallRects`, `obstacles`, joinery, new-wall footprints). Solids win over openings whatever the array order, so a new opening never silently deletes an earlier choice. Accepted openings are appended AFTER the facts to
  `merged.openings` (scanned indices unchanged) as `{ id: 'dz:<zoneId>', wallIndex, type, width, height, sillHeight, offset: round6(along - width/2), swing: swing ?? 'NONE', kind? }` (no `captureConfidence`), and listed in
  `designOf(room).wallOpenings: { zoneId, openingId, wallId, wallIndex, createdByItemId? }[]` (`ResolvedDesign` `:186-199`, `EMPTY_DESIGN` `:204-214`). `effectiveRoom.ts:27-35` `withoutDesignEntries` must also strip `dz:` ids from `openings` (else a spread/parsed copy of an
  effective room merges them twice). Finish-only wall zones lose the opening part of their net `area` (`:537-541` pattern, applied in the pass).
- **Drop reasons** (zone stays in storage; BLOCK when new/changed, WARNING when stored, `designLayerIssues` `:892`): wall id unknown/stale `DESIGN_ZONE_ORPHAN`; span beyond the wall (1 mm) `DESIGN_ZONE_OUTSIDE_ROOM {wallId}`; size/kind-vs-type/above ceiling
  `DESIGN_ZONE_GEOMETRY {reason}`; aperture overlap with a scanned or earlier designed opening `WALL_OPENING_OVERLAPS_OPENING {otherId}` (touching is fine; scanned wins); over a designed lining/niche/joinery/new wall (5 cm margin like `NEW_WALL_OPENING_MARGIN` `:227`)
  `WALL_OPENING_OVER_SOLID {otherZoneId}` (severity follows the OPENING's changed-ness; `zoneIds` names both); `productId` `DESIGN_ZONE_PRODUCT_UNSUPPORTED` (extend `:933`). The old zone-vs-scanned-opening codes (`WALL_ZONE_BLOCKS_OPENING` ...) are unchanged.
- **Room edits never refused (ADR §6.1).** The kind is wall-keyed: NOT in `FRAME_SHIFT_KINDS` (`:1033`), `shiftDesignZones` (`:1012`) unchanged, so `assertNoShiftingDesignZones` (`rooms.service.ts:865`) never blocks and a translated room keeps the same effective offsets (test). Wall removed/split: orphan, kept, listed
  "Duvar silindi: sil". Wall shorter: `OUTSIDE_ROOM`. A scanned opening added/moved onto it: dropped with the overlap WARN (facts win). Ceiling lowered under its head: dropped `GEOMETRY` (the scanned equivalent is a 400 for facts only). `reconcileDesigns` (`rooms.service.ts:849`) stays raw: a designed
  opening never moves with a room edit. `snapDesignZones` (`:1064`) gets a branch: `along/width/height/sillHeight` to 1 cm, `along` clamped to `[width/2, length - width/2]` when `wallIds` is given.
- **Consumers that just work** (take the room argument, which is effective at their entry): `extrude.ts:533`; `validateScene` opening/door/curtain/walkway rules (§1); `cost.ts:155`; `renderDaylight.ts:225` (update its doc `:213` and `renderDaylight.test.ts:266`, which pin the old "raw openings" claim);
  `renderLights.ts:277`; `layout/solve.ts:297` (the solver avoids designed openings as openings); `buildPlacedItem.ts:34`; `Viewport.tsx:162` walk room; server save/check (`designs.service.ts:408-413`, `normalise`).
- **Raw today, MUST switch to the effective room (`selectEffectiveRoom` `editor.store.ts:1564`)** — each missed site is a hole with no frame, a window that does not light, or a rail that ignores the window:
  `RoomShell.tsx:816` (door arcs), `:871` (baseboard door cuts), `:1051` (fitted casters), `:1809` (frame/glass/outline/selection group); `Lights.tsx:211-212` (`windowFillFacts` `windowFillFacts.ts:44` + `windowFillLights`; else the live view and the render diverge);
  `FloorPlanView.tsx:96-99,428`; store `addCurtainRail` `:5806-5820`, `addCurtainToLayer` `:5959`, `setCurtainRailLength/Height/Mount` (`normaliseCurtainRails` `:5840`), `hangCurtains` callers, `fitOpeningScene` `:1169`, `relevelForRoom` `:1513-1529` (old AND new room under the same layer,
  else `openingOfRail(rail, oldRoom.openings)` `:1529`, `reconcileOpeningBindings` `openingBindings.ts:76` and `reprojectWallItems`/`bestRailOpening` `wallReproject.ts:73-95` do not see it); selection `shellSelection.ts:76,158`, `editor.store.ts:4519` (`askRemoveOpening`), `:6558` (`activeOpeningId`), `useEditorDeepLink.ts:18`;
  sheets `StyleSheets.tsx:645,805,1170`, `CurtainLayerControls.tsx:58`; readers `openings.ts:103`, `defaultSpotsUi.tsx:40`, `aiReview.ts:110`, `newRoomDefaults.ts:19`.
- **Stays raw on purpose:** every ROOM WRITER (`useOpeningsPersist.ts:29,47`, swing persist `ShellSelectionToolbar.tsx:178-186`, `DimensionsTab.tsx:374-378,671`, `useOpeningResize.ts:27-123`, draft `editor.store.ts:6586-6603`, `rooms.service.ts:723,745`), capture/home readers (`homes.service.ts:202`,
  `apps/mobile` has no `designZones`/`curtainRails` reader: rg), the worker matcher (`room-match/engine.ts:243`, `core/openings.ts:112`), `reconcileDesigns`, and the AI proposal pipeline (`ai/propose/code-placed.ts:22-24`, `slots.ts:96`, `room-summary.ts:184`, `pipeline.ts:897,951`): AI curtains do not see designed windows (follow-up, §7).
- **Leak guard (the biggest correctness risk).** An effective opening must never be PATCHed into the room. Rule: writers read `state.room` (raw); only readers take the effective room; every edit control is hidden for `dz:` ids (§5). Server backstop: a room PATCH opening whose id starts with `dz:` is 400 `OPENING_ID_RESERVED`
  (`RoomOpeningSchema.id` is only `min(1)`, `index.ts:144`; hook beside `assertOpeningKinds` `rooms.service.ts:605,1156,1726`).
- **Entrance.** `entranceOpeningIndex` (`index.ts:113`) takes the first non-folding DOOR; designed openings come after the facts, so only a room with NO scanned door gets a designed entrance (`walkway.ts:46`, `walkthrough.ts:95`). Accepted, documented.

## 4. C. The M9-facing interface (pure, `packages/scene-engine/src/designWallOpenings.ts`, exported from `index.ts`)

```ts
export interface DesignWallOpeningInput {
  wallIndex?: number; wallId?: string;       // exactly one; wallIndex = edge index of room.floorPolygon (M9's key), converted through room.walls
  along: number;                             // centre, m from the wall start (M9: the middle of the curtain run)
  width: number; type: 'WINDOW' | 'DOOR';    // DOOR = balcony door: sill 0
  openingKind?: OpeningKind; sillHeight?: number; height?: number;   // defaults: window 0.9 / 1.2, door 0 / 2.1 (copied into `WALL_OPENING_LIMITS` from web `openings.ts:31-32`), clamped under the ceiling
  style?: OpeningStyle;                      // written as a scene.openings finish; M9 passes 'GLAZED' for a balcony door (else it never lights, lighting.ts:1341)
  createdByItemId?: string;
}
export type DesignWallOpeningIssue = { code: DesignIssueCode | 'WALL_IDS_MISSING' | 'WALL_NOT_FOUND' | 'WALL_SHARED'; zoneIds?: string[]; details?: Record<string, string | number> };
export function addDesignWallOpening(
  room: RoomDocument,                        // RAW facts (the helper resolves internally; never pass an effective room)
  scene: SceneDocument, input: DesignWallOpeningInput,
  opts?: { newId?: () => string; sharedWallIds?: ReadonlySet<string> },   // newId default like newZoneId (designZoneActions.ts:46)
): { ok: true; scene: SceneDocument; zoneId: string; openingId: string /* 'dz:<zoneId>' */; room: DesignRoom; opening: RoomOpening }
 | { ok: false; issue: DesignWallOpeningIssue };
export function removeDesignWallOpening(scene: SceneDocument, openingId: string): SceneDocument;            // zone + its scene.openings finish; same object when absent; rails untouched
export function removeDesignWallOpeningsCreatedBy(room: RoomDocument, scene: SceneDocument, removedItemIds: ReadonlySet<string>): SceneDocument;   // for withoutItems, AFTER its rail prune
```
- `addDesignWallOpening`: maps `wallIndex` to `wallId` (`WALL_IDS_MISSING` without ids), builds the zone, snaps it to 1 cm (`snapDesignZones`), forms the candidate layer, runs `effectiveRoom` + `designLayerIssues(layer, design, scene.designZones)`, and refuses on the first BLOCK, on cap/bytes, AND when the layer drops the zone silently
  (not in `designOf(eff).wallOpenings`): the `layerRefusal` pattern (`designOpeningActions.ts:31-41`). `sharedWallIds` (web: walls with `WallThicknessProfile.walls[].shared`, `homeWallThickness.ts`) refuses with `WALL_SHARED`. Never mutates; the returned `room`/`opening` are the effective room and opening, ready for `railForOpening`.
- **One commit, one undo step.** M9 composes purely and commits once: `const r = addDesignWallOpening(room, base, {...}); if (!r.ok) fallback; const hung = hangMatchedCurtain(r.room /* effective */, r.scene, item, product, newId); store.commit(() => hung)` (`hangMatchedCurtain` finds the `dz:` opening in `room.openings`,
  makes its rail with `createdByItemId`, hangs the curtain). The store's `commit` is snapshot history (S8 §1.1), so undo restores zone, finish, rail and item together and redo re-applies them; the id is derived from the stored zone id, so it is the same after redo.
- **Removal with the owner.** M9's `withoutItems` (swap, revert, delete key) calls `removeDesignWallOpeningsCreatedBy` after its own rail prune: an opening whose `createdByItemId` was removed goes, unless a rail still lies over it (`railOverOpening`) or a wall item still hangs there (a user-added rail keeps it). `createdByItemId` is preserved on the rail
  (this slice never writes rails). **Merge order:** `createdByItemId` is on M9's branch only (`@m9 index.ts:701`); the identical one-line field must exist on main before M9's matcher relies on it; whichever PR merges second rebases (additive, no conflict beyond that line).
- A store wrapper for non-M9 UI (the card): `apps/web/src/editor/designWallOpenings/designWallOpeningActions.ts` (`addDesignedOpening(input)`, `deleteDesignedOpening(id)` = `removeDesignWallOpening` + the rails whose owner it was, in one `commit`; curtains stay, the standard rail rule reports them) and
  `designWallOpeningsAvailable()` = store `designWallOpeningsEnabled` (from `features.designWallOpenings`, `EditorPage.tsx:105`) AND `SUPPORTED_SCENE_CAPABILITIES` includes the key (§6). False → M9 keeps today's honest fallback ("Perdeyi yerleştirmek için bu duvara pencere eklemen gerekiyor", `@m9 spec §14.6`).

## 5. D. Rendering and UI (no catalogue product)

- **3D.** Hole from the effective room (§3). Frame and glass: the same `OpeningTransition`→`OpeningMesh` as a scanned opening without a product (`RoomShell.tsx:1854`, shared outline/select group), look from `resolveOpeningFinish(scene, o)` by id `dz:...` (the helper's `style` entry; a card
  look change also writes `scene.openings`, a mechanism that already works by id). A window then lights through `windowFillLights` (slots shared: max 4 desktop / 2 touch, a designed window may displace the smallest scanned fill; accepted) and `renderDaylight` (WINDOW `OUTSIDE`).
- **Plan.** `FloorPlanView.tsx:428` draws the same glyph and door arc from the effective room (a door has swing NONE: no arc).
- **Select/edit, first slice = "M9-created, selectable, deletable".** Tapping it selects (`shellSelection.ts:76` fixed); `OpeningActions` (`ShellSelectionToolbar.tsx:153`) shows for a `dz:` id only badge "Tasarım" and "Sil"; no swing/replace buttons (they persist to the room). The "Kapı & pencere" sheet (`StyleSheets.tsx:805-1180`) lists designed rows after scanned ones with the badge,
  look (style/colour), the unchanged `CurtainRailControls` (`:637`, fed effective siblings, so "perde rayı ekle/kaldır" works exactly as on a scanned window) and "Sil" with a count of rails/curtains; size/offset/swing fields and `OpeningProductPicker` (`:1173`) are hidden. No drag/resize: "taşımak için sil ve yeniden ekle". Follow-up panel modelled on `designOpenings/*` (§7).
- **Limits told to the owner:** a designed balcony door is drawn closed (swing NONE), has no arc and no product; it has no price line.

## 6. E. Server, flags, capability

- **Names.** Capability `design-wall-openings-v1`; API flag `DESIGN_WALL_OPENINGS_ENABLED` (default false; `env.schema.ts:84-85` neighbour, `.env.example:39`, `infra/.env.production.example:51`; `design-flags-guard.spec.ts:12` lists and pins it false); web declaration by default in the slice that renders it
  (rule of `design-walls-v1`, `editor.api.ts:283`), override `VITE_DECLARE_DESIGN_WALL_OPENINGS=0` withdraws it (rollback without a revert). Same mechanism as the walls key (default declared, `0` withdraws); the later edit UI gets `VITE_DESIGN_WALL_OPENINGS_EDIT`.
- **Compile-forced registries:** `capabilities.ts` `:25` key, `:38` `FeatureFlagKey`, `:41-55` flag map, `:80-116` `requiredSceneCapabilities` (new `layer.wallOpenings`); `designZoneFamilies` (`scene-schema/designZones.ts:98`) and `changedDesignZoneFamilies` (`designZones.ts:958`) gain `wallOpenings`; `SCENE_FEATURE_CHECKS` (`designs.service.ts:140-163`) +
  `assertDesignWallOpenings` and the family spec (`:1076-1086`, message "Wall openings are not available yet."); `assertCopyFeatures` refusals Record (`sharing.service.ts:~205-276`); `declaredSceneCapabilities` + its pinned test (`editor.api.declare.test.ts`, `EditorPage.capability.test.tsx`); `designs.controller.ts` error docs.
  Rule as the other families: NEW or CHANGED content needs the flag (422 `FEATURE_DISABLED {feature, flag}`); unchanged stored content and removal-only edits never do.
- **Feature bit for M9:** `DesignDetail.features.designWallOpenings` (`designs.service.ts:245,311-318`, `dto/room.response.ts:121-124`), the share view `features` (`sharing.service.ts:~168-173`), api-client regenerated; web store `designWallOpeningsEnabled`. Honest fallback predicate: §4.
- **Validation placement.** `assertDesignLayer` (`designs.service.ts:1107-1109`) already throws the first layer BLOCK as 422 with its code; the new codes ride it. The room PATCH guard `OPENING_ID_RESERVED` (§3).
- **Share, copy, duplicate.** Share view: stored zones always render (flag off included), `toPublicRoom` stays facts. Copy keeps wall ids (`rooms.service.ts:1173`), zones travel unchanged, refused 422 while the flag is off; `duplicate` (`designs.service.ts:674`) copies the scene (test).
- **Stale clients.** A build that does not know the kind parses it as `UnknownDesignZone` (round-trips) and gets `design-zones-future` 409 / read-only (`capabilities.ts:33-35`); a build that knows it but did not declare the key gets 409 `SCENE_CAPABILITY_REQUIRED`. Deploy API (flag off) before any client that declares; rollback = flag off (ADR §5.3-§5.4).

## 7. F. Slices

**Slice 1 (unblocks M9; two reviewable commits, flags off; ~26 files, ~950 lines without tests, ~1,900 with).**
- **1a engine + schema + server, no UI (~14 files):** `WallOpeningSchema` + kind + limits + families + capability key (same commit, ADR rule) ; `resolveDesign` pass, `designOf.wallOpenings`, `withoutDesignEntries`, `snapDesignZones`, issue codes/messages, nested-opening BLOCK; `designWallOpenings.ts` helpers; `DESIGN_WALL_OPENINGS_ENABLED`, feature bit, `SCENE_FEATURE_CHECKS`, copy refusals,
  `OPENING_ID_RESERVED`, api-client. M9 codes against the helpers with the flag off in tests.
- **1b web (~12 files):** the §3 switches, selection + toolbar Delete, sheet rows (look, rails, Sil), `declaredSceneCapabilities`, `designWallOpeningsAvailable`, store flag. The API flag stays off in every env example until 1b is merged (guard test).
- **OUT of slice 1:** move/resize/typed edit UI, swing, products and prices, AI/worker visibility, `NEW_WALL.openings` (interior walls), PASSAGE, mobile, home views, shared-wall auto-detection beyond the `sharedWallIds` option.
- **Slice 2:** edit panel + plan/3D handles (precedent `designOpenings/*`, flag `VITE_DESIGN_WALL_OPENINGS_EDIT`), swing, typed cm. **Slice 3:** AI/worker read the effective room (`code-placed.ts`, `slots.ts`, `room-summary.ts`). **Slice 4 (Katalog):** `productId` binding, pricing, nested `NEW_WALL.openings`.

## 8. G. Risks and who must decide

- **Owner:** reversal of answer 3 (above); Q1-Q5 below. **Katalog v2:** the `productId` slot is reserved and refused; `scene.openings[].productId` on a `dz:` id would technically price (`cost.ts:155`), so the UI hides it and a test pins today's behaviour until Katalog decides (slice 4). **RoomPlan:** shared walls (a hole in one design's wall is solid in the neighbour's view; home views and
  rölöve exports read facts only and correctly never show it, ADR §6.2); the wall-id mint. **M9:** merge order of `createdByItemId`, calling `removeDesignWallOpeningsCreatedBy` from `withoutItems`, passing `sharedWallIds`.
- **R1 room-write leak** (§3 guard). **R2 a missed raw reader** = hole without frame: a test renders every `designOf(eff).wallOpenings` entry and asserts one opening group each. **R3 live vs render daylight divergence** until `Lights.tsx` is switched (same commit). **R4 byte budget** 33.2/34 kB. **R5 rails are `wallIndex`-keyed** (a wall insert/remove can strand a rail; same exposure as items today; orphan rail exists).
  **R6 slot theft** by a designed window on touch devices. **R7 concurrent room edit** drops the opening with a WARN, never blocks.

## 9. H. Tests

- **Engine:** schema (known-kind malformed rejected, unknown round-trips, `.loose()`); `resolveDesign` table: each drop code with severity new/stored, solids-win order independence, finish band net area, effective opening fields/id/offset, `effectiveRoom(r, none) === r` (goldens untouched), memo identity, idempotence incl. a spread copy (`withoutDesignEntries`), deep-freeze, translation invariance, wall removed/shorter, ceiling lowered;
  helpers (ok path, every refusal incl. silent drop, `WALL_IDS_MISSING`, `WALL_SHARED`, add+hang+undo snapshot round trip with `hangMatchedCurtain`, `removeDesignWallOpeningsCreatedBy` keeps it while a rail remains); rails on `dz:` (`openingOfRail`, `railForOpening`, `normaliseCurtainRails`, `relevelForRoom` under the layer); validation on a designed door/window; `renderDaylight` WINDOW/DOOR GLAZED; byte worst case; perf 8 openings.
- **API:** capability matrix row (`designs-capabilities.spec.ts:988` style), flag off refuses new/accepts stored/removal, copy refusal, features bit, room PATCH `dz:` id 400, wall removal never blocks, shifting kinds list excludes the kind, duplicate.
- **Web:** every §3 raw-to-effective site has a test that a designed opening changes its result; selection survives; toolbar shows only badge+Sil; sheet row (no size/swing/product fields); no PATCH body ever contains a `dz:` id (spy on `useOpeningsPersist`); `declaredSceneCapabilities` pinned; share page renders it.

**Retest (Türkçe, owner; test ortamında `DESIGN_WALL_OPENINGS_ENABLED=true`, M9 dalıyla birlikte):**
1. Perdesi olan ama arkasında pencere olmayan bir duvar seç; M9 sorusuna "Evet, pencere" de: duvarda perde genişliğinde pencere açılıyor mu, çerçeve ve cam görünüyor mu, perde rayına asılıyor mu?
2. Aynısını "balkon kapısı" ile yap: yere kadar kapı, cam; kapı kapalı çizilir, yay yok. Gün ışığı ve render'da içeri ışık giriyor mu?
3. Tek geri al (Ctrl+Z): pencere, ray ve perde birlikte kayboluyor mu? Yinele: aynı pencere geri geliyor mu?
4. Eşyayı sil ya da başka ürünle değiştir: M9'un eklediği pencere ve ray gidiyor mu? Elle eklediğin ray varsa pencere kalıyor mu?
5. Aynı odanın başka tasarımında pencere YOK; odanın "Kapı & pencere" listesi ve oda ölçüleri değişmedi (taranmış oda verisi aynı).
6. Pencereye dokun: araç çubuğunda yalnız "Tasarım" etiketi ve "Sil"; kapı & pencere kartında boyut/yön/ürün alanı yok, perde rayı düğmeleri var.
7. Odayı düzenle (duvarı kısalt/sil): oda kaydı reddedilmiyor; pencere kayboluyor ve uyarı listesinde "Duvar silindi" benzeri not var.
8. Paylaşım bağlantısında ve "Kopyala" ile başka hesapta pencere görünüyor mu (bayrak kapalıyken kopya reddedilir mi)?
9. Bayrak kapalıyken M9 sorusu pencere eklemeden eski "Perdeyi yerleştirmek için..." metnine dönüyor mu?
10. Telefon WebView'de aynı tasarım açılıyor, pencere görünüyor mu; eski bir TestFlight paketi tasarımı salt okunur açıyor mu?

## 10. Open questions for the owner (recommendation first)

1. Reverse answer 3 for frame-only wall openings (no product, no price, no swing)? **Yes.**
2. A room without wall ids (old scans): may the M9 flow call the id-minting write (`walls[]` only, geometry untouched), or fall back to the honest text? **Fall back; new scans already have ids.**
3. A window on a wall shared with a neighbour room (home view): refuse (`WALL_SHARED`) or allow? **Refuse.**
4. A balcony door drawn closed without a swing arc in this round: OK? **Yes.**
5. Turn the flag on only in the test environment and let the web declare the key by default (safe while the API flag is off)? **Yes.**

## 11. Fact for Q2 (M9, 2026-11-16, read-only count in the M9 test database)

Of 63 rooms with detector objects (including copies of the owner's 7 real scans), 61 have a `walls` array with an id on
every wall; 2 have no `walls`. The fallback text for rooms without wall ids therefore blocks at most 2 rooms; minting
ids is not needed for this round. Recommendation for Q2 stays: fall back, no room write.

## 12. Owner decisions (2026-11-16, kot-plan window, question dialog)

- Q1: **Yes** — build frame-only design wall openings now (reverses the 2026-11-14 "defer" for this case).
- Q2 (rooms without wall ids): fall back with a plain text (2 of 63 rooms affected; no id minting).
- Q3 (shared walls): refuse (`WALL_SHARED`).
- Q4 (balcony door without a swing arc this round): accepted as the default.
- Q5: the server flag is turned on only in the test environment.

## 13. Rev 2 — architect review (2026-11-16); overrides the sections above where it differs

1. **Save path:** curtain rails carry no opening id (`CurtainRailSchema`; `railAt` / `openingOfRail` are geometric).
   Server (`designs.service.ts` ~411, ~1107) and the client gate (`validateScene`, `validation.ts` ~1084) already
   validate the EFFECTIVE room; an orphaned rail only gives the WARNING `CURTAIN_NOT_ON_WINDOW`, never a BLOCK, also
   with the flag off (only new or changed zones are refused). Required: a service-level API unit spec in
   `designs-capabilities.spec.ts`: WALL_OPENING zone + rail + curtain → 200 flag on; 422 `FEATURE_DISABLED` flag off;
   a stored zone stays saveable flag off. The flag mock (~170-187) gains `designWallOpenings`; `FAMILIES` and key sets.
2. **Feature bit assertions** that must gain `designWallOpenings: false`: e2e `custom-furniture-guard.e2e.ts:76`,
   `modular-guard.e2e.ts:131/133/134`; unit `designs-capabilities.spec.ts:257-260, 272`; DTO `room.response.ts`
   ~121-124; `design-flags-guard.spec.ts`; `openapi.json` / `schema.d.ts`.
3. **Share view:** do NOT add the bit to the share `features` block (`sharing.service.ts` ~163-174; no edit to
   `config-templates.e2e.ts:389`, `modular-guard.e2e.ts:298`). The copy refusal in `assertCopyFeatures` stays.
4. **M9 contract:** `hangMatchedCurtain` can return `undefined` (overlap ≤ 0.05, an overlapping rail, a door rail not
   over the door): M9 then skips the whole commit, so a window never exists without its curtain. `planMatchApply`
   (`matchPlan.ts` ~218-260) calls it per pick with the raw room: M9 calls `addDesignWallOpening(rawRoom,
   accumulatedScene, …)` per pick and passes the returned effective room. `removeDesignWallOpeningsCreatedBy` keeps the
   opening when `withoutItems` has no room. Slice 1 does not touch `CurtainRailSchema` (M9 owns `createdByItemId` on
   the rail); the zone's own `createdByItemId` suffices for removal.
5. **Nested stubs** (`WALL_ZONE.opening`, `NEW_WALL.openings`) stay as they are in slice 1 (their family is
   `design-openings-v1` today; moving them changes the rule for stored content). Later slice.
6. **Selection:** in slice 1, `RoomShell` (~1809-1830) passes `{}` handlers for `dz:` ids (no half-wired tap);
   deletion only through the "Kapı & pencere" list; its Sil is not gated by `designWallOpeningsAvailable()`.
7. **Shared walls (Q3):** `sharedWallIds` comes from `WallThicknessProfile` (`homeWallThickness.ts`), which exists
   only on the local LV branch, not on main. Slice 1 (built from main) computes the shared wall ids from main's
   `sharedWalls` for the room's home when the editor has the home (`useEditorHomeStairs`), else passes none
   (standalone room: no neighbours).
8. **Raw readers:** the list in §3 is verified; add `render/renderPrepare.ts:39` (render facts). Deferred, cosmetic:
   `AreaPresets.tsx:62`, `WallThicknessField.tsx:43`, `designWalls/wallFrame.ts:16`. Already effective: walkthrough,
   `renderDaylight`, `validateScene`. Raw on purpose: room writers, `AreaEditLayer`, `refreshRoom`, `reconcileDesigns`.
   In M9's files: `matchPlan.ts` 218/260, `matchCurtain.ts` 39/46/51, `withoutItems`.
9. **Cost:** a designed window is subtracted from wall-paint area like a scanned one (`surfaces.ts:27`). Owner to know.
10. **Cut slice 1** (~20 source files, ~600 lines): schema (`index.ts`, `designZones.ts`, `capabilities.ts`); engine
    (`designZones.ts` resolve pass, `designOf.wallOpenings`, snap, codes; `effectiveRoom.ts`; new
    `designWallOpenings.ts`; `index.ts`); API (`designs.service.ts`, `room.response.ts`, `sharing.service.ts` copy
    refusal, `env.schema.ts`, `.env.example`, `infra/.env.production.example` at `=false`, `design-flags-guard.spec.ts`,
    api-client); web (`editor.api.ts`, `EditorPage.tsx`, `editor.store.ts` flag field, `RoomShell.tsx`, `Lights.tsx`,
    `FloorPlanView.tsx`, `StyleSheets.tsx` list row + Sil, new `designWallOpenings/designWallOpeningActions.ts`,
    `renderPrepare.ts`). Later: nested-stub move, selection toolbar and deep link, `relevelForRoom`, `wallReproject`,
    `openingBindings`, store rail actions on `dz:` openings, `CurtainLayerControls`, AI / worker readers.

14. **Review fixes (slice 1):** (a) M9 contract: `along` is the centre; the 1 cm snap moves it inward to `[width/2, length - width/2]` instead of refusing, so a curtain centred near a wall end gets a window kept on the wall (a width longer than the wall is still refused `DESIGN_ZONE_OUTSIDE_ROOM`). (b) Shared walls: the web passes `sharedWallIds` only when the editor has the room's home and the home's stored polygon of the room equals the live one; a stale or wrong home, or a standalone room, gives none and nothing is refused; the server does not check shared walls. (c) Deleting a designed opening removes its owned rails AND the curtains on them in one undo step, and unbinds items hosted on it. (d) A NEW lining/niche/joinery/new wall over a stored designed opening is a BLOCK (`WALL_OPENING_OVER_SOLID`, zoneIds names both); an unchanged stored pair only warns. (e) Default height is also clamped under a lowered ceiling area over the span.
