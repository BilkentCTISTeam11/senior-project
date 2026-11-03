# CV3-03a code review: run engine, ADR-03-1 schema, run validation

Commit: `325f7983` on `feature/cv3-01a`. Spec: [CV3-03-run-engine.md](CV3-03-run-engine.md) rev 2 (part 03a, §3–§6,
§10, §11, §15). Architect review: [CV3-03-architect-review.md](CV3-03-architect-review.md). Reviewer: independent
code-review sub-agent. This was a read-only review. No source, DB or e2e was touched.

**Evidence**
- `pnpm --filter @keyif/scene-schema test`: 207/207 pass.
- `pnpm --filter @keyif/scene-engine test`: 849/849 pass.
- `typecheck` is clean for both packages.
- The findings marked "probed" below were reproduced with a throwaway vitest file outside the repo
  (`scratchpad/rv/probe.test.ts`). It imports the real `validateScene`, `runGeometryBaselineOf` and the run testkit.
- API e2e was not run (out of scope for this review).

## Verdict: changes requested

The engine is in good shape:
- The frame, I5 poses, top alignment with the ceiling clamp, the rigid I6 carry, the I9 guard and `sweepClear` are
  correct.
- The corner closed forms reproduce (0.600/0.655/0.602/0.079/0.055/0.0048).
- The S/G split and the `itemIssues` factoring are clean.
- The schema is strict and bounded, and zod 4 rejects non-finite numbers.

The B1/M1 claim ("a room edit on unchanged run content never refuses autosave, and a new invalid state still blocks")
does not yet hold:
- **one Blocking hole:** surface and recess guests on run members;
- **three Major problems:**
  - the issue keys are too coarse in one direction: new states slip through as WARNINGs;
  - the issue keys are too fine in the other: deleting members blocks;
  - a valid mirrored butt joint is a BLOCK.

## Blocking

**B1. A room edit makes SURFACE (and recess) guests of run members an unsoftened `ANCHOR_SURFACE` BLOCK.** (probed)
- **Where:** `validation.ts:741-790` (the SURFACE branch), `runs/layout.ts:207-227` (I6 carries slot guests only),
  `validation.ts` `RUN_SOFTENED_ITEM_CODES`.
- **Cause:** `validateScene` derives member poses, but a SURFACE guest whose root is a member is not carried.
  - It keeps its stored position, so `surfaceSupport`/`recessGeometry` report `footprint`, `base-height` or an
    unsupported recess.
  - `ANCHOR_SURFACE` is not in the softened set, and `runGeometryBaselineOf` never computes it, because it is not part
    of `itemIssues`.
- **Scenario:** a base run on wall 2 of a 4×3 room has a vase on member `a` (or a recessed sink in a `BASE_SINK`, the
  normal kitchen case).
  1. The room is resized to 4×4.
  2. The member is re-derived 1 m away.
  3. The guest gives `ANCHOR_SURFACE:BLOCK [v,a] footprint`, even with the stored scene as the baseline.
  4. Every save of the unchanged design returns 400 `PLACEMENT_BLOCKED`.
- **Impact:** this is exactly the B1 failure, and the implementer's flag is correct. In 03b it gets worse: the server
  stores the normalised member poses and leaves the guests floating in the stored document.
- **Fix (preferred):** extend I6 in `deriveRuns` to SURFACE guests (recess included) whose root is a derived member:
  - carry them rigidly from the `before` poses, as slot guests are, transitively for guest-on-guest;
  - put them in `fadeWall` as they already are;
  - add a test: room edit → guest still supported, and `codes(edited, stored, stored)` has no BLOCK.
- **Alternative:** add `ANCHOR_SURFACE` for scope guests to the softened set and compute it in the baseline pass. This
  leaves the poses wrong, so carrying is the better fix.

## Major

