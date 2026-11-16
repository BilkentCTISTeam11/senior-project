# P3-6p — inner walls in the classic home 3B: open the chosen room (B), depth section later (A)

Status: rev 1.1; part B built (1f0d6a27, 85ab7dd3), rail fade d80788a3 (2026-11-14). Owner decision "Önce B, sonra A" on `P3-6p-inner-wall-visibility-options.md`. Builds on E31
(`P3-6o` rev 3 §7, `P3-3f` shared walls). Part 1 (B) is the build spec; part 2 (A) is a later section with open questions.
Code cites are the working tree of `renoda-roomplan-fix` on 2026-11-14 (symbol names are the stable handle). The wall-handrail fade
(`railFadeId`, `wallHandrailParts`) and the `wallOccluders` `previous` hysteresis are committed (d80788a3); B composes with both, see 1.9.
Rev 1.1 fixes found while building B (85ab7dd3): (a) a shared body's material is reset when its stance changes (whole -> split -> whole),
so no ghost alpha stays on it; (b) an uncut whole body is not clipped by the open room's cut (clipping follows the stance).
Rev 1.1 (review): the open room's OUTER walls are NOT exempt from the segment rule (1.6); the phone embed passes `outerWalls="tall"` and
clears the selection on a level change and on a second tap of the open room (1.2).

## 0. Today (verified in code)
- Selection: `HomeDollhouse` gets `selectedSpaceId`; the home page passes `selected` (HomeDetailPage.tsx:288), set by the room chips
  (`listsOf` -> `setSelected`, :293) and by a tap on a floor mesh (HomeDollhouse.tsx:156 `onSelect`); cleared by the panel close button
  (`closePanel`, HomeDetailPage.tsx:166, close button :404) and a level-tab change (:380). The stair editor passes `selectedSpaceId={null}` and `highlightSpaceIds`
  (StairEditorPanel.tsx:730); `EmbedHomeView` (phone WebView) passes `selected` too (rev 1.1: with `outerWalls="tall"` like the web page).
- `tall` (HomeDollhouse.tsx:762): rooms of every shown stair (home page) or the edited stair's lower/upper room (editor). A tall room has
  no clip plane, no cap (`buildWallCaps(..., excludeSpaceIds)`, cutWalls.ts:59), its walls are fade candidates with a normal
  (`roomWallRects`, wallFade.ts:127) and fade by `wallsFacingOut` (wallFade.ts:99). Every other room: one clip plane at
  `floor + lowWallHeight` (`cuts`, :776) and one cap mesh.
