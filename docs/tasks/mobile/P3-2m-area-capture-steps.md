# P3-2m — Separate capture steps per area (Giriş/antre, Teras, Bahçe, Dış cephe)

Status: build spec **rev 1**, 2026-11-16, not yet architect-reviewed. Parent: [P3-00-vision.md](P3-00-vision.md) "Owner decisions 2026-11-16" (1).
Related: [P3-2-multi-room-capture.md](P3-2-multi-room-capture.md), [P3-4-open-plan-zones.md](P3-4-open-plan-zones.md) (owner notes at the end),
[P3-9-exterior-envelope.md](P3-9-exterior-envelope.md), [P3-7-S11-villa-walk.md](P3-7-S11-villa-walk.md), [P3-1c-exterior-probe.md](P3-1c-exterior-probe.md),
[P3-1-results.md](P3-1-results.md) §3c. Paths are from the repo root. Line numbers are at branch `feature/p3-next` (read 2026-11-16).
Scans and drawings here are surveys (rölöve) for design and communication, not permit documents.

## 1. Owner decision and scope

"Ayrı ayrı ölçüm olsun; örneğin dış, giriş, living room": a separate capture STEP per area, each kept in the home with its own name and area.

| Step | Capture method | Buildable now? | Native change? |
|---|---|---|---|
| Giriş/antre (entrance) | RoomPlan, an indoor room as today; a distinct type and label | yes | none (JS), optional chip in the native row |
| Teras (terrace) | RoomPlan scan of the closed sides + the user closes the open sides on the plan | yes | none |
| Bahçe (garden) | No RoomPlan. The user draws the boundary on a phone canvas with tape/measured edges | yes | none (AR boundary walk would need native: out) |
| Dış cephe (exterior) | Placeholder step only; real method waits for the P3-1c exterior walk | stub only | the real capture: yes (ARKit), not in this spec |

Out of scope: the exterior walk itself, plot/garden walking (P3-7 Q2), the building exterior from unit boxes (P3-9), and any edit of load-bearing
elements (structural engineer required; the steps never move walls).

## 2. What the code does today (evidence)

- **Chips are native-owned at capture time.** The in-scan chip row is built by Swift from `homeCaptureChips` (14 names,
  `apps/mobile/modules/capabilities/ios/HomeCaptureMath.swift:337-338`; button loop `HomeCaptureHost.swift:204-213`, labels come from JS as `chip.<name>`,
  `apps/mobile/src/capture/homeCapture.ts:159`). A Swift test pins "14 chips, no garden" (`modules/capabilities/tests/HomeCaptureTests.swift:244`).
  **Adding a chip to the scanning screen is a native change = dev-client rebuild.**
- **The JS mirror** `HOME_CAPTURE_CHIPS` (`homeCapture.ts:13-17`) feeds the review chip row (`apps/mobile/src/app/rooms/home-review.tsx:619-623`, testID
  `home-review-chip-<i>-<name>`) and the mapping `CHIP_SPACE` (`apps/mobile/src/capture/homePlacement.ts:23-38`: `balcony` → `OUTDOOR/OUTDOOR`, `corridor` →
  `CORRIDOR/HALLWAY`, `storage`/`other` → `OTHER/null`). The review's chip change PATCHes `kind` and `roomType` via `chipSpace` (`home-review.tsx:262-270`).
  The chip is chosen after the scan in JS: this is the JS-only lever. P3-2 D2 (`P3-2-multi-room-capture.md:657`) kept `Bahçe` out of the chips until a garden method exists.
- **No terrace, garden, entrance or exterior concept.** `SpaceKind` = ROOM, CORRIDOR, STAIR_HALL, OUTDOOR, OTHER (`apps/api/prisma/schema.prisma:2082-2088`;
  `packages/scene-schema/src/home.ts:20`). `RoomType` has 18 values, one outdoor value `OUTDOOR` and no ENTRANCE (`schema.prisma:514-533`;
  `packages/scene-schema/src/index.ts:443-447`, pinned against a copy in `zones.test.ts` per its comment).
