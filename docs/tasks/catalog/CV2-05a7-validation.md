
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


## 05a7a implementation and synthetic verification — Codex, 2026-10-27

Authorship: this section and the following six new tool/test files are Codex implementation work,
under Claude orchestration. The existing 05a7b evidence above is retained unchanged. This is a local
implementation handoff for independent review; no independent acceptance review is claimed here.

### Delivered scope

- `tools/catalog-cv2/fit-explicit-scale.mjs`: explicit approved uniform scale at source origin, pinned
  A helpers and worker module, source/staged basis selection, raw-content and attachment-side gates,
  maximum 2 mm final-dimension error, exclusive receipts and published-byte hashes. Percentage
  residual is informational, including the TV case.
- `tools/catalog-cv2/run-cv2-05a7.py`: discovery/preflight pins, isolated container command construction,
  sequential stage summaries, input rehashing and watchdogs, hash-bound contract drafts, explicit
  approval with only allowed JSON token values changed, A contract validation, and owner ledger
  binding to final primary/render/room evidence. Holds remain quarantined.
- `tools/catalog-cv2/build-cv2-05a7-supplement.py`: subclass of the SHA-pinned, unchanged A builder;
  retains its original 285-universe/267-selection checks, restricts completion output to the 15 ids,
  preserves fixture parameters, authenticates scale lineage, derives mobile reason and warning
  together, requires visual acceptance, and emits no `equivalentProduct`.
- `tools/catalog-cv2/cv2-05a7-tools.sha256`: concrete upload pins for the three implementation tools,
  original A tools/runtime, adapter/equivalents and immutable expectations. The renderer row is
  deliberately pending separate 05a7a2 implementation and review; the room stage refuses an unlisted
  renderer.
- `tools/catalog-cv2/test_explicit_scale.mjs` and `test_cv2_05a7.py`: synthetic GLB tests and the
  285/267 golden comparison against A's original builder, plus tamper, approval and ledger cases.

A's constructor eagerly parses every input as JSON. To accept the owner Markdown document without
changing A, the subclass first calls the original constructor with the original A inputs, then verifies
its own additions and reads the owner document as a raw artifact. The original `input_pack` pin is
preserved through `cv2_05a7_base_input_pack`; the supplement pack has its own
`cv2_05a7_input_pack` kind. Artifact re-citations preserve their existing kinds, and the golden test
checks record sourceArtifacts against supplement INPUTS.

### Exact local checks

All commands ran in `/Users/ulasctmac/projects/keyif-catalog-v2`:

```sh
KEYIF_A_TOOLS=/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets node --test tools/catalog-cv2/test_explicit_scale.mjs
KEYIF_A_TOOLS=/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets python3 -I -B tools/catalog-cv2/test_cv2_05a7.py
pnpm lint
git diff --check
```

- Node: **7 tests passed, 0 failed**, exit 0. Covers all 13 scales, TV residual, unsupported/tampered
  content, 2 mm identity, toaster source basis, wall attachment and exclusive/hash-bound output.
- Python: **13 tests passed**, `Ran 13 tests in 0.409s`, `OK`, exit 0. Covers the unchanged A-builder
  golden universe, output files/artifacts and counts, mobile reason/flag combinations, semantic scale
  lineage tampering with re-bound upstream receipts, missing visual acceptance, original pack pins,
  stage outcomes, fake container timeout/rehash behavior, token-preserving approvals against A's real
  pure `contractReason`, owner ledger evidence and upload Git-blob/hash proof.
- `pnpm lint`: **exit 0**, `eslint . --max-warnings 0`. This supersedes the historical in-progress
  05a7a `no-undef` lint result recorded in the 05a7b section above.
- `git diff --check`: **exit 0**.
- Logs: `/private/tmp/cv2-05a7-scale-tests.log`, `/private/tmp/cv2-05a7-python-tests.log`,
  `/private/tmp/cv2-05a7-lint.log`.

The tests read A's tools without modifying them; Python uses `-I -B`. A tool bytes are checked against
full spec SHA-256 pins. GLBs are generated locally; the worker module used for them matches
`0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9`.

Hash-list SHA-256:
`a9d0116fa97ee302798ba97a93e10fc1db9a9c48cc13a0543b274f116b44fe7d`.
The existing base expectations file was not rewritten; its SHA-256 remains
`67fe5ed4ead0395e795963f38a638310b1b5eb66bd5a3aaa3d13afa70eb974fc`.

### Limits and remaining gates

No renderer implementation (05a7a2), packages/apps edit (05a7b), server/container execution, DB command,
network/fal call, model download, commit or stash was performed by this implementation. Container
execution is represented by injected fake executors in tests; contract semantics use A's pure local
function. No real cohort completion or server readiness is claimed.

The supplied spec gives abbreviated base manifest/completed anchors. Discovery checks those anchors,
verifies complete file-to-marker/input-pack bindings and emits the computed full refs; the actual
frozen-base discovery and upload proof remain runtime gates. The runtime JSON literal pin is listed,
not asserted to have been exercised locally. Separate renderer review and the real 05a7c stages,
including owner G1/G2 decisions, remain outstanding.

## 05a7a2 room renderer — Codex, 2026-10-27

Authorship: Codex implementation under Claude orchestration. Scope is the B-side renderer, its new
synthetic test file, the renderer hash-list row and this appended evidence. The 05a7a implementation
files remain unchanged while their separate review proceeds. A's worktree is read-only.

### Implementation

- Added `tools/catalog-cv2/render-room-cv2.py`, copied from A's `render-sam-room.py` and adapted for
  S8/C6/D4. All 15 source ids have explicit category/mount contracts. Unknown or contradictory
  category, mount, scene, anchor or source hash fails closed.
- Added `bath_counter` (0.85 m vanity, bath tile) and `tv_unit` (0.50 m low cabinet); kitchen SURFACE
  products use the 0.90 m worktop. Slab tops touch model bottoms. The wall clears both model and host
  rear bounds, including narrow faucets/TVs. Floor products retain A's floor placement.
- Wall scenes move only procedural room geometry: klima top is 2.10 m and termosifon centre is
  1.50 m above the floor. Imported model matrices and mesh data remain unchanged.
- Retained A's Blender 4.2.3, source-before/after, embedded-resource, exact bounds, MODEL_CHANGED,
  MATERIAL_CHANGED, SOURCE_CHANGED, camera-fit and decoded 1600×1200 PNG checks. The three post-render
  integrity statements are unchanged A statements, extracted into a testable helper.
- `render-evidence.py` loads exclusively from the renderer's own directory. Its bytes must match
  `2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632` before those same bytes execute.
  Symlinks and `renoda-veri` paths are refused; renderer/helper hashes are rechecked before receipt
  publication. No copy of A's helper is added to this repo; the reviewed runbook stages it.
