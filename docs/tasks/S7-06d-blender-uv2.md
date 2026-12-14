# S7-06d — Authored lightmap UVs (uv2) for catalogue products

Status: spec only (2026-12-14). Not implemented in this window; the catalogue assets, manifests and import data are
produced by the main orchestrator window (AGENTS.md, CV2 scope item 4).

## Goal

Every imported product GLB carries a non-overlapping lightmap UV set, so the bake no longer has to unwrap at runtime
(S7-06c) and gets artist-quality charts (fewer seams, better packing, padding tuned to texture size).

## Pipeline change (Blender headless, catalogue import)

- In the Blender step of the catalogue import (`tools/catalog-cv216/blender` or its successor), per mesh object:
  add a second UV layer `lightmap`, run **Smart UV Project** (angle 66°, island margin 0.02) followed by
  **Lightmap Pack** (or xatlas, MIT, via its Python binding — licence recorded), margin ≥ 2 px at 256 px per metre².
- Export with both UV layers: glTF `TEXCOORD_0` (material UVs, unchanged) and `TEXCOORD_1` (lightmap).
- Mark the mesh: glTF `mesh.extras.lightmapUv = true` (three `GLTFLoader` copies extras to `userData`).
- Validation in the import gate: UV1 inside [0, 1]; overlap ratio (rasterised at 256²) < 0.5 %; per-face texel density
  spread within 4×.

## Runtime (already in place after S7-06c)

`receiverUv.ts` honours `userData.lightmapUv === true` + `uv1`: chart descriptor `uv: 'mesh'`, uv1 remapped into the
item's atlas rectangle. Products without it keep the 06c unwrapper.

## Hand-over

The main window adds the Blender step and re-exports; this window only checks the gate and a bake of the reference
room. No catalogue data is produced here.
