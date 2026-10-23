# A-01 — independent review fixes

2026-10-23. Independent Code Reviewer returned NO-GO for the first pilot until R1 is resolved;
R2–R4 are required before resume, batch or accepted-manifest handoff. Reviewer performed a local
spawn event-sequence reproduction, no server access or file changes. An earlier review attempt
hit quota and delivered no verdict; this is the actual completed review.

## Required changes (implementation %43)

1. **R1, child settlement:** `prepare.mjs` resolves only on exit. Failed spawn may emit error/close
   with no exit, hanging forever. Use a once-only settlement helper for startup error, timeout,
   close/exit; clear timers, kill only a live child, handle `send()` errors. Regression test using
   an actually failed child startup. No server pilot until resolved and re-reviewed.
2. **R2, mode identity:** include `inspect|repair` in identity and reuse checks/receipts. A prior
   inspect receipt must not skip mobile generation on repair/failures-only. Test inspect -> repair.
3. **R3, manifest publication:** refuse partial bundles. Serialize/validate everything before
   publication and use atomic staged-directory publication or an atomic completion marker with
   hashes for every deliverable. Require consumers to refuse incomplete/tampered bundles. Test
   interrupted/invalid non-finite JSON and completion verification. No B handoff before resolved.
4. **R4, selected category:** selection/category mismatch must explicitly exclude and report the
   selected id, even when another accepted entry covers the old category. Test the mismatch case.

Keep existing tool ownership and WIP restrictions. Do not change application code or data, install
dependencies, contact server, commit or publish. Run focused tests and report exact results.

## R5 — pinned runtime report compatibility, found by the real pilot

The first fresh pilot exited cleanly and preserved all input hashes, but exposed a runtime API
shape mismatch. Pinned `inspectGlb()` does not return `hasDefaultScene` or
`primitivesWithoutNormals`; the newer local worker does. `measure()` treats undefined
hasDefaultScene as false and therefore reports SCENE_NORMALS even for a valid legacy report.

Derive scene and NORMAL presence directly from the returned Document's root/primitives, independent
of those optional inspector fields. Preserve truthful source-vs-output evidence. Do not remove
the actual scene/normal gate or mark absent data as valid. Add an integration regression using
the real local worker wrapped to omit exactly those two report fields, and test missing real
scene/normals still fail. All mandatory numeric fields must be structurally validated before use.
No application worker or pinned image changes. Root will run the same four unchanged inputs in
a **new** output directory after review; preserve the first pilot and its failures as evidence.

## Root data findings (not implementation defects)

- Exactly one of the 215 legacy curated ABO ids failed processing: B07WBYQQ8F, garden utility wagon.
- Only 9/33 SAM candidates pass current nominal dimensions on all three axes. Earlier manifest
  deviations omitted height. Keep dimensions mismatch separate from mesh/texture budget pass.
- Visual source-photo review of all 214 available legacy curated ABO photos found real category
  mistakes: artworks as curtains/wall shelves, sofas as dining chairs/cushions, a headboard as a
  display cabinet, a cabinet heater as storage, etc. Root owns corrections and coverage reconciliation.
- Source-photo category review is not final GLB visual approval. Do not manufacture visual-pass
  attestations from these notes or count photos as reviewed model renders.
