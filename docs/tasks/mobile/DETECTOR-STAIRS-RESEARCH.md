# Detector research: stairs and stair railings

Status: research only, 2026-11-12, requested by the owner through the M9 window. No labelling, no downloads, no GPU
work. Counts come from the metadata already on ai-server (Open Images V7, LVIS) and Wikimedia Commons text search.
Where this fits: `DETECTOR-DATA-NEEDS-TV-ON.md` section 6 (all-class plan), as a new class group; stair type from
geometry belongs to the roomplan window.

## 1. What the 85-class set covers today

Nothing. There is no stairs, railing, handrail or balustrade class (the only related names are `glass_door` and
`room_divider`). `DETECTOR-CLASSES-03-expansion-plan.md` principle 3 says stairs come from RoomPlan, not the detector.

## 2. Types, and who can tell them apart

"Detector" = appearance in a single photo or video frame. "Geometry" = scan/LiDAR footprint (roomplan window).
This is a judgement from the image content of each type, not a measured result.

| item | detector (appearance) | geometry |
|---|---|---|
| a flight of stairs exists, where it is | yes: strong, high-contrast repeated structure | also yes |
| straight run | plausible as a whole-flight box | yes (footprint is a line) |
| L-shape with landing / with winders | not reliably: the turn is often outside the frame | yes |
| U / half-turn | not reliably | yes |
| spiral, helical / curved | plausible: a spiral column or curved stringer is distinctive | yes (circular footprint) |
| ladder-like / loft ladder | plausible as a separate look (steep, rungs, no risers) | partly (steep slope) |
| floating / cantilever | plausible by look (no stringer, wall-mounted treads) | no, the footprint looks like straight |
| open vs closed risers | plausible by look | no |
| material (concrete, wood, metal, glass) | plausible by look, needs per-material examples | no |
| handrail (küpeşte), wall handrail | yes if the rail is wide enough in the frame; thin rails at 640 px are hard | no |
| balustrade (korkuluk): bars, balusters, glass panel | yes, large and repeated | no |
| newel post (baba), turned baluster (torna dikme) | small; plausible only as part of `balustrade` | no |
| low wall with handrail | confusable with a plain wall; needs the rail as the cue | partly |

Conclusion: the detector can say "stairs here", "a balustrade here", "a handrail here", and a few appearance
attributes. Turn shape (L, U, winders) and tread counts stay a geometry question.

## 3. Proposed classes (not added)

| name | definition | merges |
|---|---|---|
| `stairs` | one box around a visible flight and its landing in the frame; interior or exterior | open or closed risers, all materials, spiral, floating, loft stairs |
| `handrail` | the grip rail (küpeşte) on a stair or wall, including wall-mounted rails | only the rail, not its supports |
| `balustrade` | a guard or railing infill along stairs, landings and mezzanines: bars, balusters, glass panels, newel posts, low wall with a rail on top | korkuluk in all forms |

Optional later: `ladder` (loft or fixed ladder) as its own class if `stairs` hurts from steep ladders; a
crop classifier for stair attributes (spiral, floating, open riser, material) instead of more detector classes.
The app benefit has to be named for each class (principle 4 of the expansion plan): for example safety-related
checks, the editor stair placement and catalogue railing products.

## 4. Open-licence data (counts only, nothing downloaded)

| source | stairs | railings |
|---|---|---|
| Open Images V7 (all images CC BY 2.0, checked per image) | Stairs: 6,026 boxes in 4,569 images, 2,940 of them "group of"; many are outdoor or escalator-like. Ladder: 1,021 boxes / 775 images | no Handrail, Balustrade or Banister class |
| LVIS | no stairs class; ladder 975 instances in 629 images; stepladder 5; no railing class | none |
| COCO | none | none |
| Wikimedia Commons (file search hits, not verified photos) | staircase interior 14,916; spiral staircase 142,435; floating staircase 304; winder stairs 274; loft ladder 73; straight staircase interior 183 | handrail 7,850; baluster 25,772; newel post 2,145; glass balustrade 1,581 |

Notes:
- Open Images has stairs boxes but no railing boxes; railings would rely on Commons plus pre-labels plus review, and
  on our own home scans (the 60 store videos probably contain few stairs; check before counting on them).
- Commons hits are file-search matches on the words, so they include any photo that mentions the term (for example
  museums and churches); the real hit rate is unknown until a sample is checked.
- Open Images "Stairs" boxes are often one box over many steps (group of); our rule is one flight per box.
- The licence filter is the one in section 6 of the TV-on doc: CC0, CC BY, CC BY-SA, public domain only; COCO and
  LVIS switch kept. Open Images image licences here are all CC BY 2.0.

## 5. Suggested plan if the owner wants it

1. Owner: confirm that the detector (not only RoomPlan) should provide `stairs`, `handrail`, `balustrade`, and
   say what the app does with them.
2. Coverage report with per-image licences for the Open Images and Commons candidates (counts only).
3. Check the 60 store videos and the owner's homes for stair frames (counts from existing labels: none are labelled).
4. Add the three classes in the era8 round or as an era7.5 split, with its own review rules; evaluate on the owner's
   homes, not only on public val.
