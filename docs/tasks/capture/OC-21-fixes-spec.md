# OC-21 fixes: thickness, stretch, exact colour (DETAILED, prompt `sc-3`)

2026-12-14. Implements `OC-21-thickness-investigation.md` §6 DETAILED items 1, 2, 4, 5 and 6 (as the owner's A1–A5), plus an exact-colour feature. `sc-3` is
extended in place: no `sc-3` run had been enrolled yet. `sc-1`/`sc-2` are byte-identical (`agent-prompts.versions.spec.ts`
passes). FAST and WP0 (§6 FAST/WP0) are not touched. Paths are under `apps/api/src/photo-model/`.

## Decisions

| # | Decision | Where |
| --- | --- | --- |
| A1 | Prompt: a pixel scale holds only at its own depth (step 1). New modelling rules: thickness measured edge-on at the part's own edge; a top over an apron is a board plus an open ring; `hidden` when no photo shows the edge; never multiply coordinates. | `agent-prompts.ts:197-245` |
| A2 | `measure` takes a required `thickness` list `{part, kind, thickness_mm, photo, method}`. Every flat row needs one: flat means a flat name (top, seat, back, shelf, panel, apron…) or a slab with height ≤ ¼ width and ≤ 150 mm; legs, rails and posts never count. The photo must have been zoomed for that part. The value must lie in its kind's range. A table stored before OC-21 reads back with no rows. | `agent-gates.ts:272-297`, `agent-thickness.ts:35-90` |
| A2 ranges | top 15–60, glass 4–19, apron 20–250 (its height under the board, a row of its own), seat 8–100 (bent plywood), upholstered_seat 40–200, backrest 8–120, shelf 12–40, panel 3–50 (hardboard back), plate 3–20 (steel/base plate), cushion 30–200, other 3–300 mm. `back_panel` → panel, `base_plate` → plate (the most specific word wins). Justified in the code comment. | `agent-thickness.ts:19-46` |
| A2 kind | The kind is held to the part's name (`kindsForName`): a part named top is `top` or `glass`, never `other` or `apron`. An apron/skirt name is an apron. | `agent-thickness.ts` `kindsForName`, `agent-gates.ts` |
| A2 method | `edge_on`, `side_view` or `hidden`. DETAILED cannot ask the vendor, so `hidden` means a typical value. The reviewer sees it labelled as such. | `agent-thickness.ts:52`, `agent-gates.ts` `tableText` |
| A3 | Post-build check on the GLB (BIN chunk read by hand, no gltf-transform in the loop). For each part, rays run along its thinnest axis at 5 off-centre inner points; the median of the longest inside interval is taken; with no hit, it falls back to the bbox. An open 25 mm board over an apron ring reads 25; a solid block reads its height. **Only plate-like parts are compared** (review blocker): a union-joined group that is not plate-like (a chair's seat with legs and back, a console's carcass) has no thickness axis of its own and is skipped, so it is never flagged; nodes with transforms are skipped and logged. An apron row is compared with its own part's z-height; an apron joined into the top by the union is not compared (the board still is), so the prompt's board-plus-apron shape is clean. The tolerance is max(3 mm, 10 %), plus the kind's range. A plate-like part with a flat name and no row is held to its name's range. | `agent-thickness.ts:111-325` |
| A3 out | The lines go into the build result (`Thickness (measured through the model)`). The reviewer task lists each part's material thickness and the code differences. The differences also join the reviewer's answer (`withCodeDifferences`), so they count for escalation and the verify gate; always appended, even when the reviewer named the part for another reason. In a revision, only the parts the build changed are held. `buildReport.thickness` records each plate's thickness; `measurements.thickness` records the table's rows. | `agent-loop.ts:1215-1222, 1326-1350, 1487-1490, 1591` |
| A3 real | On the real 8e4d `out.glb`, `top` reads 74 mm through its inner points: a solid scalloped block whose corner height is 114.4. That is outside 15–60 mm and 3× the measured board, so it is flagged. | (manual run on scratchpad `thick/r8e4d/out.glb`) |
| A4 | `stretchInSource` refuses a first-round build before it runs. It catches a scale-named variable (`k`, `sz`, `SY`, `DS`, `scale_z`…) set to 0.6–1.7 (more than 5 % from 1) or to a ratio of the declared size, when that variable is used as a multiplier. It also catches two or more one-axis forma `scale()` stages. New gate `stretch`, at most 2 refusals. | `agent-thickness.ts:334-368`, `agent-loop.ts:934-938` |
| A4 heuristics | Review: the factor must feed heights or coordinates (two or more lines, or a line of z, heights, points, vertices, a profile or the declared size). A factor on a radius or width (a taper, a golden ratio) or on pixels (a px scale) is shaping. A ratio needs the declared size in its numerator and no count in its denominator (`(n - 1)`, `count`: a spacing). Bypasses the source check does not see (`z *= 1.43`, an inline `630/440`, a renamed factor) are left to the table check (tested). | `agent-thickness.ts` `stretchInSource` |
| A4 table | `stretchAgainstTable` flags a build whose rows are all the table's heights × one k (60 % of rows within 4 % of the median, \|k−1\| ≥ 8 %). It is a "must be fixed" line in the build result and a bounded `stretch` refusal at finish. It does not affect `passed`, so a forced finish still has a fallback. Revisions are exempt: their program is inherited. | `agent-thickness.ts:375-392`, `agent-loop.ts:985-990` |
| A4 fixtures | Real scripts: 8e4d turn 7 (`k=1.43`) and F0 Sonnet (`sz=1.25`) are caught; F0 Opus-medium and Haiku (camera model) are not. | `__fixtures__/oc21/*.py` |
| A5 | sc-3 reviewer: "never question the overall W, D or H. Judge THICKNESS PART BY PART …". The old sentence is unchanged for sc-1/sc-2. | `agent-prompts.ts:391-397` |
| Gates | Total refusals 6 → 8 (stretch 2, colour 2). Cost: at most two more paid agent calls per round. **Owner-approved 2026-12-14** (8 per round). | `agent-gates.ts:28-36` |
| B source | No hint field existed: the agent saw only the product name and category. `Product.materials`/`colours` exist but were never sent, and stay unsent. Added optional `hint` (≤ 200 chars, `cleanSentence`) to the start body. It is stored in a new nullable column `photo_model_runs.material_hint` (migration `20261214180000_photo_model_material_hint`, CHECK ≤ 200, no newline, unapplied). It is read by the claim and `RUN_COLUMNS` and shown as `run.hint` in the vendor view. API only. | `photo-model.service.ts:56-90`, `run-store.ts`, `vendor-projection.ts:262`, `photo-model.controller.ts:109,222` |
| B words | Whole words with Turkish endings only (`altını`, `ayakları`, `legs`; not `altında`, `toplam`). A clause naming a part with no colour hands its part to the next clause ("ayak, şampanya altını #CDB696"). | `agent-colour.ts` `isWord`, `colourDemandsOf` |
| B parse | A bare hex in the product name or category (no part and no finish word) is ignored: it may be a code. `colourDemandsOf` reads the product name, category, hint and revision sentence, in that order; a later demand for a part replaces an earlier one. For each hex `#RRGGBB` it takes the nearest part word in its clause (Turkish or English, folded to ASCII with Turkish-safe lowercasing: "ayak" is legs, "tabla" is top…) and a metal word (şampanya/champagne, altın/gold, pirinç/brass, bronz, krom/chrome). | `agent-colour.ts:84-110` |
| B revision | A revision starts from the base's `buildReport.colours` (FINISH may have set a colour the program never writes), then the vendor's words, with the sentence last (`mergeDemands`). For "ayak" on a pedestal table, a legs demand falls back to base/pedestal/column names. | `agent-colour.ts` `mergeDemands`/`partsFor`, `agent-loop.ts` `prepareRevision` |
| B agent | The opening text gives each demand with the exact `mat(..., color=(r,g,b), metallic=1, roughness=x)`, in both first and revision rounds. | `agent-colour.ts` `colourDemandsText`, `agent-loop.ts:563-568, 687-697` |
| B gate | At the finish call, every material of the named part must lie within CIEDE2000 ≤ 3 of the hex and have metallic ≥ 0.9 for a metal. With no part named, one material must. With no part of that name, the finish is refused. Gate `colour`, at most 2 refusals. | `agent-colour.ts:178-205`, `agent-loop.ts:988-989` |
| B FINISH | The FINISH step sets the colour whatever the agent did (after a gate bypass or a forced finish). A demand with no part pins nothing (the gate still holds it). A pin carries its parts: a material shared with parts the vendor did not name is split, the named parts get `<material>_<hex>` and only the copy is pinned (`finish.split`, `buildReport.pinSplit`). `colourPins` passes to `finishAgentGlb`, which applies the colour plus the metal preset: champagne 1/0.35, gold 1/0.25, brass 1/0.35, bronze 1/0.4, chrome 1/0.08. Pinned metals get no clearcoat and no swatch (`SWATCH_PINNED_METAL`). A non-metal's swatch is checked against the pinned colour by the existing swatch guard, so a mismatch keeps the flat colour. `buildReport.colours`/`pinned` record it. | `agent-finish.ts:44-49,115-121,181-196`, `agent-loop.ts:1548-1550` |

## Tests (scripted, no paid calls)

- `agent-thickness.spec.ts`: rays (open 25 mm vs solid 114.4 mm), the ring fallback, the backrest along y, no-BIN files, the table and range lines, apron and merged parts, the kinds, the thickness rows, the stretch guard on real fixtures, the stretch against the table, and `withCodeDifferences`.
- `agent-colour.spec.ts`: "ayak şampanya altını #CDB696 olsun" parses to legs/champagne/metallic; then English, no part, an override, read-back, the gate, the pins, the FINISH GLB (colour, 1/0.35, no clearcoat, metal swatch refused) and a non-metal swatch against the pin.
- `photo-model.runner.detailed.spec.ts` (OC-21):
  - the coffee-table k=1.43 build refused;
  - the 50 mm top vs 30 mm measured, seen in the build result, the reviewer task and the answer;
  - the revision "ayak şampanya altını #CDB696 olsun": refused twice, then FINISH pins `steel`;
  - the start hint reaching the agent and the pin.
- Controller, stores and gates specs updated: hint parse and storage, the claim and INSERT columns, the 8-refusal bound.
- Run: `tsc` clean, `eslint src/photo-model src/ai` clean, `vitest src/photo-model src/ai` 2382 pass / 11 fail (the 11 known baseline failures, same names as before the change).

## OC-21c: swatch size and close-up photos (`sc-3` only)

Evidence: run `57f62c09-aa84-410e-85a9-5bf9c8f73ecb` (`build_report->'finish'`) took walnut from a 400 × 250 px region of a
general photo: a 320 px, 3.5 KB texture with faint grain. The owner preferred F0's result, a 700 × 700 px region of the
close-up photo (index 9, slot CLOSEUP) made into a 1024 px texture. Our tile is 0.8 of the region (`SWATCH_BAND`), never enlarged.

| # | Decision | Where |
| --- | --- | --- |
| C1 size | At the finish call, a material is refused when any of its candidate regions, clamped to its photo, is under 600 px on its shorter side in original pixels (`SWATCH_MIN_REGION_PX`). Every candidate is held to it, because FINISH uses the first that passes the guards, which may be the small one. A photo under 1536 px on its short side scales the minimum by short / 1536 (a 768 px photo needs 300). A photo of unknown size is not held to it. | `agent-gates.ts` `swatchMinimums`, `smallSwatchRegions`; `agent-loop.ts` `swatchRefusals` |
| C1 counting | Counted with the existing swatch refusals: the same `swatchWarned` key `<material>`, the same 2 per material per round, skipped near the round's end, not a gate (so `AGENT_GATE_TOTAL_REFUSALS` is unaffected). It runs after the overview-frame check and before the guards; a material it names is not sent to the guards that turn. The feedback is words plus the agent's own region and the rule's sizes (no measured value). An answer with a size refusal ends with an extra sc-3 line (`SWATCH_SIZE_ADVICE`): give a larger region, or the largest there is again, rather than leaving the material out, because a flat colour loses the grain altogether. In revision rounds C1 and C3 apply at the finish call only to the materials in `revision.held`, computed at PREPARE by `revisionHeldMaterials`. A material is held when (a) the vendor's sentence has a texture word (`doku`, `damar`, `desen`, `kaplama`, `texture`, `grain`, `pattern`, with endings) and names that material's part, or any material when it names no part (`textureRequestMaterials`); or (b) the base's finish report has `lowResolution` for it, or a base swatch of it lies under its photo's C1 minimum. Every other material stays exempt, because its swatch is the base's. FINISH records `lowResolution` in every sc-3 round. | `agent-loop.ts` `swatchRefusals`, `agent-prompts.ts` `GATE_TEXT.swatchSmall` |
| C2 close-up | The slots reach the agent only in `sc-3`: the system prompt's photo list marks a CLOSEUP photo `close-up` (`claim.set.slots`, in the round's plan order). Step 4 and the finish tool say to take a swatch from a close-up photo when one shows the material, at least 640 × 640 px. Each refusal names the round's close-up photo indices when there are any. | `agent-prompts.ts` `agentSystemPrompt` (`slots`), `SWATCH_SIZE_RULE`, `closeUpHint`; `agent-loop.ts` `photoSlots` |
| C3 quality | With `sc-3`, each swatch passed to the finish carries `minEdge` (512 px, `SWATCH_MIN_TEXTURE_EDGE`, scaled as C1 by its photo). When the candidate used makes a tile whose longer edge, before the size cap, is under that minimum, it is still applied and the report entry gets `lowResolution: {edge, min}`. At the finish call this counts as a refusal under the same bound as C1. On FINISH (bound used up, or near the end) it is applied and recorded. sc-1/sc-2 never pass `minEdge`, so their reports are unchanged. | `agent-finish.ts` (`minEdge`, `lowResolution`), `agent-loop.ts` `finishGlb`, `swatchRefusals`, FINISH |
| C1/C3 gap | A square region of 600 px makes a 480 px tile, so C3 refuses it. A square region needs 640 px (0.8 × 640 = 512) to pass both. The prompt and the refusals ask for 640 × 640; 600 is the hard floor on the shorter side. | `agent-gates.ts` `SWATCH_ADVISED_REGION_PX` |
| Cap | The gate refusal cap of 8 per round (`AGENT_GATE_TOTAL_REFUSALS`, above) was approved by the owner on 2026-12-14. | `agent-gates.ts:33-37` |

