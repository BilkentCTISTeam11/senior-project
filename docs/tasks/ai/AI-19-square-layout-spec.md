# AI-19: square, architect-like layouts (phone test round 3)

Status: draft rev 1 (2026-11-03). Source: owner phone test step 22 ("Ürünleri yerleştirmede başarısız"; plan view
IMG_0903: dining chairs and the berjer at 45°, bar stools around the dining table, sofa off the west wall facing east with
the coffee table behind it). Read-only diagnosis with file:line: scratchpad `phone3/diag/` (receipt
01a1a05e…, room, zones, resolve.ts). The run had 16 floor items (no chunks), no warnings, every item placed — the layout
itself is wrong. AI-18 (seat never turned away from its TV) is in progress and lands first; AI-18 rev 2 deferred the
living/dining separation to this task.

## Changes

### A. Dining chairs square to the table (scene-engine `candidates.ts:327-351`)
For `relation.pair?.rule === 'seat'` try first the angle toward the closest point of the target footprint (the side's
inward normal), then the centre angle. Long-side chairs face the table square; end chairs face it along the axis; the
half-pitch chair is no longer sideways. Round tables keep the centre angle (closest-point normal = radial).

### B. Bar stools need a host (API + scene-engine)
- API: drop `tabure`/`bar-taburesi` slots when no counter/island/bar-table slot is placed or planned (new honest reason,
  e.g. `HOST_MISSING`, web tr/en locale), set where `dropped` is filled (~`pipeline.ts:516`).
- scene-engine `groups.ts:85`: BAR_STOOLS (`effective.ts:322`) do not join the dining group by kind; only an explicit
  edge (beside/facing a counter) groups them.

### C. Axis-snapped facing (scene-engine `candidates.ts:342`, `:330`)
For a `facing` target, try the nearest quarter turn first when it stays within the viewing tolerance
(`VIEWING_ANGLE_RAD`, AI-18), then the exact angle. A `beside` item (lamp, side table) does not copy a diagonal
neighbour rotation; it snaps to the nearest wall-parallel quarter turn.

### D. Living area keeps its wall and stays apart from dining (prompt + code)
- Relations prompt: when the brief puts the living area "near/along" a named wall, the sofa or the TV takes that wall
  (one of them `against` it); living and dining zones must not overlap; the dining group never sits between the sofa and
  the TV.
- Code check (pre-solve, deterministic, after AI-16 A / AI-18 EXT): if the seat–TV viewing corridor (seat front →
  TV) intersects the dining group's zone/anchor footprint, prefer re-target options that keep the corridor free (reuse
  livingPairRetarget/floatingSeatRetarget options; keep only with the same guards). Compare with prompt-only in
  validation (A/B on h4).

### E. Review text (web)
- `editor.ai.unplaced.NO_MATCH` neutral: tr "Uygun ürün bulunamadı", en "No suitable product found"; budget wording only
  from the `PRICE_WINDOW` cause. When a cause exists, show the cause label.
- `AiReview.tsx:551`: show the category's display name, not the raw slug.

### F. Observability
Env-gated layout-input capture on the dev/phone API (`AI_CAPTURE_LAYOUT_DIR`, reuse the eval layout-capture serialiser),
off by default, never in production config; no user text beyond what the receipt already stores. Lets phone runs be
re-solved at $0.

## Validation
api, scene-engine, web suites + tsc; `--gate` replay e10e (+ e9c0 informative); seat-facing metrics; new metrics: share of
chairs within 5° of square to their table, items at non-axis angles (expect ≈ 0 except intentional diagonals), bar
stools without a host = 0. $0 re-solve of the phone receipt reconstruction (phone3/diag) and the h4 captures. Live: h4
(prompt D on vs off) + 1 dining room + 1 bedroom, actual ≤ $0.03. Evidence `AI-19-validation.md`.

## Rev 2: architect review resolution (2026-11-03) — overrides the sections above

