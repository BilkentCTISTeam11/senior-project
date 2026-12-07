# OC-14 turn-detect native spec rev 7: architect review, Part 1 scope (2026-12-07)

Reviewer: an independent architect sub-agent, read-only. It reviewed 767e740a7 against the oracle at 2e4f108cf.
- It reproduced `evaluate2`, `vectors.py check` and `compare_test8`, all matching the spec.
- §1.2–§1.7 and the §3 stamp match `d2.run` and `d2.stamp`.
- Its scratch scripts are in the session scratchpad under `rev7/`: `adv_round.py`, `adv_round2.py`, `adv_seed.py`.

**Verdict: not approved for Part 1, 2 blockers.** Neither needs new Swift logic. Each needs a restated limit or an owner
decision, plus fixtures.

## Blockers

**B1. The named limit is bounded by turn speed only for discrete symmetry.**
- For rotationally symmetric visible geometry, every mid-turn pose is a symmetric pose, so every frame is clean at any
  speed.
- A round table (r 0.40 m, a pedestal, a drawer hidden under the top):
  - turned 90° in view: 22 wrong frames, 20 wrong stills;
  - turned slowly: 76 wrong frames, 74 wrong stills;
  - `vio` is 0 throughout.
- **A continuum.** With a visible 20×10×25 cm block added, a slow turn keeps psi 0 up to θ 33° (`vio` peaks at 0.094,
  under `vLow`): 3 wrong frames, 1 wrong still.
- **The cause.** Clean frames are added to the model at the old pose (`d2.py:123`), so the moved part is absorbed.
- **Fix.** Restate the limit: the old pose is kept while every frame's see-through share stays below `vLow`. It is
  wrong past 30° in three situations:
  - always, for rotationally symmetric visible geometry;
  - for 2- or 4-fold symmetry, when the turn falls between two frames;
  - marginally, for weak asymmetry on slow turns.

  Add the round fixtures, add a round product to §8, and have the owner accept the restated limit.

**B2. The late seed is confidently wrong for any product.**
- `d2.py:96–100` seeds at `a = −lockYaw` from a frame up to 0.75 s after the lock.
- The `unseeded` chair, turned 180° before the seed frame: 40 of 41 frames wrong, 38 wrong stills (reproduced).
- No recording uses the late seed.
- Fix: drop it (`seedWindow` 0; the capture stays unresolved), or declare it as a limit.

## Should-fix

1. **`reset(sameWorld:)`.**
   - Specify the full state after each branch.
   - Resolve the frozen-anchor wording.
   - Say why a new session keeps the model while `sameWorld:false` drops it.
   - Pass the anchor if it can change.
2. **Cost at the voxel cap.** `pts(2)` is re-sorted after every add. Add a 100k-voxel synthetic cost case. The orphan
   `pts(1)` cache (about 0.96 MB) is missing from §7, which brings the total to about 22.9 MB.
3. **The dump format.**
   - Layout and types.
   - The raw 512² mask.
   - The per-check `s`/`v` counts.
4. **Stale `d2.py` line cites and voxel peaks.**
   - Per-frame 77–104, STABLE 105–127, UNRESOLVED 128–156, CHANGED 157–214, psi at 217.
   - Test 7 30.7k/17.7k, test 8 56.9k/29.5k.

## Nits

- Compare `s` and `v` as counts within max(±0.5 %, ±3), instead of `viol` within 2e-3.
- **§1.6:** a settle or rejoin sets `lastOk` and `bad`; the buffer's consistency model is an uncapped `pts(1)`.
- **Turn and return:** a turn and return within one cadence around a still cannot be observed.
- **The held-UNRESOLVED clean test** never decides anything; Swift may skip it.

## Memory and timing

§7's arithmetic is right. The host bounds look reachable with a kd-tree or grid, apart from the at-cap caveat.
