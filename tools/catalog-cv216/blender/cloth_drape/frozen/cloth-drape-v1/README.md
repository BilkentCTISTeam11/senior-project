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

## Step 4m: the bedspread (`yatak-ortusu`) slab, added to this set

The bedspread is rebuilt as a thin slab (owner Q12/Q16, D19, D23; spec §4.2b.3). Its six meshes join this directory as
`yatak-ortusu-{90,100,120,140,160,180}.bin` / `.meta.json`. The manifest is rebuilt with every duvet entry carried over byte for byte.

### Server run (owner's SSH pane)

**1. Copy the two changed files** from the 4m commit to `~/catalog-gen/cv216-24b/cloth_drape/`:

- `gen_cloth_drape.py` (the bedspread tune, `plateauFaceDepthM`, `perturbSymmetric`, `reliefOnlyScale`; duvet output unchanged, see below)
- `freeze.py` (repeatable `--receipts-dir`, `--keep-from`)

**Do not update the parent files** (`gen_bedding.py`, `gen_bed.py`, the params). The 4g duvet bake used the server's current copies, and the bedspread
must see the same B1 frame boxes. Each `.meta.json` records the envelope sha256 to prove it.

**2. Two processes per width** (A: `-t 1`, in-process pair; B: cold, default threads):

```bash
cd ~/catalog-gen/cv216-24b && mkdir -p cloth-freeze-4m
for m in 90 100 120 140 160 180; do
  docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
    env PYTHONHASHSEED=0 CLOTH_THREADS=1 blender -b --factory-startup -t 1 -P /work/cloth_drape/gen_cloth_drape.py -- \
    --leaf yatak-ortusu --member $m --out /work/cloth-freeze-4m/runA/yatak-ortusu-$m --runs 2 \
    --render-dir /work/cloth-freeze-4m/renders --freeze-out /work/cloth-freeze-4m/frozenA > cloth-freeze-4m/A-$m.log 2>&1
  echo "A $m rc=$? $(grep -o 'CLOTH_FREEZE.*' cloth-freeze-4m/A-$m.log | cut -c1-140)"
  docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
    env PYTHONHASHSEED=0 CLOTH_THREADS=default blender -b --factory-startup -P /work/cloth_drape/gen_cloth_drape.py -- \
    --leaf yatak-ortusu --member $m --out /work/cloth-freeze-4m/runB/yatak-ortusu-$m --runs 1 \
    --render-dir /work/cloth-freeze-4m/renders --freeze-out /work/cloth-freeze-4m/frozenB > cloth-freeze-4m/B-$m.log 2>&1
  echo "B $m rc=$? $(grep -o 'CLOTH_FREEZE.*' cloth-freeze-4m/B-$m.log | cut -c1-140)"
done
cd cloth-freeze-4m
for m in 90 100 120 140 160 180; do cmp frozenA/yatak-ortusu-$m.bin frozenB/yatak-ortusu-$m.bin && echo "SAME $m" || echo "DIFF $m"; done
mkdir -p receipts
for m in 90 100 120 140 160 180; do
  cp runA/yatak-ortusu-$m/report.json receipts/yatak-ortusu-$m.report.json
  cp runB/yatak-ortusu-$m/report.json receipts/yatak-ortusu-$m.cold.report.json
done
sha256sum frozenA/* receipts/*
```

**3. Duvet regression check on the image.** The new script must reproduce the frozen duvet 160 byte for byte (expected `.bin` sha256 = the manifest's
`yorgan-nevresim-160` entry):

```bash
cd ~/catalog-gen/cv216-24b
docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
  env PYTHONHASHSEED=0 blender -b --factory-startup -t 1 -P /work/cloth_drape/gen_cloth_drape.py -- \
  --leaf yorgan-nevresim --member 160 --out /work/cloth-freeze-4m/duvet-check --runs 1 \
  --render-dir /work/cloth-freeze-4m/renders --freeze-out /work/cloth-freeze-4m/duvet-check-frozen > cloth-freeze-4m/duvet-check.log 2>&1
sha256sum cloth-freeze-4m/duvet-check-frozen/yorgan-nevresim-160.bin
```

