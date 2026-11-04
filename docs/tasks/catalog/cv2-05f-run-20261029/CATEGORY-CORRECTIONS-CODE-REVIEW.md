# CV2-05f category and mount corrections: independent code review

Date 2026-10-29. Reviewed: commit a7d252a (rules, widening, `recategorise` / `rebind` / `supersede`, tests), run-log commit 5c101eb, branch `feature/cv2-05f-run`. Nothing was run on the server, no database or other worktree was touched, no code was modified.

## Method

- Ran the Python suite with `KEYIF_A_TOOLS` set to the reconstructed A tools: `python3 -I -B -m unittest discover -p 'test_cv2_05f_*.py'` = **117 tests OK, 1 skipped**.
- Re-applied the committed `category-rules.json` and `category-mount-widening.json` to the **full** `abo-mapped.json` (7,515 rows, `up/cv2-05f-incoming-v1/`) with the pure engine, independent of the preview. Result: 448 rows would change category; 436 of them are the candidates in `category-corrections-preview.json` (matches), the other 12 are seeded items (see R4). The preview's 678 rows, the 460 / 28-shard re-run scope and the 335 mount changes were recomputed and match the review doc.
- Read every one of the 436 category moves by rule, and the 24 mount moves.
- Compared the 73 cases in `category-rules-cases.json` against the owner's `note` / `problems` in `review-decisions*/decisions/*.json` (273 decision files).
- Wrote three throwaway probes in the scratchpad (not in the repo) that reuse the repo's own test harness to confirm R1, R2 and R3 below. Probe sources: `scratchpad/rv-chk/chk_bulk_control.py`, `chk_tamper.py`, `chk_tamper2.py`.

## Verdict summary

