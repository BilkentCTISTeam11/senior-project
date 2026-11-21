# P3-3d — place rooms by hand on the home plan

Status: spec, rev 1 (2026-11-10), for architect review. Owner's go on 2026-11-10 after P3-3f: separately scanned rooms
are shifted against each other; P3-3f only draws shared walls where the inner faces are 0.05–0.30 m apart and leaves
crossing pairs alone.

## 0. Feasibility on the owner's home "Evim" (read only, before this spec)

- Rigid moves fix the ground floor: Storage (+6.3, +9.3) cm, Bathroom (−2.2, +2.7), Study (−7.2, −0.2), Corridor
  (−5.0, +1.0), Stairs (0, +0.4); rotations ≤ 0.11°. After them P3-3f finds 12 shared bodies, no placement flags, no
  crossings but one. Floor 1: Other (−23, +16) cm and +1.0°, WC (−4.5, +1.1) cm.
- Residuals moves cannot fix: (1) a 0.19 m stub in the Stairs polygon crosses Bathroom by 0.22 m (a polygon problem);
  (2) the Stairs polygon lies almost entirely inside the Corridor polygon (4.19 of 4.42 m²): a nested or duplicate
  scan, not drift; (3) the hall under WC is 0.39 m apart across levels (thick-wall hint).
- So manual placement fixes the drift; the nested hall needs the room editor (or a later "rooms overlap" tool).
- Door rows (`home_connections` DOOR) are keyed by space and opening ids; a move changes none of them and none needs
  rewriting. Door gaps after the moves stay inside the matching tolerance.
- **StairParams are in the home frame** (`scene-schema` home.ts:146). Moving or rotating a stair's lower space does not
  move the stair today.

## 1. User flow (phone `HomeFloorPlan`, web `HomePlanSvg`)