The result must equal `d9ef9827fdddf0dca4e4db0d18b006c04a25af5a969a6b1c7d507c6ebba4f34a` (`yorgan-nevresim-160.sha256` in this `manifest.json`). A difference stops the step.

### Pull-back list

| Files | Count | Destination |
|---|---|---|
| `cloth-freeze-4m/frozenA/yatak-ortusu-{90,...,180}.bin` | 6 | this directory |
| `cloth-freeze-4m/frozenA/yatak-ortusu-*.meta.json` | 6 | this directory |
| `cloth-freeze-4m/receipts/yatak-ortusu-*.report.json` and `*.cold.report.json` | 12 | `docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3/4m/` |
| `cloth-freeze-4m/duvet-check-frozen/yorgan-nevresim-160.bin` sha256 | 1 value | the report only |

### Merge and re-pin (in the repo, after the pull-back; pure Python)

```bash
B=tools/catalog-cv216/blender; R=docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3
cp $B/cloth_drape/frozen/cloth-drape-v1/manifest.json /tmp/manifest-4g.json
python3 $B/cloth_drape/freeze.py manifest --dir $B/cloth_drape/frozen/cloth-drape-v1 \
  --image-digest sha256:8d97f648e8de380597cab1530cb0a7772d598a1e10c961395c06f0478d021303 \
  --archive-sha256 3a64efd1982465395abab4259b4091d5c8c56054c7267e9633e4f702a71ea3f4 \
  --receipts-dir $R/4g --receipts-dir $R/4m --keep-from /tmp/manifest-4g.json
python3 $B/cloth_drape/freeze.py verify --dir $B/cloth_drape/frozen/cloth-drape-v1
sha256sum $B/cloth_drape/frozen/cloth-drape-v1/manifest.json
```

`--keep-from` refuses unless all six duvet entries and the manifest-level fields are unchanged. Then re-pin, in the same commit:

1. `frozen_duvet.py` `PINNED_MANIFEST_SHA256`: the new manifest sha256 (the duvet loader verifies the whole set, so adding files changes its pin).
2. `test_cloth_freeze.py` `FrozenSetTest.test_frozen_set_is_the_six_duvets`: the expected stems become the 6 duvets + the 6 bedspreads.
3. Any test listing the set's files (`test_frozen_duvet.py`).

The generator integration of the bedspread (`gen_bedding.py` reading the frozen bedspread, the `yatak-ortusu` row in the `drape-v1.json` v4 rules with
`headOffsetM` 0.55, its assets, the importer mirror and the fixtures) is step 4m-b (spec §7, "Step 4m-b as built"); the engine mirror (4k) is unowned.

## Step 4m-c: re-bake of the 140 bedspread only (2026-11-21)

The 4.2.3 bake of `yatak-ortusu-140` settled 0.0291 m off-centre in x and, at the engine placement (bbox centre on the support centre), its hem is
0.0485 outside the widest frame face (gate 0.05). Coordinator decision: the bedspread centring tolerance becomes 0.015 (90 / 100 accepted as baked;
the gate itself is changed by the 4m-b owner after this re-bake) and only the 140 is re-tuned and re-baked.

**Tune.** `gen_cloth_drape.py` `MEMBER_DEFAULTS[("yatak-ortusu", "140")] = {"plateauOverSideM": 0.10, "plateauOverFootM": 0.10}` (the plateau 10 cm past
the frame faces instead of 8 cm), merged in `run` after `DEFAULTS` and before `--tune`; no SIM function changed (`simSourceSha256` is the same), so
only `scriptSha256` and the 140's tune / envelope differ. Every other width and the duvet run exactly as before (Mac check below; `MemberOverrideTest`
pins the committed tunes and envelope hashes of the other 11 entries against the code).

**Why the margin.** The cloth is deterministic within one Blender build, but the corner folds are chaotic: the bbox x-centre is set by the outermost
foot-corner vertex (on the 4.2.3 140 the left foot corner reached 0.199 past the frame face, the right 0.137, the sides about 0.10 on both).
Float differences between Blender 5.2.2 arm64 and 4.2.3 x86_64 pick a different fold, much like a different seed. Mac ensembles on the 140 (seed
salts plus 0.1 mm start-gap and 2 % perturbation jitters, scratch driver only, gates of `frozen_duvet.frozen_gates`; "placed" = the vertices moved
by the off-centre x, the way the engine places the bbox):

