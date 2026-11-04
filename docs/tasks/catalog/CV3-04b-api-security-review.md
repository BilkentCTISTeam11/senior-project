# CV3-04b — independent API and security review

Scope: the server attack surface of `git diff 24b38ff3~1..4e708d8b`. That covers the CV3-04a run-parts engine
(24b38ff3), its review fixes (cfd62990) and CV3-04b run cost lines, `CostResponse.runLines` and the perf-seed run parts
(4e708d8b). Reviewed against [CV3-04-run-parts.md](CV3-04-run-parts.md) rev 2.1. Reviewer: Application Security
Engineer sub-agent, 2026-11-04. Read-only apart from this file. No e2e, no servers, no databases.

Evidence:

- Unit suites: `scene-engine` `src/runs` 162/162; `apps/api` `prisma/dev/perf-kitchen.test.ts` +
  `src/rooms/designs-capabilities.spec.ts` 37/37.
- Throwaway engine probes under the session scratchpad (`sec04/trim.probe.test.ts`, `share.probe.test.ts`,
  `perf.probe.test.ts`, outside the repo). They call the real `runParts`, `validateScene`, `summarizeCost` and
  `applyRunPoses` with the frozen Renoda line catalogue (`parts.testkit`). `convexPolygonsOverlap` is wrapped with a
  call counter that throws after 3–5 M calls, so a runaway loop shows up as an error instead of hanging the probe.

## Verdict: CHANGES REQUIRED (one HIGH, fix before merge / before `CUSTOM_FURNITURE_ENABLED` is on anywhere)

The new paths are bounded at realistic sizes. In the worst case I could build (400 items, 8 runs with corners, plinth
and cornice, 40 recessed sinks, 724 parts), `runParts` took about 20 ms and `summarizeCost` about 20 ms. The new issue
codes are bounded per run, corner or guest. `runLines` carries no price and no vendor. It shows nothing on the public
share that the share's scene and published catalogue do not already show, and inquiry snapshots never carry it. The
capability and flag rules hold for `worktop`, and the perf-seed DB gate is unchanged.

One HIGH: the open-corner worktop trim (`trimClear`) is a bisection that never ends when a run's coordinates are larger
than about 6.9·10¹⁰ m. Room polygons have no upper bound on their size, so a signed-in user can hang the single API
process with one `POST /check`. A design stored before such a room edit hangs every `GET /designs/:id` and every
anonymous `GET /public/shares/:token` too.

## Findings

### 1. HIGH: unbounded bisection in `trimClear` freezes the event loop (CWE-835) — fix before merge

- Where: `packages/scene-engine/src/runs/parts.ts:405-419` (`trimClear`, inside `runParts`), the loop
  `while (Math.abs(good - bad) > 1e-5) { const mid = (bad + good) / 2; … }`.
- Why it does not end: once `|u| ≥ 2³⁶ ≈ 6.9·10¹⁰`, two adjacent doubles are more than 1e-5 apart (one ulp is about
  1.5e-5). When `bad` and `good` are adjacent, `mid` rounds to one of them, nothing changes, and the loop condition stays
  true forever. The loop has no iteration cap.
- How the input is reachable: `Vec2Schema` is only `.finite()` (`packages/scene-schema/src/index.ts:35`). The room DTO
  checks finiteness and count only (`apps/api/src/rooms/dto/room.dto.ts:335-340, 461`). `buildDocument` checks
  degeneracy, self-intersection and minimum area, then shifts the polygon to the origin
  (`apps/api/src/rooms/rooms.service.ts:576-592`). Nothing caps the size, so a 4·10¹¹ m wall is accepted. A run with
  `fixedEnd: 'END'` puts its members at `u ≈ wallLength` (`runOffset ≤ 30` is measured from the far end).
