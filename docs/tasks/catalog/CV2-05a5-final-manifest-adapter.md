# CV2-05a5 — Adapter for A's final manifest (`keyif.a09-final/1`)

ClickUp z8tj1hpghp. Inputs: A handoff `keyif-mobile-m8/docs/tasks/mobile/A-to-B-final-manifest-handoff.md`
and field mapping `A-09-final-manifest-mapping.md` (2026-10-26, read). A manifest on the ai-server:
`~/catalog-assets/a09-20261026/final-v1/final-manifest-v1.jsonl` + `COMPLETED.json` (binds every file),
`SUMMARY.json`, `sam-approved-nominal.json`, `fixture-approved-nominal.json`, `INPUTS.json`, report.
285 records: 254 accepted, 27 quarantined, 4 rejected. Builds on CV2-05a/05a2/05a3/05a4. No DB, R2,
seed or import here; the authoritative inspection + dry-run follow this part.

## 1. Decisions (orchestrator, applying owner decisions; owner confirms §1.6)

1.1 **Origin**: records declaring `originPolicy: editor_bbox_bottom_center` use that rule for every mount
    (CV2-05a4). Records without it keep M3 (only quarantined openings/oven/hobs).
1.2 **Scale (owner 2026-10-26)**: SAM and fixtures use A's `approved_nominal` (final measured size rounded to
    1 mm; evidence = the individual final A-01 receipt hash). B retires `sam3d-nominal-dimensions.json`
    (market averages) and the fixture `generator_params`/declared-only rule for A-09 inputs; A's two exports
    are hash-pinned inputs. The gate still compares **raw bounds** with the basis (5 % / 5 mm). ABO keeps
    `source_model_extent`.
1.3 **Missing mobile**: an accepted record with `mobile: null` + `mobileMissingReason`
    (`BOUNDS_DRIFT` abo-B0857JPHNF, `MOBILE_DERIVATIVE_FAILED` toilet-close-coupled) maps to
    `mobile: { derivation: 'worker', reason }` — extends the owner's worker-derivation decision (05a3 §6) to
    any source when A declares the reason; 05d derives, measures and blocks the seed write on failure. No
    fake path, never the primary.
1.4 **SAM images**: studio render + Renoda room render (both CC0-1.0) are the two images; source photos are
    provenance only (`photoProvenance`), never published or fetched. `source_photo_uninspected` no longer
    applies to A-09 SAM records.
1.5 **Categories**: A's reviewed `categorySlug` wins when it is a canonical B leaf; otherwise B's mapping
    (05a3 §5 fixture kinds, SAM `sam3d-sources` category with the `eviye→evye` alias). Every difference is
    reported (31 `b_mapped_category_difference`, 42 `category_missing_from_b`); a slug that is neither a
    leaf nor mappable blocks with `category_unknown`.
1.6 **Selection revision 3** (owner to confirm; proposed): start from B's frozen 267 and apply A's facts —
    drop records A rejected/quarantined or did not produce (SAM items with failed A-02 fit, the 2 hobs,
    replaced/failed ABO, openings/oven); add A's replacements (abo-B0754K96NT for abo-B0754KHKCX) and the
    island hood (its ceiling-origin reason is gone under 1.1); include the 3 records A reviewed as artwork
    (abo-B073P1RDKL, abo-B075HXBCKQ, abo-B075YLTF7Q) as `tablo` (owner directive), removing them from the
    curtain exclusion. The adapter emits the exact revision-3 list with a reason per change (all 23
    `selection_difference` flags resolved explicitly); B's revision-2 list stays for history.
1.7 **Status mapping** per A's table: accepted → `ok` (flags carried, B gates still run); quarantined →
    `review` / `budget_failed` / `unknown` by reason code; rejected → unselected with owner-drop reason.
1.8 **Family keys**: A's raw `familyKey` (NFC) → B opaque `abo:family:<32hex>` via the existing registry;
    never the raw key as an identity.
1.9 **Modifications / provenance**: A-05, A-05b, A-05c, A-08d records and all receipts preserved; model
    terms (`LicenseRef-Meta-SAM` for SAM) separate from photo rights and render CC0.

