# GENEL-27: The model worker checks what a file declares, what it draws and what it tells the vendor

ClickUp: z8tj1j8tnh, z8tj1j8tne. Branch `fix/genel-model-isleyici`, from `main` 2f50602a6.
Status: implemented, waiting for review.

## Goal

An uploaded model always ends in a decision the vendor can read. A model that is approved draws no more than the limit says, has whole
geometry and has its phone copy.

## Rules

**1. A model from outside is worked on in a process of its own** (`apps/worker/src/model-child.ts`)

- The process does every step on the file and returns the results: conversion from OBJ or glTF, reading, inspection, normalising, the closed
  side, writing, validation, height map, phone copy; or, for a photo model, the measurement of the vendor's scan (`model-steps.ts`). The
  worker itself never opens the file. It returns results, rather than being a trial run, so that no step is done twice and none on such a
  file is left in the worker.
- Limits, `MODEL_LIMITS`: 20 s for all steps, 768 MB of JavaScript heap and 1,200 MB of memory in total. The slowest sound model measured took
  under 4 s and the largest stayed under 1 GB. The total is read from `/proc`; on a system without it the other two limits hold.
- A model over a limit, or whose process ends by itself (a full heap too), is rejected with `GLB_TOO_COMPLEX` and not tried again.
- What is not the file's fault is an ordinary error, and the queue tries again; after the last try the asset is `FAILED` with
  `PROCESSING_FAILED`, never rejected. That is a process that does not start, one that is killed from outside, one that had less than half of
  its time on the processor when the time was up (read from `/proc`; without it the time alone decides), and a temporary file that cannot be
  written.
- The process gets no setting of the worker except `NODE_ENV`, `PATH` and `TMPDIR`. It has a directory of its own for temporary files,
  removed with it. It ends with its job, with a job that is stopped, and with the worker.
- One such process at a time, whatever the queues' concurrency.
- FBX and USDZ are first converted by Blender, which has its own process and limits; the GLB that comes out goes the same way.

| Who reads a model | Where |
|---|---|
| `process-asset` (all uploads; the phone copy too), the scan of a photo model | model process |
| Catalogue inspection | has a process of its own already (`catalog/inspect.ts`) |
| Repair, refinement, mobile and height-map backfills | the worker or a command: models that passed the model process, or Blender's output from one |
| Placeholder box, photo model build and render | the worker: our own generator's files |
| Catalogue import commands | an operator's command, on bundles that were inspected |

**2. Declared counts must fit the data** (`apps/worker/src/glb-limits.ts`)

- `readGlb` checks the JSON of the file before the library builds anything from it, so every caller gets the check. An uploaded `.gltf` gets
  the same one.
- Types are those of the format, counts are whole numbers, a reference is the number of an entry that is there, and every accessor, sparse
  part, compressed view and image lies inside the data. A list that is `null` counts as absent; elements without data are zeros.
- All data together is at most 128 MB once read. A plain 60 MB upload fits.
- The images of a model are JPEG, PNG or WebP, by their content (`TEXTURE_FORMAT`).
- A refused file is an ordinary failed validation: `GLB_DATA_MISMATCH`, `GLB_TOO_COMPLEX` or `TEXTURE_FORMAT`.

**3. The triangle count is what the default scene draws**

- A mesh counts once for every node that uses it and for every instance of `EXT_mesh_gpu_instancing`. In the worker `meshDraws` in `glb.ts` is
  the one place that counts; `inspectGlb` (vendor check, photo model, catalogue facts) and the phone copy's limit read it.
- The seed (`apps/api/prisma/seed/storage.ts`) and the admin's proxy page (`apps/api/src/admin/glb-inspect.ts`) keep counts of their own, each
  mesh once.
- No model in the repository or the seed is over a limit with the new count. One test fixture changes (148 to 308 triangles).
- A catalogue bundle inspected before this change, with a model that uses one mesh more than once, has the old count in its record. Its
  import stops with `stage_record_mismatch`; inspect the bundle again.

**4. Damaged geometry is refused** with `GEOMETRY_INVALID`: a point or a node of a drawn part without a finite position, or an index that is not a whole
number from 0 to the last vertex. The restart value of `KHR_mesh_primitive_restart` is allowed. It is the only message then, because the
other figures come from the same points. A part with a scale of 0 (hidden or flat) is sound.

**5. The phone copy and the iPhone copy (USDZ) are stored while the row still has the same model** (`glb_object_key`) and is `ADMIN_REVIEW` or
`VALIDATED`. An approval that comes first no longer loses the phone copy. A rejected or replaced model gets none. An approved version that is
no longer the current one does, because designs made with it still show it.

**6. The vendor gets a plain sentence.** `ConversionError.detail` holds the converter's own words (commands, paths) and goes to the worker's
log only.

The screens translate the codes (`assetIssues` in the web and mobile locale files); the four new ones have a text in both languages.

## Files

- Worker: `model-child.ts`, `model-child-entry.ts`, `model-steps.ts`, `model-convert.ts` (from `convert.ts`) and `glb-limits.ts` (new), `glb.ts`,
  `convert.ts`, `pipeline.ts`, `photo-model-scan.ts`, `photo-model/scan-source.ts`, `catalog/inspect-core.ts` (shares the image check), and
  their tests; `scripts/build-catalog-inspector.mjs` (the new file on its list of allowed sources).
- Locales: `apps/web/src/i18n/locales/{tr,en}.json`, `apps/mobile/src/i18n/locales/{tr,en}.json` (four lines each).

## Acceptance criteria

- Over time, over memory, ended by itself: rejected, once. Not started, killed from outside, without the processor, disk full: failed and
  tried again. No process and no file stays behind, and the worker stays responsive (`model-child.test.ts`, `model-convert.test.ts`,
  `pipeline.test.ts`).
- Files that declare more than they hold, or more than the bound, are refused before the data is read; plain, interleaved, sparse and
  meshopt-compressed files and every model of the seed still read (`glb-limits.test.ts`).
- Ten nodes with one mesh count ten times; instances count; meshes outside the default scene do not (`glb.test.ts`).
- NaN, infinite positions and indices that name no vertex are refused; hidden and flat parts pass (`glb.test.ts`).
- The update of both copies names the model and both states; the vendor's text has no path or command (`pipeline.test.ts`, `convert.test.ts`).

## Not touched

`apps/worker/src/main.ts` and `storage.ts` (open PR #340), the Prisma schema, OpenAPI and the API client, the limits of a finished model.

## Limits

- Models that are already published are not checked again. One that was approved with the old count stays as it is.
- Reasons already stored on old rows keep their old text.
- Draco-compressed files are still refused as unreadable (`GLB_INVALID`): the worker has no decoder for them. AVIF and KTX2 images are refused
  with `TEXTURE_FORMAT`.
- A node stored as a matrix with a scale of 0 is not refused. A flat part stored that way stays, but loses its rotation.
- A position that is not finite is refused even when no triangle uses its vertex.
- A worker that is killed, not stopped, leaves the temporary directory of the model it had (`keyif-model-*`); it goes with the container.
- The size of a model counts an instanced mesh at its node only, not at every instance.
- The catalogue import gets rules 2 and 3. It does not refuse damaged geometry yet.