- Supports the existing runner's `--input` JSON and A's inline `--row` format. Writes an exclusive item
  directory containing `room.png`, `scene.json` and `receipt.json`. The receipt matches A's
  `run-a09c.receipt` fields and values (including renderer_sha256), with `scene_sha256` as added by A's
  wrapper. `visual_pass` and `import_ready` remain false.

### Independent source reviews

- Independent Code Reviewer (`room_renderer_review`): no new blocking renderer defect found; pinned
  sibling loading, unchanged integrity checks, receipt parity and height math confirmed.
- Independent scene reviewer (`room_scene_review`): no blocking source-level scene finding; all 15
  mappings, host contact, wall clearance and category wall heights confirmed.
- These are source reviews, not visual acceptance. For wall scenes, inherited camera fitting uses model
  bounds, so the floor may be outside the image. Height context, lighting, framing and host appearance
  still require the authorised synthetic Blender render and owner inspection before real items.

### Exact local verification

```sh
python3 -I -B tools/catalog-cv2/test_render_room_cv2.py
pnpm lint
git diff --check
```

- Python: **10 tests passed**, `Ran 10 tests in 0.020s`, `OK`, exit 0. Tests cover all 15 scene mappings,
  contradictory mounts/rows, wall heights at shifted origins, surface/floor contact and host clearance,
  exact receipt parity with A, PNG size and hashes, staged sibling hash/missing/symlink rejection,
  actual MODEL_CHANGED/MATERIAL_CHANGED/SOURCE_CHANGED failures, AST parity with A's integrity
  statements, forbidden paths and renderer/hash-list pins. No Blender imports or execution in tests.
- `pnpm lint`: **exit 0**, `eslint . --max-warnings 0`.
- `git diff --check`: **exit 0**.
- Logs: `/private/tmp/cv2-05a7a2-tests.log`, `/private/tmp/cv2-05a7a2-lint.log`.

Renderer SHA-256:
`2aafc15c9470a1dde0d3bc873946df25a8c26d8f011c420cecb349aed3c73ee9`.
Updated `cv2-05a7-tools.sha256` SHA-256 (supersedes the pre-renderer list digest above):
`73ff35c67ade95642c15c19c025336fa109be0bc739c8255f75495f35a7815a2`.
A originals still match `render-sam-room.py`
`c6a7fb50e56a82c2865e82d0da8fecfa70ec5d34a32c810f2a698d9824242cd5` and the helper pin above.

### Integration handoff and boundaries

The separately reviewed 05a7a runner currently requires `terminal: true` from every stage receipt;
A-09c's exact receipt shape has no such field. This consumer incompatibility must be resolved in the
05a7a review before an actual room-stage run. This renderer preserves the requested A-09c shape and
adds no terminal field. Fixture hobs still default to existing room images; this renderer's fixture
rows are available only for a separately authorised G2 rerender.

No Blender/container/server, DB, network or fal call ran. No packages/apps or A-worktree file was edited.
No commit or stash was made. The real synthetic visual/owner gate remains pending.

## Review fixes (2026-10-27)

Applied the independent security F1–F10, code K1–K9 and source-photo URL findings from
`CV2-05a7-review-fixes.md`. This section supersedes the earlier runner/room consumer incompatibility,
abbreviated-base-pin limitation and old tool-list hashes above. Authorship: Codex implementation and
coordination, with independent local cross-reviews; no new server or visual acceptance is claimed.

### Finding-to-change and regression map

| Finding | Change | Local regression evidence |
| --- | --- | --- |
| F1 | Docker environment-option inspection ends before `--entrypoint`; Node's `-e` remains a tool argument. | `test_review_runner.py`: `test_container_options_ignore_tool_e_and_harden_runtime`; exact production G1 script test. |
| F2 | Every runner command requires `--tools-list-sha256`; `check_tools_list` binds the complete list, all listed file bytes, exact regular-file set (names + list), and executing runner's own bytes. Rechecked immediately before and after each container, including decoder/G1. R1b stages control copies into tools as regular files. | Runner tests `test_tools_list_pin_exact_set_and_self_bytes` and `test_container_reverifies_tools_at_each_run_and_rejects_changed_tools`: changed tool refuses the next executor call; changed self/list and extra files fail. |
| F3 | `contracts approve` requires both pending and decisions pins; `ledger` requires decisions pin. `pin_required` rejects absent, placeholder, wrong-length and non-lowercase-hex values before output creation. | `test_review_guards.py`: `test_approval_and_ledger_require_real_pins_before_output`; G1/G2 shell pin tests. |
| F4 | R1b copies the three pinned controls into tools as well as retaining control originals. Strict `sha256sum -c` now resolves every row in one directory, with no missing/fallback rows. Discovery moved after full staging. | Exact staged-tools fixture verifies every row; `test_review_runbook.py` checks all eight shell blocks with `bash -n`. No real server checksum command ran. |
| F5 | Spec §6 has complete, separate G1 pending, G1 approve and G2 ledger paste blocks, with tools/previous/pending/decisions pins and `REPLACE_*`/length/hex guards. | Runbook tests execute 12 valid/invalid guard+argv cases with an inert fake `python3`; unresolved pins never invoke it. |
| F6 | Removed dead `load_local` and its `importlib.util` import from runner. | Source inspection; local runner suites import without the removed execution path. |
| F7 | All Docker bind sources, including writable target/tools/evidence, are confined to declared catalog/seed roots with symlink checks. Catalog cannot be `/` or the user's home; discovery requires `catalog-root == base.parent`. Frozen input-pack inputs reject undeclared roots/traversal. | Runner outside-root mount test; guards `test_catalog_root_cannot_be_filesystem_root_or_home` and `test_discovery_rejects_unknown_root_traversal_and_symlink`. Independent cross-review found the broad-root edge and confirmed its closure. |
| F8 | Removed generic `scale`, `contracts-pending`, `contracts-approved` choices. Dedicated `start` produces internal `scale-v1`; explicit `contracts pending/approve` owns contract stages. Runbook matches. | CLI/source inspection; shell syntax and guarded command argv tests; injected real stage tests. |
| F9 | Refuse uid 0; tmpfs is `/tmp:rw,noexec,nosuid,nodev,size=256m`; swap equals memory. Pipe-draining executor caps combined captured output at 1 MiB and stops failed/timed-out containers; persistent stage-disk use and archive retention are documented. | Runner UID/tmpfs/swap/output/stderr tests; guards `test_bounded_executor_caps_real_local_output_and_reports_stderr` uses only small local Python children. Existing injected watchdog test covers stop/kill. |
| F10 | `--make-pack` validates base/out through A Store's declared-root/symlink rules before writes. Validate/serialize pack before publication, publish pack first and final A01 index last; on write failure remove only files exclusively created by that invocation. | `test_review_builder.py`: validation-failure retry, symlink/outside-root rejection, final-index publication order and owned-output rollback/retry cases. |
| K1 | Exact production `CONTRACT_SCRIPT` imports argv[2], reads argv[3], with a dummy argv[1] preventing A's CLI main from firing. | `test_exact_contract_production_script_imports_real_a_without_cli_and_empty_rows` runs local Node against the real SHA-pinned A `normalize-origin.mjs`, for empty and non-empty JSONL. Existing valid-contract test still checks `contractReason == null` and byte-token preservation. |
| K2 | `stage_receipt` validates room's real A-09c contract without inventing `terminal`: status, source/model unchanged, licence, author, final-primary source SHA, image SHA and image bytes. Runner outcome is terminal independently. | Runner room-shape/tamper tests and injected `stage_run` for both `room` and `a01-pre`. Renderer receipt parity tests remain passing. |
| K3 | Both Blender stages set `--python-exit-code 1`; room also sets `--disable-autoexec` (render does too). Failure JSON includes bounded container stderr tail. | Injected room stage verifies flags; failure executor verifies tail survives and is bounded. Source confirms both render argv branches. |
| K4 | Fixed stage paths now refuse an existing output before mkdir with `stage_output_exists_archive_failed_attempt`. Spec documents inspection + manual archive `mv` to a fresh failed-attempt sibling before retry; successful referenced stages must not move. | Guards `test_output_retry_refuses_existing_stage_without_mutation` preserves marker bytes, archives locally and verifies retry path is unused. |
| K5 | Skip supplement scale-lineage checking when A already recorded `final_a01_missing`; preserve original quarantine. | Builder `test_missing_final_keeps_original_reason_without_false_scale_lineage`. |
| K6 | Missing G2 decision quarantines with new `cv2_05a7_g2_decision_missing`; preserve A's `visual_not_checked` flag. Real hold/fail retains `visual_asset_failure`. | Builder `test_g2_missing_is_distinct_from_hold_and_preserves_a_flag`; existing missing-ledger regression. See vocabulary handoff below. |
| K7 | Owner approval notes containing `SURFACE` cannot alter non-SURFACE item intent (case-insensitive rejection); hob pending rationale cites CV2-05a5 §4 and ordinary SURFACE binding. | Guards `test_no_owner_note_can_flip_floor_or_wall_to_surface` covers FLOOR and WALL; checks hob citation. |
| K8 | Runner and builder compare complete frozen base marker/manifest SHA-256 values by equality, never prefix/suffix. | Existing golden make-pack test uses full digest mocks; source review checks both complete literals. |
| K9 | Deduplicate final `sourceArtifacts` and rebind manifest/SUMMARY hashes; catch `IndexError`/`StopIteration` as JSON; preserve `measured_mm`/`delta_mm` on `FINAL_IDENTITY_MISMATCH` and in quarantine receipts; git proof includes room renderer; renderer test uses `KEYIF_A_TOOLS`; discover validates pack input roots; missing hob room raises `hob_room_render_missing`. | Builder final-publication dedupe/hash + caught-error tests; Node 2 mm test asserts measured and delta values; guards root and missing-hob-room JSON tests; renderer parity/hash suite; source inspection of renderer git proof. |
| sourcePhotos sourceUrl | Only permitted packages change: `RecordSchema.sourcePhotos[].sourceUrl` now reuses `WebUrlSchema`, allowing HTTP/HTTPS only. | Six catalog-manifest cases: HTTP/HTTPS accepted; file/FTP/javascript/data rejected at exact `sourcePhotos[0].sourceUrl` path. |

