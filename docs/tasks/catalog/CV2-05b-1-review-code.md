# CV2-05b-1 — Independent code review

Date: 2026-10-27. **Verdict: CHANGES REQUIRED.** Three medium findings require correction; one low test finding should be fixed with them.

Reviewed the uncommitted pure-plan implementation against `CV2-05b-seed-import-plan.md` revision 3, part 05b-1, and
`CV2-05b-1-validation.md`. This review did not author or modify implementation code. Scope includes all listed manifest-package,
worker canonical-leaf import, generated data/generator and Python export/test files. Concurrent CV2-03c API changes are excluded.
HEAD observed at the end: `2b1acbd6c931adf3e1114004d2cad590f57b53e1`; other agents are working in this checkout, so this is a
working-tree review, not certification of that commit. Only this review document was written. No commit, DB, server or network action.

## Findings

### 1. Medium — Export destination can be inside an asset root

**Location:** `tools/catalog-cv2/export-cv2-05b.py:223-228`, writes at `:262-290`; destination tests at
`tools/catalog-cv2/test_export_cv2_05b.py:273-291` do not cover overlap with roots.

**Failure scenario (source-traced):** give otherwise valid pinned inputs and `--out /home/ulas/seed-abo/export-review` with that
last directory absent. The parent passes `safe_dir`, the destination is absolute/nonexistent, and every asset verifies. The
code then creates the directory, tar and sidecar **inside the source asset tree**. There is no comparison of `out` against any
of the four verified roots. This violates §2.2's explicit no-write-to-asset-roots guarantee even without symlinks or races.
Also, only `out.parent` receives `clean_parts`; a control character or backslash in the final output-directory component is accepted,
contrary to the tool's stated path policy.

**Fix:** validate every output component, then reject output equal to or beneath any source root before verification/output
creation; use component containment (`is_relative_to` or equivalent), not string-prefix comparison. Keep the existing no-symlink
and fresh-directory rules. Add synthetic tests for a fresh child/grandchild beneath **each** root and invalid final components;
assert rejection leaves roots byte/metadata-identical and creates no output. The tool is otherwise source-read-only, but the
claim is not unconditional until this guard exists.

### 2. Medium — NOOP trusts presence of bindings without validating their identities

**Location:** `packages/catalog-manifest/src/seed-import.ts:751-761,848-850,885-895,909-910`;
existing NOOP test at `packages/catalog-manifest/src/seed-import.test.ts:487-496`.

**Failure scenario (source-traced):** start with an otherwise admissible snapshot. Put a row under the planned productKey whose
`productId` differs from the planned id, and a row under the planned modelKey whose `productKey` names another family but whose
`recordSha256` equals the selected record. There are no unseen model keys. The plan returns **NOOP** for the selected family:
`boundProducts` is reduced to a set of keys and its productId value is never read; `model.productKey` is not compared with
`s.productKey`. Returned plan ids remain the newly derived ids. A malformed/inconsistent snapshot is therefore certified as an
existing successful import, while the actual bindings describe a different product/family. It also gives the same digest as
an otherwise identical snapshot with correct binding identities. This is not a harmless admin rename or price change.

**Fix:** validate both binding relationships before NOOP: model belongs to this productKey, product binding identifies the
expected seed product (or explicitly resolve the bound id under a documented provenance-authoritative rule), and any supplied
existence inventory agrees. Fail closed with a named conflict/block on inconsistent bindings; never silently adopt another
product. Preserve the intended NOOP behavior for manual edits/status changes. Add cases varying only bound productId and only
bound model.productKey, plus a consistent rerun case. Snapshot-shape deviation 7 is acceptable only after this invariant is enforced.

### 3. Medium — `defaultsSha256` has two incompatible meanings

**Location:** `packages/catalog-manifest/src/seed-import.ts:78,315-322,739,941`.

`SEED_IMPORT_PINS.defaultsSha256` and embedded verification bind the **raw file bytes**, but metadata and plan inputs write
`sha256(stableJson(verified.defaults))` into a field with that same name. The two differ for the current real defaults file:

- Raw file / reviewed pin: `b4d3493530285d86e5502c0e2897b8042f8a0588d0619c34d26999b8e7cd5ed0`.
- Canonical parsed JSON: `3133bc6524c8ff79d15e0f068fae13cc2e30557e188d2685bccea2378d3ee8e2`.

**Failure scenario:** the operator quotes the pinned defaults-file sha in G-A1, or the next importer part compares metadata/plan
`defaultsSha256` with the reviewed pin as it does the other input hashes. The generated plan describes a different digest despite
having passed verification. Nothing in the type or output distinguishes a canonical-content hash from the approval's file hash.
The test suite asserts plan self-consistency but never this equality.

