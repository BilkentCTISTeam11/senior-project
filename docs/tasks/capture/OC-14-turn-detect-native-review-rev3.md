# OC-14 turn-detect native spec rev 3: architect review (2026-12-07)

Reviewer: an independent architect sub-agent, read-only. It reviewed the rev 3 working tree on ef7db0153 against
the oracle `d2.py`/`common2.py` at 66f94a25c.

**Verdict: not approved, 4 blockers.** The rev 1/2 fixes for B1–B5 and S1–S10 are still in place. Rev 3 disagrees
with oracle v2 in several places: it was written from the spike doc's summary, not from `d2.py`.

## Blockers

**X1. Rejoin skips the rival test, so it can be confidently wrong.**
- The rejoin (d2.py:139–153) accepts the held pose with no margin or rival check, unlike `register` (d2.py:53–54).
- `held` is set on every new group except a session (d2.py:69). Spec:61–63 says only "after a blind gap".
- Failure case: a near-symmetric product turned 180° while hidden keeps the old yaw. That breaks §8 category 5.
- Fix:
  - require the held pose to beat the best hypothesis at least `rivalSeparation` away by `margin`, then re-run sweep2;
  - add a hidden-180° fixture that asserts unresolved;
  - correct the rejoin scope.

**X2. The stamp rules do not match `stamp()` (d2.py:177–196).**
- Psi is logged only on a checked, clean frame.
- "Clean" means `bad == 0` and `vio ≤ vHigh`, not "below vLow".
- The confirmation run must be consecutive. A CHANGED frame or a frame of another group makes the still unresolved.
- The oracle gives `psi_group[g]` to a confirmed still whose group resolves later; the spec does not limit this.
- `stillMatch` has no counterpart in the oracle.
- Fix: transcribe `stamp()` into §3, and add `stillMatch` to the oracle or drop it.

**X3. Later sessions: the oracle and the spec disagree.**
- The oracle starts a later session in CHANGED with no held state, never resets the model, and resolves test 7's
  appended frames (28/0/42).
- The spec empties the model, so a later session can never resolve.
- Fix: (a) the oracle resets the model at a session start and publishes "all unresolved"; or (b) Swift keeps the model
  across a retry and the oracle tells a retry from a resume.

**X4. The restart state after `clearTurn` is not defined.**
- If D restarts STABLE at a = −lockYaw after a resolved turn, psi drops to 0. A re-lock can keep the prior's front, so
  JS would credit the wrong sides.
- Fix:
  - restart STABLE only in group 0 with psi 0, if D was never UNRESOLVED; otherwise restart CHANGED or UNRESOLVED;
  - pending provisional stills become unresolved;
  - add a host test.

## Should-fix

- **S1. Oracle rules missing from the spec:**
  - retry back-off (`retry_first` 4, ×2, cap `orphan_n + 32`);
  - `min_model` 50;
  - the `pts(2)` → `pts(1)` fallback and the `empty_model` group;
  - when the model grows;
  - the unbounded orphan voxel model;
  - `phase`;
  - `modelVoxelMax`, which is spec-only.

  Make `d2.py` normative and list the deviations.
- **S2. D's input:**
  - every Vision pass after the lock must reach D, no-target and label-0 included, as an unchecked frame;
  - the mask must be built even when not recording;
  - the 2 Hz cadence must be pinned and measured on the 12 Pro.
- **S3.** Decide the provisional stamp when D emits its first frame after the still's time.
- **S4. Parts:**
  - put the stamp state machine in the pure core (Part 1);
  - Part 2 accepts "flag absent ⇒ identical native output".
- **S5. Parity harness:** the oracle must export per-frame `bad`, the points checked and the hypotheses; define how a
  divergence is handled.
- **S6. Memory:**
  - the 4 MB budget is exceeded (FIFO about 2 MB, model at the cap about 1.9 MB, frames about 0.74 MB);
  - sample the mask before enqueueing it, and cap the orphan voxels;
  - update the timings to v2.
- **S7. Captures with no lock:**
  - define them as today's stamps without `turnUnresolved`;
  - an unconfirmed stamp must also drop `productYaw`, or `capture.ts:246` rejects the frame.

## Nits

- **Stale "moves" wording** in spec:155 and spec:163.
- **Source commits:** cite de6df4829 and 66f94a25c.
- **Spike doc:** it still says the scripts are uncommitted.
- **Determinism:**
  - frame points are strided in row-major order;
  - geometry is in Double;
  - nearest neighbour ties are deterministic;
  - hypotheses sort by (−score, seed).
- **Line citations:** `ProductDepthCapture.swift` is +7 from line 1141; the store, `guidedController.ts` and
  `guidedCapture.ts` cites have shifted too.
- **Frozen anchor:** state why parity holds.
- **`turnable`:** say it is draft-only.

## Wording and server

- No vendor wording changes.
- No server contract change, apart from the `capture.ts:246` constraint in S7.
