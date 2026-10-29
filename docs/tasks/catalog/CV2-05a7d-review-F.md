# CV2-05a7d step F, independent code and data review (2026-10-27)

Reviewer did not write the change. Scope: the uncommitted step F files (data, `r3-freeze.ts`, `selection-r3.ts`, adapter type
change, CLI, `freeze-r3.ts`, tests, runbook 6.2/6.5, K6 note, validation Step F). Read-only except this document: nothing
edited, committed, no server, database or network. `apps/web` untouched. The only files I created are under the session
scratchpad (`repro.py`, `freeze-out1/2`, `rev-bundle/`).

## Verdict: ACCEPT WITH FIXES

No blocker. The frozen data reproduces exactly, the pins equal the real file shas, the pin checks cannot be bypassed from the
CLI, the derivation code is pure and deterministic, and the inspector bundle builds without any freeze code. The findings below
are one runbook defect that would silently weaken a stop criterion (R1), one latent logic gap in the deviation check (R2), a
wrong digest and a stale expectation in the docs (R3, R4), and test hardening (R5, R6, R7). None changes a pinned byte, except
that R3 touches the validation doc only. All should be fixed before the commit; none needs a new revision.

## Verification evidence

1. **Freeze reproduced independently** (own script `scratchpad/repro.py`, plain Python, no repo code):
   r2 (267) + the 10 changes from `selection-r3-changes.json` gives 267 ids = abo 212 / renoda-fixture 27 / renoda-sam3d 28,
   and the id set equals `selection-r3.json` (267 records, `policy.expectedCounts` 212/27/28). Every drop is in r2, no add is.
   `policy.excluded` 14 to 10 (removed exactly `B073P1RDKL`, `B075HXBCKQ`, `B075YLTF7Q`, `range-hood-island-steel-900`).
   `sourceArtifacts` equal r2's 8 entries, digests unchanged. Re-running `freeze-r3.ts` twice into scratch on the P report
   (sha256 `fbb2d03c...dd1e`, verified) gave byte-identical files that are also byte-identical to the committed
   `selection-r3.json` / `category-overrides-r3.json`.
   **K1 rows re-derived from the P report** (rows with blocker `category_override_unreviewed` whose `source:modelId` is in r3):
   30 rows, equal set to the 30 override ids, every row `winner: 'a'`, `categorySlug == category.a`, reason equal to the
   template for the 29 mechanical rows; all 30 are selected in r3 (27 in r2 + the 3 tablo adds, none unselected). No selected row
   carries any other blocker. `accepted` 268, no selected id is non-accepted, 0 gross-deviant rows in the whole report.
   `basin-countertop-rect`: report category.a `lavabo`, b `lavabo-dolabi`; override row `lavabo`/`a`.
   **Hand row justified.** `seed/catalog.json`: `lavabo` and `lavabo-dolabi` are both leaves (parent `banyo`, no children).
   `category-roles.json`: `lavabo` mounts `[surface]`, default `surface`, `carriesItems false`; `lavabo-dolabi` mounts
   `[floor, wall]`, default `floor`, `carriesItems true` (a vanity unit). So B's `lavabo-dolabi` is wrong for a countertop vessel
   basin and A's `lavabo` is right. Note the hand row is functionally identical to its mechanical twin (same slug, winner a); it
   only changes the reason text, which is acceptable as an audit record. All 30 `sourceId`s follow A's convention
   (`abo-` + modelId, bare SAM id; no fixture row is needed). All 19 distinct `categorySlug`s are leaves and have role rows
   (`tablo` and `ayna` are `object`/wall; the P `role_unsupported` on `B073P1RDKL` came from B's `perde`, an `opening`, and
   disappears when the override picks `tablo`).
2. **Pins match the files** (`shasum -a 256`): `selection-r3.json` `7e78ed6c...dc9fc`, `category-overrides-r3.json`
   `7729cfe7...2eba`, `CV2-05a6-sam-equivalents.json` `bdc60dc9...63c2`, `selection-r2.json` `03648475...c2f`; all equal
   `A09_REVIEWED_PINS` / `R3_REPORT_PINS` and the validation table. The 4 A assets, `seed/catalog.json` and the three
   `selection-r2-sources/*` files equal the digests cited in r2 (`category-roles.json` also equals
   `git show 6b15b65:...`). All files in the validation table match their current bytes except `a09.test.ts` (R3).
   `prettier --check` on `packages/catalog-manifest/data` and the validation doc is clean.