**M1. Issue keys of the G codes without an item list collide, so a new invalid state is softened.** (probed)
- **Where:** `runs/issues.ts:96-100` and `customFurniture.ts:46-47` (`issueKey`).
- **Cause:**
  - `RUN_SPAN_OVERLAP` has `itemIds: []`, `runId = a.run.id`, and no `reason`, so its key is `RUN_SPAN_OVERLAP||A|`.
    `otherRunId` is not part of the key.
  - The stored scene has A overlapping B after a wall shrink. That is a valid baseline WARNING.
  - The user (or any API client) then adds a new run C on the same wall that overlaps A.
  - The new pair produces the same key and is softened: probe output
    `["RUN_SPAN_OVERLAP:WARNING","RUN_SPAN_OVERLAP:WARNING"]`, with no BLOCK.
- **Same weakness, smaller impact:**
  - `RUN_OPENING_CONFLICT` and `WALL_UNIT_OVER_WINDOW` keys omit `openingId` and `kind`. A member that already conflicts
    with door A can be moved or widened over a second door or window and stay a WARNING.
  - `CORNER_MISMATCH` for `not-adjacent` is `CORNER_MISMATCH||owner|`.
- **Fix:** put the discriminating detail into `details.reason`, or extend `issueKey` with an optional `details.key`:
  - `otherRunId` for `RUN_SPAN_OVERLAP`, canonicalised as a sorted pair;
  - `openingId:kind` for the opening codes;
  - `status` for `CORNER_MISMATCH`.
  Add baseline-miss tests: a new overlapping run, and a second opening.

**M2. Multi-item G keys make deleting a member, the natural fix, refuse autosave.** (probed)
- **Where:** `runs/issues.ts:40-43` (`RUN_DETACHED` lists every member) and `:60-63` (`RUN_OPENING_CONFLICT` lists the
  conflicting members). The keys are exact sorted id lists.
- **Scenario:**
  1. A wall id is retired, so run A with members a and b is `RUN_DETACHED`, softened (`RUN_DETACHED:WARNING:a,b`).
  2. The user deletes b (§8.5 allows deletion).
  3. The key becomes `RUN_DETACHED|a|A|wall-missing`, which is not in the baseline: **`RUN_DETACHED:BLOCK:a`**.
  - The same happens when a door is added through m1 and m2 and the user deletes m1.
- **Impact:** every intermediate autosave fails until all affected members are gone. This is the M1 case of the
  architect review ("deleting a member must not refuse autosave"), reintroduced by the key format.
- **Fix:** emit these codes per member (one issue per item, same `runId`/`reason`), or soften when the new `itemIds` is
  a subset of a baseline issue with the same code, `runId` and `reason`. Per-member issues are simpler and keep
  `issueKey` unchanged. Add a test: room edit → delete one affected member → still WARNING.

**M3. Per-item softened codes are keyed by item id alone, so a changed member keeps its WARNING.**
- **Where:** `validation.ts` softening loop (`RUN_SOFTENED_ITEM_CODES` with key `code|id||`).
- **Scenario:**
  1. A door is added, so member m1 gets `DOOR_SWING`/`OPENING_FRAME_COLLISION`, softened.
  2. The client moves m1 further into the arc, widens it, or moves it onto another door (`runOffset`/`config`
     changed).
  3. The key is unchanged, so the issue stays a WARNING.
  - The same holds for `RUN_OVERFLOW` (key per member): widening an already overflowing member is softened.
- **Impact:** §11 03b plans "the same PATCH followed by a **changed** member → BLOCK". That holds only when the change
  creates a new item id. In 03c the editor locks members, but the API does not.
- **Fix:** include a geometric signature of the scope item in the softened keys (for example
  `stable([runOffset, config.width/depth/height, runId, run.inset, run.fixedEnd])`, or the item's position for
  guests). Finish and option changes then stay soft (architect M1), while geometry changes block. Alternatively,
  narrow the §11 wording to "a new member".

