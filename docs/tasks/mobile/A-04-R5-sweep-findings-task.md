# A-04 R5 — close the remaining false-quarantine classes found by a full diagnostic sweep (Codex task)

Worktree `/Users/ulasctmac/projects/keyif-mobile-m8` (feature/mobile-m8, HEAD fa690dd). Tool
`tools/catalog-assets/normalize-origin.mjs` (`a04-editor-origin-v3`).

## Evidence

- **Pinned pilot v2** (`~/catalog-assets/a04-20261024/pilot-v2`, tool 43ff1987…):
  - pendant, floor lamp and fridge-mini staged; oven quarantined (all expected);
  - mirror and coffee table (MI2glTF) still quarantined with `RAW_ACCESSOR_RANGE_MISMATCH`;
  - radiator (Blender) quarantined with `RAW_RETAINED_EXTENSION_MISMATCH`.
- **Root diagnostic sweep** (local worker, committed v3 tool, all 263 main-cohort primaries, numbers only,
  no outputs kept; script `scratchpad/a04sweep/sweep.mjs`): **157 staged and 106 quarantined**, in four
  classes:

| # | Class | Count | Root cause (verified) |
|---|---|---:|---|
| 1 | MI2glTF `RAW_ACCESSOR_RANGE_MISMATCH` | 77 | POSITION `min`/`max` are written as 15-significant-digit decimals, e.g. `-0.406162440776825`. The writer writes the exact float32 value, `-0.40616244077682495`, and `Math.fround(source) === output` on every component checked. Only POSITION carries min/max. |
| 2 | Blender `RAW_RETAINED_EXTENSION_MISMATCH` | 18 | The writer adds `KHR_materials_clearcoat.clearcoatRoughnessFactor: 0` when the source omits it. 0 is the Khronos spec default. The sweep found no other extension payload difference. |
| 3 | glTF-Transform `UNSUPPORTED_RAW_PROPERTY` | 5 | `buffers[0].name = "buffer"` (meshopt files with a fallback buffer). Buffer keys allow only `byteLength extensions`. |
| 4 | glTF-Transform `TRANSLATED_BOUNDS_MISMATCH` | 6 | The bottom-centre residual is micro-scale (max \|v\| ≈ 6.4e-6 m, e.g. `[0,-5.18e-6,0]`), above today's 1e-6 m "changed" threshold. A µm translation on quantized, scaled hierarchies then misses the 1e-6 bounds check. |

## Required change (minimal, fail-closed; each allowance recorded)

1. **Float32-equal POSITION ranges.** In `compareAccessorUses`, accept a POSITION `min`/`max` pair when
   every source component `s` and output component `o` satisfy `Number.isFinite(s)` and
   `Math.fround(s) === o`. Everything else stays exact: presence, array length, the non-POSITION rule,
   type, componentType, count and normalized. Record `position_range_float32_normalized: <count>` in
   the proof.
2. **Spec-default extension fields.** Retained extension payloads may differ only by keys present in the
   output, absent in the source, and listed in an explicit table `SPEC_DEFAULT_FIELDS`. Initially the
   table holds one entry, `{'KHR_materials_clearcoat': {clearcoatRoughnessFactor: 0}}`, and the added
   value must equal the table value exactly. All source keys and values stay exact. Record each
   allowance (location, extension, key) in the proof and receipt as `spec_default_fields_added`.
   No other extension or key is allowed.
3. **Buffer names.**
   - Allow `buffers[i].name` only as a non-empty string; anything else stays `UNSUPPORTED_RAW_PROPERTY`.
   - Root.equals skips buffers, so the tool cannot assume the SDK preserves the name. Prove what the
     writer emits and enforce exactly that:
     - if the name is dropped, record `dropped_buffer_names`;
     - if it is kept, compare it raw.
   - `preserve_bytes` keeps the bytes exactly.
4. **Placement tolerance for "already valid".** Change the changed/preserve decision from
   `|v| > 1e-6` to `|v| > 1e-4` metres (0.1 mm) on each residual component.
   - The editor cannot show a 0.1 mm floor/centre offset.
   - Residuals within the tolerance take `preserve_bytes`; record `preserved_residual` in the receipt.
   - The translated-bounds and residual checks for real translations are unchanged.
   - The pilot wrapper's `ACTION_METRICS_MISMATCH` check (`run-a04-pilot.py`) must use the same
     threshold. Add one shared constant per language and a test that pins both values.
