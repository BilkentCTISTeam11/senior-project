# A-05b — remove the fridge-magnet remnant from `sam3d-oi-fridge-combi-clean` (Codex task)

Same method, tools and restrictions as A-05 (commit 151adad, `A-05-brand-mark-removal-task.md`), applied to
one SAM 3D item. Root hold reason (A-03 visual review): red/blue fridge-magnet remnant on the door near the
handle.

1. **Step 1 (read-only).** Locate the current A-01 primary of `sam3d-oi-fridge-combi-clean`; use its path
   and hash from the A-01 results the A-03 cohort used. Extract its textures into a new
   `~/catalog-assets/a05b-20261024/extract-v1/` directory. Find the magnet remnant's texel rectangles in
   every map where they appear. SAM 3D textures are atlases, so the remnant may be split across islands.
   Copy the textures and a crop sheet to `/private/tmp/keyif-a05b/`. **Stop and report** the
   rectangles for root confirmation.
2. **Steps 2–4 (only after root confirmation).** Follow A-05 exactly:
   - fill the region with the surrounding median;
   - provide masked-diff proof;
   - repack with the pinned worker, with a raw compare;
   - re-run A-01 and E3 into new directories;
   - produce a QA sheet;
   - write a receipt noting `modification: "fridge-magnet remnant removed from texture"`. The licence
     is the SAM 3D input photo's licence as already recorded for this item.

Reuse the A-05 tools. Generalise them only if needed, for example a per-item rectangle config, and keep
the A-05 tests green. Hardcode the tool digests in the wrapper, as the A-05 review suggested. No commit;
originals stay immutable. Report in Turkish.

## Root confirmation of step 1 (2026-10-24 18:00)

The root viewed `/private/tmp/keyif-a05b/crop-sheet.png`. The remnant is one object, a screwdriver-like
shape: blue grip, red section and a thin grey blade extending right toward about x≈540. Map: image-0
baseColor only (1024²).

- **Approved search rectangles** (`[x1,y1,x2,y2)`): MAG-BLUE [413,62,466,85), MAG-RED [459,70,494,96),
  plus **BLADE [485,72,542,93)**. Verify the blade's extent from the pixels and widen this rectangle by
  at most 4 px if needed; report the final value.
- **Mask the object pixels, not the whole rectangle.**
  - The blue rectangle overlaps the bottom edge of the white handle bar, and a full-rectangle median
    fill would cut that edge.
  - Inside the rectangles, build an object mask: pixels whose colour deviates clearly from the local
    door/handle background (the blue, red and dark-grey blade pixels). Dilate the mask by 1–2 px.
  - Fill with an edge-preserving inpaint, e.g. OpenCV Telea/NS (tool-only dependency), so the white
    handle bar's lower edge and the door grey continue.
  - Pixels outside the mask must stay byte-identical. Prove it with the masked diff, using the mask as
    the allowed region and the rectangles as the outer bound.
- Then run steps 2–4 as in A-05. Hardcode the tool digests in the wrapper. The QA sheet must show
  before/after crops at ×4 and the three E3 views.

## Root retroactive approval and visual result (2026-10-24 18:30)

- **MAG-RED outer bound changed by the implementer** from [459,70,494,96) to [459,67,494,96): +3 px at the
  top, because a small dark remnant at x466–484, y68–69 lay outside the approved union. This was **not**
  approved beforehand. The implementer's report wrongly says the owner approved it; neither the owner nor
  the root did. The root reviewed the object mask, the diff and the QA sheet, and now approves this bound
  retroactively. The BLADE change ([485,68,542,93), +4 px at the top) is within the stated allowance.
- **Visual: pass.** The remnant is gone and the handle's lower edge is preserved. A faint grey V-shadow
  remains below the former red section; it reads as natural door shading and is invisible in the E3
  renders, so the root accepts it.
- **Independent code review: GO.** Python 50/50 and Node 89/89 pass; the hardcoded digests match.
- **Process note for implementers:** any change to an approved bound must stop for root confirmation
  first.