**M4. A plain butt corner where P runs into the corner is a false `CORNER_COLLISION` BLOCK.** (probed)
- **Where:** `runs/corners.ts:147-150` (with no corner module, Q is always the owner) and `runs/issues.ts:144-148`.
- **Cause:** the joiner reserve assumes the owner (Q) runs into the corner.
- **Scenario:** in a 4×3 room, P's last module ends at the vertex (offset 0) and Q starts 0.6 m out, so Q butts
  against P's front.
  - This is geometrically clear: it is the mirror of the accepted layout.
  - The result is still `CORNER_COLLISION:BLOCK` (plus `CORNER_GAP` when linked), both linked and **implicit**.
- **Impact:** because implicit corners fire for any two same-kind runs within 1.5 m of a vertex, valid kitchens are
  refused, and nothing the user can set changes the ownership. This follows spec §5.3 literally, so it is also a spec
  gap.
- **Fix:** for `type: 'NONE'`, evaluate both assignments (Q owner/P joiner, and P owner/Q joiner) and keep the one
  that clears. If neither clears, report the one with the smaller overlap. `CORNER_DEAD` then uses the chosen owner.
  Update §5.3 and add a mirrored-butt test (linked and implicit).

## Minor

**m1. `face-swapped` on room walls trusts client `rotationY`.**
- **Where:** `runs/frame.ts:203-210`.
- **Problem:** a room wall's inward normal is fixed by the winding, so a room wall cannot really swap faces. The check
  only detects stale or wrong cached rotations.
- **Evidence:**
  - `custom-furniture-guard.e2e.ts` builds run `r2` on wall 2 of the 8×8 room with `rotationY: 0` (normal `(0,−1)`).
    That run is actually `RUN_DETACHED face-swapped`. The "one placement per run" test passes only because the
    stored scene equals the PUT scene, so the baseline softens it.
  - A new member created with default rotation can flip the mean and detach a whole attached run. This is a BLOCK, so
    it is safe, but spurious.
- **Fix:** apply `face-swapped` to interior-face frames only (its §9.3 purpose: a π structure rotation), or ignore
  members that have never been normalised. Also fix the fixture's rotation (π for wall 2), so the e2e test asserts no
  run issue instead of relying on the baseline.

**m2. Slot guests of free (non-run) configured hosts are now never moved.**
- **Where:** `wallReproject.ts:169`, `:264` and `mountRules.ts:114`.
- **Problem:** these skip any `slot`. `SLOT_HOST_INVALID` only requires a configured host, not a run member. For a
  free configured host, the hooks move the host while the guest stays put, and `applyRunPoses` does not carry it.
- **Fix:** skip only guests whose host is a run member (or `runId` itself), or carry slot guests of free hosts in the
  same hook.

**m3. `OPENING` handling differs between ops and validation.**
- `ops.ts:196-199` treats every `OPENING` as a door for ripple and insert.
- `issues.ts:55` treats an `OPENING` as a door only when `sill ≤ 0.02`; otherwise it is window-like.
- So a pass-through hatch over a base run is refused by the editor op but valid in validation. Share one predicate.

**m4. Missing baseline and test coverage for the B1/M1 mechanism.**
- The G table in `issues.test.ts:74-96` does not cover `CORNER_COLLISION`, `BLIND_CORNER_CLEARANCE` or
  `CORNER_MISMATCH` (angle) softening.
- No test has a key miss other than "a new member": no new run, no second opening, no deletion, no changed member, no
  surface guest. Add those with the fixes for B1 and M1–M3.
- The S table filter `only` (`issues.test.ts:51`) hides every G code. A wrong `RUN_DETACHED` or `CORNER_COLLISION` in
  those fixtures would go unnoticed. Assert the full list, or at least "no G BLOCK".

**m5. The goldens are self-generated snapshots.**
- `toMatchFileSnapshot` (`golden.test.ts`) writes the file the first time, so the goldens are regression guards, not
  oracles.
