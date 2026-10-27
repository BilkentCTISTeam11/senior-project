# CV2-05a7d architect review (independent, 2026-10-27)

Subject: `CV2-05a7d-selection-freeze-dry-run.md` (spec, incl. the orchestrator note on the revision-2 base).
Reviewer did not write the spec. Read-only review; no existing file was edited, `apps/web/src/editor` untouched.

## Verdict: APPROVE WITH CLARIFICATIONS

The design is sound: committed, hash-pinned r3 + K1 files, a server pass before the freeze, an authoritative
pass after it. The count arithmetic is correct and closes against K9. Three findings (F1, F2, F3) would make the
implementation fail its own tests or stop on a wrong literal and must be folded into the spec before dispatch.
The rest are clarifications.

## What was verified (evidence)

- **r2 base file** (`.../scratchpad/dryrun-FXhI/selection.json`): sha256 `036484754440a8826fe5ac442d4b50b7e6a0d5481b6bc2f057f012bbae779c2f`;
  `schemaVersion 1`, `policy.revision 2`, revision `owner-inspection-20261025T052407Z`; abo 212 / renoda-fixture 26 /
  renoda-sam3d 29 = 267. `sha256(stableJson(SelectionSchema.parse(file))) == sha256(file bytes)` and the text equals
  `stableJson(parsed)`, so `policy.base.sha256` (= digest of stableJson of the base) equals the file sha. Good.
- **Membership in r2**: the 4 ABO drops (`B0754KHKCX`, `B07B4Z9BS4`, `B07WBYQQ8F`, `B0857JPHNF`), `renoda-sam3d:toaster-oven`
  and all 13 SAM ids are selected in r2; fixtures `hob-ceramic-60` and `hob-gas-60` are selected in r2 (modelId, not
  `fixture-hob-*`). None of the 5 adds is selected in r2; the 3 tablo ids and `range-hood-island-steel-900` are in
  `policy.excluded` (so `createSelectionRevision3` removes them from `excluded`; the schema refine "Excluded identity is
  selected" stays satisfied). `B0754K96NT` is in neither list. `expectedRecords` accepts all 10 changes.
- **Counts**: abo 212 + 4 - 4 = 212; fixture 26 + 1 = 27; sam3d 29 - 1 = 28; total 267. Confirmed.
- **K9 closure**, rebuilt from recorded numbers (285 = abo 216 / fixture 36 / sam 33; accepted 254 before, 268 after):
  non-accepted before the supplement = 31 = fixtures 11 (8 openings + builtin-oven-60 + 2 hobs = `excluded_binding 11`) +
  SAM 17 (13 `a02_fit_failed` + 4 `owner_drop_visual_hold` rejected) + ABO 3 (replaced / legacy / visual, "1 each").
  After the supplement: fixture accepted 27, SAM accepted 33 - 4 - toaster = 28, ABO accepted 213, sum 268. Selected
  r3 = accepted 268 minus `abo-B0857JPHNF` = 267, so `aOnly = [B0857JPHNF]`, `bOnly = []` is the correct expectation.
  These per-source splits are derivable but not recorded anywhere; the spec says "all from numbers already recorded", which
  is slightly too strong (F7).
- **Pins**: `CV2-05a6-sam-equivalents.json` sha `bdc60dc9...3063c2` and `cv2-05a7-base-expectations.json` sha `67fe5ed4...74fc`
  match the spec; equivalents hold 13 SAM modelIds (incl. toaster-oven).
- **Code**: `selection-r3.ts`, `a09-inputs.ts`, `a09-supplement.ts`, `a09-cli.ts` (revision-2 branch at line 230), the
  adapter's K1 logic (lines 471-478, `category_override_unknown` at 356) and the gate (`seedAdmissible`, `seedBlockers`,
  `mobileDerivationPending` is a number) read against the spec.
- **Bundle vs HEAD**: `9244e34..HEAD` changes `a09-adapter.ts` by one entry (`cv2_05a7_g2_decision_missing` in
  `A09_REVIEW_REASONS`) and `schema.ts` by `sourcePhotos.sourceUrl` -> `WebUrlSchema`; the K9 bundle (`9244e34`) is
  functionally adequate for the pass-P report.

## Answers to the seven points (short)

