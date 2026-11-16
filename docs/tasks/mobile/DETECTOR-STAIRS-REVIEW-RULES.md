# Stairs group: review rules (draft, 2026-11-13)

Applies to `stairs`, `balustrade`, `handrail`. Same method as era7: pre-labels from OWLv2/Grounding DINO, a human reviews EVERY frame and box,
class-specific ignore regions for doubts, frames viewed only in the review tool. Plan: `DETECTOR-STAIRS-PLAN.md`.

## stairs
- One box around the whole visible stair assembly: treads, risers, stringers/sides, and any landing (sahanlik) attached to a visible flight.
- A landing seen with no flight attached is floor: no box.
- U, L, dog-leg, spiral, floating, open-riser, straight: all `stairs`. Subtype is not labelled here.
- A frame that shows only the upper or lower part: box the visible part; cut by the frame edge is allowed (same as other classes).
- Split only when two parts are visibly not joined in this frame (one box per visible part).
- Ladders (fixed or loft) are NOT stairs; no box and no ignore region unless unsure (then an ignore region, not a guess).
- Steps below about 0.6 m (a single raised floor step) are not stairs (matches `structure.step` in the app taxonomy); ignore region if borderline.
- Outdoor, garden, entrance and monumental stairs: label if they look like stairs; the dataset mix is controlled by source selection, not by the label.
- Picture, drawing or poster of stairs: no box.

## balustrade
- The guard along a stair side, landing, gallery or void: posts/balusters plus infill (bars, glass, wire, panel).
- Box covers the visible run of the guard, including its posts, excluding the top rail only if the rail is clearly a separate rail (see handrail).
- Glass panel with no visible rail is a balustrade. A solid half-wall (parapet) is NOT a balustrade; no box.
- A balcony or terrace guard is a balustrade even away from stairs (the class is the guard, not the stair).
- Rope or wire-only guard: balustrade if it forms a guard along an edge; unsure -> ignore region.

## handrail
- The continuous rail meant to be held: wall-mounted or on top of a balustrade, along stairs or a ramp. Thin: box the visible run tight.
- A wall-mounted rail with no balustrade is a handrail. The top rail of a balustrade is a handrail when it is a distinct profile.
- Bathroom grab bars and horizontal towel rails are NOT handrails (no such class; no box).
- Heavily occluded or sub-pixel rails: ignore region over the run, not a guess.
- Trial class: kept only if the pre-agreed bar is met (AP50 >= 0.20, recall >= 0.30 @0.30 on the frozen public holdout).

## Overlap and priorities
- `balustrade` and `handrail` boxes may overlap each other and `stairs` (a stair box contains its guard side); they are separate objects.
- Doubts: class-specific ignore region (foreground wins at IoU >= 0.3, same as era7).
- Exhaustive scope: a frame counts as exhaustive for the stairs group only after every band of the frame was viewed; E01 and E02 are never certified for these classes in the training pool (E02 test only).

## Open edge cases to settle on the first 20 real frames
- Stair void with only a guard and no visible stair; mezzanine guards; stair under balcony; stairs seen through glass; shop escalators (not stairs).

## Owner answers (2026-11-15, questionnaire M55/M52)
- Box partial views: a stair seen only from below, only its side, or cut by the frame edge is still `stairs`; balusters seen alone are
  `balustrade`; a visible top rail is `handrail`. The stair reads as a whole even when the front is not visible.
- A spiral stair has a post-and-bar guard on both sides (inner and outer): both are `balustrade`.
- A stair seen only as a mirror reflection: no box (M52 f41, f43).
- Applied: M55 +12 boxes, M52 +7 boxes from the flagged regions; both stores re-certified (all frames had been viewed).
- Owner follow-up: the two-sided guard applies to every frame where the spiral stair shows, not only the two asked. Re-pass done on
  the stair frames of M52 (+4 boxes: inner guard, one handrail, blurred guard) and M55 (+4: second-side guard in f7, f8, guard in f75);
  inner and outer guards are separate objects (`balustrade_1`, `balustrade_2`). Both stores re-certified.

## Owner answer (2026-11-16, Commons holdout)
- Altar/communion rails with balusters are `balustrade` (a baluster guard, like a balcony guard away from stairs).
- Unlabelled real objects count as false positives in an eval set: anything that is or might be one of the 3 classes gets a box or a
  class-specific ignore region; nothing is left unmarked.
