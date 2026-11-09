# P3-6 — Parametric stairs between levels

Status: spec rev 1, 2026-11-09. Branch `feature/p3-0-home-model`. Overview for P3-6, with full detail for **P3-6a**.

**Status (2026-11-10): P3-6a–h are implemented and committed** (6a `774eedce`; 6b `3ca1ed84`, `a41faa01`; 6c `8d771125`–`f1358550`; 6d `5b6b7e24`, `ee0d73bd`; 6e `fd6e3744`–`4d193f44`; 6f `04094cba`–`f2dc3d7f`; 6g `85ad572a`–`222f5874`; 6h see [P3-6h-stair-feedback.md](P3-6h-stair-feedback.md)). The part table in §2 below is the rev 1 plan: its P3-6d row ("HomeVoid") became the derived stairwell opening, and winders, spiral and helical types, railings, the regulation check and the live 3D preview came later (sections e–g). Not built: seeding a stair from the scan (LV-6) and the stair hall's floor elevation from the scan (LV-7). Open items: [P3-open-items.md](P3-open-items.md).

**Origin.**
- The owner, after E19 (2026-11-09): "merdivenler yapılacak mı?". The owner's priority call: proceed with the
  recommendation (stairs first, manual input; automatic measuring joins after LV-0b).
- P3-00 §4 item 4: "The stair is a parametric element, not a box": type (straight, L, U, winder, spiral, open);
  path, width, step count, riser and tread, landings; start and end spaces; the scan gives a first guess; the user
  corrects it from presets and handles; validation warns on implausible values.
- P3-0 §3: "Stairs: a STAIR connection with `params`", which also covers an open stair in a living room.

## 1. Today (verified 2026-11-09)
- `ConnectionKind` has `STAIR` (`packages/scene-schema/src/home.ts:24`). `ConnectionParamsSchema = z.strictObject({})`
  (`home.ts:36`) and `connectionShapeError` (`apps/api/src/homes/homes.rules.ts:30-32`) reject any STAIR `params`.
- Connections: `POST /homes/:id/connections` and `DELETE …/:connectionId` only; no PATCH. `params` is stored as JSON
  (`homes.service.ts:593-660`, ≤ 4 kB per P3-0).
- Capture: `homeDoors.ts:144-146` adds one STAIR connection (no params) from each `STAIR_HALL` space to a space on
  another level. The capture-layout PUT manages `source = CAPTURE` connections; `USER` rows are never touched.
- Dev data: one 2-level home (2026-10-31) has a `STAIR_HALL` space and a STAIR connection. The 8–9 November home
  has one level.
