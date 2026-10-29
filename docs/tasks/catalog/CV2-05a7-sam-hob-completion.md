# CV2-05a7 — Complete 13 SAM items and 2 fixture hobs as a supplement to A's final-v1

ClickUp z8tj1hpghp. Date 2026-10-26, revised 2026-10-27. Status: **spec/runbook, architect APPROVE WITH
CLARIFICATIONS. C1–C15 are folded into the body below. Nothing has run on the server and nothing is
committed.**

**Pinned inputs.**
- Owner decisions: CV2-05a5 §4; CV2-05a6 (`CV2-05a6-sam-equivalents.json`, committed in 90cbd56, sha256
  `bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2`).
- A's final-v1: `final-manifest-v1.jsonl`
  `0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f`,
  `COMPLETED.json` `acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b`
  (full digests verified by the orchestrator's K9 server inspection).
- B adapter: committed in 41a835d (K1 overrides, K8 `--equivalents`, C9 vocabularies).

The M8 worktree is read only.

## 0. Outcome and boundaries

- **Output: a supplement bundle.** Location: `~/catalog-assets/cv2-05a7-20261026/supplement-v1/` on the
  ai-server. It uses A's `keyif.a09-final/1` schema, A's six file names and its own `COMPLETED.json`. It
  always holds all 15 records:
  - the 13 SAM items quarantined for `a02_fit_failed`;
  - `fixture-hob-ceramic-60` and `fixture-hob-gas-60`.

  A record that fails any gate stays `quarantined` with its reasons. Nothing is forced to `accepted`
  (C7). B consumes the supplement next to final-v1 (§7).
- **Not in scope.** `roller-blind`, which is stretchable, and the doors, windows and oven.
- **Rules.**
  - All server work goes through the owner's SSH pane (%31). No sudo.
  - Nothing reads or writes `~/renoda-veri`. Tools refuse any realpath under it.
  - No paid endpoints and no fal.ai calls. No container has a network.
  - No DB, Redis, R2 or live writes.
  - Every stage writes to a fresh, exclusive directory.
  - Only committed files are uploaded (C9).
- **Owner rule (SAM).**
  - Scale every model **uniformly** by the approved `s`. Never stretch; never reject by a percentage.
  - The catalogue dimensions are the measured final bounds rounded to 1 mm (A's `approved_nominal`).
  - The equivalent product is a reference that B supplies via `--equivalents` (K8), never through A's
    records (C1).
  - **C14:** equivalent-product names, brands and URLs are internal reference data. They are never used as
    a public product name, brand or image.

## 1. Per-item contract

The `category` column is what the **pre-A-04 A-01 metadata** declares as `category_slug` (C5). That
metadata reaches A's record through the final A-01 lineage. B's `sam3d-sources.json` is never edited.

"+S" means the A-04 rationale carries the hint `SURFACE` (D9, A's microwave precedent). A's builder then
emits `mount: surface`, because the category role in A's pinned `category_roles` allows only `surface`.

The room column gives the `render-room-cv2.py` scene kind (C6).

| id | category | s | anchor | room scene |
|---|---|---|---|---|
| basin-countertop-rect | **lavabo** (K1 row) | 0.9512 | FLOOR+S | bath_counter |
| basin-pedestal | lavabo-dolabi | 0.9259 | FLOOR | bath_floor |
| bin-steel-50l | kutu-sepet | 1.0267 | FLOOR | kitchen_floor |
| coffee-machine-espresso | kucuk-ev-aleti | 0.9250 | FLOOR+S | kitchen_counter |
| coffee-maker-drip | kucuk-ev-aleti | 0.8158 | FLOOR+S | kitchen_counter |
| fan-tower | vantilator | 0.8962 | FLOOR | living_floor |
| faucet-basin | batarya | 0.7061 | FLOOR+S | bath_counter |
| hob-ceramic-77 | ocak | 0.9896 | FLOOR+S | kitchen_counter |
| hob-induction-portable | ocak | 0.9919 | FLOOR+S | kitchen_counter |
| split-ac-indoor | klima | 1.0658 | WALL | living_wall (top ≈ 2.1 m) |
| toaster-oven | kucuk-ev-aleti | 1.1599 | FLOOR+S | kitchen_counter |
| tv-40-stand | televizyon | 0.9891 | FLOOR+S | tv_unit |
| water-heater-instant-3l | termosifon | 0.8899 | WALL | bath_wall (centre ≈ 1.5 m) |
| fixture-hob-ceramic-60 | ocak | — | FLOOR+S | existing fixture room render |
| fixture-hob-gas-60 | ocak | — | FLOOR+S | existing fixture room render |

**K1 row.** `basin-countertop-rect` is the only A-vs-B category difference, so it gets one row in B's
`category-overrides-r3.json`: `{sourceId, categorySlug: "lavabo", winner: "a", reason: "owner/orchestrator
2026-10-26 D3"}`. The other slugs equal B's mapping.

**R1 checks.** A's pinned `category_roles` (`catalog:a09-20261026/control-v1/category-roles.json`) must have
the mounts `lavabo`, `batarya`, `kucuk-ev-aleti` and `ocak` = `[surface]`, and `televizyon` must include
`surface`. Otherwise STOP.

**Hobs.**
- Category `ocak`, mount SURFACE on a CV2-08b carrying host. The origin is `editor_bbox_bottom_center`, so the
  bottom plane sits on the host top. Front is +Z.
- `binding_class: ordinary_product`. The rationale cites the owner decision (CV2-05a5 §4) and replaces
  `builtin_unresolved`. Recessed mounting stays in CV2-09.
- Pre-A-04 pins (from A's approved cohort contracts):

  | hob | primary | A-01 receipt | A-03 view |
  |---|---|---|---|
  | ceramic | `a01-20261023/fix3-results-v1/run-01/fixture-hob-ceramic-60/primary.glb` `871aef06…2e3e` | `82ff7f42…008a` | `a03-20261023/render-fix3-v1/…` `601c8654…2d89` |
  | gas | `a01-20261023/curated-inspection-results-v1/run-01/fixture-hob-gas-60/primary.glb` `3fe63153…4ed9` | `a8bc14d4…a19fa3` | `a03-20261023/render-cohort-v1/…` `29006c84…291e` |

- A-04 is expected to translate both by about (0, 0, −0.26).
- Room images default to the existing fixture renders. `render-room-cv2.py` is used for a hob only if the
  owner holds that image at G2 (C6).

## 2. Spec design (S1–S9)

### S1 — Scale tool

A's `fit-nominal.mjs` cannot take an explicit scale. Its `fitScale` would also quarantine `tv-40-stand`
(11.1 %) and gate every output at 10 %. So there is a new B tool, `fit-explicit-scale.mjs`, recipe
`cv2-05a7-explicit-uniform-v1`.

- **Reuse.** It imports the pinned `fit-nominal.mjs` and reuses its exported `parseGlb`, `supported`,
  `contentSnapshot`, `geometry` and `sha256`.
- **Transform.** It reimplements only `transform`: one wrapper node `cv2-05a7-uniform-scale` with scale
  `[s,s,s]` at the original origin.
- **Checks kept from A-02.** All of them: wrapper shape, content snapshot, node transforms and parents,
  bounds = source×s, and the same attachment side (the mount comes from the A-02 receipt metadata).
- **Fail-closed conditions.** Only these:
  - an unsupported GLB;
  - a preservation or attachment failure;
  - `s` ≠ the CV2-05a6 value, or `s` outside [0.5, 2];
  - the identity check: per axis, `round_mm(final)` must be within 2 mm of CV2-05a6 `finalDims` (D2).

  None of these is a percentage gate.
- **Receipt.** It records its own sha, the `fit-nominal.mjs` sha, the equivalents sha (`bdc60dc9…`),
  `scale`, `source_basis`, source and final bounds, the measured mm, the delta to `finalDims`, and the
  residual against the equivalent as information. `import_ready` is false.

### S2 — Source GLB

The source comes from the A-02 receipt `a02-20261023/batch33-results-e1/<id>/receipt.json`. Its
`results.jsonl` digest must equal its pin in final-v1 `INPUTS.json`.

- The default is `source_basis: a02_source` (`source_path`/`input_sha256`). It requires the unrounded
  `source.dimensions` to match CV2-05a6 `modelDims` within 0.6 mm per axis.
- **`toaster-oven`** was A-02 *staged*. When its `final.dimensions` match `modelDims`, the source is the
  A-02 `staged.glb` (`output.sha256`, checked with A's `verifyReceipt`) and the basis is
  `source_basis: a02_staged` (C7). Otherwise the source/source-dimensions rule above applies.
- If nothing matches: STOP.

### S3 — Reused A chain (unchanged, pinned CLIs called directly)

The chain per item:
1. scale;
2. A-01 `prepare.mjs` repair;
3. A-03 `decode-evidence.mjs` (only if meshopt is present) + `render-evidence.py`;
4. G1;
5. A-04 `normalize-origin.mjs`;
6. final A-01 `prepare.mjs` repair (primary bytes must be preserved);
7. final A-03 render + `render-room-cv2.py`;
8. G2.

A's batch wrappers hard-code their trees and item sets, so they are not reused.

**Metadata (C5, C9).**
- Pre-A-04 A-01 rows: `schema_version`, `source_id`, `source_path`, `input_sha256`, `name`,
  `source_kind: sam`, `category_slug` (§1), `mount`, `import_ready: false`, and `cv2_05a7_lineage`
  `{scale_receipt_path, scale_receipt_sha256, scale, source_basis, equivalents_sha256}`.
- Final A-01 rows copy A-06 `build_rows`: the original A-01 metadata plus `a04_lineage` (`receipt_path`,
  `receipt_sha256`, `action`, `translation`, `anchor`, `pre_a04_input_sha256`).

### S4 — Stage contract (C7)

- **Exit codes.** An item that ends quarantined or failed is an *outcome*. Its terminal receipt is written
  and the stage exits 0. A stage exits non-zero only on an infrastructure or integrity failure: a tool,
  image or input hash mismatch, a changed source, a non-exclusive output or a crash.
- **Item set.** Each stage takes its items from the previous stage's `SUMMARY.json`, pinned by
  `--previous-sha256`: the items that passed there. The final SUMMARY lists every one of the 15 ids with
  its last stage and outcome.

### S5 — Human gates written by tool (D6, C11)

Nothing is auto-accepted. The orchestrator turns the owner's chat decisions into a decisions JSON. That JSON
is shown on the private phone contact sheet and committed. Its sha is pinned in the command.

- **G1 (front and anchor).**
  - Command: `contracts approve --pending <file> --pending-sha256 <sha> --decisions <g1.json>
    --decisions-sha256 <sha>`.
  - It changes only `root_approval: approved`, `placement_evidence.approved`/`front_evidence.approved: true`,
    `reviewer: "owner (Ulaş)"` and a dated rationale. Every other byte is identical.
  - It then imports the staged `normalize-origin.mjs` `contractReason` in the pinned worker container (no
    network) and requires `null` for every approved row.
  - Ids not approved get no row.
- **G2 (final look).**
  - Command: `ledger --decisions <g2.json> --decisions-sha256 <sha>`.
  - It writes A's ledger shape `{rows:[{source_id, primary_sha256, appearance_decision, reviewer, decided_at,
    render_receipt_sha256, room_receipt_sha256, note}]}`.
  - Each row is bound to the final primary sha and the final render and room receipt shas.
  - A hold or fail keeps the record quarantined.

### S6 — Supplement builder `build-cv2-05a7-supplement.py` (C2, C3, C8, C9)

The builder subclasses A's `Builder`, so every A gate runs unchanged.

1. **Loading.** It reads the staged `build-a09-final-manifest.py` bytes **once** and requires sha
   `f51e3819…556f` (U2). It then executes those same bytes into a module namespace.
2. **Interface check.** It requires `Builder.__init__`/`build_record`/`build`/`make_scale_files`, `Store`,
   `publish`, `encode`, `digest`, `need`, `GateError`, `SCHEMA`, `DROPS`, `CLOCK` and `VANITY`. Otherwise it
   exits `a_builder_interface_changed`.
3. **Constructor.** It takes the 15-id list as a parameter. After `super().__init__`, which keeps the
   285/267 pin checks:
   - `self.universe` = those 15 rows, deep-copied with `partition: "cv2_05a7_completion"`;
   - `self.final` is extended from the `cv2_05a7_a01` input with A's checks (`sid not in self.final and sid
     in self.universe`, else `final_identity_conflict`);
   - for the two hobs, the effective fixture kind becomes `hob_surface_cv2_05a7`. That only clears the
     binding exclusion; `params` are unchanged.
4. **`build_record` override.** Post-processing runs here, before `build()` encodes anything. Every artifact
   it reads goes through `self.s.read`/`self.s.artifact` and is appended to the record's `sourceArtifacts`
   (C2).
   - **Scale lineage (C9).** All of these must hold:
     - the scale receipt's output sha == the pre-A-04 A-01 `input_sha256`;
     - the scale source sha == the A-02 source or staged sha, per `source_basis`;
     - `scale` == the CV2-05a6 value;
     - the receipt cites the equivalents sha `bdc60dc9…`.

     Otherwise the record gets reason `cv2_05a7_scale_lineage_broken`. This code is added to B's
     `A09_EVIDENCE_REASONS`.
   - **Modifications added:**
     - `cv2_05a7_uniform_scale` (scale receipt) for SAM;
     - `cv2_05a7_surface_binding` for the hobs. It cites the committed copy of
       `CV2-05a5-final-manifest-adapter.md` (§4) under `control-v1/`.
   - **Mobile reason (C3).** The field and the `mobile_missing` flag detail are set together:
     - a final A-01 warning `MOBILE_DERIVATIVE_FAILED` → `MOBILE_DERIVATIVE_FAILED`;
     - only `MOBILE_VALIDATION` warnings → `NOT_PRODUCED`. This blocks in B and is reported to the owner.
   - **No `referenceDimensions.equivalentProduct` (C1).** A's `a02Target` reference stays.
5. **`build()` override.** It calls `super().build()`. The report's universe line reads
   `Universe: 15 (CV2-05a7 supplement)`. `publish` writes the files and `COMPLETED.json` exclusively.
6. **Modes.** `--make-pack`, `--check` (read-only) and `--output-root`.

### S7 — Supplement pack `keyif.a09-build-inputs/1` (C10)

`--make-pack` reads A's `a09-20261026/control-v1/build-inputs.json`. That file's sha must equal the
`input_pack` entry in final-v1 `INPUTS.json`; if no such entry exists, STOP (U6). The pack it builds:

- **`inputs`:** all of A's REFs, byte-identical, plus:
  - `cv2_05a7_a01` — final A-01 `results.jsonl`;
  - `cv2_05a7_scale` — the scale `SUMMARY.json`, which cites every receipt;
  - `cv2_05a7_equivalents` — the CV2-05a6 JSON;
  - `cv2_05a7_owner_decisions` — the CV2-05a5 adapter doc copy.
- **`visualLedgers`:** A's two ledgers plus ours.
- **`rootReviewCoverage`:** A's, unchanged.
- **`renderReceipts`:** the final A-03 receipt per id.
- **`a09cReceipts`:** the 13 room receipts.
- **`images`:**
  - SAM: the studio image only, `~/seed-sam3d/out/<id>-studio.png` (D8). The room image comes only from its
    receipt.
  - Hobs: the fixture studio and room renders (fix2 > fix > base), or the G2-requested B room render as
    `room_render` CC0/Renoda.
- **`modifications`, `overrides`:** none.
- **`samModelLicence`:** A's object, with `changes` extended by "uniformly scaled to an owner-approved
  equivalent size".
- **`samTermsEvidence`, `metaLicenceUrl`, `falTermsUrl`:** A's.

### S8 — Room renderer `render-room-cv2.py` (C6, D4; own hash row)

A reviewed copy of `render-sam-room.py`. It imports the hash-checked staged `render-evidence.py`.

- **Unchanged:** the integrity checks (Blender 4.2.3, source hash before and after, model and material
  unchanged, exact bounds, decoded PNG) and the output: one 1600×1200 PNG plus `scene.json`.
- **Changes:**
  - new scene kinds `bath_counter` (vanity + bath tile) and `tv_unit` (a low TV cabinet);
  - category wall heights: `klima` top ≈ 2.1 m, `termosifon` centre ≈ 1.5 m;
  - everything else as A's renderer.
- **Receipts:** the exact A-09c shape (`source_sha256`, `image_path`, `image_sha256`, `width`, `height`,
  `licence: CC0-1.0`, `author: Renoda`, `source_hash_unchanged`, `model_unchanged`,
  `status: rendered_pending_review`) plus `renderer_sha256`.
- **First use is a synthetic check.** It renders synthetic box GLBs for every scene kind on the server, and
  the owner looks at them before any real item (05a7a2).

### S9 — Provenance (D-rules, C14)

- **Model licence:** `LicenseRef-Meta-SAM`.
- **Source photo:** the CC-BY credit is kept verbatim in `photoProvenance`. The photo is never fetched or
  published.
- **Renders:** CC0-1.0/Renoda.
- **Fixture hobs:** CC0/Renoda.
- **Hashes:** every gate, owner decision and committed upload is cited by sha. `HASHES.txt` records each
  uploaded file's git blob and sha256.
- **Blender:** only a containerised tool, never shipped.

## 3. Tools (copied on the server from A's reviewed dirs; every hash rechecked)

| tool | sha256 | server source |
|---|---|---|
| prepare.mjs | 88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90 | a01-20261023/tools-reviewed-r5 |
| normalize-origin.mjs | bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3 | a08b-20261025/tools-reviewed-v1 |
| decode-evidence.mjs | db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0 | a03-20261023/tools-reviewed-e3 |
| render-evidence.py | 2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632 | a03-20261023/tools-reviewed-e3 |
| keyif-a01-runtime.json | 5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84 | a03-20261023/tools-reviewed-e3 |
| fit-nominal.mjs | 4fe5df0f7eb3d40c4bbf6bf6ae3da1efb0345428f126511457c5e722c83fd946 (= A-02 receipts' `tool_sha256`, U1) | a02-20261023 tools dir |
| build-a09-final-manifest.py | f51e38193e63c53ba6f5a1b08a15da7748701566981ee21cb44bc97fe940556f (U2) | a09-20261026/tools-reviewed-v1 |
| B: fit-explicit-scale.mjs, run-cv2-05a7.py, render-room-cv2.py, build-cv2-05a7-supplement.py, cv2-05a7-base-expectations.json | set at review | committed `tools/catalog-cv2/` |

**Lists and images.**
- `tools/catalog-cv2/cv2-05a7-tools.sha256` lists every row above. **Its own digest is a literal** in R0
  and R1.
- Images: worker `sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac` (module
  `/app/worker/dist/glb.js` `0efd1ec8…b5a9`); Blender 4.2.3
  `sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163`.

**`run-cv2-05a7.py` subcommands.** `discover` (read-only), `preflight`, `start` (writes the internal `scale` stage), `a01-pre`, `render-pre`,
`contracts pending|approve`, `a04`, `a01-final`, `render-final`, `room`, `ledger`.
- It hard-codes the tool digests, the 15 ids, the §1 table and the base-expectations digest.
- Containers are named, with at most 2 concurrent. The watchdog allows 180 s for worker/A-03 steps and
  900 s for room renders, then runs `docker stop --time 5` and `kill`.
- It re-hashes every input before and after each container.

**Container flags (C13).** The wrapper builds the argv itself and asserts it contains no `--privileged`, no
`docker.sock` mount and no env forwarding.
```
docker run --rm --pull=never --name <unique> --user <uid>:<gid> --network=none --ipc=none --read-only \
  --cap-drop=ALL --security-opt=no-new-privileges --cpus=2 --memory=2g|3g(A-01) --pids-limit=128 \
  --memory-swap=2g|3g(A-01) --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m --env HOME=/tmp \
  --mount type=bind,src=X,dst=X,readonly …  (tools dir, inputs, source GLBs: always readonly) \
  --mount type=bind,src=<new stage dir>,dst=<same> --entrypoint node|blender <pinned image id>
```
Blender uses A-09c's limits: 2 CPU, 2 GiB, 128 PIDs, 900 s. Host uid must be nonzero. Swap is disabled
by setting `--memory-swap` equal to `--memory`. Captured stdout/stderr are bounded by the wrapper.
Only the new stage directory is writable on persistent storage; `/tmp` is a separate 256 MiB tmpfs.
The tmpfs cap does **not** cap the bind-mounted stage directory: model copies, decoded GLBs, PNGs,
receipts and failed attempts consume host disk. Check `df -h` before each stage and retain enough free
space for its new outputs plus the retained previous/failed attempts; stop and report if insufficient.
No automatic deletion or pruning is permitted.

## 4. Server layout

`BASE=~/catalog-assets/cv2-05a7-20261026` (root alias `catalog`).

| path | contents |
|---|---|
| `~/catalog-assets/cv2-05a7-incoming-v1/` | scp drop |
| `BASE/tools-reviewed-v1/` | staged tools |
| `BASE/control-v1/` | equivalents, CV2-05a5 copy, base expectations, pending/approved contracts, G1/G2 decisions, ledger, pack |
| `BASE/scale-v1/` · `a01-pre-v1/` · `render-pre-v1/` | first half of the chain |
| `BASE/a04-v1/` · `a01-final-v1/` · `render-final-v1/` · `room-v1/` | second half |
| `BASE/supplement-v1/` | the bundle |

Nothing is resumed in place. The runner uses fixed `*-v1` stage paths and refuses an existing output
before creating anything. For a failed stage, the orchestrator first inspects it, confirms it has no
successful downstream consumers, then archives that **whole failed directory** with a manual `mv`
to a fresh, unused `*-failed-attempt-N` sibling (never delete it). Only then rerun the same command
with the same previous-summary pin. Do not archive or rename a successful stage referenced by later
receipts. If any downstream consumer exists, STOP and plan a fresh isolated run instead.

## 5. Delivery parts (C15)

- **05a7a — local B tools and synthetic tests.** `fit-explicit-scale.mjs`, `run-cv2-05a7.py` and
  `build-cv2-05a7-supplement.py`, plus `test_*.mjs`/`test_*.py`. The tests read A's tools read-only from
  `$KEYIF_A_TOOLS` and include:
  - explicit scale: no 10 % gate, the tv case, preservation tamper, the 2 mm identity, the toaster staged
    basis;
  - stage exit semantics and the previous-SUMMARY pin;
  - contracts approve: byte identity, and `contractReason` null;
  - the ledger binding;
  - pack construction;
  - the subclass interface check;
  - a golden test against the unmodified builder on A's synthetic 285/267 universe: the only allowed
    differences are the documented ones;
  - `selection_difference` stays informational;
  - the C3 mobile cases;
  - `cv2_05a7_scale_lineage_broken`;
  - no `equivalentProduct` is emitted.
- **05a7a2 — `render-room-cv2.py`.** Separate review, then the synthetic server visual check.
- **05a7b — B adapter (in parallel), §7.**
- **05a7c — server run.** R0–R5 with G1/G2, then R6 (dry-run + K9 parse of the supplement).
- **05a7d — selection revision 3.** Freeze it from the merged view (D7). Pin the K6 counts in
  `selection-policy.ts`/`fixture-policy.ts`. Re-pin K1 with the `basin-countertop-rect` row.

## 6. Runbook (05a7c)

**Paste rules (C12).**
- The orchestrator sends the literal text and Enter separately, and captures output to confirm.
- Each block is a subshell, so a STOP never closes the SSH shell.
- `REPLACE_…` values are guarded.
- Python always runs as `python3 -I -B`.
- Commands go through functions and arrays, never word-split strings.
- `set -o noclobber`.

**R0 — owner's local terminal (repo at a commit; scp only, no ssh mkdir).**
```sh
( set -euo noclobber; cd ~/projects/keyif-catalog-v2; L=tools/catalog-cv2
  case REPLACE_TOOLS_LIST_SHA in REPLACE_*) echo 'STOP: fill digest'; exit 1;; esac
  test -z "$(git status --porcelain -- "$L" docs/tasks/catalog)" || { echo 'STOP: uncommitted'; exit 1; }
  test "$(shasum -a 256 "$L/cv2-05a7-tools.sha256" | cut -d' ' -f1)" = REPLACE_TOOLS_LIST_SHA || { echo STOP; exit 1; }
  S=$(mktemp -d /tmp/cv2-05a7-up-XXXXXX); U="$S/cv2-05a7-incoming-v1"; mkdir "$U"
  for f in fit-explicit-scale.mjs run-cv2-05a7.py render-room-cv2.py build-cv2-05a7-supplement.py \
           cv2-05a7-base-expectations.json cv2-05a7-tools.sha256; do
    grep -q "  $f\$" "$L/cv2-05a7-tools.sha256" || [ "$f" = cv2-05a7-tools.sha256 ] || { echo "STOP: no row $f"; exit 1; }
    cp "$L/$f" "$U/"; done
  cp docs/tasks/catalog/CV2-05a6-sam-equivalents.json docs/tasks/catalog/CV2-05a5-final-manifest-adapter.md \
     docs/tasks/catalog/CV2-05a7-sam-hob-completion.md "$U/"
  (cd "$U" && shasum -a 256 -c --ignore-missing cv2-05a7-tools.sha256)
  git ls-files -s -- "$L" docs/tasks/catalog/CV2-05a{5-final-manifest-adapter.md,6-sam-equivalents.json,7-sam-hob-completion.md} > "$S/HASHES.git"
  scp -r "$U" "$INSPECT_HOST:catalog-assets/" && scp "$S/HASHES.git" "$INSPECT_HOST:catalog-assets/cv2-05a7-incoming-v1/" )
```

**R1a — server, read-only source/image inventory.** No file is created; full discovery follows staging in R1b.
```sh
( set -eu; C="$HOME/catalog-assets"; I="$C/cv2-05a7-incoming-v1"
  test ! -e "$C/cv2-05a7-20261026" || { echo 'STOP: base exists'; exit 1; }
  TL=REPLACE_TOOLS_LIST_SHA; case "$TL" in *REPLACE_*|''|*[!0-9a-f]*) echo 'STOP: fill tools-list digest'; exit 1;; esac
  test "${#TL}" -eq 64 || { echo 'STOP: tools-list digest must be 64 hex'; exit 1; }
  test "$(sha256sum "$I/cv2-05a7-tools.sha256" | cut -d' ' -f1)" = "$TL" || { echo STOP; exit 1; }
  (cd "$I" && sha256sum -c --ignore-missing cv2-05a7-tools.sha256)
  ls -d "$C"/a02-20261023/tools*; sha256sum "$C"/a02-20261023/tools*/fit-nominal.mjs \
    "$C/a09-20261026/tools-reviewed-v1/build-a09-final-manifest.py" "$C/a09-20261026/control-v1/build-inputs.json"
  for i in sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac \
           sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163; do docker image inspect -f '{{.Id}}' "$i"; done
  df -h "$C" )