### Vocabulary handoff for B (K6)

New record reason: **`cv2_05a7_g2_decision_missing`**. Meaning: the otherwise admissible completion
record has no final owner G2 acceptance. Status stays `quarantined`; A's `visual_not_checked` flag stays.
A real visual hold/fail is still `visual_asset_failure`. The orchestrator must add the new reason to
B's A09 evidence-reason vocabulary before interpreting a real supplement. That vocabulary edit was
intentionally not made here: the source-photo URL tightening is the only authorised packages change.

Frozen base pins now enforced by runner and builder:

- COMPLETED: `acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b`
- manifest: `0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f`

### Exact final local checks

A tools were read-only at
`KEYIF_A_TOOLS=/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets`.
Node/Python suite commands below used that environment value; Python was always `-I -B`.

| Command | Final result |
| --- | --- |
| `node --test tools/catalog-cv2/test_explicit_scale.mjs` | 7 passed, 0 failed, exit 0 |
| `python3 -I -B tools/catalog-cv2/test_cv2_05a7.py` | 13 passed, exit 0 |
| `python3 -I -B tools/catalog-cv2/test_review_builder.py` | 8 passed, exit 0 |
| `python3 -I -B tools/catalog-cv2/test_review_runner.py` | 8 passed, exit 0 |
| `python3 -I -B tools/catalog-cv2/test_review_guards.py` | 7 passed, exit 0 |
| `python3 -I -B tools/catalog-cv2/test_render_room_cv2.py` | 10 passed, exit 0 |
| `python3 -I -B tools/catalog-cv2/test_review_runbook.py` | 2 passed (8 shell syntax checks and 12 guard/argv cases), exit 0 |
| `pnpm exec eslint tools/catalog-cv2 packages/catalog-manifest/src/schema.ts packages/catalog-manifest/src/manifest.test.ts --max-warnings 0` | exit 0 |
| `pnpm --filter @keyif/catalog-manifest test` | 4 files, 182 tests passed, exit 0 |
| `git diff --check` | exit 0 |

Totals: **7 Node + 48 Python + 182 catalog-manifest tests**, all passed. Earlier intermediate
stale-list failures were resolved by refreshing the list after the implementation edits; final suites
above all ran with the refreshed list. Logs: `/private/tmp/cv2-05a7-review-node.log`,
`/private/tmp/cv2-05a7-review-test_*.py.log`, `/private/tmp/cv2-05a7-review-runbook.log`,
`/private/tmp/cv2-05a7-review-eslint.log`, `/private/tmp/cv2-05a7-review-manifest.log`.

Updated `tools/catalog-cv2/cv2-05a7-tools.sha256` SHA-256:
`1e6d39f7bd8ab4e93b21f151bce8ea537ce816355dfca2d57b5ede16ca076c09`
(superseded by `c294add5b5924ae087db1dbf089378340379fd9cf6d6995f3784654e2b782bdc`, see the accessor-order fix section; that value is in turn superseded, final value `4b26b59260b6528b1747c05d2225c55b63e0c1e0252d47c3a925a621ed590636`, see the room stage meshopt decode fix section).
Renderer bytes were `2aafc15c9470a1dde0d3bc873946df25a8c26d8f011c420cecb349aed3c73ee9` at this point (historical, superseded: see the room stage meshopt decode fix section).

Independent cross-review of amended builder/runbook integration found no new blocker. Independent
runner/fit cross-review initially found F7's broad-root edge; the reviewer verified the added guard
and 7/7 guard regressions and closed that finding. These are source/synthetic checks, not runtime
or visual acceptance. No server, container/Blender execution, DB, network, fal, commit or stash ran.
No A-worktree file was changed. Real 05a7c execution and G1/G2 owner decisions remain outstanding.