- **Outdoor is detected as `kind === 'OUTDOOR' || roomType === 'OUTDOOR'` in many places:** `homeShell.ts:60` (`isOutdoorSpace`), `homeWalk.ts:108`,
  `sharedWalls.ts:261`, `planDrawing.ts:387`, `homeAreaTable.ts:63`, `apps/web/src/rooms/roomTone.ts:5`, `overviewStage.ts:199`,
  `apps/mobile/src/rooms/HomeFloorPlan.tsx:50`. Setting `kind: 'OUTDOOR'` on new outdoor values keeps all of them working with no edit.
- **Labels collapse the type.** `roomKindLabel` returns "Açık alan" for every `kind === 'OUTDOOR'` before looking at `roomType`
  (`packages/scene-engine/src/homeAreaTable.ts:56-58`); `TYPE_LABEL` has no ENTRANCE/TERRACE/GARDEN (`:51-54`); the AI vocabulary copy lists the same enum
  (`apps/api/src/ai/propose/vocabulary.ts:193,198`).
- **Area table.** Three groups INDOOR / OUTDOOR ("Açık alan") / CIRCULATION; `inTotals = group !== 'OUTDOOR'` (`homeAreaTable.ts:20-30,183`); total = INDOOR +
  CIRCULATION only (`:462`); the building read exposes the OUTDOOR subtotal as the unit's open area (`apps/api/src/buildings/buildings.areas.ts:100,116`).
  Figures are "taramadan net alan", never gross. PAİY 29 minimum notes exist per room type (`PAIY29_MINIMUMS`, `:41-49`); none for entrance.
- **Plan drawing.** Outer wall lines are skipped for OUTDOOR rooms (`planDrawing.ts:385-387`), so a balcony/terrace polygon has no wall line; DXF supports
  HATCH (`planDxf.ts:146`). The web/phone plans tint outdoor in green (`roomTone.ts:23`, `HomeFloorPlan.tsx:56`).
- **3D.** `homeShell.ts:34-35` + `addOutdoor` (P3-9 table line 20): slab at the room floor, edge down 0.10 m, solid 1.10 m parapet except within 0.15 m of the
  closed boundary; outdoor rooms are not part of the outline. Walk treats an OUTDOOR space as a surface with the same rules (P3-7-S11 line 62, 235).
- **What RoomPlan cannot do.** It does not capture open outdoor areas: garden 1 gave 2 walls and a 2.9 × 0.45 m floor, garden 2 borrowed walls from the house
  (`P3-1-results.md:196-200`); "gardens need drawing the boundary on the plan with the tape values, decided earlier". Balconies WERE captured (3.1 × 3.6 m floor;
  glazed ones have windows as walls, `:201-203`). P3-1c rev notes name the glazed garden porch the chip "Giriş" (`entrance`) for the probe script only.
- **A scan-free room can enter a home.** `POST /rooms/polygon` makes a room from a freeform polygon (`apps/api/src/rooms/rooms.controller.ts:63`, DTO
  `room.dto.ts:577`, 3-40 vertices, wall ids per edge); `POST /homes/capture/rooms` takes `kind`, `roomType`, level and placement with the scan DTO
  (`apps/api/src/homes/capture/dto/home-capture.dto.ts:31-77`, extends `CaptureRoomDto`). Whether `CaptureRoomDto` accepts a polygon-only body with no scan
  and no consent flag is **not verified**: slice S3 starts by testing it (§9). The phone already has a polygon-room API call (`apps/mobile/src/rooms/rooms.api.ts:58`).
- **Exterior.** `facadeOpenings` already knows an `ENTRANCE` opening kind (P3-9 line 82); no "exterior" space exists. P3-1c is spec only, not run.

## 3. Design

