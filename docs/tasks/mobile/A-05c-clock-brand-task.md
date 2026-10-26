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