```
`discover` in R1b prints JSON with:
- per id: the A-02 receipt basis and fields (U4), the `modelDims` match, `source_basis`, the studio PNG size
  (D8, U3);
- the hob pins;
- final-v1 COMPLETED and the manifest pin;
- for each of the 15 ids, the base status and reasons compared with `cv2-05a7-base-expectations.json` (C4);
- the `category_roles` checks (§1);
- the `input_pack` pin (U6);
- whether the `fit-nominal.mjs` sha equals the A-02 receipts' `tool_sha256` (U1).

Any mismatch: STOP and report.

**R1b — server staging with the literals R1a confirmed.**
```sh
( set -euo noclobber; C="$HOME/catalog-assets"; I="$C/cv2-05a7-incoming-v1"; B="$C/cv2-05a7-20261026"; T="$B/tools-reviewed-v1"
  A02T=REPLACE_A02_TOOLS_DIR; case "$A02T" in REPLACE_*) echo STOP; exit 1;; esac
  TL=REPLACE_TOOLS_LIST_SHA; case "$TL" in *REPLACE_*|''|*[!0-9a-f]*) echo 'STOP: fill tools-list digest'; exit 1;; esac
  test "${#TL}" -eq 64 || { echo 'STOP: tools-list digest must be 64 hex'; exit 1; }
  test "$(sha256sum "$I/cv2-05a7-tools.sha256" | cut -d' ' -f1)" = "$TL" || { echo 'STOP: tools-list mismatch'; exit 1; }
  mkdir -m 700 "$B" "$T" "$B/control-v1"
  cp "$I"/{fit-explicit-scale.mjs,run-cv2-05a7.py,render-room-cv2.py,build-cv2-05a7-supplement.py,cv2-05a7-tools.sha256} "$T/"
  cp "$I"/{cv2-05a7-base-expectations.json,CV2-05a6-sam-equivalents.json,CV2-05a5-final-manifest-adapter.md,CV2-05a7-sam-hob-completion.md,HASHES.git} "$B/control-v1/"
  cp "$I"/{cv2-05a7-base-expectations.json,CV2-05a6-sam-equivalents.json,CV2-05a5-final-manifest-adapter.md} "$T/"
  cp "$C/a01-20261023/tools-reviewed-r5/prepare.mjs" "$C/a08b-20261025/tools-reviewed-v1/normalize-origin.mjs" "$A02T/fit-nominal.mjs" "$T/"
  cp "$C"/a03-20261023/tools-reviewed-e3/{decode-evidence.mjs,render-evidence.py,keyif-a01-runtime.json} "$T/"
  cp "$C/a09-20261026/tools-reviewed-v1/build-a09-final-manifest.py" "$T/"
  chmod -R a-w "$T"; (cd "$T" && sha256sum -c cv2-05a7-tools.sha256)
  python3 -I -B "$T/run-cv2-05a7.py" discover --base "$B" --catalog-root "$C" --tools-list-sha256 "$TL"
  python3 -I -B "$T/run-cv2-05a7.py" preflight --base "$B" --tools-list-sha256 "$TL" )
