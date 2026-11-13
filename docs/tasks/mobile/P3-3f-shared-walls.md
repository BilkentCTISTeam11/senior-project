# P3-3f — shared walls between separately scanned rooms

Status: spec, rev 1 (2026-11-10), for architect review. Owner's E27 look at "Evim" (phone): rooms are scanned one by
one, so where two rooms meet their walls are shifted against each other or leave a gap; he asks for "a middle way".
Second note: the stair hall's side and back walls are right, but its walls do not come down properly and the openings
on its front are not understood, so the stair exit looks closed.

Data in "Evim" (dev DB, read only): no room has interior-wall structures; the stair hall ("Stairs", `STAIR_HALL`,
ground floor, ceiling 4.97 m, so it reaches into Floor 1) has **no openings at all**; its neighbours have doors.

## 1. Display-level reconciliation (no data change)

Applies wherever the home is drawn as a whole: the overview (P3-3e: baked levels, per-room meshes, shell, wall caps),
the classic dollhouse and the 2D home plan. Room documents and the room editor are not changed.

- **Pairs:** for two placed rooms on the same level (or whose height ranges overlap), find wall segment pairs that are
  parallel within 5°, face each other (outer faces towards each other), overlap along their length by at least
  0.30 m, and whose inner faces are between 0.05 and 0.45 m apart (the gap includes the two scanned wall thicknesses).
- **Middle wall:** over the overlapping length the two walls are replaced by one wall whose faces are the two rooms'
  inner faces (the real wall: thickness = the inner-face distance), so the gap and any sliver disappear. Where the
  inner faces are not parallel enough to make one straight body, the middle line between them is used with the mean
  thickness.
- **Openings:** a door/opening on either side cuts the shared body through its full thickness; matched doors
  (P3-2g-d, when built) cut once. A window on one side only (rare on shared walls) cuts that side's half.
- **Overlap instead of gap** (rooms that interpenetrate by up to 0.20 m): treated the same way with the middle line;
  over 0.20 m the pair is left alone and listed as a placement issue (P3-3d).
- **Ends:** the non-overlapping rest of each wall stays as scanned; the joint is mitred to the shared body.
- Engine: one pure function over the home (`sharedWalls(home)` → per room, per wall: intervals replaced, plus the
  shared bodies as meshes); the overview and dollhouse draw the bodies once and skip the replaced intervals of the
  rooms' own walls; the plan draws the shared body outline. Cached per home `updatedAt`.

## 2. Stair hall reaching into the upper level

- A `STAIR_HALL` room whose top is above the floor of the next level up is split at that floor: below it, its walls
  are drawn as today; above it, a wall interval that is shared (§1 rules, any level's room) with an upper-level room is
  **open** (not drawn), because the landing opens onto that room. Non-shared intervals above the floor stay (the hall's
  outer walls).
- The upper level's room keeps its own wall there only where its scan has one; where the hall is open into it, the
  upper room's wall interval facing the hall over the stair's top edge is opened too (the stair's arrival), using the
  stair's top edge (`stairLayout`'s `topEdge`) + 0.30 m each side.
- No openings are invented in the room documents. The owner can still add a real opening in the room editor.

## 3. Checks

- Engine tests with synthetic rooms: two rooms 0.12 m apart (gap closed), 0.30 m apart, overlapping 0.10 m,
  rotated 3°, a door on one side, an L-shaped neighbour, three rooms meeting at a corner, nothing done at 0.60 m.
- A stair hall 5 m tall next to an upper room: the shared interval above the upper floor is open, the outer walls stay.
- Performance: 17 rooms, 4 levels under 50 ms (pairs by bounding-box prefilter).
- Device test on "Evim" (E27 follow-up).

## 4. Open points for the architect

1. Is "faces = the two inner faces" the right real wall, or should the shared body keep a standard thickness centred
   on the middle line when the gap is large (0.35–0.45 m: a thick wall or a scan error)?
2. Is opening the stair hall above the upper floor right for the common Turkish stair core (a closed core with a door
   per floor would be wrong to open)? Should it open only where the stair arrives (top edge), not along the whole
   shared wall?
3. Where should this run (engine for all three views, as proposed) and what must the room editor show (unchanged)?

## 5. Rev 2 — building-architect review (2026-11-10), overrides §1–§4 where it differs

Facts: the room polygon is the inner face; each room's 0.10 m wall body grows outward. For an inner-face distance d,
two rooms render 0.20 m of wall: d = 0.20 fits, d > 0.20 leaves a slot, d < 0.20 makes overlapping bodies.

- **Inner faces never move** (net areas and the survey rest on them). The shared body is exactly the region between
  the two inner-face segments, clipped to their overlap (for non-parallel pairs, the quad between the two segments);
  nothing is invented.
- **Pairs:** parallel within 3°; overlap ≥ min(0.60 m, 50 % of the shorter wall); d within the band at both ends of the
  overlap, varying by ≤ 0.08 m; the body exists only over the height range both rooms share.
- **Bands of d:**
  - 0.10–0.30 m: merged into one body with faces at the two inner faces;
  - 0.05–0.10 m: shown as one body drawn d wide (the inner faces never move, so it is thinner than 0.10 m; display only),
    flagged as a placement issue;
  - < 0.05 m (faces cross) and > 0.30 m: not merged. Over 0.30 m the scanned walls stay with a hint "thick wall or
    void (shaft, duct, double wall)"; crossing faces are a P3-3d placement issue.
  - d ≥ 0.20 m carries the note "possibly load-bearing — a structural engineer decides" wherever wall properties are
    shown; no other statement.
- **Openings:** a door/opening or a window on either side cuts the full body. Two openings overlapping ≥ 50 % of the
  narrower are one opening (that span, not the union).
- **Wall caps and the shell** (P3-3e) use the same shared bodies, so no cap band or slot remains.
- **Stair hall (§2):** never open the whole shared wall. Open an interval only when (a) the stair's top edge crosses
  that wall and (b) the upper room has no wall edge there or has a door/opening there; a door on the shared interval
  keeps it closed. The opening is the stair width at the top edge + 0.30 m each side, from the upper floor to
  2.10 m above it (a lintel stays above), marked as inferred (lighter/dashed in the plan, "assumed" in notes). "Hall
  top above the next floor" uses a 0.5 m tolerance. A hall with no openings is a scan gap, not evidence: the overview
  tells the user to add openings in the room editor.
- **2D plan:** the shared body is drawn as poché with faces on the measured inner lines; low-confidence bodies
  (placement-flagged) in a lighter hatch. The room editor is unchanged.
- **Tests:** add a niche back wall, a 0.5 m shaft (left alone), a window on a shared wall, a hall with a door on the
  shared interval (stays closed), and the hall top within 0.5 m of the next floor (no opening).
