# M9-1a — architect review (2026-10-30)

**Verdict: APPROVE WITH CHANGES.** The direction is sound: a per-account flag, a private bucket, a model pinned by sha256, on-device compile, and reuse of the mark path. One blocker and eight majors must go into the spec before Part 1 starts. Every claim below was checked against `main` 5db35a3.

## Blocker

**1. Object ids are owned by the server; the normaliser must not mint them.** `CapturedObjectInputDto` has no `id` field (`room.dto.ts:353-372`), and `forbidNonWhitelisted` is on (`main.ts:31`). The server mints ids itself (`rooms.service.ts:457`) and keeps them on later updates (`:709, :732`). The normaliser deliberately sends no ids (`normalizeCapture.ts:535-539`). If the spec's "fresh UUID minted at capture" (§0.6, §7) is implemented, every save with a detection fails with 400.
*Change:* the normaliser emits no `id`, and the review store keeps its index-based model. State that the server's `randomUUID` per object already satisfies the P3 rule (unique per room, stable across saves). Add an API e2e test: a capture with DETECTOR objects and no ids gets distinct server ids.

## Major

**2. Detected marks cannot be appended "before reseatMarks" with the current timing.** `reseatMarks` runs in `captureView(didPresent:)` (`RoomCaptureHost.swift:534-539`). The cluster snapshot is only taken later, at preview confirm (`:409-419`).
*Change:* take `detector.snapshot` inside the existing `.scanning` `frameTap.whenIdle` block, before `captureSession.stop()` (`:393-403`). Store it, and append the marks in `didPresent` just before `reseatMarks`. Specify the synthesised `SurfaceHit`:
- `kind` comes from the cluster surface;
- `surfaceId` comes from the cluster, which the wall lookup needs;
- `worldPoint` and `normal` must be finite, because `isFinite` checks the normal (`SurfacePlacement.swift:271-275`);
- a new `method` value, `detector`.

**3. Admin area.** `AdminUsersController` is `@AdminAreas('users')`, and MODERATOR has `users` (`admin-access.ts:16`). As written, a moderator could hand out model weights that are not yet licence-cleared.
*Change:* annotate the PUT handler with `@AdminAreas('settings')`. The guard prefers handler metadata (`roles.guard.ts:43`), so the route becomes SUPER_ADMIN only, and ANALYST stays read-only. Add tests that MODERATOR and ANALYST are refused.

**4. Legacy `source` gate.** `source` is optional (`scene-schema index.ts:106`). Old objects without it count as ROOMPLAN (`store.ts:109`). Gating on `source !== 'ROOMPLAN'` would treat those legacy objects as editable. `retypeCapturedObject.ts` also serves the API retype endpoint (`rooms.service.ts:334`).
*Change:* use `source === 'MANUAL' || source === 'DETECTOR'` everywhere. Also list the sites §8 misses:
- `ObjectTypePicker.tsx:51`;
- `ObjectCorrections.tsx:59` (the resize fields);
- `structures.ts:57, 80, 110`. DETECTOR must **not** count as structure-trusted.

The `retypeCapturedObject.ts` edit is a scene-schema change. Ship it with the API, as release order requires, and drop "Schema and API: no change".

**5. Required env var.** Making `S3_PRIVATE_BUCKET` required breaks:
- every other window's dev API and e2e as soon as they merge `main` (catalogue, roomplan, AI);
- the live deploy, if the bucket is not in place yet (`deploy.sh` healthcheck).

*Change:* make it optional. When it is unset:
- `PrivateStorageService` is disabled;
- the endpoint answers `DETECTOR_NONE`;
- `ping` reports it.

Create the bucket automatically only when `NODE_ENV !== 'production'`. Never apply CORS or a public policy, unlike `storage.service.ts:43-76`.

**6. Archive and cache hardening.**
- Validate `sha256` as `^[0-9a-f]{64}$` on the native side before building `Application Support/detector/<sha256>`, because it comes from JS.
- Enforce the byte cap during the transfer and on redirects. Reuse the `ARUsdzDownload` pattern (`ARQuickLookPresentation.swift:149-231`).
- Add a total-uncompressed cap (e.g. 128 MB) and a per-file cap. The entry cap alone does not stop an lzfse bomb.
- Extract by decoding the headers yourself (`ArchiveStream.decodeStream`, reading `TYP`/`PAT`/`DAT`). Allow only `D` and `F` entries whose path components are not empty, `.` or `..`. Write them yourself rather than trusting `extractStream`.
- Make `ensureDetectorModel` single-flight (an actor), so two screens cannot download at the same time.
- Validate the registry `version` as `^[a-z0-9][a-z0-9.-]{0,63}$`, because it forms the storage key.

**7. The device check has no working environment.** In Release:
- https is enforced;
- the presigned host is `S3_ENDPOINT` (`localhost:9000` in `.env.example`);
- `__DEV__` is false.

So steps 1–6 can only run against live R2, which is not deployed until after the merge.
*Change:* split §10 Device into two runs.
- **(a)** A Debug dev build against the local API (LAN `S3_ENDPOINT`), with an http-origin allowance for Debug only, like `EXPO_PUBLIC_ASSET_URL`. Do **not** set `KEYIF_DETECTOR`, so the download path is the one exercised.
- **(b)** A Release compile and symbol check in CI or locally: the detector compiles, and no bundled model is present.