### 3.1 Data model (additive, no behaviour change for old homes)

- Prisma `RoomType` += `ENTRANCE`, `TERRACE`, `GARDEN` (additive `ALTER TYPE ... ADD VALUE` migration, three statements). Mirror in `RoomTypeSchema`
  (`scene-schema/src/index.ts:443`), the `zones.test.ts` pin, `vocabulary.ts:193,198`, `TYPE_LABEL`, the generated api-client (`packages/api-client/src/schema.d.ts`)
  and the i18n names. Deploy order: API before clients (DTO enum rejects unknown values), as in P3-4.
- Keep `SpaceKind` unchanged. Mapping: Giriş → `ROOM/ENTRANCE`; Teras → `OUTDOOR/TERRACE`; Bahçe → `OUTDOOR/GARDEN`; balcony stays `OUTDOOR/OUTDOOR`.
  Because every outdoor check reads `kind` too, the 8 places in §2 keep working untouched. Do **not** add a SpaceKind (every `switch` on it would need work).
- **Exterior step** has no space in v1 (a placeholder card); it later becomes a building/home-level object, not a HomeSpace. Reserve `GARDEN`/`TERRACE`
  only; do not add EXTERIOR to either enum now.
- **Geometry source.** A drawn garden must not look scanned. Add `homeSpaces`-independent, room-level descriptive field `document.geometrySource: 'SCAN' | 'DRAWN'`
  (JSON in the room document, strict zod in scene-schema, server-owned like `AreaOrigin`, `index.ts:224-232`; absent = scan). No SQL migration. Area table note
  "çizimden" for DRAWN, never "taramadan".
- **Open sides of a terrace.** Store as a per-wall flag in the room document: `openEdges: number[]` (indices into `floorPolygon`, same index convention as
  `wallIds`, CV3-01a). Open edge = no wall, guard line only. Edges not listed keep today's behaviour. Additive, optional, ≤ 40 entries.

### 3.2 Step: Giriş/antre (entrance)

- **Capture:** a normal RoomPlan room. Chip `entrance` (label "Giriş/antre") → `{kind: 'ROOM', roomType: 'ENTRANCE'}`. JS-only version: chip exists in the
  review row and in the new step screen (§3.6); the in-scan row shows it only after the optional native slice N1.
- **Pre-selection.** RoomPlan section labels cannot say entrance (`homeCaptureChip` map has no such label, `HomeCaptureMath.swift:341-345`). Heuristic, a hint only,
  never automatic: a room with an exterior-facing door (door to the outside of the closed outline, P3-9 `facadeOpenings` ENTRANCE) and a shoe cabinet
  (`entrance.shoe_cabinet`, `captureClassify.ts:249`) suggests "Giriş?" in the review.
- **Area group:** INDOOR (counted, in totals). No PAİY 29 room minimum applies to an entrance; the only check is the app rule "passage < 1.80 m" and hol/koridor
  ≥ 1.20 m (PAİY 29(3)) when the shape is a corridor: **note only, never an error** (as-built). A glazed porch that is open to the weather is a *terrace*, not
  an entrance: the user decides; the card shows the question once when the room has glazing ≥ 60 % (the P3-9 glazed-balcony rule).
- **Plan:** label "Giriş" + net area, normal wall lines. No hatch.

### 3.3 Step: Teras (terrace)

- **Capture:** RoomPlan scan from the door side. RoomPlan closes what it can: walls of the house, parapets and glazing give real edges; **open sides produce no
  wall** and the floor polygon is then wrong or truncated (garden 1 in P3-1-results §3c). The step therefore has two parts: scan, then "Açık kenarları işaretle".