1. **Counts**: correct (above). Two wording defects in the spec (F4, F7).
2. **Pass P**: sound, and the simplest safe option, because K1 rows depend on logic only the adapter evaluates (B's fixture-kind
   map, `aliasSlug`, A's leaf test). A hand-derived list or a second implementation would duplicate that logic. It also
   gives the first real execution of the adapter on 285 records and of runbook 6.2, 6.3 and 6.5 (only 6.1 has ever run on the server),
   so structural throws and runbook defects surface before the freeze commit and the new bundle. It can be cheaper (F8)
   and its derivation rules need tightening (F5, F6).
3. **Code changes**: minimal in intent, but they cannot be tested as written (F1) and they hide a K4 staging problem (F2).
4. **IDs**: handled in the data files, wrong in the stop criteria (F3).
5. **Runbook**: command lines match the CLI, but sequencing and several pass criteria are incomplete (F9, F10, F13).
6. **Operations**: F8, F11, F12 (digests, clean tree, scan scope in F10).
7. **Owner questions**: Q1 is a re-confirmation, Q2 does not block this task (F15).

## Findings

### F1 (High): pinned literals make the CLI and loader untestable; add an injection seam
Spec 1.3(1)(2)(3) and 1.6. `runA09Mode` would require `--selection-sha256 == SELECTION_R3_PIN.sha256`, and
`--category-overrides-sha256` / `--equivalents-sha256` equal to code literals, with `--category-overrides` and `--equivalents`
mandatory. Every existing dry-run CLI test (`a09-cli.test.ts`: 'runs adapter + gate deterministically', facts/K4 test,
'accepts pinned override/equivalent inputs', supplement dry-run) builds synthetic selections, overrides and equivalents whose digests can
never equal the real literals. A synthetic r3 cannot pass `loadPinnedSelectionRevision3` either, and "pinned loader rejects
changed counts" is unreachable because any changed byte fails `selection_pin_mismatch` first. Also, mandatory real equivalents
would make every fixture carry the 13 SAM ids or throw `equivalent_unknown_model`.

Fix (replace 1.3 items 1-3 text and 1.6 first two bullets):
> Pins are values, not hard-wired literals inside the logic. Add `A09_REVIEWED_PINS = Object.freeze({ selection: { sha256, base: { revision, sha256 }, expectedCounts: { abo: 212, 'renoda-fixture': 27, 'renoda-sam3d': 28 }, total: 267 }, categoryOverridesSha256, samEquivalentsSha256 })` exported next to its loaders. `loadPinnedSelectionRevision3(bytes, base, pin = A09_REVIEWED_PINS.selection)` and `runA09Mode(mode, cli, pins = A09_REVIEWED_PINS)` take the pin as a defaulted last parameter. `cli.ts` never passes it and no CLI flag can change it. Tests inject a synthetic pin; one separate test asserts the real pin against the committed frozen files (`selection-r3.json`, `category-overrides-r3.json`, `CV2-05a6-sam-equivalents.json`), the pinned counts and the 10 changes. Required flags: `--base-selection`, `--category-overrides`, `--category-overrides-sha256`, `--equivalents`, `--equivalents-sha256` use `take(flag)` (not optional) and fail with `missing_cli_flag`; a selection whose `policy.revision` is not 3 fails `selection_revision_invalid`.
> Keep the count literals only as a tripwire: the sha already pins them transitively (bytes contain `expectedCounts`), so `loadPinnedSelectionRevision3` may be `loadSelectionRevision3(bytes, pin.sha256, base)` plus deep-equal on counts/total. Do not add a second source of truth for the 8-row table.

### F2 (High): K4 cited artifacts include a stale role table and two files that are not in git
Spec 1.3(4) "`sourceArtifacts` copied from r2" and 2.1 "`cited/<recorded path>` for every `selection.sourceArtifacts` entry".
The r2 file cites 8 artifacts. Digest check against the repo: `abo-mapped`, `abo-families`, `seed-curated-abo`, `sam3d-sources`
(under `docs/tasks/catalog/assets/`, **untracked**) and `catalog.json` (= `seed/catalog.json`) match. But
`category-roles.json` is cited at `b7bfdd20...` (the version of commit `6b15b65`) while the tracked file is `7fdc8cb8...`
(commit `8b8ac01`, CV2-08a1 added `carriesItems`; mounts and defaults unchanged, verified by field diff). `fixture-sources.json`
(`071f4d4d...`) and `fixture-fixes.json` (`0b78d2bd...`) exist only in the scratch dir, not in git. The CLI loads each cited file
read-only from `/data/<recorded path>` and fails `selection_artifact_mismatch` on any digest difference, and the gate throws
`Selection artifact mismatch` if a cited artifact is missing from the manifests. The runbook command uses the current table
only for `--roles`. As written, an implementer staging the current role table under `cited/` makes both P and S fail.

Fix (add to 1.4 and 2.1):
> The r2 selection's 8 cited artifacts keep their recorded digests (K4); r3 copies them unchanged. Commit, next to `selection-r2.json` under `packages/catalog-manifest/data/selection-r2-sources/`, the three files that git does not hold in the cited version: `category-roles.json` (`b7bfdd20...`, from `git show 6b15b65:packages/catalog-manifest/data/category-roles.json`), `fixture-sources.json` (`071f4d4d...`), `fixture-fixes.json` (`0b78d2bd...`). Staging uses these bytes under `cited/` and the **current** role table under `control/inputs/category-roles.json`; the 05a7d freeze commit also adds `docs/tasks/catalog/assets/*` (currently untracked) or the validation doc records their digests. A frozen-data test asserts that each cited digest equals the committed or tracked file's sha256. Expected `inputPins.categoryRolesMatchesA` is `false` (A pinned the old table); this is informational, not a stop (F11).

### F3 (High): wrong id format in the expected `aOnly`
Spec 1.2 and 2.4 expect `adapter.selection.aOnly = ["abo-B0857JPHNF"]`. The adapter writes `aOnly`, `bOnly` and
`missingFromA` from `row.id = source + ':' + modelId`, so the real value is `["abo:B0857JPHNF"]`. A literal comparison would
STOP a correct run. ID conventions that must be stated once, in 1.1:

| use | field | form |
|---|---|---|
| selection `records`, `changes`, `excluded` | `source` + `modelId` | `abo` / `B0857JPHNF`; `renoda-fixture` / `hob-ceramic-60`; `renoda-sam3d` / `toaster-oven` |
| report `rows[].id`, `selection.aOnly/bOnly/missingFromA` | `source:modelId` | `abo:B0857JPHNF` |
| override rows (`sourceId`), supplement ids, expectations | A's `sourceId` | `abo-B0857JPHNF`, `fixture-hob-ceramic-60`, bare `toaster-oven` (A's schema enforces `abo-`/`fixture-`/bare) |
| equivalents `items[].id` | SAM `modelId` | `basin-countertop-rect` |

