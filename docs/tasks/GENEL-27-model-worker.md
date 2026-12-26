# GENEL-27: The model worker checks what a file declares, what it draws and what it tells the vendor

ClickUp: z8tj1j8tnh, z8tj1j8tne. Branch `fix/genel-model-isleyici`, from `main` 2f50602a6.
Status: implemented, waiting for review.

## Goal

An uploaded model always ends in a decision the vendor can read. A model that is approved draws no more than the limit says, has whole
geometry and has its phone copy.

## Rules

**1. Declared counts must fit the data** (`apps/worker/src/glb-limits.ts`)

- `readGlb` checks the JSON of the file before the library builds anything from it, so every caller gets the check: vendor uploads, photo
  models, repairs, backfills and the catalogue import. An uploaded `.gltf` gets the same check.
- Every accessor, sparse part, compressed view and image must lie inside the data that is there.
  The positions of a mesh must be in the file at all.
- What a file may legally declare without data (zero-filled accessors), compressed (meshopt) or several times over the same data has one
  upper bound, `GLB_LIMITS`: 128 MB of data once read, 10 million drawn vertices and indices, and a number of nodes, meshes, primitives,
  materials, images and JSON values. All textures together may have the pixels of eight 4096 x 4096 images. `normalizeGlb` checks
  that before it decodes one.
- The bounds are far above the limits of a finished model (50,000 triangles, 5 MB, 2048 px), so a file that is only too detailed still gets
  the message with its own numbers. A plain 60 MB upload fits.
- A refused file is an ordinary failed validation: `GLB_DATA_MISMATCH`, `GLB_TOO_COMPLEX` or `TEXTURE_OVER_BUDGET`.
- The closed-side measurement also has a limit on points, not only on triangles.

**2. The triangle count is what the default scene draws**

- A mesh counts once for every node that uses it and for every instance of `EXT_mesh_gpu_instancing`. `meshDraws` in `glb.ts` is the one
  place that counts; `inspectGlb` (vendor check, photo model, catalogue facts) and the phone copy's limit read it.
- No model in the repository or the seed is over a limit with the new count. One test fixture changes (148 to 308 triangles).

**3. Damaged geometry is refused** with `GEOMETRY_INVALID`: a drawn point or node without a finite position, or an index beyond the last
vertex. The restart value of `KHR_mesh_primitive_restart` is allowed. It is the only message then, because the other figures come from the
same points.

**4. The phone copy is stored while the row still has the same model** (`glb_object_key`) and is `ADMIN_REVIEW` or `VALIDATED`. An approval
that comes first no longer loses it. A rejected or replaced model gets none. An approved version that is no longer the current one does,
because designs made with it still show it.

**5. The vendor gets a plain sentence.** `ConversionError.detail` holds the converter's own words (commands, paths) and goes to the worker's
log only.

The screens translate the codes (`assetIssues` in the web and mobile locale files); the three new ones have a text in both languages.

## Files

- Worker: `glb-limits.ts` (new), `glb.ts`, `convert.ts`, `pipeline.ts`, `repair/closed-side.ts`, `photo-model/scan-source.ts`, and their tests;
  `scripts/build-catalog-inspector.mjs` (the new file on its list of allowed sources).
- Locales: `apps/web/src/i18n/locales/{tr,en}.json`, `apps/mobile/src/i18n/locales/{tr,en}.json` (three lines each).

## Acceptance criteria

- Files that declare more than they hold, or more than the bounds, are refused before the data is read; plain, interleaved, sparse and
  meshopt-compressed files and every model of the seed still read (`glb-limits.test.ts`).
- Ten nodes with one mesh count ten times; instances count; meshes outside the default scene do not (`glb.test.ts`).
- NaN, infinite positions and indices beyond the vertices are refused (`glb.test.ts`).
- The phone copy's update names the model and both states; the vendor's text has no path or command (`pipeline.test.ts`, `convert.test.ts`).

## Not touched

`apps/worker/src/main.ts` and `storage.ts` (open PR #340), the Prisma schema, OpenAPI and the API client, the limits of a finished model.

## Limits

- Models that are already published are not checked again. One that was approved with the old count stays as it is.
- Reasons already stored on old rows keep their old text.
- When a worker dies in the middle of a job, the queue gives the job up and the asset stays in `VALIDATING`. The repair belongs in the
  `failed` handler of `main.ts` and waits for PR #340.
- Draco-compressed files are still refused as unreadable (`GLB_INVALID`): the worker has no decoder for them.
- The size of a model counts an instanced mesh at its node only, not at every instance.
- The catalogue import gets rules 1 and 2. It does not refuse damaged geometry yet.