- Probe (`trim.probe.test.ts`, `share.probe.test.ts`): the `cornerRoom` layout (wall 0 → vertex → wall 1). It has two
  BASE runs `p` (END-fixed, member at offset 0.4) and `q` (member at 0), corners linked, and a 120° or 135° vertex, so
  the worktop corner opens and the joiner gets trimmed. The room is scaled by K:
  - K = 1 and K = 10¹⁰: 18 overlap calls, under 1 ms.
  - K = 10¹¹, 10¹², 10¹³: more than 5,000,000 calls, aborted by the counter (2–5 s just to reach the cap, without
    the cap it never ends).
  - `summarizeCost(…, room, templates, dims)` (the share and GET path) and `validateScene` both run away at K = 10¹¹.
  - `validateScene` with an empty precomputed `runParts` finishes in 0.5 ms on the same room, so the hang is new in 04a.
    Before this diff the share and GET cost path did no run-engine work.
- Exploit paths (all need `CUSTOM_FURNITURE_ENABLED` on and a free account):
  1. `POST /rooms` with the huge polygon, then `POST /designs/:id/check` with the two-run scene and
     `X-Scene-Capabilities: custom-furniture-v1`. `check` → `evaluate` → `validateScene` → `runParts` → hang. One
     request blocks the Node process until the liveness probe kills it, and repeating it keeps the API down.
  2. Persistent poison: save an ordinary kitchen in a normal room, then `PATCH /rooms/:id` with the same polygon scaled
     up. A room update re-validates no design, and the wall ids are kept. From then on, every `GET /designs/:id` and
     every anonymous `GET /public/shares/:token` (throttled to 60/min per IP, but one request is enough) hangs.
     `shareView`'s try/catch only covers `normalise`, and it cannot catch a loop anyway.
- Fix (this branch):
  1. Bound the loop: `for (let i = 0; i < 64 && Math.abs(good - bad) > 1e-5; i++) { const mid = …; if (mid === bad ||
     mid === good) break; … }`. That is 64 halvings of any finite span, which is more than the 1e-5 precision needs.
  2. Regression test in `parts.test.ts`: the 120° `L(…)` corner with the room scaled by 1e11 returns quickly (assert
     the WORKTOP_CORNER_OPEN warning and a wall-clock bound, or count iterations).
  3. Defence in depth (pre-existing gap, ClickUp if not done here): cap room extent in `buildDocument` / `validatePolygon`,
     for example every coordinate ≤ 1,000 m after the origin shift (400 `POLYGON_INVALID`). Optionally also cap it in
     `RoomDocumentSchema`, after checking stored rooms. Every other geometric routine in the engine then gets the same
     guarantee.

### 2. LOW: the run engine runs twice per save, check and GET, and the share cost path has no failure guard

- `apps/api/src/rooms/designs.service.ts:744-753` (`evaluate`): `validateScene` computes `runParts`
  (`validation.ts:1031`). `summarizeCost` → `runCostLines` (`runs/runCost.ts:617-619`) then runs `deriveRuns` and
  `runParts` again on the same scene. In the worst case measured (400 items, 724 parts) that is about 2 × 20 ms per
  request: acceptable, but doubled for nothing. The `runParts` option the 04a review added (mn4) is the hook to reuse
  the result.
- `shareView` (`designs.service.ts:455-475`) logs and survives a `normalise` failure (03b review m2). The new
  `summarizeCost → runCostLines → deriveRuns/runParts` call next to it is not guarded, so any throw in the engine on a
  stored scene now turns the public share into a 500. I found no throwing input. The non-null assertions (`l.frame!`,
  `m.pose!`, `layout.runs.get(runId)!`) are all reached only on guarded paths. But it is new engine work on an
  unauthenticated path.
- Fix: let `runCostLines` accept a precomputed `{ scene, layout, result }` and pass the validation's result from
  `evaluate`. In `shareView`, wrap the run-line computation: on error, `runLines: []` and the same class-only log as
  `normalise`.