```
Every list entry is staged as a regular file in `tools-reviewed-v1/`, including copies of the three
pinned control artifacts (expectations, equivalents and the CV2-05a5 adapter document). The originals
remain in `control-v1/` for input-pack provenance. Consequently the strict R1b `sha256sum -c` check has
no missing entries; it never depends on fallback path resolution. The runner verifies the full list
digest, every listed file, its own file hash and the exact tools-directory file set (list names plus
the list itself) before continuing. Missing, additional, symlinked or modified tools stop execution.

**Pass:** every check prints OK, discovery matches all pins, and `preflight` prints `{"success":true}`.

**R2–R4 — in a server tmux session.** First `tmux new-session -s cv2-05a7` in %31. Each command needs the
previous `SUMMARY.json` digest, which the orchestrator reads and fills in.
```sh
( set -euo noclobber; test -n "${TMUX:-}" || { echo 'STOP: run inside tmux'; exit 1; }
  B="$HOME/catalog-assets/cv2-05a7-20261026"
  pin() { case "$1" in *REPLACE_*|''|*[!0-9a-f]*) echo 'STOP: fill SHA-256 pin'; exit 1;; esac; test "${#1}" -eq 64 || { echo 'STOP: SHA-256 must be 64 hex'; exit 1; }; }
  TL=REPLACE_TOOLS_LIST_SHA; STAGE=REPLACE_STAGE; P=REPLACE_PREVIOUS_SUMMARY_SHA
  pin "$TL"; case "$STAGE" in *REPLACE_*|'') echo 'STOP: fill stage'; exit 1;; esac
  case "$STAGE" in start|a01-pre|render-pre|a04|a01-final|render-final|room) ;; *) echo 'STOP: use explicit G1/G2 blocks'; exit 1;; esac
  run() { python3 -I -B -u "$B/tools-reviewed-v1/run-cv2-05a7.py" "$@" --base "$B" --tools-list-sha256 "$TL"; }
  if [ "$STAGE" = start ]; then test "$P" = none || { echo 'STOP: start uses P=none'; exit 1; }; run start
  else pin "$P"; run "$STAGE" --previous-sha256 "$P"; fi )
