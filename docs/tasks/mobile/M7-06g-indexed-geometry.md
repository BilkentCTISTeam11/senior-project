# M7-06g — Index non-indexed geometry in mobile GLB derivatives (Scene Viewer)

Status: open. Branch `feature/mobile-m7` (after `8c6c251`).

**Scope:** `apps/worker/src/glb.ts`, `glb.test.ts`, and `docs/tasks/mobile/M7-06f-verification.md` (append a
section).

**Rules:**
- no dependencies;
- do not run the backfill;
- `/tmp/keyif-m7-06g-*` paths;
- do not commit.

## Evidence (2026-10-10, Galaxy S24, Scene Viewer over an HTTPS tunnel)
- The regenerated chair derivative (`addedDefaultScene: true`) still fails with "Couldn't load object".
- Its two primitives have **no indices**: Kenney source models are non-indexed.
- The same file after `weld()` (indices added, meshopt re-applied) **loads**.
- The regenerated sofa (normals added by 06f) now **renders correctly**.
- So Scene Viewer needs indexed TRIANGLES. The default scene was not the cause, but it stays.

## What to build
1. **Index non-indexed primitives** in `buildMobileDerivative`.
   - Run it **before** the smooth-normal pass and before `meshopt()`.
   - For non-indexed `TRIANGLES` primitives, use `@gltf-transform/functions` `weld()`, which merges identical vertices
     and adds indices.
   - `weld()` can merge vertices across hard edges only when their attributes, normals included, are identical. Hard
     normals stay separate, so shading is preserved.
   - If welding is not appropriate, at least add sequential indices (`0…n-1`) so every primitive is indexed.
   - Report `indexedPrimitives: number` in `MobileDerivativeReport`.
2. **Do not change** the source document or the full GLB. `normalizeGlb` stays as it is; indexing the full GLB is a
   follow-up, together with the immutable-key one.
3. **Tests:**
   - a non-indexed primitive → the derivative is indexed;
   - the triangle count is unchanged;
   - existing normals keep their per-face values (no smoothing across hard edges);
   - already-indexed primitives are untouched (`indexedPrimitives === 0`);
   - still meshopt-compressed.

## Verify
Worker lint, typecheck and tests. In `M7-06f-verification.md`, append:
- the evidence;
- the backfill command to rerun after this commit: `pnpm --filter @keyif/worker mobile:backfill --all` (plan),
  then `--all --confirm`.
