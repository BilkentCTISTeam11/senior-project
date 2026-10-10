# M7-06f review fixes (Code Reviewer)

Apply these to the uncommitted M7-06f work. Same rules:
- **do not run the backfill** against the dev DB or storage;
- `/tmp/keyif-m7-06f-*` paths;
- do not commit.

1. **Blocker: the concurrency guard is a no-op** (`mobile-backfill.ts` ≈ 46–47).
   - `glb_object_key` never changes for an asset (`pipeline.ts` ≈ 132, 179), so a pipeline reprocess during the run
     would be overwritten.
   - Select `updated_at` and add `AND updated_at = $5` to the UPDATE (`updateAsset` always bumps it, `db.ts` ≈ 23).
   - Strengthen the "changed during the run" test: assert the guard column is in the SQL and in the parameters.
2. **Tests that would pass with the feature broken:**
   - pin the order "normals after simplify": e.g. assert the normals pass sees the simplified triangle count
     (spy / inject), or that the normals match the simplified faces;
   - add a normalized int16 POSITION input (KHR_mesh_quantization) and assert correct normals.
3. **Degrade gently.** If one primitive has out-of-range indices or non-finite positions, skip it in the normals
   pass, count it in the report (`skippedNormalPrimitives`) and keep building the derivative.
4. **Comment** that morph targets get no target NORMAL deltas (valid glTF).
5. **Verification doc:**
   - record the follow-up that the full GLB still uses a fixed immutable key (`pipeline.ts` ≈ 132, `storage.ts`
     ≈ 24), so reprocessed full GLBs and the Android `glbUrl` fallback can serve stale bytes;
   - list old `.mobile.glb` cleanup as a follow-up.

Then run worker lint, typecheck and tests. Update the verification doc.