Approve with changes; all 12 required changes adopted:
1. The phone re-solve (phone3/diag/resolve.ts) does NOT reproduce the receipt (relations were not stored); diagnosis is a
   hypothesis until a captured phone run (after F) confirms it. Re-baseline on HEAD with AI-18.
2. Reference symbols, not line numbers.
3. One pure helper `preferredFacingAngle` (effective.ts): seat/ring pairs → inward normal of the nearest pairGeometry
   segment (deterministic tie order: long side, front before back); otherwise exact angle snapped to the nearest quarter
   turn within `AXIS_SNAP_RAD` (≤ 15°).
4. Used by relationAngles (first candidate), candidateScore's facing key, the facing post-pass, and the cohesion seat /
   armchair predicates. F1, F3, viewingOf and VIEWING_ANGLE_RAD stay on the exact angle. A covers `ring` too.
5. No round-table clause; no `beside` snap (measure remaining non-axis items after A/C first).
6. B API: drop next to the BED_HAS_HEADBOARD drop (pre-solve, after selection); a host counts only if an instance
   survived selection/density or already stands in the room; dropped stools are not priced.
7. B tabure: drop only when no host and the dining table already has seats of another category; never pinned/moved.
   Orchestrator default (owner may override): hosts = tezgah, mutfak adası/ada, bar masası (and a placed mutfak-dolabi
   run); `tabure` stays a generic stool otherwise.
8. B scene-engine: only roleIn/KIND_ROLES change; BAR_STOOLS shared from kinds.ts; groupTypesOf unchanged (pinned test,
   AI-17b chunks read it).