```
- The orchestrator fills in both literals before each paste: `start` with `P=none`, then `a01-pre`, then
  `render-pre`. `start` is the dedicated scale command; there is no top-level `scale` command.
- Expected internal `scale` stage (`scale-v1/`): 13 × `staged`.
- Expected `a01-pre`: `numeric_pass`. The toaster may end `topology_quarantine`; per D5 it then stays out
  and gets a separate repair task.
- Expected `render-pre`: 3 views of 1000 px, `evidence_only`. The hobs reuse their pinned views.
- The orchestrator scp's the PNGs and receipts to local, re-verifies every hash and publishes the private
  contact sheet.

**G1a — generate pending front/anchor contracts.** Run after `render-pre` is complete, before asking
the owner for decisions. Fill the tools-list and `render-pre-v1/SUMMARY.json` digests.
```sh
( set -euo noclobber; test -n "${TMUX:-}" || { echo 'STOP: run inside tmux'; exit 1; }
  B="$HOME/catalog-assets/cv2-05a7-20261026"
  pin() { case "$1" in *REPLACE_*|''|*[!0-9a-f]*) echo 'STOP: fill SHA-256 pin'; exit 1;; esac; test "${#1}" -eq 64 || { echo 'STOP: SHA-256 must be 64 hex'; exit 1; }; }
  TL=REPLACE_TOOLS_LIST_SHA; P=REPLACE_RENDER_PRE_SUMMARY_SHA
  pin "$TL"; pin "$P"
  python3 -I -B -u "$B/tools-reviewed-v1/run-cv2-05a7.py" contracts pending \
    --base "$B" --tools-list-sha256 "$TL" --previous-sha256 "$P" )