### 3. INFO: checked and found sound

- **Termination and degenerate input.** NaN and ±Infinity are refused by the schema (`.finite()`); a 1e400 literal
  parses to Infinity and is rejected. `splitWorktop` has a 64-iteration guard, and at most 9 slabs fit in a 30 m run.
  `cutIn` returns null for parallel lines (`|vw| < 1e-9`). `cutsCross` / `cutValid` fall back to square ends.
  `mergeRole` is O(cells × members) per run, at most 60 × 60. `worktopJoints` is O(P²) over worktop pieces. With 724
  parts the whole `runParts` call stayed around 20 ms. Cutouts are carried as rectangles; no polygon splitting happens
  on the server (`partsMesh` is web-only). Apart from finding 1, no loop that fails to end was found.
- **Issue amplification.** `RUN_PART_INVALID`: at most 3 per run (8 runs → 24). `WORKTOP_CORNER_OPEN`: at most 1 per
  checked corner (WORKTOP role only). `WORKTOP_CUTOUT_UNCUT`: at most 1 per guest of an `inRun` host, and guests are
  bounded by the slot cap. All are linear, and `PLACEMENT_BLOCKED` still truncates to 10. The `check` truncation gap
  from 03b finding 1 is pre-existing and not made worse here.
- **New field `KitchenRun.worktop`.** It is `.strict()` (an upstand is refused), and `finish` is `ConfigOptionIdSchema`
  `^[a-z0-9_-]{1,40}$`. That regex does admit `__proto__`, `constructor` and `prototype`, but on the server the id is
  only compared through `Array.some`/`find`, `Set` membership and template strings
  (`structural.ts:704-723`, `customFurniture.ts:196-203`, `parts.ts:276-287`). It is never used as an object key, so
  there is no prototype pollution. The web `cabinetLookOf` lookup is keyed by the admin-controlled `materialKey`,
  checked with `includes`. The issue `details.id` echoes at most 40 safe characters.
- **Public share leaks.** `shareView` filters `templates` and `dims` to published products
  (`designs.service.ts:469-473`). A run whose members are all unpublished has no `lineId` and is skipped
  (`runCost.ts:628-629`). A cutout `categorySlug` comes only from published dims. `finish` is the scene's own value
  (already public in `design.scene.kitchenRuns`), the member's front finish (public in the scene), or the line's first
  **visible** worktop option, so no hidden option id appears unless the scene itself names it. There is no price, no
  vendor, and nothing in `total` (the e2e test asserts `total` and `vendors` are `[0, []]`). `lineId` already appears
  in `configuredLines`.
- **Inquiry snapshots.** `messaging.service.ts:366-389` calls `summarizeCost` without templates (so `runLines` is `[]`
  and no engine work runs) and builds an explicit snapshot that has no `runLines`.
- **Capabilities and flag.** `requiredSceneCapabilities` (`capabilities.ts:20-28`) needs v1 + v2 for any run with
  `worktop`. The server checks every required key against both the stored and the submitted scene
  (`designs.service.ts:483-491`), so a v1-only client gets 409 on a worktop scene and also on overwriting a stored v2
  scene. A v2-only client misses v1 and gets 409. Unknown keys are ignored. `changedCustomFurniture` compares runs by
  their full stable JSON, so a worktop change is a flag-gated change (422 when off), and an unchanged one is not. The
  copy-invite accept path refuses any CV3 scene while the flag is off (`sharing.service.ts:246-255`).
- **Hidden finish downgrade.** `runFinishes` in the baseline (`customFurniture.ts:502-508`) only softens the exact
  `runId:field:id` that was stored. A switch to another hidden id is still a BLOCK (covered by e2e).
- **Error responses.** No new error body. `RUN_PART_INVALID` reaches the client only through the existing truncated
  `PLACEMENT_BLOCKED`.
