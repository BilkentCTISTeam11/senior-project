# CV3-03b code review — 7ed7d991

Reviewer: independent code-review sub-agent, 2026-11-03. Scope: `git show 7ed7d991` against spec
CV3-03-run-engine.md rev 2.1 (§7 including "As implemented (03b)", §11, §12, §13), the architect review and the
approved CV3-03a code review.

**Verdict: APPROVE WITH MINOR CHANGES.** There are no Blocking or Major findings. The server stores exactly what it
validated. An unchanged design stays saveable after a room edit. Concurrency is unchanged. One residual from the r1
fix produces a false BLOCK in a narrow case (m1); the other items are test gaps and hygiene.

## Evidence

- `pnpm --filter @keyif/scene-engine test`: 869/869 passed.
- `apps/api` vitest `src/rooms`: 93/93 passed (this includes the new normalisation and poison tests); `src/sharing`:
  3/3 passed.
- `apps/api` `tsc --noEmit`: clean. `packages/scene-engine/dist` was already built from this commit (it contains the
  r1 extent code).
- A scratch probe (tsx, outside the repo; nothing edited) reproduced m1.
- E2E and databases were not touched, as instructed. The e2e assertions below are judged by reading only.

## What was checked and holds

**Save and check (`designs.service.ts`)**
- Order: guards on the submitted scene → `normalise` (`before` = submitted, re-parse) → surface/opening checks →
  quota → `evaluate` → CAS write. Normalisation changes only `position`, `rotationY` and `wallIndex`:
  - `changedCustomFurniture` ignores poses;
  - `requiredSceneCapabilities`, the item count and the `CONFIG_*` checks do not depend on poses.
  So running those guards on `submitted` instead of the normalised scene opens no bypass.
- `validateScene` re-derives from the normalised scene. `deriveRuns` is idempotent: members are already at their
  derived poses, and guests are carried only when their host moves. So the stored document is the document
  validated. A client cannot make the server store poses that `evaluate` did not see.
- The version pre-check and the `updateMany` compare-and-set are unchanged. The room is read once and passed to
  `evaluate` (`loadedRoom`), so save and check judge against the same room row they normalised with.
- `normalise` skips the re-parse only when `applyRunPoses` returns the same object (nothing moved). The re-parse
  refuses with 400 `SCENE_INVALID` before any write; the poison unit test proves this for both save and check.

**Signatures (`validation.ts`)**
- `runGeometrySignatures` takes only scene data: run kind, wall ref, `fixedEnd`, `inset`, the member's `productId`,
  `runOffset` and config size, the run extent from `runOffset` + `config.width`, and a guest's pose relative to its host.
- None of these is room-derived. A guest's relative pose is invariant under the rigid carry: `carry` rotates by −δ and
  the signature by +θ, so the product is R(θ). An untouched design after a room edit therefore keeps every key.
- The baseline is built from the stored scene and the current room, and its keys match.

**Share (`sharing.service.ts`)**
- `normalisedForShare` loads the unfiltered catalogue, as the owner's GET does (same DRAFT-line exclusion). It
  normalises before `filterSceneItems`, writes nothing, and falls back to the stored scene on a room-parse or re-parse
  failure.
- The response is still filtered by the same published-product rule. The only extra information is that the WALL top
  can depend on an unpublished member's height. That is the intended m7 behaviour, not a data leak.

**Perf seed (`perf-kitchen.ts`)**
- The opt-in gate is unchanged: `CV3_PERF_SEED=1`, `PERF_PASSWORD` set, and only a `keyif_cv3*` database on
  localhost:5432.
- It is idempotent. The user, room and design are found and reused. The write happens only when
  `stableJson(stored) !== stableJson(normalised)`, and the e2e asserts "unchanged (version 2)" on the second run.
- Geometry checked by hand:
  - The wall 3 runs are END-fixed at vertex 0, and their first members sit at 0.9 (base, after the 0.9-deep L) and
    0.6 (wall, after the 0.6-deep corner unit).
  - W0 ends at 3.4, flush with W1's 0.6 m corner unit at vertex 1.
  - The blind corner ends at 3.94, which is the 0.06 m pull (5 mm over `BLIND_PULL_MIN`), giving `CORNER_GAP:WARNING`.
  - B1 starts at 0.6, in front of the blind part.
  - Every hung top is 1.45 + 0.72 = 2.17, which the e2e asserts.

**E2E**
- "Nothing written" in the door case compares `version` before and after. The share case compares the stored scene
  for equality.