Tests: `agent-gates.spec.ts` covers the minimums, scaling, clamping and close-up indices. `agent-finish.spec.ts` covers
`lowResolution` with and without `minEdge`, and the used candidate's minimum. `agent-prompts.versions.spec.ts` checks that
sc-1/sc-2 are byte-identical even when slots are passed, the sc-3 texts and the refusal lines.
`photo-model.runner.detailed.spec.ts` covers:
- the 400 × 250 region refused with the close-up named, then a 700 px close-up region applied (edge 560);
- a 620 px region (tile 496) refused twice, then applied with `lowResolution`;
- the near-end skip;
- a revision round that is exempt;
- revision trigger (a), "Tablanın damarları daha belirgin olsun.", which refuses the small swatch;
- revision trigger (b), a base with `lowResolution` and a neutral sentence, which refuses the coarse swatch;
- unit tests: `textureRequestMaterials` in `agent-colour.spec.ts`, `revisionHeldMaterials` in `agent-gates.spec.ts`;
- an sc-2 run that is not held to the rule.

## Not done (§6 items left out)

- Item 3's scale `plane` field and the `edge_px`/`ref` cross-check: the photo is held to a zoom for that part instead.
- Item 4's ratio test, and the tighter `measureDeltas` tolerance for thin parts.
- Item 7: a revision's board/apron wording and a thickness-specific drift check.

