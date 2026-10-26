
## 05a7b — B adapter for the CV2-05a7 supplement (Claude implementation agent, 2026-10-27)

Implements §7 "B adapter changes" of `CV2-05a7-sam-hob-completion.md`, together with C1, C4, the C5 K1 row and
the C9 vocabulary. Not committed. `tools/` was only read (the expectations file); Codex's 05a7a work there was not
touched. No server, DB or network access.

**Code**
- `packages/catalog-manifest/src/a09-supplement.ts` (new):
  - `CV2_05A7_BASE_EXPECTATIONS_SHA256` = `67fe5ed4…74fc`, the committed
    `tools/catalog-cv2/cv2-05a7-base-expectations.json`.
  - `CV2_05A7_IDS`: the 15 allowlisted ids.
  - `mergeA09Supplement(base, supplement, expectationsBytes)` checks, in order:
    - the expectations pin (`cv2_05a7_expectations_pin_mismatch`) and the strict expectations schema;
    - that the expectation keys and the supplement id set both equal the 15 ids (`cv2_05a7_expectations_invalid`,
      `cv2_05a7_supplement_ids_invalid`);
    - that each base record matches its expectation exactly: status, reasons, and sorted flag codes
      (`cv2_05a7_base_expectation_mismatch`);
    - that source and model id are the same (`cv2_05a7_identity_mismatch`).

    It then replaces the 15 base records by `sourceId`, whatever their status. Other checks on the merged view:
    - record references across both bundles: one path with two digests gives `conflicting_hash_pin`;
    - INPUTS pins are unioned by path, and one path with two digests gives `conflicting_hash_pin`;
    - the nominal-export maps must be disjoint (`cv2_05a7_nominal_conflict`).
  - `parseA09Bundles(bundle, supplement?)` runs `parseA09Final` on each bundle on its own, then merges.
  - `supplementArtifacts(info)` produces the `supplement:<file>` and `supplement:COMPLETED.json` artifacts.
- `a09-adapter.ts`:
  - `ctx.supplement` (`{bundle, expectations}`).
  - The manifests carry `supplement:<file>` artifacts next to `output:<file>`.
  - New `report.supplement {manifestSha256, completedSha256, replaced[], statuses}`.
  - `equivalent_unknown_model` and the facts identities are checked against the merged records.
  - `cv2_05a7_scale_lineage_broken` is added to `A09_EVIDENCE_REASONS` (C9). No other new record-level reason
    code is named in the spec.
  - The new modification kinds pass through as provenance.
- A's record schema is unchanged (C1): a supplement record carrying `referenceDimensions.equivalentProduct`
  fails with `a09_record_invalid`.
- Worker:
  - `a09-io.ts`: `readBundleDir` is shared by both bundles, and each bundle may hold only its seven bound
    files. `parseA09FinalDir` reads both bundles plus the expectations file (≤ 1 MiB) and refuses
    overlapping directories (`a09_supplement_dir_overlap`). References into either final directory are
    refused (`a09_ref_in_final_dir`). `a09-verification.json` gains `supplement`.
  - `a09-cli.ts`: `a09-parse`, `a09-descriptors` and `a09-dry-run` take `--supplement DIR`,
    `--supplement-manifest-sha256`, `--supplement-completed-sha256` and `--supplement-expectations PATH`.
    They come as a set: `--supplement` requires the other three.
    - The expectations path was not named in the brief. It is needed because the CLI runs from the bundle,
      not from the repo; the file's digest must equal the literal constant.
    - Aliases are also validated against the supplement directory.
    - `a09-parse` prints counts for the merged view plus `supplement`.

**Synthetic fixtures (test-only)**
- `fixtureRecord(modelId, {categorySlug, mount, dims})` is now parametrised.
- `SAM_SOURCES` gains the 12 other CV2-05a7 SAM items with B's categories.
- The synthetic fixture manifests list the two hobs (kind `hob`).
- New helpers: `baseExpectedRecord`, `supplementRecords`, `supplementScenario`, and `EXPECTATIONS_BYTES`,
  which is the committed file read only.

**Tests** (`a09.test.ts` "CV2-05a7b supplement merge"; `a09-cli.test.ts` "CV2-05a7b supplement through the CLI")
- The 15 ids are replaced, the report carries the supplement, `supplement:*` artifacts are present, and
  `cv2_05a7_scale_lineage_broken` maps to `unknown` with no unrecognised codes.
- The hob (`ocak`, `surface`) and `basin-countertop-rect` (`lavabo`, `surface`, K1 row `winner: 'a'`) are
  admitted by the gate. Without the K1 row the basin gets `category_override_unreviewed`.
- Each of these fails closed:
  - an expectation mismatch;
  - a missing id;
  - an extra id;
  - a wrong expectations pin.
- The supplement COMPLETED pin and tampering fail; an output-root artifact bound to the base bundle's export
  fails with `hash_mismatch`.
