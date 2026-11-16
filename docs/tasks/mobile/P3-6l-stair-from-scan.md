# P3-6l — stair suggested from the scan's stair objects

Status: spec, rev 1 (2026-11-10). Owner's E21/E22 test: "Alana sığdır" should seat the stair in the existing stairs
area, but the editor's parametric stair does not fit the scanned stair hall of his home (2.99 × 1.64 m). The scan has
already seen the stair: three RoomPlan `structure.stairs` boxes in that room (≈ 1.10 × 1.64 m rising 1.31 m at y 0;
≈ 0.99 × 1.66 m rising 1.28 m at y 1.33, turned 90°; ≈ 1.07 × 0.64 m rising 0.74 m at y 2.18, opposite to the first),
i.e. a U stair with a turning middle part. Agreed with the LV window (kot-plan, 2026-11-10): P3 builds this now; LV-6
refines it later through the same function. LV-00-plan "Order from here" item 5 stays: riser count and type remain the
user's choice; the scan suggests.

## 1. Engine: `stairFromScanObjects`

`packages/scene-engine/src/stairFromScan.ts`, pure:

```ts
stairFromScanObjects(input: {
  objects: readonly CapturedObject[];      // the lower room's captured objects, room frame (already normalised)
  hallPolygon: readonly Vec2[];            // the lower room's floor polygon, room frame
  rise: number;                            // floor-to-floor from the home's level/space elevations
  base?: StairParams;                      // current params: kept for railings, well, nosing, style
  evidence?: { riserHeights?: number[]; treadDepths?: number[]; totalRise?: number; observed: boolean }; // LV-6, unused now
}): { params: StairParams | null; confidence: 'high' | 'medium' | 'low'; reasons: StairScanReason[];
      riseMismatch?: number; flights: number }
```

- Objects are in the room frame already (`normalizeCapture` rotates and shifts them); no new alignment.
- **Flights:** visible objects whose category resolves to `structure.stairs` (`toCaptureKey`, raw `stairs` too) and
  whose height is at least 0.5 m. Lower boxes are level changes, not stairs (LV-0a/0b found spurious 0.01–0.37 m boxes
  on platforms), and are ignored with a reason.
- **Order:** by box bottom (`position.y`), then by adjacency.
- **Heading** of each flight: the box's long horizontal axis, pointing up the stair. RoomPlan's `rotationY` gives the
  axis; the up direction is the one that leads towards the next flight (or away from the previous one); for a single
  box, away from the nearest hall wall it touches, else `rotationY`'s forward. Headings are snapped to the nearest 90°
  relative to the first flight; if a flight is more than 15° off, confidence drops and the reason says so.