Fix text: in 1.2 and 2.4 replace `abo-B0857JPHNF` by `abo:B0857JPHNF` where it names an `aOnly` entry; add the table above; add to `freeze-r3.ts`: override rows use `row.sourceId`, selection changes use `row.source/row.modelId`, and the script asserts `sourceId` equals the A convention for the source (`abo-` + modelId, `fixture-` + modelId, bare modelId).

### F4 (Medium): the change table has 8 rows but 10 changes
Spec 1.4 "8-row change table" and 1.6 "the 8 changes": the first row covers three ids. `policy.changes` has 10 entries
(5 add + 5 drop), and `createSelectionRevision3` sorts them by `source:modelId`. Fix: write "the 10 changes (5 add, 5 drop; 8 table rows)" in 1.4 and 1.6, and make the frozen-data test assert exactly those ten `source:modelId` keys with their change kind.

### F5 (Medium): define the derivation rules of pass P exactly (K1 rows, deviation drops, difference check)
Spec 1.3(4), 1.5, 2.2.
- **K1 rows.** Do not recompute `category.a != category.b` and a leaf test in the script. In the pass-P report (no override file) every
  row that would block carries the blocker `category_override_unreviewed` (`aLeaf && bSlug !== aSlug`, which includes records where B
  has no mapping, the `category_missing_from_b` cases). Rule: one row per report row with that blocker and
  `source:modelId` in the r3 selection; `categorySlug = row.category.a`, `winner: 'a'`. Do not assert the "31 + 3 + 1 = 35" count in
  code or tests: the 31 were counted over all 285 records, and 42 `category_missing_from_b` records also block when selected. State the
  `reason` template in the spec (the schema requires text), e.g. `A-09 reviewed category ${a}; B maps ${b ?? 'none'} (CV2-05a5 C6)`, and keep
  the one hand-written reason for `basin-countertop-rect`. Reasons must not contain equivalent names/URLs (C14).
