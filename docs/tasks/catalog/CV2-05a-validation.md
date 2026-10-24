# CV2-05a — review-fix validation

Date: 2026-10-24. Orchestrator: **Claude** (%29); implementation: Codex (%30).
Base HEAD: `d0fb201`. Status: **ready for review**, uncommitted.

Reviews: independent **Code Reviewer** and independent **security** reviewer, both approve after fixes
as reported by the orchestrator. This run applies `CV2-05a-review-fixes.md` S1–S10, C1–C9 and its
missing tests. No new independent re-review is claimed; no subagents were started.

## Applied fixes

| Items   | Result                                                                                                                                                                                                                                                                                                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1      | GLB allocation preflight before NodeIO: required bufferViews, bounded accessor products/strides/offsets, sparse rejection, extension allow-list, cumulative 64MiB bufferView/accessor/meshopt budgets, 150,000 referenced vertices. Iterative JSON walk caps depth at 64 and nodes at 100,000. Each image/model runs in a child with 256MiB V8 old-space and a 10s timeout. |
| S2, S6  | Every component is lstat-checked; final file must be regular and have nlink=1. Open uses O_NOFOLLOW and O_NONBLOCK, followed by fstat/realpath/inode/size checks.                                                                                                                                                                                                           |
| S3–S5   | Inputs are recorded using normalized root-relative paths; backslashes are rejected. Per-file failures become `{path,error:code}` and block that record. Native fs/decoder/JSON errors are sanitized without path-bearing causes or input snippets.                                                                                                                          |
| S7      | JPEG/PNG/WebP only; embedded GLB texture MIME uses the same allow-list.                                                                                                                                                                                                                                                                                                     |
| S8      | Worker ESLint retains root rules and restricts config/db/storage/queue plus pg, net/http(s), undici and global fetch. Transitive AST import-graph test includes the child entrypoint and rejects dynamic imports/require/fetch.                                                                                                                                             |
| S9      | Flag values beginning with `--` are rejected.                                                                                                                                                                                                                                                                                                                               |
| S10, C6 | Preflight all targets absent, stage all content in new 0600 temp files, exclusively reserve targets, then rename. Cleanup handles failures without overwriting existing files.                                                                                                                                                                                              |
| C1, C2  | Dry-run exit is `seedAdmissible ? 0 : 2`; unselected quarantine is normal. Selection is a validated, exact-byte-hashed `--selection` input. Creation occurs only in explicit `emit-selection` mode.                                                                                                                                                                         |
| C3      | Role entries use role/mounts/defaultMount/originRules; the six multi-mount defaults and allowed mounts follow the orchestrator decisions. Fixture/SAM source facts take precedence over defaults, disallowed mounts block. All 96 canonical leaves are covered exactly.                                                                                                     |
| C4      | SAM approved_nominal and fixture generator_params require dedicated input kinds, exact-byte evidence hashes and matching identity/values. Source lists cannot satisfy them.                                                                                                                                                                                                 |
| C5      | Explicit vocabulary: ok, review, budget_failed; every other token is unknown. Producer aliases are not guessed.                                                                                                                                                                                                                                                             |
| C7, C8  | Debranding checks descriptions too. At least two distinct images must each qualify at 800px short edge; smaller extras are allowed but do not count.                                                                                                                                                                                                                        |
| C9      | canonicalLeaves and explicit handoff SHA-256 are required gate parameters; handoff filenames carry no authority.                                                                                                                                                                                                                                                            |

Ceiling/surface origin conventions remain null where none were handed over and therefore block
admission. Opening/material roles remain staged. ABO scale evidence is dataset-attested unchanged
scale, not proof of physical dimensions. Front/appearance remain attestations; near-duplicate images
are not detected. Primary/mobile budgets and source/photo licence separation remain independently checked.

## Checks actually executed

All pnpm checks used `pnpm --config.verify-deps-before-run=false` to prevent implicit dependency repair.
The final commands below all exited 0. Logs and dry-run outputs are under `/tmp`, mode 0600.

| Scope             | Command after that prefix                                            | Result                    | Log                                         |
| ----------------- | -------------------------------------------------------------------- | ------------------------- | ------------------------------------------- |
| Package build     | `--filter @keyif/catalog-manifest build`                             | ESM/CJS/declarations PASS | `/tmp/cv2-05a-review-package-build.log`     |
| Package typecheck | `--filter @keyif/catalog-manifest typecheck`                         | PASS                      | `/tmp/cv2-05a-review-package-typecheck.log` |
| Package unit      | `--filter @keyif/catalog-manifest test`                              | **87 passed**             | `/tmp/cv2-05a-review-package-tests.log`     |
| Worker build      | `--filter @keyif/worker build`                                       | PASS                      | `/tmp/cv2-05a-review-worker-build.log`      |
| Worker typecheck  | `--filter @keyif/worker typecheck`                                   | PASS                      | `/tmp/cv2-05a-review-worker-typecheck.log`  |
| Worker unit       | `--filter @keyif/worker test`                                        | **5 files / 46 passed**   | `/tmp/cv2-05a-review-worker-tests.log`      |
| Lint              | `exec eslint packages/catalog-manifest apps/worker --max-warnings 0` | PASS                      | `/tmp/cv2-05a-review-lint.log`              |
| Diff              | `git diff --check`                                                   | PASS                      | terminal                                    |