- **Closing the open sides (JS only):** after upload the review shows the terrace polygon on a small canvas (like `TemplateOutline.tsx`, react-native-svg is
  installed, `apps/mobile/package.json`). The user (a) taps an edge to toggle "açık kenar" (stored in `openEdges`), (b) drags a vertex or types a length for an
  edge using the existing polygon edit path `PATCH /rooms/:id { floorPolygon, wallIds }` (`room.dto.ts:577-590`, `rooms.api.ts:58`), reusing the phone
  floor-plan canvas code (`FloorPlanCanvas.tsx`). Edge lengths come from the user's tape; the screen shows the source "ölçü" next to a hand-set edge.
  If the scan polygon is unusable (< 3 vertices or area < 1 m²), the step falls back to the garden drawing flow (§3.4) with kind TERRACE.
- **Rules:** area is the floor polygon area in the OUTDOOR group (outside totals). Parapet/guard: 1.10 m minimum (PAİY 38); an open edge on a storey above ground
  gets a guard in 3D and a note "korkuluk yok (açık kenar)" below 1.10 m; a lower roof used as a terrace gets the same note. The scan's guard height, if any, is
  as measured. Turkish norms on balcony/terrace areas in emsal (çıkma limits, PAİY 41: up to 1.50 m with ≥ 2.40 m clear below) are **verify in current text**
  before quoting; the app shows the terrace area separately and never claims an emsal figure.
- **Plan:** outline dashed for open edges, solid thin line for closed edges, label "Teras" + area, light hatch (§3.5).

### 3.4 Step: Bahçe (garden)

- **No RoomPlan.** Boundary from the owner's measured edges (the decision already recorded in P3-1-results §3c and P3-9 line 226).
- **Phone flow (JS only):** "Bahçeyi çiz": (1) pick the nearest door/terrace on the plan as the anchor (the garden polygon is placed relative to it);
  (2) choose a start template (rectangle, L, free) and type each edge length and the corner direction; the app closes the loop and shows the **misclosure**
  (closing error in cm; tape work of ~10 m edges is typically a few cm to dm: show it, warn above max(3 %, 10 cm) per the P3-9 gate G1, offer to distribute it);
  (3) save with `POST /rooms/polygon` (or the capture endpoint per §2) with `kind OUTDOOR`, `roomType GARDEN`, `geometrySource DRAWN`, placed at the anchor.
  Ceiling height is a required API field: send a fixed 3.00 m and hide it; the 3D draws no ceiling for outdoor spaces (verify the shell skips it, `homeShell.ts:829`).
  Free-hand vertex dragging reuses the polygon canvas of §3.3. Result stored with stated tolerance "ölçü ± (kullanıcı)".
- **AR boundary walk (needs native or a new JS sensor path).** Walking the boundary with ARKit world tracking and tapping corners is the P3-1c technique
  (raycast taps, ±? unverified outdoors) and needs native code (`ARSession` access is native-only here; `expo-location` GPS is ±3–10 m, useless for plot edges).
  **Not in this spec;** the "Dış cephe" probe may later provide it. Say so explicitly: the garden step is tape-and-draw until then.
- **Area:** polygon area (shoelace) in the OUTDOOR group; label "çizimden". Trees, pool, car-port corners remain decoration (P3-9 line 226).

### 3.5 Representation (area table, plan, DXF, 3D, walking)

- **Area table** (`homeAreaTable.ts`): `TYPE_LABEL` + `roomKindLabel` use `roomType` first for OUTDOOR kinds, so rows read "Teras", "Bahçe", "Açık alan" (balkon);
  ENTRANCE reads "Giriş". Group OUTDOOR keeps its title "Açık alan" and stays outside totals (`:183,462`) so a garden never inflates the home m²; add per-type
  sub-labels in the group's "Not" column: balcony/terrace "ayrı sayılır (emsal için mevzuata bakınız)", garden "çizimden, tahmini". Gross vs net: still net only; a gross
  (brüt) figure is out of scope. Building read: `open` stays the OUTDOOR subtotal (`buildings.areas.ts:116`); add no new field in v1.
