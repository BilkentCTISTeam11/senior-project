# OC-14 turn-detect native spec rev 6: architect review, Part 1 scope (2026-12-07)

Reviewer: an independent architect sub-agent, read-only. It reviewed 7e9db8e81 against the oracle at b029983d3.
- `vectors.py check` passes, and `evaluate2` reproduces §2.
- The §3 sign was derived by hand against `fusion.ts` and is correct.
- The Swift cites match the code.
- Scratch files are in the session scratchpad: `rev6/adv1.py`, `rev6/patched/`.

**Verdict: not approved for Part 1, 1 blocker.**

## Blocker

**B1. The named limit is wider than §2 says.**
- The cause is `d2.py:121`: a STABLE frame with `vLow ≤ vio ≤ vHigh` refreshes `lastOk` without being clean.
  `d2.py:137` does the same in UNRESOLVED and also resets `bad`.
- On the table, one mid-turn frame near either symmetric pose (10°, 170° or 175°) gives 14 wrong stills. So do two seen
  mid frames (10° then 170°, a turn of about 1.5 s). Mid frames at 20° or 160° give 0 wrong.
- Real hand turns are slow at the start and end, so such frames are likely. A product with 4-fold symmetry has the same
  hole at 90°.
- Two fixes; the owner chooses (a rule-19 trade):
  - **(a)** Refresh `lastOk` only on clean frames. The reviewer patched `:121` only. Then every synth case is 0 wrong
    except the instant 180°, and test 6 is unchanged. Test 7 seg0 goes from 88/0/7 to 51/0/44, and its appended frames
    from 19/0/51 to 3/0/67.
  - **(b)** Keep the oracle and restate the limit: a turn onto a near-symmetry of the visible geometry, where every
    mid-turn frame has `vio ≤ vHigh`, within about ±10–15° of a symmetric pose.

## Should-fix

1. **The input-gap rule is skipped in CHANGED.** A settle buffer can span a gap of any length. Restart the buffer on a
   gap.
2. **Parity tolerances.** Compare `n_checked` within ±0.5 % or ±3, and `viol` within 2e-3. cKDTree has no tie-break
   guarantee, so emit the chosen indices or tolerate ties.
3. **Stamps in parity.** Dump the `d2.stamp` output (psi, group and confirm time per frame and per still), and compare it.
4. **Test 8 outcome rule.** No committed script compares psi with the offline yaw. Commit one, or drop the rule.
5. **§7 worst case.** At 3 × 49,152 points per frame, the buffer is 3.54 MB, and the current frame's working set is not
   counted. That gives about 20.4 MB or more; raise the budget to about 24 MB.
6. **X4 in Part 1.** Move the restart rule into §1 as a core API (`reset(sameWorld:)`), or move its tests to Part 2.
7. **Unresolved counts.** Allow max(±5 %, ±3).

## Nits

- **Unseeded group 0** with `blindMax == seedWindow` never gets a model.
- **Rejoin** uses `pts(2)` with no fallback and needs `minModel`.
- **§1.7 `viol`** is pooled against the `checkMax` model; state whether `icpDmax` is strict.
- **Late label:** only the buffer frame before the closing frame can be late-labelled.
- **§6:** the ray-caster sentence contradicts "does not ray-cast".
- **§10.1** lacks the `fast180_instant` exception.
- **Host cost:** add test 8 to the host cost input.
- **Part 2:** `skeleton.ts:418` reads a missing `productYaw` as 0.
- **Nearest neighbour:** use a kd-tree or a grid, exact. Brute force is too slow.
