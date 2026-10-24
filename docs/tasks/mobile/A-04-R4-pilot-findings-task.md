# A-04 R4 — fix two false quarantines found by the pinned pilot (Codex task)

Worktree `/Users/ulasctmac/projects/keyif-mobile-m8` (feature/mobile-m8, HEAD ed6bb18 + uncommitted pilot
files). Tool `tools/catalog-assets/normalize-origin.mjs` (`a04-editor-origin-v2`).

## Pilot result (2026-10-24, pinned image, `~/catalog-assets/a04-20261024/pilot-v1`)

- **Staged as expected (3):**
  - pendant `abo-B0711Q7WK7` — `translate_parent`;
  - floor lamp `abo-B082JHMPP2` — `translate_parent`;
  - `fridge-mini` — `preserve_bytes`.
- **Quarantined as expected (1):** built-in oven, `UNRESOLVED_OR_EXCLUDED_BINDING`.
- **Unexpected quarantines (3):**
  - mirror `abo-B07255WMBH` (MI2glTF) — `UNSUPPORTED_RAW_PROPERTY`;
  - coffee table `abo-B07GFG6JN7` (MI2glTF) — `UNSUPPORTED_RAW_PROPERTY`;
  - panel radiator fixture (Blender I/O) — `RAW_ACCESSOR_RANGE_MISMATCH`.
- Every original was unchanged, and every failure was fail-closed.

Root diagnosis (read-only, local copies):

1. **Radiator: the accessor order changes.** The source (Blender) orders accessors per primitive as
   `POSITION, NORMAL, TEXCOORD_0, indices`. The glTF-Transform 4.5.0 writer emits all index accessors
   after the first primitive's attributes: source order
   `[P,N,T,I, P,N,T,I, P,N,T,I, P,N,T,I]` becomes `[P,N,T,I, I,I,I, P,N,T, P,N,T, P,N,T]`.
   `compareRestored` compares `accessors[i].min/max` by **index**, so equal data reports a mismatch.
   The source min/max equal the actual data exactly (verified for all 4 POSITION accessors).
2. **MI2glTF: `textures[i].name` is present.** All MI2glTF ABO originals name their textures.
   `assertRawSchema` allows only `sampler source extensions` on textures, because glTF-Transform has no
   owner for texture-object names and drops them on write. Nothing else in these files is unsupported:
   the samplers are `{}`, and the image names and material extras have owners.

## Required change (minimal, fail-closed)

1. **Compare accessor ranges by reference, not index.** Map each source accessor to its output accessor
   through its use:
   - `meshes[m].primitives[p].attributes[NAME]`;
   - `meshes[m].primitives[p].indices`;
   - also any other referencing site the schema allows, or reject unsupported reference sites.

   Require all of the following:
   - the mapping is a bijection over the accessors referenced by primitives;
   - unreferenced accessors are rejected, as today, or are already refused by the schema; state which;
   - each pair has identical `min`/`max` presence and values;
   - each pair has the same `type`, `componentType`, `count` and `normalized`.

   Keep the typed-data, full-document and canonical comparisons unchanged; they already prove the data.
   Do not weaken anything else.
2. **Allow only the texture-name drop, and record it.**
   - Allow `name` on `textures[i]`, but only as a non-empty string; a non-string or empty name stays
     `UNSUPPORTED_RAW_PROPERTY`. Every other texture key stays unsupported.
   - On the translated path, the output textures must carry no `name`, and every other texture field
     must match after the SDK rewrite. Compare by reference through the material texture slots
     (`baseColorTexture.index` etc.), not by array index, in case the writer reorders textures.
   - Record `dropped_texture_names: [{source_index, slot_refs, name}]` in the proof and receipt.
   - `preserve_bytes` keeps the bytes and the names exactly; record an empty list there.
   - Bump `VERSION` to `a04-editor-origin-v3`, and extend `verifyStage` for the new field.
3. **Tests.**
   - A Blender-like multi-primitive fixture whose writer reorders accessors stages correctly. A real
     min/max change on one accessor, and a `count`/`componentType` swap, still fail.
   - An MI2glTF-like fixture with texture names stages and records the names. An empty or non-string
     name, an extra texture key, and a writer that keeps or changes a texture name all fail.
   - Existing tests stay green. Run the full catalog-assets suites.
4. **Docs.** Add an R4 entry to `A-04-review-fixes.md` and a README note. Include a numeric note on how
   many A-01 primaries carry texture names or multi-primitive meshes, if you can count them read-only on
   the server (counts only).

## Restrictions

- Edit only `normalize-origin.mjs`, `test_normalize_origin.mjs`, the README and the review-fixes append.
- The pilot wrapper is not part of this change.
- No server writes, no docker, no commit.
- Report in Turkish with files, test evidence and counts.

## Binding architect amendments (independent review 2026-10-24: GO with mandatory amendments)