9. D: concrete prompt rule in zone ids (dining table and sofa/TV pair in non-overlapping zones, never z-centre with the
   pair's zone); `viewCorridorBlocked` only as a metric; existing ai15/16/17-h4 captures are the prompt-off arm; live:
   2 prompt-on h4 + 1 dining + 1 bedroom, cap ≤ $0.05.
10. E: all four slug sites in AiReview use category names (fallback slug); HOST_MISSING tr/en.
11. F: observer adapter on `ports.observe.layout`; serialiser moved to src (eval re-exports); LayoutInput only (no brief
    or room names); fail closed in production (config test); absolute dir outside the repo; not in infra templates;
    async best-effort; hashed/proposal-id file names; keep last 50. Each limit tested.
12. Validation: replay after A, after C, after B-engine separately (rotation-only vs position diffs); gate deterministic
    486/486, essentials lost 0, no input drops an item, AI-18 seat metrics not worse; metrics: chairs within 5° of
    square, ring armchairs off-axis, coffee table behind its sofa = 0, stools without a host = 0.
Commit order: F; (optional owner phone rerun with capture); E; A + replay; C + replay; B engine; B API; D + metric + dist;
spec/validation docs. Starts after AI-18's final commits.

## Rev 3: AI-18 open issues added (2026-11-03)

From AI-18-validation.md (live ai18-h4 and $0 re-solves):
G. Secondary seat slot: a second seat facing the same TV (berjer) must not take the main seat's front-of-TV spot; it
   gets a flanking slot (side of the coffee table / beside the main seat, angled toward the TV within the viewing
   tolerance). Live h4: sofa at 0.92 m with the berjer behind it; c15 diagonal sofa.
H. Curtain vs TV under a window: a TV unit placed under a window with a planned curtain must not cost the curtain. The
   owner accepted possible glare, so the TV may stay under the window, but the curtain strip (rail depth in front of the
   window) wins: the TV unit is pushed out of the strip or picks another span on the wall; if impossible, prefer a TV wall
   without a curtained window. Live h4: west curtain NO_FIT (ITEM_OVERLAP).
I. A berjer with `facing` TV and no coffee table near (ai15-h4b, 110° off) is covered by F1; verify after A/C/G.
Validation adds: main/secondary seat geometry metrics (secondary seats never between main seat and TV, never in the
main seat's front slot), curtains placed on all curtained windows with a TV on that wall.

## Rev 3 implementation notes: G and H design (2026-11-03, before coding; reviewed by the independent reviewer)

### G. Secondary seats flank the main seat (scene-engine `effective.ts`)
- Cause (ai18-h4 capture): sofa and berjer both `facing` the TV with no positional field; both get the E9b `front` pair (TV front
  + `viewGap`) and compete for one point; whichever is solved first takes it (live: the berjer, so the sofa ended 0.92 m from
  the TV with the berjer behind it).
- Main seat per focal target: among the seating items whose model relation is `facing` that TV (or that the TV faces), the largest
  footprint, then the smaller id (the R1b `seatsFirst` order, so it is the seat a free TV aims at).
- A secondary seat (another of those seats) that has no positional field and whose effective pair, after the group defaults, is the
  E9b `front` pair towards that TV (or no pair because the TV is free, R1b) gets a new pair rule `flank` with target = the main seat:
  candidate points level with the main seat beside its two ends (right, then left; gap `PAIR_OFFSETS.flankGap` 0.3 m between the
  footprints, backs aligned), measured by the residual like the other pairs; an order-only `after` edge on the main seat (never a
  dependency). A ring default (armchair around a coffee table) and every model position stay as they are.
- Rotation: `preferredFacingAngle` for a `flank` pair returns the main seat's own rotation (parallel, square) when the TV lies
  within `VIEWING_ANGLE_RAD` of it from the flank point, else the exact angle to the TV (angled towards it, the one intentional
  diagonal); F1 keeps judging the exact angle, so a flanking seat is never turned away.
- Never between the main seat and the TV and never in its front slot (metrics `secondary between`, `in front slot`). Not changed:
  `livingPairRetarget`/EXT (they move the main seat; the secondary follows through its pair on the re-solve).

### H. A curtained window wins over the TV unit (scene-engine `candidates.ts`, `scoring.ts`)
- Cause (ai18-h4): the TV unit (1.8 x 0.45 m = 0.81 m²) is below `CURTAIN_STRIP_LARGE_M2` and `centeredOn` its wall (point-pinned),
  so neither the strip-aware candidate order nor the ranked `windowFront` key applied; it took the window span and the code-placed
  curtain then failed `NO_FIT` (`ITEM_OVERLAP`).
- Rule: a FLOOR `focal` item (TV unit, floor TV) always treats the curtain strips of this solve as large furniture does: its wall
  samples inside a strip rank after every clear sample (all candidate walls), and its strip area is a ranked key with
  `windowFront`, even when it is `centeredOn` the wall (the centre residual then only orders the clear spans). So it is pushed out
  of the strip along its wall; a wall-default TV (no named wall) prefers a wall without a curtained window first. A TV on a named
  wall whose clear spans are all too short stays in the strip (the model's wall is never overridden; the curtain may then still be
  `NO_FIT`, reported).
- Glare is accepted by the owner, so a TV under a window without a planned curtain is unchanged.
- Validation: replay with step diff; metric `TV-wall curtains placed` (curtained windows on a wall with a TV) and the $0 ai18-h4
  re-solve (west curtain placed).
- Amendment after the first $0 re-solve (still before the H2 code): ai18-h4's west wall is 3.12 m with a 1.2 m window; the centred
  1.69 m curtain leaves at most 0.78 m clear, so the strip ranking alone cannot save the curtain. As the spec asks ("if impossible,
  prefer a TV wall without a curtained window"), `tvWallYields` (effective.ts): a FLOOR TV request whose model named wall has no span
  clear of this solve's curtain strips as wide as the TV yields that wall (`against` / `centeredOn` wall removed from its effective
  relation, `yieldedWall` set): it becomes a free TV (wall default; strip spans of every wall rank last), it is placed first (no
  R1b/E9b focal pair) and its seats follow it through the E9b `front` pair (`viewGap`). Only with a planned curtain on that wall;
  this is the one place the solver drops a model wall, and only for the curtain the plan carries. The curtain strips moved to
  `curtainStrip.ts` (no import cycle).
