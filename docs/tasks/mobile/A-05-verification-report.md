# A-05 verification report — 2026-10-24

Completed steps 2–4 of A-05-brand-mark-removal-task.md using the root-confirmed rectangles. No commit. Branch `feature/mobile-m8`, HEAD `d543475`. Original GLBs and existing results remain unchanged. Only fresh A05 server directories were written. No private data, DB, R2, live deployment or paid/AI image model access.

## Outputs

Server root: `/home/ulas/catalog-assets/a05-20261024/`.

- Edited GLBs and full per-image/raw/typed receipts: `edit-v1/<source_id>/{primary.glb,receipt.json}`.
- A01 R5 inspection: `inspection-v1/run-01/<source_id>/receipt.json` and `results.jsonl`.
- E3 bridge: `decode-v1/<source_id>/receipt.json`.
- E3 rendered evidence: `render-v1/<source_id>/receipt.json`, three PNG views each.
- Licence manifest: `render-v1/final-manifest-v1.jsonl`.
- QA/evidence: `qa-v1/qa-sheet-v1.png`, `qa-sheet-v1.json`, `qa-evidence-v1.json`, `independent-final-verification-v1.json`.
- Executed tools/log: `tools-v2/run-a05.py`, `tools-v2/run.log`, `tools-v2/tool-hashes.json`. The initial `tools-v1` staging was preserved and never launched.

Local QA: `/private/tmp/keyif-a05/qa-sheet-v1.png` (six before/after/diff texture crops and six E3 views). Exact unscaled renders and receipts are under `/private/tmp/keyif-a05/render-v1/`.

## Hashes

| Asset | Source SHA-256 | Output SHA-256 | Output bytes |
|---|---|---|---|
| abo-B07Y2C57KD | `10a3f06aa8c7a5c814eef6c1f52951598df16f64dc29c2c5ffafaf1d16c4fd40` | `15854932281c2ca8f4ea0e2c56f05a209d32e2796017df2c14145c75ba13d1f4` | 1177136 |
| abo-B082MY2MX3 | `a6db70f52d6efa2dea5fda9e5209373902d7667024bc2e202b2c899feb6e279e` | `e985c60eedd7e5ba3751a1834b57bd020aeeb84e30250d1df98c387e3fc22982` | 1004356 |

QA sheet SHA-256: `b4289309b7362faeca5c1c8927af6c7e0e8f1e9e689fe73781c0877ad48cc925`.
Final manifest SHA-256: `e772e45fc196fa81508c5be06c1db05bc1fead134f32c0037b362782872e6fcf`.
Independent readback SHA-256: `5eaf97b0d6e8981c5c36d92de4f34cc01b5f26e48e15a81d9966c673189fb662`.

## Pixel and structural evidence

All six originals were RGB 2048×2048 lossy VP8 WebP, without ICC/EXIF/XMP profiles. The four edited images were saved as lossless VP8L WebP with the same dimensions, RGB colour space and material colour-space bindings. This adds no quantization to the decoded source. The other two images retain the exact embedded original bytes. Surrounding six-pixel-ring per-channel median fill and three-pixel feather strictly inside each approved colour/MR rectangle; normal badge is filled flat without feather.

| Asset/map | Approved regions | Changed decoded pixels | Outside changed/max/mean |
|---|---|---|---|
| abo-B07Y2C57KD/image-0 | AC-B1 [1544, 1103, 1579, 1138] | 660 | 0 / 0 / 0 |
| abo-B07Y2C57KD/image-1 | AC-W1 [1388, 1100, 1418, 1164], AC-B1 [1544, 1103, 1579, 1138] | 2542 | 0 / 0 / 0 |
| abo-B07Y2C57KD/image-2 | AC-W1 [1388, 1100, 1418, 1164], AC-B1 [1544, 1103, 1579, 1138] | 2205 | 0 / 0 / 0 |
| abo-B082MY2MX3/image-0 | none | 0 | 0 / 0 / 0 |
| abo-B082MY2MX3/image-1 | none | 0 | 0 / 0 / 0 |
| abo-B082MY2MX3/image-2 | FAN-W1 [630, 1920, 724, 2028] | 5675 | 0 / 0 / 0 |

Total changed decoded pixels: **11,082**, exclusively inside the approved masks. Independently extracted from the final GLBs and re-decoded locally; final embedded image hashes equal the edited/unchanged WebP files exactly.

Pinned glTF-Transform worker setImage/writeGlb produced candidate image payloads. A narrow finalization retained the original raw JSON/BIN skeleton: old changed-image slots were proven disjoint from physical geometry and zeroed; new image payloads were appended. JSON comparison permits only byteOffset/byteLength of the actually changed image views and buffer[0].byteLength. All other JSON (including geometry, accessor metadata, materials, samplers, transforms and meshopt physical offsets) is identical. Original BIN prefix outside the zeroed superseded slots is byte-identical. Both raw comparisons passed.

