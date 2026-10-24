# A-04 R3 — permit only the pinned writer's `asset.generator` on the translated path (Codex task)

Worktree: `/Users/ulasctmac/projects/keyif-mobile-m8` (branch feature/mobile-m8, HEAD 4f2d51d).
Tool: `tools/catalog-assets/normalize-origin.mjs` (A-04, R1+R2 reviewed GO, commit a9b0d90).
Tests: `tools/catalog-assets/test_normalize_origin.mjs` (21). Context: `A-04-editor-origin-compatibility.md`,
`A-04-review-fixes.md`. Owner approved this direction on 2026-10-24.

## Problem

The A-01 primaries' `asset.generator` values are glTF-Transform v4.5.0 (136), `MI2glTF` (85, untouched ABO
originals) and `Khronos glTF Blender I/O v4.2.70` (48, parametric fixtures and SAM 3D). On the
`translate_parent` path the output is written by the pinned glTF-Transform worker, which writes its own
generator string. `compareRestored` requires `isDeepStrictEqual(rawA.json.asset, rawB.json.asset)`
(`RAW_ASSET_METADATA_MISMATCH`, normalize-origin.mjs:189). So every changed MI2glTF or Blender input fails,
although the only difference is a truthful writer identity.

## Required change (minimal, fail-closed)

1. **Allow exactly one difference.** On the translated path (`changed === true`), the raw asset
   dictionaries may differ only in `generator`, and only when all of these hold:
   - the output generator equals the pinned writer's string. Derive it from the pinned worker or SDK at
     runtime if the worker exposes it. Otherwise use one named constant, and add a test proving the real
     pinned worker writes exactly that string;
   - the source generator is absent or a non-empty string;
   - every other asset key is deep-equal: `version`, `minVersion`, `copyright`, `extras` and any other key,
     with the same key sets apart from `generator`. Copyright loss or change must still fail (licence
     provenance).
   On the unchanged path (`preserve_bytes`) the bytes are identical; keep the exact comparison.
2. **No other comparison weakens.** If `Root.equals` or the canonical rewrite comparison sees the asset
   generator, neutralise it only on throwaway copies, with the same three conditions. Do not add
   `generator` to any skip set used for other properties. Every other check stays byte- and
   property-exact: wrapper, nodes, scenes, accessors, typed data, extensions, full-document and canonical
   checks.
3. **Record provenance.** Add `source_asset_generator` (string or null) and `output_asset_generator` to the
   proof/receipt. Bump `VERSION` to `a04-editor-origin-v2`, and keep the receipt validator's version check
   consistent.
4. **Tests** (real pinned worker where the existing suite uses it):
   - positive: an off-centre fixture whose source generator is `MI2glTF`, and one with
     `Khronos glTF Blender I/O v4.2.70`. Both must stage `translate_parent`, record both generator fields,
     and keep all other content identical;
   - positive: an absent source generator on the translated path;
   - negative: a writer that emits any other generator string fails `RAW_ASSET_METADATA_MISMATCH`;
   - negative: copyright changed or dropped, an `asset.extras` change and an extra asset key each still fail;
   - negative: a non-string or empty source generator is rejected before decoding
     (`UNSUPPORTED_RAW_PROPERTY`, consistent with R2);
   - the existing R1 test that asserts common-mode generator loss: keep its intent. A reader or writer
     that silently loses source metadata other than the declared generator replacement must still fail.
     Adjust it only as far as the new rule requires, and explain why in the report.
   - Run all catalog-assets tests: `node --test tools/catalog-assets/test_*.mjs` and
     `python3 -B -m unittest discover -s tools/catalog-assets -p 'test_*.py'`.
5. **README** section for R3, and an R3 entry appended to `docs/tasks/mobile/A-04-review-fixes.md`
   (implementation notes only; the root records review).

## Restrictions

Edit only `normalize-origin.mjs`, `test_normalize_origin.mjs`, the catalog-assets README and the
`A-04-review-fixes.md` append. Do not touch any other tool, the A-03 renderer, the worker, app code or other
WIP. No server runs, no DB/R2, no paid calls, no commit. Stop and report in Turkish: changed files,
test evidence and any open question.

## Binding architect amendments (independent review 2026-10-24: GO with amendments)

glTF-Transform 4.5.0 behaviour (verified in `@gltf-transform/core@4.5.0` dist):
- The reader never copies the source `generator`. The Root asset keeps the SDK default
  `glTF-Transform v4.5.0`, and the reader copies `copyright`/`extras` only when truthy.
- The writer emits `{generator:'glTF-Transform v4.5.0', ...root.getAsset()}`.
- Therefore `Root.equals` and the canonical comparison never see the source generator; only the raw
  check does.

1. **Step 2 needs no code.** Do not add any neutralisation for `Root.equals` or the canonical
   comparison; it would be dead code that widens what can be missed. State this in the README.
2. **Use a constant.** `WRITER_GENERATOR='glTF-Transform v4.5.0'`, documented next to the pin. Never
   derive the expected value from the writer output or from `getAsset()` alone; that is circular.
   Add a runtime guard in `normalize`: the decoded source doc's `getRoot().getAsset().generator` must
   equal the constant, else fail with the new code `RUNTIME_GENERATOR_MISMATCH`.
3. **The local test worker is not the pinned worker** (sha 2977f8… vs 0efd1e…). The test proves the
   constant only against the resolved `@gltf-transform/core`, so also assert that its package version
   is `4.5.0`.
4. **Failure codes.**
   - `minVersion` and extra asset keys are already refused before decoding (`UNSUPPORTED_RAW_PROPERTY`,
     R1 audit test). Do not expect `RAW_ASSET_METADATA_MISMATCH` for them.
   - The real SDK keeps copyright and extras. The negatives for copyright change, copyright drop and
     extras change therefore need a test writer that edits the written raw JSON and repacks, so the
     raw check is what catches them.
5. **Pre-decoder rejection.** A present `asset.copyright` that is not a non-empty string fails
   `UNSUPPORTED_RAW_PROPERTY`. A present `generator` that is not a non-empty string fails the same way.
   This applies on both paths; say explicitly that it also tightens the unchanged path.
6. **R1 test rewrite.**
   - The old generator-loss assertion becomes a positive case: translation staged and
     `source_asset_generator` recorded.
   - Keep the common-mode intent with a test worker whose `readGlb` deletes the Root asset copyright
     on both decodes. `Root.equals` passes there, so the case must fail `RAW_ASSET_METADATA_MISMATCH`.
7. **Exact comparison.** Run `isDeepStrictEqual` on copies with `generator` removed. Require the
   output to have a `generator` key equal to the constant, with no other key added or removed.
8. **Receipt validator (`verifyStage`).** For staged receipts:
   - `source_asset_generator` must be a non-empty string or null;
   - on `translate_parent`, `output_asset_generator` must equal the constant;
   - on `preserve_bytes`, `output_asset_generator` must equal the source generator.

   v1 receipts now fail `INCOMPLETE_RECEIPT`, which is intended; the identity hash changes too.

Trade-off accepted: a staged translated GLB loses the source generator string, so the receipt is its
only record. Any later A-01 rebuild must read it from the receipt.