```

**G1b — apply only the owner's explicit front/anchor approvals.** Show the pending rows and their
hash-bound images on the private contact sheet. The owner decides per id; the orchestrator commits
`g1-decisions.json`, uploads it with an R0-style scp into `control-v1/`, and fills all four pins below.
`P` pins `contracts-pending-v1/SUMMARY.json`; `PD` pins `contracts-pending-v1/rows.jsonl`.
```sh
( set -euo noclobber; test -n "${TMUX:-}" || { echo 'STOP: run inside tmux'; exit 1; }
  B="$HOME/catalog-assets/cv2-05a7-20261026"
  pin() { case "$1" in *REPLACE_*|''|*[!0-9a-f]*) echo 'STOP: fill SHA-256 pin'; exit 1;; esac; test "${#1}" -eq 64 || { echo 'STOP: SHA-256 must be 64 hex'; exit 1; }; }
  TL=REPLACE_TOOLS_LIST_SHA; P=REPLACE_PENDING_SUMMARY_SHA
  PD=REPLACE_PENDING_ROWS_SHA; GD=REPLACE_G1_DECISIONS_SHA
  pin "$TL"; pin "$P"; pin "$PD"; pin "$GD"
  python3 -I -B -u "$B/tools-reviewed-v1/run-cv2-05a7.py" contracts approve \
    --base "$B" --tools-list-sha256 "$TL" --previous-sha256 "$P" \
    --pending "$B/contracts-pending-v1/rows.jsonl" --pending-sha256 "$PD" \
    --decisions "$B/control-v1/g1-decisions.json" --decisions-sha256 "$GD" )