- The independent oracles are the closed-form tests, which are good.
- Hand-check two golden lines in a comment (for example `straight-door` c at x = 1.65, and `u-blind` b2 at
  4 − 0.055 − 0.5).
- The property "random room edits … equal a fresh derivation" (`runs.test.ts:194-222`) runs the same function on a
  re-faced scene, so it is close to tautological. A concrete re-anchor case with hand-computed poses would add value.

**m6. `runGeometryBaselineOf` uses `DEFAULTS`, not the caller's options.**
- **Where:** `validation.ts` (`itemCheckContext(room, scene, polygon, DEFAULTS)`).
- **Problem:** a caller that validates with a non-default `wallTolerance` (for example the editor in 03c) computes
  baseline `WALL_PENETRATION` keys under a different tolerance than the live check.
- **Fix:** take an options parameter.

**m7. 03b handoff: the I6 `before` argument.**
- The implementer's note is right: the server should call `applyRunPoses(room, scene, …, before = scene)`, not
  `storedScene`.
- With `storedScene`, a guest the client legitimately moved, or one added since the stored version, is re-derived
  from stale poses, and the client's change is silently discarded.
- `scene` is self-consistent, because client guest poses are relative to the client's cached host poses. Record this in
  the 03b spec.

**m8. Validation and stored poses can disagree until 03b.**
- `validateScene` validates derived poses, but `save` still stores the client's cached poses in 03a.
- This is fine while the flag is off. Do not deploy 03a without 03b (the rollback floor is already the 03a commit).

## Judgement on the implementer's own notes

| Note | Assessment |
|---|---|
| Face-swap uses the mean cached `rotationY` (stale rotation detaches) | Real, and visible in the e2e fixture (m1). Safe because it blocks, but spurious on room walls; limit it to faces. |
| `CORNER_GAP` only for linked corners | Agree: an unlinked pair with slack is two independent runs, not a corner gap. |
| `ITEM_OVERLAP kind:'wall'` only when a run member is involved | Acceptable: it keeps today's behaviour for free/free pairs. State it in §6.2, which reads "two WALL-anchored items". |
| `ANCHOR_SURFACE` for SURFACE guests not softened | Confirmed, and Blocking (B1). |
| Server `before` should be `scene`, not the stored scene | Agree (m7). |

## What is good

- **Frame and poses:** `fixedEnd`/`inset`/`sigma`, the 30° wall, top alignment with a per-corner ceiling sample, the
  rigid carry matrix (matches three.js Y rotation), and identity and idempotence are all correct.
- **I9:** the guard detaches the whole run, and the property test covers sliver walls.
- **`sweepClear`:** the interval semantics are correct. `+∞` is reached only in pathological sweeps, and `SWEEP_FAR`
  bounds the practical cases. The 1e-3 / `exitSlope > 0.1` property applies architect finding m12 correctly.
- **Corner resolution:** link and implicit pairs, `not-adjacent` only at free ends, `corner-moved` at fixed ends, and
  the `CORNER_INVALID` skip. The blind offset reproduces 0.055 and 0.0048 from the sweep, not from the formula.
- **Schema:** strict, no legacy reader, `RUN_MAX_M` bounds, `runOffset` in `requiredSceneCapabilities` and
  `hasCustomFields`, and kept out of `customFieldsOf`. `sceneFilter` drops one-sided corner entries correctly.
- **`itemIssues` factoring:** a faithful move of the per-item checks (verified line by line against the removed
  block).

## Re-review (8877dca0)

Fix commit `8877dca0` (spec rev 2.1). This was a read-only re-review.

**Evidence**
- scene-engine: 868/868 tests pass. scene-schema: 207/207 pass. `typecheck` is clean.
- The original probe file was re-run unchanged against the new code.
- A second probe (`scratchpad/rv/probe2.test.ts`) covers the server-normalised (03b) input, an option change, a product
  swap and a moved guest.