| Plateau past the frame faces | Runs | Off-centre x (min / max) | abs(x) > 0.012 | abs(x) > 0.015 | Placed hem (min) | Placed hem < 0.05 |
|---|---|---|---|---|---|---|
| 0.08 (step 4m) | 20 | -0.0223 / +0.0146 | 4 | 2 | -1.0 (an empty corner probe) | 2 |
| **0.10 (step 4m-c)** | 33 | -0.0211 / +0.0096 | 2 | 1 | 0.0721 | 0 |
| 0.12 (tried, not taken) | 30 | -0.0144 / +0.0209 | 4 | 1 | 0.0992 | 0 |

The 8 cm ensemble reproduces the kind of failure the 4.2.3 bake showed (two hem failures, off-centre up to 0.022; the 4.2.3 draw was 0.029), so
the proxy is credible but not exact. With the 10 cm plateau the hem is robust: every run is >= 0.072, about 2 cm above the 0.05 gate. The
centring is not fixed by the plateau (12 cm is no better). It stays a chaotic corner-fold effect: about 1 run in 30 lands past 0.015 and 2 in 30
past 0.012. **Expected on 4.2.3:** the hem passes with about 2 cm margin. The centring passes 0.015 with high, but not certain, probability.
If the bake lands past 0.015, the post-pull-back check below says STOP: report it, and do not try other seeds on the server. Seed shopping is a
decision for the coordinator. The 10 cm plateau changes the 140's drape side / foot to about 0.22 / 0.20 (from 0.18 / 0.18 on 4.2.3; the rules allow <= 0.35).

Mac reference (Blender 5.2.2, not production; the default, unsalted run: x -0.0055, placed hem 0.0900): `yatak-ortusu-140.bin` sha256 `9041ad29b1b9224bdbcbdf635ceb5b7168e1b03af9b723a752ba0c3b4a54f830`
in both processes (`-t 1 --runs 2` identical in process, default threads cold). The other five bedspread and all six duvet Mac frozen files are
byte-identical to the step 4m code, and the duvet 160 GLB is still `898b5219…`.

### Server run (owner's SSH pane)

**1. Upload only `gen_cloth_drape.py`** (from this commit) to `~/catalog-gen/cv216-24b/cloth_drape/`. `freeze.py` on the server stays as it is (the
merge below runs in the repo). The parent files (`gen_bedding.py`, `gen_bed.py`, the params) stay as they are, as in step 4m.

```bash
# on the Mac (repo root of this worktree)
scp tools/catalog-cv216/blender/cloth_drape/gen_cloth_drape.py ulas@ai-server:catalog-gen/cv216-24b/cloth_drape/gen_cloth_drape.py
# on the server: the old copy was the step 4m script; check the new one arrived
sha256sum ~/catalog-gen/cv216-24b/cloth_drape/gen_cloth_drape.py   # must be b5d6e32083817fd358fa6eab524646a1b871bce121c7d36bf8cd1e506daca2b4
docker image inspect -f '{{.Id}}' renoda/blender:4.2.3            # must be sha256:8d97f648e8de380597cab1530cb0a7772d598a1e10c961395c06f0478d021303
```

**2. Two processes, the 140 bedspread only** (A: `-t 1`, in-process pair; B: cold, default threads):

