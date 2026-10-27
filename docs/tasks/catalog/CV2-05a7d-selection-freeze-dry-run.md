# CV2-05a7d — Freeze selection revision 3, authoritative scan and dry-run

ClickUp z8tj1hpghp. Date 2026-10-27, revised after the independent architect review
(`CV2-05a7d-architect-review.md`, APPROVE WITH CLARIFICATIONS; F1–F15 folded in, mapping at the end).
Status: **spec, ready for dispatch. Nothing here has run and nothing is committed.** Builds on CV2-05a5
(K1–K11, RB1–RB4, §4 owner decisions), CV2-05a6 and CV2-05a7 (supplement, run 3, K9 with supplement). Docs only;
no code or data file named below exists yet unless it is marked "exists".

## 0. Goal, order, boundaries

Freeze the revision-3 seed selection and the K1 category overrides as committed, hash-pinned files; remove
revision-2 acceptance from `a09-dry-run`; then run the authoritative offline scan (runbook §6.2–6.5) over
final-v1 plus the 05a7 supplement. Result: a seed-admissible report for the frozen selection. No import yet.

**Order (one deliberate refinement of the earlier plan).** The frozen K1 file and the deviation check need the
adapter report (only the adapter evaluates B's fixture-kind map, `aliasSlug` and A's leaf test). So:

| step | what | where |
|---|---|---|
| P | proposal pass: runbook 6.0, 6.1, 6.2, 6.3, then 6.5 **without** `--facts-*` and without 6.4; current K9 bundle, **revision-2** selection, no K1 file; informational, exit 2 expected | server, read-only |
| F | freeze: code + data + tests, reviews, local commit, new bundle | local |
| S | authoritative pass: runbook 6.0–6.5 complete, new bundle, revision 3, K1, K8, supplement | server, read-only |

Boundaries (unchanged from CV2-05a/05a7): owner's SSH pane only (%31, tmux session `catalog-inspect`), no
sudo, hardened image with `--network none --pull never --read-only`, no DB, Redis, R2, fal.ai, deploy,
push or PR, nothing under `~/renoda-veri`. The only server writes are fresh `mkdir -m 700` directories under
`~/catalog-inspect/`. Owner scp (both directions) is the only transport. Never delete or overwrite an earlier
run; a new run gets a new `A09_RUN`.

## 1. Freeze selection revision 3

### 1.1 Verified starting point and id conventions

- `packages/catalog-manifest/src/selection-r3.ts` (exists): `createSelectionRevision3`, `loadSelectionRevision3`
  (`selection_pin_mismatch`, `selection_base_mismatch`, `selection_records_mismatch`,
  `selection_count_mismatch`), `selectionCounts`. Expected counts live in the selection file
  (`policy.expectedCounts`). No `selection-r3.json` and no `category-overrides-r3.json` exist.
- `apps/worker/src/catalog/a09-cli.ts` still accepts a revision-2 selection (`plain.policy?.revision === 2`,
  line ~230) as well as revision 3 (which needs `--base-selection`, else `selection_base_missing`).
- `selection-policy.ts` (`SEED_SELECTION_POLICY`) and `fixture-policy.ts` (`FIXTURE_SELECTION_EXPECTED` 36/8/2/26)
  belong to the 05a3 converter and the legacy fixture adapter (`adapters.ts`, `descriptors.ts`); the A-09 path
  does not use them. They stay functionally unchanged (comment-only pointer, 1.3 item 6).
- **Revision-2 base** (verified by the architect): the 267-record selection (abo 212 / renoda-fixture 26 /
  renoda-sam3d 29) of the 05a3/05a4 rehearsals; revision `owner-inspection-20261025T052407Z`, file sha256
  `036484754440a8826fe5ac442d4b50b7e6a0d5481b6bc2f057f012bbae779c2f`. `sha256(stableJson(parsed)) == file sha`, so
  `policy.base.sha256` equals the file sha. It currently lives only in a scratch directory (volatile); the
  orchestrator copies it into git (1.4) after re-verifying revision, counts and sha. If the bytes cannot be
  found: STOP (regenerating is a new decision).

**Id conventions (use exactly these forms in code, tests and stop criteria):**

| use | field | form |
|---|---|---|
| selection `records`, `changes`, `excluded` | `source` + `modelId` | `abo` / `B0857JPHNF`; `renoda-fixture` / `hob-ceramic-60`; `renoda-sam3d` / `toaster-oven` |
| report `records[].id`, `adapter.selection.aOnly/bOnly/missingFromA` | `source:modelId` | `abo:B0857JPHNF` |
| override rows (`sourceId`), supplement ids, base expectations | A's `sourceId` | `abo-B0857JPHNF`, `fixture-hob-ceramic-60`, bare `toaster-oven` (A's schema enforces `abo-`/`fixture-`/bare) |
| equivalents `items[].id` | SAM `modelId` | `basin-countertop-rect` |

### 1.2 Composition and exact expected counts

Derived from CV2-05a5 §1.6/§4, CV2-05a7 D5, the recorded K9 reason counts (`excluded_binding 11`,
`a02_fit_failed`, `owner_drop_visual_hold 4`) and the r2 file; the per-source accepted splits are not recorded
as such, so step P prints them. K9: 285 records (abo 216, fixture 36, sam3d 33); accepted 268, quarantined 13,
rejected 4; the supplement replaced all 15 ids (14 accepted, toaster-oven quarantined).