glTF-Transform 4.5.0 was verified in a scratch repro.
- **Accessors.** The writer groups accessors by usage: per-primitive attributes, then all indices, then
  `OTHER`. It writes `min`/`max` only for POSITION and animation input, recomputed with `Math.fround`.
- **Textures.** Textures are emitted only through `createTextureInfoDef`, in material-slot order,
  extension slots included. They are deduplicated by `{source, sampler}`.
- **Samplers.** A sampler is always written, so `{}` becomes `{wrapS, wrapT}`.
- **Unreferenced textures and names.** Unreferenced textures are dropped. `textures[i].name` is never
  read or written.

**A1 (blocking).** The other checks do not "already prove the data" for the radiator. `dataEvidence`
walks `root.listAccessors()` in order, and `Root.equals` uses index-wise `equalsRefSet`. After the range
fix alone, the radiator would fail at `TYPED_DATA_IMAGE_OR_EXTENSION_MISMATCH`, then at
`FULL_DOCUMENT_MISMATCH`.
- Build accessor data evidence by reference traversal: mesh → primitive → sorted attribute semantics →
  indices.
- Run `Root.equals` with `accessors` added to the skip set, plus an explicit check that the accessor
  counts are equal and every accessor is referenced. Accessors are still compared deeply through mesh →
  primitive (`equalsRefMap`/`equalsRef`).
- Keep the canonical comparison unchanged; it passes.
- Never substitute a canonical rewrite of the source (`read(write(a))` vs b). It would hide common-mode
  writer loss.

**A2.** Under the current gates the only accessor reference sites are primitive `attributes` and
`indices`. `targets`, sparse accessors, skins and animations are already refused, images reference
bufferViews, and no supported extension references accessors.
- The mapping must be consistent in both directions; shared accessors are legal.
- Unreferenced accessors are **not** rejected today. Reject them explicitly with the new code
  `UNREFERENCED_RAW_ACCESSOR`.
- A source with `min`/`max` on a non-POSITION accessor, or POSITION without them, still fails closed;
  document it.

**A3. Textures.**
- Do not require the other texture fields to match: sampler presence and index change legitimately, and
  sampler and source semantics are already proven at Document level.
- Require only two things:
  1. no output texture has `name`;
  2. at each slot's JSON pointer, the output slot's texture `source` equals the source's.
- Find slots generically: every `*Texture` object with an integer `index` under `materials[i]`,
  recursively, so clearcoat, sheen, specular and other extension slots are included.
  `KHR_texture_transform` sits on the TextureInfo and is unaffected.
- Reject textures that no slot references, named or not (`UNREFERENCED_RAW_TEXTURE`). This closes an
  existing v2 gap.
- Duplicate texture objects are fine. Require no bijection; record names per `source_index` with
  their slot pointers.

**A4. Receipt.**
- `verifyStage` validates the shape of `dropped_texture_names`: an integer `source_index`, a non-empty
  array of `slot_refs` (JSON pointers) and a non-empty string `name`.
- The list may be non-empty only on `translate_parent`; it must be `[]` on `preserve_bytes`.

**Policy condition.** Confirm with grep, and report it, that the A-01 tools and the app/worker code
never key anything on glTF texture-object names.

## Root counts (read-only, 263 main-cohort A-01 primaries, 2026-10-24)

| generator | texture names | meshes | count |
|---|---|---|---:|
| MI2glTF | yes | single primitive | 85 |
| Khronos glTF Blender I/O v4.2.70 | no | multi-primitive | 34 |
| Khronos glTF Blender I/O v4.2.70 | no | single primitive | 10 |
| glTF-Transform v4.5.0 | no | multi-primitive | 1 |
| glTF-Transform v4.5.0 | no | single primitive | 133 |

So R4 affects up to 85 + 35 primaries, if they need translation. Implementers: skip server counting.

## Review fixes (independent review 2026-10-24: GO; fix before the pinned re-pilot)

1. **A3 hole via `extras` (normalize-origin.mjs ~212).** `rawTextureSlots` recurses into
   `materials[i].extras`, so `extras:{hiddenTexture:{index:0}}` counts as a slot. That bypasses
   `UNREFERENCED_RAW_TEXTURE`; a probe staged an orphan texture this way. Never treat anything under an
   `extras` key as a texture slot. Then an orphan referenced only from extras must fail with
   `UNREFERENCED_RAW_TEXTURE`. Add that negative test.
2. **The Blender-like reorder fixture copies identical data into all 4 primitives.** Make each primitive's
   POSITION distinct (scaled or offset inside the original bounds), so the positive test proves the
   primitives are paired correctly. Add a negative test that swaps two primitives' POSITION accessors.
3. **Add a positive texture-reorder test with distinct images,** where the raw texture order differs from
   the writer's slot order.
4. **`verifyStage`** must require `receipt.dropped_texture_names` to deep-equal
   `receipt.proof.dropped_texture_names`.
5. Note in the README that `preserve_bytes` is stricter now; it is re-checked in the re-pilot.