```
Then use the guarded R2–R4 block for `a04` → `a01-final` → `render-final` → `room`, filling each
immediately previous SUMMARY digest before each paste. Nothing in G1a grants approval.

| stage | expected |
|---|---|
| a04 | `staged`; `verifyStage` OK; hobs `translate_parent` |
| a01-final | `numeric_pass` with `primary.sha256 == input_sha256`; a mobile file or a recorded warning |
| render-final | source == final primary |
| room | A-09c-shape receipts, 1600×1200 |

**G2 — record the owner's final appearance decisions.** Show the final render/room images, hashes
and the existing hob room images on the private contact sheet. The orchestrator commits
`g2-decisions.json` with the owner's per-id pass/hold/fail decisions, uploads it with an R0-style scp
into `control-v1/`, then fills all pins. `P` pins `room-v1/SUMMARY.json`. Missing decisions remain
quarantined; no pass is inferred.
```sh
( set -euo noclobber; test -n "${TMUX:-}" || { echo 'STOP: run inside tmux'; exit 1; }
  B="$HOME/catalog-assets/cv2-05a7-20261026"
  pin() { case "$1" in *REPLACE_*|''|*[!0-9a-f]*) echo 'STOP: fill SHA-256 pin'; exit 1;; esac; test "${#1}" -eq 64 || { echo 'STOP: SHA-256 must be 64 hex'; exit 1; }; }
  TL=REPLACE_TOOLS_LIST_SHA; P=REPLACE_ROOM_SUMMARY_SHA; GD=REPLACE_G2_DECISIONS_SHA
  pin "$TL"; pin "$P"; pin "$GD"
  python3 -I -B -u "$B/tools-reviewed-v1/run-cv2-05a7.py" ledger \
    --base "$B" --tools-list-sha256 "$TL" --previous-sha256 "$P" \
    --decisions "$B/control-v1/g2-decisions.json" --decisions-sha256 "$GD" )