Changes over revision 2 (**10 changes: 5 add, 5 drop**; 8 table rows because row 1 holds three ids; explicit
identities, one reason each; `createSelectionRevision3` sorts them by `source:modelId`):

| change | source:modelId | reason |
|---|---|---|
| add | abo:B073P1RDKL, abo:B075HXBCKQ, abo:B075YLTF7Q | owner 2026-10-26: A reviewed as artwork, category `tablo` |
| add | abo:B0754K96NT | A's replacement for B0754KHKCX (`kitaplik`) |
| add | renoda-fixture:range-hood-island-steel-900 | ceiling-origin reason gone under `editor_bbox_bottom_center` (CV2-05a5 §1.1) |
| drop | abo:B0754KHKCX | replaced by B0754K96NT |
| drop | abo:B07B4Z9BS4 | owner drop |
| drop | abo:B07WBYQQ8F | legacy failure, rejected by A |
| drop | abo:B0857JPHNF | owner 2026-10-26: 3 other accepted `tabure` records exist (equivalence rule) |
| drop | renoda-sam3d:toaster-oven | CV2-05a7 D5: A-01 topology quarantine; separate task 05a7e |

Verified against r2: all 5 drops and the 13 SAM ids and 2 hobs are selected in r2; none of the 5 adds is selected
in r2 (the 3 tablo ids and the hood are in `policy.excluded`, which `createSelectionRevision3` clears for them);
`B0754K96NT` is in neither list. The 12 SAM items and 2 hobs that CV2-05a5 §4 listed as drops **stay**: the
supplement made them accepted.

| source | r2 | +add | -drop | **r3 expectedCounts** |
|---|---|---|---|---|
| abo | 212 | 4 | 4 | **212** |
| renoda-fixture | 26 | 1 | 0 | **27** |
| renoda-sam3d | 29 | 0 | 1 | **28** |
| total | 267 | 5 | 5 | **267** |

Cross-checks (K9 closure rebuilt by the architect):
- Accepted 268 = selected 267 + `abo-B0857JPHNF` (accepted, owner-dropped). Per source accepted: abo 213, fixture
  27 (36 − 8 openings − `builtin-oven-60`), sam3d 28 (33 − 4 `owner_drop_visual_hold` − toaster-oven).
- A's selection before the supplement was 254 = 267 + 5 − 18, equal to its accepted count.
- Step S expects `adapter.selection.aOnly = ["abo:B0857JPHNF"]`, `bOnly = []`, `missingFromA = []`.
- Step P prints: `counts.aStatus.ok == 268`; accepted rows selected in r2 = 263 (267 minus the three
  non-accepted ABO and toaster-oven); accepted rows not in r2 = 5 (the adds); `abo:B0857JPHNF` is accepted and in r2.

The numbers hold only if the deviation check (1.3 item 4) finds no drops. If it does, the drops are added as
changes with the owner's C1 reason, the counts are recomputed, and the owner sees them (Q1).

### 1.3 Code changes (small, reviewed)

1. **Reviewed pins as values, not hard-wired literals (F1).** Pins are values, not hard-wired literals inside the
   logic. Add `A09_REVIEWED_PINS = Object.freeze({ selection: { sha256, base: { revision, sha256 }, expectedCounts: { abo: 212, 'renoda-fixture': 27, 'renoda-sam3d': 28 }, total: 267 }, categoryOverridesSha256, samEquivalentsSha256 })`
   exported next to its loaders (`selection-r3.ts` / `a09-inputs.ts`; `samEquivalentsSha256` =
   `bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2`). `loadPinnedSelectionRevision3(bytes, base, pin = A09_REVIEWED_PINS.selection)`
   and `runA09Mode(mode, cli, pins = A09_REVIEWED_PINS)` take the pin as a defaulted last parameter. `cli.ts` never
   passes it and no CLI flag can change it. Keep the count literals only as a tripwire: the sha already pins them
   transitively (the bytes contain `expectedCounts`), so `loadPinnedSelectionRevision3` is
   `loadSelectionRevision3(bytes, pin.sha256, base)` plus deep-equal on counts/total. Do not add a second source of
   truth for the change table.
2. **`a09-dry-run` (F1).** Remove the revision-2 branch: a selection whose `policy.revision` is not 3 fails
   `selection_revision_invalid`. `--base-selection`, `--category-overrides`, `--category-overrides-sha256`,
   `--equivalents`, `--equivalents-sha256` use `take(flag)` (not optional) and fail with `missing_cli_flag`; each sha
   must equal its pin (`--selection-sha256` must equal `pins.selection.sha256`). `a09-parse` and `a09-descriptors` are
   unchanged; `adaptA09Final` stays generic; the legacy `dry-run`/`emit-selection` modes are unchanged.
3. **Pure derivation in the package (F6).** New pure, unit-tested `deriveR3Overrides(report, r3Ids, basinRow)` in
   `packages/catalog-manifest` (new file, e.g. `r3-freeze.ts`, exported from `index.ts`) plus the deviation check of
   item 4. Rules of item 4 and 1.5 live here, tested with a synthetic report.
