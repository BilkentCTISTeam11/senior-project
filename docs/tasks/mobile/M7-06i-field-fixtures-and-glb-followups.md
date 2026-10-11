# M7-06i — Field-scan regression fixtures and full-GLB follow-ups

Status: open. Branch `feature/mobile-m7` (HEAD `87ea079`). There are two independent parts; implement them in
order.

**Rules:**
- no dependencies;
- no DB or storage writes and no backfill runs;
- `/tmp/keyif-m7-06i-*` paths;
- do not commit and do not restart servers.

## Part A — Real v2 scans as hint regression fixtures (mobile)

**Source files.** The owner shared two real CaptureResult v2 files from the iPhone 17 Pro (2026-10-09). They hold
geometry only; check the whitelist.
- `~/Downloads/1791575084987-0B354249-E4AA-4924-95E1-EEA4FBA4A496.json`: open-plan floor (living, dining, kitchen,
  sunken seating area, stairs).
- `~/Downloads/1791576121622-929D0BE8-993B-41D6-87BB-D3E99EF4909A.json`: multi-room ground floor.

**Steps.**
1. Copy them **unchanged** to `apps/mobile/src/capture/__fixtures__/field/open-plan-2026-10-09.json` and
   `ground-floor-2026-10-09.json`.
   - They are **not** goldens: do not add them to `__fixtures__/roomplan/manifest.json`. The goldens need measured
     single rooms.
   - If the sandbox cannot read `~/Downloads`, stop and ask; I will copy them.
2. New test `src/__tests__/captureFieldScans.test.ts`.
   - Run the existing v2 whitelist used by `captureV2Contract.test.ts` (top-level keys, surface / door / object /
     floor keys, `session`, attribute keys and values) on both files. Extract a shared helper if it is not exported.
   - Normalize both files (no throw) and assert the warnings and the **exact** `scanHints` output, which I verified
     on 2026-10-10:
     - open plan: `LEVEL_CHANGE {heightCm: 40}`, `STAIRS {count: 2}`, `OPEN_PLAN {labels: [livingRoom,
       diningRoom, kitchen]}`, `POSSIBLE_BULKHEAD {count: 3}`; warnings `OPENINGS_DROPPED {count: 2}`;
     - ground floor: `LEVEL_CHANGE {heightCm: 30}`, `STAIRS {count: 1}`, `OPEN_PLAN {labels: [livingRoom,
       bathroom]}`; warnings `OPENINGS_DROPPED {count: 4}`.
   - Re-derive these values by running the code. If anything differs, report it rather than editing the
     expectation silently.
3. Add a short `__fixtures__/field/README.md`: what the files are, that they are the owner's own scans (geometry
   only, no images), and that they are hint and contract regressions, not measured goldens.

## Part B — Full-GLB follow-ups from M7-06f/06g (worker)
**Context:**
- The mobile derivative now gets a content-hashed key, a default scene, normals and indices.
- The **full GLB** still uses the fixed, `immutable` key `products/<productId>/assets/<assetId>.glb`
  (`pipeline.ts` ≈ 132/179, `storage.ts` ≈ 24). A reprocessed full GLB can therefore be served stale.
- Android falls back to `glbUrl` when there is no derivative.

**Steps.**
1. Add a shared `fullGlbObjectKey(assetId, productId, buffer)` → `products/<productId>/assets/<assetId>.<sha256-12>.glb`
   next to `mobileGlbObjectKey`, and use it where the pipeline stores the normalized full GLB. `glb_object_key`
   keeps storing whatever key was written. Check every reader of `glb_object_key` (backfills, USDZ conversion) still
   works.
2. In `normalizeGlb`, also index non-indexed TRIANGLES primitives (reuse the 06g helper), so new full GLBs open in
   Scene Viewer too. The default scene is already handled there.
3. Do **not** regenerate existing full GLBs and do not delete old objects. Record both as follow-ups in the
   verification doc.
4. **Tests:** the key format; a non-indexed source → a normalized full GLB with indices; the pipeline stores under
   the hashed key (with mocks).

## Verify
- Mobile: eslint, typecheck and full jest.
- Worker: lint, typecheck and tests.

Write `docs/tasks/mobile/M7-06i-verification.md`.

## Architect review (must follow; overrides anything above)

**Part A**
1. **Shared whitelist helper.** `whitelist()`, `exactKeys`, `allowedKeys`, `vector` and the `attributeValues` map
   are private in `captureV2Contract.test.ts` (≈ 14–33).
   - Move them to a test-only helper `src/__tests__/helpers/captureV2Whitelist.ts`. It must not be a `*.test.ts`
     file; jest must not treat it as a suite (check `testMatch`).
   - The existing contract test imports it **unchanged** and still passes.
2. **Never weaken the contract for real data.** The helper checks:
   - `durationSeconds × 10` is near an integer;
   - `transitions > 0`;
   - non-empty `polygonCorners`;
   - attribute values come from the closed enum lists.

   If a real file fails any of these, **report the failing assertion and stop**; do not change the helper or the
   file. Also assert the exact top-level keys of both files.
3. **README.** State that the files contain no location data and no world anchoring (local scan coordinates only),
   that they describe the floor plan of the owner's own home, and that they are committed with the owner's consent
   as regressions.

**Part B**
4. **Both write sites.** Use `fullGlbObjectKey` at both full-GLB write sites: the upload (`pipeline.ts` ≈ 132) and
   the parametric box (≈ 181).
   - Readers of `glb_object_key` read the stored value, so they need no change: `usdz-backfill.ts` ≈ 42,
     `mobile-backfill.ts` ≈ 73 / 47, and the API `presignGet`. Seeds set their own keys.
   - Add a test that `fullGlbObjectKey` ≠ `mobileGlbObjectKey` for the same buffer.
5. **Indexing in `normalizeGlb`.**
   - Extract or export the 06g helper (`indexMobileTriangles`, `glb.ts` ≈ 146); `buildMobileDerivative` behaviour
     stays identical.
   - Call the indexing **before** `dedup` / `prune`.
   - Test: a weld-ineligible primitive (morph targets, non-TRIANGLES) is preserved, and the triangle count and
     bounds are unchanged.
   - Skip welding above 500k vertices (log it), and note this in the verification doc.
6. **Normals stay out of scope for the full GLB.** The `sourceReport` warning stays as it is.
7. **Mocks.** Pipeline tests mock `putObject` and `updateAsset`; nothing touches the DB or storage.
8. **Follow-ups to record:** existing `glb_url` rows stay on the old keys until regeneration (the Android fallback
   stays stale), and old objects need a later cleanup (GC).
