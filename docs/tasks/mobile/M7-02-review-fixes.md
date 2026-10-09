# M7-02 review fixes (Code Reviewer)

Apply these to the uncommitted M7-02 work. Same rules as M7-02:
- no new dependencies;
- no physical-device build or install;
- prebuild and the simulator-only pod `xcodebuild` are fine;
- do not commit;
- do not restart servers.

Dev storage writes are allowed only for the regeneration in item 1, plus the `usdz_url` updates it needs. Line
numbers are from the review; re-check them.

## Must fix
1. **Convert USDZ from the full normalised GLB, never from the mobile GLB.**
   - The problem: `pipeline.ts` (processAsset ≈139, generateParametric ≈188) and `usdz-backfill.ts` (≈33–37) pass the
     mobile GLB to Blender.
     - The mobile GLB always uses `EXT_meshopt_compression`, and its textures are WebP with `EXT_texture_webp` required
       (`glb.ts` ≈102–112).
     - Blender 4.2.3 (the production image) cannot import meshopt, so every production USDZ would fail silently.
     - Quick Look does not support WebP textures.
   - Fix: always pass the normalised full GLB (`out` / `glb`, or the `glb_object_key` object in the backfill).
   - In the USDZ script, make sure every texture written into the USDZ is PNG or JPEG. If an image is WebP (or anything
     else), convert it to PNG before `usd_export`.
   - Update the pipeline test that currently asserts the mobile buffer: it must assert the full GLB.
   - Add an opt-in integration test, skipped unless `KEYIF_BLENDER_IT=1`, that runs the real local Blender on:
     - a textured seed GLB: the USDZ's first entry is `.usdc`, it has no `.webp` entries, `upAxis` is Y and the bounds
       match;
     - the meshopt mobile GLB of the same asset: it must not be used, so this only documents that it is never chosen.
       Skip this case if it adds no value.

     Run it once locally and report the output.
2. **Clear a stale `usdz_url` when an asset is processed again.** `pipeline.ts` ≈133 resets `mobileGlbUrl` to null but
   leaves `usdz_url` alone. Set `usdz_url = NULL` in the same places that reset the mobile URL (ADMIN_REVIEW and the
   parametric path), before the derivative runs.
3. **Version the USDZ object key.**
   - Objects are stored with `immutable` caching, and the app caches by `sha256(url)`, so a regenerated file never
     reaches devices.
   - Fix: write to `products/<productId>/assets/<assetId>.<first 12 hex of sha256(usdz)>.usdz` and store that URL.
     Apply this to the pipeline and the backfill.
   - Do not delete old objects. Mention the orphans in the verification doc.
   - Then regenerate the 27 dev USDZ files from the full GLBs with the fixed script, and update `usdz_url` for exactly
     those assets. Use the backfill code path, e.g. a `--force` flag that also selects assets whose `usdz_url` is not
     null. Report the rows.
   - Check one textured result with `unzip -l` (no `.webp`).

## Should fix
4. **The BUSY error code is used for the wrong cases.** `ARQuickLookPresentation.swift` ≈49–61 returns `BUSY` when there
   is no presenter or window scene, or when the app is in the background. Return `INTERRUPTED` in those cases, and keep
   `BUSY` only for a second operation. Map `INTERRUPTED` in `arCommon.ts` to a new message: tr "AR açılamadı, tekrar
   dene." / en "Couldn't open AR. Try again."
5. **Cancel on leave.**
   - Add `cancelARQuickLook()`. It finishes a pending operation with `CANCELLED` only while it is still downloading or
     waiting to present, never once Quick Look is on screen.
   - `ARButton` calls it on unmount when its own request is in flight.
   - JS ignores `CANCELLED` (no toast).
6. **No HTTP fallback origin in production.** `app.config.ts`:
   - inject `KeyifARAssetOrigin` only when `EXPO_PUBLIC_ASSET_URL` is set, or when `EXPO_PUBLIC_WEB_URL` uses `http:`
     (dev);
   - an HTTPS web URL with no asset URL → no key, so HTTPS only.

## Document only (in `M7-02-verification.md`)
7. **Derivatives run inside the asset job.** If the worker dies in Blender, BullMQ retries the whole job and the status
   flips back to CONVERTING. This is accepted for now; a separate derivative job is a follow-up for the backend owner.
8. **Any HTTPS host is accepted for Quick Look downloads.** The URL comes from our API, and redirects are re-checked.
   This is accepted.
9. **Android:** `canOpenURL` on HTTPS is true on any device with a browser, so devices without ARCore also show the
   button; this is accepted by the amendment. Device QA on the S24 must check that Scene Viewer loads the dev
   `http://…local:9000` GLB. If it needs HTTPS, say so in the QA notes.
10. `Caches/ar` has no size limit; the OS purges caches. Accepted.

Then run:
- worker tests, typecheck and lint;
- mobile eslint, typecheck and jest;
- `test:e2e:web` if the mobile JS changed;
- `expo prebuild --platform ios` and the simulator pod `xcodebuild`.

Update `M7-02-verification.md`. Report files and results.
