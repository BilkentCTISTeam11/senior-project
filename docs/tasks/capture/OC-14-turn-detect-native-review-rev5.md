# OC-14 turn-detect native spec rev 5: architect review, Part 1 scope (2026-12-07)

Reviewer: an independent architect sub-agent, read-only. It reviewed 7068a2434 against the oracle at 287bc9fd7. It
re-ran `evaluate2` and `vectors.py check`, and the numbers were reproduced. Its scratch copies are in the session
scratchpad (`fix/d2.py`, `fix/ablate.py`, `inst/d2.py`).

**Verdict: not approved, 2 blockers for Part 1.**

## Blockers

**B1. A turn can go unseen behind a single unchecked or bad frame.**
- `d2.py:116` refreshes `lastOk` before the blind rule at `:120`, so a clean frame covers a 1.03 s span.
- The scene: the synthetic table turned 180°, with one frame mid-turn:

  | Mid-turn frame | Result |
  | --- | --- |
  | no mask | 14 wrong stills |
  | bad (vio 0.441) | 14 wrong stills |
  | missing (input gap) | 0 wrong |

- §1.9's claim is false: Swift feeds a frame with no depth as an unchecked frame, and that is the no-mask row.
- Fix: open `blind` before the frame can refresh `lastOk` when `frameT − lastOk > blindMax`, and keep the post-check.
  - The reviewer's ablation gives 0 wrong in all rows, and the synth suite is unchanged.
  - On test 6 the second turn is found at n 277 (6.9°, 19.6 s late), with 0 wrong.
- **Named limit.** A 180° turn finished within one cadence on a near-symmetric product cannot be observed: 14 wrong
  stills with either fix. State it, and tell the owner.

**B2. The Swift caps break lockstep parity.**
- Peak orphan voxels: test 6 22.5k, test 8 29.5k; peak model voxels: test 8 62.3k. All are above the caps.
- Fix: make the caps oracle parameters (normative, swept, synth-tested), or raise them above the peaks.

## Should-fix

1. **§7 memory.** The settle buffer holds full point clouds (up to 63.8k points, about 1.5 MB).
2. **§3.** The frame that closes a settle, rejoin or late resolve gets a psi (`d2.py:206`).
3. **§1.12 against §1.8.** Limit "drop the model when the anchor changes" to re-locks within a segment.
4. **Parity tolerances:**
   - |Δpsi| ≤ 0.1°;
   - give each deciding value its own tolerance (integer gates, the 30° rival, times);
   - test 8 is judged by the WP0 yaw comparison after a stop.
5. **The host cost bound.** It needs its own bound and a named input; `.utility` QoS on the A14 efficiency cores is
   about 3× slower.

## Nits

- `stillMatch + 1e-9`.
- Even-count medians.
- Near depth compared in Double.
- "Checked" counts finite-near-depth points.
- The `manifest_pose` vector is self-referential.
- One source of synthetic frames for parity (the oracle's dump).

## Checked and correct

- `manifest_pose` against `fusion.ts` `applyPose`/`poseAbout`/`phoneOf`, and the clip centre.
- §1.2–§1.7 and the stamp steps against `d2.py`.
- The Swift citations, except `clearTurn`, which is at 1291–1297.
