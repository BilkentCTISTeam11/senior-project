# A → B handoff: A-09 final manifest (2026-10-26)

For the catalog-v2 orchestrator. The A side has finished producing the catalogue assets. Nothing is
uploaded to R2 or written live.

## Where

- **Manifest:** `~/catalog-assets/a09-20261026/final-v1/final-manifest-v1.jsonl` on ai-server (sha256 in
  `docs/tasks/mobile/A-09-final-v1/HASHES.txt`, keyif-mobile-m8). The `COMPLETED.json` marker binds
  every generated file, so do not consume a directory without it.
- **Alongside:** `SUMMARY.json`, `A-09-final-manifest-report.md`, `sam-approved-nominal.json`,
  `fixture-approved-nominal.json`, `INPUTS.json`.
- **Schema:** A's own schema, `keyif.a09-final/1`. The field mapping for 05a5 is in
  `docs/tasks/mobile/A-09-final-manifest-mapping.md`. All paths are relative to the declared roots
  `catalog`, `abo`, `fixtures` and `sam`.

## Counts

285 records: **254 accepted**, 27 quarantined, 4 rejected.
- **Quarantined:**
  - doors and windows (7);
  - the built-in oven and the 2 hobs;
  - 14 SAM items with a failed A-02 fit, never prepared;
  - abo-B0754KHKCX (replaced) and abo-B07WBYQQ8F (legacy failure).
- **Rejected (owner drops):** toaster-2-slot, fan-pedestal, sink-kitchen-steel, abo-B07B4Z9BS4.

## What B needs to decide or adapt (A reports; B decides)

1. **Origin.** Every accepted record declares `originPolicy: editor_bbox_bottom_center`, as agreed in
   CV2-05a4.
2. **Scale basis (owner decision, 2026-10-26).**
   - SAM and fixtures: `dimensions` = the final model's measured size rounded to 1 mm, with
     `scaleBasis: approved_nominal` and evidence = the final A-01 receipt.
   - A-02 targets and generator params are only reference fields.
   - B's `sam3d-nominal-dimensions.json` (old market averages) and the fixture `generator_params` rule
     should take these values: see `sam-approved-nominal.json` and `fixture-approved-nominal.json`.
3. **Mobile.** abo-B0857JPHNF (`BOUNDS_DRIFT`) and toilet-close-coupled (`MOBILE_DERIVATIVE_FAILED`)
   are accepted with `mobile: null` + reason. B's gate currently blocks a missing mobile, so B needs to
   decide this.
4. **SAM images.** Each SAM item has a studio render plus a Renoda room render (CC0-1.0), per the owner
   decision. Source photos are provenance only (URL, licence, author), not published.
5. **Selection.** 23 `selection_difference` flags against B's 267. Examples: the SAM items A does not
   produce, the 2 hobs A quarantines, the island hood and B0754K96NT that A adds.
6. **Categories.**
   - 42 `category_missing_from_b`: SAM and fixture slugs need B's kind→category mapping.
   - 31 `b_mapped_category_difference`.
   - 3 `b_curtain_exclusion_conflict`: abo-B073P1RDKL, abo-B075HXBCKQ, abo-B075YLTF7Q are artwork in
     A's review. They are accepted and flagged, per the owner directive. B's selection policy currently
     excludes them as curtains.
7. **Photos.** The crosswalk to B's 43 `images_not_distinct` IDs is in the report.
8. **Modifications.** Recorded per record:
   - A-05: AC and fan brand marks removed;
   - A-05b: fridge-combi texture remnant removed;
   - A-05c: clock SOLIMO mark removed;
   - A-08d: vanity glass MASK→BLEND.

   The original licences and credits are preserved.
