# Cross-plan review: M9, P3 (RoomPlan) and LV (kot-plan) against the owner's goal (2026-11-10)

Requested by the owner in the M9 window. Sources: three independent read-only audits (P3 plan vs code, LV plan vs
code, branch integration via `git merge-tree`), the plan documents of each track, and the two salon scans in
`keyif_m9`. Nothing in the P3/LV worktree was changed. Yardstick: "çektiğim ortamın benzerini editörümde görmek".

## Verdict

Each plan is sound on its own and the code quality is high. The owner's result is limited by the **joins between
the tracks**, not by any one track: the pieces that would make a scan look like his home do not meet in one flow.

## Findings verified in code or data

1. **The detector pipeline (M9) does not run in a home scan (P3).** `HomeCaptureHost.swift` has no frame tap,
   detector, marks, colour sampler or crop recorder; M9 is single-room only (`RoomCaptureHost.swift:121`). A home scan
   yields RoomPlan boxes only. Unifying is L (test accounts) to XL. P3-1 run 2 measured thermal `serious` after 30 min
   with the detector alone.
2. **A home scan never saves a level difference or colours.** `homeUploader.ts:680` passes `level: null,
   saveColors: false`.
3. **The salon's level difference is one 2 x 1 m rectangle.** Both salon scans saved a single raised area
   (1.99 x 0.99 m, 0.35 / 0.40 m) in the corner right after the balcony door on the same wall: RoomPlan's `stairs` box
   turned into a platform. This is both the "step beside the balcony door" and the "flat salon". Nothing measured by
   LiDAR reaches a saved room yet (LV-1 to LV-7 have no code); raised areas are limited to one wall-attached rectangle.
4. **Home stairs are not drawn in the room editor.** Nothing under `apps/web/src/editor` reads `homeStairs`; stairs
   show only in the home plan and dollhouse. The scan creates a STAIR connection with empty params that is skipped
   (`homeStairs.ts:98`), so every stair is drawn by hand. The engine does cover the owner's stair (U with winders,
   closed well with handrail, turned balusters, ball finials, upper guard, column or infill); it lacks colours.
5. **No floor zones in any plan.** `SceneDocument.floor` is one material; kitchen tile vs salon parquet has no owner.
6. **Matching and placement are not in the product.** Everything the owner saw from M9 (catalogue matches, trial
   copies, generated models) came from offline scripts on a mirror database, run by hand.
7. **Doors and windows: 0 products fit** in two trials, because products have fixed sizes and the opening is
   whatever was scanned. More SKUs will not fix this; size-parametric openings will.
8. **Merge sizes.** M9: 92 commits, 336 files, +52k lines, 6 conflicted files vs `origin/main` (not a "small PR";
   122 files are offline tooling and docs). P3+LV: 181 commits, 457 files, +105k lines, 844 commits behind, 39
   conflicted files; main moves about 80 commits a day. M9 vs P3 adds 15 M9-specific conflict files.
9. **Weaker than the docs say (P3):** the regulation numbers in `stairCompliance.ts` are unverified against the
   current text; the room quota stops a 17-room home at room 11; the two acceptance gates (golden corpus,
   performance budget) are unmet.

## Feasibility

| Track | Feasible | Not feasible as planned |
|---|---|---|
| M9 | Detector + catalogue "benzer" for furniture; parametric kitchen; rules against false marks | "Every object a real model, no exceptions" at a 90-95 % likeness bar: 40 of 72 matched, owner rating 2/5, SAM 3D 1/5, Objaverse failed the bar |
| P3 | Manual placement (M), home-wide read-only design (M), zones (L) | Resume later (XL: no world map stored, per-session frames); buildings and exterior (XL, unspecified) |
| LV | Large floor platforms at about +-3 cm; stair total rise and footprint as suggestions | A survey at +-1-2 cm; ceiling steps near 10 cm; region edges better than +-5-10 cm. Horizontal registration is unproven and is the main risk |

## Recommended order (by visible effect per effort)

1. P3: draw the home's stairs in the room editor, read-only (M); seed the scan's STAIR connection with a preset,
   measured rise and footprint (S-M).
2. P3/LV: turn the level candidate on in home capture with a confirm card (S); add a manual "raised side" tool that
   splits the floor along a two-point line, mirroring LV-5c (M), so a two-level salon is possible before the depth
   extractor exists.
3. LV: reorder to LV-1 grid (measure horizontal registration first) then LV-2/3; veto a `stairs` box when depth shows
   a flat floor under it; finish LV-5e web but add no more ceiling polish before floors.
4. Editor: `floorFinishes: [{polygon, material}]` in `SceneDocument` (M). Needs an owner.
5. Joint spec M9 + P3: detector, marks and crops in home capture for flagged test accounts (L), after a combined
   thermal measurement (tap + detector + depth).
6. M9: move matching into a worker job after Save (L); ask catalog-v2 for size-parametric doors and windows; where no
   product matches, a generic category model with exact size and scanned colour instead of a box.
7. Merge: both branches merge `origin/main` now and keep merging; M9 goes in as three PRs by path (API, scene-engine
   and web, mobile and native), offline tooling stays off main; rename migration timestamps.
8. One acceptance sheet for all three windows: the owner's salon with ground truth (counts, positions, tape heights),
   scored automatically from the replay and by the owner's 1-5.

Deprioritise until the salon reaches about 4/5: P3-8 buildings, P3-9 exterior, P3-5 resume, stair visual detail,
further generation trials beyond the one pending SF3D comparison.

## Owner decisions (2026-11-10)

1. The order above is approved ("bu sırayı onaylıyorum"). Findings and order were sent to the P3 and LV windows.
2. Room quota: may be raised ("oda kotasını arttırabiliriz"); no number given, the P3 window proposes the rule.
3. Resume later (P3-5): left to the M9 window's judgment. Decision: out of the first release (XL, no world map
   stored, per-session frames); revisit after the merge.
4. Generic category model where nothing matches: accepted **up to a threshold** ("belli bir eşiğe kadar kabul
   edelim"). The threshold is not set yet: M9 proposes it from data (likeness score of the best library or category
   model per object, shown to the owner on his salon) before anything is placed automatically.
5. The test-account photo exception (CON-12 carve-out) is extended to home scans, test accounts only. KVKK documents
   and consent v4 are still required before any customer.
