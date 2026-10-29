# A-03 root visual review of final-GLB evidence — 2026-10-24

Reviewer: root orchestrator (Claude, after the Codex takeover). Inputs: all 14 sheets of
`~/catalog-assets/a03-20261023/qa-sheets-02/` (main cohort, 223 rendered incl. 3 reused pilot
receipts) and both sheets of `qa-sheets-e2/` (22-item E2 retry, all rendered). Every candidate was
looked at in its front, 3/4 and rear views. This is visual evidence only; provenance, category,
placement/origin (A-04) and import gates remain separate. `import_ready` stays false everywhere.

## Result

- Visual pass: every rendered candidate except those listed below. Full objects framed, no
  clipping, textures/materials plausible, front faces the camera.
- Holds / fixes needed:
  1. `fixture-kitchen-base-oak-800` — baked oak grain reads as a zig-zag on the 0.8 m front (grain
     scale follows each face's UV size). Regenerate with grain scaled to face size.
  2. `fixture-hob-ceramic-60` — cooking zones read as holes with white dots; rear view shows the glass
     top white with black discs. Rebuild the zone rings as flush printed marks.
  3. `sam3d-oi-fridge-combi-clean` — red/blue fridge-magnet remnant on the door near the handle.
     Hold (repaint input or drop).
  4. Prior SAM holds unchanged: `toaster-2-slot`, `fan-pedestal`, `sink-kitchen-steel`.
- Minor, accepted: water-heater wall bracket visible beside the round tank in 3/4 views; window and
  shower glass renders as darker grey under the evidence lighting (transmission), not a model fault;
  the portable heater cabinet keeps its open category question (heater vs. nightstand).
- Not rendered: 266 − 245 ≈ 21 candidates still without final evidence (43 main-cohort execution
  failures minus the 22 E2 retries). They cannot pass the visual gate until rendered.

## Next

Fix items 1–2 in `gen_fixture.py` and rerun A-01/A-03 for them; decide item 3; render the remaining
~21; then the A-04 pilot (check A-01 primaries' `asset.generator` first) and the gated manifest.

## Fixes 1–2 applied (2026-10-24)

`gen_fixture.py`: oak uses world-space box UVs (1.2 m tile, grain vertical on every face) and a sparser,
irregular baked grain; ceramic hob zones are flush torus rings, glass less mirror-like. Regenerated on
the ai-server (`~/seed-fixtures/out-fix2/`, Blender 4.2.3 image), A-01 R5 inspect
(`~/catalog-assets/a01-20261023/fix3-results-v1/run-01`: 3 numeric_pass, inputs unchanged) and A-03 E2
evidence (`~/catalog-assets/a03-20261023/render-fix3-v1` door + hob, `render-fix3b-v1` oak base; the
first wrapper was cut off by the root closing its tmux window before the third item started, rerun under
nohup in fresh dirs). Root inspected all 9 views: **visual pass** for all three (hob rear view shows the
black glass reflecting the bright world — expected). These rows supersede the old input hashes.

Remaining un-rendered: 21 ABO candidates, all `IMPORTED_TRIANGLES_MISMATCH` (render-evidence.py:509
requires Blender's evaluated triangle count to equal the worker's exactly). Needs a diagnosed E3 renderer
change with independent review before they can be evidenced.

## E3 cohort (2026-10-24, reviewed renderer 4f2d51d)

Server: tools `~/catalog-assets/a03-20261023/tools-reviewed-e3` (render-evidence.py sha256 2000ff64…,
decoder/runtime unchanged from E2), inputs `e3-inputs-v1`, decode `decode-e3-v1`, renders `render-e3-v1`,
sheets `qa-sheets-e3`. Result: **21/21 rendered_evidence**, 0 failures, originals unchanged,
import_ready 0. Every receipt uses policy `source_duplicate_index_faces_v1`: the evaluated count equals
source minus source-derived duplicate index faces, with full topology equality.

Root inspected all 63 views. Geometry is complete for all 21, with no holes, missing parts or wrong materials.
**Visual pass: 19.** **Hold: 2. The brand mark is visible in the texture** (the curated names are already
de-branded; the gate forbids brand names):
- abo-B07Y2C57KD (window air conditioner, `klima`): maker wordmark on the front panel.
- abo-B082MY2MX3 (7" air circulator, `vantilator`): maker logo on the fan hub.

Options: paint out the logo region in the baseColor texture (a new derived asset with its own receipt), or drop the item.
The outdoor canopy abo-B07YM1FJ1M is curated under `bahce-mobilyasi`, so it is in scope.

## Owner decision on prior SAM holds (2026-10-25)

The owner approved dropping the three remaining SAM 3D holds from the catalogue seed:
`toaster-2-slot`, `fan-pedestal` and `sink-kitchen-steel`. The final manifest must list them as
**rejected** with reason `owner_drop_visual_hold`. Do not regenerate them and make no paid calls. The other
holds are resolved:
- fridge-combi: fixed by A-05b;
- AC and fan brand marks: fixed by A-05.