- **Deviation drops.** `proposeDeviationDrops` only looks at rows with `selected == true` in the report, and its "equivalents" test uses the same
  selection. In P that is revision 2: the added `range-hood-island-steel-900` is never evaluated, and the equivalents set includes ids r3
  drops. Fix: in `freeze-r3.ts` evaluate on the r3 id set (run `proposeDeviationDrops` on the P report with `selected` recomputed from the
  r3 list, or evaluate `grossDeviation` for the 5 adds explicitly), and make closure a pass criterion of S: "`proposeDeviationDrops(S.adapter)`
  returns `drops: []`; print `kept`." (This is the fixed-point check; it costs one function call.)
- **Difference check.** "Fails if the report's `selection_difference` set ... disagree with the change list" cannot hold literally: `B0857JPHNF` is
  an owner-only drop (A selected it and r2 selected it, so it is not in A's difference) and `toaster-oven` may or may not be (A's `selectedSeed` for the
  supplement records is "not yet observed"). Fix text: "P.aOnly must equal the 5 adds; every P.bOnly id must be a drop; every change that is not
  in P's difference set must be one of the explicitly listed owner-only changes (`abo:B0857JPHNF`, and `renoda-sam3d:toaster-oven` if A's
  supplement record is not selected). Print both sets; any other difference stops the freeze."
- **R5 numbers.** Check in P: `counts.aStatus.ok == 268`; accepted rows selected in r2 = 263 (267 minus the three non-accepted ABO and toaster-oven);
  accepted rows not in r2 = 5 (the adds); `abo:B0857JPHNF` is accepted and in r2.

### F6 (Medium): `freeze-r3.ts` must verify that the report belongs to these inputs; keep the logic pure
`freeze-r3.ts` reads a 6 MB report from scratch. Add to its fail conditions: `report.adapter.manifestSha256`, `completedSha256`,
`supplement.manifestSha256/completedSha256` equal the pinned literals; `report.adapter.selection.sha256` equals `sha256(stableJson(r2))`;
`report.adapter.samEquivalentsSha256` equals the pin; `report.adapter.supplement.replaced` has the 15 ids; `unrecognisedReasons` is empty.
Put the derivation in a pure, unit-tested function in `packages/catalog-manifest` (e.g. `deriveR3Overrides(report, r3Ids, basinRow)`) and keep
`freeze-r3.ts` a thin fs wrapper, so the rules in F5 have tests with a synthetic report. Record the P report sha256, P bundle sha256 and `A09_RUN`
in the validation doc and in the commit message (the overrides file derives from them and is otherwise unreproducible). Note: `freeze-r3.ts` is
local-only and is not imported by `cli.ts`, so it is not in the bundle.

### F7 (Low): wording fixes in 1.2
"fixture 27 (36 - 8 openings - oven)" reads as the toaster oven; it is `builtin-oven-60` (a fixture, `front_builtin_cv2_09c`). Replace by
"(36 - 8 openings - builtin-oven-60)". Replace "all from numbers already recorded" by "derived from the recorded K9 reason counts (`excluded_binding 11`,
`a02_fit_failed`, `owner_drop_visual_hold 4`) and the r2 file; the per-source accepted splits are not recorded as such, so P prints them".

### F8 (Medium): cut pass P to what the derivation needs, and test the runbook on it
P needs descriptor-free report fields only: `category`, `blockers`, `grossDeviation`, `referenceDeviation` come from A's records, B's pinned inputs and the
equivalents file; none depends on inspector facts (`--facts-*` flags are optional in the CLI). `verifyA09Final` always runs (re-hash), so 6.3 is needed.
Fix text for 2.2: "P = 6.0, 6.1, 6.2, 6.3, then 6.5 **without** `--facts-*` and without 6.4. Expected exit 2 (`facts_missing` and
`category_override_unreviewed` blockers); a thrown structural code (exit 1) is a stop. P saves the ABO inspection (24 h limit) and is the first execution of
6.2, 6.3 and 6.5 on real data; runbook defects found here are fixed before the bundle for S is built. P runs the K9 bundle `9244e34`, which lacks only the
reason `cv2_05a7_g2_decision_missing`; require `unrecognisedReasons` empty in the P report." The `cited/` files are required in P as well (K4 applies to r2).