- Shared body (`SharedWallBody`, sharedWalls.ts:65): `polygon = [A start, A end, B end, B start]` in the home frame, `yMin..yMax` = height both
  rooms share. `bodyCutY` (cutWalls.ts:173) returns `undefined` (uncut) when either room is tall, else the taller cut. A body is a fade
  candidate only when uncut or lifted (`fadeRects`, :829); `bodyWallRects` (wallFade.ts:156) emits its two long edges under `body:${id}`
  with NO normal, so `wallsFacingOut` never touches a body: it fades only by the segment rule (orbit target, stairs' boxes).
- Walls with a room beyond them but no merged body (gap > 0.30 m, see P3-3f rev 2) are ordinary room walls: low unless lifted.
- Wall fade is evaluated in `evaluateFade` (:321): 1 `wallOccluders` (target segment + 0.3 m near), 2 `wallsFacingOut`, 3 `wallOccluders`
  against the stairs' box samples, for the candidates with `r.nx === undefined` (:343) only.

# Part 1 — B: open the room you chose (build spec, rev 1)

## 1.1 Rule
With a room R selected (and drawn), R is OPEN: it joins the `tall` set. Its walls (outer and inner) stand at full height, have no cap and
fade by `wallsFacingOut` exactly as the room editor does: a wall fades while the camera sees its outer side. Its shared bodies take R as
their "inside". Every other room keeps the E22b low cut. One room open at a time. Deselect restores the cut.

## 1.2 Triggers
| Source | Opens R? |
|---|---|
| Room chip, panel selection, plan selection (all set `selected`), tap on a floor mesh in the stage | Yes, `selectedSpaceId` |
| Stair room on the home page (stair of a shown level) | Already tall; B adds the body rule (1.3), no selection needed |
| Stair editor preview (`highlightSpaceIds` lower/upper) | Same as above; nothing else opens (`selectedSpaceId` is null there) |
| Selected room not in `shown` (another level tab), invalid room | Nothing opens |
| `EmbedHomeView` / `outerWalls="low"` callers | Opt-in prop `openSelected` (default false); the home page and the phone room view (non-editor) set it. The phone clears the selection on a level change and when the open room is tapped again (the host sends nothing on its panel close; no new message) |

`openRoom = openSelected && selectedSpaceId in shown ? selectedSpaceId : null`. Effective set `tallNow = tall ∪ {openRoom}`.

## 1.3 Which side is "inside" for a shared body
Per body `b` with endpoints A, B (both in `bodies` = `shownBodies`), pick `inside`:
1. `openRoom` if it is A or B (the selection wins, also over a stair room);
2. else the endpoint that is in `tall` when the other one is not (a stair room opens its inner bodies);
3. else (both tall, neither selected: two stair rooms) none: today's behaviour (segment rules only, no normal).
Engine: `bodyWallRects(bodies, inside?: ReadonlyMap<bodyId, 'a' | 'b'>)`. For an inside side the edge on that room's face (A: polygon[0]->[1],
B: polygon[2]->[3]) gets the OUTWARD unit normal of that room: the plan normal of the face, sign chosen so that it points to the
other face (`dot(n, midpoint(other face) - midpoint(this face)) > 0`; independent of the polygon's winding). Only that one edge carries
`nx/nz`; the other edge stays normal-free. Two rects with opposite normals under one id would fade the body from both sides. Use of the
existing `wallsFacingOut(camera, rects, previous)` is unchanged: camera beyond the open room's face on the neighbour's side -> the body
fades; camera in R -> it stays. The 0.05 m margin and hysteresis apply (`previous`).

## 1.4 Height and caps: the tall inner body and the low neighbour behind it
Case table for a body between R (open/tall) and N:
- N cut (low) and on this stage, body not lifted (the usual case): the body is SPLIT at N's cut `cutN = cuts.get(N).y`:
  - band `yMin..cutN`: clip plane keep y <= cutN, group `body:${id}`, never a fade candidate, cap on top at `cutN`. The low neighbour keeps its
    continuous low wall and cap whatever the camera does. A band is never faded, like a partly lifted wall's low band (P3-6o §7).
  - upper `cutN..yMax`: a second mesh of the same geometry with its own material, clip keep y >= cutN, its own `WallGroup`
    `body:${id}${LIFT_ID}` (LIFT_ID from tallWalls.ts). It is the fade candidate: rect `{ id: 'body:id:lift', y0: cutN, y1: yMax }` with the
    inside normal of 1.3. At alpha 0 `setGroupAlpha` hides it (E31); only the band and its cap remain.
  - the cap is rebuilt for the real `cutN` with `bodyCapFor(body, cutN)` (as `buildContextCaps` does; door gaps depend on the height) and
    gets `polygonOffset` like the room caps (:792), so it lies hidden under the opaque upper part.
  - `cutN >= body.yMax - 1e-3`: nothing above the cut; the body is the low wall, no candidate, no split.
- N also tall (two stair rooms, or R selected next to a stair room): the body is uncut, whole, fades as one piece under `body:${id}` (today).
- Body lifted for a wall handrail (`lifts.bodies`): stays whole and uncut (the rail stands on it), fades as one piece; it gets the normal
  of 1.3 like any other (a rail wall opens when its outer side is seen; the rail fades with it, 1.9).
- N not on this stage (shown level is `only`): `cuts` still has it (dollhouse.rooms), so N's cut governs the band as above.
- This also changes the existing stair-room rule (P3-6o B3: body between a tall room and a cut neighbour is uncut with no cap): such a
  body now gets the band as well, otherwise the facing rule would open a hole in the neighbour's low wall every time its side is seen.
  Test `HomeDollhouse.test.tsx` "a shared body between a tall room and a CUT neighbour is NOT cut" (:835) changes to "has a band and an upper part".
- Tall R's own wall mesh over the replaced interval does not exist (`sharedWallSkips`); above the body's `yMax` (R taller than N) the wall is
  R's own tall wall as for any tall room. No new rule.
- `bodyCutY` is not changed; add `bodyBandCutY(cutA, cutB, tallA, tallB, lifted)` in cutWalls.ts: `undefined` when both tall or lifted, the other
  room's cut when exactly one is tall, else `bodyCutY(...)`. `bodyVisuals` keeps the base material (taller cut governs) for the non-open case.

## 1.5 Exceptions
- Wall handrail stretches (`wallLifts`, P3-6m): R's own lifted walls are dropped from `liftRanges`/`wholeLifts` when R is tall (existing
  `isTall ? undefined`, :585-587): R's whole wall stands. Other rooms' rail stretches unchanged. A lifted body: see 1.4.
