# A-04 R6 — writer drops identity / near-identity node TRS (Codex task)

Worktree `/Users/ulasctmac/projects/keyif-mobile-m8` (feature/mobile-m8). Tool `normalize-origin.mjs` with
R5 applied (uncommitted, tests green; v4).

## Evidence (root re-sweep with R5, local worker, 263 primaries)

- **194 staged; 69 quarantined.** All 69 are MI2glTF with `RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH`.
- **Cause.** The glTF-Transform 4.5.0 writer omits `translation`/`rotation`/`scale` when
  `MathUtils.eq(value, identity)` holds. The tolerance is **1e-5** per component (core `dist/index.js:790`
  and `:5126–5140`).
- **SDK round-trip over the MI2glTF primaries:**
  - exact identity values dropped: translation 98, rotation 101, scale 102;
  - **6 near-identity scales dropped**, e.g. `[1,1,0.999999940395355]` and `[1,1.00000011920929,1]`.
    These are float32 neighbours of 1, so the change is ≤1.2e-7 relative.

## Required change (fail-closed, recorded)

1. **Compare node TRS by meaning.** In the raw node comparison (`RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH`,
   translated path only), treat an output node that omits `translation`/`rotation`/`scale` as equal to
   a source node that has that key only when every source component is within **1e-5** of the identity
   value, i.e. the SDK's own rule. Write it as one named constant with a test that pins it to the SDK
   value.
   - Every other node key and value stays exact.
   - A key present in the output but absent or different in the source still fails.
   - A source value outside the tolerance that is missing from the output still fails.
   - `matrix` is unchanged; reject it if it is present and the writer alters it.
2. **Record.**
   - `dropped_identity_trs: <count>`: exact identity values.
   - `dropped_near_identity_trs: [{node, key, value}]`: values within tolerance but not exactly identity.
   - Both go in the proof and receipt; `verifyStage` checks shape and equality with the proof. On
     `preserve_bytes` both are `0`/`[]`.
3. **Bounds stay a hard gate.** The translated-bounds and extents checks stay unchanged. A
   near-identity scale is ≤1e-5 relative, inside the existing relative 1e-6·extent tolerance only when
   the scale error is ≤1e-6. If a dropped near-identity scale makes the bounds or extents check fail,
   the item must quarantine; add a test for that.
4. **Version and wrapper.**
   - Bump `VERSION` to `a04-editor-origin-v5`.
   - The wrapper accepts v5 and checks the new fields.
   - Keep the R5 hashes out of the README until this lands; update the README run command with the new
     literal hashes.
5. **Tests:**
   - identity-drop positive for each key;
   - near-identity scale positive, recorded;
   - out-of-tolerance drop negative;
   - writer-added TRS negative;
   - rotation identity `[0,0,0,1]` with -0 components.

   Run both suites, Python via the detector venv.
6. **Docs:** an R6 entry in `A-04-review-fixes.md` and a README note.

## Restrictions

- Edit only `normalize-origin.mjs`, `test_normalize_origin.mjs`, `run-a04-pilot.py`, `test_a04_pilot.py`,
  the README and the review-fixes append.
- No docker, no server writes, no commit.
- Report in Turkish with literal hashes.

## Binding architect amendments (independent review 2026-10-25: GO with mandatory amendments)

**Verified.** `Property.equals` compares node TRS with `equalsArray`, an exact `!==` check with no
tolerance. The source read keeps `scale=[1,1,0.99999994]`; the output read gets `[1,1,1]`. So
`FULL_DOCUMENT_MISMATCH` fails every near-identity drop and passes exact-identity drops. The canonical
rewrite check hides the drop, because the writer drops it from both sides. The whole-document bounds
cannot gate per-node drift: a 1e-5 scale error on a 10 cm child changes the bounds by only about 1 µm.

1. **Split the tolerances.**
   - The SDK constant (1e-5, pinned by a test) is used only to **predict** which keys the writer
     omits.
   - **Accept** a near-identity drop only for `scale`, and only within one float32 step of 1:
     |v−1| ≤ 2⁻²³ ≈ 1.19e-7. That covers all 6 observed cases.
   - `translation` and `rotation` drops are accepted only for exact identity.
   - A source value within 1e-5 but outside the acceptance bound must quarantine.
2. **`Root.equals` path.** After `before` is computed, set `scale=[1,1,1]` on the source document `a`,
   only on the recorded `{node, key}` entries. Then run `Root.equals` and the canonical check exactly
   as now. Add no tolerance or masks to the document comparison. Add a test proving that an unrecorded
   near-identity difference still fails `FULL_DOCUMENT_MISMATCH`.
3. **-0.** Exact identity uses numeric `===`, so `-0 === 0`; do not use `isDeepStrictEqual` or
   `Object.is` there. Rotation `[-0,0,0,1]` and translation `[0,-0,0]` both count as
   `dropped_identity_trs`; test both.
4. **`matrix`.** The reader decomposes `matrix` into TRS and the writer never writes `matrix`, so a
   source with a matrix comes out as "matrix missing, TRS present". That always quarantines, an identity
   matrix included; dropping `matrix` is never tolerated. Add a test.
5. **Wrapper node.** No hole. `changed` requires some |r| > 1e-4, so the wrapper translation is never
   omitted, and its rotation and scale were already allowed to be omitted. Record this in the README.
6. **Recompute, don't trust.** `verifyStage` and the pilot wrapper recompute both drop records
   (`dropped_identity_trs`, `dropped_near_identity_trs`) from the source and output raw JSON and
   compare them with the receipt. Self-consistency with the proof is not enough.

## Root decision on the float32-step bound (2026-10-25 00:35)

The implementer correctly stopped. Five scale components are written as the 15-digit decimal
`1.00000011920929`, the rounded form of the float32 neighbour 1+2⁻²³ = 1.0000001192092896, so they exceed
the literal real-number bound by 4.44e-16. The architect's intent is "one float32 step of 1", so evaluate
it in float32 space: a near-identity scale component is accepted iff `Math.fround(v)` is one of
`{1 - 2**-24, 1, 1 + 2**-23}`, i.e. 1 or one of its two adjacent float32 values. Do not widen the bound
in any other way. Add a test for decimal-written neighbours (`1.00000011920929`, `0.999999940395355`) and a
negative test two float32 steps away (`Math.fround(1 + 2*2**-23)`).

## Root finding after the R6 re-sweep (2026-10-25 00:50): -0 in retained TRS

The re-sweep with R6 (tool 3f1d9bdc…) stages **261/263** locally. The last 2 (`abo-B07B4SC2KW`,
`abo-B07B4Z9BS4`) fail at `compareRawNodes`' final `isDeepStrictEqual(a,b)`:
- the source JSON has literal `-0` inside **retained** TRS arrays, e.g. translation `[-0,10.001,-0]` and
  rotation `[0,0.7071,-0,0.7071]`;
- the writer emits `0`.

Amendment 3 already says -0 counts as equal. Apply it to the retained-TRS comparison as well:
- compare `translation`/`rotation`/`scale` arrays element-wise with numeric `===`, so `-0 === 0`;
- every other node key stays `isDeepStrictEqual`;
- `matrix` stays rejected.

Add a test with -0 inside non-identity retained translation and rotation. A real numeric difference
must still fail.