## Orchestrator verification (2026-10-27)

- Independent re-verification of F1–F10 / K1–K9 by Codex worker2 (%87, did not write the code): ACCEPT (local code
  and regression checks; no container/Blender/server run).
- Orchestrator added `cv2_05a7_g2_decision_missing` to `A09_REVIEW_REASONS` (K6) with a test.
- Orchestrator re-ran: packages build 0, `pnpm -r typecheck` 0, `pnpm lint` 0, `pnpm -r test` (api-client 13,
  scene-schema 16, scene-engine 330, catalog-manifest 182, api 279, web 325, mobile 473, worker 172); tools:
  `node --test test_explicit_scale.mjs` 7/7, `python3 -I -B` test_cv2_05a7, test_render_room_cv2,
  test_review_builder, test_review_guards, test_review_runbook, test_review_runner all OK.
- Not run yet: real docker/Blender stages (05a7c), synthetic server render check of render-room-cv2.py.

## 05a7c staging commands

Prepared locally on 2026-10-27. **Not executed on the server.** These commands stage reviewed tools
and run only an owned synthetic Blender smoke. They stop before `start`/scale, A-01, discovery of
real assets, G1/G2 or any real-item processing. They do not authorise DB/Redis/R2/fal/network fetches.
All remote commands are for the owner's existing SSH pane as OS user `ulas`, without sudo.

### Reviewed implementation contract

- `pack-cv2-05a7c.py` requires `--tools-list-sha256` (argparse `required=True`; `package()` takes the pin
  as a mandatory argument), so it cannot run without the externally pinned list digest. It snapshots HEAD once and uses `git archive` plus independent Git-blob/hash
  checks. Exactly eight committed regular payload files enter the tar: four B tools, base expectations,
  the two pinned CV2-05a5/05a6 controls, and the tools hash list. The seven A tools are excluded from
  the local archive and copied only from the literal reviewed server paths. Dirty working-tree/index
  bytes are not payload. Unexpected names, links, export-ignore/substitution, absent HEAD files or
  mismatching pins refuse. Outputs are exclusive `.tar` and `.tar.sha256`; no overwrite.
- `cv2-05a7c-stage.sh` requires a helper hash before executing `stage-cv2-05a7c.py`. The owner also
  checks the committed bootstrap-manifest pin **before** running any uploaded code. New bootstrap
  scripts are transferred separately; they are deliberately not added to the frozen 14-tool list.
