# CV2-24 B4e: server receipts on renoda/blender:4.2.3

These are the run reports of the cloth drape bake (`tools/catalog-cv216/blender/cloth_drape/gen_cloth_drape.py`, rev 16b defaults, file sha256 prefix
`306be747`). The runs were made on ai-server, 2026-11-15, through the owner's SSH pane. They are the evidence for spec CV2-24 rev 15 D13 and the input of
step 4g.

The image `renoda/blender:4.2.3` was rebuilt on the server from the Oct-22 Dockerfile:

| Item | Value |
|---|---|
| Blender | 4.2.3 LTS, x86_64 |
| Published archive sha256 | `3a64efd1…` |
| Image digest | `sha256:8d97f648…` |

Both digests are truncated as reported; the full values are recorded on the server.

## Files

- `<leaf>-<width>.report.json`: the 12 reports, pulled back sha-verified. Each holds the gates, the measured drape numbers, and the hashes of the raw settled
  sheet, the post-processed vertices and the GLB, for each in-process run.
- `summary.json`: one row per asset with the report sha256, gate booleans, hashes and contract numbers.
- `server-batch.sh`: the exact batch script for the 11 jobs after duvet 160.

## Commands

**Duvet 160** ran first on its own, in the same container form:

```
docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
  env PYTHONHASHSEED=0 blender -b --factory-startup -t 1 -P /work/cloth_drape/gen_cloth_drape.py -- \
  --leaf yorgan-nevresim --member 160 --out /work/cloth-bake/yorgan-nevresim-160 --runs 2
```

It was then run once more in a separate process with default threads, without `-t 1`. All four GLB hashes were equal.

**The other 11 jobs** ran through `server-batch.sh`: `--runs 2`, `-t 1`, one job per (leaf, width).

## GLB sha256 prefixes reported for duvet 160

| File | sha256 prefix |
|---|---|
| duvet `yorgan-nevresim-ranforce-beyaz-160.glb` | `0b440e8d3a7a` |
| fitted sheet `carsaf-160-h225.glb` | `6f408d579e12` |
| fitted sheet `carsaf-160-h230.glb` | `c46f10c7c0fe` |
| fitted sheet `carsaf-160-h235.glb` | `583f8bd5abec` |

## Result

- All 12 reports have `gatesOk` true.
- In every report the two in-process runs are identical.
- Only duvet 160 also has the cold-process, default-thread check (spec rev 15 F12c asks for one cold process per asset when the 4g receipts are produced).
- The bedspread reports predate the slab rebuild; the owner decided on 2026-11-15 (Q12) that the bedspread is rebuilt as a thin slab. They document the old
  single-sheet bedspread only and **are not frozen** (spec rev 15 §4.2b.3).
