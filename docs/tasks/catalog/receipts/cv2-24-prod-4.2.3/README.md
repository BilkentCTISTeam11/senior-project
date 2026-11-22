# CV2-24 production-style run on renoda/blender:4.2.3 (ai-server, 2026-11-21)

Script: `prod-run.sh` (scratch, mirrored in the log): all B2 assets (duvets and bedspreads from the frozen
cloth meshes, pillows, throws, folded models) twice, then the 48 fitted sheets twice, each in a fresh output
directory, `PYTHONHASHSEED=0`, `blender -b --factory-startup`, image `renoda/blender:4.2.3`.

| Run        | Exit | Files | Result |
| ---------- | ---- | ----- | ------ |
| B2 run 1   | 0    | 608   | |
| B2 run 2   | 0    | 608   | 501 identical, 107 differ |
| Sheet run 1| 0    | (48 products) | |
| Sheet run 2| 0    | same  | all files identical |

## B2 differences (run 1 vs run 2)

- All 170 GLB files (product and folded models) are byte-identical.
- Only preview renders differ: 34 `room.webp`, 29 `room-low.webp`, and the 44 `receipt.json` files that record
  those render hashes. `studio.webp` and `fold.webp` are identical.
- Cause: the room preview render is not bit-reproducible on this image (render noise); geometry and materials
  are. The render is a preview, not a frozen asset.

Consequence for import: take the GLBs, renders and receipts from ONE run (run 1) as the import set and pin
their hashes; never regenerate renders and compare them against the pinned receipts. Determinism gates stay on
GLB bytes.

Files: `prod-b2-1.sha`, `prod-b2-2.sha`, `prod-sheet-1.sha`, `prod-sheet-2.sha` (sha256 of every output file,
paths relative to the run directory), `prod-run.log`.