### F9 (Medium): sequencing error in step S block 0
Spec 2.3 step 0 uploads "the 6.5 inputs directory" before 6.1, but the directory is named `a09-inputs-$A09_RUN` and `A09_RUN` is created by
6.1. Fix: step 0 = bundle scp + variables (`INSPECT_*`, `A09_*` pins, `SELECTION_SHA256`, `OVERRIDES_SHA256`, `EQUIVALENTS_SHA256`); run 6.1 and set
`A09_RUN`; then `mkdir -m 700 ~/catalog-inspect/a09-inputs-$A09_RUN`, owner scp the inputs, set `A09_INPUTS_LIST_SHA256` from the locally printed value, then 6.2-6.5.
The same order applies to P. Also: the inputs staging script must run from the main worktree (the assets are untracked there), or the assets must be committed (F2).

### F10 (Medium): pass/stop table (2.4) corrections
- 6.1: unchanged, plus record the sha256 of `a09-parse.log`.
- 6.2: the `find` blocks print only on hits and discard no stderr; define "pass" as no output on stdout **and** stderr (permission errors count) and exit 0 of each `find`.
  Add `2>&1` to the block text. `-name 'fal*'` and `.env*` over all of `~/catalog-assets` (now with run1/run2 superseded trees and the 05a7 incoming drop) can
  hit receipts named `fal-...`; names only, no rename/delete, owner decides; run it in P so S does not meet it first.
- 6.3: add `references 4799`, merged `sources/statuses` (216/36/33; 268/13/4) and `supplement.replaced` to the pass line, and `ls` of the three `a09-*-descriptors.jsonl`.
- 6.4: "no inspection error on any record selected in r3" is not checkable at this step; it is enforced by 6.5 (`inspection_*` blockers). Say so, and require the
  three `facts-a09-*.json` files to exist before 6.5.
- 6.5: "`blocked` and `quarantine` contain no selected id" is imprecise (`blocked` printed is a count). Replace by: `gate.seedBlockers == []`,
  `gate.selectedCount == 267`, `adapter.selection.missingFromA == []` and no gate result with reason `selected_record_missing`; `admitted >= 267`.
  `aOnly == ["abo:B0857JPHNF"]`, `bOnly == []` (F3). Per-source selected counts are not a report field: compute from `adapter.records` with `selected` (212/27/28).
  Add `inputPins.categoryRolesMatchesA == false` as an expected informational value and `proposeDeviationDrops(adapter).drops == []` (F5).
  `mobileDerivationPending` counts all manifest records, not only selected ones: expect 1, explain otherwise.

### F11 (Medium): full digests, bundle provenance, trust model
- Recorded literals are truncated: supplement manifest `d9395105...6f`, COMPLETED `44848294...e6d9`, K9 bundle `97861069...3828`. The server `sha256sum` is a
  trust-on-first-use read of the very files the run then verifies, so it is not an independent pin. Fix text: "compute the digests of exactly
  `supplement-v1/final-manifest-v1.jsonl` and `supplement-v1/COMPLETED.json` on the server, require prefix and suffix to equal the recorded truncated values
  (and the file size/mtime to match the build log under `~/catalog-inspect/run3/`), write the full values into `CV2-05a7-validation.md`, commit that, then
  copy the literals by hand into the shell for P and S."
- The full K9 bundle digest still exists locally (`/tmp/cv2-05a-owner-build-Lsnsnt/provenance.json`, commit `9244e347f23f33927e2c61ee398b10104d866e5c`):
  `97861069c2161d3884cd7c8baf2023c43bc19357a924f41aa1bee1e919a03828` (recomputed with `shasum -a 256`, equal). Record it durably now; `/tmp` is volatile.
- The `INSPECT_EXPECTED_SHA256` for S must be printed by the local build terminal, not read from the server.

### F12 (Medium): clean-tree and commit hygiene with a parallel agent
- The F commit must stage explicit paths only (`git add <list>`), never `-A`/`.`, so the other agent's `apps/web` WIP (and the untracked recess files) is not
  swept in. State the path list in the spec. `git status --porcelain --untracked-files=no` stays non-empty until that agent commits, so runbook section 3 blocks as written.