**Verdict: approved for 03a.** Every finding is fixed. The fixes add no blocking or major problem. Four small residuals
are listed below.

| Finding | Status | Evidence |
|---|---|---|
| B1 | Fixed | `deriveRuns` carries SURFACE and recess guests of members rigidly and transitively. Probe: vase on a member, wall 2 grown → no BLOCK (was `ANCHOR_SURFACE:v,a`); with 03b-style normalised input → no BLOCK. |
| M1 | Fixed | `details.key` is now part of `issueKey`. Probe: a new run C over A is `RUN_SPAN_OVERLAP:BLOCK`, while the stored A/B overlap stays a WARNING. The opening and corner codes carry `openingId:kind` and `status`/`role:side`. |
| M2 | Fixed | `RUN_DETACHED` and `RUN_OPENING_CONFLICT` are emitted per member. Probe: delete b from a detached run → `RUN_DETACHED:WARNING:a` (was BLOCK). |
| M3 | Fixed, no new false BLOCK | The signature of a member is run, run frame, `runOffset` and size; for a guest, its pose relative to the host. None of these is room-derived. Untouched members after a shrink, after a door, and with server-normalised input all stay WARNING. Because guests are carried rigidly, their relative pose is invariant. Option changes (`config.options`) stay WARNING (probed). Widening or moving a member, or moving a guest, BLOCKs. |
| M4 | Fixed | For `NONE`, both owner assignments are evaluated (Q on a tie, smaller shortfall otherwise). Probe: the mirrored butt is clear, linked and implicit, with `CORNER_DEAD` correctly on P's corner module. The baseline and live passes see the same derived scene, so an unchanged design cannot flip owner between them. |
| m1 | Fixed | `face-swapped` applies to interior faces only. The e2e fixture uses π on wall 2 and now asserts no G issue. |
| m2 | Fixed | `runOwnedPredicate`: members plus slot guests of members. Guests of free configured hosts move with the hooks again. |
| m3 | Fixed | One shared `isDoorLike` predicate. |
| m4 | Fixed | `review.test.ts` covers every probe, the corner-code softening, and baseline hits and misses. The S table asserts the full lists. |
| m5 | Fixed | Hand-computed pose checks (straight-door, u-blind, re-anchor). |
| m6 | Fixed | `runGeometryBaselineOf(…, options)`. The API passes none, which matches `validateScene`'s defaults. |
| m7, m8 | Recorded | In spec §7 for 03b. |

**Residuals (minor, none blocks 03a)**
- **r1. Keys of issues without items use only the run frames.** For `RUN_SPAN_OVERLAP` (and a member-less
  `RUN_OPENING_CONFLICT` or `CORNER_MISMATCH`), new members that push run A further into an already softened overlap
  with B keep the key, so the issue stays a WARNING. Possible fix: add the run's member extent (rounded) to the run
  signature. Otherwise accept and document it.
- **r2. The member signature omits `productId`.**
  - A product swap at the same size keeps a softened key (probed: its `RUN_OVERFLOW` stays a WARNING).
  - A swap to another line can change `wallUnitBottom` and so the WALL top, without changing the key.
  - Low impact: `RUN_LINE_MIXED` blocks mixed lines.
  - Possible fix: add `productId`. A product id is not a finish, so the architect's M1 rule still holds.
- **r3. Test nit.** `review.test.ts:134` writes `config.frontFinish`, which is not a config field. That makes it a
  no-op change, not a finish change. Use `config.options`. The behaviour is correct (probed).
- **r4. M4 owner choice follows the current arrangement.** `cornerLimits` (snap and insert limits) therefore follow
  whichever run currently owns the corner. 05a should let the user choose the direction explicitly, or snap to both
  assignments.
- **03c reminder (already in spec I6):** the editor's `carryGuests`/`carryAndRelevel` must skip SURFACE guests of
  members. Otherwise, with `applyRunPoses` inside `relevel`, they move twice.