4. **`freeze-r3.ts` (F5, F6, F3).** New local-only thin fs wrapper `apps/worker/src/catalog/freeze-r3.ts` (run as
   `node --import tsx`; not imported by `cli.ts`, so not in the bundle). It reads the r2 base + sha, the committed
   change list and the pass-P `report.json`, writes `selection-r3.json` (`createSelectionRevision3`, `sourceArtifacts`
   copied unchanged from r2) and `category-overrides-r3.json` as `stableJson` bytes, and prints both sha256.
   - **It fails unless the report belongs to these inputs:** `report.adapter.manifestSha256`, `completedSha256` and
     `supplement.manifestSha256/completedSha256` equal the pinned literals; `report.adapter.selection.sha256` equals
     `sha256(stableJson(r2))`; `report.adapter.samEquivalentsSha256` equals the pin;
     `report.adapter.supplement.replaced` has the 15 ids; `unrecognisedReasons` is empty.
   - **Id handling (F3):** override rows use `row.sourceId`; selection changes use `row.source`/`row.modelId`; the
     script asserts `sourceId` equals the A convention for the source (`abo-` + modelId, `fixture-` + modelId, bare).
   - **Deviation drops:** `proposeDeviationDrops` only looks at rows with `selected == true` and uses the same
     selection for its equivalents test; in P that is revision 2 (the added hood is never evaluated and the
     equivalents set includes ids r3 drops). So the script evaluates it on the r3 id set (recompute `selected` from
     the r3 list, or evaluate `grossDeviation` for the 5 adds explicitly).
   - **Difference check:** P.`aOnly` must equal the 5 adds; every P.`bOnly` id must be a drop; every change that is
     not in P's difference set must be one of the explicitly listed owner-only changes (`abo:B0857JPHNF`, and
     `renoda-sam3d:toaster-oven` if A's supplement record is not selected). It prints both sets; any other
     difference stops the freeze.
   - `r3DeviationDrops` uses the adapter's own `assignEquivalents` and A's slug for the K1 rows. With the real P
     report it is vacuous (0 gross-deviant rows in all 285), so the **S fixed-point check
     `proposeDeviationDrops(S.adapter).drops == []` (2.4) stays mandatory**; it is the real closure test.
   - Records in the commit message and the validation doc: P report sha256, P bundle sha256 and `A09_RUN` (the
     overrides file derives from them and is otherwise unreproducible).
5. **Runbook text (F13).** `CV2-05a-ai-server-runbook.md` §6.5 prose: remove "optional" and "when `selection.json` is
   revision 3"; drop the `A09_OPTIONAL` `if test -f` branches so a missing mandatory file fails with an explicit STOP
   before the container starts (not `missing_cli_flag` after); add the cited-file source note (1.4); add `2>&1` to the
   6.2 `find` blocks (F10); document that §6.0 needs the two supplement variables for P and S and the order of 2.3
   (F9).
6. **Comments only (F14).** One comment line in each of `selection-policy.ts` and `fixture-policy.ts` pointing to
   `selection-r3.ts` as the A-09 authority; "26 selected" stays true for the 05a3 path only. No test churn.

### 1.4 Data files (committed under `packages/catalog-manifest/data/`, next to `category-roles.json`)

| file | content |
|---|---|
| `selection-r2.json` | the verified 267-record base, bytes unchanged |
| `selection-r2-sources/` | the three cited artifacts git does not hold in the cited version (F2): `category-roles.json` (digest `b7bfdd20…`, from `git show 6b15b65:packages/catalog-manifest/data/category-roles.json`), `fixture-sources.json` (`071f4d4d…`), `fixture-fixes.json` (`0b78d2bd…`); full digests are read from r2's `sourceArtifacts` |
| `selection-r3-changes.json` | the 10 changes above (reviewed source of truth) |
| `selection-r3.json` | `schemaVersion 1`, `revision` e.g. `r3-a09-final-plus-05a7`, `policy.revision 3`, base, `expectedCounts`, the 10 changes, `excluded` = r2's excluded minus the re-added ids |
| `category-overrides-r3.json` | K1 list, see 1.5 |

