# A-05b object-mask inpaint and evidence plan

Scope: `fridge-combi` A03 cohort/A01 primary SHA
`e3021f8254c10e6e8d3b6042105e7da81e57097f09a79881a1ae15c9be1b69b5`.
Only image-0 PNG RGB 1024-square. No other maps. No edits to normalize-origin.mjs
or test_normalize_origin.mjs; no commits, private data, live, DB or R2 access.

Approved outer rectangles: BLUE [413,62,466,85), RED [459,67,494,96), BLADE
[485,68,542,93). Pixel diagnosis: blade contrast returns to surrounding door level
at x537; x538..546 has no dark deviation. BLADE upper boundary expands by the permitted 4 px to 68. The owner separately
approved MAG-RED upper boundary 67 in the active session to cover the inter-box gap.

Build a deterministic object mask inside the rectangle union, based on clearly
darker pixels than a per-column local background median sampled below the object
(rows 100:108), plus strong chroma. Keep the connected object components, dilate
by two pixels with a 5x5 ellipse, clip to outer bounds and protect bright neutral
white-handle pixels. Record thresholds, core/dilated/protected pixel counts, actual
mask bounds, binary mask PNG hash, source/output image hashes and tool versions.
Use OpenCV Telea radius 3 initialization (tool-only existing environment), then
edge-guided harmonic residual refinement with fixed unmasked boundary pixels.
The intact donor strip x537:541 supplies the existing handle/door RGB profile;
fit handle-edge slope from strongest vertical gradients in x420:535, y58:74.
The donor must be wholly outside the final mask. Solve harmonic residuals against
this guide to tolerance 0.001 (max 3000 iterations), fail if not converged. This
prevents Telea-only white bulging under the handle. Record guide coefficients,
donor/profile hash and convergence evidence. Copy back only masked pixels. No rectangle-wide fill. Save PNG losslessly, preserve RGB, size and
original colour metadata. Reopen saved PNG to prove outside-mask and outside-outer-
rectangle changed/max/mean all zero. Confirm handle-edge continuity with exact x4
before/after/mask/diff crops before running server jobs.

Reuse A05 strict raw finalization and accessor/numeric/image checks in pinned
worker. Generalize only external receipt licence/author/modification fields; A05
legacy defaults stay the same and tests remain green. Add an A05b entry point to
reuse exported A05 runner. Original raw JSON stays exact except changed image view
byteOffset/byteLength and buffer0 byteLength; physical geometry is fixed, old image
slot zeroed. Independent reads compare typed arrays and numeric bounds/triangles.

New server dirs only under a05b-20261024. Hardcode reviewed helper SHA values in
the wrapper (not values supplied by an uploaded digest manifest). Explicit source,
PNG and binary-mask hashes pinned. Read-only source/input/tool mounts; new output
mounts; network-none pinned worker and Blender, CPU2/RAM2GiB/PID128, named containers,
180s watchdog stops actual container. Nohup for whole job. A01 inspect only, E3
renderer directly for this uncompressed GLB; no unnecessary meshopt bridge.

Use the source photo's existing public provenance record for licence and credit;
never invent attribution. Final modification is exactly "fridge-magnet remnant
removed from texture". Keep visual_pass/import_ready false pending root review.

Checks: synthetic object-mask/leak/handle-preservation tests; unchanged A05 tests
and full catalog-assets suites; syntax; independent review before launch; final
embedded PNG re-extraction and saved-mask diff, raw/typed and render SHA linkage.
QA sheet: exact x4 before/after/mask/diff crops plus three E3 views. Record all
actual checks, source/output/mask/QA hashes, changed files and remaining findings.
