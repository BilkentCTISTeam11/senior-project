# A-03 E3 — diagnosed duplicate-index faces

Status: diagnosed and specified, 2026-10-24. Worktree `feature/mobile-m8`.
No renderer/cohort acceptance has been run. Root review is required before E3 renders.

## Read-only diagnosis

A fresh diagnostic run inspected all 21 explicit failing public ABO candidates in
`/home/ulas/catalog-assets/a03-e3-diagnostic-20261024-973d6a271e`.
The numeric-only `probe.py`, per-ID logs and `SUMMARY.json` are new artifacts;
existing source GLBs, decoder outputs, input rows, logs and render receipts are immutable.
The probe calls the unchanged reviewed E2 importer and evaluated mesh measurement;
it never calls render, saves/exports a model, edits geometry or publishes an evidence receipt.

Runtime: Blender 4.2.3 LTS, pinned image
`sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163`;
E2 renderer SHA256 `511086aedfc864eaf0214caf40d337b9bbb83313d8ddfd245b032dedd8a25a2b`.
Each named container used network none, read-only public catalogue mounts/root,
2 CPUs, 2 GiB, 128 PIDs, a 256 MiB tmpfs, one candidate and a 180-second deadline
with explicit container stop on timeout. No training/private root was mounted/read.

Independent source analysis used struct-based accessor/index decoding from the
hash-verified lossless meshopt evidence bridge. Duplicate faces are counted per
primitive using sorted vertex-index triples: each additional occurrence counts one.
This differs from repeated indices *inside* a triangle and from geometric zero area.

| Public candidate | Worker/source triangles | Blender triangles | Difference = duplicate index faces | Exact zero-area triangles |
|---|---:|---:|---:|---:|
| abo-B073WRLNS9 | 49999 | 49995 | 4 | 5173 |
| abo-B07B4SCPPX | 36373 | 36233 | 140 | 1 |
| abo-B07B4VYKNF | 49992 | 49909 | 83 | 203 |
| abo-B07HK3F2NH | 14416 | 13511 | 905 | 0 |
| abo-B07HZ8J1VF | 49999 | 49998 | 1 | 52 |
| abo-B07K7RX2KJ | 50000 | 49999 | 1 | 1685 |
| abo-B07MCBKLYT | 48932 | 48440 | 492 | 0 |
| abo-B07MCCNR27 | 50000 | 49994 | 6 | 29 |
| abo-B07P5LN3XK | 50000 | 49991 | 9 | 10 |
| abo-B07P8SV5P5 | 49999 | 49996 | 3 | 13 |
| abo-B07QDL46GB | 50000 | 49997 | 3 | 1 |
| abo-B07QFRSM5D | 50000 | 49998 | 2 | 1 |
| abo-B07QX2BYDH | 49998 | 49979 | 19 | 376 |
| abo-B07SQWPC7Z | 50000 | 49971 | 29 | 964 |
| abo-B07TGC3432 | 49970 | 47864 | 2106 | 44 |
| abo-B07XZL627D | 50000 | 49996 | 4 | 196 |
| abo-B07Y2C57KD | 50000 | 49983 | 17 | 77 |
| abo-B07YM1FJ1M | 49980 | 49873 | 107 | 820 |
| abo-B082DPTNDH | 24536 | 12268 | 12268 | 0 |
| abo-B082JHMPP2 | 50000 | 49995 | 5 | 745 |
| abo-B082MY2MX3 | 50000 | 49998 | 2 | 17 |

Totals: **974194 source**, **957988 Blender**,
**16206 duplicate faces**. The difference is fully explained for **21/21**.

All 21 have exactly one mesh, one mesh node, one indexed TRIANGLES primitive
(mode 4), no repeated-index triangle and no unused position. There are no
point/line primitives or instancing in this diagnosed set. Both original and
bridge hashes remained unchanged for every candidate. Zero-area/coincident-position
counts do not match the losses and must never be used as an allowance.

Pinned importer inspection confirms per-primitive unique-index remapping with
`merge_vertices=False`, followed by `mesh.validate()` before update/normals.
Blender validation drops duplicate index faces, including reversed winding; the
observed difference is not repaired geometry or an A01 worker counting error.

## Minimal E3 specification

1. Preserve the exact-count success path. On a mismatch, independently read raw
   source-derived index bytes; never derive an allowance from Blender's observed loss.
2. Keep the exception deliberately narrow: one mesh, one primitive, one mesh node,
   TRIANGLES, unsigned scalar indices (8/16/32 bit), valid embedded buffer/view
   bounds/offsets/alignment, valid POSITION vertex count and in-range indices.
   Reject sparse/transport-compressed index data, repeated-index triangles,
   morph targets, alternate primitive modes, multiple/unused/instanced meshes and
   any malformed layout in the mismatch path. The existing exact-count path remains.
3. Compute canonical unordered triples from source indices and independently count
   duplicates. Require source count == worker expected count, duplicates > 0, and
   **worker expected - source duplicates == evaluated Blender count**, exactly.
   No absolute/relative tolerance, guessed allowance, zero-area filtering, geometry
   edit, importer/SDK patch, source rewrite or worker/app change is permitted.
4. Also compare the evaluated triangle topology with the unique source topology
   using the importer's independently reproducible sorted-used-index rank mapping.
   Require a single evaluated mesh, matching vertex count and exactly one occurrence
   of each expected canonical triangle. This rejects a missing unique face masked by
   a retained duplicate even if the scalar count happens to agree.
5. Record policy, worker/source/duplicate/predicted/evaluated counts and the canonical
   source/evaluated topology digest in the terminal render receipt. Retain legacy
   expected_triangle_count / actual_triangle_count fields without substitution.
   Bump renderer recipe to an E3 version; decoder and all existing hash/material/image/
   camera/bounds/immutability gates remain unchanged. All acceptance flags remain false.
6. Focused stdlib tests: exact success, duplicate/reversed/threefold duplicates, source
   count mismatch, unexplained loss/gain, retained duplicate masking a lost face,
   malformed/sparse/out-of-bounds/noninteger layouts, repeated indices, alternate
   modes, missing indices, multiple meshes/primitives/instances, topology/vertex
   mismatch and immutability. Run all existing catalogue Node and Python tests.
7. Stop after local implementation/review/tests. No E3 server render pilot/cohort or
   promotion is part of this task. Root owns fresh-directory pinned pilot/review and
   any later explicitly bounded retry of these IDs.