**K4 cited artifacts (F2).** The r2 selection cites 8 artifacts and r3 copies them unchanged with their recorded
digests: `abo-mapped`, `abo-families`, `seed-curated-abo`, `sam3d-sources` (under `docs/tasks/catalog/assets/`,
**untracked**) and `catalog.json` (= `seed/catalog.json`) match the repo; `category-roles.json` is cited at the old
version while the tracked file is newer (CV2-08a1 added `carriesItems`; mounts and defaults unchanged);
`fixture-sources.json` and `fixture-fixes.json` are scratch-only. The CLI loads each cited file from
`/data/<recorded path>` and fails `selection_artifact_mismatch` on a digest difference. Therefore staging puts the
**cited-version bytes** under `cited/` (the committed `selection-r2-sources/` files, `seed/catalog.json`, the
assets) and the **current** role table under `control/inputs/category-roles.json`. The untracked
`docs/tasks/catalog/assets/*` are owned by the main orchestrator window: the freeze commit either adds them or the
validation doc records their digests (orchestrator's choice, this spec touches neither). A frozen-data test asserts
each cited digest equals the committed or tracked file's sha256 (the assets only if committed). Expected
`inputPins.categoryRolesMatchesA == false` (A pinned the old table): informational, not a stop.

### 1.5 K1 category overrides (`CategoryOverridesSchema`, `winner` a|b)

Mechanical rule (F5), implemented in `deriveR3Overrides` and applied to the pass-P report, which has no override
file: one row per report row that carries the blocker `category_override_unreviewed` (`aLeaf && bSlug !== aSlug`,
which includes records where B has no mapping, the `category_missing_from_b` cases) **and** whose `source:modelId`
is in the r3 selection. `categorySlug = row.category.a`, `winner: 'a'` for every mechanical row (so all rows are
`a`; a `b` row would need an explicit review and none is expected). Reason template (the schema requires text; no
equivalent names or URLs, C14): ``A-09 reviewed category ${a}; B maps ${b ?? 'none'} (CV2-05a5 C6)``. One
hand-written row:

```json
{ "sourceId": "basin-countertop-rect", "categorySlug": "lavabo", "winner": "a",
  "reason": "owner/orchestrator 2026-10-26 D3 (CV2-05a7 §1): countertop basin; B maps lavabo-dolabi" }
```

Verified: B maps `basin-countertop-rect` to `lavabo-dolabi` (`sam3d-sources.json`), A's pre-A-04 metadata says
`lavabo`, and `category-roles.json` gives `lavabo` mounts `[surface]`, default `surface`, while `lavabo-dolabi` is
floor/wall. Do **not** assert the "31 + 3 + 1 = 35" count in code or tests: the 31 were counted over all 285
records, and the 42 `category_missing_from_b` records also block when selected. Unselected records get no row.
Pins: file sha256 = `A09_REVIEWED_PINS.categoryOverridesSha256` and shell `OVERRIDES_SHA256`; `revision` string
inside the file.

### 1.6 Tests

- Injected-pin tests (F1): the CLI and loader tests (`a09-cli.test.ts`, `a09.test.ts`) pass a synthetic pin and
  synthetic r3, overrides and equivalents; migrate the dry-run cases from `selection-r2.json` to a synthetic r3
  helper. New cases: revision-2 selection → `selection_revision_invalid`; r3 without `--base-selection` →
  `selection_base_missing`; each missing mandatory flag → `missing_cli_flag`; wrong selection / overrides /
  equivalents sha → pin errors; the pinned loader rejects changed counts/total with a matching-sha synthetic pin.
- One frozen-data test asserts the **real** `A09_REVIEWED_PINS` against the committed `selection-r3.json`,
  `category-overrides-r3.json` and `CV2-05a6-sam-equivalents.json`: shas, counts 212/27/28 = 267, exactly the ten
  `source:modelId` keys with their change kind, unique override ids, every `categorySlug` a leaf in
  `seed/catalog.json`/`category-roles.json`, the `basin-countertop-rect` row, `toaster-oven` not selected, and each
  cited digest (F2).
- `deriveR3Overrides` and the deviation/difference checks (F5/F6) with a synthetic report; id-convention
  assertions (F3).
- Existing hob (`ocak`/`surface`) and basin (K1 row) gate tests stay.
- Local checks: `pnpm --filter './packages/*' build`, `pnpm -r typecheck`, `pnpm -r test`,
  `eslint --max-warnings 0 packages apps`, and `prettier --check` on the four data files.

### 1.7 Review, commit and bundle (F12)

Architect review done; then implementation (Codex pane, or Claude agents when Codex is out of quota), independent
code and security review (pins, fail-closed paths), fixes, checks, local commit.
- **Stage explicit paths only** (`git add <list>`, never `-A` or `.`), so the other agent's `apps/web/src/editor`
  WIP and untracked recess files are not swept in. List: `packages/catalog-manifest/src/{selection-r3.ts,a09-inputs.ts,a09-adapter.ts,r3-freeze.ts,r3-freeze.test.ts,selection-policy.ts,fixture-policy.ts,index.ts,a09.test.ts}`,
  `packages/catalog-manifest/data/{selection-r2.json,selection-r2-sources/*,selection-r3-changes.json,selection-r3.json,category-overrides-r3.json}`,
  `apps/worker/src/catalog/{a09-cli.ts,a09-cli.test.ts,freeze-r3.ts}`,
  `docs/tasks/catalog/{CV2-05a-ai-server-runbook.md,CV2-05a5-review-fixes.md,CV2-05a7d-*.md}` (the validation record is `CV2-05a7d-validation.md`)
  (plus the assets only if the orchestrator decides so, 1.4).
- **Prettier:** new JSON must be prettier-stable; `freeze-r3.ts` writes `stableJson` bytes. Pin the sha of the
  committed bytes after the final `git add`, then re-verify with `git show HEAD:<path> | shasum -a 256`.
- **Bundle:** `git status --porcelain --untracked-files=no` stays non-empty while the other agent's WIP is
  uncommitted, which blocks runbook §3. Recommended: wait for that commit if near; otherwise build from a
  detached worktree of the 05a7d commit in scratch (`git worktree add --detach "$SCRATCH/cv2-05a7d-build" <commit>`,
  `pnpm install --frozen-lockfile --offline`, run the §3 block inside it with its own clean checks and `HEAD`
  recorded; no `git stash`). The bundle depends only on `apps/worker`, `packages/catalog-manifest` and `jobs`; if
  built later, record `git diff --stat <commit>..HEAD -- apps/worker packages` as empty. The orchestrator decides.
- Close K6 in `CV2-05a5-review-fixes.md` with a pointer to this spec.

## 2. Authoritative scan and dry-run (runbook §6.2–6.5)

### 2.1 Pins and inputs

| item | value |
|---|---|
| final-v1 manifest (`A09_MANIFEST_SHA256`) | `0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f` |
| final-v1 COMPLETED (`A09_COMPLETED_SHA256`) | `acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b` |
| supplement manifest / COMPLETED (`A09_SUPPLEMENT_MANIFEST_SHA256`, `A09_SUPPLEMENT_COMPLETED_SHA256`) | recorded only as `d9395105…6f` and `44848294…e6d9` (full values: 2.2 pre-step) |
| supplement expectations | `tools/catalog-cv2/cv2-05a7-base-expectations.json`, sha `67fe5ed4ead0395e795963f38a638310b1b5eb66bd5a3aaa3d13afa70eb974fc` (code literal `CV2_05A7_BASE_EXPECTATIONS_SHA256`); server copy `control-v1/cv2-05a7-base-expectations.json` |
| image (`INSPECT_IMAGE`) | `sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac` |
| bundle, step P | K9 bundle, commit `9244e347f23f33927e2c61ee398b10104d866e5c`, sha256 `97861069c2161d3884cd7c8baf2023c43bc19357a924f41aa1bee1e919a03828` (recomputed locally from `/tmp/cv2-05a-owner-build-Lsnsnt/…`; **record it durably in `CV2-05a7-validation.md` now**, `/tmp` is volatile). Lacks only the reason `cv2_05a7_g2_decision_missing`; require `unrecognisedReasons` empty in the P report |
| bundle, step S | new bundle from the 05a7d commit (1.7); `INSPECT_EXPECTED_SHA256` printed by the local build terminal, never read from the server |
| K8 equivalents (`EQUIVALENTS_SHA256`) | `bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2` (`CV2-05a6-sam-equivalents.json`) |
| K1 overrides (`OVERRIDES_SHA256`) | sha of `category-overrides-r3.json` (S only) |
| selection (`SELECTION_SHA256`) | P: r2 file sha `036484754440…779c2f`; S: `A09_REVIEWED_PINS.selection.sha256` |
| 6.5 inputs dir `a09-inputs-$A09_RUN` | `control/inputs/`: `abo-mapped.json`, `abo-families.json`, `sam3d-sources.json` (must equal A's pinned copies, else `a09_input_pin_mismatch`), the **current** `category-roles.json`, `catalog.json` (= `seed/catalog.json`), `selection.json`, `selection-r2.json` (S only), `category-overrides-r3.json` (S only), `CV2-05a6-sam-equivalents.json`; `cited/<recorded path>` per 1.4 (required in P too, K4 applies to r2); `inputs.sha256` listing exactly those files; list digest = `A09_INPUTS_LIST_SHA256`. The staging script runs from the main worktree (assets are untracked there) unless the assets are committed |

### 2.2 Step P, the proposal pass (before F)

- **Pre-step (F11).** On the server compute the digests of exactly `supplement-v1/final-manifest-v1.jsonl` and
  `supplement-v1/COMPLETED.json`; require prefix and suffix to equal the recorded truncated values (and size/mtime
  to match the build log under `~/catalog-inspect/run3/`). This is trust-on-first-use of files the run then
  verifies, not an independent pin; write the full values into `CV2-05a7-validation.md`, commit that, then copy the
  literals by hand into the shell for P and S.
- **Run:** 6.0, 6.1, 6.2, 6.3, then 6.5 **without** `--facts-*` and without 6.4 (the report fields needed here —
  `category`, `blockers`, `grossDeviation`, `referenceDeviation` — come from A's records, B's pinned inputs and the
  equivalents file; `--facts-*` are optional in the CLI; 6.3 is needed because `verifyA09Final` always re-hashes).
  In 6.5: `selection.json` = revision-2 file, no `selection-r2.json`, no `--base-selection`, no K1 file,
  `--equivalents` present. **Expected exit 2** (`facts_missing` and `category_override_unreviewed` blockers); a
  thrown structural code (exit 1) is a stop.
- P saves the ABO inspection (24 h limit) and is the first execution of 6.2, 6.3 and 6.5 on real data (only 6.1 has
  run); runbook defects found here are fixed before the bundle for S is built. 6.2 is run in P so S does not meet a
  `fal*`/`.env*` name hit first (2.4).
- The orchestrator reads back (owner scp, sha256 verified) the summary lines, `dry-run/report.json` and
  `a09-verification.json`, and runs `freeze-r3.ts` in F. P is not authoritative; its outputs are never cited as
  acceptance.

### 2.3 Step S, the authoritative pass (after F)

All blocks are the existing runbook blocks (each a `( a09_guard || exit 1; … )` subshell inside the
`catalog-inspect` tmux session; the orchestrator sends literal text and Enter separately and captures output).
Fill literals by hand, one block at a time. **Order (F9, same for P):**

0. Bundle scp + variables only: `INSPECT_IMAGE`, `INSPECT_BUNDLE_NAME`, `INSPECT_EXPECTED_SHA256`, the four `A09_*`
   pins of 2.1, `SELECTION_SHA256`, `OVERRIDES_SHA256`, `EQUIVALENTS_SHA256`. `a09_guard` re-checks image id, bundle
   sha, final-v1 and supplement files and builds `A09_SUPP`:
   `--supplement a09/catalog/cv2-05a7-20261026/supplement-v1 --supplement-manifest-sha256 … --supplement-completed-sha256 … --supplement-expectations a09/catalog/cv2-05a7-20261026/control-v1/cv2-05a7-base-expectations.json`.
1. **6.1 `a09-parse`** (only `final-v1`, `supplement-v1` and the expectations file mounted, read-only); it creates
   `A09_RUN`; set `A09_RUN` in the shell.
2. Then `mkdir -m 700 ~/catalog-inspect/a09-inputs-$A09_RUN`, owner scp of the inputs, set `A09_INPUTS_LIST_SHA256`
   from the locally printed value.
3. **6.2 pre-checks.**
4. **6.3 `a09-descriptors`** with `"${A09_PINS[@]}" "${A09_SUPP[@]}" "${A09_ALIASES[@]}" --out-dir /work` (aliases
   `catalog|abo|fixtures|sam`, fixed readonly mounts under `/data/a09/*`).
5. **6.4 `inspect`** for `fixtures`, `sam3d`, `abo` (read-only mounts, facts directory the only writable mount).
6. **6.5 `a09-dry-run`**, arguments after `--root /data`:

```
--final a09/catalog/a09-20261026/final-v1 "${A09_PINS[@]}" "${A09_SUPP[@]}" "${A09_ALIASES[@]}"
--mapped control/inputs/abo-mapped.json --families control/inputs/abo-families.json
--sam control/inputs/sam3d-sources.json --roles control/inputs/category-roles.json
--categories control/inputs/catalog.json
--selection control/inputs/selection.json --selection-sha256 "$SELECTION_SHA256"
--base-selection control/inputs/selection-r2.json
--category-overrides control/inputs/category-overrides-r3.json --category-overrides-sha256 "$OVERRIDES_SHA256"
--equivalents control/inputs/CV2-05a6-sam-equivalents.json --equivalents-sha256 "$EQUIVALENTS_SHA256"
--facts-abo control/facts/facts-a09-abo.json --facts-fixtures control/facts/facts-a09-fixtures.json
--facts-sam control/facts/facts-a09-sam3d.json --revision "a09-$A09_RUN"
--manifest-out /work/manifests.json --report-out /work/report.json --registry-out /work/registry.json
```

The container keeps the runbook flags: `--network none --pull never --read-only --init --cap-drop ALL
--security-opt no-new-privileges --memory 1g --memory-swap 1g --cpus 2 --pids-limit 64`, `-u uid:gid`, every
control input, facts, asset and cited file `readonly`, one fresh `mkdir -m 700` directory as the only writable
mount, `timeout`. Do not relax a flag or mount to force a pass. The runbook text change (1.3 item 5) makes the
overrides, equivalents and base selection mandatory, matching the CLI.

### 2.4 Expected outputs and pass/stop (F10)

| step | pass | stop |
|---|---|---|
| 6.1 | exit 0; records 285; sources abo 216 / renoda-fixture 36 / renoda-sam3d 33; statuses accepted 268 / quarantined 13 / rejected 4; `supplement.replaced` = the 15 ids, supplement statuses accepted 14 / quarantined 1; `inputPins` 5079; `references` 4799; sha256 of `a09-parse.log` recorded | any code (`a09_*pin_mismatch`, `a09_unbound_file`, `cv2_05a7_*`, `conflicting_hash_pin`) or a differing number |
| 6.2 | no output on stdout **and** stderr (permission errors count) and exit 0 of each `find` | any output: report the names only; do not delete or rename (the scan covers all of `~/catalog-assets`, now with the run1/run2-superseded trees and the 05a7 incoming drop; `-name 'fal*'`/`.env*` can hit receipts named `fal-…`); the owner decides |
| 6.3 | exit 0; `failedReferences` 0; `references` 4799; merged `sources`/`statuses` 216/36/33 and 268/13/4; `supplement.replaced`; the three `a09-*-descriptors.jsonl` exist (`ls`) | exit 2 (list in `a09-verification.json`) or other |
| 6.4 | each source exit 0 or 2; the three `facts-a09-*.json` exist before 6.5. Per-record inspection errors are not checkable here; 6.5 enforces them (`inspection_*` blockers) | exit other than 0/2; a missing facts file |
| 6.5 | exit 0; `seedAdmissible: true`; `gate.seedBlockers == []`; `gate.selectedCount == 267`; `admitted >= 267`; `adapter.selection.missingFromA == []` and no gate result with reason `selected_record_missing`; `aOnly == ["abo:B0857JPHNF"]`, `bOnly == []`; per-source selected counts computed from `adapter.records` with `selected` = 212/27/28 (not a report field) | exit 2 or any `*_pin_mismatch`, `selection_*`, `category_override_*`, `facts_descriptor_mismatch`, `a09_input_pin_mismatch`, `equivalent_unknown_model` |

Additional report checks (read after scp, hashes recorded):
- `adapter.selection.policyRevision` 3; record `adapter.selection.sha256` and the printed `selectionSha256`
  (equal when the file is `stableJson`).
- Fixed-point check (F5): `proposeDeviationDrops(S.adapter)` returns `drops: []`; print `kept`.
- `adapter.supplement.replaced` has the 15 ids; `adapter.categoryOverrides.sha256` and
  `adapter.samEquivalentsSha256` equal the pins; `unrecognisedReasons` empty; no record carries
  `category_override_unreviewed`; `inputPins.categoryRolesMatchesA == false` is expected and informational.
  After the owner-approved 2026-10-27 role widening, the current input explicitly includes floor
  `yatak-basligi` and wall `ayakkabilik-portmanto`; false stays expected. Rebuild/stage the current
  role input and its checksum list for a new S run. Do not repin A's historical role artifact or the
  frozen r2/r3 selection/overrides; the six prior role mismatches must disappear in the new report.
- The 14 accepted supplement records are selected and admitted; `basin-countertop-rect` category `lavabo` mount
  `surface`; both hobs `ocak`/`surface`; `split-ac-indoor` and `water-heater-instant-3l` on wall; `toaster-oven`
  quarantined and not selected. No `referenceDimensions.equivalentProduct` comes from A (C1); equivalent names and
  URLs stay internal (C14).
- `mobileDerivationPending` counts every manifest record whose mobile derivative is deferred to the worker, selected or
  not (`gate.ts`), so it is the same in P and S: expect exactly **3**, the accepted records `renoda-sam3d:basin-pedestal`,
  `renoda-sam3d:coffee-machine-espresso` and `renoda-sam3d:toilet-close-coupled` (information `mobile_worker_derivation`,
  reason `MOBILE_DERIVATIVE_FAILED`), all three selected in r3 (identified from the pass-P report). Earlier text expecting
  1 (`toilet-close-coupled` only) was stale. Any other number or id, or a `NOT_PRODUCED` reason, blocks. The
  `mobile_not_produced` blockers of P (`B0754KHKCX`, `B07WBYQQ8F`, `toaster-oven`, plus unselected rows) are quarantined
  non-selected or dropped records and are not part of this count.
- Informational only: `selection_difference`, `reference_deviation*`, `category_precedence`, `source_fact_difference`.

If a selected record is blocked or a count differs, the frozen files are **not edited in place**: report the
cause, fix upstream or by a new committed revision (new pins, new review), and rerun S with a new `A09_RUN`.

### 2.5 What the orchestrator reads back and records

Printed summary lines and exit codes of each block; via owner scp, sha256-verified: `a09-parse.log`,
`a09-descriptors.log`, `a09-verification.json`, `inspect-*.log`, `a09-dry-run.log`, `dry-run/report.json`. Bulk
outputs (`facts-*`, `manifests.json`, `registry.json`) stay on the server unless a check needs them; their sha256
is recorded. Record in `docs/tasks/catalog/CV2-05a7d-validation.md`: commit, bundle sha, image id, every pin,
`A09_RUN`, exit codes, the table of 2.4 with actual values and the report digests. Report to the owner in Turkish
with the evidence; never claim a pass without the printed lines.

## 3. After this part (05b–05e, outline only)

Split per `CV2-05-seed-import.md` §6; each part gets its own spec, architect and reviewers. This spec grants none
of them.
- **05b** provenance/identity and isolated apply: schema/source registry, stable ids, create-only conflict/no-op,
  local dry-run/apply on `keyif_catalog_e2e` (Redis 6, bucket `keyif-catalog`) with synthetic or identity-only data
  until 05c closes. Input: `manifests.json` + `report.json` of step S.
- **05c** variant assets and consumers (same-parent associations, version/current contract, scene/mobile
  consumers). Prerequisite for any real family or variant apply.
- **05d** seed gate and rollout: strict preflight before the first seed write that requires the pinned r3
  selection and an admissible report (267 selected), measured sizes, licence register, worker mobile derivation only
  where the manifest declares it; the legacy seed stays explicitly legacy until readiness.
- **05e** importer CLI and operator plan (plan/apply/checkpoint/resume/conflict reports, immutable upload intent)
  for the full ~7,500 live catalogue, and the R2 upload and live DB write.

Boundaries: live R2 and DB writes are owner-approved (2026-10-27) but go **only** through `main` +
`infra/deploy.sh origin/main`, after a manual backup, with the exact upload/apply commands, target identity,
affected counts and restore plan prepared and reviewed first. Push/PR timing is confirmed with the owner when that
step is reached; no push, PR, deploy, R2 or live write is part of 05a7d. Never touch `keyif_mobile*`,
`keyif_editor` or the M7/M8 servers.

## 4. Risks and owner questions

- **R1.** P adds a read-only server pass so the frozen files come from real report data instead of a hand-typed K1
  list; it is cheaper than a full pass (no 6.4) and is the first real run of 6.2, 6.3 and 6.5.
- **R2.** The r2 base lives only in scratch until copied into git (1.1, 1.4).
- **R3.** The bundle build needs a clean tracked tree or a detached worktree (1.7).
- **R4.** A 6.2 hit needs an owner decision, not a cleanup (2.4).
- **R5.** The K9 arithmetic closes (architect-verified); P re-verifies it from the report before anything freezes.

Owner questions (minimal, per the working agreement; already-decided items are not re-asked):
- **FYI, no question (F15):** "Seçim r3 = 267 (abo 212, fixture 27, sam3d 28). r2'ye göre 5 ekleme (3 tablo,
  B0754K96NT, island hood) ve 5 çıkarma (B0754KHKCX, B07B4Z9BS4, B07WBYQQ8F, B0857JPHNF, toaster-oven). Hepsi daha
  önce onayladığın kararlar; ek bir çıkarma çıkmazsa soru yok."
- **Q1 (conditional):** ask only if the deviation check finds a non-empty drop list or a number differs.
- **Q2 (moved to 05a7e, not blocking):** see §5.
- **Q3 (later):** push/PR timing for 05b–05e.

## 5. CV2-05a7e — toaster-oven repair (separate small task, outline)

State: quarantined (A-01 `topology_quarantine`, run 3); the supplement record has `final_a01_missing`,
`scale_basis_missing`; selection r3 excludes it (D5). The approved scale is 1.1599 (Arçelik MF 30 QBB AF, final
539×375×336 mm, CV2-05a6).
1. Read the `a01-pre` receipt in `~/catalog-assets/cv2-05a7-20261026/a01-pre-v1/` and name the exact topology
   failure (read-only, no frame or `renoda-veri` access).
2. Options: (a) free local, containerised, hash-pinned mesh repair of the staged model (weld/non-manifold fix, same
   uniform scale, preservation checks), (b) one paid `fal-ai/sam-3/3d-objects` regeneration (price per call stated
   before asking; no fal call without the owner's answer), (c) leave it out.
3. Re-entry needs a merge decision: `mergeA09Supplement` requires exactly the 15 allowlisted ids, so either a full
   supplement-v2 (re-ledger at G2) or an adapter change to allow a second one-id supplement. Choose in the 05a7e spec.
4. If accepted later, it joins through an explicit new selection revision (`add`, own pins), never by editing r3; it
   is not part of the 267 imported first.

## 6. Architect findings → spec section

| finding | summary | spec section |
|---|---|---|
| F1 | injection seam: `A09_REVIEWED_PINS` defaulted parameter, mandatory flags, tests with synthetic pins | 1.3 items 1–2, 1.6 |
| F2 | K4 cited artifacts: committed cited-version bytes, current role table separate, frozen-data test | 1.4, 1.6, 2.1, 2.4 |
| F3 | id-convention table; `abo:B0857JPHNF` in `aOnly`; id assertions in `freeze-r3.ts` | 1.1, 1.2, 1.3 item 4, 2.4 |
| F4 | 10 changes (5 add, 5 drop; 8 table rows), asserted by test | 1.2, 1.4, 1.6 |
| F5 | exact derivation rules: K1 rows by blocker, deviation on the r3 set, difference check, P numbers, fixed point in S | 1.2, 1.3 item 4, 1.5, 2.4 |
| F6 | report-belongs-to-inputs checks, pure `deriveR3Overrides`, provenance recorded | 1.3 items 3–4 |
| F7 | wording: `builtin-oven-60`, "derived from recorded reason counts" | 1.2 |
| F8 | P cut to 6.0–6.3 + 6.5 without facts, first real run of 6.2/6.3/6.5 | 0, 2.2 |
| F9 | S/P order: variables, 6.1, then inputs dir, then 6.2–6.5 | 2.1, 2.3 |
| F10 | corrected pass/stop table (6.2 stderr, 6.3, 6.4, 6.5 precision) | 1.3 item 5, 2.4 |
| F11 | full digests, trust model, K9 bundle digest, local `INSPECT_EXPECTED_SHA256` | 2.1, 2.2 |
| F12 | explicit `git add` paths, detached-worktree bundle build, prettier stability | 1.7 |
| F13 | runbook text edits listed as a code item | 1.3 item 5 |
| F14 | r2 under `packages/catalog-manifest/data/`, comment lines, all rows `a`, digests recorded | 1.3 item 6, 1.4, 1.5, 2.4 |
| F15 | Q1 → FYI/conditional, Q2 → 05a7e, Q3 later | 4, 5 |

## Orchestrator decisions (2026-10-27)

- `docs/tasks/catalog/assets/*` and `CV2-03-assets-handoff.md` are A's untracked files; they are never
  committed or modified (standing owner rule). §1.4 takes the "record digests only" option: their SHA-256
  values are written into the freeze record and checked by the staging step.
- The r2 base is copied into `packages/catalog-manifest/data/` by the freeze implementation (sha
  `036484754440a8826fe5ac442d4b50b7e6a0d5481b6bc2f057f012bbae779c2f` verified before copy).
- The inspector bundle is built from a detached scratch worktree at the freeze commit
  (`pnpm install --frozen-lockfile --offline`), so the 09b1 WIP in the main worktree never enters it.