5. **Version and receipts.**
   - Bump `VERSION` to `a04-editor-origin-v4`.
   - `verifyStage` validates the shape of the new receipt fields and their equality with the proof. On
     `preserve_bytes`, `dropped_buffer_names` and `spec_default_fields_added` must be empty.
   - The wrapper accepts v4 and checks the new fields.
6. **Tests** (positive and negative for each class):
   - **Float32 ranges:** a decimal-rounded POSITION min/max stages. A value that is not float32-equal
     fails, and so does min/max on a non-POSITION accessor.
   - **Clearcoat:** the default added stages. A non-default added value fails, an added key not in the
     table fails, and a changed source value fails.
   - **Buffer names:** a named buffer stages and is recorded. An empty or non-string name fails.
   - **Tolerance:** a residual of 5e-6 gives `preserve_bytes`. A residual of 2e-4 gives
     `translate_parent`, which must pass the bounds check.
   - Run both suites, Python with the detector venv.
7. **Docs:** an R5 entry in `A-04-review-fixes.md` and a README note.

## Restrictions

- Edit only `normalize-origin.mjs`, `test_normalize_origin.mjs`, `run-a04-pilot.py`, `test_a04_pilot.py`,
  the README and the review-fixes append.
- Contracts and approved bounds stay unchanged.
- No server writes, no docker, no commit.
- Report in Turkish with literal hashes.

## Binding architect amendments (independent review 2026-10-25: GO with mandatory amendments)

SDK facts verified in the 4.5.0 dist:
- **Buffer names.** The reader keeps buffer names (`createBuffer(bufferDef.name)`) and the writer emits
  non-empty names. `Property.equals` follows each accessor's `buffer` edge with no skip set, so names on
  referenced buffers **are** compared even though the tool skips `buffers` at Root level. Correct the
  spec wording.
- **Meshopt fallback buffers.** The meshopt reader disposes them, so any name on them is lost, and the
  output has one buffer fewer.
- **Clearcoat writer.** It always emits `clearcoatFactor` and `clearcoatRoughnessFactor`.
- **Other default-writing writers.** Transmission, sheen, ior and specGloss always write their
  factors. Specular, volume, iridescence, anisotropy, texture_transform, light, and clearcoat normal
  `scale:1` drop default values. A removed key still fails, which is correct.
- **POSITION min/max.** These are `getMax/getMin` over the data, mapped with `Math.fround`.

1. **Buffer names: settle on keeping the name.** Remove the `dropped_buffer_names` branch.
   - Allow `name` (a non-empty string) only on `buffers[0]`, the GLB buffer, and only when it is not
     a meshopt fallback.
   - A name on a fallback buffer, or on any other buffer, fails `UNSUPPORTED_RAW_PROPERTY`.
   - When translating, require `output.buffers.length === 1` and an exact raw name match on
     `buffers[0]`.
2. **The tolerance check is action-specific.** The final `BOTTOM_CENTER_RESIDUAL` check (1e-6, around
   line 274) becomes ≤1e-4 for `preserve_bytes` and ≤1e-6 for `translate_parent`. `verifyStage` checks:
   - on `preserve_bytes`: `preserved_residual` deep-equals `proof.original_residual`, and every
     component is ≤1e-4;
   - on `translate_parent`: at least one original residual component is >1e-4.

   Keep `checkBounds` unchanged. Record as a known limit that micro-scale translations on scaled or
   quantized hierarchies may fail closed. The sweep must report the measured bounds error for the 6
   class-4 files.
3. **Spec-default fields.**
   - Match retained-extension entries one-to-one by (location, extension name). A whole extension entry
     added or removed still fails.
   - Allow added keys only at the top level of the extension payload, never inside nested
     textureInfo.
   - `SPEC_DEFAULT_FIELDS`: `KHR_materials_clearcoat: {clearcoatFactor: 0, clearcoatRoughnessFactor: 0}`.
     The same writer path adds both.
4. **Float32 ranges.**
   - Apply the rule only on `translate_parent`. `preserve_bytes` compares identical bytes.
   - `position_range_float32_normalized` counts **accessors**, not components.
   - Add a negative test: a stale but finite source min/max that is not float32-equal to the data
     extent must fail.
