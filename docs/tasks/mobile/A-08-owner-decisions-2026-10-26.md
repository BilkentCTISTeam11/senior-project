# Owner decisions — 2026-10-26

1. **SAM nominal sizes.** Approved the root proposal: the product dimensions of the SAM items are A-02's
   model-proportion uniform-fit targets (`a02_target` in A-08a). B's approved nominal targets for these
   items are to be updated to the same values, so all 14 pass the 5%/5 mm gate. This is not a
   manufacturer measurement; keep `scaleBasis` = approved nominal (generated), as A-08a records.
2. **abo-B07B4Z9BS4** (glass-bowl flush mount): **removed** from the catalogue; reason
   `owner_drop_visual_hold`.
3. **abo-B076VG6LF3** (clock): approved removing the SOLIMO wordmark with the A-05 method. The rectangle
   [886,318,1092,385) is in baseColor image 1; the root confirms it before editing.

## Correction and new decision (2026-10-26 15:25)

The root's earlier statement that "all 14 pass" was wrong. A-02 targets come from a uniform-scale fit,
and the final models do not meet them on every axis: 10 of the 15 SAM finals and 9 fixtures miss B's
5% / 5 mm rule. In the fixtures, the generator params exclude brackets, valves and frames.

**Owner decision.** For SAM items and fixtures, the catalogue **dimensions are the final model's measured
bounds, rounded to the millimetre** (x→width, z→depth, y→height). `scaleBasis` is
`approved_nominal`, with these values and evidence equal to the final primary's A-01 receipt. A-02
`target_dimensions` (SAM) and the generator `params` (fixtures) are kept as reference fields, not as the
basis. This replaces item 1 above.
