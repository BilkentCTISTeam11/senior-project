# M8-13 — Review fixes

Two read-only reviews (Code Reviewer: API, data, assets, import; Frontend Developer: rendering). Apply all items; the
M8-13 rules still apply (guarded `/tmp/keyif-m8-13-e2e.cjs`, never the dev DB or the shared bucket, no seed, the import
only with stubs or `--dry-run`, `/tmp/keyif-m8-13-*`, no servers, no browser e2e, do not edit `M8-qa-status.md`, no
commit).

## MUST-FIX
1. **The prod import must not touch the bucket policy** (`proxy-import.ts` ≈ 110 → `ensure-bucket.ts` ≈ 21–39). R2
   does not implement bucket policies, and on S3/MinIO `PutBucketPolicy` replaces the whole policy. In the import:
   - `NODE_ENV=production`: `HeadBucket` only; fail clearly if the bucket is missing; never create a bucket or put a
     policy;
   - otherwise (dev): ensure the bucket and policy only with an explicit `--ensure-bucket` flag; without it, the same
     `HeadBucket`-only check;
   - tests with the stubbed client for all three paths. Update the owner commands in the verification doc.

## SHOULD-FIX
2. **Two templates can never be picked:** `kenney-table-lamp` → `SURFACE`, `kenney-basin` → `WALL` in
   `sources.json`; re-run the converter; `proxyChecks` must pass (WALL back plane). Add a converter/unit assertion
   that each template's `anchorType` is in its keys' `allowedAnchors`.
3. **Thin axes:** skip the distortion cap, and leave the axis out of Σ|log|, on any axis where both the object and the
   template are under 5 cm (mirror depth, rug height). Tests.
4. **Size tolerance applied once:** the converter writes ranges equal to the bounds (cm, rounded); the picker's 25 %
   tolerance is the only slack. Regenerate the manifest; tests.
5. **Partial imports:** a real import aborts before any upload when any entry is invalid, unless `--allow-partial`.
6. **"Opaque" means depth writes** (`capturedProxyModel.ts` ≈ 37–39): the clone also sets `depthWrite = true` and
   `alphaTest = 0` (unless the source uses MASK). Test.
7. **Admin `captureKeys`:** map `PROXY_CAPTURE_KEYS` to a TR/EN error; replace the free-text field with a multi-select
   or datalist of live canonical item/fixture keys from `CAPTURE_REGISTRY`; reset the edit field from
   `mesh.captureKeys` when editing starts; show the keys in the read-only view. Tests (create sends JSON, edit sends an
   array, error shown).
8. **Picking per render** (`CapturedObjectsMesh.tsx` ≈ 23–31): `memo` the component and memoise the picks on
   `[objects, templates]`; a memoised per-object child.

## NIT
9. `--dry-run` works without `--yes` under `NODE_ENV=production` (check `dryRun` first).
10. Pre-check the `capture_keys` column with a clear message ("apply the migration first").
11. Deduplicate `captureKeys`.
12. List the 16 reused files by name in `seed/assets/LICENSES.md`'s M8-13 section.
13. Converter: loops instead of `Math.min(...array)`.
14. Material cache: an LRU (e.g. 64 entries) that disposes evicted clones; dispose on template change.
15. Picking box on a raycast-only layer instead of an extra draw (or note the cost if layers break the M8-12 tests).
16. Desaturate in sRGB space (convert, lerp 20 % to `#808080`, convert back).
17. Verification doc: a GLB that fails once stays a box until reload (drei cache), same as products.
18. Tests: a placed item or handle overlapping a GLB proxy still wins the click; `Edges` on the named box while a
    template is shown.

## Verify
Rerun what the fixes touch: scene-engine tests; web typecheck, lint, unit; API lint, typecheck, unit, the whole
isolated e2e (unchanged guards), `api-client check`; converter and `--dry-run` import; mobile typecheck/jest. Add a
"## Review fixes" section to `M8-13-verification.md`.