3. **Loader and CLI pin checks.** `loadSelectionRevision3` (sha, revision 3, base revision + `sha256(stableJson(base))`,
   record set, counts) is wrapped by `loadPinnedSelectionRevision3` (base from pin, counts, total). `runA09Mode` requires all of
   `--base-selection`, `--category-overrides(-sha256)`, `--equivalents(-sha256)` (`take` without optional, so `missing_cli_flag`),
   compares each flag sha to `pins.*`, and loads overrides/equivalents against the *pin*, not the flag. `cli.ts:172` calls
   `runA09Mode(mode, {...})` with no third argument; `A09_REVIEWED_PINS` is imported only by `a09-cli.ts` and tests; no flag,
   env var or file can reach the `pins` parameter. A revision-2 file is rejected twice over: its sha is not the pin
   (`selection_pin_mismatch`, first), and even under a synthetic matching pin the loader throws `selection_revision_invalid`
   (tested). The bundle built from this tree embeds the pin literal and the three pin error codes.
4. **Purity, determinism, bundle.** `deriveR3Overrides`, `r3DeviationDrops`, `checkR3Difference`, `verifyR3ReportIdentity`
   have no I/O, clock, randomness or input mutation (`r3DeviationDrops` copies rows before assigning `equivalents`; outputs are
   sorted with `byteCompare`). `freeze-r3.ts` is imported by nothing. I built the inspector bundle into scratch with
   `build-catalog-inspector.mjs`: it succeeds (inputCount 128, 950,526 bytes) and contains no `freeze-r3`/`checkR3Difference`
   code (tree-shaken); `bundle-entry.ts` is unchanged.
5. **Runs.** `packages/catalog-manifest` vitest: 5 files, 195 tests passed. `apps/worker` vitest: 16 files, 177 passed.
   `pnpm lint` (`eslint . --max-warnings 0`): no output, exit 0.

## Findings

### R1 (Medium) runbook 6.2: "exit 0 of each `find`" cannot be observed
`docs/tasks/catalog/CV2-05a-ai-server-runbook.md` 6.2 block (lines ~741-754, the new `2>&1 | head -20` lines) and the new pass
sentence at line ~737.
**Scenario:** the pass definition now says "no output on stdout and stderr and exit 0 from every find", but the block pipes each
`find` into `head -20`; the subshell has no `pipefail`, and nothing prints an exit code. A `find` that fails to start or is
killed after printing nothing looks exactly like a clean scan; also an empty screen is the same whether the block ran or not.
`head -20` also truncates a long hit list.
**Fix:** capture each result, e.g. `out=$(find ... -print 2>&1); rc=$?; printf '%s rc=%s\n' "$src" "$rc"; printf '%s\n' "$out" | head -20`
(or `set -o pipefail` plus an explicit `echo 6.2-DONE`). Define pass as every `rc=0` and no other line. Keep the "names only" rule.

### R2 (Low) `r3DeviationDrops` groups equivalents by pre-override category slug and duplicates the adapter's rule
`packages/catalog-manifest/src/r3-freeze.ts` `r3DeviationDrops` (equivalents filter, `other.category.slug === row.category.slug`).
**Scenario:** the pass-P report has no K1 file, so for the 30 override rows `category.slug` is B's slug (`used: 'b'`), while in
step S it is A's slug. If a gross-deviant row existed in one of those categories, the equivalent set computed in F would differ
from S, so F could keep a record that S's fixed-point check would then want dropped (or vice versa). With the real data it is
vacuous (0 gross rows in all 285), so today's `deviationDrops 0` is correct, and the spec's S fixed-point check
(`proposeDeviationDrops(S.adapter).drops == []`) catches the case later. The filter also re-implements `a09-adapter.ts`
lines 881-891 by copy; the two can drift.
**Fix:** either extract the equivalence filter from `adaptA09Final` into one exported helper used by both, or have
`r3DeviationDrops` take the K1 override map and use `category.a` for overridden ids. At minimum add a comment that the result is
only meaningful because P has no gross rows, and keep the S fixed-point check mandatory in the validation record.