## Caveats

- **Migration first.** `RUN_COLUMNS` and the claim select `material_hint`. Code applied before the migration breaks every photo-model run read. The SQL has not been run against Postgres.
- **Hint consent.** The hint rides in every DETAILED call of the run. It is the starter's own words at the start, so there is no per-call consent check of its author (the revision sentence's author is checked per call).
- **Unit coverage only.** The path where the agent writes the exact colour itself and finish passes first time has unit tests (`colourFailures`) but no runner test.

## Follow-ups

- UI: a hint field on the vendor's "build my model" (web/mobile); show `run.hint`.
- `packages/api-client` (openapi.json/schema.d.ts) was already behind OC-17 on this branch. Regenerating it pulls OC-17's drift as well, so it was left out; regenerate it in its own commit.
- Apply the migration before the code. The local DB was not touched.
- A colour given as a code without a hex (e.g. RAL) is not read.
- FAST §6 and WP0 are not part of this patch.

## OC-22: symmetric edges, precision revisions, the DETAILED look (owner-approved 2026-12-14)

Evidence: run 57f62c09. The revision "Etek dalgaları fotoğraftaki gibi düzenli ve simetrik olsun, tabla dokusu daha
belirgin olsun." ran on Sonnet and left the scallops irregular. Its `source.py` was already mirrored (`if u>.5: u=1-u`).
What it got wrong was the lobes inside each half: half a lobe was merged into a ramp. The mirror gate below would have
passed that build. The prompt rule and Opus high target the lobes; the gate catches edges traced separately on each side.