- Rendering: `homePlan` (P3-3a) skips links across levels; `homeDollhouse` (P3-3c) draws rooms only.
- Measured reference (owner's tape, 2026-11-08, outdoor side stair): 14 risers, total rise 280.5 cm (17–30 cm each),
  width 80 cm, total run 14.98 m with a 2.65 m bottom flat part and a 1.82 m longest flat part.
- LV track (kot/plan window): LV-0b decides whether stairs can be measured from the scan. RoomPlan reports stairs
  only as a box (`LV-00-plan.md:14-19, 83`).

## 2. Parts
| Part | Content |
|---|---|
| **P3-6a** | `StairParams` schema, API create/update with params, shared stair geometry (plan footprint, 3D treads, warnings) |
| P3-6b | Draw stairs in the home plan (lower level: flight + "yukarı" arrow; upper level: opening outline) and in the dollhouse |
| P3-6c | Add and edit a stair: presets, place on the plan (start point + direction), steppers; seed from a `STAIR_HALL` polygon; phone and web |
| P3-6d | Voids (stairwell, double height) on the upper level (`HomeVoid`, P3-0 §3) |
| later | Scan seed from LV-0b results; winder and spiral types |

## 3. P3-6a design
### A1 `StairParams` (`packages/scene-schema/src/home.ts`)
```ts
StairParams = {
  version: 1,
  type: 'STRAIGHT' | 'L' | 'U',            // winder/spiral later
  origin: [x, z],                           // home frame, metres: the centre of the bottom step's front edge
  direction: number,                        // radians about +Y; the walking direction of the first flight
  width: number,                            // 0.5–3.0 m, clear width
  riserCount: number,                       // int 2–40, total over all flights
  totalRise?: number,                       // metres; default = upper level elevation − lower level elevation
  treadDepth: number,                       // 0.15–0.50 m (going)
  turn?: 'LEFT' | 'RIGHT',                  // L and U only
  flightSplit?: number,                     // L and U: risers in the first flight (1 … riserCount − 1)
  landingDepth?: number,                    // L and U: 0.5–3.0 m, default = width
  bottomLanding?: number,                   // optional flat run before the first riser, 0–5 m (the owner's 2.65 m)
}
```
- `ConnectionParamsSchema` becomes a discriminated schema by connection kind: STAIR → `StairParams`; every other kind
  stays `{}`. Size ≤ 4 kB stays.
- The lower and upper spaces are the connection's `spaceAId` (lower) and `spaceBId` (upper). The API orders them by
  their floor height on write. A stair between two spaces on the same level is allowed only when their floor heights
  differ by at least 0.10 m (split level).

### A2 API
- `POST /homes/:id/connections` accepts STAIR `params` (validated with `StairParams`).
- New `PATCH /homes/:id/connections/:connectionId` `{ params?, baseUpdatedAt }` for STAIR only (409 on a stale
  `baseUpdatedAt`). A PATCH of a `source = CAPTURE` stair turns it into `USER`, so the capture layout never
  overwrites the user's stair.
- `totalRise`, when given, must be within 0.05 m of the level difference; when omitted it is derived on read.
- Errors: 422 `STAIR_PARAMS` with a field path.
- e2e: create with params, PATCH, CAPTURE → USER on PATCH, invalid params rejected, same-level rule, foreign home.

### A3 Shared geometry (`packages/scene-engine/src/stairs.ts`)
- `stairLayout(params, lowerY, upperY)` → flights (each: start, direction, risers, tread rectangles), landings
  (rectangles at their height), the plan footprint polygon, the arrow path, and the top edge. Home frame.
- `stairMesh(layout)` → `MeshData` for treads, risers and stringer sides (closed risers, no handrail in v1).
- `stairWarnings(params, rise)` → non-blocking codes with values:
  - `RISER_HIGH` (> 0.20 m), `RISER_LOW` (< 0.13 m), `TREAD_SHORT` (< 0.25 m), `BLONDEL` (2R + T outside
    0.60–0.66 m), `WIDTH_NARROW` (< 0.80 m), `HEADROOM` (when the stair's footprint lies under a space of the upper
    level whose floor would be below 2.0 m above the tread, using the upper level's room polygons; warning only).
  - Regulation values are added in the architecture phase (P3-00 §4); these are comfort guides.
- Vitest: a straight stair with the owner's numbers (14 risers, 2.805 m, width 0.80) gives 14 risers of 0.20 m; L
  and U layouts with left and right turns; landing heights; footprint area; warnings per code; degenerate input
  rejected by the schema.

### A4 Out of scope
- UI to add or edit stairs (P3-6c), drawing (P3-6b), voids (P3-6d), handrails, winders, spiral, scan seeding.

## 4. Tests
As in A2 and A3, plus: `homePlan` and `homeDollhouse` ignore STAIR params (no behaviour change until P3-6b), and the
P3-0 rule test is updated (params now accepted for STAIR, still rejected for others).

## 5. Rev 2 (building-architect review, Sonnet) — overrides §3–§4
- **R1 Uneven stairs (the owner's stair).** `StairParams` gains optional `steps: { rise, going, flatAfter? }[]`
  (1–40 entries; rise 0.05–0.40 m, going 0.15–0.60 m, flatAfter 0–10 m). Each entry is one riser, the going of the
  tread after it and an optional flat after that tread. When `steps` is present it overrides `riserCount`,
  `treadDepth` and `flightSplit`; `bottomLanding` still gives the first flat. The uniform fields stay as the preset
  generator. `steps` is for STRAIGHT in v1 (L/U later via `turnAfter`). Test with the owner's measured numbers (14
  risers 30·19·21·19·18·18·18·18·18·19·19·21.5·25·17 cm; goings and flats from the tape list; width 0.80) and expect
  `RISER_HIGH`, `RISER_UNEVEN`, `WIDTH_NARROW`.
- **R2 Definitions.** `origin` = centre of the first riser's face on the lower floor; `bottomLanding` extends
  backwards from it. Treads = risers − 1 (the last riser lands on the upper floor). `treadDepth` is the going
  (nosing to nosing). `direction` uses `rotateY` (`home.ts:59`): walking direction = rotateY([1, 0], direction), so
  0 rad walks toward +X.
- **R3 Headroom.** No `HEADROOM` warning until P3-6d voids exist; it then measures clear height from the nosing line to
  the underside of the upper slab only where the stair is under the slab (default slab 0.20 m).
- **R4 L/U geometry.** `flightGap` (U, 0–0.5 m, default 0.10); the landing sits at `flightSplit × rise`; the L landing
  is width × `landingDepth`, the U landing is (2·width + flightGap) × `landingDepth`. Also: `topLanding` (0–5 m),
  `nosing` (0–0.05 m), `openRisers` (bool), `wallSide` ('LEFT' | 'RIGHT' | 'BOTH' | 'NONE') for later handrails.
- **Warnings** are labelled comfort guides, not regulation. Add `RISER_UNEVEN` (max − min rise > 0.01 m within a
  flight) and `RISER_COUNT` (sum of rises differs from the floor-height difference by > 0.05 m). `BLONDEL` is
  evaluated per run (between flats). Future PAİY validation notes (stricter residential limits) go in a code comment,
  not in the warnings.
- **R5 Capture-layout PUT.** The PUT also loads `USER` STAIR rows; a desired STAIR whose unordered space pair already
  has a `USER` STAIR is skipped and reported `USER_EDITED`. e2e: PATCH a CAPTURE stair (→ USER), re-PUT the same
  layout → one row, still USER, params intact.
- **R6 Rules.** `connectionShapeError`'s STAIR branch validates with `StairParamsSchema`; other kinds keep `{}` via
  `connectionParamsSchemaFor(kind)` (grep consumers of `ConnectionParamsSchema` first). Errors: shape problems stay
  400 `CONNECTION_INVALID`; invalid stair params are 422 `STAIR_PARAMS` with the field path.
- **R7 Floor heights.** Floor height = `level.elevation + space.elevation`. `addConnection` / PATCH load both and
  order A (lower) / B (upper); same floor height (|Δ| < 0.10 m) is rejected for STAIR. `totalRise` is removed from
  the schema: the rise is always derived on read (the level difference), so it never goes stale.
- **R8 PATCH.** `PATCH /homes/:id/connections/:connectionId` with `UpdateConnectionDto { params?, spaceAId?, spaceBId?,
  baseUpdatedAt }`, STAIR only; `baseUpdatedAt` is the existing home lock (409 `HOME_CHANGED`). PATCH turns CAPTURE
  into USER. Update `CreateConnectionDto.params` docs and the Prisma comment.
- **R9 Engine.** `stairLayout` / `stairMesh` return the existing `MeshData`; `homePlan` and `homeDollhouse` keep
  ignoring STAIR links until P3-6b (a test asserts it).

## 6. Implementation split (rev 2)
| Part | Files | Notes |
|---|---|---|
| a1 | scene-schema `StairParamsSchema` + `connectionParamsSchemaFor`; API rules, service (add/PATCH, ordering, capture PUT skip), DTOs, controller, e2e, api-client | owns the schema |
| a2 | scene-engine `stairs.ts` + tests (layout, mesh, warnings) | codes against §3 A1 + §5 types; imports the schema once a1 lands |

---

# P3-6b — Draw stairs in the plan and the dollhouse (spec rev 1, 2026-11-09)

## b1. Today (verified)
- P3-6a (774eedce): `StairParams`, STAIR params on connections (lower space = A, upper = B), `stairLayout`,
  `stairMesh`, `stairWarnings` in scene-engine (`stairs.ts`). Rise ≤ 0.10 m gives an empty layout + `RISE_INVALID`.
- `homePlan` (P3-3a) takes connections without `kind`/`params` and skips cross-level links. `homeDollhouse` (P3-3c)
  draws rooms only. Clients: mobile `HomeFloorPlan.tsx` + My Rooms thumbnail; web `HomePlanSvg.tsx`, `HomePlanThumb`,
  `HomeDollhouse.tsx`, embed view.
- The home detail response already returns `kind`, `params` and `source` for each connection.

## b2. Design
### B1 Engine
- `HomePlanConnection` / dollhouse input gain optional `kind` and `params` (structural, as the response).
- New `homeStairs(input)` in `stairs.ts` (or `homeStairs.ts`): for each STAIR connection with valid params whose two
  spaces are drawable (same rules as the dollhouse), `{ connectionId, lowerLevelId, upperLevelId, lowerY, upperY,
  layout, warnings }`. Stairs without params, or with an invalid rise, are listed with `layout: null` (so a client can
  show "ölçü yok" later) and never throw.
- `homePlan(input, levelId)` gains `stairs[]` for that level:
  - on the **lower** level: `{ role: 'up', footprint, treadLines (each tread's front edge), arrow, breakLine }` — the
    flight is drawn up to a break line at about 1.2 m above the lower floor (ISO 128 / common plan convention); tread
    lines beyond the break are dashed;
  - on the **upper** level: `{ role: 'down', footprint, arrow reversed }` drawn dashed (the opening seen from above);
  - stairs whose layout is null are omitted from `stairs[]`.
  - `bounds` include stair footprints on that level.
- `homeDollhouse(input)` gains `stairs[]` with `{ connectionId, lowerLevelId, mesh: stairMesh(layout) }` in the home
  frame (no extra transform). A stair is shown when its lower level is shown.
- Vitest: lower/upper roles, break position, bounds, invalid params skipped, dollhouse mesh present and finite.

### B2 Mobile plan (`HomeFloorPlan.tsx`)
- Draw `plan.stairs`: footprint outline, tread lines (solid up to the break, dashed after), a zig-zag break line,
  the arrow with "Yukarı" / "Aşağı" text at its tail; upper-level footprint dashed. Stairs are not tap targets yet
  (P3-6c). The accessibility label adds ", {k} merdiven" when k > 0. Thumbnails stay outlines-only.

### B3 Web plan and dollhouse
- `HomePlanSvg.tsx`: the same drawing as mobile. The room list does not list stairs (P3-6c adds them).
- `HomeDollhouse.tsx`: render `stairs[]` meshes (one material, slightly darker than walls), memoised and disposed with
  the rooms; included in framing bounds; not clickable yet.

### B4 Out of scope
Adding or editing stairs (P3-6c), voids (P3-6d), handrails.

## b3. Parts
| Part | Content |
|---|---|
| b1 | engine (B1) + tests |
| b2 | mobile plan (B2) + Jest |
| b3 | web plan + dollhouse (B3) + Vitest |

## b4. Check
Seed one STAIR with params on the owner's dev 2-level home (2026-10-31, `STAIR_HALL`) through the API (PATCH), then
look at the plan (both levels) and the dollhouse on web and phone (E20).

## b5. Rev 2 (building-architect review, Sonnet) — overrides b1–b4
- **R1 Break line.** Per flight, the break sits at the front of the first tread with `y − lowerY ≥ 1.20`, across the
  width. If 1.20 m falls on a landing or flat, the break is at that landing's front edge; a stair entirely below
  1.20 m has no break. Treads after the break are dashed (so most of an L/U second flight is dashed). Tests: straight,
  L, stair under 1.2 m.
- **R2** `stairMesh(layout, params)` (width, openRisers).
- **R3 Heights.** lowerY = level(A).elevation + A.elevation, upperY likewise for B. `layout: null` when a level or
  space is missing, B is null, elevations are non-finite, the empty layout comes back (`flights.length === 0`), or the
  two spaces are on the same level.
- **R4 Drawable.** Plan: both spaces placed on known levels with finite elevations. Dollhouse: `isDollhouseDrawable`.
- **R5 Links.** `HomePlanConnection` gains `kind` and `params`; the link loop skips `kind === 'STAIR'`. Params are
  parsed inside the engine with `StairParamsSchema.safeParse`; invalid → `layout: null`, never throws. Tests for
  malformed params.
- **R6 Upper level.** Footprint outline dashed, `topEdge` solid, arrow reversed from the top edge down with the
  "Aşağı" label at its tail. Levels strictly between lower and upper draw nothing. `bounds` / `extent` include stair
  footprints on that level; strip merging still works (test).
- **R7 Dollhouse.** Shown when its lower level is shown; `homeDollhouse.bounds` include stair meshes; geometry disposed
  with the rooms.
- **R8 Labels.** "Yukarı" / "Aşağı" (EN "Up" / "Down") from i18n, same size on web and mobile; the mobile plan label
  counts stairs on that level; dashed strokes keep a minimum width at phone size. Stairs from params are a design
  representation, not a survey, until the scan seeds them (a comment in `homeStairs`).

---

# P3-6c — Add and edit a stair (spec rev 1, 2026-11-09)

## c1. Today (verified)
- API: `POST /homes/:id/connections` (STAIR with params, lower/upper ordered, 422 `STAIR_PARAMS` with a path,
  `STAIR_FLOOR_HEIGHT`), `PATCH /homes/:id/connections/:connectionId` (params / spaces, CAPTURE → USER, home lock 409),
  `DELETE …/:connectionId` (P3-6a).
- Engine: `stairLayout`, `stairWarnings`, `homeStairs`, plan `stairs[]` (P3-6a/b). No helper creates default params
  or places a stair inside a space.
- Clients draw stairs but cannot add or edit them. Capture STAIR rows (from `STAIR_HALL`) have no params, so they
  are not drawn.
- The owner's measured outdoor stair (14 uneven risers) needs per-step input; outdoor spaces arrive with P3-9, so
  steps mode is exercised on indoor stairs until then.

## c2. Design
### C1 Engine helpers (`scene-engine/src/stairDefaults.ts`)
- `defaultStairParams(type, rise)` → params with `riserCount = round(rise / 0.175)` (min 2), `treadDepth 0.27`,
  `width 0.90`, L/U: `flightSplit = round(n/2)`, `landingDepth = width`, `turn 'LEFT'`, `flightGap 0.10`.
- `fitStair(params, space, levelY)` → `{ origin, direction }` placing the stair inside the space's home-frame polygon:
  along the longer axis of its minimum-area bounding rectangle, starting 0.10 m from one short side, centred
  laterally (U: both flights centred). Returns `fits: boolean` (footprint inside the polygon with 0.02 m tolerance) so
  the UI can warn "Merdiven bu alana sığmıyor".
- `nudgeStair(params, dx, dz)`, `rotateStair(params, quarterTurns)` (about the footprint centre), `flipTurn(params)`.
- Vitest: defaults for 2.8 m and 4.2 m rises; fit in a 3 × 1.64 m hall (U fits, straight does not); rotate keeps the
  footprint centre; nudge; flip.

### C2 Where it appears
- **Home screen (mobile) / home page (web):** a "Merdivenler" card under the plan, shown when the home has two or more
  levels or any STAIR connection. Rows: "{lower room} → {upper room}", type, "{n} basamak · {w} cm", warnings count;
  a STAIR without params shows "Ölçüler girilmedi" with the action "Ölçüleri gir". A button "Merdiven ekle".
- Tapping a stair on the plan is still not a target (the card is the entry point; plan selection is later).

### C3 Stair editor (mobile sheet `StairEditor.tsx`; web side panel `StairEditorPanel.tsx`)
- **Spaces:** "Alt kat alanı" and "Üst kat alanı" pickers (rooms grouped by level; defaults: the `STAIR_HALL` or the
  space of the existing connection, and the room on the next level that the capture linked). Same-floor-height pairs
  are disabled with the reason.
- **Type:** Düz / L / U segmented. Changing the type re-runs `defaultStairParams` keeping width and riser count, then
  `fitStair` in the lower space.
- **Measurements:** steppers for width (5 cm), riser count (1), tread depth (1 cm), L/U turn (Sol/Sağ), flight split,
  landing depth; read-only "Rıht yüksekliği: {r} cm" from the rise. **"Basamakları tek tek gir"** (STRAIGHT only):
  a list of rows (rise cm, going cm, optional flat after) with add/remove, prefilled from the uniform values; the
  sum of rises vs the level difference is shown.
- **Placement:** the lower-level plan inside the sheet (pinned, as P3-2l) with the stair preview drawn by
  `planStairsFor`; buttons "Alana sığdır", ← → ↑ ↓ (10 cm), "90° döndür", "Yönü çevir" (L/U turn); a tap on the plan
  moves the stair's centre there. "Merdiven bu alana sığmıyor" when `fits` is false (warning, not blocking).
- **Warnings:** live `stairWarnings` as a list with plain Turkish texts (comfort guides, not regulation).
- **Save:** POST for a new stair, PATCH for an existing one (sends `baseUpdatedAt`; 409 reloads and keeps the draft;
  422 shows the field). "Merdiveni sil" with a confirm (DELETE). Undo is the sheet's Cancel (nothing saved until
  Save). Save is inactive until something changes.
- **Accessibility:** steppers with labels and values, the warnings list announced on change, 44 pt targets; on web
  the panel is keyboard reachable and Escape closes it (unsaved changes confirm).

### C4 Out of scope
Voids (P3-6d), handrails, winders, outdoor stairs (P3-9), scan seeding (LV).

## c3. Parts
| Part | Content |
|---|---|
| c1 | engine helpers + tests |
| c2 | mobile card + StairEditor + Jest |
| c3 | web card + StairEditorPanel + Vitest |

## c4. Phone test (E21)
On "Evim": open the stair from the card, switch U → L → U, change the riser count, nudge and rotate, save; the plan
and the dollhouse follow. Add a second stair between two other rooms, then delete it.

## c5. Rev 2 (architect review, Sonnet) — overrides c1–c4
- **R1/R2/R3 Engine.** New `minAreaRect(polygon)` (rotating-edge method). The space polygon is its room polygon
  through `spaceToHome`. Fitting works on the footprint, not the origin: lay out at origin [0,0] / direction 0, take
  the footprint's oriented bounds, rotate to the rectangle's long axis, translate the footprint centre to the rectangle
  centre (0.10 m inset from one short side), return `{ origin, direction, fits }`. Signature
  `fitStair(params, polygon, lowerY, upperY)`. `fits`: every footprint vertex and edge midpoint inside (or within
  0.02 m of) the polygon. `rotateStair` rotates about the footprint centre; `nudgeStair` moves `origin`; `flipTurn`
  keeps the footprint centre. Quarter turns are π/2. Tests: U centred in the 3 × 1.64 m hall; a straight stair with
  explicit numbers that does not fit; rotate/flip keep the centre; concave polygon.
- **R4 Defaults.** `riserCount` clamped 2–40; L/U `flightSplit` within 1…n−1; STRAIGHT defaults carry no L/U fields;
  switching to L/U drops `steps`.
- **Shared editor state.** `scene-engine/src/stairEditor.ts`: a pure reducer (draft params, spaces, dirty check vs the
  stored row, set type, steppers with schema clamps, steps rows add/remove/edit, fit/nudge/rotate/flip, validation via
  `StairParamsSchema`, warnings via `stairWarnings`, upper-space check: warn when the top edge is outside the upper
  space polygon). Mobile and web both use it.
- **R5 API.** Client wrappers `addStair`, `updateStair`, `deleteStair` in mobile `homeCapture.api.ts` (generated client)
  and web `homes.api.ts`. Error mapping: 422 `STAIR_PARAMS` (field path), 422 `STAIR_FLOOR_HEIGHT`, 400
  `CONNECTION_INVALID`, 404 (deleted elsewhere → close the editor and reload), 409 HOME_CHANGED (reload, keep the
  draft). DELETE takes the home lock but no `baseUpdatedAt`; last write wins. A second stair between the same pair is
  allowed with a warning. The home detail is refetched after every write.
- **R6 Mobile.** `HomeFloorPlan` gains a controlled `levelId?`, `onPlanPress?(point)` and draws a draft by receiving a
  memoised `home` copy whose STAIR connection is replaced. The editor shows the lower level with an "Üst kat" toggle
  that shows the upper level with the opening. Steppers only (no keyboard), so the pinned plan stays visible.
  `onMultiTouch` scroll lock and 44 pt targets kept.
- **R7 Web.** `HomePlanSvg` gains `onPlanPoint` (inverse SVG transform) and the same draft override. The editor panel
  reuses the page's dialog pattern with its own focus trap and Escape (confirm when dirty).
- **R8 Cases.** "Merdiven ekle" disabled with a reason when fewer than two levels have placed rooms. Pickers exclude
  unplaced and invalid spaces (with a note). Non-adjacent levels are allowed (comfort warnings apply). At 40 risers
  with a riser above 0.25 m: error "Bu yükseklik için basamak sayısı yetmiyor". Steps mode: collapsed list, max 40 rows,
  per-row schema limits, last row's going optional, sum vs level difference shown. A STAIR without params: "Ölçüleri
  gir" opens with defaults + auto fit. The card order is stable after a PATCH reorders A/B.
- **R9 i18n/a11y.** Keys under `homes.stairs.*` in TR and EN, warning texts per `StairWarningCode`. Type control is a
  radio group; steppers expose increment/decrement actions; the warning list is a polite live region; arrow buttons
  give the keyboard/screen-reader path for placement.
- **Parts (rev 2).** c1 engine (minAreaRect, defaults, fit, nudge/rotate/flip, stairEditor reducer); c2a mobile
  (API wrappers, card, editor without plan: spaces, type, steppers, warnings, save/delete); c2b mobile (plan preview,
  tap, fit/nudge/rotate/flip, upper toggle, steps mode); c3 web (all of it).

---

# P3-6d — Stairwell opening in the upper floor (spec rev 1, 2026-11-09)

**Origin.** E20 (owner, 2026-11-09): "floordan grounda açıklık görünmüyor" — the dollhouse shows the upper floor
slab solid over the stair. Rev 2 R3 kept `HEADROOM` off until the opening exists.

## d1. Today (verified)
- The upper-level plan draws the stair footprint dashed with a solid top edge (P3-6b); nothing cuts the upper floor.
- `homeDollhouse` extrudes each room with `extrudeRoom`; floors are triangulated by `triangulate` (ear clipping,
  simple polygons only, `extrude.ts:201`). There is no polygon boolean or hole support in scene-engine.
- P3-0 §3 planned a `HomeVoid` table for double-height spaces; not built.

## d2. Design
### D1 Derived stairwell (no new table)
- `stairwellOpening(layout, params, upperY, slab = 0.20)` → polygons (home frame) on the upper floor: the plan area
  of every tread, landing and top landing whose walking surface lies less than `2.00 m` below the underside of the
  upper slab (`upperY − slab − treadY < 2.0`), merged per flight into rectangles in the flight frame, plus the top
  landing. A stair entirely under 2.0 m clearance gives its whole footprint. Nothing is stored; it is recomputed from
  params, so editing the stair moves the opening.
- `HEADROOM` warning returns: for each tread outside the opening, clear height = `upperY − slab − treadY`; warn when
  < 2.0 m (it can only happen if a user shrinks the opening later; with the derived opening it is a consistency check).
  Value = the smallest clearance.

### D2 Floors with openings (`extrudeRoom` input or a post-step in `homeDollhouse`)
- For each upper-level room whose polygon intersects a stairwell opening: the floor (top, bottom, side bands) is built
  from `room polygon − opening`. Implementation: polygon minus a convex polygon as the union of disjoint
  `polygon ∩ convex region` pieces (Sutherland–Hodgman), each triangulated with the existing `triangulate`; the
  opening's own edges get a slab-thickness side band (the cut edge seen from below).
- Walls are not cut. Rooms not touched by an opening keep the current meshes (no change, same test output).

### D3 Plan
- Upper level: draw the opening outline (solid, thin) in place of the dashed full footprint; keep the dashed parts of
  the footprint outside the opening (the stair under the slab) and the "Aşağı" arrow. Lower level: unchanged.

### D4 Out of scope
Double-height spaces and galleries (`HomeVoid`), railings around the opening (with handrails), user-edited openings.

## d3. Parts
| Part | Content |
|---|---|
| d1 | engine: `stairwellOpening`, HEADROOM, polygon-minus-convex helper, dollhouse floor cut, plan opening, tests |
| d2 | web + mobile drawing of the opening outline; dollhouse uses the cut floors (web renders meshes as given) |

## d4. Phone test (E22)
"Evim": in 3B with both levels shown, the upper floor has a hole over the stair; looking down through it shows the
flight. The upper plan shows the opening outline. Editing the stair moves the hole.

## d5. Rev 2 (building-architect review, Sonnet) — overrides d1–d4
- **R1 Opening.** Treads and MID landings with y < upperY only; the TOP landing is floor (it sits at upperY) and is
  never cut. The last tread (inside the slab) is cut.
- **R2 Thickness.** One exported `STAIRWELL_SLAB = 0.20` for clearance (slab + screed, conservative); the drawn cut
  edge uses the existing slab `WALL_THICKNESS` (0.10) like `floorEdge`. Documented together.
- **R3 Clearance.** `STAIRWELL_HEADROOM = 2.10` (parameter, not a literal), measured vertically from the nosing line;
  the opening edge is the leading edge of the first tread below the limit, plus 0.05 m along the walking direction; no
  lateral margin; snap to room walls within 0.02 m.
- **R4** Each upper room uses its own floor y (level + space elevation).
- **R5 Warnings.** `HEADROOM` (per tread) only applies to a future user override. New non-blocking checks:
  `STAIRWELL_UNDER_WALL` when the opening overlaps an upper wall body or structure ("statik mühendis görüşü gerekir",
  never auto-changed), and none when no upper floor is above.
- **R6 Geometry library.** Room polygons and L/U openings are concave, so Sutherland–Hodgman is not enough. Add to
  `@keyif/scene-engine`: `polygon-clipping` 0.15.7 (MIT) for difference/intersection and `earcut` 3.x (ISC, already
  in the tree via three) for triangulation with holes, both bundled into dist (`noExternal`). Transitives:
  `splaytree` 3.2.3 (MIT), `robust-predicates` 3.0.3 (Unlicense, public domain). Licences recorded here; all permissive
  (no GPL/AGPL). Added 2026-11-10: versions, copyright lines and licence texts are recorded in
  `apps/web/THIRD_PARTY.md` (earcut 3.0.2 is also pulled in by `@cesium/engine`, not by three; the 3.2.3 copy comes from
  `maplibre-gl`).
- **R7** Openings are home frame; convert with `homeToSpace` per room before clipping. Rooms not touched are
  byte-identical.
- **R8 Parts.** Cut `floor`, `floorBottom` (plane meshes, UVs = x/z stay continuous), `raisedTops` and
  `raisedRisers` where intersected. Clip the opening to the room polygon first, so `floorBands` / corner floor pieces
  under walls are untouched; if the opening crosses a wall body, warn (R5) and do not cut under the wall. New
  `floorHoleSides` strip (y 0 → −WALL_THICKNESS, normals into the hole).
- **R9** Post-step in `homeDollhouse` after `extrudeRoom`; web `buildGeos` renders `floorHoleSides`; check that stair
  writes bump `home.updatedAt` (memo key).
- **R10 Plan.** Plan stair records gain `stairwell: Vec2[][]` (home frame). Upper level: opening outline solid thin,
  treads inside it solid light with the "Aşağı" arrow, stair parts outside it dashed.
- **R11 Tests.** L and U stairs, concave room, opening touching a wall, fully inside (hole), rotated room, stair across
  two rooms, raised area under the opening, zero-area result, untouched rooms identical.

---

# P3-6e — Winders, the well, railings (spec rev 1, 2026-11-09)

**Origin.**
- Owner (E20, 2026-11-09): "korkuluk göremedim".
- Owner via the M9 window (2026-11-09): "merdivenim hem spiral hem korkuluklu; merdiven arası açıklık oluşturup oraya
  kolon koyabilmeli ya da o arayı doldurabilmeliyiz".
- M9's research note (`renoda-m9` worktree, `docs/tasks/mobile/P3-stairs-research-2026-11-09.md`, feature/m9-1a-detector)
  observed the owner's stair in the Yeşiltepe video:
  - a U stair with **winders** around a **closed core**: a low curved boarded wall with a handrail on top;
  - turned balusters and newel posts with ball finials at the start and at the turns;
  - a wall handrail on brackets;
  - the upper stairwell guarded by the same balustrade.
- The note also summarises the Turkish rules (Planlı Alanlar İmar Yönetmeliği Md. 31/38) and prior art: Chief Architect
  auto stairwell and railings, Revit computed riser/tread.

**What "spiral" means here.** The owner's stair turns with winders. A true spiral (central pole) and a helical stair
(open well) are new types, deferred to **P3-6f**.

## e1. Today (verified)
- `StairParams` (P3-6a) supports:
  - STRAIGHT, L and U;
  - flat landings only;
  - `flightGap` (the well width for U);
  - `wallSide` (stored, unused).
- Nothing yet:
  - no winders;
  - no railing or newel geometry;
  - no well modes;
  - no regulation check (warnings are comfort guides).
- Stairwell opening (P3-6d) is derived from the stair. It has no guard.

## e2. Design
### E1 Winders (L and U)
- `landing: { kind: 'LANDING' | 'WINDERS', winderCount?: 2–4 per quarter turn }`, default `LANDING` (current
  behaviour).
- Winders replace a quarter-turn landing with pie-shaped treads that pivot on the inner corner. For U, two quarters
  form the turn and the well sits between them.
- The rise continues through the winders, so a riser sits on each winder.
- Geometry per winder: the polygon between two rays from the pivot, clipped to the landing square. Its walking-line
  going is measured on the line 0.5 × width from the inner edge.
- Warnings:
  - `WINDER_NARROW` when the narrow end is under 0.10 m;
  - `WINDER_GOING` when the walking-line going is under 0.27 m.

### E2 The well (U only; `flightGap` > 0)
- `well: { mode: 'OPEN' | 'COLUMN' | 'INFILL', column?: { shape: 'SQUARE' | 'ROUND', size: 0.10–0.40 },
  infill?: { kind: 'LOW_WALL' | 'FULL', height: 0.3–1.2 (LOW_WALL), handrailOnTop: boolean } }`, default `OPEN`.
- **COLUMN:** a column centred in the well over the full stair height, from the lower floor to the upper slab.
- **INFILL LOW_WALL:** a wall in the well footprint. Its top follows the nosing line plus `height`, stepping with the
  flights and the landing or winders. It is the owner's boarded core. With `handrailOnTop`, a handrail sits on its top.
- **INFILL FULL:** the well filled from floor to the upper slab. The stairwell opening then excludes the well.
- The plan draws the column or infill in the well. The dollhouse draws them as meshes.

### E3 Railings
- `railings: { inner: Railing, outer: Railing, wallHandrail: 'NONE' | 'LEFT' | 'RIGHT' | 'BOTH', newel: { at: 'NONE' | 'START' | 'TURNS' |
  'START_TURNS', finial: 'FLAT' | 'BALL' } }`.
- `Railing = { kind: 'NONE' | 'BALUSTER' | 'GLASS' | 'BAR', height: 0.85–1.20, spacing: 0.08–0.15 }`.
- `inner` / `outer` are relative to the turn. For STRAIGHT they are left and right; `wallSide` decides which side
  is against a wall and gets no railing by default.
- **Path:**
  - Along the open edge of each flight, offset 0.03 m inward.
  - The height is measured vertically from the nosing line.
  - The handrail follows the pitch and bends level over landings.
  - Balusters are spaced at most `spacing`, one per tread minimum.
  - Newels are placed per `newel.at`.
- **Upper stairwell guard:** a balustrade of height ≥ 1.10 m along the stairwell opening's edges that are not the
  stair's top edge and not along a wall (`stairwellGuard: boolean`, default true).
- Meshes are simple primitives:
  - balusters are boxes or cylinders with ~8 segments;
  - the handrail is a swept rectangle;
  - glass is a thin panel;
  - newels are boxes with a sphere finial.
- The plan shows the railings as a thin line along the edge.

### E4 Regulation check (optional)
- `stairCompliance(params, rise, context)` → TR items:
  - riser ≤ 0.16 (≤ 0.18 with a lift; the user's `hasLift` toggle);
  - going ≥ 0.27;
  - 2a+b 0.60–0.64;
  - width ≥ 1.00 in a dwelling;
  - winder ends;
  - railings ≥ 1.10 at the stairwell and landing edges;
  - gaps ≤ 0.10.
- Shown as a separate "Yönetmelik" section in the editor, with "uyumlu / uyumsuz / bilinmiyor" per item and a note
  that it is a guide and the text must be verified (P3-00 §4).
- Comfort warnings stay as they are.

### E5 Editor
- **Merdiven:** Sahanlık / Balansman, with the winder count.
- **Göz (U):** Açık / Kolon / Dolu (alçak duvar + küpeşte or tam), with sizes.
- **Korkuluk:**
  - per side: type, height and spacing;
  - duvar küpeştesi;
  - babalar and topuz;
  - "Üst kat boşluğunda korkuluk".
- **Yönetmelik:** the toggle and the list.
- All steppers, no keyboard, as in P3-6c, on web and mobile.

### E6 Out of scope
- Spiral and helical stairs (P3-6f).
- Materials and colours from the catalogue (railing products later, with the catalogue).
- Curved strings.
- Stepped skirting (noted for later).

## e3. Parts
| Part | Content |
|---|---|
| e1 | schema (landing, well, railings, hasLift) + API e2e for the new fields |
| e2 | engine: winders layout, well column/infill geometry, stairwell opening update, warnings + compliance |
| e3 | engine: railing paths and meshes, stairwell guard; plan lines |
| e4 | web + mobile editor sections, dollhouse rendering, plan drawing |

## e4. Phone test (E23)
On "Evim":
1. Switch the U stair to winders with an infilled low wall and a handrail on top, turned balusters on the outside and
   newels with ball finials. Check the 3D view and the plan.
2. Switch the well to a column, then to open.
3. Check that the upper stairwell has a 1.10 m guard.
4. Open "Yönetmelik": the owner's 20 cm risers show as non-compliant.

## e5. Rev 2 (building-architect review, Sonnet) — overrides e1–e4
- **R1 Winders (v1).**
  - Riser accounting: `n1 + winders + n2 = riserCount`.
  - `flightSplit` counts the risers before the first winder.
  - `winderCount` is per quarter turn (2–4). U has two quarters.
  - Pivot:
    - L: the true inner corner, with a core of radius `innerRadius` (0.10–0.40 m, default 0.15) left out of the
      wedges, so the narrow end is never zero (implemented in efd20444; the earlier "offset pivot" wording gave
      zero-width winders).
    - U: the well centre with radius `flightGap / 2`. For winders `flightGap` ≥ 0.20.
  - Angles: equal angles per quarter in v1.
  - Balanced winders (balansman, where the adjacent flight treads are skewed so the walking-line going stays even) are a
    follow-up and noted in the code.
  - The walking line is 0.5 × width from the inner edge. It is used for the comfort warnings and stated as the
    measurement point.
- **R2 Railing heights by role.**
  - `flight` (along flights): 0.90–1.30, default 0.90.
  - `edge` (landing, well and stairwell guard): 1.10–1.30, default 1.10.
  - Compliance: a landing, well or stairwell edge under 1.10 is "uyumsuz". Flight rail heights are "bilinmiyor"
    (verify PAİY 38) unless the text is confirmed.
- **R3 Compliance labels.**
  - These items are "bilinmiyor / metinden doğrula", each with its measurement point:
    - winder thresholds;
    - wall handrail (Md. 30 is a ramp rule);
    - BAR and GLASS gaps.
  - Baluster gap = spacing − baluster width.
  - "Uyumsuz" is always a note, never an error (as-built).
- **R4 Compatibility.** Params get `version: 2` (`version: 1 | 2`; v1 is read as v2 with defaults).
  - `createStairEditorState` must not silently replace params it cannot parse. It shows "Bu merdiven yeni bir sürümde
    düzenlenmiş; güncelleyin" and opens read-only.
  - Test: an old reader with v2 params does not overwrite them.
- **R5 Size.**
  - The reducer rounds lengths to mm.
  - A worst-case test (40 steps plus every field) must stay under 4096 B. If it is tight, raise the limit to 6144 in the
    rules and the DTO note.
- **R6** `hasLift` is not stored. It lives in the editor's compliance context (a toggle in the Yönetmelik section).
- **R7 superRefine.**
  - Winders only for L/U.
  - `well` only for U with `flightGap` > 0.
  - Column size < `flightGap`.
  - Infill height range by kind.
  - Railing heights by role.
  - The well default is OPEN.
- **R8 Stairwell.**
  - Winder polygons join the opening union.
  - The U gap fill follows the well mode:
    - OPEN / COLUMN: the gap is in the opening;
    - INFILL FULL: the gap is excluded;
    - INFILL LOW_WALL: the gap is in the opening (the wall stands in it).
- **R9 Engine files.** `stairWinders.ts`, `stairWell.ts`, `stairRailings.ts`, `stairCompliance.ts`. The UI sections
  (Merdiven/Göz/Korkuluk/Yönetmelik) are separate components on web and mobile.
- **R10** A "statik mühendis görüşü" note for INFILL FULL and for a COLUMN (both reach the upper slab). A LOW_WALL
  infill stands below the slab and gets no note (decided 2026-11-09).
- **Parts (rev 2):**

| Part | Content |
|---|---|
| e1 | schema v2 + superRefine + tolerant read + size test + API e2e |
| e2a | winders layout (L, U) + warnings + stairwell union |
| e2b | well column / infill geometry + opening rule by mode |
| e3a | railing paths and meshes (flights, landings, newels, wall handrail) |
| e3b | stairwell guard + plan lines |
| e3c | `stairCompliance` |
| e4a | web editor sections + dollhouse rendering |
| e4b | mobile editor sections + plan |

---

# P3-6f — Spiral and helical stairs (spec rev 1, 2026-11-09)

**Origin.**
- The owner (via the M9 window, 2026-11-09) asked for spiral stairs: "merdivenim hem spiral hem korkuluklu".
- The owner's own stair is a U with winders, handled by P3-6e. True spiral (central pole) and helical (open well) stairs are
  common in duplexes and on roof terraces.
- Inputs come from M9's research note §3. The US/DIN spiral guidance there is secondary; no Turkish spiral rule was found.

## f1. Design
### F1 Schema (`StairParams` v2, additive)
- `type` gains `SPIRAL` and `HELICAL`.
- New `radial: { centre: [x, z]; outerRadius 0.6–1.5; innerRadius (HELICAL 0.15–1.0; SPIRAL = poleRadius 0.04–0.15);
  totalAngle 180–450°; startAngle; rotation 'CW' | 'CCW' }`.
- For radial types, `origin` and `direction` are not used. `riserCount` and the rise work as for other types.
- `width`, `treadDepth`, `turn`, `flightSplit`, `landing`, `well` and `steps` are not allowed with SPIRAL or HELICAL
  (superRefine).
- `railings`, `nosing` and `openRisers` stay.
- An optional `topLanding` sector covers 60–120° at the top floor height.

### F2 Geometry (`stairRadial.ts`)
- Treads are wedges between angles `startAngle + i·Δ` (Δ = totalAngle / riserCount), from `innerRadius` to
  `outerRadius`, at y = lowerY + i·rise.
- The walking line is at 0.5 m from the inner edge (or the mid radius when narrower). `walkingGoing` and `narrowEnd`
  reuse the winder fields, so the comfort and compliance items work.
- SPIRAL has a central pole mesh from lowerY to upperY. HELICAL has an inner stringer that follows the helix.
- The footprint is a disc (SPIRAL) or an annulus (HELICAL), sampled every 7.5°.
- The plan arrow follows the walking-line arc. The break is the radial line at 1.2 m above the lower floor.
- **Stairwell:** a disc or annulus sector under the headroom rule. Spiral stairs usually take a full circular opening.
- **Railings:** an outer helical rail at the flight height, with balusters per tread (one or two). SPIRAL has no inner
  rail. HELICAL gets an inner rail when `railings.inner` is set. The stairwell guard is unchanged.
- **Warnings:** `SPIRAL_DIAMETER` when the outer diameter is under 1.40 m (comfort guide only; DIN 18065 is secondary)
  and `SPIRAL_HEADROOM` when one full turn has less than 2.10 m clearance. Compliance items for these are
  "bilinmiyor".

### F3 Editor
- Type adds "Spiral" and "Helezon".
- **Radial section:** outer diameter, inner/pole size, total angle (90° steps plus ±15°), start angle (rotate 15°),
  CW/CCW, and the top landing switch.
- **Placement:** a plan tap moves the centre, and "Alana sığdır" centres the disc in the lower space. Nudge works as
  today; rotate changes `startAngle`.
- Switching between radial and linear types re-defaults the stair and keeps the railings, like `carryV2`.

### F4 Out of scope
- Curved flights that are not circular (elliptic).
- Spiral handrail products from the catalogue.

## f2. Parts
| Part | Content |
|---|---|
| f1 | schema + superRefine + API e2e + reducer actions |
| f2 | radial layout, mesh, stairwell, plan, warnings, compliance |
| f3 | railings for radial types |
| f4 | web and mobile editor sections |

## f3. Phone test (E24)
1. Add a spiral stair (1.60 m diameter, 13 risers, 360°) between two rooms on "Evim".
2. Check the plan and the 3D view: pole, wedges and the round opening upstairs.
3. Switch to helezon with an open centre.

## f4. Rev 2 (building-architect review, Sonnet) — overrides f1–f3
- **R1 Headroom.**
  - The in-flat comfort value is 2.10 m. The escape-stair 2.50 m (BYKHY 43(5)) is a "bilinmiyor / metinden doğrula"
    compliance item.
  - Headroom is tread to tread one turn up: `H·360/totalAngle − treadThickness`. It only matters above 360°.
- **R2 Walking line.**
  - It sits at mid-width when the walkway is ≤ 1.0 m, otherwise 0.40 m from the inner edge (DIN 18065, verify).
  - For SPIRAL it is measured from the pole surface.
- **R3** Add a `SPIRAL_WIDTH` warning when the clear walkway is under 0.60 m. The 1.40 m diameter stays a comfort note.
- **R4 Spiral codes.**
  - Radial stairs use `SPIRAL_GOING` and `SPIRAL_NARROW` instead of `TREAD_SHORT` / `WINDER_*`.
  - Compliance GOING_MIN, BLONDEL and WINDER_* are "bilinmiyor" for radial types. RISER_MAX stays a real check.
- **R5 Angles.**
  - `totalAngle` runs from the first riser to the arrival edge, with Δ = total / riserCount.
  - The top edge is the radial line at start + total.
  - The "topLanding sector" is dropped, because the existing `topLanding` field means metres. The upper floor is the
    arrival.
- **R6 Railings.**
  - Outer rail on both types; the inner handrail on HELICAL only.
  - The stairwell guard at 1.10 runs along the opening's arc and radial edges.
  - The baluster gap is measured as arc length at the outer radius.
- **R7 Layout.**
  - `StairLayout` gains `radial: { centre, innerR, outerR, startAngle, dir, baseY, walkR } | null`.
  - Radial wedges live in `winders`, with `flights: []`.
  - Relax the empty-flights guards in homeStairs and stairRailings.
- **R8 Mesh.**
  - The base is `radial.baseY`.
  - The first wedge gets its own riser.
  - Add the pole mesh (SPIRAL) and the helical inner stringer.
- **R9 Schema.**
  - Radial types reuse `origin` as the centre and `direction` as the start angle.
  - `width` and `treadDepth` are derived and inert, enforced in superRefine.
  - Params version goes to **3** for radial types, so older clients open them read-only (NEWER_VERSION) instead of
    dropping them.
  - Update the API doc and add an e2e test.
- **R10 Defaults and placement.**
  - The footprint centre is the centre; `fitStair` centres the disc and checks fit.
  - Rotate changes `startAngle` in 15° steps on radial types.
  - Flip toggles CW/CCW.
- **R11 Warnings and compliance.**
  - `stairWarnings` gets a radial branch.
  - WIDTH_MIN uses outer − inner. NOSING is unchanged.
- **R12 Plan.**
  - The radial branch in `lowerPlanStair` covers radial tread lines, the break at 1.20 m, the arc arrow, and the top
    edge as a radial segment.
  - `stairWellGeometry` stays U-only.
- **R13 Editor.**
  - `carryV2` keeps only the railings across linear and radial types.
  - New `setRadial*` actions.
  - Hide steps, turn, landing and well for radial types on web and mobile.
- **Parts (rev 2).**
  - f1: schema v3 + API e2e + reducer + radial fit.
  - f2: radial layout, guards, mesh, stairwell, plan, warnings, compliance.
  - f3: railings.
  - f4: editors.

---

# P3-6g — Edit by seeing: live 3D preview, picture choices, ready examples (spec rev 1, 2026-11-09)

**Origin.** The owner tested E21–E23 on 2026-11-09:
- "Butonlar çalışıyor, yalnız ben bir şey değiştirdiğimde bunu makette görmem gerekiyor."
- "Maket görünümünde soldan sağa döndürmeye çalıştığımda … bir önceki sayfaya geri dönüyor." This was fixed at once in
  d04b98c3: the 3D screen no longer has the iOS back-swipe, like the editor screen.
- "Bu terimleri pek anlamıyorum, deneyerek yapmak ve görmek çok daha iyi olur."

## g1. Design
### G1 Live 3D preview in the stair editor
- The editor's preview area gets a "Plan / 3B" switch. 3B shows the dollhouse of the **draft** home: the same memoised
  home copy with the draft stair that the plan preview already uses. It shows the lower and upper levels, with the
  camera framed on the stair. It updates on every change, debounced to 150 ms.
- **Web:** `StairEditorPanel` renders the lazy `HomeDollhouse` with that draft home and `fill`. Camera framing is
  passed as a new optional prop: a focus point plus radius from the stair footprint. Orbit, zoom and reset work as
  today.
- **Phone:** `StairEditor` shows a WebView of `/embed/home/:id?editor=1` in the preview area (portrait pinned, like the
  plan).
  - The host sends a new protocol message, `homeStair/draft { connectionId | 'new', params, spaceAId, spaceBId }`, with
    the same validation as other host messages and a size limit. It is sent on every change, debounced.
  - `EmbedHomeView` applies it to its home copy and frames the stair. It sends `homeStair/draftApplied` back so the
    host can show a "güncellendi" tick.
  - The draft is never saved by the embed. Save stays native.
  - The 3D WebView screen keeps the scroll lock and has no back-swipe.
- **Accessibility:** the 3D view is decorative for screen readers. The plan and the controls stay the accessible path.
  The live region already announces the warnings.

### G2 Picture choices instead of terms
- Every choice with a technical term becomes a card. Each card has a small drawing (inline SVG, drawn in-house, no
  external assets), a plain Turkish name and one short line under it:
  - **Tür:**
    - Düz "tek kol, düz çıkar";
    - L "bir kez 90° döner";
    - U "geri döner, iki kol yan yana";
    - Spiral and Helezon after P3-6f.
  - **Dönüş:**
    - Sahanlık "dönüşte düz bir bekleme yeri";
    - Balansman "dönüşte yelpaze gibi daralan basamaklar".
  - **Göz (kollar arası):**
    - Açık "arası boş";
    - Kolon "ortada bir direk";
    - Alçak duvar "arada basamaklarla yükselen alçak duvar";
    - Tam dolu "arası tamamen kapalı".
  - **Korkuluk:**
    - Yok;
    - Dikme "tek tek çubuklar";
    - Cam "cam panel";
    - Çubuk "yatay borular".
    - **Babalar:** "korkuluğun başındaki kalın direk".
    - **Topuz:** Top / Düz.
    - **Duvar küpeştesi:** "duvara takılan tutamak".
- Every stepper gets a "?" with one sentence of explanation, plus a tiny drawing where it helps: rıht, basamak derinliği,
  genişlik.
- Same cards on web and phone. They are 44 pt targets and radio semantics stay.

### G3 Ready examples ("Hazır örnekler")
- A row of example cards at the top of the editor. Each one applies a full preset in one tap and shows it in 3B; Undo
  goes back to the draft from before. The presets:
  1. **Düz, basit.** STRAIGHT, no railing.
  2. **L, sahanlıklı, cam korkuluk.**
  3. **U, sahanlıklı, dikmeli.**
  4. **U, balansmanlı, ortası alçak duvar, topuzlu babalar.** This is the owner's stair from the video (M9 note).
  5. **Spiral, tek direkli.** After P3-6f.
- A preset keeps the spaces, rise, width and placement, and fits the stair into the lower space.
- It is a pure engine function, `applyStairPreset(state, presetId, ctx)` in `stairEditor`, with tests.

### G4 Out of scope
- Dragging the stair in 3D. Placement stays on the plan and the buttons.

## g2. Parts
| Part | Content |
|---|---|
| g1 | engine: presets + reducer action + dollhouse focus helper |
| g2 | web: 3B preview in the editor + cards + help + presets row |
| g3 | embed: `homeStair/draft` message, applied draft, framing (web side) + protocol on both |
| g4 | phone: 3B preview WebView in the editor + cards + help + presets row |

## g3. Phone test (E25)
1. Open the stair. Tap "U, balansmanlı, ortası alçak duvar" and see it in 3B at once.
2. Change the winder count and the railing type, and watch 3B follow.
3. Undo the preset.
4. Every card is understandable without the terms.

## g4. Rev 2 (architect review, Sonnet) — overrides g1–g3
- **R1 Re-render.** `HomeDollhouse` memo keys on `home.updatedAt` and ignores a draft home that keeps the same updatedAt.
  Fix: an optional `draft?: { rev }` prop included in the memo key; the editor and the embed bump `rev` on each change.
  Acceptance test: changing a stair parameter changes the rendered stair mesh.
- **R2 Camera.** Framing comes from stable inputs (the stair's lower/upper spaces and floor heights), recomputed only
  when the space pair changes or on Sıfırla. Test: parameter edits leave the frame unchanged.
- **R3 Cost.** scene-engine splits into `homeDollhouseRooms(input)` (memoised on updatedAt) and
  `homeDollhouseStairs(input, roomsCtx)`; `homeDollhouse` stays their composition. The component rebuilds only the stair
  geometries on a draft and disposes the stale ones. 150 ms debounce with a trailing send; only the latest draft is
  posted.
- **R4 Protocol.** Host → web `homeStair/draft { rev, connectionId: string | null, params, spaceAId, spaceBId }` and web →
  host `homeStair/draftApplied { rev }` in both protocol copies, with tests. 32 KB limit before parsing. Params are
  validated with `StairParamsSchema` in the embed; spaces must exist in the fetched home; a connectionId must be a STAIR
  of that home. `usePanelBridge` handles `draftApplied`.
- **R5 Embed.** Draft state is merged into the fetched home in a memo (a refetch keeps the draft). `?editor=1`: no level
  tabs, the lower level forced plus the upper level shown, no `homeRoom/selected`. The host sends the latest draft once
  after `ready`. The draft is reset on host/back and unmount. The embed never writes.
- **R6 Undo.** The reducer gains a 10-deep history: `applyPreset` pushes, `undo` pops; both pure. Preset 5 waits for
  P3-6f.
- **R7 Phone.** The 3B WebView lives in the pinned portrait area only (landscape keeps Plan); it is mounted lazily on the
  first 3B tap and kept mounted; dpr capped at 2; memory and heat are checked in E25.
- **R8 Security.** The draft carries no URL or path; nothing in it is trusted beyond the schema and the home check.
- **Parts (rev 2):** g1 engine (rooms/stairs split, presets, undo, stable focus) · g2 web (draft rev prop, 3B in the
  editor, cards, help, presets) · g3 embed + protocol both sides · g4 phone.
