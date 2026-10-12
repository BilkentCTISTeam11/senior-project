# M8-05b — Context classifier for captured objects

Status: open. Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`. Runs after M8-06 (`f332dc0`).
Owner decision 2026-10-12: this comes next.

Read first:
- [M8-03-taxonomy-draft.md](M8-03-taxonomy-draft.md) §3.1–§3.2: the context column and the storage rules S1–S15;
  §2 for `electronics.television` "mounted";
- [M8-05-captured-object-keys.md](M8-05-captured-object-keys.md);
- [M8-06-review-object-retype.md](M8-06-review-object-retype.md).

**Rules:**
- no new dependencies;
- no native, API, Prisma or editor change;
- never start Metro or any server;
- jest and vitest only;
- `/tmp/keyif-m8-05b-*` paths;
- no `.expo` symlink or `.gitignore` edits;
- do not commit.

## Why
After M8-05 a captured object gets RoomPlan's **base** key only: `storage`, `tables`, `seating.chair`, … In field
test 1, a TV unit, a fridge and a bulkhead were all `storage`. The draft's context rules use neighbours, sections,
the ceiling and wall contact to name such items better, so the review list (M8-06) opens closer to the truth. The
room-capture worker (M8-17) will re-run the same rules on the server as checks, so they live in a shared, pure
module.

## Design

### Module: `packages/scene-engine/src/captureClassify.ts` (exported from the package index)
```ts
interface ClassifyObject {   // room coordinates, the same fields as CapturedObject
  category: string; rawCategory?: string;
  width: number; depth: number; height: number;
  position: { x: number; y: number; z: number };  // y = bottom above the floor
  rotationY: number;
  attributes?: RoomPlanAttributes;                 // from meta, memory-only
}
interface ClassifyContext {
  floorPolygon: Vec2[]; ceilingHeight: number;
  sections: { label: 'livingRoom'|'bedroom'|'bathroom'|'kitchen'|'diningRoom'; center: Vec2 }[]; // room x/z
  entrance?: { wallIndex: number; offset: number; width: number }; // the first DOOR, as the scene engine uses
}
interface Classification { key: string; ruleId: string | null; confidence: 'high' | 'low' }
export function classifyCapturedObjects(objects: ClassifyObject[], ctx: ClassifyContext): Classification[];
export const CLASSIFY_THRESHOLDS: Readonly<{ ... }>; // every number used by a rule, with draft values
```

**Behaviour:**
- **Pure and deterministic.** Index-aligned output. It never reads the registry from anywhere except
  `@keyif/scene-schema`.
- **The start key** is `toCaptureKey(category, attributes, rawCategory)`. Only objects whose start key still equals
  `roomPlanBaseKey(rawCategory, attributes)`, i.e. not user-retyped, are refined. Others return
  `{ key: start, ruleId: null, confidence: 'high' }`.
- **Rules, first match wins:**
  - draft §3.2: chair, stool, table / unidentified, bed, stove, oven (attribute rule skipped: no attributes are
    stored), washerdryer stacking, sink section / toilet distance, bathtub height, stairs height;
  - S1–S15 for `storage*`.
  - Skip the walls and openings rows; M8-04 handles those.
- **Rule ids:** `R-chair-lounge`, `R-stool-bar`, `R-table-*`, `R-bed-*`, `R-stove-range`, `R-washer-stacked`,
  `R-sink-bath`, `R-bathtub-tray`, `R-stairs-step`, `S1` … `S15`.
- **Confidence.** Rules the draft marks "suggest" give `confidence: 'low'`:
  - S3 column, S4 duct box, S5 combi boiler, S12 shoe cabinet;
  - `kids.crib`, `structure.step`.

  Every other rule gives `'high'`. No rule gives `'high'` without its geometric test.
- **Thresholds.** All thresholds live in `CLASSIFY_THRESHOLDS`, with the draft values as starting points. Field
  scans tune them later, like `hintThresholds`; each change comes with a fixture update.
- **Geometry helpers** (inside the module, reusing `footprintCorners`, `convexPolygonsOverlap`,
  `distancePointToSegment`, `wallsOf`):
  - footprint overlap ratio;
  - "touches a wall" (≤ 0.10 m from a wall segment, with the long side parallel within 15°);
  - "in a corner" (touches two walls);
  - "section of an object" = the nearest section centre within 4 m, otherwise none;
  - "cabinet run" = storage boxes within 0.05 m of each other along a wall.
- **Television "mounted":** an `electronics.television` with bottom > 0.5 m and depth < 0.12 m counts as mounted
  for S1. Do not write an `anchor`.

### Mobile wiring (`normalizeCapture.ts`)
- **Sections:** convert the v2 `sections` of the scan's story to room x/z with the same transform as the objects;
  v1 has none.
- **Entrance:** the first DOOR among the kept openings.
- **After the objects are built** (and before the 150 cap is applied to the output arrays), call
  `classifyCapturedObjects`.
  - Set `category = key`.
  - Store `meta.objects[i].classification = { ruleId, confidence }`. It is memory-only and never sent.
- `rawCategory` stays RoomPlan's label, so M8-06's "Restore scanned type" still returns to the base key.

### Review screen (M8-06 sheet and list)
- A row whose classification has `confidence: 'low'` shows a badge: "Check this" / "Kontrol et".
- In the sheet:
  - a line "Suggested from the scan; confirm or change it." / "Taramadan tahmin edildi; doğrula ya da değiştir.";
  - a **Confirm** button ("Doğru") that marks the row `objectEdited` and `userCorrected` without changing the key.
- Rows with a `'high'` rule show no badge.

### Hints
`POSSIBLE_BULKHEAD` and `STAIRS` / `LEVEL_CHANGE` must not change because of the new keys:
- the bulkhead hint matches `storage`, `storage.*` **or** `structure.bulkhead`;
- the stairs hints match `structure.stairs` **or** `structure.step`.

Test that the hints on the existing fixtures are identical before and after.

## Privacy and payload
- Payload keys are unchanged: the M8-05 allow-list.
- `classification` and `ruleId` never appear in the POST body. Extend the privacy test.

## Tests
- **scene-engine (vitest)**, one test per rule, with the boundary on both sides:
  - S1 with an overlapping TV, a wall-mounted TV and a TV too far away;
  - S2 bulkhead;
  - S6–S8 kitchen by section and by adjacency;
  - S9 wardrobe vs built-in;
  - S10 nightstand;
  - S11 bathroom;
  - S13 / S14;
  - S15 fallback.
- **Order:** an object that matches both S2 and S9 gets S2.
- **Skips:** user-retyped objects are not refined.
- **Determinism:** the same input always gives the same output.
- **Golden:** the RoomPlan fixtures under `apps/mobile/src/capture/__fixtures__/roomplan`. Snapshot the key and rule
  per object, and check that the counts and geometry are unchanged.
- **Mobile (jest):**
  - the normalizer sets keys and memory-only classification;
  - the low-confidence badge and Confirm in the review;
  - Restore still returns to the base key;
  - hints identical on the fixtures;
  - privacy allow-list.

## Verify
- Build order: scene-schema, then scene-engine.
- scene-engine typecheck, tests and build.
- Mobile eslint, typecheck, full jest and the three `expo export` platforms (`/tmp/keyif-m8-05b-export`).

Write `docs/tasks/mobile/M8-05b-verification.md` with:
- the per-fixture key table (before → after);
- the thresholds;
- phone steps for the owner: scan a living room with a TV unit and a kitchen; check the suggested keys; confirm one
  and change one; save.

## Architect review (must follow; overrides anything above)
All 39 rule target keys exist in `registry.ts`.

1. **Skip condition.**
   - Add `userCorrected?: boolean` to `ClassifyObject`.
   - If it is true, or `rawCategory` is missing (v1), return
     `{ key: toCaptureKey(category, undefined, rawCategory), ruleId: null, confidence: 'high' }`.
   - Otherwise the start key is `roomPlanBaseKey(rawCategory, attributes)`.
   - Document that the worker has no attributes, so attribute rules (lounge chair, the S13/S14 subtypes) cannot
     fire there.
2. **Neighbour tests use start keys, in one pass.** A neighbour's key never comes from another object's refinement.
   Families:
   - TV `electronics.television`; bed `beds.bed`; toilet `bathroom.toilet`;
   - sink `kitchen.sink` or `bathroom.basin`;
   - hob `appliances.hob` or `appliances.range`;
   - dishwasher `appliances.dishwasher`; swivel chair `office.chair`; washer `appliances.washing_machine`;
   - storage-run neighbours: `rawCategory === 'storage'`.
3. **Hints match on `rawCategory`.**
   - Bulkhead: `rawCategory === 'storage'`, or key `structure.bulkhead`. Legacy objects without `rawCategory`
     keep the current key test.
   - Stairs: `rawCategory === 'stairs'`, or key `structure.stairs` / `structure.step`.
   - Hints on the fixtures stay identical.
4. **`floorStanding`** means bottom ≤ 0.15 m (same value as `CAPTURED_FLOOR_TOUCH`). S6, S9, S10, S12, S14, S13's
   bookcase branch and R-stove-range require it.
5. **S3 requires "not in a corner"**, so S4 can fire.
6. **Overlap ratio.** A new helper clips the two footprint quads (Sutherland–Hodgman) and uses `polygonArea`. The
   ratio is the intersection area divided by the smaller footprint's area.
7. **Operational definitions.** Every number goes in `CLASSIFY_THRESHOLDS`.

   *Geometry:*
   - **footprint:** `footprintCorners({ cx: position.x, cz: position.z, width, depth, rotationY })`;
   - **neighbour distance:** `polygonDistance` of the footprints;
   - **touches wall W:** the nearest corner is ≤ 0.10 m from W's segment, and the local X or Z axis is within 15°
     of `W.dir`;
   - **in a corner:** touches two walls whose directions differ by ≥ 60°;
   - **wall-to-wall (S9):** both width-end midpoints are within 0.10 m of a wall;
   - **touching the ceiling:** top ≥ ceilingHeight − 0.10;
   - **floor to ceiling:** bottom ≤ 0.10 and touching the ceiling;
   - **cabinet run:** another `rawCategory === 'storage'` box is ≤ 0.05 m away and their height ranges overlap;
   - **tables, beds and TVs:** w = max(width, depth), d = min(width, depth).

   *Rules:*
   - **chair:** `chairArmType === 'existing'` and w > 0.65;
   - **bar stool:** start key `seating.stool` and box height ≥ 0.6. This is a proxy, because seat height is not
     available;
   - **office desk:** an `office.chair` ≤ 0.6 m away;
   - **stacked washer:** overlap ≥ 0.5 and its bottom is within 0.15 m of the other's top. Only the upper one
     becomes `appliances.dryer`;
   - **sink in a bathroom:** section bathroom, or a toilet ≤ 2.0 m away;
   - **S1 stacked TV:** overlap ≥ 0.5 and tv.bottom − storage.top ∈ [−0.05, 0.15);
   - **S1 mounted TV:** bottom > 0.5, d < 0.12, touches the same wall as the storage, its centre projects inside
     the storage's along-wall extent, and tv.bottom − storage.top ∈ [0, 1.0];
   - **S5:** w 0.35–0.55, d 0.2–0.4, h 0.6–0.85, bottom 1.2–1.8, touches a wall, not in a cabinet run;
   - **S6:** "adjacent" means ≤ 0.10 m;
   - **S7:** bottom 1.3–1.9 and d 0.3–0.55. This is wider than the draft, to cover the field-test wall cabinets
     (bottom 1.738, depth 0.5); add a fixture case;
   - **S11 under a basin:** overlap ≥ 0.3 and storage.top ≤ sink.top + 0.05;
   - **S11 above a basin:** horizontal centre distance ≤ 0.5 and storage.bottom ≥ sink.top − 0.05;
   - **S12:** the door's centre point on the wall (`wall.start + dir × (offset + width/2)`) is ≤ 1.5 m from the
     footprint.
8. **Start keys for each storage rule:**
   - S1–S5, S10, S12: any storage key;
   - S6–S9, S11, S14: `storage` or `storage.cabinet`;
   - S13: `storage.shelf` only;
   - S15 returns the start key with `ruleId: 'S15'` and `'high'`.
9. **Mobile wiring.**
   - **Sections:** keep those with `story === raw.story` and a label other than `unidentified`; the centre is
     `project(section.center)`.
   - **Entrance:** the first DOOR in the post-sort `input.openings`.
   - **When:** classify **after** the 150 cap, on exactly the sent objects. Classification runs once; review edits
     never re-run it.
   - **Meta:** store `meta.objects[i].classification = { key, ruleId, confidence }` in `CapturedObjectMeta`.
10. **Confirm.**
    - `applyObjectCorrection` gains `confirm?: true`. It bypasses the "unchanged" early return, sets
      `userCorrected` and `objectEdited[i]`, and returns `'changed'`.
    - Show Confirm only when the classification is `'low'`, the row is not edited, and `draft.category ===
      currentKey`. It commits `draft.visible` too.
    - The badge shows only for `'low'` with `!edited[index]`. After Confirm the row shows "Edited". No
      announcement.
11. **Summary attributes** (`flow.ts` ≈ 64): keep `attrs` when `object.category === roomPlanBaseKey(...)` **or**
    `object.category === meta.objects[index].classification?.key`.
12. **Golden.** There are no real golden scans: `manifest.json` is `[]` and `captureGolden` is `test.todo`.
    - Snapshot the key and rule per object on `sampleScanV2()` and `guidanceScan()`, and check that the counts
      and geometry are unchanged.
    - Add an optional `expectedKeys` to the manifest for future recordings.
    - Existing jest assertions on base keys will change (e.g. the sample's 0.7 m table → `tables.dining`). Update
      each one and list it in the verification doc.
13. **Smaller items:**
    - add a validation test and a verification note: a key's default anchor changes the obstacle result for boxes
      with bottom 0.15–1.0 m (e.g. `storage.wall_shelf` is no longer an obstacle);
    - test that the output does not depend on input order, apart from index alignment.
