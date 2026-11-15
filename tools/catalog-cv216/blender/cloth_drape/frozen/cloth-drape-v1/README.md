# cloth-drape-v1: frozen duvet meshes (CV2-24 step 4g)

This directory receives the byte-canonical frozen meshes of the six slab duvets (`yorgan-nevresim-{90,100,120,140,160,180}.bin`), their
`*.meta.json` files and `manifest.json`, from one run on the pinned `renoda/blender:4.2.3` image. The rules are in spec CV2-24 rev 15 §4.2b.2. The format,
the manifest and the verifier are in `../../freeze.py`. The CI guard is `test_cloth_freeze.py` `FrozenSetTest`, which runs once `manifest.json` exists.

- Bedspreads are not frozen here. They are rebuilt as a slab in step 4m.
- Licence: CC0-1.0, author Renoda.

## Server run (owner's SSH pane, ai-server; no sudo, no network in the container)

**1. Copy the two files** from this commit to the server work directory `~/catalog-gen/cv216-24b/cloth_drape/`:

- `tools/catalog-cv216/blender/cloth_drape/gen_cloth_drape.py`
- `tools/catalog-cv216/blender/cloth_drape/freeze.py`

The parent files (`gen_bedding.py`, `gen_common.py`, `gen_textile.py`, `gen_bed.py`, `params-24b1.json`, `params-24b2.json`, `bedding-sizes-v1.json`,
`drape-v1.json`) are already there from the 4.2.3 validation batch. Check that their sha256 match this commit.

**2. Run two independent processes per width:**

- **A:** an in-process pair with `-t 1`.
- **B:** a cold single run with default threads.

Both write the frozen file; A's set is the one frozen.

```bash
cd ~/catalog-gen/cv216-24b && mkdir -p cloth-freeze
for m in 90 100 120 140 160 180; do
  docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
    env PYTHONHASHSEED=0 CLOTH_THREADS=1 blender -b --factory-startup -t 1 -P /work/cloth_drape/gen_cloth_drape.py -- \
    --leaf yorgan-nevresim --member $m --out /work/cloth-freeze/runA/yorgan-nevresim-$m --runs 2 \
    --render-dir /work/cloth-freeze/renders --freeze-out /work/cloth-freeze/frozenA > cloth-freeze/A-$m.log 2>&1
  echo "A $m rc=$? $(grep -o 'CLOTH_FREEZE.*' cloth-freeze/A-$m.log | cut -c1-140)"
  docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
    env PYTHONHASHSEED=0 CLOTH_THREADS=default blender -b --factory-startup -P /work/cloth_drape/gen_cloth_drape.py -- \
    --leaf yorgan-nevresim --member $m --out /work/cloth-freeze/runB/yorgan-nevresim-$m --runs 1 \
    --render-dir /work/cloth-freeze/renders --freeze-out /work/cloth-freeze/frozenB > cloth-freeze/B-$m.log 2>&1
  echo "B $m rc=$? $(grep -o 'CLOTH_FREEZE.*' cloth-freeze/B-$m.log | cut -c1-140)"
done
```

`--freeze-out` refuses, and the run exits non-zero, unless every gate passed and the in-process runs were identical.

**3. The cold-process check: every frozen file must be byte-identical between A and B.**

```bash
cd ~/catalog-gen/cv216-24b/cloth-freeze
for m in 90 100 120 140 160 180; do
  cmp frozenA/yorgan-nevresim-$m.bin frozenB/yorgan-nevresim-$m.bin && echo "SAME $m" || echo "DIFF $m"
done
```

**4. Receipts and the manifest** (host `python3`; `freeze.py` is pure Python). Replace `<full archive sha256>` with the published Blender 4.2.3 archive
sha256 (prefix `3a64efd1`).

```bash
cd ~/catalog-gen/cv216-24b/cloth-freeze && mkdir -p receipts
for m in 90 100 120 140 160 180; do
  cp runA/yorgan-nevresim-$m/report.json receipts/yorgan-nevresim-$m.report.json
  cp runB/yorgan-nevresim-$m/report.json receipts/yorgan-nevresim-$m.cold.report.json
done
python3 ../cloth_drape/freeze.py manifest --dir frozenA \
  --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)" \
  --archive-sha256 "<full archive sha256>" --receipts-dir receipts
python3 ../cloth_drape/freeze.py verify --dir frozenA
sha256sum frozenA/* receipts/*
```

## Pull-back list (sha-verified, as before)

| Files | Count | Destination in the repo |
|---|---|---|
| `cloth-freeze/frozenA/yorgan-nevresim-{90,100,120,140,160,180}.bin` | 6 | this directory |
| `cloth-freeze/frozenA/yorgan-nevresim-*.meta.json` | 6 | this directory |
| `cloth-freeze/frozenA/manifest.json` | 1 | this directory |
| `cloth-freeze/receipts/yorgan-nevresim-*.report.json` and `*.cold.report.json` | 12 | `docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3/4g/` |
| `cloth-freeze/frozenB/*.meta.json` | 6 | not committed; compared against A |

The six `.bin` files are about 0.25 MB each, about 1.5 MB in total.

After the pull-back:

```bash
python3 tools/catalog-cv216/blender/cloth_drape/freeze.py verify --dir tools/catalog-cv216/blender/cloth_drape/frozen/cloth-drape-v1
python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_cloth_freeze.py'
```

The `FrozenSetTest` checks must pass and must not be skipped.

## Local reference (Mac, Blender 5.2.2, not production)

Duvet 160 `--freeze-out`, two processes (`-t 1` with `--runs 2`, and default threads with `--runs 1`):

- `.bin` sha256 `21e8253313acb1287781d4e845d2d47ac8f3ba0e215911b4ae2a49e4d616a87c` in both processes, 5 977 vertices, 11 946 triangles;
- envelope sha256 `9bddd9c8…`;
- the default GLB output is unchanged (`898b5219…`).

The 4.2.3 hashes will differ (solver build and architecture; spec §4.2b.2).