- Decision for the orchestrator (recommend): wait for that commit if it is near; otherwise build from a detached worktree of the 05a7d commit in scratch:
  `git worktree add --detach "$SCRATCH/cv2-05a7d-build" <commit>`, `pnpm install --frozen-lockfile --offline`, run the section 3 block inside it (its own clean
  checks and `HEAD` recorded). The bundle depends only on `apps/worker` and `packages/catalog-manifest` (+ `jobs`); record `git diff --stat <commit>..HEAD -- apps/worker packages`
  as empty if built later. Do not use `git stash`.
- Prettier: new JSON must be prettier-stable or reformatting at commit would change the pinned bytes. The repo has lint-staged config but `.husky/pre-commit` does not
  exist, and CI has no `format:check`; still run `prettier --check` on the four data files and have `freeze-r3.ts` write `stableJson` bytes (the r2 file is already stable).
  Pin the sha of the committed bytes after the final `git add`, then re-verify with `git show HEAD:<path> | shasum -a 256`.

### F13 (Low): runbook text edits belong in section 1.3
2.3 says "after F the runbook text is edited so these are mandatory". List it in 1.3 as an item: 6.5 prose (remove "optional"/"when selection.json is revision 3"),
drop the `A09_OPTIONAL` `if test -f` branches (mandatory files fail with an explicit STOP instead of silently omitting a flag, which today would produce `missing_cli_flag`
only after the container starts), add the cited-file source note from F2, and document that 6.0 needs the two supplement variables for P and S.

### F14 (Low): minor
- `r2` base location: the orchestrator note says `tools/catalog-cv2/`, the spec says `packages/catalog-manifest/data/`. Pick the latter (tests and frozen-data checks live in that package) and delete the "or" in the note.
- `fixture-policy.ts` comment "26 selected" and `FIXTURE_SELECTION_EXPECTED` remain true for the 05a3 path only; add one comment line in each of `selection-policy.ts` and `fixture-policy.ts`
  pointing to `selection-r3.ts` as the A-09 authority (comment-only, no test churn).
- Spec 1.5 "`winner` is `a` unless explicitly reviewed `b`": for F5's mechanical rule this means all rows are `a`; state it.
- S report digests: record `adapter.selection.sha256` and the printed `selectionSha256` (equal when the file is `stableJson`).

### F15 (Low): owner questions, minimal wording
- **Q1** is a re-confirmation of items the owner already decided (tablo directive, hobs, B0857JPHNF drop, SAM equivalents, island hood by origin policy, toaster-oven D5).
  Per the working agreement, do not re-ask. Replace by an FYI in the report, and ask only if `proposeDeviationDrops` is non-empty or a number differs:
  > "Seçim r3 = 267 (abo 212, fixture 27, sam3d 28). r2'ye göre 5 ekleme (3 tablo, B0754K96NT, island hood) ve 5 çıkarma (B0754KHKCX, B07B4Z9BS4, B07WBYQQ8F, B0857JPHNF, toaster-oven). Hepsi daha önce onayladığın kararlar; ek bir çıkarma çıkmazsa soru yok."
- **Q2** (toaster-oven repair) does not block 05a7d: move it to 05a7e. If asked, state the options and the cost: (a) free local mesh repair of the staged model, (b) one paid
  `fal-ai/sam-3/3d-objects` re-generation (price per call to be stated before asking), (c) leave it out. No fal call without the owner's answer.
- **Q3** stays "later".

## Risks the spec already covers well (no change)
R1-R5 are accurate; R4 is correct that a 6.2 hit needs an owner decision rather than cleanup; the order P, F, S is the right refinement; boundaries (owner pane only,
`--network none --pull never --read-only`, fresh `mkdir -m 700` dirs, no DB/R2/fal/push) are consistent with `CV2-05a-ai-server-runbook.md` section 6, and all commands in 2.3
match the runbook and the CLI flag names (`--alias-*`, `--supplement*`, `--facts-*`, `--manifest-out`, `--report-out`, `--registry-out`, `--revision`).

## Required before implementation (checklist)
1. F1 seam, 2. F2 cited artifacts staged from committed bytes, 3. F3 id format, 4. F4 ten changes, 5. F5/F6 derivation and verification rules, 6. F9 order, 7. F10 table, 8. F11 digests.