- Stair-room bodies: 1.3 rule 2 plus the band of 1.4; segment rules unchanged (not exempted, see 1.6).
- Nested rooms (`nestedLowWalls`, :810): today only pairs with both rooms tall are resolved. B widens `only` to `tallNow ∪ nested partners of
  openRoom` (`nestedPairs(home)`), so where R is the LARGER room of a nested pair, R's wall coplanar with the smaller neighbour's wall keeps
  the low cut (`wallCut`) and the neighbour's low wall carries it; where R is smaller, R's tall wall stands next to the neighbour's low
  wall (7 cm apart on Evim, same as a stair room today). Both lists exclude R from `fadeRects` where `lowWalls` holds it (existing filter).
- Tall rooms (stair rooms) inside/next to R: they stay tall and fade as today; two open rooms side by side only happen with a stair room, and
  rule 1.3.2 then makes the selection win for the body between them.
- Two neighbouring rooms: only R opens. Selecting the neighbour swaps (R back to low, the neighbour tall); no animation (the layout effect resets and
  re-evaluates at once, as for a new wall set, :435). The body between them flips its inside with the selection.
- Walls with a room beyond them and no body (not merged): R's wall is tall like all its walls and fades by its own outward normal.

## 1.6 Fade evaluation
- R's INNER walls and its B-bodies are "facing-only": the target-segment rule must not fade them, otherwise an orbit target on the far side of R's own
  inner wall (the usual case: the target is the home centre) would hide the wall you stand in front of. `wallOccluders` gets
  `segmentExempt?: ReadonlySet<string>` (ids skip the focus-point loop; the 0.3 m near rule stays). The home passes the ids of R's walls
  (`${R}:${i}`, R's lifted-part ids) and of its bodies (`body:id`, `body:id:lift`). Rev 1.1: R's OUTER walls (the `outerWalls="tall"` lifts of R) are
  left out of that set: they keep both rules like every other room's outer wall, so a wall and its coplanar neighbour's wall fade together.
  Test: "outerWalls=\"tall\": the open room's OUTER walls are not exempt" in `HomeDollhouse.test.tsx`.
- Stairs' box rule (step 3) keeps working on bodies: its filter `r.nx === undefined` (:343) breaks (a B body now has a normal on one edge). Change it
  to `r.id.startsWith('body:')`.
- `evaluateFade(true)` runs when `fadeRects` changes, so the selection change is a new wall set: no ramp from opaque, then the 120 ms ramp
  on camera moves. `f.facing` and the `occ` hysteresis (WIP) are reset in the existing cleanup.
- Ghost alpha is 0 (WALL_GHOST_ALPHA): a faded wall is hidden, not transparent. Transparent sorting only happens during a 120 ms ramp.

## 1.7 Doors and windows on tall inner walls
Nothing is invented. Openings are the holes `extrudeRoom` and the shared bodies already cut (`homeDollhouseOpenings.test.ts`). On a tall body they
now show at their real height, through the band and the upper part (the clip splits the same geometry; jambs and the lintel are in the upper
part). The band's cap has a gap where an opening crosses `cutN`. A hall with no opening (Evim Stairs) stays closed; it opens by the facing rule.

## 1.8 Performance (phone budget of P3-6o §6)
- Extra candidates: one room's walls (~4-10) and its bodies (~2-6) at most; `wallsFacingOut` and the segment tests are O(candidates) per
  camera change (< 0.1 ms for 100 walls).
- Selection must NOT rebuild the heavy memos. Split `tall`: `baseTall` (stairs; feeds `caps`, `bodyVisuals`, `wholeLifts`, `liftRanges`,
  :784-:825 as today) and `tallNow` (feeds the Scene's clip choice, `lowWalls`, `fadeRects`, `railFadeId`). `caps` is built for R as for any cut
  room and simply not drawn while R is open (`cap && !tallNow.has(id)`). So a tap rebuilds only the opened bodies' extras (band/upper materials,
  cap) and re-renders R's `RoomMesh` (memo) and the rooms whose `lowWalls` changed.
- Opened bodies: build once per set `{body, bandMat, upperMat, cap}` in a small memo keyed by the opened-body ids, disposed in its cleanup.
  At most ~6 bodies, 2 extra draw calls each. Clip planes: R's own `Mat` drops its plane when R turns tall (three re-links the program when the plane
  count changes; stair rooms already do this).