The rule data itself is good: no substring misfires in the families you asked about, no family splits inside the candidates, the widening is minimal and every default and every per-item mount stays inside the widened allowed set, and the S3/S4 "bytes unchanged" analysis holds against the A tools. The blockers are in the plumbing around it (`rebind`, the builder's control pin) and in four places where the code or tests disagree with the owner's actual card notes or with the "seed untouched, no family split" requirement.

**CHANGES REQUIRED** (five blockers R1-R5, details below). Everything marked yellow can follow.

## Blockers

### R1. The bundle pins the old control, not the active one (confirmed by a probe)
`build-cv2-05f-manifest.py` line 307 still hard-codes `(ctx.control_dir / 'control.json', 'bulk_control')`. After `rebind` the active control is `control-v2.json`; `Ctx` does not keep its control path. Probe result for the synthetic flow: the `INPUTS.json` entry `bulk_control` has sha `60ae9d13...` (the old control, pointing at `candidates-v1`, the old tools-list digest and the repository roles) while the control that actually drove the build is `d183b409...`. The bundle therefore does not pin the control that holds the `candidates-v2` and widened-roles hashes, and its pinned `bulk_tools_list` no longer matches the pinned control's `toolsListSha256`. The 05f3 importer or any bundle verifier that follows `bulk_control` will read the wrong provenance.
Suggestion: store `self.control_path` in `Ctx` and pin that file; add a test that the `bulk_control` sha equals the control sha the build ran under (the existing builder test asserts only that the rules and widening kinds exist, which is why it passes). Also pin the widened roles file that really drove the build (the bundle currently pins only the repository role table via the base inputs).

### R2. `rebind` accepts a hand-edited `candidates-v2` (confirmed by a probe)
The safety guards (family split, "not into perde", only the five allowed fields) live only in `recategorise`. `rebind` checks that the set of ids is the same and that only the five fields differ, nothing more. Probe: after `recategorise` I edited `candidates-v2.jsonl` so that item `B0000000A2` became `perde` with a made-up rule name, rebuilt the control and ran `rebind`; it returned `rebound: True`. Any edit to `slug` / `mountOverride` that keeps those five field names passes, and the file sha is typed into `make_control`, so the "deterministic rules" property is not enforced where it matters.
Suggestion: in `rebind`, recompute `apply_to_candidate` from the NEW pinned tools (rules, widening, defaults, widened roles) over the OLD candidate rows and require byte equality with the NEW rows, and repeat the family-split and perde checks. This is a few lines and removes the whole class.

### R3. `rebind` does not verify the old tools directory and does not constrain how the tool lists differ (confirmed by a probe)
`rebind` checks only that the digest of the old `cv2-05f-tools.sha256` equals the typed sha; it never checks that the files in the old directory match that list (`verify_tools=False`). Probe: appending a comment to the old directory's `front-features.mjs` after the list was written: `rebind` still succeeds. Separately, `toolsListSha256` is an allowed difference and the two lists are never compared, so a changed `front-features.mjs` (which feeds the `reviewer` string in every S2 contract), `cv2-05f-screens.py`, `reason-codes.json` or `excluded-families.json` in the new list is accepted silently while the S1/S1f/S2 outputs of the non-superseded shards were produced by the old ones.
Suggestion: verify each old file against the old list (reuse `tools_listing` plus `base.read(path, sha)`, skipping only the self-hash checks), and require that old and new lists differ only in an explicit allow-list (`run-cv2-05f.py`, `cv2-05f-contracts.py`, `build-cv2-05f-manifest.py`, `bulk-mount-defaults.json`, `cv2-05f-category-rules.py`, `category-rules.json`, `category-mount-widening.json`). Everything else must be byte-identical.

### R4. "No family is split" is true inside the candidates only; 12 seeded items are not covered
Families are keyed `slug|name`, so the check in `recategorise` (candidates only) cannot see seeded members. Applying the rules to the whole mapped set shows that 12 of the 212 seeded ABO items (seed stays untouched by requirement) would have been moved by the same rules, while 41 of their sibling candidates do move. The family therefore ends up split between the seed (old category) and the bulk (new category). The affected seeded ids and what the rules do to their siblings:

| seeded id (unchanged) | seed/mapped category | rule would say | sibling candidates that move |
|---|---|---|---|
| B075X5TN2K | puf | koltuk | 7 of 8 |
| B07B4MHTP5 | sandalye | kanepe | 7 of 8 |
| B07B4SC2KW | plafonyer | duvar-aplik | 1 of 2 |
| B07B4YXNRL | vitrin | yatak-basligi | 0 of 1 (member only) |
| B07HSK7YD9 | yemek-masasi | koltuk | 1 of 2 |
| B07HYYJKMC | sandalye | koltuk | 4 of 5 |
| B07JM6H88P | bahce-mobilyasi | bitki | 5 of 6 |
| B07JY3BQH7 | bahce-mobilyasi | kirlent | 5 of 6 |
| B07QHJPJFX | bahce-mobilyasi | bitki | 3 of 4 |
| B07THSQFHW | cocuk-mobilyasi | koltuk | 1 of 2 |
| B07TMH6289 | cocuk-mobilyasi | koltuk | 3 of 4 |
| B084T7BP46 | yemek-masasi | sandalye | 4 of 5 |

(I could not read the seed manifest's own category for these ids; if the seed already stores the corrected category for some of them the row is moot. The point stands for any whose seed category equals the mapped one.)
Suggestion, owner decision needed: either (a) do not apply category rules to candidates whose family contains a seeded member (they keep the mapped slug, the same as their seeded sibling), or (b) accept the split knowingly and list these 12 families in the review doc. In both cases extend the family check in `recategorise` to include the seeded members' category, and correct the sentence in the review doc.

### R5. Four owner card notes disagree with the code and the tests that "reproduce the owner's decision"
`test_every_owner_reviewed_card_gets_the_owner_decision` passes, but its expected values come from `category-rules-cases.json`, which the implementer filled, so it checks the engine against the implementer's reading, not against the notes.
- **Wingbacks.** B082VLJR5V: "koltuk, berjer degil" (explicitly not berjer). B0746H7RL8: "armchair yani koltuk grubu". B075X467QG: "koltuk grubu armchair olarak goruyorum". The cases file and `category-rules.json` (`ownerStays`) keep all three in **berjer**, and the `wingback` rule exists to pull further wingbacks into berjer. The `ownerStays` text says koltuk and berjer are both acceptable; nothing in the decision files supports that, and the Part B kids-recliner note ("berjer ya da koltuk") does not extend to these cards. berjer holds 37 candidates and seeded items and every one of them is a wingback. Unless the coordinator has a later explicit owner statement, record it in the review doc with date; otherwise these 37 go to koltuk.
- **B07QJX1JYR** ("Adrienne Swivel-Base Contemporary Living Room Chair", puf): note "bence bu sandalye sinifina girer". The case expects **koltuk**, the rule `armchair-in-puf-or-sofa` sends it (and its sibling **B07QFP4ZSV**) to koltuk. Either the note is a loose use of the word (the same owner wrote "armchair grubu" for other cards) and the case should say so, or the item should be sandalye. Needs one line from the owner.

## Rule review (what I checked, what I found)

Probes you listed: "pillow" in "pillow top mattress", "bed" in "bedside table", "lit", "pendant" on necklaces, "planter" on a furniture piece with a planter, "dresser" in "dresser mirror", "sofa" in "sofa table": **no hit in the 436 moves**. The pillow rule is on product type, not name; the pendant rule only runs from lighting categories plus `vazo-obje`/`bahce-mobilyasi`; `dresser` excludes mirror/organizer; `bed` needs a bed phrase and excludes side/bedside/nightstand/bench/dresser/ottoman; the sofa rules run only from puf, sandalye and koltuk, so "sofa table" cannot be reached. The negative cases in the tests are real.

### Per generalisation
- pillows to kirlent (74): all PILLOW product types out of bahce-mobilyasi. 49 of the 74 are patio **seat, bench, lounger and chair cushions** (12 lounger, 10 bench). They are cushions (kirlent is a fair home) but the owner's card was a throw pillow, and a 180 cm lounger cushion now has the default mount SURFACE. Not a misfire; worth one line to the owner. 
- planters to bitki (30): fine. Nit: four items with product type PLANTER are named "Vase" (B075HWDSC6, B075HWDSZY, B075HWDTHZ, B075HWX45W); they follow the product type, which is defensible. The hanging planter B07B8MTV4L (duvar-rafi, wall) moves to bitki/floor, but its same-name siblings B07B8PXSGV and B07B8P1JGF are already bitki/floor, so the move heals a split rather than creating one.
- sofas and sectionals (37 sectional + 44 sofa-in-puf): all correct on reading, including "Bagley Sectional Component Armless Chair" (a sectional piece) and the Damien / Isabel loveseats from puf.
- kids' chairs (15): all "AmazonBasics Kids / Kid Chair" sets from puf. Correct.
- chest of drawers / dresser to sifonyer (14): correct. Bed (11): correct, including the "Queen or King Bed" underbed storage bed B07B4W2Z9X.
- dining chairs to sandalye and unarmed accent chairs koltuk to sandalye (51 + 4): correct on reading, one doubt below.

### Misfires and doubtful moves (by item id)
| id | move | problem |
|---|---|---|
| **B073P5Y9LN** | puf to koltuk (`armchair-in-puf-or-sofa`) | "Vintage Blue Yellow and Green Chairs in Gold Wood Frame, 30x30" is framed wall art (its sibling "...in White Wood Frame Wall Art" B073P5PZ5P is duvar-rafi). The word "chairs" fired the rule. Real misfire; it was wrong in puf before, it is wrong in koltuk now. Add `frame` / `wall art` to `notName` or an override to tablo. |
| B07HPDLVLC | kanepe to sandalye (`side-chair`) | "Alkove Andre Accent/Dining Chair, 59 x 61 x 84 cm", product type SOFA, 59 cm wide with a beech-legged seat. Probably an armchair, not a side chair; doubtful, low priority. |
| B07QJX1JYR, B07QFP4ZSV | puf to koltuk | see R5. |
| B082VLJR5V, B0746H7RL8, B075X467QG | stay berjer | see R5. |

### Missed items of the same class (false negatives, yellow)
- **20 LIGHT_FIXTURE items remain in bahce-mobilyasi with a FLOOR mount**: outdoor wall sconces (e.g. B07HK86WG8, B082JHBD9S, B07HK86X5V, B07HK67M71, B082JHRRLW, B07HKCRWSY, B07HKFRV55, B07HK419DX, B07HK5CDRQ, B07HK3HJ15, B07HKGY4F2, B082JHP3YC), one flush-mount ceiling light (B082JHGQYP) and six motion-sensor security lights (B0853P738S, B0853PP3GQ, B0853PKBRV, B0853P1X94, B0853P7JVP, B0853P1XBK, B0853PFDPN). The pendant rule fixes only the 4 outdoor pendants although the owner's reasoning on B082JHXMHL ("nereye asabilir bunu") applies to all of them. Suggest a rule on product type LIGHT_FIXTURE: sconce to duvar-aplik, flush/ceiling to plafonyer.
- **B07B8NY189** ("Wall Hook", ayakkabilik-portmanto) keeps mount FLOOR although the same category now allows WALL and the three wall-mounted coat racks got it. Add `wall hook` to the `wall-mounted-storage` pattern.
- B07RMJPJMX (Italian "Colonna da bagno", same owner note as B07RMJPJM6): no "wall-mounted" in the name, stays floor; a different family, so no split, but the owner wrote the same remark on both cards.

## Mount rules and widening
- Every default in `bulk-mount-defaults.json` is inside the widened allowed set; every one of the 678 preview rows has `mountTo` inside the widened allowed set (computed, 0 violations). The two defaults that differ from the role table's own default (kirlent surface, yatak-basligi floor) are intentional and documented.
- Widening is minimal: klima floor (8 items), dolap wall (2), vantilator surface (4), vazo-obje wall (5) and floor (1, the ladder). Only the ladder uses `vazo-obje` floor, which the owner approved for vases, not ladders; acceptable, as it is the owner's "vases may stand on the floor" widening.
- `anchor_for`: the order (table override, per-item mount, category default) is right; SURFACE keeps the FLOOR anchor with the hint, and a FLOOR/WALL override on a hint category correctly drops the hint. The three generic `name-says-*` rules fire for 0 items; because they apply to every category they are one regex slip away from firing broadly (e.g. `table top` inside dining-table names, harmless today only because those categories do not allow SURFACE). Consider scoping them to named categories.
- The live placement rules still need the matching widening migration before 05f3 (already listed as open in the review doc); I agree it blocks the import, not this review.

## `rebind` / `supersede` safety
- Neither deletes or overwrites outputs: `supersede` renames to the first free `*-superseded-N`, `recategorise` writes exclusively, the STATE copy is kept as `STATE.json.control-prior-<sha12>`. Good.
- Gaps: R2 and R3 above. In addition (yellow): `supersede` takes its ids from a typed file; an id missing from it leaves a stale S2 contract that nothing detects (derive the ids from `categoryRule or mountOverride` in the loaded candidates instead), and it mutates STATE only after the renames, so a crash between them leaves dirs moved while STATE still lists them (`verify_chain` then stops; `repair` does not know the case). Save STATE per (stage, shard) right after each rename, or document the manual recovery. `rebind` has a similar small window between `save_state` and the `control_rebound` observation (the chain still verifies, the observation is lost). The tests cover none of the failure paths.
- The operator step the docs do not state: the runner reads its tools only from `base/tools-reviewed-v1`, so the old tools directory must be copied aside (the `--old-tools-dir`) before the new list is staged in that name.

## Stage analysis
- **S3/S4 bytes unchanged: correct.** In the A tools the anchor appears only in the validation at `normalize-origin.mjs` lines 272-278 (value check and "SURFACE needs a parent"); the origin policy is fixed at `editor_bbox_bottom_center` for all anchors, and `prepare.mjs`, `decode-evidence.mjs` and `render-evidence.py` do not read the contract's anchor or category. The receipts embed the S2 contract, so their hashes would still name the old category. The builder derives the mount from `anchor_for` (candidates plus defaults), not from the contract.
- **Scope numbers check out:** 460 = 436 category moves + 24 mount rules, spread over 28 of 30 shards (shards 2 and 3 untouched); the kirlent default change does not alter any S2 contract (kirlent already carried the SURFACE hint with the FLOOR anchor).
- **Option A is sound** with two additions: (1) keep the `*-superseded-1` directories and, after the re-run, compare the new S3/S4 primary sha256 per item with the superseded ones and record that they are equal; that turns the "bytes unchanged" claim into evidence and costs seconds. (2) Derive the supersede id list from the candidates (see above). It also re-runs S2-S4 for all items of those 28 shards, not only for the 460, which is correct for a per-shard stage.
- **Option B is not safe for the 36 items whose A-04 anchor changes** (FLOOR to WALL 15, WALL to FLOOR 9, CEILING to WALL 7, FLOOR to CEILING 5): their A-04 receipts would name an anchor different from the manifest mount. For the other 424 it is only a provenance note. I would not use B.

## Tests
- 117 pass (1 skipped scale test). The new file covers the cases, negatives, widening, the whole flow and the builder output, which is more than usual.
- Missing: the failure probes R1-R3 (each took a few lines on the existing harness), crash windows, a partial `supersede`, a manifest-level check of the pinned control, and expected values taken from the decision files rather than typed by the implementer (the R5 mismatches would have been found).

## Nits
- `tools/catalog-cv2/__pycache__/cv2-05f-category-rules.cpython-314.pyc` was committed in a7d252a. Remove it and ignore `__pycache__`; the tools directory is a pinned exact file set, so a stale bytecode file copied with it is a trap.
- The `recategorise` docstring says three fields may differ; the code allows five.
- `recategorise` raises a bare `KeyError` if a rule's target is missing from `bulk-mount-defaults.json` (only when a mount override fires); `compile_rules` does not check targets, the tests do. Cheap to check at compile time.
- The review doc says "no family is split"; change it per R4.

## What is good
- Rules are data, strict-parsed, with a source card per rule, first-match order and `from` lists that keep them away from unrelated categories; the engine is pure and its negative cases are meaningful.
- The widened role table is derived rather than editing the seed-pinned `category-roles.json`, with origin rules per added mount.
- The preview file and the counts reproduce exactly; the stage analysis is honest about what is and is not re-run.
- Nothing is deleted anywhere in the new commands.

## Required before this can be approved
1. R1 fix (control pin) with a test.
2. R2 fix (rebind re-derives and re-checks candidates-v2) with a test.
3. R3 fix (old tools verified; allow-listed tool-list difference) with a test.
4. R4: owner decision on the 12 seeded families and the extended family check.
5. R5: owner confirmation (wingbacks to koltuk or berjer; B07QJX1JYR sandalye or koltuk), recorded in the review doc, and the cases file aligned.
6. B073P5Y9LN corrected; the yellow items (outdoor lights, wall hook, supersede ids from candidates, per-item S3/S4 equality evidence, remove the .pyc) can follow in the same commit or the next.

**Verdict: CHANGES REQUIRED**

---

## Verification (2026-10-29, commits 979bb8b and d88d44a)

Method: both commits exported with `git archive` to scratch directories (the worktree was being edited at the same time, so I did not test the live tree); `KEYIF_A_TOOLS` set to the scratchpad atools; the probes of the first review re-run unchanged against the new code; the new rules re-applied independently to the full `abo-mapped.json` and compared with the 675-row preview; the embedded owner-card file compared with `review-decisions-5/decisions/` (337 of 337 identical in decision, problems and note).

Tests: 979bb8b = 130 OK (2 skipped); d88d44a (adds the Spanish "armario de N puertas" rule, the coordinator decision) = **131 OK, 2 skipped**.

| item | result |
|---|---|
| R1 bundle pins the active control | **Fixed.** Probe: `bulk_control` is now `control-v2.json` (sha 6a654063...), equal to the control the build ran under; `bulk_roles` (the widened table) is pinned too; the policy file actually used (`ctx.policy_name`) is pinned. |
| R2 `rebind` accepts a hand-edited `candidates-v2` | **Fixed.** Same probe (an item forced into `perde`) now stops with `rebind_candidates_not_the_derivation`; `rebind` re-runs the single `derive_rows` (opening, seeded-sibling, mount-allowed, category-split and mount-split checks) and also requires the roles input to equal the old table plus the pinned widening. |
| R3 old tools not verified | **Fixed.** Tampering the old `front-features.mjs` now stops with `hash_mismatch` (`verify_old_tools` checks every file, the list digest and the exact file set); old and new lists may differ only in `REBIND_ALLOWED_TOOL_CHANGES` (runner, contracts, builder, mount defaults, rules engine, rules, widening); `front-features.mjs`, screens, reason codes and excluded families must be identical. |
| R4 seeded families | **Fixed.** Siblings of a seeded anchor are frozen (no category rule, 0 moved; only the 17 seeded-kirlent siblings are pinned to the anchor's FLOOR mount). My independent run over all non-seeded rows with the seeded-sibling flag: `derive_rows` succeeds, 0 sibling family splits, 0 siblings moved, 474 rule-changed rows all present in the preview (the other 201 preview rows are default-mount changes only). The 19 listed seeded items are listed, not changed; the table in the review doc (13 that a category rule would move plus 6 mount-only) matches my count of 13. The remaining effect is deliberate and documented: the 17 pillows pinned to FLOOR contradict the owner's "pillows are not floor items" until the live seed correction. |
| R5 owner cards | **Fixed in form.** `owner-review-cards.json` is generated from the decision files (verified identical), and the test asserts that an accepted card does not change, a category problem moves, a mount problem moves, and every result is inside the widened set; non-derivable decisions are in explicit `LATER` / `ACCEPTED_BUT_MOVED` tables with their source. B07QJX1JYR and its sibling B07QFP4ZSV are item overrides to sandalye. The wingbacks stay berjer on the strength of the recorded later owner statement ("berjer kategorisinde kalsin"); I cannot confirm that statement from the files, so it rests on the coordinator's record. |
| Yellow items | B073P5Y9LN now overridden to tablo; B07B8NY189 wall mount; the 19 outdoor wall lights (`outdoor-wall-light`) and the outdoor ceiling light B082JHGQYP are fixed; `supersede` takes its ids from the candidates diff (`correction_ids`), is resumable (intent saved in STATE first, `drive` refuses while pending); `rebind` is idempotent across its crash window; `.pyc` removed and ignored. The per-item S3/S4 primary equality check after Option A is documented in the review doc but is an operator step, not code. |
| Policy-v2 and rebind policy guard | Policy diff old to new is exactly `status`, `frontScreen.blocking` (false) and `calibration.frontScreenNote`; `policy_difference` compares leaf by leaf and `rebind` refuses any other path. The builder requires a boolean `blocking`; a flagged item is accepted with the existing `front_unscreened` information flag and appears in `frontFlagged`, `frontFlaggedAccepted` and the margins (`frontFlagged`). The two `front_unscreened` producers are mutually exclusive (a row has one verdict), so no duplicate flag. Fine, and no change to A's vocabulary as you decided. |
| Spanish "armario de N puertas" (d88d44a) | Present. Fires for exactly 3 items, all above 150 cm, to gardirop: B07JGZP16S (200 cm), B07H8VCM68 (218 cm), B07H8SM6Q4 (237 cm). `armario-low` (dolap, up to 150 cm) fires for none today. The laundry-basket cabinet B07S24MY81 and the two `zapatero` shoe cabinets are correctly excluded (the shoe one goes to ayakkabilik via `shoe-cabinet`). |

### False-positive sample of the new rules (675-row preview, new rules read in full)
- `outdoor-wall-light` (19), `outdoor-ceiling-light` (1), `wardrobe` (4, wardrobes and "Guardaroba" 182-200 cm), `shoe-cabinet` (2), `storage-cabinet-in-ayna` (1), `wall-shelf-board` (2, 9 cm high, 15 cm deep), `tall-lamp` (3, all 1.4-1.8 m), `armless-accent-chair` (14; the new width exclusion from 29"W up follows the owner's accepted 32"W St. Cloud cards, and the 10 chairs it releases are those): no misfire.
- `floor-lamp-by-name` (15): one misfire, **B073P3WGZZ** (Rivet Harper marble and brass lamp, 64 cm tall, name "lámpara de pie ... Lámpara para mesa"). It is a table lamp that the Spanish wording sends to lambader (floor mount). Suggested fix: a `minHeightM` of about 0.9 on the name rule, or `notName` "para mesa|table lamp". Its 14 siblings in the rule are correct (1.2-2.4 m).
- Still doubtful, not a blocker: B07HPDLVLC (Alkove Andre Accent/Dining Chair, product type SOFA) goes to sandalye.

### Remaining (non-blocking)
1. B073P3WGZZ as above (one item, one line in the rules file; the tools list must be regenerated).
2. Run the Option A equality comparison as a scripted step before the superseded directories are archived.
3. Record in the run log the source and date of the owner's wingback statement, since the cards alone say the opposite.

**Verdict: APPROVE** (R1-R5 and the requested yellows are fixed and probed; the single new misfire B073P3WGZZ and the items above can follow without a new review round).
