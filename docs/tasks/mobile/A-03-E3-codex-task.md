# A-03 E3 — diagnose and fix IMPORTED_TRIANGLES_MISMATCH (Codex task)

Worktree: `/Users/ulasctmac/projects/keyif-mobile-m8` (branch feature/mobile-m8). Tools:
`tools/catalog-assets/render-evidence.py` (reviewed E2 renderer), `decode-evidence.mjs`. Context:
`docs/tasks/mobile/A-03-review-fixes.md`, `A-03-review-and-pilot.md`,
`A-03-root-visual-review-2026-10-24.md`.

## Problem

21 ABO candidates fail in the main cohort with `IMPORTED_TRIANGLES_MISMATCH`
(render-evidence.py:509 requires Blender's evaluated triangle count to equal the worker inspector's
`expected_triangle_count` exactly). IDs: abo-B073WRLNS9 B07B4SCPPX B07B4VYKNF B07HK3F2NH B07HZ8J1VF
B07K7RX2KJ B07MCBKLYT B07MCCNR27 B07P5LN3XK B07P8SV5P5 B07QDL46GB B07QFRSM5D B07QX2BYDH B07SQWPC7Z
B07TGC3432 B07XZL627D B07Y2C57KD B07YM1FJ1M B082DPTNDH B082JHMPP2 B082MY2MX3. Logs:
`~/catalog-assets/a03-20261023/render-cohort-v1/<id>.log` on the ai-server (`ssh ulas@ai-server`, public
catalogue assets only; never access `~/renoda-veri`).

## Steps

1. **Diagnose (read-only, no renders published):** for each id, measure the worker count and Blender's
   evaluated count and classify the difference (e.g. degenerate/zero-area triangles or duplicate
   indices dropped by the glTF importer, point/line primitives, unused indices, instancing). Use a
   throwaway diagnostic run in a new directory; record numbers per id in
   `docs/tasks/mobile/A-03-E3-diagnosis.md`.
2. **Spec the minimal fix** in that document: keep the check fail-closed; only accept a difference
   that is fully explained by an independently computed, source-derived count of the exact feature
   Blender drops (e.g. `expected - degenerate_count == blender_count`), and record both numbers in the
   receipt. No tolerance band, no skipping, no geometry repair, no app/worker changes.
3. Implement in `render-evidence.py` (+ decoder only if needed) with focused tests (positive and
   negative). Run all catalog-assets Node/Python tests.
4. Stop and report for root review before any server cohort run. Do not commit.

## Restrictions

No live DB/R2/deploy, no paid calls, no changes outside `tools/catalog-assets/` and the new docs, no
edits to other WIP. Server: new directories only; originals and existing results immutable.