**Fix:** carry the verified raw defaults digest in `VerifiedSeedInputs.hashes` and reuse it in metadata and plan inputs. If a
canonical-content digest is needed, give it a separate explicit name and contract. Add assertions using the real embedded defaults
and synthetic injected pins that both output fields equal the verified defaults-file pin. This does not require changing the
reviewed price table or its raw pin.

### 4. Low — Selected-count refusal test succeeds even when verification accepts

**Location:** `packages/catalog-manifest/src/seed-import.test.ts:202-211`; helper at `:37-44`.

**Failure scenario:** the `total: 99` check uses `expect(code(...)).toBeTruthy()`. The helper returns the truthy string
`'no error'` on success, so this assertion also passes if verification stops rejecting the bad total. It cannot prove the
claimed negative behavior.

**Fix:** assert an actual throw (preferably the intended stable failure code) or explicitly assert that the result is not
`'no error'`. Keep the pending-mobile test's precise error assertion. Add the inconsistent-binding and destination-overlap
cases from findings 1–2 rather than relying on happy-path self-roundtrips.

## Conformance and regression assessment

| Area | Assessment |
|---|---|
| Pins and `verifySeedInputs` | File-byte pins, embedded r3/r2/roles/leaves/defaults, adapter upstream hashes, strict parsing, r3 loader, recomputed gate equality, admissibility/count/blockers and pending-mobile ids are checked before deriving records (`seed-import.ts:330-427`). Literal S, selection and role pins agree with spec §2.1. This review did not have the three real S input files and did not rehash or replay them. Finding 3 affects the defaults digest propagated afterward. |
| Identity and licence | ABO registry membership/index uniqueness, non-ABO registry rejection, fixture/SAM family formula, selected productKey/modelKey uniqueness, exactly two distinct images, defaults coverage and model/image licence requirements are present (`:429-510`). Full record SHA includes private evidence; metadata omits private names/receipts and asset URLs. |
| UUIDs, keys, slugs and prices | UUIDv5 version/variant bits and SHA-1 namespace/name construction are correct; RFC vector plus fixed product-id/slug/price goldens exist. Asset/image keys remain per product/model. Slug is bounded ASCII with productKey hash suffix. Price uses the specified first-32-bit fraction and 50 TRY rounding; current ranges are multiples of 50 and the four typed lamp fixtures plus plafonyer NONE are tested (`:147-270`; tests `:310-403`). |
| Pure metadata and plan | No DB/network/filesystem imports in seed-import; pure metadata excludes bundle-only height maps/derived-mobile measurements. StableJson, sorted selected records and sorted upload keys support repeatability. Missing formats/defaults/preflights and pending mobile derivatives refuse/block. Classification covers the requested classes, subject to finding 2. Raw input hashes are retained except the defaults issue in finding 3. |
| Gate extraction | Diff inspection found the same byte/geometry/texture/PBR/origin checks and tolerances; mobile-vs-primary bounds moved into the helper with primary passed by the gate. Reasons still enter a Set and are byte-sorted (`gate.ts:423`), so check-order movement does not alter the report's reason order. Existing gate suites pass. No gate output regression was found in the diff. |
| 267-admitted S reproducibility | The code keeps the final-manifest argument, roles/leaves, limits and selection call shape and checks equality against the pinned report. Actual 267-record replay remains **unverified here** because real S files are absent, as implementer evidence already states; this is an explicit 05b-3 prerequisite, not a claimed pass. The synthetic expected report is generated by the same current gate (`testing/seed-synthetic.ts:69-90`), so its roundtrip alone is not independent old/new parity evidence. |
| Canonical-leaf move | `src/canonical-leaves.ts` is the former worker function unchanged, including input order and mismatch error. All three worker consumers now import it from the package. The generated JSON is separately sorted; equality with the seed-derived sorted set is tested. Worker tests pass. |
| Entry isolation | `index.ts` exports only the small leaf helper, not seed-import/seed-data. The new subpath and tsup entry are correct. Read the existing dist entry/shared chunk: embedded defaults/data are in seed-import, not the root entry's dependency chunk. No rebuild was run in this review. Test limitation: `seed-import.test.ts:725-770` conditionally skips dist assertions when absent and scans entry files rather than the reachable chunk graph; a future shared-chunk regression could evade that assertion. A graph-level assertion after the normal build is recommended. |
| Python export | Fixed owner-home alias roots, source symlink/static path checks, regular-file checks, manifest/report byte hashes, per-file hash/size pass before output, a second copy-time hash check, bounded streaming and sorted regular-only deterministic USTAR are implemented. No network/subprocess/sudo call exists. Existing output refuses; failure cleanup is limited to its fresh output paths. Finding 1 prevents an unconditional root-preservation claim. Ancestor checks are lstat/path-based rather than descriptor-relative; they do not establish race-proof containment if another process swaps parent directories during the run. |
| Test quality | Useful real embedded pin checks, strict mutation cases, RFC/golden values, classification coverage, generated-module check and source-isolation tests. Python tests are synthetic and cover static symlinks, bad hashes/sizes and a copy-time mutation. Findings 1–2 are missing negative cases; finding 4 is a vacuous assertion. No Python test execution is claimed by this review. |