**1. Symmetry (`sc-3`)**
- *Prompt rule (system prompt, both round kinds).* A shaped edge of a symmetric product is measured on ONE half, from
  its end to its centre, and mirrored in Python. Scallops the photos show alike are made from one function with the
  same width and depth.
- *`measure` profile (first rounds).* `symmetric: true` and `part`; its points trace one half (along 0 to
  length_mm/2, 80 % of the half covered, nothing past the centre plus 5 %). The part must be a row of the table. The
  table keeps `symmetric`/`part` (a table stored earlier reads as none).
- *Revision `finish`.* A revision's `finish` takes `symmetric` (part names). A revision also holds the base's mirrored
  parts (`buildReport.symmetric`), always: drift compares boxes, and a profile reshaped inside the same box is not a
  drift. A part whose own check failed in the base (`symmetry[].ok` false, its gate bypassed) is not held again.
- *Check (`agent-symmetry.ts`).* The part's triangles come from the build GLB. At 24 mirrored stations along the
  part's longer horizontal axis, the check compares:
  - the lowest and highest surface on vertical lines at 11 depths;
  - the nearest and farthest surface on lines across the part at 5 heights.
  Outlines are compared, not vertices. Tolerance is max(2 mm, 0.5 % of the length). Material on one side only counts
  only when no paired outline is already out of tolerance.