- **Plan drawing** (`planDrawing.ts`, `planCommon.ts` layers): outdoor rooms keep no wall lines (`:387`) except where `openEdges` says closed edges get a thin
  wall-light line and open edges a dashed line; a new light hatch layer for TERRACE/GARDEN (ISO 13567-style layer: `A-` + element code + presentation; reuse the
  existing outdoor layer family, add `…-GARDEN` hatch). Labels "Teras 12,40 m²" and "Bahçe 85 m² (çizimden)". DXF header units unchanged.
  The garden is drawn behind everything else and clipped to nothing; a garden larger than the paper shrinks the 1/50 frame to the home, with the garden cut off by a "devamı var" note.
- **Web/phone tones:** `roomTone` unchanged (kind-based); garden gets a lighter green via a `roomType` check in the tone helper (cosmetic, both files).
- **3D** (`homeShell.ts addOutdoor`): TERRACE = existing slab + parapet; closed edges that are walls keep a wall instead of the parapet only when `openEdges` excludes
  them and a scan wall exists (v1: parapet only, as today); open edges get the guard. GARDEN = a flat ground plate at the level elevation, no parapet, no slab edge,
  muted green; not part of the outline or the caps. Entrance is a normal room.
- **Walking** (P3-7-S11): terraces are entered through their door now (already "an OUTDOOR space IS a surface"). The garden **plate** is walkable only if the
  user taps "bahçede yürü" later (P3-7 Q2, recommended Hayır): in v1 the garden is an area, not a surface, so a walk door to it ends at the doorstep. Update
  the S11 wording "plot/garden comes with the Teras/bahçe capture step" accordingly: the step supplies the *polygon*, the plot rules stay Q2.

### 3.6 Phone flow: "Alan adımları"

A JS-only step list on the home capture entry screen (`apps/mobile/src/app/rooms/capture.tsx`, `home-review.tsx`): rows "Dış cephe" (disabled, "yakında"), "Giriş/antre",
"Teras", "Bahçe", "+ Oda" (the current multi-room session). A step starts the existing native session with the step's chip held in the session ledger
(`homeCaptureStore.ts`) so every room captured in that session defaults to that step's chip in review (the user can change it; chips are already editable,
`home-review.tsx:262`). A step is "done" when its room exists in the home with that type; a done step shows the room name and area and a "yeniden tara" action
(re-scan replaces via the existing capture replace/merge path; **verify** `HomeMergeDialog.tsx` semantics, do not invent). Bahçe has no session: it opens the drawing flow (§3.4).
All of this reuses the **P3-5 resume path** to add rooms to an existing home; check that it supports a one-room session (§9).
Customer path: the step list is optional and hidden until the first room exists. Advanced path (architects): steps appear in the DXF layer names and
the area table; no extra UI.

### 3.7 Native changes (all optional, listed explicitly)

| Item | Needed for | Verdict |
|---|---|---|
| N1 chips `entrance`, `terrace` in `homeCaptureChips` + Swift test 14 → 16 | labelling the room at scan time | **optional;** JS review/step list gives the same result. Triggers a dev-client rebuild |
| N2 start a session with a preset chip | step list pre-selecting the chip in the scan row | **not needed;** the ledger default does it in JS |
| N3 AR boundary walk, exterior facade capture | garden by walking; "Dış cephe" | **native,** waits for the P3-1c run; out of scope |

Everything in S1-S6 below is JS/API/engine only: no dev-client rebuild. If the owner later wants the chips on the scanning screen, N1 is one small native change
batched with the next native rebuild.

## 4. Slices (each testable alone; phone JS-only first)