- **Type:**
  - one flight → STRAIGHT;
  - two flights at 90° → L;
  - two antiparallel flights → U with a flat landing;
  - three with first and last antiparallel and the middle at 90° → U with WINDERS when the middle box's rise is more
    than 0.3 m (winder count from the middle rise ÷ the riser height, at least 2, at most the type's limit), else U with
    a landing whose depth is the middle box's length;
  - first and last at 90° with a middle part → L with winders by the same rule;
  - anything else → `params: null` with reasons.
- **Dimensions:** width = mean of the flight box widths (rounded to 1 cm, clamped to the editor's limits); turn LEFT or
  RIGHT from the heading change; `flightGap` from the distance between the antiparallel flights' centre lines minus the
  width (clamped ≥ 0); `flightSplit` from the flights' shares of the total box length; landing depth from the turn part.
- **Rise and risers:** the rise is `input.rise` (never the sum of box heights; box tops are rough). Riser count from
  the existing preset rule for that rise, marked estimated; tread depth from the walking length ÷ treads, clamped to
  the editor's limits. `riseMismatch` = |sum of box heights − rise| when over 0.10 m (reported, not used).
- **Placement:** origin and direction so that the first flight's foot lies at the first box's lower end; then the
  footprint is checked against the hall (`stairFits`) and the boxes' union (the share of the boxes covered by the
  footprint). Low share or a footprint outside the hall lowers the confidence with a reason.
- **Kept from `base`:** railings, well, nosing, balusters and other style fields, when compatible with the new type.
- `evidence` is accepted and ignored now (LV-6 fills it later; with `observed: true` its riser heights would replace
  the estimate).

## 2. Editor

- New button **Taramadaki merdivene oturt** in the placement section, phone and web, shown when the lower room has
  flight boxes (`hasCapturedStairs` is already on the home read; the boxes themselves are needed now: add a slim
  `stairObjects` list — position, size, rotation, category — per space to the home read, or a small
  `GET /homes/:id/spaces/:spaceId/stair-objects`; the implementer picks the smaller change and says why; no images,
  geometry only, CON-12).
- Pressing it replaces the draft (one undo step) and shows a line: "Taramadan önerildi, kontrol edin" plus the reasons
  for medium/low confidence, and the rise mismatch if any. Nothing is saved until Kaydet. A stair the user already
  edited is never changed without this press (owner rule 2026-11-03).
- When `params` is null the button stays and explains why ("Taramadaki merdiven tanınmadı: …").
- **Alana sığdır** first tries the scan suggestion's placement when the lower room has flight boxes and the current
  type matches the suggestion's type; otherwise today's `fitStairBest`.

## 3. Capture seed

- `seedStairs` (P3-6i) uses `stairFromScanObjects` first when the lower room has flight boxes and confidence is not
  low; else today's `seedStairParams`. The seeded stair keeps the "Tahmini (taramadan)" label.

## 4. Tests

- Engine, synthetic boxes only (rounded, no names): the owner-like three-box U with winders; a two-box L; a single
  STRAIGHT; antiparallel U with landing; a spurious 0.2 m box ignored; a 30° skew lowers confidence; boxes outside the
  hall; rise mismatch reported; `base` styles kept; null for an unrecognised layout.
- API: the stair-object read (ownership, geometry only).
- Phone and web: the button appears only with flight boxes, replaces the draft with one undo, shows the line and
  reasons; Alana sığdır uses the suggestion when the type matches.
- Capture e2e (`keyif_roomplan_e2e`, Redis 13): a hall with flight boxes seeds from them.

## 5. Rev 2 — LV window review (2026-11-10), overrides §1 where it differs

1. **Run axis by evidence**, not the long side: (a) the axis pointing toward the next flight's box (or away from the
   previous one); (b) the axis whose length best matches the expected going, (box rise ÷ preset riser) × preset tread;
   (c) the long axis only as a last resort, with a reason. A test has a first box wider than it is long.
2. **Rise unknown** (level/space elevations null or 0): rise = top of the highest flight box − bottom of the lowest
   (not the sum), confidence low, reason `RISE_FROM_BOXES`. A rise ≤ 0 never produces params.
3. **Evidence precedence** (written now, unused): with `evidence.observed === true`, `evidence.totalRise` overrides
   `input.rise` only when they differ by more than 3 cm (mismatch reported), and `riserHeights` set the riser count and
   height; with `observed: false` evidence only adds reasons.
4. **Raised areas:** a stairs box whose footprint matches a room raised area within about 10 cm is ignored with a
   reason, whatever its height.
5. **Chaining:** order by box bottom (ties by adjacency); each flight's bottom should be within ± 0.25 m of the previous
   flight's top, else confidence medium with a reason (never a hard failure; overlapping boxes as in a winder turn are
   expected).
6. **Confidence high** needs: every flight within 15° of the 90° grid, chaining within tolerance, at least 70 % of the
   boxes' union covered by the footprint, and the footprint inside the hall. Thresholds are named exported constants.
7. `riseMismatch` is always reported when computed (a number); the UI applies the 0.10 m threshold.
8. The object read carries position, `rotationY` and dimensions exactly as normalised plus the category; no
   identifiers, confidence strings or anything else (CON-12).