- *Gate.* After a build: "Must be fixed before finish" lines. At finish: the new gate `symmetry`, at most 2 refusals.
  The total stays 8 (not raised).
- *Report.* FINISH records `symmetric` (the held parts) and `symmetry` (per part: axis, worstMm, toleranceMm, ok).
- *v2's real build.* Run on v2's build GLB, `top_board` (apron joined) measures 0 mm.

**2. Precision revisions (`sc-3`)**
- *Detection.* `geometryPrecisionWords` runs on the sentence after Turkish folding (I→ı, İ→i, accents dropped). Its
  closed keys: düzenli, simetri*, fotoğraftaki gibi, aynı, eşit, hizal*, regular, symmetr*, like the photo, even(ly),
  aligned.
- *Tier.* A match puts `revision.precision` (keys only) in `work`. `effectiveTier` then uses the escalated row's
  model, effort and reviewer (Opus high). The round never escalates. The classified `tier` stays in `draft.tier`.
- *Caps raised.* A precision revision runs with the existing escalated REVISE caps (20 calls, 2 checks, 1.60 USD)
  instead of 16 / 1 / 1.00. The reason is the reviewer's reserve at Opus rates: a 0.30 USD finish reserve plus a 0.20
  USD first review leave a 1.00 USD round no check once it has spent 0.50 USD. That is about six Opus agent calls:
  v2's five Sonnet calls repriced at Opus rates come to about 0.34 USD, before any extra thinking or re-measuring. The
  only Opus calls the test DB records are three reviewer calls, at about 0.06 USD each.