### R3 (Low) validation doc: wrong sha for `a09.test.ts`
`docs/tasks/catalog/CV2-05a7d-validation.md`, code table row `packages/catalog-manifest/src/a09.test.ts`.
**Scenario:** the recorded value `b3eab38b7f884fbbe5d2ac8b3c2e3b2f2b1a1e2a5a0e6e7b5c0e3a3cbd7a2c5` is not the file's digest (actual
`b3eab38b7f884dfc8a2c826d6a48eb1b135bdd30401d44aacced8a84aa721888`; the first 13 hex digits agree, the rest is invalid-looking). The
other 12 rows match exactly. A reader comparing digests will think the test file changed after the record.
**Fix:** replace with the real value (and recompute all rows again after R1-R7 edits, since the table is informational but is cited).

### R4 (Low) S expectation `mobileDerivationPending == 1` contradicts the P observation
Spec 2.4 ("expect 1 (`toilet-close-coupled`)") against `CV2-05a7d-validation.md` P table (`mobileDerivationPending 3`) and
`gate.ts:335` (counts every manifest record with a deferred derivation, independent of selection).
**Scenario:** the manifests are the same in P and S, so S will again report 3 (P's `mobile_not_produced` set is
`B0754KHKCX`, `B07WBYQQ8F`, `toaster-oven`, all r3 drops, which suggests the count may include non-selected records, or the 1 in the
spec is stale). A reviewer applying the spec literally would stop a correct S run, or wave through a wrong one.
**Fix:** reconcile before S: identify the 3 records behind P's value from `manifests.json` on the server (read-only), then
restate the S criterion as the exact expected number and ids in the validation doc and spec 2.4.

### R5 (Low) frozen-data test: A-asset digests are skipped silently on a clean checkout
`packages/catalog-manifest/src/r3-freeze.test.ts`, last test (`if (bytes) expect(sha256(bytes)...)`), and
`expect(r3.sourceArtifacts).toEqual(r2.sourceArtifacts)`.
**Assessment:** acceptable but weak. Everything else in that describe block reads only committed or already tracked files
(`selection-r2/r3`, overrides, `CV2-05a6-sam-equivalents.json`, `seed/catalog.json`, `selection-r2-sources/*`), so on a clean checkout
the shas, counts, ten changes, K1 rows and three of the four cited-digest checks do hard-pin the committed data. What is not pinned
on a clean checkout are the four A assets (`abo-mapped`, `abo-families`, `seed-curated-abo`, `sam3d-sources`): they are only
checked when the untracked files exist, and the comparison `r3.sourceArtifacts == r2.sourceArtifacts` compares two committed
files with each other. They are protected only transitively (r3's sha covers its `sourceArtifacts`, and the CLI re-verifies the
cited files at S time).
**Fix:** add literal expected digests for all 8 cited artifacts in the test (the values already recorded in
`CV2-05a7d-validation.md`) and assert `r3.sourceArtifacts` against those literals; keep the on-disk comparison for the assets
conditional but make the skip visible (`it.skipIf` per file, or a `console.info`) so a missing file is not a silent pass.

### R6 (Low) no test shows that `runCli` itself uses the production pins
`apps/worker/src/catalog/a09-cli.test.ts`: all dry-run tests go through the local `runDry` helper, which rebuilds `take`/`load`
and passes pins explicitly; the last assertion passes `A09_REVIEWED_PINS` explicitly, which is the same as the default but not the
same code path as `cli.ts`.
**Scenario:** a later edit to `cli.ts` that forwards an injected pin set (or reads one from an env var) would pass every test.
**Fix:** one test calling `runCli(await dryRunArgs(...))` with the synthetic fixture and expecting `selection_pin_mismatch`
(production pins reject synthetic inputs through the real entry point). Optionally a `grep`-style assertion that `cli.ts` contains a
single `runA09Mode(` call with two arguments.