- Gate: on the phone with Evim, orbit with R selected >= 30 fps (same as P3-6o §3); no new transparent mesh outside the 120 ms ramp.

## 1.9 Composition with the rail fade (d80788a3)
`railFadeId(part, tall, wholeLifts)` returns `body:${id}` for a rail on a body. For an opened (split) body the rail's host group is the upper part,
so it must return `body:${id}${LIFT_ID}` for a split body; pass `splitBodies` (ids with a band) and use `tallNow`. A rail on R's wall follows
`${R}:${i}` (already, via `tall.has`). Hysteresis (`previous`) needs no change: B only adds ids. Built in 1f0d6a27 / 85ab7dd3 on top of d80788a3.

## 1.10 Tests (existing style)
Engine, `packages/scene-engine/src/wallFade.test.ts` (next to `wallsFacingOut (E31)`):
- `bodyWallRects` with `inside` 'a' and 'b': one edge carries a unit normal pointing to the other face; the other edge none; mirrored (clockwise)
  polygon gives the same direction; bodies without `inside` unchanged.
- `wallsFacingOut` on a body rect: camera on the neighbour's side beyond the margin -> in; camera in R -> out; inside the margin the last state stands.
- `wallOccluders` `segmentExempt`: an exempt wall behind the target is not an occluder; still one within the near distance.
cutWalls.test.ts: `bodyBandCutY` table (one tall, both tall, lifted, one side undefined); `bodyCutY` unchanged.
Web, `HomeDollhouse.test.tsx` (fixture of "E31: outer walls", two rooms 0.2 m apart, and `evimFixture`):
- Selecting `s-a`: its four walls have no clip plane, no `wall-cap-s-a`; `s-b` keeps its plane and cap; the body gets two meshes (band clip y<=cut,
  upper clip y>=cut), a group `shared-wall-…` and one for `body:…:lift`, one `shared-cap-` at `cutN`. Deselect restores today's meshes.
- Camera on `s-b`'s side: the `body:…:lift` group goes to alpha 0 (ramp, existing `flush`/`attachFakes` helpers), the band group stays 1; camera in `s-a`:
  stays 1 even with the orbit target behind the body (exemption).
