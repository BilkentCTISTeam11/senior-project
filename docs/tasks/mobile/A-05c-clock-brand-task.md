# A-05c — remove the SOLIMO mark from the clock texture (Codex task)

Owner approved on 2026-10-26 (`A-08-owner-decisions-2026-10-26.md`, item 3). Use the same method, tools
and restrictions as A-05 / A-05b (commits 151adad, 5022e6f); see their task files and verification
reports.

## Item and region (root-confirmed 2026-10-26 14:20)

- **Item:** `abo-B076VG6LF3` (wall clock, `duvar-saati`).
- **Current final primary:** the A-06 result, `~/catalog-assets/a06-20261025/results-v1/run-01/abo-B076VG6LF3/primary.glb`.
  Take the exact sha256 from that run's `results.jsonl`. It is byte-identical to the A-04 v4 staged
  output. A local copy is at `/private/tmp/keyif-a08c-visual-holds/inputs/abo-B076VG6LF3.glb`; verify
  its hash before use.
- **Region:** baseColor image 1 (2048²) only, rectangle `[886,318,1092,385)` (half-open). It contains
  the head icon and the word SOLIMO, in white on an orange wood-grain band. No other map carries the
  mark (A-08c).
- **Method (as in A-05b):**
  - Build an object mask inside the rectangle from the white/near-white glyph pixels: high value, low
    saturation relative to the orange band. Dilate it by 1–2 px and clip it to the rectangle.
  - Fill only the masked pixels with an edge-preserving inpaint (OpenCV Telea, or the A-05b guided
    inpaint) so the horizontal grain and the band edge just below y≈385 continue. A flat median fill
    is not acceptable here.
  - Pixels outside the mask must stay byte-identical. Prove it with a masked diff, using the mask as the
    allowed region and the rectangle as the outer bound, on the image decoded from the final GLB.
  - **Bounds change rule:** if any glyph pixel lies outside the rectangle, **stop and report** for root
    confirmation. Do not widen the bounds yourself; that was the A-05b process failure.

## Steps

1. Implement and test with the existing A-05/A-05b tools, generalised per item where needed. Keep the
   A-05/A-05b tests green and hardcode the tool digests in the wrapper.
2. Prepare the server run (new dirs only, e.g. `~/catalog-assets/a05c-20261026/`): edit, repack with
   the pinned worker, raw compare, A-01 repair-mode re-inspection (primary + mobile), A-03 E3 render
   and a QA sheet with before/after ×4 crops and the three views.
3. **Do not run it.** The root reviews the code and runs it. Report the exact command.
4. The receipt records `modification: "brand mark removed from texture"`, the licence (CC BY 4.0), the
   credit (Amazon.com), the rectangle, the mask pixel count and `import_ready: false`.

## Restrictions

- Edit only new or A-05-family files under `tools/catalog-assets/` and a new verification doc.
- No server writes, no docker, no commit.
- Report in Turkish.

## Root run v1 result and fix request (2026-10-26 15:10)

- **Interpreter.** The server host python had no cv2/numpy/Pillow. The root created a user venv,
  `~/catalog-assets/a05c-venv-20261026`, with the exact local versions: OpenCV 5.0.0, numpy 2.5.4,
  Pillow 12.3.0. The root ran `run-a05c.py` (0ab8dbbe…) with that interpreter.
- **Run v1** (`~/catalog-assets/a05c-20261026/*-v1`): textures, edit, repack and A-01 completed, then the
  run failed at the decode step: `decode-evidence.mjs` → `MESHOPT_NOT_PRESENT`. The A-04/A-06 final
  primary no longer carries `EXT_meshopt_compression`; it was removed on translation. The A-03 wrappers
  decode only when meshopt is used. The v1 trees stay as they are; nothing is deleted.

**Fix (Codex %78):**
- In `run-a05c.py`, run decode only when the final primary's raw `extensionsUsed` contains
  `EXT_meshopt_compression`, exactly like the A-03/A-07 wrappers. Otherwise render directly from the
  final primary with no decoder receipt.
- New attempts use fresh `-v2` directories: an explicit attempt-label constant, `exist_ok=False`, v1
  never touched.
- Add tests for both branches.
- Report the new wrapper sha256. No server run, no commit.

## Root run v2 result and visual decision (2026-10-26 15:12)

- **Run.** `~/catalog-assets/a05c-20261026/*-v2`, wrapper 7c764eff…, interpreter
  `a05c-venv-20261026` (OpenCV 5.0.0 / numpy 2.5.4 / Pillow 12.3.0).
- **Result.** `success: true`, mask of 4717 px, `outside_mask_changed_pixels: 0`,
  `outside_rectangle_changed_pixels: 0`, `numeric_pass: 1`, `mobile_built: 1`, 3 views rendered,
  source hash unchanged.
- **New final primary.** sha256 `81b1649bd7770bce9ea1bc1f492a6b00d4e1b91b170dade4e71ffdef8c10bbd7`.
- **Root visual review** (`qa-v2/qa-sheet-v2.png`): the SOLIMO icon and wordmark are removed. A very
  faint lighter ghost of the glyph shapes is visible only in the ×4 crop, because Telea diffused the
  light anti-alias halo. In the product views it reads as a slight smudge, not as text.
  **Visual pass** at catalogue scale. If a cleaner result is ever wanted, use a 3–4 px dilation inside
  the same rectangle.
- `import_ready` stays false until the final manifest.
