# CV2-24 rev 14 - architect review (section 4.2b, D11-D16, steps 4g-4l, questions 12-15)

Reviewer: independent architect sub-agent, 2026-11-15. Read-only review. Inputs: `CV2-24-bedding-guests.md` rev 14, `CV2-24-cloth-drape-plan.md`,
`gen_cloth_drape.py`, `gen_common.py`, PR #146 migration `20261114120000_catalog_asset_drape` (read from `origin/main`; it is not in the
checked-out `keyif-catalog-v2` worktree), AGENTS.md. Evidence limits: I did not run Blender or the generator. The engine (`DRAPE_UNDERSIZE_MAX`,
`supportFootprintOf`, `restPlaneY`) is **not on origin/main** (`git grep` finds nothing in `packages/`), so every engine statement is checked against the
spec text of section 5a only. That agrees with D16 (engine unowned).

Severity: blocker = do not start the step before it is fixed; major = fix in the spec before the step it touches; minor = fix when convenient.

## 1. Contradictions and numbers

**F1 (major) - section 5a.1 consistency formulas contradict the slab (spec lines ~742, ~779; 4.2b.7 says only "drape-v1.json v4").**
The importer/`productDimsOf` guard accepts a drape only if `|depth - foot - (refL + 0.008)| <= 0.005` and `|height - down - thickness| <= 0.005` with thickness
0.055 for `yorgan-nevresim`. Both fail for every rev 14 duvet: depth is now `refL + 0.008 - 0.55 + foot` (off by 0.55), and the slab's `height - down` is about
0.13, not 0.055 (4.2b.1: 0.227 - 0.097). The fail-closed guard would turn every duvet flat/BLOCK, even with the 4.2b.4 engine change.
Fix: add to 4.2b.7 a per-`drape_version` rules table (in `drape-v1.json`, mirrored as a named constant in scene-engine with a parity test): for version 4 the
checks are `|width - 2 side - (refW + 0.025)| <= 0.005`, `|depth - foot - (refL + 0.008 - headOffset)| <= 0.005`, and `0.05 <= height - down <= 0.2` for the duvet
(no thickness equality). Engine must reject an unknown `drape_version` (fail closed, as for a vendor model).

**F2 (minor) - 4.2b.1 table column "overhang (from the mattress edge)" is mislabelled.** Check: 160 bed, outer w 2.029 = 1.625 (W + 0.025) + 2 x 0.202, so
`side` is measured from the **support edge (W + 0.025)**, i.e. 0.2145 from the true mattress edge. Same for foot (1.458 + 0.1666 = 1.6246 vs outer l 1.6275, 3 mm
rounding). Fix: rename the column "from the support footprint edge" and state the mattress-edge value (+0.0125 on the side, +0.008 at the foot).

**F3 (minor) - head-offset arithmetic is right but the source is inconsistent.** Support l = L + 0.008 - 0.55 = 1.458 (200) / 1.358 (190): correct. But the
reference screenshot says "~0.5 m" (plan doc k3: 135 px x 3.7 mm = 0.50) and D14 pins 0.55; the table's 90 row (outer l 1.523) is a 190 bed, fine. Fix: one
sentence in D14 that 0.55 is the owner-accepted value (rev 16b), measured reference 0.50 +- 0.05, so nobody "corrects" it.

**F4 (minor) - centring tolerance mixes three values.** 4.2b.4: "about 8 mm", "0.01 m in the importer", measured 2.3 mm duvet / 7.2 mm bedspread, while the
existing guard tolerance is 0.005 (F1). Fix: duvet gate `|off-centre| <= 0.005` asserted per asset by the generator (measured 2.3 mm leaves margin); the engine
tests use the receipt value; keep 0.01 only for the bedspread if it is kept. The guard's 0.005 then applies to the metadata, not to centring.