Independent worker reads of original and final files confirmed all **8 accessors** (4 per asset): type, componentType, normalization, count, TypedArray constructor/byteLength/SHA. Numeric bounds, positions and 50,000 source triangles per item are unchanged. Both final GLBs passed independent local JSON/BIN/pixel/A01-link readback.

## Actual checks

- `node --test tools/catalog-assets/test_*.mjs`: **87 passed, 0 failed, 0 skipped** (includes 11 new strict-repack tests).
- `/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B -m unittest discover -s tools/catalog-assets -p 'test_*.py'`: **44 passed, 0 failed, 0 skipped** (includes 5 new masked-diff/fill tests). Existing local tooling environment used; no dependency installed or app dependency changed.
- `node --check tools/catalog-assets/repack-brand-textures.mjs`: passed. Python AST syntax checks for all new Python helpers/tests: passed.
- A01 pinned image inspect mode: **2/2 numeric_pass**, primary SHA equals edited GLB SHA; no repair or mobile derivative.
- E3 reviewed decoder/renderer: **2/2 evidence_only**, **6/6 PNG hashes verified**. Evaluated triangles: AC 49,983; fan 49,998. Source counts 50,000 each. Existing E3 duplicate-index-face reconciliation passed; no new triangle loss policy introduced.
- Post-run server rehash: **2/2 source hashes unchanged**, both output hashes and manifest/QA hashes match local copies; **0 A05 containers running**.
- Architect approved concrete spec before implementation; independent reviewer found no launch blocker. Two evidence suggestions (BEFORE texture hash check, final manifest under new render directory) were applied; follow-up review found no new issue.
- Final local QA sheet visually inspected as evidence preparation; root acceptance is still pending.
- `git diff --check`: passed; only new A05 files added; unrelated work preserved.

## Execution and reproduction evidence

The actual long run used nohup (PID 1391767; now complete):

```sh
ssh -o BatchMode=yes ulas@ai-server 'set -C; nohup python3 -B /home/ulas/catalog-assets/a05-20261024/tools-v2/run-a05.py > /home/ulas/catalog-assets/a05-20261024/tools-v2/run.log 2>&1 < /dev/null & echo A05_PID=$!'
```

Do not rerun in place: exclusive creation intentionally rejects existing output directories. The wrapper uses named sequential network-disabled/read-only containers with CPU2, RAM2GiB, PID128, a 180s deadline and actual-container stop on timeout. Original mounts are read-only. Worker image: `sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac`; worker SHA `0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9`. Blender image: `sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163`. E3 renderer SHA `2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632`.

Local final verification and sheet creation actually executed:

```sh
/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B tools/catalog-assets/verify-a05.py --root /private/tmp/keyif-a05 --output /private/tmp/keyif-a05/independent-final-verification-v1.json
/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B tools/catalog-assets/create-a05-qa.py --root /private/tmp/keyif-a05 --output /private/tmp/keyif-a05/qa-sheet-v1.png --render-root /private/tmp/keyif-a05/render-v1
```

## New files in this change

- `docs/tasks/mobile/A-05-implementation-spec.md` and this report.
- `tools/catalog-assets/remove-brand-textures.py`, `repack-brand-textures.mjs`, `run-a05.py`, `create-a05-qa.py`, `verify-a05.py`.
- `tools/catalog-assets/test_a05_textures.py`, `test_a05_repack.mjs`.

## Remaining gate

Root must review the new renders. Every receipt/manifest remains `visual_pass:false`, `import_ready:false`. Licence note: **CC BY 4.0**, credit **Amazon.com**, changes **brand mark removed from texture**. No unresolved implementation finding; root visual acceptance is intentionally not claimed. Stop after reporting.

## Root review (2026-10-24)

- **Visual:** the root inspected `qa-sheet-v1.png`. All three marks are gone (AC wordmark in baseColor+MR,
  ENERGY STAR badge in baseColor+MR+normal, fan hub wordmark in baseColor), the fills match the
  surrounding material, and the E3 renders show no trace. **Visual pass** for abo-B07Y2C57KD and
  abo-B082MY2MX3; `import_ready` stays false until the final manifest gate.
- **Independent code review: GO** (no blockers). 87/87 Node; 44/44 Python with the detector venv. With
  the system python3 the 5 A05 tests are skipped because numpy/Pillow are absent.
- **Follow-ups:**
  - hardcode tool digests in future wrappers instead of a co-located `tool-hashes.json`;
  - the server repack trusts `textures.json`, and its independent proof is the local `verify-a05` run;
  - lossless re-encode grew the AC GLB 644,612 → 1,177,136 bytes, so the import step should compact
    it and re-check the ≤5 MB gate;
  - add tests for `verify-a05`, `run-a05`, `create-a05-qa`, wrong replacement bytes and
    multi-image ordering.
