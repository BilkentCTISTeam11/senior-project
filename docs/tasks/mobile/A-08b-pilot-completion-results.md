# A08b omitted-pilot completion — actual results, 2026-10-26

Implementation `4cfd8aa`; independent architect GO and Code Reviewer R1 re-review GO. Root verified
the live code against `/private/tmp/keyif-a08b-review-r1/SHA256.json` before staging/execution.
The former TOCTOU exploit is closed; no earlier unreviewed version was executed on the server.

## Input and approval evidence

All server paths below are under `/home/ulas/catalog-assets/`.

- New dedicated root: `a08b-20261025/`; reviewed package `tools-reviewed-v1/`.
- Snapshot `pilot-completion-inputs.json` SHA256
  `82b2d8658074427e8b3c22aee58c36cda1502cde75611cede818cf90a476ee9c`.
- Builder validated actual pinned source/A01/render/image bytes for the exact three IDs.
- Pending contracts SHA256 `4eee210206465c34b8d28fb11eb99acd13553129c4c376b9c4568c42c496ddba`.
- Root checked identities, exact source hashes, latest fix3 door, bounds, FLOOR anchors, preserve
  epsilon1e-4m and front/placement evidence. Approved file changes only root_approval to approved;
  original evidence flags remain false for the unchanged A04 activation step.
- Approved contracts SHA256 `78c0778b753f6ba3e8e71f720c8956d2e3fd3050bc29f7778a439e1960d8ecc9`.

## Actual supplemental A04

Existing reviewed `run-a04-pilot.py --cohort --run-label v5` ran once, writing new
`a04-20261024/pilot-v5`; no v1–v4 outputs or current253items were rerun/modified.

| ID | Status/action | Output |
|---|---|---|
| abo-B00BBDF500 | staged / preserve_bytes | source-identical GLB |
| washer-front-white | staged / preserve_bytes | source-identical GLB |
| fixture-door-flat-oak-900x2100 | quarantined / UNRESOLVED_OR_EXCLUDED_BINDING | output:null, no staged GLB |

Summary: expected_results_match, all_originals_unchanged, reviewed_tools_unchanged are true;
import_ready0. Summary SHA256 `ef9bfab52beb36c4803ea70ee017b8de280fdd3d46edce49ae5be20e0c013853`;
observations SHA256 `96c6b35792d907ac67167d75a5bd4143bd56c3058a3330dd3c041539cf86cb33`.

Root downloaded only these public catalogue outputs/receipts, verified the exact partition and
receipt/GLB hashes. Existing editor-math checker ran locally:

```sh
node tools/catalog-assets/check-a04-pilot-placement.mjs --directory /private/tmp/keyif-a08b-review/pilot-v5 --contracts /private/tmp/keyif-a08b-review/pilot-contracts-approved-v1.jsonl --mode cohort
```

Result2/2 placement_ok,0failed. Console floor residual -0.000015744941549877822m, washer0m;
both satisfy the reviewed preserve epsilon. This is math-only, not interactive/phone QA.

## Actual final A01/mobile

Reviewed corrected wrapper ran once into `a08b-20261025/final-a01-v1`, using pinned worker image
sha256:84202a62… and frozen A01 prepare. Exact A04 summary/observation/contract pins supplied.
No paid call, live DB/R2 operation, service restart or private-data access.

Result: success:true, complete:true, actual_results2, primary_preserved2, mobile_built2,
mobile_null0, originals_unchanged:true, no warnings, import_ready0.
Summary SHA256 `752b912679975e76ec30d2aa9ad26e874ff58e3e301494d67a0b8498fd92c0e3`.

| ID | Primary SHA256 | Mobile SHA256 |
|---|---|---|
| abo-B00BBDF500 | d4091dfd0d188d8bc6626b52775eff4b0be437295a31d91c5567e31b8229ee6e | a610edce2cf50799fa58fe087cd18e734fd1dfd9d2ea37b4914480828727214d |
| washer-front-white | 96981a1146a6e503dfd4a4e152521a608f7ebe785bd7492ef55ae77beb9ad9cd | ba3a40abba27dbb72cc6e4c68c4d954422bdfbf3d3eceaf8be2ede6d1c762550 |

Final receipts under `final-a01-v1/results/run-01/<id>/receipt.json`:
console SHA256 `9e65edbdd6dc3fb4a6f97667ff49f29e35a9a8193de6f7ede9d35a227fe14318`;
washer SHA256 `b3889481105837649f183d94255703ca0b395bcb637e15eb91b3738744438a24`.
Root independently checked local downloaded final receipt/result equality, all four actual GLB
hashes/byte counts and summary digest. Original exact-hash pilot render evidence remains valid;
no render was regenerated for byte-identical primaries.

## Complete accounting and remaining boundary

Effective numeric266 now partitions as **255 prepared ordinary products +11 binding quarantines**.
The original3 omitted pilots are individually accounted for. The owner-rejected3SAM remain outside
this numeric set. Total prepared mobiles253; original2null-mobile warnings remain unchanged.

These are preparation/evidence counts, not accepted/import-ready counts. A07 visual holds3,
SAM approved-nominal conflicts, source-photo/provenance gaps, taxonomy/selection conflicts and B's
origin/null-mobile adapter still need resolution. The full final manifest has not been admitted.
No push, PR or deployment occurred. A08b's bounded completion is done.