| Slice | Content | Native |
|---|---|---|
| **S1** | Chips `entrance`, `terrace` and `garden` in JS only: `HOME_REVIEW_CHIPS` (the 14 + 3; `HOME_CAPTURE_CHIPS` stays the Swift mirror), `CHIP_SPACE`, i18n, review row, ledger default chip. Needs S2 on the API for the enum values | none |
| **S2** | Enum + labels: Prisma `RoomType` += ENTRANCE/TERRACE/GARDEN (migration), scene-schema, api-client regenerate, `TYPE_LABEL`/`roomKindLabel` (type-first for OUTDOOR kinds), `vocabulary.ts`, `zones.test.ts` pin | none |
| **S3** | Drawing engine and flow for Bahçe (and terrace fallback): `geometrySource`, polygon from edge lengths with misclosure, anchor placement, save via polygon/capture route, area "çizimden" | none |
| **S4** | Terrace open sides: `openEdges` in the document, edge-toggle canvas, polygon edit through `PATCH /rooms/:id`, guard notes | none |
| **S5** | Representation: area-table notes, plan/DXF layers and hatch, web+phone tones, 3D garden plate and open-edge guards | none |
| **S6** | "Alan adımları" list (step ledger, done state, "yeniden tara"), exterior placeholder card, walk wording | none |
| **S7** (later) | Exterior facade step: waits for P3-1c; separate spec | native |
| **N1** (optional) | Swift chips + test | native, batch with the next rebuild |

Order: S2 → S1, S3 and S5 in parallel after S2; S4 after S3; S6 last. Each slice ships behind the existing home-capture flag; no new flag.

## 5. Tests