- The room-edit table asserts `toContain('<code>:WARNING')` for every listed code, plus `blocks == []`, on both the
  GET and the re-save. It checks that the issue is present as a WARNING, not merely that it is absent.
- The "changed member" case asserts a 400 with `ROOM_BOUNDARY` and `RUN_OVERFLOW` BLOCKs.

## Findings

### Blocking
None.

### Major
None.

### Minor

**m1. The r1 run extent includes its low end, so deleting or shrinking a module at a run's fixed end blocks a softened
overlap.**

*Where:* `packages/scene-engine/src/validation.ts:689-698`.

*Cause:*
- The `run:<id>` signature now holds `[min runOffset, max runOffset+width]`.
- The layout's extent is always `[0, far]` (`layout.ts`, `extent: [0, far]`). The low end of the member extent
  therefore has no effect on `RUN_SPAN_OVERLAP` (or on the member-less `RUN_OPENING_CONFLICT` / `CORNER_MISMATCH`).
- Changing it still changes the key.

*Probe (reproduced):*
- Runs A (START) and B (END) on w0. Shrink the room 4 → 3.2 m, and `RUN_SPAN_OVERLAP` becomes a WARNING.
- Then delete B's module at its fixed end (`b0` at offset 0, far from the overlap). The result is
  `RUN_SPAN_OVERLAP:BLOCK` plus `RUN_GAP:WARNING`.
- The overlap geometry is identical, yet the delete (and with it autosave) is refused with "Two kitchen runs on this
  wall overlap".

*Scope:* this happens only after a room edit has produced a softened member-less G issue. It fails closed, so it is
not a data risk.

*Fix:*
- Key the run on its high end only, `r4(max t1)`, because that is the only end the layout uses.
- Optionally, add the extent only for `RUN_SPAN_OVERLAP` keys and keep frame-only keys for member-less
  `CORNER_MISMATCH` / `RUN_OPENING_CONFLICT`, whose geometry the far end does not affect.
- Add the probe above as a regression test in `review.test.ts`.

**m2. The public share loads the catalogue twice per view, and hides normalisation failures without a log line.**

*Where:* `apps/api/src/rooms/designs.service.ts:439-447` and `apps/api/src/sharing/sharing.service.ts:119-130`.

*Cause:*
- `normalisedForShare` runs a full `catalogFor` (products plus template revisions plus lines).
- `evaluate(…, publishedIds)` then runs `catalogFor` again and re-reads the room row, which the caller already has
  (`share.design.room`).
- The bare `catch {}` also hides any normalisation failure. A share would then quietly show stale cached poses with no
  signal.

*Fix:*
- Pass the parsed room to `evaluate` as `loadedRoom`.
- Consider deriving the filtered catalogue in memory from the full one.
- Log a warning (with the design id, and no scene content) in the catch.

**m3. E2E assertions that do not discriminate what they claim.** All of these are in `apps/api/test/kitchen-runs.e2e.ts`.

- Lines 164-165: "check answers on the same normalised scene" only asserts `ok === true`. `validateScene` derives
  poses itself, so this would pass without `normalise` in `check`. The unit poison test does cover `check` calling
  `normalise`, so this is a wording issue. Either assert something specific to the normalised result, or reword the
  comment.
- Lines 246-262: "normalises … before filtering" uses only published products, so the order of normalisation and
  filtering is not exercised. Add an unpublished, taller WALL member and assert the shown wall unit's top uses it (m7).
- Lines 233-236: the 409 case asserts only the status. Assert `code === 'SCENE_CAPABILITY_REQUIRED'` and that `version`
  is unchanged; do the same for the 422.
- Lines 357-372: the re-save after a room edit does not assert that the stored poses were re-derived for the new room,
  or that the version increased.
- No e2e case puts a slot or SURFACE guest on a member across a room edit, although that is the invariant the guest
  signature depends on. It is covered at unit level (review.test B1), so this is low priority.

### Nit

**n1. Guest signature rounding.** `r4` of a relative pose recomputed after a floating-point carry could in theory
flip at a 0.5e-4 rounding boundary. The probability is negligible; this is noted only for completeness. No action is
needed.

## Summary

The core 03b change is correct: normalise, then re-parse, then validate what is stored. Run poses are derived only on
the server, the share normalises before filtering, and the r2 `productId` signature is right. m1 is the only change to
behaviour worth making before 03c; m2 and m3 can follow in the same fix commit.