- Selecting `s-b` instead swaps which side is open; selecting a room not in `shown` changes nothing.
- Selection tap does not rebuild: `buildWallCaps` and `buildBodies` call counts unchanged between selection changes (spy as the file's engine mocks do).
- Stair room next to a cut room (Evim): the body has band + upper without selection; both-tall body has none and no normal.
- Nested pair (R larger): R's coplanar wall is in `lowWalls`.
- Lifted body with rail: whole, normal present, no band; rail host id is the body id (split body: the `:lift` id).
- Existing tests that assert "tall + cut body uncut, no cap" (:835) are updated; the rest of the file must pass unchanged.
- `tallWalls.test.ts`: no change expected (nested helper reused with a wider `only`).

## 1.11 Device test (owner, Turkish)
1. Evim, ev sayfası, 3B, "Zemin" sekmesi. Hiçbir oda seçili değilken: iç duvarlar alçak (bugünkü görünüm), dış duvarlar yüksek.
2. Listeden "Living ro" odasını seç (veya sahnede zeminine dokun): o odanın iç duvarları (komşu odalarla ortak duvarlar) yükselmeli; diğer odalar alçak kalmalı.
3. Kamerayı seçili odanın dışına, komşu odanın tarafına döndür: o duvar şeffaflaşmalı (kaybolmalı), komşu odanın alçak duvarı yerinde kalmalı.
4. Kamerayı seçili odanın içine al: iç duvarlar yerinde ve opak kalmalı, hedef duvarın arkasında olsa bile.
5. Komşu odayı seç: önceki oda alçalır, yenisi yükselir; aynı anda ikisi açık olmamalı.
6. Kapı/pencere olan bir iç duvarda: boşluklar gerçek yüksekliğinde görünmeli.
7. Merdiven odası ("Stairs"): seçmeden de iç duvarları yüksek; komşu odanın alçak duvarında boşluk oluşmamalı. Merdivenlerin kutu kuralı gereği: açık odanın içindeyken kamera ile bir merdiven arasındaki bir gövde (ortak duvar) yine de şeffaflaşabilir; bu bilerek böyle ("segment kuralları değişmedi"), hata değil.
8. Telefonda yörüngede dönerken akıcılık (>= 30 fps), titreme ve duvarın görünüp kaybolması (flicker) yok. Kaydet: fps değeri.
9. Panelin kapat düğmesi veya kat sekmesi: seçim kalkar, duvarlar yine alçak (web). Telefon: kat sekmesi değişince veya açık odaya tekrar dokununca seçim kalkar (telefonun oda paneli kapanınca ana uygulama WebView'a mesaj göndermez).
10. Telefon eşliği: telefonda dış duvarlar yüksek (webdeki gibi), kat sekmesi/panel kapatınca seçim kalkar.

## 1.12 Requirement traceability (E31 / E32 owner list)
| Owner requirement | Commit | Test |
|---|---|---|
| Levels pinned to the ground | 95a24408 (merge of the walls branch) | overview/level tests of that merge (HomeOverview, overviewStage tests) |
| Floor 1 outer walls do not block the view | 95a24408; tall/outer wall fade: walls-branch e31 commits | `HomeDollhouse.test.tsx` "E31: outer walls at full height", "Evim: the outer walls fade while the camera sees their outer side" |
| Merdivenler and room lists in Genel bakis | ca9f489e | HomeDetailPage tests (lists) |
| Stair moves only by drag | ca9f489e | stair editor / HomeDetailPage tests |
| Wall handrail fades with its wall | d80788a3 | `HomeDollhouse.test.tsx` P3-6m `railFadeId` tests |
| Jitter hysteresis | d80788a3 | `wallFade.test.ts` `previous`; "keeps a hidden wall hidden through the hold margin" |
| Inner walls B (open room) | 1f0d6a27, 85ab7dd3 | "P3-6p: the selected room opens", "P3-6p: the open room fades ...", `wallFade.test.ts` / `cutWalls.test.ts` |
| Phone parity (tall outer walls, selection clears) | rev 1.1 (uncommitted at writing) | `EmbedHomeView.test.tsx` |
Test names are the handles; the exact commit-to-test mapping of the overview rows must be confirmed against the merge before the retest.

## 1.13 Out of scope
Per-wall heights animation, no-selection behaviour (part 2), the stair editor opening other rooms, a user toggle, the overview (`HomeOverview` keeps
its stage cut), ceilings, any data change.

# Part 2 — A (later): depth section for the no-selection view

Idea: an inner wall is tall when its midpoint lies BEYOND the orbit target seen from the camera (signed plan distance along the camera->target
direction, `s = dot(mid - target, dir) > 0`), low otherwise. No transparency. Needed, in rough order:
- A per-wall cut height instead of one clip plane per room: each inner wall/body gets its own height state (clip plane of its own, or a scaled mesh) and
  its cap per wall (today one cap mesh per room, `buildWallCaps`; bodies already have their own). Cap and band move together with the cut.
- A calm ramp: hysteresis band around `s = 0` (e.g. +-0.5 m), height eased over ~250 ms (the ramp of `fadeStep` generalised to heights), walls only change
  when the camera or target moves past the band; never while the user holds still.
- Long walls along the view direction: decide by the midpoint of each SEGMENT of the wall (split at ~2 m) or by the nearest end, so one long wall does
  not hide its neighbour room.
- Selection overrides: B's open room stays tall regardless of `s`.
- Cost: per-wall plane updates each camera change (< 100 walls), re-rendering materials with `needsUpdate` only when a wall crosses its band.
- Test: pure `innerWallHeights(camera, target, walls, previous)` in the engine plus web ramp tests.
- The eased height must be a per-wall uniform or scale, NOT a change in the number of `clippingPlanes` (three re-links the program when the count changes, a hitch
  per wall).
- "Never while the user holds still" is a test (no height change and no frame requested without a camera or target change).
- LV-8c (`renoda-lv-specs`, feature/lv-8c-closed-faces, cedef1f4) adds `raisedWallCaps` / `droppedCeilingWallCaps` to the `extrudeRoom` output and leaves
  `HomeDollhouse` / `homeDollhouse.ts` alone on purpose. After the LV-8c branch lands, `homeDollhouse` should adopt them for the open room (a raised floor's
  side shows open when R's tall wall fades). Owner: P3 window.
Owner answers for A: Q2 below (acceptable with a hysteresis band and a 250 ms ease).

# Review pass 2 (critical read of rev 1) and fixes applied above
1. A body has two rects under one id; first draft gave both a normal: it would fade from both sides. Fixed (1.3: one edge only).
2. `r.nx === undefined` (:343) used to mean "is a body"; a normal on a B body drops it from the stairs' box rule. Fixed (1.6).
3. Target-segment rule would hide the wall you look at from inside R (target beyond it). Fixed with `segmentExempt` (1.6). Rev 1.1: the exemption covers only R's
   inner walls and bodies; R's outer walls keep both rules (they used to differ from the neighbours' coplanar outer walls).
4. A faded stair-room body would leave a hole in the low neighbour; the band (1.4) generalises to every one-tall-endpoint body and changes one existing test.
5. Rebuilding `caps`/`bodyVisuals` on every tap would drop frames on 17 rooms: split `baseTall`/`tallNow` (1.8). `bodyVisuals` materials carry the base clip, so opened
   bodies need their own materials (1.8); otherwise the base clip (taller cut) would hide the band's top.
6. The band cap built for the body's default height has wrong door gaps: rebuild at `cutN` (1.4). Cap z-fights an opaque upper part: `polygonOffset` (1.4).
7. WIP `railFadeId` would attach a rail to the band (never fades) of a split body: handled in 1.9. The WIP is uncommitted: B must be rebased on it, or the 1.9 change moves to that commit.
8. Nested pair with R larger: R's tall wall duplicates the neighbour's low wall; `only` set widened (1.5). Remaining: R smaller leaves two walls 7 cm apart (as stair rooms today).
9. Not verified here (needs a run): that three re-links the program when R's `clippingPlanes` prop goes to undefined without `needsUpdate` (stair rooms do it today, E31 tests
   pass); that `bodyCapFor` at `cutN` matches the band's section for bodies shorter than the room (cap uses body extent). First task of the build: both as web tests.
10. Deselect: chips never toggle; on the web the panel close button and a level tab clear the selection; on the phone a level tab and a second tap on the open room do (1.11 step 9).

# Owner answers (2026-11-14)
1. B first, then A (B built; A stays Part 2).
2. A is acceptable with a hysteresis band and a 250 ms ease.
3. The phone room view opens the selected room too (done, rev 1.1: `outerWalls="tall"` and selection clearing).
4. When a tall inner wall fades, keep the low band (as built).

## Addendum 2026-11-15: the host can clear the selection
Two bridge messages, no fields: host to web `homeRoom/deselect` (sent when the user dismisses the room's action sheet on the phone) and
web to host `homeRoom/cleared` (sent whenever the web clears a selected room: second tap, level change, or the host's deselect). Earlier
text in this spec that says the host sends nothing on panel close is superseded. Classic dollhouse only: in the overview a selected room
is stage state and `homeRoom/deselect` is a no-op there.
