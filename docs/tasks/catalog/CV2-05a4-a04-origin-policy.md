# CV2-05a4 — Origin policy for A-04-normalised assets (decision record, 2026-10-25)

Source: A-track note `keyif-mobile-m8/docs/tasks/mobile/A-to-B-origin-convention-note.md` (read
2026-10-25, relayed at the owner's request; information only, no reply in A's pane needed).

## Decision (B orchestrator)

- Records whose primary comes from the **A-04 manifest / A final gated manifest** use origin rule
  **`editor_bbox_bottom_center`** for every mount: bounds XZ centre at 0, min Y at 0, front +Z, checked
  from measured bounds with the existing epsilon. This is the convention the editor applies
  (`PlacedItemMesh` clones without origin correction; WALL offset depth/2; CEILING bottom = ceiling −
  height); A verified 253/253 with the editor's own `buildPlacedItem` + `validateScene`.
- CV2-05a M3's per-source rules (ABO wall back-face centre; fixture/SAM wall back face at 0, bottom 0;
  procedural opening frame) remain only for raw, non-normalised inputs (openings, built-in oven/hobs,
  which A keeps quarantined).
- The gate selects the rule from the record's declared `originPolicy` (from A's final manifest, linked
  to each A-04 receipt); a record without a declared policy keeps M3.

## Consequences

- The 2026-10-25 owner-approved inspection (`RUN=20261025T052407Z`) measured the **pre-A-04** primaries
  under `~/seed-*/out`: a full-scale rehearsal of descriptors → inspect → dry-run, **not** authoritative
  admission evidence.
- Authoritative inspection waits for A-06 (new 25k/1024 mobiles from the normalised primaries; old
  pre-A-04 mobiles must not be used), fresh A-03 evidence and A's gated final manifest (accepted /
  rejected / curated, licence/credit, receipts, `origin_policy`).
- The converter will need an adapter for A's final manifest (paths under `~/catalog-assets/…`), the
  `originPolicy` field, and the final accepted set (253 admitted vs B's 267 selection; A rejects
  toaster-2-slot, fan-pedestal, sink-kitchen-steel; quarantines fixture hobs with openings/oven). The
  worker-derived mobile marker (§6 of CV2-05a3) becomes unnecessary for records A-06 covers.
- Next B part (05a5) specs this once A's final manifest format is available.

## Rehearsal result (owner-approved run `20261025T052407Z`, pre-A-04 primaries, not authoritative)

Server summary: ABO 7,515 records — 7,462 primary + 7,462 mobile measured, 29,540 images, 106
`file_missing` (= the 53 failed records × primary/mobile); fixtures 36/72 images; SAM 30 primaries
(3 over the 6 MiB read cap). Local dry-run (bundle `ed0bb2b7…`, selection 267, selection sha256
`03648475…`): 7,584 records, 4,436 admitted, 3,148 blocked, seed not admissible — 144 selected blockers
(ABO 93, fixtures 22, SAM 29). Reasons on selected records: `primary_origin` 92, `mobile_origin` 72
(pre-A-04 conventions — expected to clear with A-04 + `editor_bbox_bottom_center`), `images_not_distinct`
43 (duplicate photos inside ABO image sets — report to A), `primary_scale_mismatch` 36 /
`scale_basis_mismatch` 30 (SAM vs market-average nominal sizes — A to rescale/regenerate),
`source_photo_uninspected` 29 (SAM second photo), `origin_rule_missing` 12, others 18. Also
`mobileDerivationPending` 69, `scaleBasisDeclaredOnly` 36. Byte totals ≈ 22.5 GB aggregate.