- **API e2e (isolated DB `keyif_*_e2e`, ports from the window's own set):** create each type through PATCH space, `POST /rooms/polygon` + capture route, and
  assert the three new enum values round-trip; old rows read unchanged; `geometrySource` stripped when sent by a client; `openEdges` out-of-range index → 400; a
  GARDEN space in the area table is in OUTDOOR and not in the total; the building `open` subtotal sums terrace + garden + balcony. Migration test: the old enum
  values still read, `ADD VALUE` twice in one run is idempotent.
- **Engine (vitest, `packages/scene-engine`):** `areaGroupOf`/`roomKindLabel` for the new types; `homeAreaTable` totals exclude TERRACE/GARDEN and include ENTRANCE; plan
  drawing: open-edge dashed lines, no wall line for GARDEN, hatch entity present, DXF parses back; `homeShell`: garden plate exists, no parapet, terrace parapet skips
  the open edge; `homeWalk` still reads terraces as surfaces. Drawing engine: closed rectangle misclosure 0, an L with a 6 cm error reports 6 cm and the
  distribute step zeroes it; the shoelace area equals the table area.
- **Phone jest:** `homePlacement.test.ts` (`chipSpace('entrance'|'terrace'|'garden')`, `spaceChip` round trip, the old 14 unchanged; update the test name at `:115`);
  step-list ledger default chip applied in review; edge-toggle canvas; garden form validation and misclosure warning; no native module touched (a test asserts
  `HOME_CAPTURE_CHIPS` still equals the Swift list string, so the Swift mirror cannot drift).
- **Web unit:** tones, plan SVG labels and dashed edges, area-table sub-labels, PlanExport PDF text "çizimden".
- **Playwright (web, own e2e ports):** seed a home with an entrance, a terrace with an open edge and a garden; open plan, overview and area table; assert labels,
  the green plate, no garden in the total, the PDF/DXF download names the layer. No simulator claims: phone steps are verified by jest and, later, an owner device test.
- **Manual device test (owner):** scan an entrance and a terrace, close an open side, draw a garden from tape values (the owner's own home has a car port and balconies).

## 6. Risks and rules

- A drawn garden or terrace edge has no scan accuracy: always shown as "çizimden/ölçü", never counted in the home total, never claimed ±1–2 cm.
- Terraces and gardens above ground need a guard (PAİY 38, 1.10 m): a note, never an error; structural questions (slab, parapet loads) → structural engineer.
- Privacy CON-12: geometry only; the steps send polygons and numbers, never images.
- Re-scan of an existing step must not duplicate the room; use `captureKey` idempotency (`home-capture.dto.ts:34`).

## 7. Open questions for the owner (one-word answers, recommendation first)

1. **Three new types ENTRANCE/TERRACE/GARDEN, balkon stays OUTDOOR?** Recommend **Evet**; alternative Hayır (one OUTDOOR type + a sub-name).
2. **Garden by tape-and-draw until the exterior walk exists?** Recommend **Evet**; alternative Bekle (no garden step now).
3. **Garden area outside the home total (Açık alan group), labelled "çizimden"?** Recommend **Evet**; alternative Toplama-ekle.
4. **Chips on the scanning screen (native N1) now or with the next rebuild?** Recommend **Sonra**; alternative Şimdi.
5. **Garden walkable in the villa walk now?** Recommend **Hayır** (P3-7 Q2 stays); alternative Evet.
6. **A glazed porch: terrace or entrance?** Recommend **Kullanıcı seçer** (one question when glazing ≥ 60 %); alternative Teras.

## 8. Self-critique

- **Chips split in two lists** (TS review list vs Swift scan list) can confuse: a user sees "Giriş" after the scan but not during it. Mitigated by the step list
  naming the area before the scan; weak if a user starts a normal session. A parity test guards the Swift mirror but not the UX.
- **A step defaulting the chip per session** assumes one area per session. A user who scans the entrance and then the living room in the same session gets the wrong
  default for room 2; the review row is the fix, one tap, but it is a trap. Alternative: only default the first room of a step session.
- **`openEdges` by polygon index** breaks when a vertex is inserted; it must follow `wallIds` (CV3-01a), not raw indices. Prefer wall ids in v1; I wrote indices
  to match the polygon API shape and it must be changed at architect review.
- **The scan-free creation route is unverified** (§2). If the capture route requires a scan and consent, S3 needs an API addition (a typed "drawn space" route), which
  grows the slice; the S3 test comes first for that reason.
- **Emsal rules for terrace/balcony areas are not quoted** on purpose; the table note says "mevzuata bakınız". An architect reviewer should supply the current text.
- **The exterior step is a placeholder**; it adds a disabled row only. Cheap, but promising it without a method is a product risk.
- Not checked: the DXF layer names for outdoor today (read `planCommon.ts` before S5), whether the shell skips ceilings for OUTDOOR kinds, and the exact P3-5
  resume behaviour for one-room sessions.

## 9. Verify-first list for the implementer

1. `POST /homes/capture/rooms` with a polygon-only body: consent, entitlement and `walls` requirements.
2. `homeShell.ts:829` outdoor ceilings; `planCommon.ts` layer table; `HomeMergeDialog.tsx` replace semantics.
3. P3-5 resume: adding a one-room session to an existing home.
4. Whether any code reads `roomType === 'OUTDOOR'` alone (grep found none beyond the 8 listed at §2; re-run before S2).

## Rev 2 (2026-11-16): architect review ("needs changes"); overrides the sections above
A GARDEN with kind OUTDOOR is NOT safe as-is: `envelopeBalconies.ts:114` would make it a balcony/cantilever/loggia, `homeShell.ts:692-745`
draws a 1.10 m parapet on every free edge, `envelopeFacade.ts:152,239,244` turns a door near it into a BALCONY_DOOR, `homeWalk.ts:108`
makes it walkable. Missed consumers: `envelopeLevels.ts:163`, `buildingExterior.ts:155,233`, `placementAlign.ts:303`, `roomMerge.ts:216`,
`layoutDraft.ts:232`, `buildings.service.ts:771,780`, `buildings.schedule.ts:121`, `buildings.facade.ts:93`, `AdminCategoriesPage.tsx:35`;
RoomType is shared with the catalogue (`Category.roomTypes`, `products.service.ts:158`, `candidate-query.service.ts:40`) and zones.
Required:
1. `isGardenSpace(s) = s.roomType === 'GARDEN'`; gardens excluded from `balconies()`, the facade's outdoor context, `addOutdoor`/parapets and
   walk surfaces; drawn as a ground plate at `groundY` (no slab edge, no parapet). An engine test per exclusion, and a facade test: a garden
   next to the front door gives no BALCONY_DOOR.
2. Garden elevation at the ground (`-floorAboveGround` relative to the GROUND level).
3. No `geometrySource`: `Room.source` (CONFIGURATOR_POLYGON = "çizimden") is exposed in the home view if not already.
4. New route `POST /homes/:id/spaces/drawn` (polygon, name, kind OUTDOOR, roomType TERRACE|GARDEN, levelId, placement) in one transaction
   via `rooms.create` with `withHome: false`, `intoLiveHome: true`: no quota unit, no scan consent (no scan data). The capture route is not used.
5. Open terrace edges as `RoomWall.open?: true` (survives split/merge with the wall id), strictly validated on PATCH; meaning "no physical guard
   observed"; an elevated TERRACE with open edges gets the note `korkuluk yok`.
6. Catalogue/AI map TERRACE and GARDEN to OUTDOOR before category filters and in `candidateSlotFor`; `AdminCategoriesPage` list updated;
   TERRACE/GARDEN rejected as zone `roomType`.
7. P3-4d merge refuses GARDEN with anything else.
8. `spaceChip`: OUTDOOR+TERRACE maps to `terrace`, not `balcony`.
9. Exactly one migration; drop the "ADD VALUE twice" test.
10. Plan: a garden does not set the plan extent or frame scale; building schedule gives gardens their own subtotal or excludes them (owner).
Optional taken: no disabled "Dış cephe" row until P3-1c gives it a method; step chip defaults only for the first room of a step session.

## Rev 3 (2026-11-16): owner correction — garden, terrace and exterior use ARKit, not RoomPlan or tape drawing
Owner: "Bahçe planda ARKit ile çıkartılacak denmişti; dış cephe, bahçe ve teras kısımları RoomPlan ile yapılmayacak denmişti" (decision of
2026-10-31, `P3-00-vision.md` "Decided", `P3-1c-exterior-probe.md` §1: the exterior uses ARKit world tracking without RoomPlan; corner taps
outline the garden, pool and car port). This replaces the tape-and-draw garden (S3) and the RoomPlan terrace with open edges (S4) above.
- **Entrance (Giriş/antre):** stays a RoomPlan room (chip `entrance`, decided 2026-10-31 for the glazed porch); RoomType ENTRANCE; counts in the
  indoor total (owner 2026-11-16).
- **Garden and terrace:** an ARKit corner-tap outline in the same session (the P3-1c probe method: taps on ground corners, heights from
  plane hits), stored as an OUTDOOR space with RoomType GARDEN or TERRACE and `Room.source` = a new ARKit source value. Gardens are outside
  the home total, their own row in plan/area table and building schedule (owner 2026-11-16); no walking on gardens yet (owner 2026-11-16);
  a garden is a yard piece and must not overlap the house outline.
- **Exterior facade:** ARKit facade/line taps per P3-1c.
- **Native and evidence:** the production ARKit capture step is native work (a dev-client rebuild, coordinated with the M9 window that owns
  the phone build), and its accuracy is unknown until the owner's P3-1c exterior walk is run. So the ARKit steps wait for that walk.
- **Buildable now, no native, no owner:** Rev 2 items 1-3 and 5-10 (garden/terrace exclusions from balcony/parapet/facade/walk logic,
  ground plate, ENTRANCE/TERRACE/GARDEN types in one migration, catalogue mapping, merge rule, area rows), and the API route of item 4 renamed
  `POST /homes/:id/spaces/outline` accepting an outline with `source: 'ARKIT'` (no scan consent beyond the capture consent the ARKit session
  already needs: decide with the privacy rule when the native step is built). The tape-drawn path is dropped.