**F5 (minor) - rest-plane and lift rules disagree (4.2b.4 Layering vs D7 / 5a "rest plane = seat plane").** The duvet's `down` already includes the sheet's
0.007 ("lift 0"), but pillows are lifted by 0.007 and a throw by the duvet height. With no sheet on the bed the duvet floats 7 mm; the sheet is an optional slot.
Fix (simplest): the sheet is a 7 mm skin that **no guest lifts for** (pillows sink 7 mm into the sheet, invisible; duvet floats at most 7 mm when the sheet
slot is empty, accept and state it). That removes one engine rule from 4k. Keep the throw lift (it is real height).

**F6 (minor) - 0.35 CHECK and `DRAPE_UNDERSIZE_MAX` interplay.** Duvet side 0.202 / foot 0.17 < 0.35; `down` 0.097 < bounds_height 0.227; `drape_ref_w/l` in
0.5-2.5: all pass the merged CHECKs (verified in the PR #146 SQL). Width undersize (`host.w - supportW`, B1 0.015) is unaffected. Only the depth axis breaks (F7).
Also verify in 4h that the support foot edge `zmax` is the mattress foot edge (`z1` in `envelope()` is a separate value from `zmax`; the cloth script asserts
all four styles share them, but the spec never states `z1 == zmax - footGap` and the engine anchors on bed bbox `zmax`).

**F7 (major) - "D13 all 12 jobs passed" and the 90/180/bedspread numbers have no evidence in the repo.** The plan doc "Rev 16b on 4.2.3" documents one run (duvet
160 + three sheets, gate values, drift vs 5.2.2). The spec table adds 90 and 180 rows, bedspread numbers, the image digest `sha256:8d97f648` and archive sha
`3a64efd1`; the plan doc also says "the other widths lie between", which reads as unmeasured. Byte identity was shown for one asset (in-process twice plus one
default-thread run). Fix: commit the 12 server receipts (or one summary json with per-asset gate booleans, GLB/mesh sha256, image digest) as 4g's input and cite
that file in D13; reword "all 12 passed" until it exists. Without it 4g cannot be accepted.

## 2. drape_head_offset and soft_host_mattress_h: is this minimal?

**F8 (major) - drop `drape_head_offset`; use a version-keyed constant.** The offset is a design constant (0.55 for every duvet, 0 for bedspreads), not a measured
per-asset value, so it does not earn a nullable column, a CHECK, an importer field, a mirror column and a rollback entry. `drape_version` already versions the
semantics. Fix: in `drape-v1.json` v4 add `headOffsetM: {"yorgan-nevresim": 0.55, "yatak-ortusu": 0}` keyed by drape version; scene-engine exports
`DRAPE_HEAD_OFFSET_BY_VERSION` (parity test against the json); depth undersize = `host.d - (supportL + headOffset) <= 0.12`. Trade-off named: a later different offset
needs a new version rather than a data edit; acceptable (reversible, and per-asset offsets would need new frozen meshes anyway). Pillows' head zone (0.55) is the
same constant. Consequence: no migration in 4j for this.

**F9 (blocker for 4i/4k as written) - the fitted sheet cannot be "not draped" with a bottom-centre origin.** The catalogue origin is bottom-centre (section 0a Q4).
The sheet geometry runs from about -0.23 to +0.007 around the mattress top, so its bounds bottom is 0.23 below the seat; the engine places a guest's bottom on
the seat, so the sheet would float 0.23 m high. It needs `down` (about mattress height), i.e. the drape metadata after all, with `side = foot = 0`
(outer = mattress + 0.007/side, so `side` would be -0.0055 against the support footprint W + 0.025, which violates `drape_side >= 0`; and the 0.005 guard fails
by 0.011). Fix: the sheet is a drape-version-4 guest of its own leaf rule: `side = foot = 0`, `down = bounds_height - 0.007` (check `down < bounds_height` holds),
support = outer footprint, `refW/refL` = the mattress; the version-4 rules table (F1) carries a per-leaf "support margin" instead of the fixed 0.025/0.008.
Also state the engine's footprint rule for it (it is wider than the mattress by 14 mm, narrower than the host bbox; fine under the +0.02 per side overhang).

**F10 (major) - drop `soft_host_mattress_h` and the 18 models; build 6 per colourway (Q13, section 4.4 below).** See finding F16. A bed-side column is a coupling
from the bed asset to bedding for a 5 mm difference (0.225/0.230/0.235). No column, no engine pick by height, no importer write on beds.

## 3. Freeze / bake contract

**F11 (major) - what is pinned is incomplete.** The manifest (4.2b.2) pins `scriptSha256, tune, seed, blender, imageDigest`, but not the **input envelope**: the
B1 frame boxes (`params-24b1.json`, `gen_bed.derive`/`frame_boxes` via `envelope()`) and the bedding params (`params-24b2.json`) drive the plateau and the gates.
Add `envelopeSha256` (canonical json of the boxes, mattress box, floor) and `paramsSha256`. Also `scriptSha256` of the whole 1 351-line file makes any cosmetic edit
(renders, the off-by-default rev 17 options) look like a re-bake. Fix: pin the sim-relevant sources (`build_cloth`, `build_colliders`, `simulate`, `post_process`,
`tune`) via a function-level hash, or keep the whole-file hash informational and make the **mesh hashes the only contract**.

**F12 (major) - determinism claims are narrower than written.** (a) Freeze removes the solver at generation time, but `gen_bedding.py` exports through
`gen_common.export_glb` (bpy, line 824) and bakes textures with Cycles: GLB bytes differ between Blender builds (the plan doc itself shows the sheet h230 hash differs
4.2.3 vs 5.2.2 with identical geometry). So "generation is deterministic" holds **only on the 4.2.3 image**. State it; the importer's GLB sha256 values come from the image
too. The Mac CI can verify only pure-Python parts: frozen-file sha256 against the manifest, the gates recomputed on the frozen mesh, UV scaling, sheet geometry.
(b) "A re-run reproduces every hash, CI on the image" is not runnable: the image lives on ai-server and AGENTS.md allows it only through the owner's SSH pane, and the
repo CI is the Mac runner. Fix: the re-bake check is a **documented manual release gate** (script + receipt, run before any manifest version bump), not CI; CI guards
the frozen bytes. (c) Byte-identity evidence is in-process-twice; add one cold process per asset when producing the 4g receipts.

**F13 (minor) - frozen file format must be byte-canonical.** Fix: write vertices as float32 little-endian rounded to 1e-6 m (or int32 micrometres), faces int32, UVs
float32, in one `.npz`-like fixed container with no timestamps (or raw `.bin` + json header); the sha256 covers those bytes. Do not commit `.glb` (it embeds
encoder strings) or `.obj` text with float repr. Add a loader test that vertex/face counts equal the manifest and that the mesh is watertight where the gate says.

**F14 (major) - where to keep it: the repo.** Reason: reproducibility and review without network or object-store access; size is small (a duvet mesh is about 5 000-6 500
vertices, roughly 100-200 KB in the compact format; 6 duvets under 1.5 MB; 12 under 3 MB, versus the 530-590 KB GLBs of the spec table that include textures and
encoding). No LFS. Licence: own parametric output, Blender GPL does not attach to the produced geometry, record "CC0-1.0, author Renoda" in the manifest like the other
generators (spec line 267) plus the Blender 4.2.3 version and image digest. Object store only if the 12 bedspreads grow it past ~10 MB. Answers owner Q14.

**F15 (major) - do not freeze the bedspread yet.** 4.2b.3 says a kept bedspread must be re-baked against the sheet envelope and the look is an open owner question
(Q12, options a/b/c). Freezing six known-stale meshes with a "pending look" flag creates a manifest version that is already wrong (and the stair-step corner defect).
Fix: 4g freezes the **6 duvet** meshes only; the bedspread enters a later manifest version after Q12 and the re-bake against the sheet. Re-bake rule additions: a change of
the sheet geometry constants (`sheetOffsetM`, `sheetThickM`, `MATTRESS_EDGE_R`) also invalidates the duvet's penetration gate and must be in the pinned inputs.

## 4. Fitted sheet: 18 per colourway versus engine stretch (recommendation)

**F16 - recommendation: neither. One model per width (6 per colourway), built to the tallest mattress (0.235), top aligned at the mattress top.** The three heights
differ by 5 mm steps. For a 0.225 mattress the hem then runs 8-10 mm below the mattress bottom, i.e. into the base/frame top, which is opaque and hides it. No engine
stretch is needed (the scene schema has no per-item scale; adding one for 5 mm is the wrong cost), no `soft_host_mattress_h` column, no importer or mirror write, no
pick-by-height rule in 4k, and the 18 to 6 cut also divides the receipts, importer rows and per-colourway texture bakes by three. Trade-offs given up: hem may sink up to
10 mm into the frame; on a mattress whose frame inner face is within 7 mm of the sheet the sheet could intersect the frame boxes. Gate to add in 4i: sheet vs all four B1
frame-box styles, penetration allowed only below the mattress-bottom plane; sheet vs mattress still 0. Fall back to 12 (two heights) only if that gate fails on a style.
The 18-model option is justified only if the owner wants the hem exactly at the mattress bottom on each style; it buys nothing visible.

## 5. Migration, CHECK, fixtures, receipts, step order

**F17 (major) - missing step: category leaf + soft-host rule for the fitted sheet.** CV2-24 does not create categories (section 2; CV2-22 owns them) and soft-host v2 is a
frozen file with a fail-closed migration (3.1, 3.2). A new "fitted sheet / nevresim" leaf (or a "set" leaf) needs a CV2-22 leaf and a soft-host rules entry on `yatak` and
`cocuk-karyolasi`, otherwise the sheet cannot be placed as a surface guest. 4i says "the leaf / set decision (4.2b.6)" but nothing owns the CV2-22 amendment. Add a step
4i0 (spec amendment to CV2-22 and `category-soft-host-v2.json`, owner of CV2-22 informed) before 4i can be imported; the generator itself does not depend on it.

**F18 (major) - missing step: re-fit of the section 4.4 sets and the pillows.** Set default arrangements are pairwise disjoint and fit-tested with the duvet from head end to
foot (rev 11 4.2a rule "duvet runs head end to foot"). With the 0.55 head offset the pillow zone and the turn-down band (0.28 m, inside the duvet) change; the 1 329-row fit
matrix and 4.4 arrangements must be regenerated. Add to 4h/4j acceptance: sets' arrangement test (duvet / sheet / pillows / throw pairwise disjoint) on the new geometry, and
note that Owner question 4 (duvet on the pillows) is overtaken by D14 and should be closed.

**F19 (minor) - the exclusivity "duvet OR blanket" and slot swaps appear in no data model.** 4k lists "top-layer slot" in one line. State the mechanism now (engine rule or
`slotKind` on the leaf) so the 66-D owner can estimate it; not a 4g-4j blocker.

**Ordering and live effect.** Current order 4g -> 4h || 4i -> 4j -> 4k. Corrected:
- 4g (freeze, duvet only; receipts from F7; manifest with F11 fields) -> 4h (generator reads frozen meshes) || 4i (sheet generator, 6 models, F16) -> 4j (data follow-up).
- With F8 and F10, 4j shrinks to: `drape-v1.json` v4 (with the version rules table of F1 and F9), generator/fixture regeneration, importer accepting version 4 (no new columns, **no
  migration**). If the owner keeps the columns anyway, the migration is additive, nullable, all-or-none; keep the existing 0.35 side/foot CHECK; add
  `drape_head_offset` range 0 <= x <= 1 to the same all-or-none group only by a new constraint (the existing group is `IN (0, 6)`; a 7th column needs a new constraint, not an edit of the
  merged one: do not rewrite a merged migration).
- Can ship before the engine with **no live effect** (repo only): 4g, 4h, 4i, the fixtures part of 4j, 4l (spec). A live import of HIDDEN products is also inert only if
  HIDDEN is excluded everywhere (search, AI solver picks, bundle registry, mobile cache); that exclusion is asserted for the old plan but not verified here. Recommendation: no live
  import before 4k, as rev 11 effectively says ("ACTIVE must wait"); generate and receipt only. Engine step 4k stays unowned: nothing in 4g-4j depends on it.
- Fixtures: 1 329-row fit matrix and the 48-row explicit table change (support l, head offset, sheet family). Add the sheet rows and the F1 guard rows (version 4 accepted, version 3
  rejected, unknown version rejected).
- Receipts: add `clothManifestSha256`, `clothMeshSha256` (as planned), plus `envelopeSha256`, `imageDigest`, and the sheet's `sinkBelowMattressM`.

## 6. Risks of the set product "nevresim takimi" (4.2b.6, D15, 4l)

**F20 (major) - "new product ids" duplicates the same assets under a second SKU.** A set made of duvet cover + sheet + pillowcases that points at existing models needs no new
model; new ids multiply listing rows, colourways, reviews, price edits and the `ProductVariant`/SIZE family (D3: no model per variant). Prefer **a bundle (registry kind `bundle`,
section 4.3) of the existing members with a matched colourway**, price = sum, plus the "Birlikte gider" relation as optional later metadata. New ids only for genuinely new items
(pillowcases with a flange edge, which D15 already defers).
**F21 (major) - swap semantics after placement are undefined.** D15 makes each slot swappable; a bundle placed in one step becomes independent guests (section 0 point 4). Specify:
a swapped slot leaves the set (price shown per item, no discount lost silently), duvet <-> blanket exclusivity, matched colourway is not enforced after a swap.
**F22 (minor) - per-width explosion.** Sheet and duvet are per width, pillowcases are not: the set's members differ by width, so the set is 6 products x colourways unless the set is
resolved at placement from the bed (the existing width auto-pick). Decide in 4l; otherwise the catalogue grows by 6 x colourways rows for pure bookkeeping.
**F23 (minor) - owner Q15 needs a default** (sum price, set does not replace separate products, 2 pillowcases on 160/180, 1 on <= 120, 2 on 140): propose it so the spec has a decision, not a question.

## 7. Verdict

**Not ready for 4g-4j as written; ready after a short revision.** Steps 4g and 4h can start once the spec is fixed on these points, none of which needs engine work:
1. (F7) Commit the 12 (or 6) server receipts and cite them in D13; otherwise 4g has no input.
2. (F15) Freeze the 6 duvets only; bedspread waits for Q12 and a re-bake against the sheet.
3. (F11, F12, F13, F14) Manifest gets the envelope/params hashes, canonical byte format, repo location, "generation deterministic only on the 4.2.3 image", re-bake check is a manual gate.
4. (F1, F9) Add the version-4 rules table to 4.2b.7 (consistency formulas, per-leaf margin); the sheet is a `down`-carrying guest, not "not draped".
5. (F8, F10, F16) Replace `drape_head_offset` and `soft_host_mattress_h` by a version-keyed head-offset constant and 6 sheets per colourway built to 0.235; this removes the
   migration from 4j and 18 -> 6 models.
6. (F17, F18) Add the CV2-22 leaf/soft-host step (4i0) and the set-arrangement re-fit to 4h/4j acceptance.
Steps 4i and 4j follow after items 4-6; 4k and 4l are unaffected except for the F19 and F20-F23 clarifications. Nothing in 4g-4j has a live effect while products stay HIDDEN
and nothing is imported live before 4k.
