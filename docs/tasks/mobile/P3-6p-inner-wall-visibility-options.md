# P3-6p — inner walls in the classic home 3B: options (not implemented)

Status: options note for the owner, 2026-11-13 (E31). Owner: "iç duvarlar için ise başka bir çözüm arayalım."

## Where we are (E31)
- A room wall with nothing but the outside beyond it (an OUTER wall, `exteriorWallRanges`) stands at full height on the home page 3B and
  fades to 15 % while the camera sees its outer side (`wallsFacingOut`, the room editor's rule). A stair room's own walls do the same on every side.
- An INNER wall (a room beyond it; usually one shared body between two scanned rooms, P3-3f) has no outer side: whichever way you look, one of
  its two rooms is behind it. It keeps the E22b low cut (0.5 to 0.8 m, cap on top). Exceptions that already exist: the stretch behind a wall
  handrail (P3-6m) and a body next to a stair room stand tall, and fade only when they stand between the camera and the orbit target or a stair.
- What the low cut costs: doors and windows between rooms read only as gaps in a low band, and anything mounted on an inner wall has no wall.

## Options

### A. Section by depth: inner walls behind the point you look at stand tall, the ones in front stay low
A wall is tall when its midpoint lies beyond the orbit target as seen from the camera (plan distance along the view direction), low otherwise;
the height changes with a short ramp while orbiting.
- For: no transparency at all (no sorting, no phone frame-rate risk: one height per wall); reads like an architect's section; the far inner
  walls show their doors, windows and handrails; works with nothing selected.
- Against: walls rise and sink while you orbit (needs a calm ramp, and a cap that follows the moving cut: today the cap is one mesh per room);
  a long wall that runs along the view direction is all tall or all low by its midpoint, which can hide the room next to it.
- Cost: medium (per-wall cut height instead of one clip plane per room, caps per wall).

### B. Open the room you chose: the room editor's rule, one room at a time
With a room selected (or a stair room), its inner walls stand tall and each fades while the camera is on the other side of it, exactly like its
outer walls; every other inner wall stays low. A shared body takes the selected room's side as its "inside".
- For: the smallest step from E31 (same rule, same ghost, the body only needs a normal from the chosen room); predictable; bounded cost (one
  room's walls); matches "aynı editördeki gibi".
- Against: needs a selection (with nothing selected the view is as today); two neighbouring rooms cannot both be open; a body that is tall for
  one room hides the low room behind it from some angles until it fades.
- Cost: low.

### C. Every inner wall tall, ghosted by line of sight
All inner walls at full height; a wall fades while it stands between the camera and the orbit target (the P3-6o segment rule, on every body).
- For: the whole home reads as built, every door and window at its real height; no selection needed.
- Against: from most angles several walls stand in a row between the camera and the target, so many ghosts stack: 15 % layers add up and still
  hide, transparent sorting pops, and the phone WebView pays for it (the risks listed in P3-6o §6); walls beside the line of sight stay opaque
  and block neighbouring rooms.
- Cost: low to build, high to make it look calm.

## Recommendation
B first (cheap, same rule the owner already asked for on outer walls), then A if the whole-home view should show inner walls without a
selection. C is not recommended beyond what P3-6o already does for the stair area.

## Questions for the owner
1. With nothing selected, should inner walls stay low (B) or follow the section rule (A)?
2. Is a wall that rises and sinks while orbiting (A) acceptable, or must walls only fade?