```bash
cd ~/catalog-gen/cv216-24b && mkdir -p cloth-freeze-4mc
docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
  env PYTHONHASHSEED=0 CLOTH_THREADS=1 blender -b --factory-startup -t 1 -P /work/cloth_drape/gen_cloth_drape.py -- \
  --leaf yatak-ortusu --member 140 --out /work/cloth-freeze-4mc/runA/yatak-ortusu-140 --runs 2 \
  --render-dir /work/cloth-freeze-4mc/renders --freeze-out /work/cloth-freeze-4mc/frozenA > cloth-freeze-4mc/A-140.log 2>&1
echo "A rc=$? $(grep -o 'CLOTH_FREEZE.*' cloth-freeze-4mc/A-140.log | cut -c1-140)"
docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
  env PYTHONHASHSEED=0 CLOTH_THREADS=default blender -b --factory-startup -P /work/cloth_drape/gen_cloth_drape.py -- \
  --leaf yatak-ortusu --member 140 --out /work/cloth-freeze-4mc/runB/yatak-ortusu-140 --runs 1 \
  --render-dir /work/cloth-freeze-4mc/renders --freeze-out /work/cloth-freeze-4mc/frozenB > cloth-freeze-4mc/B-140.log 2>&1
echo "B rc=$? $(grep -o 'CLOTH_FREEZE.*' cloth-freeze-4mc/B-140.log | cut -c1-140)"
cd cloth-freeze-4mc
cmp frozenA/yatak-ortusu-140.bin frozenB/yatak-ortusu-140.bin && echo "SAME 140" || echo "DIFF 140"
mkdir -p receipts
cp runA/yatak-ortusu-140/report.json receipts/yatak-ortusu-140.report.json
cp runB/yatak-ortusu-140/report.json receipts/yatak-ortusu-140.cold.report.json
python3 -c "import json; r=json.load(open('receipts/yatak-ortusu-140.report.json')); print(r['identicalInProcess'], r['gatesOk'], r['normalised']['placementError'])"
sha256sum frozenA/* receipts/*
```

Both runs must exit 0 and print `CLOTH_FREEZE`, `cmp` must say `SAME 140` and `identicalInProcess` / `gatesOk` must be `True`. A different
result stops the step. The cloth script's own hem number (`facts.hemOutsideFrame`) is NOT the gate that failed: it is measured on the unplaced mesh
(0.0586 on the failed bake). The go / no-go is the repo-side check after the pull-back (below). The new `.bin` sha256 will differ from the old `27fe7ff7…` and from the Mac reference.

**3. Optional regression check on the image** (the uploaded script must reproduce the untouched entries byte for byte):

```bash
cd ~/catalog-gen/cv216-24b
for leaf in yorgan-nevresim yatak-ortusu; do
  docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
    env PYTHONHASHSEED=0 blender -b --factory-startup -t 1 -P /work/cloth_drape/gen_cloth_drape.py -- \
    --leaf $leaf --member 160 --out /work/cloth-freeze-4mc/check-$leaf --runs 1 \
    --render-dir /work/cloth-freeze-4mc/renders --freeze-out /work/cloth-freeze-4mc/check-frozen > cloth-freeze-4mc/check-$leaf.log 2>&1
done
sha256sum cloth-freeze-4mc/check-frozen/*.bin
```

