# OC-26: forma instanced parts (GLB node transforms)

Status: implemented on `fix/sculpt-glb-node-transforms` (from `origin/main` 7607da5d3). Launch-blocking.

## Bug

forma 0.4.6, the Sculta modeller the worker runs for the DETAILED engine, **instances** parts. When two parts
are the same mesh up to placement, the GLB holds one mesh that several nodes use, and every node after the
first has its own `translation` (and `scale`; rotations are baked by forma itself). It is not limited to
identical parts: boxes that differ only in size and place share one mesh too, through a non-uniform `scale`.

Our readers of a build's `out.glb` assumed "forma writes no node transforms":

| Reader | Effect of a transformed node |
| --- | --- |
| `apps/api/src/photo-model/agent-checks.ts` `glbFacts()` | returns `null`, so `geometryCheck` says "the model file of this build could not be measured; build again" and `finish` is refused on every build |
| `apps/api/src/photo-model/agent-thickness.ts` `glbPartMeshes()` | skips the node, so its part has no thickness measure |
| `apps/api/src/photo-model/agent-finish.ts` `applySwatch()` | a mesh used by several nodes gets UVs from the first node's placement only |

`sculpt-report.ts` `glbMaterials()` reads names only, so it was not affected. `agent-colour.ts` and
`swatch-tile.ts` do not read nodes.

## Evidence

- Run `0b4be2a5` (Opus, high effort): 13 builds, 3.09 USD, ended `FAILED` / `DRAFT_UNUSABLE`. Its GLB had
  6 nodes and 5 meshes, and node `back_leg_r` used mesh 0 with translation `[0.38, 0, 0]`. With the transforms
  applied, 10 of the 13 builds would have passed the geometry check.
- Reproduced on this host with the pinned binary (`infra/vendor/forma`, sha256 `e6d845b1…`, run directly,
  `forma eval --scene --strict --critique --no-fs --json --unit mm`). The script is
  `apps/api/src/photo-model/__fixtures__/oc26/forma-chair.forma`, a seven-part chair. forma wrote **7 nodes, 3
  meshes**. Mesh 0 is used by `back`, `front_leg_l`, `front_leg_r` and `seat` (the last three with
  translation and non-uniform scale). Mesh 1 is used by `back_leg_l` and by `back_leg_r` (translation
  `[0.36, 0, 0]`). `glbFacts` returns `null` on it, and the thickness reader skips four of the seven parts.

Most furniture has repeated parts, so most DETAILED runs hit this.

## Fix

**At the source, in the worker.** The new module `apps/worker/src/photo-model/sculpt-glb.ts` exports
`bakeNodeTransforms(glb, maxBytes)`. `sculpt-job.ts` `readEval()` calls it on every finished eval: the
script's eval and the worker's own union eval. The call runs after the existing self-containment check
(`glbMaterials` on forma's bytes) and before the materials are read, the report is described, or `out.glb` is
stored. Both sandbox adapters (`sculpt-local.ts` docker and `sculpt-runner-adapter.ts` sidecar) only return
`files.glb` to the job, so this one place covers both.

The bake (glTF-Transform 4.5.0, already a worker dependency, reusing `readGlb`/`writeGlb` of `src/glb.ts`):

1. A cheap check of the JSON chunk first. A file with no transform key on any node and no mesh used twice is
   returned **as it came, byte for byte**. The common case and all existing fixtures are unchanged.
2. Every node's world matrix is read from the file as it came, so parents are included.
3. Each node that uses a mesh already claimed by an earlier node gets `mesh.clone()`.
4. `transformMesh(mesh, world)` applies the matrix to POSITION, NORMAL (inverse transpose) and TANGENT.
   It detaches primitives shared with another mesh and reverses the winding for a negative determinant.
   (Checked in `node_modules`: `transformMesh` does not clone a mesh that several nodes share, and
   `clearNodeTransform` uses the node's local matrix and pushes it into the children. Neither is enough on
   its own, which is why step 3 exists and why the world matrix is applied directly.)
5. Every node is set to identity, so the writer omits `translation`, `rotation` and `scale`. Accessors that
   nothing uses any more are disposed, so they are not written.
6. The file is written. Node names and order are kept. A cloned mesh is appended after the file's own
   meshes. The output is deterministic: the same input bytes give the same output bytes, and a test pins
   this against a committed file.

Failures follow the job's existing style: a failed build report (`EVAL_FAILED`) that the agent reads, never a
job failure.

- A file the bake cannot read or write: "forma gave no readable model for this script", the text already used
  for an unreadable GLB.
- A baked file over `PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['out.glb']` (16 MiB): "the model is too large once its
  repeated parts are written out one by one; use fewer triangles".
- A transformed file is never stored. The output is checked again with `glbNeedsBake(out) === false`.

**API: kept strict (the smaller correct change).** `glbFacts`, `glbPartMeshes` and `applySwatch` are left as
they were; only their comments now point at the worker bake. The reasons:

- After the bake, no stored build has a transform, so each reader's "one node per part, in place" assumption
  holds again.
- Making three hand-written readers transform-aware would mean TRS, matrix and parent support in each of
  them: about three times the code and three new places for bugs, for files that no longer occur.
- `finish` only runs after `geometryCheck` passed, and that requires a file with no transforms. The strict
  readers therefore stay consistent with each other.
- The text "could not be measured; build again" is now true. A build stored before this fix becomes
  measurable when it is built again after deploy, and a file that is unmeasurable for another reason is a
  real fault.

Agent prompts and tools are unchanged: `agent-prompts.ts` is not touched, so the sc-1..sc-3 byte hashes hold.
forma's previews come from re-running the script in the render step, so they are unaffected.

## Tests

- `apps/worker/src/photo-model/sculpt-glb.test.ts` (new, 5 tests):
  - On the real forma file: no transform key, one mesh per node, names and order kept.
  - Each node's world box is the same before and after, and equals forma's own reported part boxes.
  - The output is byte-identical to the committed `forma-chair.baked.glb` and to a second run.
  - A synthetic file with a nested parent, a rotation and a non-uniform scale: boxes match, normals are
    rotated and unit length, and the replaced accessors are dropped.
  - A file with nothing to bake comes back unchanged (the same Buffer).
  - Refusals: `TOO_LARGE` and `UNREADABLE`.
- `apps/worker/src/photo-model/sculpt-job.test.ts` (+1): the job with the real forma file stores the baked
  bytes. The report's parts, materials and `glbBytes` agree with it.
- `apps/api/src/photo-model/agent-instancing.spec.ts` (new, 4 tests):
  - The raw file is unmeasured (the bug).
  - The baked file: `glbFacts` reads 7 parts and a 400 x 400 x 740 mm box, and `geometryCheck` is ok.
  - The thickness reader sees all seven parts, each leg where forma put it.
  - `applySwatch` gives every wooden part its own UVs (4 instead of 1).
- Fixtures: `apps/api/src/photo-model/__fixtures__/oc26/forma-chair.{forma,glb,baked.glb}`.

To regenerate the fixture, run the pinned forma on `forma-chair.forma` with the job's eval flags, then
`bakeNodeTransforms`.