Added regression coverage: role keys equal actual seed tree leaves; orchestrator mount defaults;
SAM review candidates unselected; selected opening blocks bundle; missing description alone; description
debranding; qualifying images with smaller extras; shuffled source/family/curated inputs serialize
identically; negative back-bottom/opening-bottom-centre origins; missing/wrong-kind scale evidence;
explicit handoff identity independent of filename; captured inspection errors block admission;
synthetic CLI selection bootstrap/dry-run/revision mismatch and deterministic repeated output;
allocation/sparse/extension/vertex/meshopt/depth rejection; child timeout; FIFO/hardlink/SVG rejection;
embedded unsupported texture MIME; normalized paths and sanitized errors; output preflight/staging cleanup.
Existing worker tests and prior gate boundary tests also pass. No DB-backed tests were selected.

## Synthetic dry-run

Executed `node /tmp/cv2-05a-review-synthetic-run.cjs` against the compiled CLI; runner exited 0.
It writes only synthetic facts and input contracts, not claims about actual assets.

- Explicit selection bootstrap: exit 0.
- One complete selected ABO record plus one unselected SAM review record: dry-run exit **0**,
  `seedAdmissible=true`, selectedCount=1, quarantine=`renoda-sam3d:review`.
- Changed selection revision/record list: exit **2**, `selection_mismatch`, seedAdmissible=false.
- Two identical runs produce byte-identical manifest/report/registry artifacts; all files are 0600.

Evidence: `/tmp/cv2-05a-review-synthetic-evidence.json` and
`/tmp/cv2-05a-review-synthetic-run.log`. Retained inputs/outputs:
`/tmp/cv2-05a-review-synthetic-q8kkq2/`. Evidence contains the exact CLI argument arrays.

## Real-list dry-run, no processed facts

Executed `node /tmp/cv2-05a-review-real-run.cjs` against the rebuilt CLI; runner exited 0.
The runner copies exact input bytes into a private `/tmp` root so generated selection remains under
the explicit input root and outside the repository. Original inputs are never modified. It runs
`emit-selection` once (exit 0), then `dry-run --selection selection.json` twice (exit **2** each).
No real model/photo paths or processed facts are supplied.

| Observed input/result        |             Count |
| ---------------------------- | ----------------: |
| ABO mapped models            |             7,515 |
| Frozen families              |             4,779 |
| Curated ABO representatives  |               215 |
| SAM sources                  |                33 |
| Normalized / blocked         | 7,548 / **7,548** |
| Admitted                     |             **0** |
| Selected / selected blockers |     245 / **245** |

Every record contains `facts_missing`; seedAdmissible=false. All processed statuses remain unknown.
Selection contains 215 ABO + 30 SAM candidates; three SAM review sources are excluded. The absent
36-fixture manifest is not invented. The handoff's 53 ABO budget failures await actual processed
statuses; no failed IDs or expected totals are hardcoded in product code.

Taxonomy blockers derived from inputs: kirlent 222 (4 selected), eviye 1 (0 selected), opening perde
17 (3 selected), opening stor 1 (1 selected). All 33 SAM remote photos remain uninspected; no fetch.

Evidence: `/tmp/cv2-05a-review-real-evidence.json`, `/tmp/cv2-05a-review-real-run.log` and
`/tmp/cv2-05a-review-real-h0Myba/`. Both repeated manifest/report/registry sets are byte-identical,
all input/output/log files there are 0600. Evidence records the exact CLI argument arrays and hashes.
Selection exact-byte SHA-256: `cc6fdde718603517113ca478d92a4bb16126f871e8e4ade9bfefce27f2864235`.
Asset byte totals are zero because real assets were not inspected.

Original A-owned input SHA-256 values, verified unchanged against the pre-implementation baseline:

- mapped: `0cfd7fb1154101e6a4500e1bae71fdafc9f657ea35c9741bd1f203b5f4492da6`
- families: `9c937870a06b6b4514bc6a2fa18e71b3fb62a344c79cf74b2e5228de01e462ec`
- curated: `7bc36e98c86ae7b898529116af50d0fdd5783f0788142756a47b1e35108ad4b9`
- SAM: `6cc84520aab100ee65805bbf373855a6d6a5db389d1940a9d1e7d3ccdf86e79a`
- handoff: `e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea`

## Scope and limits

No install was run during this review-fix pass. The earlier explicitly authorized single
`pnpm install --prefer-offline` reused pinned cache (`downloaded 0`). Lockfile remains **22 added
lines only**: new workspace package importer and worker workspace link; no third-party resolution
change. Zod remains 4.6.1.

A's handoff and assets are untouched. No API/web/mobile/seed entrypoint/schema/migration changes,
DB/storage/R2/SSH/ai-server/network calls, service changes, paid call, commit, push, PR or deploy.
No real asset, physical scale, orientation, appearance or licence sufficiency was verified.
The child heap cap is a V8 old-space limit, not an OS total-RSS limit; output staging is not an atomic
multi-file transaction; path checks assume a stable owner-controlled root, not adversarial directory
replacement. These limits do not change the fail-closed admission policy.