- A nominal conflict gives `cv2_05a7_nominal_conflict`; a cross-bundle pin conflict gives
  `conflicting_hash_pin`.
- `equivalentProduct` in a supplement record fails to parse. The committed CV2-05a6 equivalents fail on the
  base view alone (`equivalent_unknown_model`) and load on the merged view.
- A rerun is byte-identical.
- CLI:
  - `a09-parse`, `a09-descriptors` and `a09-dry-run` work with a supplement; the dry-run report shows the
    supplement, and the hob and basin pass the gate.
  - A wrong supplement COMPLETED pin, a partial flag set (`missing_cli_flag`), overlapping directories and
    supplement tampering all fail.

**Runbook §6 (security re-check R5–R7)**
- 6.0 is now a `a09_guard` function, pasted once per shell. Every block is a `( a09_guard || exit 1; … )`
  subshell, so a STOP never closes the tmux shell.
- R7: `INSPECT_IMAGE` must match `^sha256:[0-9a-f]{64}$` and resolve to itself through
  `docker image inspect -f '{{.Id}}'`.
- R5: 6.3, 6.4 and 6.5 start with the `A09_RUN`/`A09_OUT` check.
- R6, in 6.5:
  - no symlink under the inputs directory (`find … -type l -print -quit`);
  - `test ! -L` on each cited file;
  - `inputs.sha256` must list exactly the files present;
  - `sha256sum --strict -c`;
  - `selection.json` is checked against `SELECTION_SHA256` before python reads it.
- The supplement is optional throughout: set `A09_SUPPLEMENT_MANIFEST_SHA256` and `_COMPLETED_SHA256`. 6.1 then
  mounts `supplement-v1` and the expectations file read-only. All blocks pass `bash -n`.

**Checks (2026-10-27, local)**
- `pnpm --filter './packages/*' build`: pass.
- `pnpm -r typecheck`: pass.
- `pnpm -r test`: exit 0.
  - catalog-manifest 174, worker 172
  - api-client 13, scene-schema 16, scene-engine 330, api 279, web 325
  - mobile 473 across 40 suites
- `pnpm lint` (`eslint .`): **fails, only in Codex's untracked, in-progress
  `tools/catalog-cv2/fit-explicit-scale.mjs`** (12 `no-undef` errors for `process`/`console`; 05a7a, not
  touched here). `eslint --max-warnings 0 packages apps` and `eslint . --ignore-pattern 'tools/catalog-cv2/**'`
  both pass.

### 05a7b review follow-ups (Claude implementation agent, 2026-10-27)

Code review ACCEPT and security review SAFE, with three Low items, all applied:
1. `a09-descriptors` now prints counts of the merged records (records, sources, statuses) plus
   `parsed.supplement`, as `a09-parse` does. It no longer prints the base SUMMARY counts. A CLI test asserts
   19 records and the supplement statuses.
2. The expectation-mismatch test is split into three cases: reasons only, flags only, and status only.
   A's own schema ties a rejected status to reasons, so the status-only case edits the parsed base record
   directly. Ids are tested in a separate "unknown, extra or missing" test.
3. `mergeA09Supplement` requires base INPUTS to hold exactly one `input_pack` artifact. The supplement INPUTS
   must contain it with the same path and digest; otherwise it fails with `cv2_05a7_input_pack_mismatch`.
   Tests cover a missing pack, a different path and a different digest. The synthetic INPUTS now include an
   `input_pack` pin.

### Contract for the 05a7a supplement builder (what B's parser and merge require)

- `SUMMARY.declaredRoots` is exactly `abo`, `catalog`, `fixtures`, `output`, `sam`.
- No record reference resolves under `final-v1/` or under the supplement's own output directory
  (`a09_ref_in_final_dir`).
- Singleton inputs are re-pinned at the same path, kind and digest as in final-v1, `input_pack` included
  (`cv2_05a7_input_pack_mismatch`). A path pinned with two digests across the bundles gives
  `conflicting_hash_pin`. Each record `sourceArtifacts` entry matches the supplement's own INPUTS on root,
  path, digest and kind; the only exception is the `approved_nominal` re-citation of the record's own final
  A-01 receipt.
- Every fixture record cites the `fixtures_base`, `fixtures_fix` and `fixtures_fix2` pins, each pinned exactly
  once in INPUTS.
- The bundle has exactly the 15 ids, with A's six file names plus `COMPLETED.json` and nothing unbound.
  Records are sorted by `sourceId`.
- The scale exports cite only the supplement's own records and do not overlap final-v1's.
- No `referenceDimensions.equivalentProduct` in any record.

Checks after the follow-ups (2026-10-27, local):
- `pnpm --filter './packages/*' build`: pass.
- `pnpm -r typecheck`: pass.
- `eslint --max-warnings 0 packages apps`: pass.
- `pnpm -r test`: exit 0.
  - catalog-manifest 176, worker 172
  - api-client 13, scene-schema 16, scene-engine 330, api 279, web 325
  - mobile 473 across 40 suites