- **Yerleşimi düzenle** on the home plan (2D) per level. In this mode:
  - tap a room to select it (outline highlighted, its walls' P3-3f state shown: merged, flagged, crossing in red);
  - drag it (one finger / mouse), rotate by ±1° and ±90° buttons (web: R / Shift+R, [ and ] for 1°), nudge with
    arrows 1 cm (long-press or Shift: 5 cm);
  - **snaps** (can be switched off): a wall comes parallel to a neighbour's wall within 3° and the inner-face distance
    snaps to the gap given in §3 when it is within 0.10 m of it; a door's centre snaps onto the matched door's centre
    along the wall; snap lines are shown while active;
  - live feedback: crossings and placement flags update as you drag (P3-3f on the draft);
  - unplaced rooms (`placed: false`) sit in the side strip and are dragged into the plan;
  - **Geri al** (step by step), **Vazgeç** (asks when there are changes), **Kaydet**.
- A line under the mode says: "Elle yerleştirilen odalar sonraki taramalarda otomatik yerleşmez." (captureManaged
  becomes false for every moved room.)
- Nothing else (room shapes, openings, levels) is edited here.

## 2. Save: one atomic write

- New `PUT /homes/:id/layout` (customer only, home ownership): `{ baseUpdatedAt, spaces: [{ id, x, z, rotationY }] }`
  (up to `HOME_LIMITS.rooms` per call, finite numbers, spaces of this home, not deleted). One transaction under the
  home lock; 409 `HOME_CHANGED` on a stale base. Sets `placed = true` and `captureManaged = false` for the moved spaces.
- **Stairs follow their lower space:** for every STAIR connection whose lower space moved, the server rewrites
  `origin' = R(φ)(origin − c) + c + t`, `direction' = direction + φ` (φ, t, c = the space's rotation delta, translation
  and old rotation centre, with `rotateY`'s sign convention), then runs `assertStairPlacement` on it (409/422 as today
  roll the whole write back). The stair keeps its source.
- The response is the home view (as the PATCH returns). OpenAPI and the api-client are regenerated in the separate
  merge worktree.
- The existing single-space PATCH stays; the clients use the new call for this mode.

## 3. Open points for the architect

1. The wall-to-wall snap gap: the real wall thickness is not known. Options: snap to the gap the pair already has when
   it is in 0.10–0.30 (keep it), else to 0.12 m (a typical partition); or snap only to parallel, never to a distance.
2. Door-to-door snap: centre-on-centre along the wall, plus the wall gap from (1)? Or only along the wall?
3. Should a move be refused when it makes a crossing (rooms overlap), or only warned?
4. Anything that would make a placed home misleading in the rölöve/plan output (P3-8 later).

## 4. Later, not in this part

- An automatic "Kaymaları düzelt" (the solver used in §0: least movement that brings every adjacent pair into the band)
  is a separate part and the owner's decision.
- A "rooms overlap" tool for nested scans (the Stairs/Corridor case).

## 5. Tests

- API e2e (`keyif_roomplan_e2e`, Redis 13): atomic move of several spaces; stale base → 409 and nothing moved; a stair
  follows its moved hall (origin/direction rewritten); a move that makes the stair overlap another → 409 and nothing
  moved; captureManaged false only for moved spaces; other user's home → 404.
- Engine: snap helpers (parallel, gap, door centre) and the stair transform, with synthetic rooms.
- Phone and web: mode on/off, drag, rotate, nudge, undo, cancel prompt, save sends one call, live crossing state.

## 6. Rev 2 — building-architect and software-architect reviews (2026-11-10), override §1–§3

### Snaps and warnings
- **Parallel only:** a dragged wall snaps parallel (within 3°) to a neighbour's wall. When the pair's inner-face
  distance d is already 0.10–0.30 m it is **held** (not changed) while the room is dragged along the wall. No snap to a
  made-up thickness. Below 0.10 m the snap goes to 0.10 (the band edge).
- **Thickness chips:** on a selected shared wall the user may pick 10 / 15 / 20 / 25 / 30 cm; never applied
  automatically. Shown as "Ortak duvar ≈ N cm (tahmini; iki odanın aralığından)". d ≥ 0.20: "Taşıyıcı olabilir,
  statik mühendisi karar verir."
- **Doors:** centre-on-centre along the wall only, for matched DOOR connections only; the across-wall axis follows the
  rule above. Several doors between two rooms: align the nearest, show the others' offset in mm. Hysteresis against
  jitter; snapping can be switched off (and suspended while holding a modifier on web).
  A door snap never breaks the distance a wall pair holds: when a pair is engaged, the shift goes along the door's wall only if
  that wall is parallel (within 3°) to the pair's wall; otherwise it is projected onto the pair wall's direction, and below
  1 mm the door is left (its offset is still shown). The engaged pair keeps the snap unless another overlaps ≥ 20 % more.
- Snap radius is 0.10 m **and** at most 24 screen px.
- **Crossings are warned, never refused:** red live state; on save "N uyarı var, yine de kaydet?". Moves over 1 m or
  any ±90° turn ask for confirmation ("Bu bir kayma düzeltmesi değil, yerleşim değişikliği"). ±90° buttons sit under
  "Gelişmiş".
- **Texts:** banner "Odalar ayrı taranır; aralarındaki kaymayı burada düzeltirsiniz. Odaların kendi ölçüleri
  değişmez. Diğer odalar yerinde kalır."; selected room "Kayma: 8 cm sağa, 3 cm yukarı · 0,4° döndü"; crossing "Odalar
  22 cm üst üste biniyor: tarama kayması ya da iç içe taranmış oda olabilir."; over 0.30 m "45 cm aralık: kalın duvar,
  boşluk veya baca olabilir."; moved rooms carry "elle yerleştirildi"; footer "Bu plan tarama ve elle ayara dayanır;
  kesin ölçü değildir."; rescan note "Bu odayı yeniden tararsanız yerleşimi elle yapmanız gerekir."
- The other level is drawn as a faint ghost for stacked walls; door status live ("kapı eşleşti" / "8 cm kayık"); the
  snap lines and readout are drawn above the finger; small rooms get a minimum hit target.

### Save
- Endpoint **`PUT /homes/:id/placements`** (not `/layout`, which is confusable with capture-layout):
  `{ baseUpdatedAt (required), spaces: [{ id, x, z, rotationY }] }`, 1…`HOME_LIMITS.spaces` items, the existing
  `SpaceTransformDto` limits, duplicate ids → 400, a throttle. The server computes each delta from the locked row
  (never trusts a client delta), drops no-op spaces (unchanged within 1e-6) so they keep `captureManaged`.
- Transaction order: (1) update all spaces; (2) rewrite every STAIR whose **lower** space moved, **placed or not**: the stair
  was authored against the stored pose of its lower space ((0, 0, 0) for an unplaced capture room), so it is re-based from that
  pose: `origin' = R(φ)(origin − p0) + p1`, `direction' = direction + φ`, `φ = r1 − r0`, with
  `R(θ)(x,z) = (x·cosθ + z·sinθ, −x·sinθ + z·cosθ)` as in `spaceToHome`. An unplaced room dropped exactly on its stored pose
  rewrites nothing. (3) run only the **overlap** part of the stair checks, and only for rewritten stairs (pre-existing
  overlaps elsewhere do not block; eligibility is not re-checked); two stairs of the same lower space were rewritten by one
  rigid move, so the pair between them is not checked. A stair of a moved lower space whose stored params do not parse is left
  as it is and logged (ids only). A moved upper space does not move the stair; its stairwell shifts and the existing warnings
  show.
- **No-op write:** poses are compared with rotations as angles (2π and π against −π are no difference). A write that moves
  nothing answers the current home without taking the lock or bumping `updatedAt`, whether the base is current or stale, so a
  retry after a lost response succeeds. A stale base with a real move is 409 `HOME_CHANGED`.
- **Scan pose kept:** a nullable `scan_pose` (x, z, rotationY) column on `home_spaces`, written the first time a
  capture-managed space is moved by hand (the PUT and the single-space PATCH). "Taramadaki yere dön" per room restores it:
  a pose equal to the stored `scanPose` within 1e-6 (rotation as an angle) is written as exactly that pose with `scanPose`
  null and `captureManaged: true`, because the space is back on its scanned pose and scans manage it again. (A capture
  layout also clears `scanPose` when it places a capture-managed space, but layouts skip `captureManaged: false` rows
  (`USER_EDITED`), so that path is unreachable in normal flow; it stays as a guard.) The scan pose follows the room: a room
  edit that re-anchors the polygon shifts it with the same compensation as the space's pose, using the scan pose's own
  rotation, and moving a room into another home clears it.
- Response: the home detail view (clients `setQueryData` from it); on 409 the client refetches, keeps the draft only for
  spaces whose base transform is unchanged, and says so; a retry where every moved space already equals the draft is a
  success. OpenAPI + api-client regenerated in the merge worktree.

### Shared code
- `packages/scene-engine/src/placementDraft.ts`: `applyPlacementDraft(input, draft)` (replaces moved spaces, rebases
  stairs with the same function the server uses), `rebaseStairParams`, `rotateAbout(pivot)` (UI pivot = room centroid;
  only x, z, rotationY are stored), diff against base, undo history (one snapshot per gesture end, nudges coalesced
  within 500 ms, cap 100). `placementSnap.ts`: parallel/hold/door snaps. Test that `spaceToHome(new, l)` equals the
  transformed `spaceToHome(old, l)`.
- During a drag the dragged room (its doors and riding stair) is drawn by transform only; shared walls and notes of that
  room hide while it moves; a full recompute runs throttled (~120 ms, trailing) and on release. The unplaced strip is
  frozen from the base while the mode is open. viewAngle maps nudges/rotations from the view frame to the home frame;
  positive rotationY is counter-clockwise on screen.
- Gestures: the existing stair drag becomes a polygon drag; layout mode and stair drag never coexist (discriminated
  props). Hit test with `planHitTest`, selected room first, else the smallest polygon.

### Commits
1. Engine `placementDraft.ts`, `placementSnap.ts` (+ tests).
2. API: DTO, controller, service, migration, unit + e2e; api-client regenerated in the merge worktree.
3. Web layout mode (`HomePlanSvg`, a new component, `homes.api.ts`, i18n, tests).
4. Phone layout mode (`HomeFloorPlan`, a new panel, `homeCapture.api.ts`, i18n, tests).

## 7. P3-3d-5 — "Kaymaları düzelt" (owner 2026-11-10: add it)

A button in the layout mode (web and phone) that **proposes** a draft; nothing is saved until Kaydet.

- **Engine** `packages/scene-engine/src/placementAlign.ts`: `proposeAlignment(input, draft, options)` →
  `{ draft, moves: [{ spaceId, dx, dz, dRotationDeg }], fixedSpaceIds, before: { crossings, flagged }, after: {…},
  residual: [{ pairKey, d, reason }] }`.
  - Unknowns: per free room a translation and a rotation of at most ±3° (about its centroid). **Hard-fixed** (no unknowns)
    are only: rooms the user **pinned** (a pin toggle on the selected room), rooms held back for a stair (below), and,
    on a level where nobody is pinned, the room with the largest floor area (the **anchor**). Everything else may move,
    including the rooms already in the draft (moved by hand or by an earlier proposal) and rooms with
    `captureManaged === false` (placed by hand in an earlier session): they carry a heavy movement weight (25 times the
    normal translation and rotation cost, `PLACEMENT_ALIGN_HAND_WEIGHT`), so the solver prefers to move the others but
    can still move them when the walls need it. Pressing the button again after a manual tweak therefore re-solves
    around the tweak instead of treating every moved room as frozen. (This replaces the first rule, "the draft, hand-placed
    and pinned rooms are fixed", which made a second press a no-op and ignored a crossing the user had just made.)
  - Constraints per adjacent wall pair found the same way as `sharedWalls` (parallel within 5° for the search, facing,
    overlapping): the inner-face distance at **both ends** of the overlap within [0.11, 0.29] m; pairs that start over
    0.30 m (thick-wall hint) or under −0.30 m (nested scans such as Stairs/Corridor) are not constrained and are
    reported as residuals; cross-level pairs are ignored.
  - Objective: least total movement (cm² plus a rotation weight, times the heavy weight above for draft and hand-placed
    rooms), solved with a small deterministic iterative method (projected Gauss–Seidel on the pair constraints, 200 sweeps
    per linearisation, more for a big component); no new dependency. Draft entries with a non-finite number are dropped.
  - Conflicts: when the constraints of a component cannot all hold, the least evidenced violated one (a door counts 1 m,
    a wall its overlap) is given up and the rest solved again (warm start). What stays outside the band is a residual, with
    one of these reasons, each in plain words on both clients: `NESTED` (scanned inside each other), `THICK` (gap over
    30 cm), `BOTH_FIXED` (both rooms pinned, anchor or held back: "X ile Y sabit olduğu için aradaki çakışma kalıyor"),
    `LIMIT` (the pair alone needs more than the 1.5 m shift or the rotation limit: "X ile Y için gereken kayma sınırı
    aşıyor"), `UNSOLVABLE` (it fits alone but not with the other constraints, or the room shapes: "kaydırmayla düzelmiyor
    (oda şekli)") and `DOOR_OFFSET` ("X ile Y arasındaki kapı N cm kayık kaldı").
  - Matched DOOR connections: their centres along the wall stay within the matching tolerance (constraint, not
    objective).
  - Stairs ride their lower space as in §6; a proposal that makes stairs overlap is dropped for that room (reported): that
    room is held back, which makes it hard-fixed for the rest of the solve (the only fixed rule beyond pins and the anchor).
  - Bounded cost: the free rooms are split into connected components (rooms linked by a wall pair or a door; pinned rooms
    and anchors cut the graph) and each is solved on its own, in order of its smallest room id; a stair hold-back
    re-solves only the components that held that room; at most 40 groups are given up one at a time per component
    (`PLACEMENT_ALIGN_MAX_DROPS`), then all violated groups at once; a per-component work budget
    (`PLACEMENT_ALIGN_WORK_BUDGET`) bounds a home full of conflicts. Measured here: 30 rooms on a level 8–27 ms; 8 levels
    of 25 rooms with a third pinned 20–40 ms (target under 300 ms); 200 rooms on one level about 170 ms (target under
    600 ms); a deliberately conflicting 200-room level about 400 ms. Tests assert generous ceilings.
  - Test on a synthetic copy of the Evim ground floor (rounded, no names): the result matches the feasibility solve
    within 2 cm (Storage ≈ (+6, +9) cm, Bathroom ≈ (−2, +3), Study ≈ (−7, 0), Corridor ≈ (−5, +1)), no crossings left
    except the nested and notched cases.
- **Clients:** "Kaymaları düzelt" in the panel (per level, or whole home) → the proposal becomes the draft in one undo
  step; a summary lists each room's shift ("Storage: 6 cm sağa, 9 cm yukarı") and the residuals in plain words
  ("Stairs ile Corridor iç içe taranmış: oda düzenleyicide düzeltin"). Pinned rooms never move (a pin toggle on the
  selected room; pins are cleared after Kaydet). The user reviews, adjusts, then saves as usual.
  - The proposal runs after the press, outside the click (a "Hesaplanıyor…" state first, on both clients); editing,
    undo, save and cancel wait while it runs; if the plan changed under it, it is cancelled and the user is told.
  - "Tüm ev" is offered only when two floors have rooms. A "big proposal: check it" mark uses the engine's
    `ALIGN_BIG_MOVE_M` (15 cm at the centroid) and `ALIGN_BIG_TURN_DEG` (1°) on both clients.
