# A-05 — remove visible brand marks from two ABO textures (implementation task)

Worktree `/Users/ulasctmac/projects/keyif-mobile-m8` (feature/mobile-m8). The owner approved this on 2026-10-24.
Context:
- `A-03-root-visual-review-2026-10-24.md`, "E3 cohort" section;
- catalogue gate: no brand names;
- ABO licence CC BY 4.0, which permits adaptations if changes are indicated.

## Items

| id | product | mark | current A-01 primary (ai-server) |
|---|---|---|---|
| abo-B07Y2C57KD | window air conditioner (`klima`) | maker wordmark on the front panel | `~/catalog-assets/a01-20261023/curated-inspection-results-v1/run-01/abo-B07Y2C57KD/primary.glb` (sha256 10a3f06aa8c7…) |
| abo-B082MY2MX3 | 7" air circulator (`vantilator`) | maker logo on the fan hub, possibly also on the base | `…/abo-B082MY2MX3/primary.glb` (sha256 a6db70f52d6e…) |

Use the full sha256 values from `~/catalog-assets/a03-20261023/cohort-inputs-v1/cohort.jsonl`. These are public
catalogue assets only; never access `~/renoda-veri`.

## Steps

1. **Locate (read-only).** Extract the baseColor (and emissive, if present) textures of each primary into
   a new directory, `~/catalog-assets/a05-20261024/extract-v1/`. Find every texel region that carries a
   brand mark; check all textures, not only the one visible in the renders. Then copy the textures and a crop
   sheet with the candidate regions outlined to the local scratch directory given by the root (default
   `/private/tmp/keyif-a05/`) and report the pixel rectangles. Do not edit anything yet. **Stop and report**
   so that the root can confirm the regions visually.
2. **Edit (after root confirmation).**
   - Fill only the confirmed rectangles with plain surrounding material: an inpaint or a median/texture
     fill that matches the panel, with no new pattern.
   - Use a tool-only library (Pillow/OpenCV/numpy are fine for tooling; nothing ships in the app).
   - Keep the texture size, format, colour space and every other pixel byte-identical outside the
     rectangles. Prove it with a masked diff.
   - Repack the GLB with the pinned glTF-Transform worker image, replacing only the image bytes.
   - Geometry, accessors, materials, samplers and nodes must stay identical. Prove it with a raw JSON
     comparison that permits only the image bufferView size/offset changes the repack needs, plus a
     typed-data hash comparison.
   - Write the output to `~/catalog-assets/a05-20261024/edit-v1/<id>/` with a receipt containing:
     - the source and output sha256;
     - the rectangles;
     - the per-image changed-pixel counts;
     - the tool version;
     - `modification: "brand mark removed from texture"`;
     - `import_ready: false`.
3. **Re-evidence.** Following the root's existing wrappers:
   - run the A-01 inspection on the edited GLBs into a new results directory;
   - run the A-03 E3 render (`tools-reviewed-e3`) into a new render directory;
   - build a QA sheet.

   Use new directories only, under nohup. The root reviews the renders.
4. **Licence record note.** For the final manifest: CC BY 4.0, credit "Amazon.com". Changes: brand
   mark removed from texture.

## Restrictions

- New server directories only. Originals and existing results are immutable.
- No DB/R2/live, no paid or AI image models, no commit.
- Keep any helper script in `tools/catalog-assets/` with a focused test of the masked-diff/raw-compare
  logic. Run the existing catalog-assets tests.
- Report in Turkish at the step 1 stop and at the end.

## Root confirmation of step 1 (2026-10-24 17:30)

Root viewed `/private/tmp/keyif-a05/crop-sheet.png`. Approved rectangles (2048² textures, `[x1,y1,x2,y2)`):
- **AC-W1** `abo-B07Y2C57KD` [1388,1100,1418,1164): fill **baseColor (image-2)** and
  **metallicRoughness (image-1)**, where the wordmark is visible in both. The normal map is flat there;
  leave it unchanged.
- **FAN-W1** `abo-B082MY2MX3` [630,1920,724,2028): fill **baseColor (image-2)** only. The other maps
  show no mark.
- **AC-B1** `abo-B07Y2C57KD` [1544,1103,1579,1138) (ENERGY STAR certification badge, a third-party
  trademark): remove it too. Fill baseColor and metallicRoughness with the surrounding panel values. In
  the normal map, replace the region with the surrounding flat normal so that no badge relief remains.

Proceed with steps 2–4 for exactly these regions and maps. Fill strategy:
- **baseColor and metallicRoughness:** copy the surrounding panel's local median per channel. For the
  fan hub, a dark near-uniform plastic, a median fill is fine. Use a soft 2–3 px feather only inside
  the rectangle.
- **Normal map:** fill with the median of the surrounding normals.
- **Encoding:** keep WebP lossless if the source is lossless. If the source is lossy, re-encode only
  that image, at quality at least as high as the source. Prove the outside-rectangle pixel difference
  against the decoded source; for lossy sources, report max/mean.