```
Record the resulting ledger SHA-256 for the supplement pack; do not substitute the decisions-file pin.

**R5 — supplement.**
```sh
( set -euo noclobber; B="$HOME/catalog-assets/cv2-05a7-20261026"; sup() { python3 -I -B "$B/tools-reviewed-v1/build-cv2-05a7-supplement.py" "$@"; }
  ROOTS=(--root "catalog=$HOME/catalog-assets" --root "abo=$HOME/seed-abo" --root "fixtures=$HOME/seed-fixtures" --root "sam=$HOME/seed-sam3d")
  PK=REPLACE_PACK_SHA
  if [ "$PK" = REPLACE_PACK_SHA ]; then sup --make-pack "${ROOTS[@]}" --base "$B" --out "$B/control-v1/supplement-inputs.json"; exit 0; fi
  sup "${ROOTS[@]}" --inputs "$B/control-v1/supplement-inputs.json" --inputs-sha256 "$PK" --check
  sup "${ROOTS[@]}" --inputs "$B/control-v1/supplement-inputs.json" --inputs-sha256 "$PK" --output-root "$B/supplement-v1"
  sha256sum "$B"/supplement-v1/* )
```
The block runs twice. The first run (literal not filled in) makes the pack and prints its sha. The second
run checks and publishes.

**Pass:**
- `COMPLETED.json` binds the six files;
- exactly 15 records;
- every quarantine is explained;
- `importReady: false`.

The orchestrator records `HASHES.txt` and `CV2-05a7-validation.md`.

**R6 — local.**
1. The owner scp's the supplement's seven files to local scratch.
2. K9: `parseA09Final` on the supplement.
3. `a09-descriptors` / `a09-dry-run` with `--supplement`, `--equivalents` (K8) and the re-pinned
   `--category-overrides` (K1).
4. The authoritative inspection follows the CV2-05a runbook with the existing four aliases.

## 7. B adapter changes (05a7b; architect and reviewers required)

1. **CLI.** `a09-descriptors` and `a09-dry-run` take an optional `--supplement DIR` and
   `--supplement-manifest-sha256 SHA`. `verifyA09Final` and `parseA09Final` run per bundle, unchanged.
2. **Base expectations (C4).** The literal `CV2_05A7_BASE_EXPECTATIONS` lives in the committed
   `cv2-05a7-base-expectations.json`: `sourceId → {status: "quarantined", reasons: [...]}` for the 15 ids.
   - It is generated from the real final-v1 after the K9 parse. The orchestrator scp's the final-v1 files
     to local scratch read-only; nothing is hand-typed.
   - Its sha256 is a literal constant in both `mergeA09Supplement` and `run-cv2-05a7.py` (R1 preflight).
3. **`mergeA09Supplement(base, supp, expectations)`.** Pure and structural. It fails when:
   - the supplement id set is not exactly the 15 ids;
   - a base record differs from its expectation in status or exact reasons.

   The supplement record then replaces the base record by `sourceId`, whatever its status.
4. **Merging.** The nominal-export maps must be disjoint and are then unioned. INPUTS pins are unioned, and
   one path with two digests → `conflicting_hash_pin`.
5. **Output-root binding.** Supplement output-root artifacts bind to the supplement's `COMPLETED.json` as
   `supplement:<file>` artifacts, next to `output:<file>`. The report gains `supplement {manifestSha256,
   completedSha256, replaced[], statuses}`.
6. **Vocabulary.** `cv2_05a7_scale_lineage_broken` is added to `A09_EVIDENCE_REASONS`. The new modification
   kinds are carried as provenance.
7. **Tests.**
   - a supplement record that carries `referenceDimensions.equivalentProduct` fails to parse (C1);
   - an expectation mismatch;
   - unknown, extra or missing ids;
   - supplement COMPLETED tampering;
   - a nominal or pin conflict;
   - an output-root artifact bound to the wrong bundle;
   - hob `surface`/`ocak` through the gate;
   - `basin-countertop-rect` with the K1 row;
   - a byte-identical rerun.

## 8. Risks and unknowns

- **R-1.** A-04 never rotates. A model whose front is not +Z fails G1 and stays quarantined.
- **R-2. `toaster-oven`.** A topology quarantine is likely again (D5).
- **R-3. Mobile.** `MOBILE_DERIVATIVE_FAILED` → B worker derivation (fixtures/SAM). `NOT_PRODUCED` blocks
  and goes to the owner.
- **R-4. Subclass.** It depends on A's internal names. The pinned bytes, the interface check and the golden
  test guard it.
- **R-5. Room scenes.** The new renderer scenes need the separate visual check (05a7a2) before real use.
- **R-6. Unknowns (resolved by R1a/K9).**
  - U1: the A-02 `fit-nominal.mjs` path and that its sha equals the receipts' `tool_sha256`.
  - U2: whether the server builder copy is `f51e3819…`.
  - U3: whether the studio PNGs have a short edge of at least 800 px. If not, render new ones (D8).
  - U4: the actual A-02 receipt fields.
  - U5: disk space.
  - U6: whether final-v1 `INPUTS.json` has an `input_pack` entry for A's pack.
- **R-7.** If CV2-05a6 `modelDims` do not match the A-02 source or staged GLB, STOP. The approved `s` would
  not apply.

## 9. Workflow

1. 05a7a and 05a7b in parallel, then 05a7a2.
2. Code, security and (for 05a7a2) web/visual reviews → fixes → local checks → local commits (Claude
   trailer).
3. 05a7c with G1/G2.
4. 05a7d.

No push, PR, R2 or live write without the owner.

## Orchestrator decisions on the open questions (2026-10-26)

D1 New tools live in this repo under `tools/catalog-cv2/` (owner asked for this work to be done in the catalog-v2
   window); A's tools are used read-only and hash-pinned.
D2 The explicit-scale tool is approved; the 2 mm check against CV2-05a6 `finalDims` is its only numeric stop (owner
   rule: never stretch, never reject by percentage).
D3 Placement: `tv-40-stand` → `televizyon` SURFACE (a TV with its stand sits on a TV unit; category allows
   floor/wall/surface). `basin-countertop-rect` → `lavabo` SURFACE (a countertop basin; `lavabo` is surface-only).
   `basin-pedestal` stays `lavabo-dolabi` FLOOR. `faucet-basin` → `batarya` SURFACE. Recorded through the
   pre-A-04 A-01 metadata `category_slug` and the SURFACE hint (C5); only `basin-countertop-rect` differs from
   B's mapping and gets the K1 override row (`category-overrides-r3.json`); `sam3d-sources.json` is never edited.
D4 Room renders are public catalogue images, so a small reviewed B-side renderer is ordered:
   `tools/catalog-cv2/render-room-cv2.py` (copy of `render-sam-room.py`, A's original untouched; S8, C6):
   wall items at a realistic height per category (klima ≈ 2.1 m top, termosifon ≈ 1.5 m centre), SURFACE
   items on a matching host (`tv_unit`; `bath_counter` for basin/faucet; kitchen worktop for appliances and
   SAM hobs), floor items on the floor; synthetic visual check first. Fixture hobs keep their existing room
   renders unless the owner holds them at G2.
D5 If `toaster-oven` fails A-01 again it stays out of revision 3 and gets a separate repair task.
D6 The owner gives both visual gates (G1 front/anchor, G2 final look) per id via a private phone contact-sheet
   artifact; nothing is auto-accepted.
D7 Selection revision 3 is frozen only after the supplement exists.
D8 Reuse the existing `<id>-studio.png` as the SAM studio image (uniform scale does not change appearance; A's
   precedent), provided R1 confirms ≥ 800 px short edge; otherwise render a new one.
D9 Hobs: FLOOR anchor + SURFACE hint in A-04 (A's microwave precedent); the builder emits `mount: surface`.

## Read-only discovery results (orchestrator, ai-server via %31, 2026-10-27)

- U1: `~/catalog-assets/a02-20261023/tools-reviewed-e1/fit-nominal.mjs` sha `4fe5df0f…d946` = A-02 receipts'
  `tool_sha256` (a different `tools-reviewed-v1/fit-nominal.mjs` `dd1cc498…` exists; do not use it).
- U2: `~/catalog-assets/a09-20261026/tools-reviewed-v1/build-a09-final-manifest.py` sha `f51e3819…556f` = local.
- U3: all 13 `~/seed-sam3d/out/<id>-studio.png` are 1200×900 (short edge ≥ 800; D8 holds).
- U5: 225 GB free on `/`.
- U6: final-v1 `INPUTS.json` (`{schema, artifacts}`) contains an `input_pack` entry.
- C4: base statuses/reasons/flags of the 15 ids read from final-v1 and committed as
  `tools/catalog-cv2/cv2-05a7-base-expectations.json` (13 SAM: a02_fit_failed, final_a01_missing,
  scale_basis_missing / flags image_set_pending, sam_room_render_pending, selection_difference; 2 hobs:
  excluded_binding, final_a01_missing, scale_basis_missing / flag selection_difference). The K9 parse with the B CLI
  re-confirms them before 05a7c.