- *Report and prompt.* FINISH records `tierOverride: {reason: GEOMETRY_PRECISION, model, effort, words}`. The
  opening text adds the precision instruction.

**3. Texture visibility**
- *Clearcoat.* The base-roughness floor under the coat moves from 0.15 to 0.18 (`CLEARCOAT_BASE_MIN_ROUGHNESS`, the
  reference value). Coat roughness stays 0.03, as in the reference.
- *Engine flag.* The render job reads `v.engine`. For a DETAILED version, `renderPhotoModelViews` adds the fixed
  token `look=detailed`: seven runner arguments of eight. A FAST version sends exactly the six arguments it always did.
- *DETAILED look (`render.py`).*
  - The world is dim and even (0.8 grey, strength 0.25), and it is all the coat reflects. There is no bright
    interior room.
  - The reference's three area lights (140/45/60 W), scaled with the product radius.
  - The same backdrop, floor, cameras and 'Standard' view transform as before.
- *FAST unchanged.* Rendering v2's GLB on the FAST path with the old and the new `render.py` gives identical pixels in
  all six views. (The PNG bytes differ only in Blender's date text chunk, as two old renders already do.)
- *Before/after renders.* Saved under the scratchpad `vis/` folder: `before_*` is the old look with the 0.15 floor;
  `after_*` is the DETAILED look with the 0.18 floor. Rendered with `renoda-staging/blender:staging-22f6b4ed1ae5`, the
  locally available tag of 22f6b4ed1ae5.

**Tests**
- `agent-symmetry.spec.ts`: the check, the profile, the precision words, the tier and the texts.
- `photo-model.runner.detailed.spec.ts` (OC-22 block):
  - refused twice, then bypassed;
  - a mirrored build that passes;
  - a precision revision whose finish names an unmirrored part: refused twice, then bypassed;
  - the 57f62c09 sentence on Opus high for agent and reviewer, with the override recorded; the next ordinary revision
    runs on Sonnet and holds `top`.
- Worker: the DETAILED arguments, the FAST arguments unchanged, the engine passed by the render job.
- `agent-finish.spec.ts`: the 0.18 floor.

**Not done**
- The gate checks mirror symmetry, not that alike lobes are equal. Lobe equality is left to the prompt and to Opus high.
- A product rendered before this change keeps its renders until it is rendered again.

## OC-23: tapers and flares (owner-approved 2026-12-14, `sc-3` in place)

Evidence: the coffee table's apron widens downwards (about 600 → 640 mm; `OC-17-F0-results.md` item 3, `OC-18-model-study.md`
step 3). Every engine except Fable once built it with vertical sides.

**Why it was lost.**
- `measure` already required `top_width_mm` and `bottom_width_mm` (`agent-gates.ts`, `parseMeasureInput`). Three things
  were missing:
  - `measureDeltas` compared only z0 and height, so widths never met a build.
  - A row held one top/bottom pair, and `photos` was only counted, never read photo by photo.
  - Nothing said which way a part tapers, so 640/640 passed for the flared apron.
- The reviewer got part bounding boxes, which are the same for a flared part and a vertical one.

**1. Table (`measure`, first rounds).**
- Each part row now requires:
  - `taper`: outward (wider at its bottom than its top: a flared apron, a plinth), inward (narrower at its bottom: a
    tapered leg, a tulip pedestal) or none;
  - `widths`: `{photo, view: front|side, top_mm, bottom_mm}` per photo. At least two photos, one for `single`, at
    most 8 readings.
- Checked in code (`agent-taper.ts`, `taperRowErrors`):
  - `taper` must match the row's top/bottom. Over max(4 mm, 1 % of the wider end) is a taper.
  - No reading may go the other way. Readings are held loosely, at max(10 mm, 3 %), because photo noise far exceeds 4 mm.
  - A declared taper must show in at least one reading.
  - Readings from the same view must agree within max(10 mm, 5 %).
  - The row's widths must lie within its readings.