### R7 (Low) the step F count/identity guards live in the untested wrapper
`apps/worker/src/catalog/freeze-r3.ts` (the 268 / 263 / 5 numbers, `r3_selected_not_accepted`, id-convention loop over all rows,
`r3_count_mismatch`) and its default `--out-dir` (the committed data directory).
**Scenario:** these checks are inline and have no test, although F6 asked that rules that can be wrong be unit-tested in the
package. Separately, with no `--out-dir` the script overwrites the pinned files in `packages/catalog-manifest/data/`; today it
reproduces identical bytes, but a future edit could silently rewrite a pinned file. The report rows are cast with `z.custom`, so a
malformed row fails with a TypeError rather than a named code (fails closed, but unhelpfully).
**Fix:** move the P-number and id-convention checks into `r3-freeze.ts` as one pure `verifyR3PNumbers(report, r2, r3)` with a
synthetic-report test; make `--out-dir` required, or refuse to overwrite an existing file whose bytes differ (print both shas).

### R8 (Nit) runbook wording and churn
- Runbook 6.5 says the shas "which the dry-run checks before reading anything else". In `runA09Mode` the final-v1 parse and
  verification (lines ~80-185) run before the flag-vs-pin comparison. Say "before reading any of the review inputs".
- The Step F commit also reformats the whole existing Step P table in the validation doc (column padding by prettier): harmless,
  but it makes the diff look like P results changed. I diffed the cell contents: no value changed.
- `freeze-r3.ts` is under `apps/worker/src` so `tsc` emits `dist/.../freeze-r3.js`, which runs `main()` on import. Nothing imports
  it today; an `excluded`-from-build path or an `if (import.meta.url === ...)` guard would remove the trap.
- `--reference-deviation-ratio` and `--retired-nominal` remain optional CLI flags that change the dry-run result (pre-existing). The
  ratio only moves the informational gross-deviation flags, so not a pin bypass, but it is worth pinning in a later part.

## Deviations 1-7

The numbered deviation list was not in the files I was given (the validation doc, the spec and the diff contain no list), so I
cannot map by your numbering. These are the deviations from the spec that I found by comparing the diff with spec 1.3-1.7 and the
F1-F15 review; please map them onto your list. All acceptable except where marked.

1. **Extra `R3_REPORT_PINS` besides `A09_REVIEWED_PINS`** (base sha and equivalents sha appear in both). Accept: they pin different
   things (the P report's inputs vs the S run); the test cross-asserts equality.
2. **`A09_REVIEWED_PINS` in `selection-r3.ts`, not `a09-inputs.ts`.** Accept: spec allowed either.
3. **Extra pure functions (`checkR3Difference`, `r3DeviationDrops`, `verifyR3ReportIdentity`) exported from the package index**
   (spec named only `deriveR3Overrides`). Accept: that is what F5/F6 asked for. They enter the bundle source graph but tree-shake out.
4. **Validation record is `CV2-05a7d-validation.md`, not `CV2-05a7-validation.md`** (spec 1.7 path list). Accept: consistent with the
   existing P section; update the spec list.
5. **Hand-written basin row duplicates its mechanical twin.** Accept (audit text only). See verification 1.
6. **Runbook required-file loop also lists `category-roles.json` and `catalog.json`; revision-2 rejection surfaces as
   `selection_pin_mismatch` through the real CLI** (spec: `selection_revision_invalid`). Accept: both fail closed, the stricter
   code order is safe and `selection_revision_invalid` is tested at loader level.
7. **Frozen-data test skips the A-asset digest check when the untracked files are absent.** Accept with fix R5.

## Runbook 6.5 edits against the CLI

Flags in the block: `--selection(-sha256)`, `--base-selection`, `--category-overrides(-sha256)`, `--equivalents(-sha256)`,
`--facts-abo/-fixtures/-sam`, `--revision`, `--manifest-out/--report-out/--registry-out`, `--final`, `--mapped`, `--families`,
`--sam`, `--roles`, `--categories` plus `A09_PINS/SUPP/ALIASES` all match the `take(...)` calls in `a09-cli.ts` (required ones are
now unconditional in both). The `A09_OPTIONAL` branches are gone; missing mandatory files STOP before the container starts;
selection, overrides and equivalents bytes are re-checked against the shell variables. The file list in the prose (incl. cited
bytes from `selection-r2-sources/` and the current role table only under `control/inputs`) matches r2's `sourceArtifacts` paths
(bare basenames). Only R1 and the R8 wording item need correction.

## Next steps

Fix R1-R7 (R2 and R4 need a short decision from the orchestrator), re-run both vitest suites and `pnpm lint`, refresh the
validation shas (R3), then stage explicit paths and commit. The pins do not change.
