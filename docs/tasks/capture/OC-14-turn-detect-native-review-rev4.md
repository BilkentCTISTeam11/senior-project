# OC-14 turn-detect native spec rev 4: architect review (2026-12-07)

Reviewer: an independent architect sub-agent, read-only. It reviewed c3cd91526 against the oracle at 153b27983 and
re-ran `evaluate2.py`, which reproduces `eval_v3.json` exactly apart from CPU time.

**Verdict: not approved, 3 blockers.**

## Blockers

**B1. The oracle does not start at the lock.**
- `cache.py` takes `lock[seg]` from the first `signals.box`. That is `usedBox`, and before `sizeConfirmed` it is the
  live box (`source: "depth"`).
- The oracle therefore runs D on 31 frames (test 6) and 82 frames (test 7) before the first confirmed box. Its anchor
  is the early live box: about 1° off, and up to 6 cm off in size.
- §1, §1.12 and §3 contradict this, so the lockstep would fail at frame 1.
- Re-run with the anchor at the first confirmed box: test 6 seg0 168/0/31, test 7 seg0 89/0/6. The appended frames,
  turns and stills are unchanged, with 0 wrong.
- Fix: anchor on the actual lock in the cache, make `cache.py`/`common.Rec` normative, then re-run.

**B2. `productShift = t` is wrong (§3).**
- D maps a world point by rot(X−c, a) + t. The manifest maps p to R_y(y)(p−c) + c + s
  (`packages/photo-model/src/fit/capture.ts:95–96`, `fusion.ts:788`).
- With y = −psi, the shift is s = −rot_xz(t, −a). The numeric error is 0.150 m with s = t, and 2e-16 with the fix.
- Fix: state the formula with units, and test it against the manifest formula.

**B3. The blind rule does not cover input gaps.**
- `d2.py:104` updates `last_ok_t` before the blind check, so a clean frame after any gap keeps STABLE. Dropping 6
  frames (3.62 s) of test 7 gave no blind event.
- The recordings have no in-session gap over 0.9 s, so the path was never tested. FIFO drops and Vision stalls create
  it.
- Fix:
  - a gap between consecutive inputs over `blindMax`, or any drop, opens a `blind` group before the frame is processed;
  - a still is unresolved if `stillT − t_j` exceeds one cadence;
  - add a symmetric fixture with dropped frames.

## Should-fix

1. **Restate the oracle details §1 leaves out:**
   - the frame that opens a group falls through into CHANGED;
   - the first frame is added to the model twice;
   - the buffer model is built from 500-point strides;
   - `resolved_late` adds only the strided orphan copies;
   - a rejoin adds nothing to the model;
   - the ICP initial `t0`;
   - the `ts + 1e-9` comparison;
   - an unseeded first frame.
2. **Late label for buffer frames cleaned after the fact:** say so, and order the stamp machine after those relabels.
3. **Unresolved stills.**
   - Keep `turnPivot` with `turnUnresolved`: `capture.ts:246` rejects only it together with `productYaw`.
   - Pre-lock stills are written with `turnUnresolved` today (`ProductDepthCapture.swift:1161–1163`); keep that.
4. **X4.** The model, `a` and psi share one anchor. Drop the model when the anchor changes.
5. **Slow turns** can drift the model. Add a slow-turn fixture and a §8 category.
6. **Thin registration margins.** Test 7 n 291 passed at viol 0.145 against 0.15; report the margins. Retry
   registrations export no hypotheses, and failed retries emit no event.
7. **Memory.** The Double voxels, the `pts` arrays and the orphan depth give 8–10 MB. Use a flat store or raise the
   budget. A rejoin runs two registrations; reuse the hypotheses. Large products reach the cap, so add one to §8.
8. **Mid-turn truth** is undefined for §8.

## Nits

- `cache.py` skips frames without depth; document it.
- `productCaptureNextTurnEpoch` is at 604–610.
- `capture.ts` is in `packages/photo-model`.
- §1.8's test 6 wording.

## Wording and contract

- No vendor wording change, and no schema change.
- The server composes `productYaw` per segment:epoch, so absolute values compose. The documented meaning
  (`capture.ts:85`) changes, and must be recorded.