- **Perf seed.** `perfSeedGate` is unchanged (`apps/api/prisma/dev/perf-kitchen.ts:395-424`; query-override refusal
  and resolved-host check intact; its tests pass). The new `perfWorktopIds` DB read runs only inside `seedPerfKitchen`,
  after the gate. Saving with v1 + v2 there is correct, and a line without the worktop options fails with a clear error
  instead of saving a BLOCK.

## Required before merge

1. Finding 1, fixes 1–2: a bounded bisection and its regression test. File fix 3 (room extent cap) on ClickUp if it is
   not done in this branch.

## Recommended

2. Finding 2: reuse the validation's `runParts` in the cost path, and guard the share's run lines.

## 03 huge-coordinate check (3426b625)

Requested before the CV3-01a..03 PR to `main`. The question: does the 03-era engine, without any 04 code, have a loop
that never ends, or work that grows faster than linearly, on rooms up to about 10¹¹ m and beyond? The rooms have no
extent cap, so that size is accepted. The code was tested in a detached worktree of `3426b625` under the scratchpad
(`sec04/wt-03`, removed afterwards). `@keyif/scene-schema` was aliased to that worktree's own `src`.

**Verdict: no blocker for the 01a..03 PR.** Nothing failed to end, and nothing grew faster than linearly.

- **Static check.** `runs/*.ts` (`sweep.ts`, `corners.ts`, `layout.ts`, `ops.ts`, `frame.ts`, `structural.ts`,
  `issues.ts`, `walls.ts`, `openings.ts`), `carcass/*`, `wallIds.ts`, `wallReproject.ts`, `structures.ts` and
  `validation.ts` contain no `while` loop and no float-stepped `for` loop.
  - `sweepInterval` / `sweepClear` are closed-form separating-axis sweeps, a fixed number of axes per polygon pair.
  - The only queue loop is the walkway BFS (`walkway.ts:115`), which existed before 03. Its grid stayed cheap on the
    huge rooms.
  - The carcass code works in module-local coordinates, bounded by the template ranges, and never sees room
    coordinates.
- **Dynamic check** (`sec04/p03/huge03.probe.test.ts`):
  - **Scenarios, 64 in all:**
    - L corners at 45/60/80/90/100/120/135/150/170°, combining base, L-corner, blind, wall and wall-corner modules
      with gaps.
    - A four-wall U with wall runs: 360 members, blind corners.
    - Each scenario scaled by K = 1, 1e8, 1e10, 1e11, 1e12, 1e13 and 1e15.
  - **Steps run on each:** `applyRunPoses`; `validateScene` with walkway and with
    `customFurnitureBaselineOf` + `runGeometryBaselineOf`; `summarizeCost`; `reconcileWallIds` (the polygon rescaled);
    `reprojectWallItems` (the room rescaled ×1.3).
  - **Result:** every call finished. Worst times over all scenarios and scales: `validateScene` 53–67 ms (the 360-member
    U), `applyRunPoses` ≤ 6 ms, `summarizeCost` ≤ 3 ms, `reconcileWallIds` / `reprojectWallItems` < 0.5 ms. Timing does
    not depend on K. The overlap-call counter (aborts at 20 M) never fired.
- **Accuracy, not availability (LOW, ClickUp).** At huge scales the geometry stops being meaningful. Issue counts
  drift: the U gives 545 issues at K = 1, 590 at 1e10–1e13 and 1,125 at 1e15. That stays linear in the member count
  and truncated in `PLACEMENT_BLOCKED`. It is the same pre-existing gap as finding 1 fix 3: rooms have no extent cap.
  - Fix: cap coordinates (for example ≤ 1,000 m after the origin shift) in `rooms.service.ts` `buildDocument` /
    `validatePolygon`, with 400 `POLYGON_INVALID`.
  - This is not needed for the 03 PR, but it should land before or together with 04, where finding 1 showed that an
    unbounded room size turns into a hang.