- Stage validates the tar/list/commit pins, exactly eight repo-relative regular members (only their
  ancestor directories and Git's commit PAX comment are allowed), 2 MiB per file/8 MiB per tar, and
  every A7 hash. U1 is exactly `a02-20261023/tools-reviewed-e1/fit-nominal.mjs`, never tools-reviewed-v1.
  Runtime JSON must bind the pinned worker image, module path and module hash. No A script executes.
- Stage creates only `BASE/tools-reviewed-v1/` (14 listed files + list) and `BASE/control-v1/`
  (three control copies, `HASHES.git`, `staging-receipt.json`). Later scale/A-01/etc directories
  from spec §4 must stay absent until their manual stages; creating them now would break exclusivity.
  `HASHES.git` is reconstructed from the externally SHA-pinned Git archive's exact payload bytes;
  the receipt binds commit, tar/list pins, all tools/managed controls and A source paths/hashes.
- Absent/empty BASE is prepared in a private sibling then atomically renamed. The sibling is a hidden
  transient `.cv2-05a7c-stage-*` directory in `~/catalog-assets` (same filesystem, needed for the atomic
  `rename`), outside `BASE`; it is removed on a clean error. After SIGKILL, power loss or ENOSPC it can remain
  (a few hundred KB of tool copies, ignored by the idempotence logic): report it and clean it manually
  (`ls -la ~/catalog-assets/.cv2-05a7c-stage-*`, then `rm -r` only that one named directory as `ulas`);
  never delete `BASE` or anything else. Existing complete
  matching managed state gives a read-only idempotent success. Partial/mismatched/symlinked state
  refuses; no repair/deletion. Later stage directories and extra G1/G2 control **regular files** are
  preserved; nonregular extra control entries refuse without following them. Rerun the same bundle
  and pins; a different archive/provenance is not silently substituted for an existing receipt.
- `smoke-cv2-05a7c.py` verifies staged pins, generates one tiny owned PBR box (12 triangles), covers
  all **eight** distinct renderer scene kinds, and runs only the pinned local Blender image with
  no network/pull, nonzero UID, read-only root/tools/inputs and bounded CPU/memory/swap/PID/tmpfs/
  timeout/output. Only two authenticated renderer/helper copies and fresh synthetic files are mounted.
  It never mounts catalogue/seed roots or reads real models. Outputs stay in a new
  `/tmp/cv2-05a7c-smoke-*` directory. PNG decoding/CRC, source/model/material invariants and receipt
  hashes are checked; `SMOKE.json` remains `synthetic:true`, `visual_pass:false`,
  `human_acceptance:false`, `import_ready:false`. Failure keeps `FAILED.json` and bounded stderr.
  A successful smoke proves headless dependencies/numeric integrity, not owner visual acceptance.
  On any exit from a render (including Ctrl-C / `KeyboardInterrupt`) the named container gets
  `docker stop --time 5` then `docker kill`, `FAILED.json` is written, and the exception is re-raised.

### A. Local packaging (after the owner commits the reviewed new scripts)

No commit was made by this preparation. The bootstrap-export guard below will stop while any new
script is absent from HEAD. Exported execution code and payload both come from committed bytes;
parallel unrelated WIP need not be discarded. Keep the printed LOCAL path and PACK/pin output.

```sh
( set -euo pipefail; umask 077
  cd /Users/ulasctmac/projects/keyif-catalog-v2
  COMMIT=$(git rev-parse --verify 'HEAD^{commit}')
  BOOT=(tools/catalog-cv2/pack-cv2-05a7c.py tools/catalog-cv2/cv2-05a7c-stage.sh
        tools/catalog-cv2/stage-cv2-05a7c.py tools/catalog-cv2/smoke-cv2-05a7c.py)
  for f in "${BOOT[@]}"; do
    git cat-file -e "$COMMIT:$f" || { echo "STOP: commit reviewed script first: $f"; exit 1; }
  done
  LOCAL=$(mktemp -d /private/tmp/cv2-05a7c-owner-XXXXXX)
  git archive --format=tar "$COMMIT" -- "${BOOT[@]}" | tar -xf - -C "$LOCAL"
  TL=4b26b59260b6528b1747c05d2225c55b63e0c1e0252d47c3a925a621ed590636
  python3 -I -B "$LOCAL/tools/catalog-cv2/pack-cv2-05a7c.py" \
    --repo "$PWD" --out "$LOCAL/cv2-05a7c-tools.tar" --tools-list-sha256 "$TL" > "$LOCAL/PACK.json"
  python3 -I -B -c 'import json,sys; p=json.load(open(sys.argv[1])); assert p["commit"]==sys.argv[2], "HEAD changed: restart preparation"' "$LOCAL/PACK.json" "$COMMIT"
  mkdir "$LOCAL/bootstrap"
  cp "$LOCAL/tools/catalog-cv2/"{cv2-05a7c-stage.sh,stage-cv2-05a7c.py,smoke-cv2-05a7c.py} "$LOCAL/bootstrap/"
  ( cd "$LOCAL/bootstrap"
    shasum -a 256 cv2-05a7c-stage.sh stage-cv2-05a7c.py smoke-cv2-05a7c.py > BOOTSTRAP.sha256
    shasum -a 256 BOOTSTRAP.sha256 )
  printf 'LOCAL=%s\n' "$LOCAL"
  cat "$LOCAL/PACK.json" "$LOCAL/bootstrap/BOOTSTRAP.sha256"
)
```

The payload-list pin above is the reviewed e168cad payload's unchanged list. If it changes in a later
review, stop and update the reviewed pin; never infer a new trusted value from an unverified upload.
The archive sha is printed in PACK.json. The bootstrap manifest's sha is printed separately; copy
both pins from this **local** output into the SSH commands, along with COMMIT and helper hash.

### B. Owner SSH pane: prepare an exclusive incoming drop

The standard incoming-v1 directory is retained; a new unique subdirectory avoids overwriting an
older handoff. Choose the same simple DROP name in B–E. No script or archive executes here.

```sh
( set -euo pipefail; umask 077
  test "$(id -un)" = ulas && test "$(id -u)" -ne 0 || { echo 'STOP: use ulas without sudo'; exit 1; }
  C="$HOME/catalog-assets"; I="$C/cv2-05a7-incoming-v1"; DROP=REPLACE_UNIQUE_DROP_NAME
  case "$DROP" in *REPLACE_*|''|*[!A-Za-z0-9_-]*) echo 'STOP: fill simple unique DROP'; exit 1;; esac
  test -d "$C" && test ! -L "$C" || { echo 'STOP: catalogue root'; exit 1; }
  if [ ! -e "$I" ]; then mkdir -m 700 "$I"; fi
  test -d "$I" && test ! -L "$I" && test ! -e "$I/$DROP" || { echo 'STOP: incoming exists/unsafe'; exit 1; }
  mkdir -m 700 "$I/$DROP"
)
```

### C. Local owner terminal: transfer only the prepared artifacts

```sh
( set -euo pipefail
  LOCAL=REPLACE_LOCAL_DIRECTORY; DROP=REPLACE_UNIQUE_DROP_NAME
  case "$LOCAL:$DROP" in *REPLACE_*) echo 'STOP: fill LOCAL and DROP'; exit 1;; esac
  case "$DROP" in ''|*[!A-Za-z0-9_-]*) echo 'STOP: unsafe DROP'; exit 1;; esac
  test -d "$LOCAL/bootstrap" && test -f "$LOCAL/PACK.json" || { echo 'STOP: missing local pack'; exit 1; }
  scp "$LOCAL/cv2-05a7c-tools.tar" "$LOCAL/cv2-05a7c-tools.tar.sha256" \
    "$LOCAL/bootstrap/cv2-05a7c-stage.sh" "$LOCAL/bootstrap/stage-cv2-05a7c.py" \
    "$LOCAL/bootstrap/smoke-cv2-05a7c.py" "$LOCAL/bootstrap/BOOTSTRAP.sha256" \
    "ulas@ai-server:catalog-assets/cv2-05a7-incoming-v1/$DROP/"
)
```

### D. Owner SSH pane: verify bootstrap, dry-run, then stage R0/R1

Fill all literals from A's local output. This block verifies the bootstrap manifest before using its
file entries; verifies tar bytes against the pinned `TAR_SHA` and compares the uploaded sidecar only as plain text
(regular non-symlink file, exact string; the sidecar is never passed to `sha256sum -c`); then performs dry-run and
staging. It does not run `discover`, `preflight`, `start`, A-01 or any source-model operation.

```sh
( set -euo pipefail; umask 077
  pin() { case "$1" in *REPLACE_*|''|*[!0-9a-f]*) echo 'STOP: fill SHA-256 pin'; exit 1;; esac; test "${#1}" -eq 64 || { echo 'STOP: SHA-256 length'; exit 1; }; }
  DROP=REPLACE_UNIQUE_DROP_NAME; COMMIT=REPLACE_COMMIT_40_HEX
  TAR_SHA=REPLACE_ARCHIVE_SHA256; BOOT_SHA=REPLACE_BOOTSTRAP_MANIFEST_SHA256; HELPER_SHA=REPLACE_STAGE_HELPER_SHA256
  TL=4b26b59260b6528b1747c05d2225c55b63e0c1e0252d47c3a925a621ed590636
  pin "$TAR_SHA"; pin "$BOOT_SHA"; pin "$HELPER_SHA"; pin "$TL"
  case "$DROP" in *REPLACE_*|''|*[!A-Za-z0-9_-]*) echo 'STOP: fill DROP'; exit 1;; esac
  case "$COMMIT" in *REPLACE_*|''|*[!0-9a-f]*) echo 'STOP: fill commit'; exit 1;; esac
  test "${#COMMIT}" -eq 40 || { echo 'STOP: commit length'; exit 1; }
  I="$HOME/catalog-assets/cv2-05a7-incoming-v1/$DROP"; cd "$I"
  printf '%s  %s\n' "$BOOT_SHA" BOOTSTRAP.sha256 | sha256sum --strict --check -
  sha256sum --strict --check BOOTSTRAP.sha256
  printf '%s  %s\n' "$TAR_SHA" cv2-05a7c-tools.tar | sha256sum --strict --check -
  test -f cv2-05a7c-tools.tar.sha256 && test ! -L cv2-05a7c-tools.tar.sha256 || { echo 'STOP: sidecar not a regular file'; exit 1; }
  test "$(head -c 200 cv2-05a7c-tools.tar.sha256)" = "$TAR_SHA  cv2-05a7c-tools.tar" || { echo 'STOP: sidecar text differs from pin'; exit 1; }
  ARGS=(--helper-sha256 "$HELPER_SHA" --archive "$I/cv2-05a7c-tools.tar"
        --archive-sha256 "$TAR_SHA" --tools-list-sha256 "$TL" --commit "$COMMIT")
  bash "$I/cv2-05a7c-stage.sh" "${ARGS[@]}" --dry-run
  bash "$I/cv2-05a7c-stage.sh" "${ARGS[@]}"
  cat "$HOME/catalog-assets/cv2-05a7-20261026/control-v1/staging-receipt.json"
)
```

Re-running the same verified bundle/pins returns `idempotent:true` if the managed bytes still match.
A changed/missing managed file, extra tool, nonregular control entry or different receipt refuses.
Keep all receipts/failed attempts; resolve discrepancies by review, not deletion/automatic repair.

### E. Owner SSH pane: synthetic Blender dependency smoke only

Run after D. `--dry-run` prints eight synthetic case contracts without Docker or filesystem writes.
The second invocation runs only the eight generated-box scenes. Inspect their PNGs and SMOKE.json
before any real-item use; this is not G1/G2 approval and does not rerender real fixture hobs.

```sh
( set -euo pipefail; umask 077
  DROP=REPLACE_UNIQUE_DROP_NAME; BOOT_SHA=REPLACE_BOOTSTRAP_MANIFEST_SHA256
  case "$DROP" in *REPLACE_*|''|*[!A-Za-z0-9_-]*) echo 'STOP: fill DROP'; exit 1;; esac
  case "$BOOT_SHA" in *REPLACE_*|''|*[!0-9a-f]*) echo 'STOP: fill bootstrap digest'; exit 1;; esac
  test "${#BOOT_SHA}" -eq 64 || { echo 'STOP: digest length'; exit 1; }
  I="$HOME/catalog-assets/cv2-05a7-incoming-v1/$DROP"; cd "$I"
  printf '%s  %s\n' "$BOOT_SHA" BOOTSTRAP.sha256 | sha256sum --strict --check -
  sha256sum --strict --check BOOTSTRAP.sha256
  B="$HOME/catalog-assets/cv2-05a7-20261026"
  TL=4b26b59260b6528b1747c05d2225c55b63e0c1e0252d47c3a925a621ed590636
  python3 -I -B "$I/smoke-cv2-05a7c.py" --tools-dir "$B/tools-reviewed-v1" --tools-list-sha256 "$TL" --dry-run
  python3 -I -B "$I/smoke-cv2-05a7c.py" --tools-dir "$B/tools-reviewed-v1" --tools-list-sha256 "$TL"
)
```

**STOP HERE.** Record the returned output_root/SMOKE.json and owner's image review. Actual discovery,
scale/start, A-01 and later G1/G2 remain separate manual operations under spec §6. Nothing above
unlocks them automatically. A missing pinned local Blender image fails; no image pull is attempted.

### Preparation verification (local only, 2026-10-27)

Independent architecture review approved the pack/stage/smoke separation with bootstrap pins,
exact archive validation, atomic staging and explicit synthetic boundaries. Independent stage
code/security review found an extra-control-entry type gap; fixed with lstat/regular-file checks,
including symlink/directory/FIFO regressions, then reviewer ACCEPT. Independent packer review found
2/8 MiB pack/stage limit mismatch; aligned both and independently verified exactly-2-MiB roundtrip
and 2-MiB+1 rejection, then ACCEPT. Independent smoke review found no blocker; optional strict
receipt-type checks were also applied (0/1 cannot substitute for booleans).

Final executed local results (all exit 0):

| Check | Result |
| --- | --- |
| `python3 -I -B tools/catalog-cv2/test_pack_cv2_05a7c.py` | 10/10 passed (original run 9/9, plus required-pin refusal after review fix F2); dirty HEAD/index exclusion, exact tar, archive export-attribute tamper, missing/unknown/symlink/mode/pin rejection, bounded exclusive publication and size limits |
| `python3 -I -B tools/catalog-cv2/test_stage_cv2_05a7c.py` | 11/11 passed; synthetic temporary home, full shell-wrapper dry-run, owner/root guards, wrong pins/runtime, malicious archive members, atomic/idempotent publication, unchanged partial/mismatch refusal, later-control/stage preservation, nonregular control refusal |
| `KEYIF_A_TOOLS=/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets python3 -I -B tools/catalog-cv2/test_smoke_cv2_05a7c.py` | 14/14 passed (original run 13/13, plus KeyboardInterrupt cleanup after review fix F3); real renderer row contracts, generated GLB/PNG integrity, strict receipt types, mock Docker flags/mounts/timeout/failure; only tiny local Python children exercise output bounds |
| `shellcheck tools/catalog-cv2/cv2-05a7c-stage.sh` | clean, exit 0 |
| `pnpm exec eslint tools/catalog-cv2 --max-warnings 0` | clean, exit 0 |
| Extract staging section's five shell blocks and run `bash -n` on each | 5/5 passed; no command execution |
| `git diff --check -- docs/tasks/catalog/CV2-05a7-validation.md docs/tasks/catalog/CV2-09-architect-review.md` | exit 0 |

Total new offline regressions at the time of the original review: **33 passed** (superseded by the
"Review fixes" counts in `CV2-05a7c-review.md`: 10 + 11 + 14 = 35). An initial smoke test invocation omitted the required
KEYIF_A_TOOLS fixture location; it was rerun with the documented read-only value and all 13 passed.
No actual Docker, Blender, SSH, server, DB, network, fal, commit or stash was run by this preparation.
Disposable test Git repositories have their own fixture commits; the catalogue worktree was not
committed. The temporary-home dry-run uses an explicit `--home` simulation parameter, without
reassigning the shell's HOME. Real apply always uses OS-account home and requires ulas/nonroot.

A real local pack of committed HEAD `df1673cffe56c8d669e8154807a55f2a480ec586` was verified independently
by the staging archive parser: **8 payload files, 14 tool pins**, no A-directory/model reads.
Archive `/private/tmp/cv2-05a7c-head-pack-verification-20261027-731982.tar`, 133120 bytes,
SHA-256 `ae4ff989966acc70e167eaaed6d4562d61a8b0ba20a16454278bcffac3fcf86f`;
checksum sidecar is the same path plus `.sha256`. This sample contains the committed 05a7 payload
only; it does not claim the new, uncommitted bootstrap scripts have been exported from HEAD.
A final owner package must use section A after those scripts are reviewed/committed.
The archive sha above was computed before the review fixes and is to be recomputed after the commit that
includes them (the pack script changed); do not reuse it as a pin.

#### Review fixes 2026-10-27 (independent review `CV2-05a7c-review.md`, ACCEPT WITH FIXES)

- F1 applied: block D no longer runs `sha256sum --check` on the unpinned sidecar (see block D).
- F2 applied: `--tools-list-sha256` required in the pack script; F3 applied: smoke cleanup and `FAILED.json`
  on `BaseException`; F4 applied: transient `.cv2-05a7c-stage-*` documented in the contract above.
- Informational, no code change: F5 idempotence compares content, not file modes; F6 smoke tests need
  `KEYIF_A_TOOLS` and `/private/tmp` (macOS owner suite); F7 real Docker is untested, so bind destinations
  nested under the container `/tmp` tmpfs are first proven by block E (fails closed; fallback mount
  destination `/work/{tools,inputs,out}` if a mount error appears).

Logs: `/private/tmp/cv2-05a7c-pack-tests.log`, `/private/tmp/cv2-05a7c-stage-tests.log`,
`/private/tmp/cv2-05a7c-smoke-tests.log`. The frozen `cv2-05a7-tools.sha256` was not changed by
05a7c preparation. Bootstrap hashes are separate, derived from committed exports in section A.

## 05a7c staging and synthetic smoke — executed on ai-server (orchestrator via owner SSH pane %31, 2026-10-27)

- A (local): pack of HEAD `4ce13a85e3ae8c6f3e11b493b314bb5f830b9c95`; archive 133120 bytes,
  SHA-256 `0952cc9c4d6794e23aaee669d8a57e2131a26e3dc654ba4ee5abc5fd727c8da9`; tools list
  `1e6d39f7…076c09` (superseded by `c294add5…782bdc`, see the accessor-order fix section); BOOTSTRAP.sha256 `cdffa48c…0872cb`; stage helper `9e6df86c…8e4184`.
- B/C: exclusive drop `~/catalog-assets/cv2-05a7-incoming-v1/d20261027a/`; six files uploaded by scp.
- D: bootstrap manifest, all three bootstrap files and the archive verified against the pins; sidecar
  compared as plain text; dry-run then stage succeeded. `~/catalog-assets/cv2-05a7-20261026/` now holds
  only `tools-reviewed-v1/` and `control-v1/`; `staging-receipt.json` records all 14 tool hashes
  (7 A tools at their reviewed server paths, incl. U1 `a02-20261023/tools-reviewed-e1/fit-nominal.mjs`
  `4fe5df0f…`), `real_stages_started:false`, `import_ready:false`. Log: `~/catalog-inspect/stage-05a7c-20261027.out`.
- E: smoke dry-run OK, then the real synthetic run: `SMOKE-RC=0`, eight scene kinds rendered at 1600×1200
  under `/tmp/cv2-05a7c-smoke-vtsq1ddf/out/`, `status: rendered_pending_review`, `synthetic:true`,
  `visual_pass:false`. Wall time ≈ 30 min (CPU Blender; plan for this per real stage). Log:
  `~/catalog-inspect/smoke-05a7c-20261027.out`.
- Orchestrator visual check of the downloaded PNGs (kitchen_counter, living_wall): the box rests on the
  counter top against the backsplash and hangs on the wall at the expected height; lighting and
  materials render. This proves headless dependencies only; it is not G1/G2 acceptance.
- Next (manual, spec §6): discovery/preflight, then `start` + scale for the 13 SAM items and 2 hobs.

## tv-40-stand accessor-order fix (2026-10-27)

- Root cause: the real 2-primitive SAM `tv-40-stand` failed `CONTENT_PRESERVATION_FAILURE` in
  `fit-explicit-scale.mjs`. The gltf-transform writer regroups buffer views and renumbers accessors
  (source primitive 1 used POS4 NRM5 UV6 IDX7, the output POS5 NRM6 UV7 IDX4). That is a pure
  permutation: every accessor data hash, the image, materials, texture, sampler and nodes were identical,
  but `isDeepStrictEqual` on `fit.contentSnapshot` compares accessor indices positionally.
- Change (only `tools/catalog-cv2/fit-explicit-scale.mjs`; `fit-nominal.mjs` stays pinned `4fe5df0f…`):
  new exported `canonicalSnapshot(snapshot)` replaces each primitive's `attributes`, morph `targets` and
  `indices` accessor index by that accessor's full snapshot row (data hash, min/max, type, count) and
  compares the accessor list as a sorted multiset. A non-integer or out-of-range index becomes
  `{unresolved: index}`, never valid content (review F3). Images, materials, textures, samplers, nodes and
  meshes stay strictly compared. Error code unchanged.
- Receipt hashes (review F1): `source_content_sha256` and `output_content_sha256` are now taken over a
  recursively key-sorted serialisation of the canonical snapshot, so they do not depend on JSON key order
  (the SAM source and the writer output order keys differently). They are equal when content is preserved,
  and the real tv-40-stand test asserts it. Receipts from before this change used plain `JSON.stringify`.
- Tests (`tools/catalog-cv2/test_explicit_scale.mjs`): synthetic 2-primitive mesh whose accessors the
  writer permutes (accepted, identical canonical hash); rejected: swapped TEXCOORD_0 between primitives,
  extra accessor, changed min, changed max, mutated accessor data, reversed primitive order, swapped
  materials (distinct materials), mode 4 -> 5, flipped `normalized`, added morph target, removed
  `indices`, POSITION/NORMAL swapped inside a primitive; unit cases for dropped, duplicated and swapped
  accessors, reversed primitive list and invalid indices in `canonicalSnapshot`; real tv GLB
  (`KEYIF_TV_GLB=<path>`, skipped if unset) also asserts source hash == output hash.
- Results: `KEYIF_A_TOOLS=/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets
  KEYIF_TV_GLB=<tv-40-stand.glb> node --test tools/catalog-cv2/test_explicit_scale.mjs`: 11/11 pass.
  Real tv-40-stand, scale 0.9891, mount floor: measured 906 x 298 x 554 mm (width x depth x height),
  delta 0/0/0 mm, status staged. eslint on `tools/catalog-cv2` clean; python tests in `tools/catalog-cv2`
  (`unittest discover`): see final run below.
- New hashes: `fit-explicit-scale.mjs` `dbf07c092e20c27a0c8838511488b38e69cf269a117a847654e28b88d0c5f715`
  (was `162250a4…13a382`, then `47452c24…7e3c` before the review fixes). Tools list `cv2-05a7-tools.sha256`
  `c294add5b5924ae087db1dbf089378340379fd9cf6d6995f3784654e2b782bdc` (supersedes `1e6d39f7…076c09` and the interim `c22a0429…fb12d9`; itself superseded by `f4e810c3…822be1a`, then by `4b26b592…ed590636`, see the room stage meshopt decode fix section).
  The earlier 05a7c server staging used the old list and must be re-packed and re-staged with the new pin
  before any real stage run; the earlier run's records above stay as history.
- Independent review: `CV2-05a7-accessor-fix-review.md` (ACCEPT WITH FIXES, F1-F4 applied).

## Room stage meshopt decode fix (2026-10-27)

- Finding: on the ai-server the `room` stage failed with `PINNED_IMPORTER_EXTENSION_UNSUPPORTED`. The room row
  passed the a01-final primary GLB (uses `EXT_meshopt_compression`) straight to the renderer, so A's
  `import_document` rejected it. The 05a7c smoke used an uncompressed box and never exercised this path.
- `run-cv2-05a7.py`: the decode step that `render-pre`/`render-final` already had (A's pinned
  `decode-evidence.mjs` in the worker container, `row['decoder_receipt']`, decoded dir mounted as an input, separate
  `-render.json` input) now also runs for `stage == 'room'`. The primary header/JSON chunk is validated first
  (`primary_not_glb`, `primary_json_not_object`), so a malformed primary fails closed with a reason code.
  `stage_receipt` (room) requires the receipt's `decoder_receipt` to equal the row's and, with a decoder reference,
  re-reads `decoded/receipt.json` and `evidence-only.glb`: `decoder_comparison_sha256` must equal the bridge's canonical
  hash, `render_input` must equal the bridge's intermediate path and sha256, and the file must still hash to it
  (`room_decoder_binding`, `hash_mismatch`). Without a decoder reference those two keys must be absent.
- `render-room-cv2.py`: optional `decoder_receipt`, verified by A's own `verify_inputs` (executed from the
  hash-pinned `render-evidence.py`): receipt contract, source sha256/path/bytes chain, removed/source extensions,
  worker image and worker sha pins, triangle and bounds chain against the original primary, decoded file hash and
  path. `DECODER_TOOL_SHA256` (hash of A's `decode-evidence.mjs`) must equal the bridge's `tool_sha256`. The decoded GLB
  is imported; `source_sha256`, expected bounds and `verify_integrity` stay bound to the original primary
  (`verify_integrity` body unchanged and still equal to A's statements). After the render `verify_bridge` re-runs the
  bridge chain and compares the source and decoded bytes it returns with the ones used (`DECODED_CHANGED`). The room
  receipt gets `decoder_receipt`, `decoder_comparison_sha256` and `render_input` (via `decoder_fields`) only when a
  bridge was used; a meshopt source without a bridge is refused with `MESHOPT_REQUIRES_VERIFIED_BRIDGE`.
- Review fixes (`CV2-05a7-room-decode-review.md`, ACCEPT WITH FIXES, F1-F7 applied): F1 output path is resolved
  (`OUTPUT_PATH` for `.`/`..` names) before the first overlap check and mkdir; F2 runner cross-checks as above;
  F3 the evaluated triangle count is kept and checked with A's `triangle_count_evidence` (all room rows, not only
  decoded ones; a missing expected count fails closed); F4 header validation; F5 post-render comparison uses the bytes
  `chain()` returns instead of a third read; F6 behavioural tests; F7 historical renderer hash note marked superseded.
- Tests: `test_render_room_cv2.py` 19 (+9 over the original 10), `test_cv2_05a7.py` 16 (+3, mocked container: decode then
  room with decoder dir mounted and receipt ref bound; eight tamper cases incl. a decoded file swapped after the
  container; no decode step, stray decoder keys and bad primaries for uncompressed rows), `test_review_runner.py` fixture
  primary made a valid GLB header. New room tests drive `main` with a stubbed bpy through the decoder path (decoded GLB
  imported, seven tamper cases create no output, triangle mismatch, parent-hop output), call `verify_bridge` and
  `decoder_fields` directly, and keep only a call-order check on `main`'s AST. `unittest discover` in
  `tools/catalog-cv2`: 95 tests OK; `test_explicit_scale.mjs` 11 tests, 10 pass, 1 skipped (no real GLB), 0 fail;
  eslint on `tools/catalog-cv2` clean. The smoke harness is unchanged (synthetic uncompressed 12-triangle box); the
  real meshopt path stays unproven on the server until the room stage is re-run.
- New hashes: `run-cv2-05a7.py` `ca016e2dd7f869b04bf8dc944e2c8be94a2686e79e77c822bd0636ec0ec8dcf8`
  (supersedes `7fe811c1…4337` and `96759a63…cec9b`); `render-room-cv2.py`
  `0366b98cc9a3ba8ece5c807d975c74a23a017023720be7d64fc443341b22c0ce` (supersedes `e4d49c25…d899` and `2aafc15c…73ee9`).
  Tools list `cv2-05a7-tools.sha256`
  `4b26b59260b6528b1747c05d2225c55b63e0c1e0252d47c3a925a621ed590636` supersedes the interim
  `f4e810c3453ef10c237e4c07cbb4f11c56ffbd1f2325e37ff3a06a4cb822be1a` and
  `c294add5b5924ae087db1dbf089378340379fd9cf6d6995f3784654e2b782bdc`. All `TL=` literals above use the new digest;
  the server tools must be re-packed, re-staged and re-pinned before the next room stage run.

## 05a7c real run (run 3) — ai-server, 2026-10-27 (orchestrator via owner SSH pane %31)

Runs 1 and 2 were moved aside, not deleted (`cv2-05a7-20261026-run1-superseded`, `-run2-superseded`):
run 1 stopped tv-40-stand at scale (accessor order, fixed in d4945b8); run 2 stopped at `room` on
EXT_meshopt_compression primaries (fixed in 458c18b). Run 3 used commit `458c18b`, archive
`70bb1e7a…8ff1`, tools list `4b26b592…0636`, drop `d20261027c`. Logs: `~/catalog-inspect/run3/`.

| stage | result |
|---|---|
| discover / preflight | pins match final-v1 (`0ae2cb32…1f0f`, `acd6ee7d…379b`); `{"success":true}` |
| scale | 13 × staged (tv-40-stand included), hobs passthrough |
| a01-pre | 14 × numeric_pass; toaster-oven `topology_quarantine` (D5: stays out, separate repair task) |
| render-pre | 14 × evidence_only (hobs reuse pinned views) |
| contracts pending / G1 | owner: "G1 bütün ürünler gayet iyi" → `cv2-05a7-g1-decisions.json` `826a888b…276b` (7c6f8aa). Run 3 rows (pending `06efcbdb…8dd3`) have the same input sha, anchor, front basis and bounds as run 2; only Blender noise in PNGs differs, so the same decisions were applied |
| a04 / a01-final / render-final | 14 × staged / numeric_pass (primary + mobile, no warnings) / evidence_only |
| room | 14 × rendered_pending_review (`room-v1/SUMMARY.json` `de192e01…26fb`); meshopt primaries decoded via the pinned bridge (e.g. coffee-machine-espresso) |
| G2 | owner: "harika … Diğer hepsi çok iyi"; asked to verify the water heater size — confirmed point-of-use tankless (Stiebel Eltron DHC-E 8/10, 181×105×360 mm), final 183×111×338 mm. `cv2-05a7-g2-decisions.json` `95cd3ae5…f20f` (d4ac9f4): 14 × pass |
| ledger | `ledger.json` `51ef01c4…dae21`, SUMMARY `bbf2bdff…a018` |
| supplement | pack `494e6ea6…cb3e`; check OK; `supplement-v1/`: 15 records (14 accepted, toaster-oven quarantined: final_a01_missing, scale_basis_missing); manifest `d9395105…6f`, COMPLETED `44848294…e6d9` binding six files |

K9 with the supplement (bundle `97861069…3828`, hardened image, `A09_RUN=20261027T124305Z`, log
`~/catalog-inspect/k9s-20261027.out`): exit 0; 285 records (abo 216, fixture 36, sam3d 33);
**accepted 268, quarantined 13, rejected 4** (was 254 / 27 / 4 without the supplement); supplement
replaced all 15 ids; input pins 5079; references 4799.

Observation for the owner record: tv-40-stand shows small jagged SAM artefacts along the screen's lower
edge; the owner passed it at G2.