A Release run on the phone against `m.renoda.app` happens only after the owner's go for the deploy. Also add a check of floor and ceiling placement through `placementDebug`: the fix in c11aa9c has never been verified on a device, and without it no floor or ceiling suggestions appear (field results §2).

**8. Registering a model on the live server.** `pnpm --filter @keyif/api detector:register` cannot reach the live DB and bucket from the Mac.
*Change:* build the CLI into the api image and run it through an `ops`-profile wrapper. Model it on `infra/catalog-import.sh` and the `importer` service (`docker-compose.prod.yml:42-77`): archive mounted read-only, explicit env only, `--yes`. Document the steps in `deploy-ai-server.md`.

**9. Suggestion state and the review screen.** The review store keeps several arrays in step, by index (`store.ts:146-160`).
*Change:*
- Keep `suggested: true` in the memory-only `meta.objects[i]`, which `removeObject` already removes in step.
- "Ekle" clears it, "Kaldır" calls `removeObject`, and `saveCapture` filters it out next to `convertedIds` (`flow.ts:57, 73`).
- Exclude suggestions from `deriveLevelCandidate` and `deriveRoomStructure`, and from the object count (`capture-review.tsx:132`). Draw them distinctly on the plan.
- Count dropped detected marks separately from `MARKS_DROPPED` (`normalizeCapture.ts:385-388, 498`). Otherwise a user who never added a mark gets a "marks dropped" warning.
- Never set `rawCategory` on DETECTOR objects, so `classifyCapturedObjects` skips them (`captureClassify.ts`, skip when `rawCategory === undefined`).

Accepted DETECTOR objects then get server ids and work with per-design `capturedEdits` like any other object. The editor has no source-specific code.

## Minor

**10. The per-class thresholds target the wrong classes.**
- bed, bathtub, toilet and refrigerator are `roomPlanDuplicate`, and sink is `null` (`detectorClasses.ts:20-61`), so none of them can ever be eligible.
- Use ceiling_fan, microwave and the mapped wall classes from field results §3.
- Apply the threshold inside `reason()`, before the `limit` slot is taken (`RoomDetectorMath.swift:218-228`).

**11. Duplicates across classes.** Fusion is keyed per class (`:231-241`), and the field data shows the same object flipping between classes. Before the limit, run a pass that keeps the higher-scoring of two eligible clusters on the same surface within the cluster radius.

**12. Size mapping per anchor.** For flat keys (`textiles.rug`, `lighting.ceiling|spotlight|track`), `size.y` is a foreshortened **depth**, not a height (`RoomDetectorMath.swift:55-58`). Map it to depth and take height from `markDefaults`. Optionally, floor items within 0.3 m of a wall take that wall's yaw.

**13. The `classOrderSha256` match is undefined.** Say that native compares the model metadata `class_order_sha256` (`RoomDetector.swift:99`) with the pinned value from the endpoint, and fails with `MODEL_CONTRACT` on a mismatch.

**14. The kill switch needs a client rule.** Call `clearDetectorModel` on `DETECTOR_DISABLED` or `DETECTOR_NONE`, on sign-out or account switch, and when `/me.features` lacks the flag. Keep the cache on network errors. An older API without `features` means off.

**15. Throttling is per IP, not per user.** The global `ThrottlerGuard` keys on IP and uses in-memory storage (`app.module.ts:75`, `rate-limit.module.ts`). Either say "per IP via `@Throttle`" or add a tracker keyed by user.

**16. `licenceStatus` is not enforced anywhere.** Either refuse an `INTERNAL_TEST_ONLY` model unless the account is flagged (which is true today, so say so) or call the field informational. Do not imply that it is a gate.

**17. Release UX and the status API.**
- Say whether `RoomDetectorOverlay` shows in Release. Recommendation: off.
- `detectorModelStatus()` returns `{state, version?, code?}`, not strings to parse.

**18. Delivery.**
- Consider splitting Part 1 into 1a (flags, admin, `/me`) and 1b (bucket, registry, endpoint, CLI).
- Give the JS orchestration (the `/me` gate, the endpoint call and `ensureDetectorModel`) to Part 2.
- Tell P3 about the `CapabilitiesModule.swift` hunk before Part 2 starts.

**19. Tests to add.** Each new rule in #1–#16 gets a test.

## §12 answers

1. **Use `.aar` of the `.mlpackage`, compiled on the device.**
   - `MLModel.compileModel(at:)` accepts an `.mlpackage` and writes a temporary `.mlmodelc`, which must be moved. This is Apple's documented pattern for downloaded models.
   - iOS has no public unzip, so AppleArchive (iOS 15+, target 17) is the dependency-free choice, provided it is hardened as in #6.
   - A precompiled `.mlmodelc` ties the model to the compiler version. `.mlmodel` does not apply to an ML Program export.
   - The first ANE load still costs about 3 s (field results §1), so pre-warm the model when it becomes ready.
2. **Use a sidecar `model.json`** from `ml/detector-train/tools`. Node cannot read `.aar` without the macOS `aa` tool. The CLI checks the sidecar's sha256 against the archive, and native re-checks the contract on load.
3. **Use a separate token now.**
   - The worker gets the whole `.env.production` (`docker-compose.prod.yml:98`) with the asset token.
   - M9-1b puts user crops in this bucket, so rotating the token later costs more.
   - In production, refuse to start when the private key equals `S3_ACCESS_KEY_ID`, like the backup rule (`:148`).
4. **No.** Backups have `renoda-backups` and their own token, used only by the backup container. Keep that isolation.