Expected: `yorgan-nevresim-160.bin` `d9ef9827fdddf0dca4e4db0d18b006c04a25af5a969a6b1c7d507c6ebba4f34a`, `yatak-ortusu-160.bin`
`d2afe1fb232bd1379d062ea92c3d34c0b8dbd5783f8aa82b173d0fca95e95836` (this manifest's entries). A difference stops the step.

### Pull-back list

| Files | Count | Destination |
|---|---|---|
| `cloth-freeze-4mc/frozenA/yatak-ortusu-140.bin` and `.meta.json` | 2 | this directory (replace the old two) |
| `cloth-freeze-4mc/receipts/yatak-ortusu-140.report.json` and `.cold.report.json` | 2 | `docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3/4m-c/` (new directory; `4m/` keeps the old receipts) |
| the two optional regression sha256 values | 2 values | the report only |

### Go / no-go after the pull-back (in the repo, before the merge; pure Python)

The 4m-b generator's gates on the pulled-back 140, at the bake position and at the engine placement (x moved by the off-centre):

```bash
python3 - <<'PY'
import json, os, sys
B = os.path.abspath("tools/catalog-cv216/blender")
sys.path.insert(0, B)
import gen_bedding as GB, frozen_duvet as FD
fz = FD.freeze_module()
p = GB.read_inputs(os.path.join(B, "params-24b2.json"))["params"]
bed = json.load(open(os.path.join(B, p["bed"]["paramsFile"])))
stem = os.path.join(B, "cloth_drape/frozen/cloth-drape-v1/yatak-ortusu-140")
meta = json.load(open(stem + ".meta.json"))
mesh = fz.decode_mesh(open(stem + ".bin", "rb").read())
env = GB.cloth_envelope(bed, "140", meta["tune"], p)
_, info, sim = FD.to_design_mesh({"mesh": mesh, "tune": meta["tune"]}, env, 0.5)
cx = info["placementError"]["x"]
_, g = FD.frozen_gates(sim, mesh["tris"], info, env, "yatak-ortusu")
_, gp = FD.frozen_gates([(x - cx, y, z) for x, y, z in sim], mesh["tris"], info, env, "yatak-ortusu")
hem = gp["hemOutsideFrame"]["value"]
other = sorted(k for k in FD.failed(g) if k != "offCentre") + sorted("placed:" + k for k in FD.failed(gp) if k != "offCentre")
print({"blender": meta["blender"], "plateauOverSideM": meta["tune"]["plateauOverSideM"], "offCentreX": cx, "placedHem": hem,
       "frameClearancePlaced": gp["postFrameClearance"]["value"], "otherFailedGates": other})
ok = meta["blender"] == "4.2.3" and meta["tune"]["plateauOverSideM"] == 0.10 and abs(cx) <= 0.015 and hem >= 0.05 and not other
print("GO" if ok else "STOP", "(inside the gates, below the target |x| <= 0.012 / placed hem >= 0.06)" if ok and (abs(cx) > 0.012 or hem < 0.06) else "")
PY
```

On the step 4m files it prints `offCentreX -0.0291, placedHem 0.0485 ... STOP`. Merge only on `GO`. On `STOP`, restore the two old files
(`git checkout -- tools/catalog-cv216/blender/cloth_drape/frozen/cloth-drape-v1/yatak-ortusu-140.*`) and report.

### Merge and re-pin (in the repo, after the pull-back; pure Python)

```bash
B=tools/catalog-cv216/blender; R=docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3
git show HEAD:$B/cloth_drape/frozen/cloth-drape-v1/manifest.json > /tmp/manifest-4m.json   # the manifest before the pull-back
python3 $B/cloth_drape/freeze.py manifest --dir $B/cloth_drape/frozen/cloth-drape-v1 \
  --image-digest sha256:8d97f648e8de380597cab1530cb0a7772d598a1e10c961395c06f0478d021303 \
  --archive-sha256 3a64efd1982465395abab4259b4091d5c8c56054c7267e9633e4f702a71ea3f4 \
  --receipts-dir $R/4m-c --receipts-dir $R/4g --receipts-dir $R/4m \
  --keep-from /tmp/manifest-4m.json --replace yatak-ortusu-140
python3 $B/cloth_drape/freeze.py verify --dir $B/cloth_drape/frozen/cloth-drape-v1
sha256sum $B/cloth_drape/frozen/cloth-drape-v1/manifest.json
```

`--replace yatak-ortusu-140` refuses (and writes nothing) unless exactly that entry changed, including its server receipt (so `4m-c` must be listed
first). Every other entry, the manifest-level fields and the `blender` list must be unchanged, and no entry may be added. Then, in the same commit:
`frozen_duvet.py` `PINNED_MANIFEST_SHA256` gets the new manifest sha256. The 4m-b owner sets the bedspread centring gate to 0.015 and updates
`BedspreadGatesTest`. Its pinned numbers (0.0291, placed hem 0.0485, the over-limit set {90, 100, 140}) fail by design once the 140 is replaced.
The generator outputs that carry the 140's measured drape (`drape-v1.json`, fixtures, importer mirror) are regenerated in that step.

### Step 4m-c result (merged 2026-11-21)

4.2.3 bake: A (`-t 1 --runs 2`) and B (default threads) rc 0, `SAME 140`, `identicalInProcess` / `gatesOk` true. `yatak-ortusu-140.bin` sha256
`b3e063aa5765e071d8da254a7f0b683f80f9a04d59a985dc6cd9eed7b4a04ab7` (5 258 vertices, 10 512 triangles). Go / no-go: off-centre x -0.0050,
placed hem 0.0894, placed frame clearance 0.076, no other gate failed (GO). Receipts in `docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3/4m-c/`.
The `--replace yatak-ortusu-140` merge changed only that entry; the new manifest sha256 `d5ed8061cdd8e7e4a712229961b508f4410b9665027624358fb0105460e69b69`
is pinned in `frozen_duvet.py`.
