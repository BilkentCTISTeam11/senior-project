# A-05 implementation and evidence plan

Scope: exactly the root-confirmed three rectangles and four changed images in
A-05-brand-mark-removal-task.md. Originals, existing results, private data and
application storage remain untouched. No commit.

1. Pillow/numpy tooling reads the extracted WebP bytes and verifies source hashes.
   Compute a per-channel median from a six-pixel surrounding ring, excluding all
   approved rectangles. Fill each approved rectangle with that constant, feathering
   only its inner three-pixel boundary for colour/MR. Normal uses the surrounding
   median without feather so the badge relief is completely flat. Preserve RGB,
   2048-square dimensions, WebP format and profiles. All six sources are lossy VP8
   without ICC/EXIF/XMP. Write the four changed images as lossless VP8L: this avoids
   any additional quantization and preserves decoded outside pixels exactly.
   Record codec transition and outside max/mean/count, inside changed counts,
   median values, source/output hashes and tool versions; unchanged images stay
   byte-identical. Independently re-decode saved files to calculate masked diff.
2. In the pinned worker image, independently read the original, replace texture
   image payloads (mapped by source image names, never texture order assumptions),
   and write a glTF-Transform candidate. To retain the strict raw contract despite
   SDK storage re-layout, use candidate image payloads only to finalize the source
   raw JSON/BIN skeleton. Prove old image slots disjoint from all other image and
   physical geometry/meshopt ranges before zeroing them; append changed payloads
   aligned to four bytes, retaining all other BIN bytes and geometry offsets.
   Permit only changed image-view byteOffset/byteLength and buffer[0].byteLength
   in raw JSON. No generator, materials, samplers, accessors, nodes or extension
   exceptions. Independently read final output and compare all accessor typed-array
   hashes/type/count/normalized metadata and exact expected image hashes. Publish
   receipts only after final reread, source rehash and all comparisons pass.
3. New server directories under a05-20261024 only. Reviewed helper hashes, runtime
   pins and exact two source hashes checked before execution. Nohup wrapper runs
   named network-disabled/read-only containers, CPU2/RAM2GiB/PID128, writable
   dedicated new output only, 180s watchdog stopping the actual named container.
   Sequential jobs. Existing A01 R5 inspect (no repair), E3 reviewed decoder and
   renderer run into new inspection/decode/render directories. Verify terminal
   receipts, source/output/view hashes and original hashes after all jobs.
4. QA: local before/after enlarged texture crops and 3 E3 views per asset. Final
   JSONL records CC BY 4.0, author Amazon.com, modification "brand mark removed
   from texture", final SHA and evidence paths; import_ready and visual_pass false
   pending root review. No acceptance inferred from successful rendering.

Checks: focused Python masked-diff/feather tests and Node strict raw/physical-slot
comparison tests including rejection cases; existing full catalog-assets suites;
syntax checks; independent review before server launch. Record actual outcomes.