- **Not covered:** partition (structure) runs at huge scale were not built in this probe. Their geometry uses the same
  frame and sweep code, and the static check of `structures.ts` found no iterative loop.

## Re-check (0f4b4f13)

Read-only re-check of the fixes for findings 1 and 2 at `HEAD` = `0f4b4f13`. The probes ran against the main
worktree's source, with `@keyif/scene-schema` aliased to its `src` instead of rebuilding `dist`, so the code under test
is exactly `HEAD` and no build artefacts were written. Unit suites: `scene-engine` `src/runs` 172/172; `apps/api`
`src/rooms` + `perf-kitchen.test.ts` 99/99.

**Verdict: findings 1 and 2 are resolved.** Nothing new found. Finding 1's room-extent cap (fix 3) and the 03 accuracy
note stay open as ClickUp hardening.

- **Finding 1 (HIGH) — fixed.**
  - `trimClear` (`packages/scene-engine/src/runs/parts.ts:395-424`) now does at most `TRIM_STEPS_MAX` = 64 halvings
    and breaks when `mid === bad || mid === good`.
  - The corner-crossing pass (`parts.ts:643`) is capped at `plans.length + 1` passes. Each pass only empties a
    plan's cuts, so it would end anyway; the cap is a belt-and-braces bound.
  - Re-run of `trim.probe.test.ts`: 45 scenarios (100–170° corners, five offset sets, K up to 1e13), all ≤ 4 ms. The
    former runaway cases (120° and 135°, `p` at 0.4, K ≥ 1e11) now take 8–16 overlap calls instead of more than 5 M.
  - `share.probe.test.ts` at K = 1e11: `summarizeCost` 0.6 ms, `validateScene` 0.7 ms.
  - New `flow.probe.test.ts`: the `evaluate` flow (`customFurnitureBaselineOf` → `deriveRuns` with the run memory →
    one `runParts` → `runCostLinesOf` + `validateScene({ runParts })`) and the share's `summarizeCost`. Run on 80–170°
    corners at K = 1 … 1e15: worst 7.6 ms, no error, `WORKTOP_CORNER_OPEN` still reported.
- **Finding 2 (LOW) — fixed.**
  - `evaluate` (`apps/api/src/rooms/designs.service.ts` ~755-780) computes `runParts` once and hands the result to
    both `validateScene` and `runCostLinesOf`.
  - It derives with `baseline.runPoses`, the same memory `validateScene` uses (`validation.ts:744`), so the
    precomputed result matches the layout the validation builds.
  - `shareView` (~473-488) computes the run lines inside a try/catch that falls back to `[]` with a class-only log.
    Poses come from the whole catalogue (what the share shows); parts, line ids and cutout categories come from the
    published `templates`/`dims` only.
  - `runCostLinesOf` takes the line id from the passed (published) templates, not from the layout, so on the share a
    run with only unpublished members gives no line.
  - Worst-case cost unchanged (400 items, 724 parts: `runParts` ~19 ms, `validateScene` ~64 ms), and now computed
    once per request.
- **Loop audit of the 04a/04b code — confirmed.** In `runs/parts.ts`, `runs/runCost.ts`, `runs/partsMesh.ts`,
  `carcass/plan.ts` and `runs/structural.ts`, only three loops are not plain index loops:
  - `trimClear`: 64 steps and stop when the midpoint no longer moves.
  - The crossing pass: capped at `plans.length + 1` passes.
  - `splitWorktop`: 64-iteration guard.

  Everything else is a bounded `for … of` or an index loop over parts, cells, members or rects. The new `touch` in
  `runCost.ts` checks 4 × 4 edge pairs per piece pair, inside the same O(P²) `worktopJoints`. That stays linear-small at
  the measured 724 parts.
- **Still open (ClickUp, pre-existing):** cap room extent in `buildDocument`/`validatePolygon` (finding 1 fix 3, and
  the 03 accuracy note).