## Listed deviations

| Implementer deviation | Review decision |
|---|---|
| 1: defaults cover 88 object leaves, not only 66 selected | Accept: deterministic pinned superset, and selected categories must have rows. No pricing research claim. |
| 2: vendor block and SAM/fixture description | Accept for pure-plan scope; presentation copy remains an owner/05g review item. No licence/attribution text is dropped from member metadata. |
| 3: fifth primary argument / nullable origin in asset helper | Accept: preserves the gate's checks; the later mobile stage must supply primary for the bounds comparison. |
| 4: three worker consumers updated for leaf helper move | Accept: exact moved implementation and passing worker suite. |
| 5: additional upstream/pending-id pins | Accept: stricter chain; real S replay and post-scp hashes remain a prerequisite before operation. |
| 6: magic bytes here; sharp cross-check in worker stage | Accept for the pure package; magic alone is not claimed to decode/validate an image. |
| 7: snapshot shape and verified-only plan input | Metadata-only mode can wait for 05b-3; snapshot invariant gap requires finding 2's fix. |
| 8: upload/apply-only classes deferred; licence refusal at verify | Accept: object_exists_different and plan_stale belong to later I/O parts; verify-level licence rejection is fail closed. |
| 9: tools sha list deferred to reviewed committed pack | Accept provided it is generated and verified before owner export/pack execution; not permission to run an unpinned tool. |
| 10: pending mobile items BLOCK until stage supplies derivatives | Accept: follows D7; no NULL-mobile bypass. |
| 11: unrelated agents' files | Excluded; no claim about their correctness. |

## Checks actually run

| Command | Result |
|---|---|
| `pnpm --filter @keyif/catalog-manifest test` | Exit 0; 6 files, **240 tests passed**. |
| `pnpm --filter @keyif/catalog-manifest typecheck` | Exit 0. |
| `pnpm --filter @keyif/worker test` | Exit 0; 16 files, **178 tests passed**. |

Additional reads/hash arithmetic only: defaults raw vs stable JSON digests and existing dist imports/markers. No build, Python
suite, real export, S replay, DB, network or server check was run. Failure scenarios above are source-traced, not executed
against real asset paths. Fix findings 1–3 and strengthen finding 4, then rerun the same cheap suites plus targeted synthetic
regressions in the implementation's normal validation flow before accepting 05b-1.


## Verification — 2026-10-28

**Final verdict: APPROVE (05b-1 review fixes).** Independently reread the four corrected implementation/test files and the
validation document's Review fixes section. Findings 1–4 are resolved; the historical verdict above records the original review.

| Finding | Verification |
|---|---|
| 1 | PASS — `export-cv2-05b.py:223-232` cleans the full output path and refuses component-wise containment under every asset root before output creation. `test_export_cv2_05b.py:281-301` covers children/grandchildren of all four roots, existing roots, allowed prefix siblings and bad final components; refusal helpers check unchanged roots/no output. |
| 2 | PASS — `seed-import.ts:895-900` checks both bound productId and model.productKey before NOOP, returning CONFLICT binding_inconsistent. `seed-import.test.ts:501-533` varies each identity independently, checks digest drift and preserves a consistent NOOP. |
| 3 | PASS — `seed-import.ts:498-499` carries the verified raw defaults hash; `:743,951` reuse it for metadata/plan. `seed-import.test.ts:131-143` checks real embedded bytes and injected pins, both output hashes, and that the canonical digest differs. |
| 4 | PASS — `seed-import.test.ts:215-224` now requires selection_count_mismatch; successful verification can no longer satisfy the assertion. |

Checks actually executed after fixes:

- `pnpm --filter @keyif/catalog-manifest test`: exit 0, 6 files, **242 passed**.
- `pnpm --filter @keyif/catalog-manifest typecheck`: exit 0.
- `python3 -m pytest tools/catalog-cv2/test_export_cv2_05b.py`: unavailable (`No module named pytest`).
- Authorised fallback `python3 -I -B -m unittest discover -s tools/catalog-cv2 -p test_export_cv2_05b.py`: exit 0, **26 passed**.

No new regression found in the fixes reviewed. The original limits remain: real 267-record S replay is a 05b-3 prerequisite;
path-based ancestor checks are not a race-proof descriptor-relative sandbox. This approval does not claim those checks ran.
Only this Verification section was written; no implementation changes, DB/network/server action or commit.