- Each line says how to fix it.
- A table stored earlier, with no `taper` or `widths`, reads as not declared and is never flagged.
- Tool JSON stays at or under 8 192 bytes (tested).

**2. Build comparison (`taperDeltas`).**
- Only rows that declare a taper are compared, so a vertical part is never flagged.
- For each view whose readings show the taper:
  - front reads the part's x extent, side reads its y extent;
  - widths come from horizontal cuts of the build GLB at 20, 35, 50, 65 and 80 % of the part's z band;
  - a line is fitted per axis and extrapolated to the band's ends. The ends themselves are not cut, because bevels,
    round-overs and scallops sit there;
  - an axis whose cuts are off one line by more than max(2 mm, 0.5 %) (a curved or stepped part, a rail with rising
    scalloped ends) gives no line and no reviewer widths.
- Which z band:
  - a part found by its own name uses its own band;
  - a member of a joined group (the real table's apron inside `top_board`) uses the row's band, clipped to the group.
- Skipped (no line):
  - parts of several solids (`components > 1`, e.g. four legs in one part);
  - builds whose mid width is far from the view's width;
  - unreadable GLBs.
- A part is flagged when (bottom − top) differs from the table's by more than max(4 mm, 1 %), whether the taper is
  missing, reversed or too small. It gives one line and one difference per part.
- When it is reported:
  - after each build, as "Must be fixed before finish";
  - at `check`, joined to the reviewer's answer like OC-21's thickness differences (taper first, at most 4, 8 in all).
    It then counts for escalation and the verify gate.

**3. Reviewer.**
- The `sc-3` part-by-part task now says "Judge TAPERS AND FLARES PART BY PART".
- Each part of one solid lists its built width, top → bottom, along x and y.
- The code-differences heading now covers tapers too.

**4. Bounds.**
- New finish gate `taper`, at most 2 refusals.
- The total stays 8, as for OC-22's symmetry gate.
- First rounds only: a revision has no table.
- FINISH records `tapers` (per part and view: table, build, tolerance, ok) and the rows' `taper` and `widths`.
- `sc-1` and `sc-2` texts are byte-identical. The shared reviewer sentence about tapers is unchanged.

**Tests.**
- `agent-taper.spec.ts`:
  - coffee table 600 → 640: vertical build flagged once; flared build passes; half flare flagged;
  - apron joined into `top_board`;
  - vertical cabinet not compared;
  - multi-solid legs skipped;
  - a plinth with a bevelled foot not flagged; a scalloped rail with rising ends silent;
  - stored table not flagged;
  - tulip pedestal (inward): passes; straight or reversed flagged;
  - every table rule; the texts; the tool-size limit.
- `photo-model.runner.detailed.spec.ts` (OC-23):
  - straight build: told after the build, joins the review, refused twice at finish, then bypassed;
  - flared build passes.

**Real builds (no paid call).**
- `taperDeltas` and `partWidths` were run on two GLBs from earlier runs, saved in the scratchpad.
- v2's build (OC-22): `top_board` reads 640 → 640 mm. Under a declared 600 → 640 flare it is flagged.
- An older sculpt: its `top` reads 600 → 640 and passes.

**Not done, and risks.**
- Unmeasured flares get no code check: only rows that declare a taper are compared. A table that says `none` and
  640/640, as most past runs did, is covered only by:
  - the prompt rule;
  - the reading rule: a photo's readings may not show a taper that the row denies;
  - the reviewer's built widths.
- The stricter table probably means more `measure` refusals. After three, the gate lets the build through with no
  table, and no table check runs. This is untested without paid runs.
- Cross-view consistency of a non-square part is not checked, because a front and a side reading measure different axes.
- A bevel at a part's end changes the fitted slope over the full band. A 5 mm bevel on the 80 mm plinth passes (tested).
  A deep one may be flagged, because the table's bottom width is then ambiguous.
- Test baseline: `vitest src/photo-model src/ai` has 12 failures in this environment, not 11. They are the same 12
  names before and after (`ai.client.stream`, `layout-capture-observer`, `photo-model-admin`, `photo-model-builder`,
  `runner.frame` ×5, `runner` ×1).