## 2. Implementation

- `packages/catalog-manifest`: `adaptA09Final(manifestLines, summary, completed, nominalExports, …)` →
  CatalogManifest v1 records + report; strict schema for `keyif.a09-final/1` (unknown schema/duplicate
  sourceId/missing COMPLETED binding → error); root aliases `catalog|abo|fixtures|sam` mapped to inspector
  data roots by explicit configuration.
- Gate: `originPolicy` dispatch (1.1), worker-mobile marker for declared reasons (1.3), A-09 SAM image rule
  (1.4), category rule (1.5), selection revision 3 (1.6).
- Worker CLI: `a09-descriptors` mode producing inspector descriptors from the A manifest (paths/hashes from A,
  re-measured by the inspector; A's numbers are never trusted as facts), then the existing inspect → dry-run.
- Runbook update: COMPLETED.json verification (every file hash) before use; mounts for the `catalog` root;
  reuse the hardened container flags.
- Tests: synthetic A-09 records for each status/flag/policy, the two missing-mobile cases, a SAM record with
  studio+room, category precedence, selection revision 3 reasons, COMPLETED tampering.

## 3. Architect clarifications (2026-10-26, APPROVE WITH CLARIFICATIONS — binding)

C1 **Scale is not independent.** For SAM/fixtures `dimensions = scaleBasis = rounded raw bounds`, so the 5 %/5 mm
   gate only catches rounding. B therefore: recomputes the 1 mm half-up rounding from its own inspector bounds and
   requires equality with A's record and both parsed exports (`ScaleEvidenceInputSchema`); reports
   `scaleEvidence: owner-approved-measured-not-independent`; reports the deviation from `referenceDimensions`
   (A-02 target / generator params / retired market averages) as information; allows `approved_nominal` in the
   per-source kind check for fixtures; re-hashes every A-01 receipt in the inspector (not only list matching).
   **Owner question:** block gross deviations from the reference (proposed > 25 %)?
C2 **Selection revision 3 is a committed, hashed `selection-r3.json`**: explicit ID list + reason per change, never
   computed at runtime from A data. Produced once from the authoritative manifest (all 23 `selection_difference`
   entries, resulting ABO/fixture/SAM counts), shown to the owner, then frozen. Schema revision pin,
   `applySelectionPolicy` and expected-count constants (selection-policy.ts, fixture-policy.ts) move to revision 3.
C3 **Every A flag gets a disposition** (block / information) in a tested table. Blocking: `sam_room_render_pending`
   (one render ⇒ `images_not_distinct`), missing/invalid root review, mount-policy conflict without A-04 anchor.
   Attestations: `front`/`appearance` checks bind to the A-04 receipt and visual-ledger hashes (re-hashed), not the
   single `handoffSha256`. Schema gains `referenceDimensions`, `modifications`, `receipts`, `sourceArtifacts`,
   `photoProvenance`; `information` accepts the new informational codes.
C4 **Worker mobile** only when `mobileMissingReason ∈ {BOUNDS_DRIFT, MOBILE_DERIVATIVE_FAILED}`; `NOT_PRODUCED`
   blocks. A fixture/SAM record without mobile and without a declared reason blocks (tighten gate). 05d applies
   `mobile_bounds_mismatch`; a reproduced drift blocks the seed. Extending the marker to ABO (05a3 recorded ABO as
   excluded) is an **owner-scope change** to confirm.
C5 **Licence**: SAM image licence (CC0 renders) and model licence `LicenseRef-Meta-SAM` are gate checks;
   `photoProvenance` attribution (CC-BY) stays in the public credit although the photo is never shown. This relaxes
   CV2-05-seed-import's source-photo rule by owner decision (2026-10-26).
C6 **Category**: the 31 overrides + 3 `tablo` records are a frozen hashed list; when A's leaf wins the mount is
   A's A-04 anchor, else the role default with `mount_overridden`. Reuse `category_not_canonical_leaf` (no new code).
C7 **Origin**: `originPolicy` is a schema field citing its A-04 receipt hash; maps to `bottom-centre` for every
   mount; `category_role_mismatch` stays (davlumbaz allows ceiling).
C8 **Placement of code**: pure adapter in `packages/catalog-manifest`; COMPLETED.json + receipt verification is I/O
   in the worker CLI and fails closed (not a runbook step). Root aliases are a fixed, non-overlapping allowlist
   (`sam` vs existing `sam3d/`). A's sha256 is an expectation; mismatch ⇒ `hash_mismatch`. Output is the 3
   per-source manifests. A's raw `familyKey` is checked against the registry entry for that modelId.
C9 **Status**: explicit tested reason-code vocabulary; unknown codes ⇒ `unknown`; rejected ⇒ `review` + owner-drop.
C10 **Tests added**: SUMMARY/COMPLETED consistency, per-record receipt tampering, unknown schema, `NOT_PRODUCED`,
   fixture/SAM without reason, 1-image SAM, half-mm rounding vs B's measurement, 05a3 path regression,
   byte-identical rerun.

Workflow: architect closure → implementation (%30) → independent code + security review → fixes → orchestrator
runs the authoritative scan on the ai-server (owner pane %31) and the dry-run → report to the owner.

## 4. Owner decisions (2026-10-26)

- **C1 gross reference deviation:** never blocks by itself. A SAM/fixture record deviating > 25 % from its
  reference is dropped from the selection only when it has an equivalent (another accepted, selected record in
  the same canonical leaf that is not itself gross-deviant); otherwise it stays with the information flag
  `reference_deviation_gross`. Applied when the committed revision-3 selection is built, never at seed time.
- **Authoritative selection differences (ai-server, final-v1):** 23 = 5 added (abo-B073P1RDKL, abo-B075HXBCKQ,
  abo-B075YLTF7Q as `tablo`; abo-B0754K96NT `kitaplik`; fixture-range-hood-island-steel-900) + 18 dropped
  (abo-B0754KHKCX replaced, abo-B07B4Z9BS4 owner drop, abo-B07WBYQQ8F legacy failure; fixture-hob-ceramic-60,
  fixture-hob-gas-60 excluded binding; 13 SAM with failed A-02 fit: basin-countertop-rect, basin-pedestal,
  bin-steel-50l, coffee-machine-espresso, coffee-maker-drip, fan-tower, faucet-basin, hob-ceramic-77,
  hob-induction-portable, split-ac-indoor, toaster-oven, tv-40-stand, water-heater-instant-3l).
- **abo-B0857JPHNF** (`tabure`, mobile BOUNDS_DRIFT): owner accepted (2026-10-26) dropping it from revision 3
  because 3 other accepted, selected `tabure` records exist (equivalence rule). The worker-mobile marker therefore
  stays fixtures + SAM only (05a3 unchanged); no ABO extension.
- **13 SAM items quarantined for `a02_fit_failed` (owner, 2026-10-26):** never stretch and never reject by a
  percentage. For each item B finds a real equivalent product whose proportions match the model, scales the model
  uniformly toward it and records the equivalent as `referenceDimensions` (`kind: equivalent_product`); catalogue
  dims are the measured result. Research in CV2-05a6 (`CV2-05a6-sam-equivalents.md/.json`); applying the scale,
  A-01 inspection, renders and mobile derivatives on the ai-server follow as a separate step.
- **2 fixture hobs (`excluded_binding`):** models passed visual review; A excluded them only because no host
  existed. With CV2-08b they can sit on a carrying worktop/base cabinet as SURFACE items; recessed mounting stays
  CV2-09. **Owner approved (2026-10-26):** both hobs join revision 3 as SURFACE `ocak` items on carrying hosts
  (B overrides A's `excluded_binding`; mount SURFACE, origin bottom-centre; still needs A-01 final inspection,
  renders and mobile like any record).
- **SAM equivalents (owner approved 2026-10-26):** CV2-05a6 table with split-ac-indoor = Arçelik 12550 (0.9 m),
  water heater = tankless Stiebel Eltron DHC-E, TV = Sony KDL-40HX850.
