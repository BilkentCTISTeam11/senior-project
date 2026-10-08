# M7-01a implementation and verification — 2026-10-08

Implemented in `feature/mobile-m7`, without commits, dependency changes, native modules, or native builds. No servers in `keyif:servers` were restarted.

`POST /rooms/capture` validates normalized geometry, applies the customer/DTO/feature/consent/quota/geometry checks in order, generates ids and sets CAPTURE/A provenance. Room creation and a new CAPTURE grant share one transaction. `POST /users/me/consents/capture/withdraw` is idempotent (204), retains existing rooms, and requires consent for subsequent capture. Consent and furniture flags require actual JSON booleans.

The mobile normalizer uses one rigid transform for the floor, openings and furniture. Object yaw uses the owner-approved column-major `atan2(-m[2], m[0])` correction. Ceiling bounds are shared with the API and review controls. The raw scan is discarded after normalization; review state is memory-only and cleared on account changes. A saved room id survives a design failure so retries create no duplicate room. Native `startCapture()` still rejects with `UNSUPPORTED` on every platform; the sample action is development-only.

The small web-editor change mounts non-interactive, semi-transparent grey proxy boxes beside the room shell. Hidden objects are excluded; each box's bottom is at `position.y`. Mention this editor change in any subsequent PR.

## Initial implementation verification output

| Check                                                          | Result                                                                                   | Output                                                                                                               |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint`                                                    | exit 0                                                                                   | [lint log](/tmp/keyif-m7-lint.log)                                                                                   |
| `pnpm typecheck` (whole workspace)                             | exit 0                                                                                   | [typecheck log](/tmp/keyif-m7-typecheck.log)                                                                         |
| `pnpm test` (whole workspace)                                  | exit 0; all unit suites passed                                                           | [unit log](/tmp/keyif-m7-unit-tests.log)                                                                             |
| Mobile Jest, final rerun                                       | **41 suites, 493 tests passed**                                                          | [Jest log](/tmp/keyif-m7-jest.log)                                                                                   |
| Full isolated API e2e, requested post-DTO rerun                | **23 files, 187 tests passed**                                                           | [API e2e log](/tmp/keyif-m7-api-e2e.log)                                                                             |
| Full mobile web e2e                                            | **35 tests passed**                                                                      | [Playwright log](/tmp/keyif-m7-mobile-e2e.log)                                                                       |
| Web unit tests                                                 | **18 files, 110 tests passed**                                                           | [web log](/tmp/keyif-m7-web-tests.log)                                                                               |
| `expo export --platform all --output-dir /tmp/keyif-m7-export` | exit 0; iOS, Android and web bundles emitted                                             | [export log](/tmp/keyif-m7-export.log)                                                                               |
| `api-client check`                                             | exit 1 at its diff-against-HEAD gate; generation succeeded, with no generated-file drift | [check log](/tmp/keyif-m7-api-client-check.log), [SHA-256 comparison](/tmp/keyif-m7-api-client-reproducibility.json) |
| `expo-doctor` with network access                              | **20/21 checks passed**; four existing Expo packages are one patch behind                | [doctor log](/tmp/keyif-m7-expo-doctor.log)                                                                          |

The requested rerun after the final `room.dto.ts` changes used:

```bash
node /tmp/keyif-m7-api-e2e.cjs > /tmp/keyif-m7-api-e2e.log 2>&1
```

The launcher exited **0**. Final output:

```text
Test Files  23 passed (23)
     Tests  187 passed (187)
  Start at  21:37:28 (2026-10-08, Europe/Istanbul)
  Duration  33.14s
```

API e2e ran only with database **`keyif_mobile_e2e`**, **`REDIS_URL=redis://localhost:6379/5`**, and a temporary worker. The launcher checked these URLs before migrations, seed, worker startup or tests. The temporary worker was stopped; its process was absent at the final check. No API e2e ran against `keyif_mobile`.

The web capture test reads a clone of the actual outgoing fetch Request, because Chromium's network record returned `null` for `postDataJSON()` on this streaming request. It checks the precise allowed top-level keys and rejects floors, transforms, raw scan fields, media and raw element fields inside openings/furniture. The Jest review-save test also asserts these properties on the save call. These privacy assertions remain in place.

`api-client check` runs `openapi:export`, `generate`, then `git diff --exit-code -- .`. Its last command compares the newly implemented endpoints/types/export against HEAD, so it exits 1 in this intentionally uncommitted checkout. A second generation left `openapi.json` and `schema.d.ts` byte-for-byte unchanged (SHA-256 comparison). The API build and generator themselves succeeded.

`expo-doctor` expects `expo ~57.0.27`, `expo-constants ~57.0.21`, `expo-linking ~57.0.12`, and `expo-router ~57.0.25`; the checkout has 57.0.26, 57.0.20, 57.0.11, and 57.0.24 respectively. Dependencies were left unchanged. Its earlier sandbox attempt could not reach the validation APIs; the final network-enabled run completed those checks.

## Review fixes — 2026-10-08

Applied every item in `M7-01a-review-fixes.md` to the existing uncommitted implementation:

- Consecutive vertices are merged against the last kept point at 2 cm. The closed outline is simplified with Douglas–Peucker at 3 cm, then passed through the shared winding and polygon validation helpers. Where an opening cannot fit the unconstrained chords, jamb-adjacent raw vertices become simplification anchors; Douglas–Peucker still runs between those anchors. This keeps the 0.3 m bay window on one chord without relaxing the tolerance. Area changes above 2% produce a coded warning with a percentage.
- Class-A entry hides the card while entitlements are loading or have failed; it cannot incorrectly route those states to Premium plans.
- The normalizer returns `CaptureNormalizationError` codes and `CaptureWarning` objects (`code` plus numeric `params`). NO_FLOOR, TOO_COMPLEX and INVALID_POLYGON have the requested English and Turkish messages. Other errors retain the generic UI message; warnings are also translated only in the UI.
- CAPTURE_CONSENT_REQUIRED clears pending consent, invalidates `['me']` with `refetchType: 'all'` so inactive stale data is refreshed too, and replaces review with consent. The test covers the subsequent checkbox and successful `consent: true` save.
- Openings require a centre within 0.3 m of the selected line segment and parallelism within 10°. Objects require a centre inside the outline or within 0.2 m of its boundary. The two-floor fixture excludes the hallway door and furniture from the other room while preserving allowed boundary cases.
- The new 45° furniture fixture checks explicit expected footprint corners after a nonzero room alignment. The web e2e additionally inspects the mounted Three.js scene through React Three Fiber's existing exported live-root registry. It proves there is exactly one visible proxy box with the server object id, BoxGeometry and opacity 0.4; removing the viewport mount makes this assertion fail. No production debug API or editor code was added. Existing store and outgoing-payload privacy assertions remain.

Accepted limitations (document only, as requested):

- Concurrent first captures can create two active CAPTURE consent rows. This is accepted for M7-01a; withdrawal updates all active rows. No migration or concurrency change was added.
- The atomicity e2e only exercises failures before the room write. It does not inject a failure after the room has been written to prove rollback at that point.

Review-fix verification:

| Check                                                                 | Result                                                                                                                        | Output                                                |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Mobile ESLint (`eslint src e2e/web/capture.spec.ts --max-warnings 0`) | exit 0                                                                                                                        | [lint log](/tmp/keyif-m7-review-lint.log)             |
| Mobile typecheck                                                      | exit 0                                                                                                                        | [typecheck log](/tmp/keyif-m7-review-typecheck.log)   |
| Full mobile Jest                                                      | **41 suites, 508 tests passed**                                                                                               | [Jest log](/tmp/keyif-m7-review-jest.log)             |
| Focused capture web e2e, including mounted proxy mesh                 | **1 test passed**                                                                                                             | [capture log](/tmp/keyif-m7-review-capture-e2e.log)   |
| Full mobile web e2e                                                   | **35 tests passed**                                                                                                           | [Playwright log](/tmp/keyif-m7-review-mobile-e2e.log) |
| `expo export --platform all --output-dir /tmp/keyif-m7-review-export` | exit 0; iOS, Android and web exported                                                                                         | [export log](/tmp/keyif-m7-review-export.log)         |
| Isolated API e2e                                                      | Not rerun in this review pass: no API files changed. The requested post-DTO run above remains **23 files, 187 tests passed**. | [API log](/tmp/keyif-m7-api-e2e.log)                  |

Files changed in this review pass:

- `apps/mobile/src/capture/normalizeCapture.ts`
- `apps/mobile/src/capture/types.ts`
- `apps/mobile/src/capture/store.ts`
- `apps/mobile/src/capture/flow.ts`
- `apps/mobile/src/app/rooms/new.tsx`
- `apps/mobile/src/app/rooms/capture.tsx`
- `apps/mobile/src/app/rooms/capture-review.tsx`
- `apps/mobile/src/i18n/locales/en.json`
- `apps/mobile/src/i18n/locales/tr.json`
- `apps/mobile/src/__tests__/captureNormalizer.test.ts`
- `apps/mobile/src/__tests__/captureFlow.test.tsx`
- `apps/mobile/e2e/web/capture.spec.ts`
- `docs/tasks/mobile/M7-01a-verification.md`

## Final CaptureResult contract

`Vec3` is `{ x: number; y: number; z: number }`. Units are metres, Y-up, right-handed; transforms are column-major and local floor corners are transformed into world space. The wire contract for M7-01b is:

```ts
/** RoomPlan matrix: 16 column-major values, translation in indices 12–14. */
export type CaptureTransform = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
export interface CaptureElement {
  identifier: string;
  parentIdentifier?: string;
  transform: CaptureTransform;
  dimensions: Vec3;
}
export interface CaptureResult {
  version: 1;
  walls: CaptureElement[];
  doors: (CaptureElement & { isOpen?: boolean })[];
  windows: CaptureElement[];
  openings: CaptureElement[];
  objects: (CaptureElement & { category: string })[];
  floors: { transform: CaptureTransform; polygonCorners: Vec3[] }[];
}
```

## Check by hand

1. With a premium customer in development mode, open `/rooms/capture`, read/accept consent, and use the sample scan. Review counts, name, ceiling bounds, warnings, and furniture visibility. Save, then confirm that only visible furniture appears as grey proxy boxes in the editor; the boxes cannot be selected or dragged.
2. In Settings → Privacy → Room scan consent, cancel once, then confirm withdrawal. Existing rooms should remain. Reopen capture and verify the checkbox is required again.
3. Confirm the scan card is absent on web. On an existing class-A device build, free plans should show “Available on Premium” and navigate to plans; premium should enter capture. Class B retains the depth note. Starting a real scan currently reports unsupported.
4. Check Turkish and English labels, screen-reader labels/toggle states, and large text up to the 1.6× native font cap. Check the ceiling button row and consent confirmation on a narrow screen.
5. If exercising the design-quota path, return from plans and retry; the network panel must show no second room POST. Check `?place=<product UUID>` survives entry, review and editor navigation. Restarting the app must discard an unsaved review.

## Files changed

The task-spec yaw correction is the owner-authorized update already present in this checkout. All implementation/test files and this report are listed below.

- [apps/api/src/rooms/dto/room.dto.ts](/Users/ulasctmac/projects/keyif-mobile/apps/api/src/rooms/dto/room.dto.ts)
- [apps/api/src/rooms/rooms.controller.ts](/Users/ulasctmac/projects/keyif-mobile/apps/api/src/rooms/rooms.controller.ts)
- [apps/api/src/rooms/rooms.service.ts](/Users/ulasctmac/projects/keyif-mobile/apps/api/src/rooms/rooms.service.ts)
- [apps/api/src/users/users.controller.ts](/Users/ulasctmac/projects/keyif-mobile/apps/api/src/users/users.controller.ts)
- [apps/api/test/capture.e2e.ts](/Users/ulasctmac/projects/keyif-mobile/apps/api/test/capture.e2e.ts)
- [apps/mobile/e2e/web/capture.spec.ts](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/e2e/web/capture.spec.ts)
- [apps/mobile/src/\_\_tests\_\_/captureFlow.test.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/__tests__/captureFlow.test.tsx)
- [apps/mobile/src/\_\_tests\_\_/captureNormalizer.test.ts](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/__tests__/captureNormalizer.test.ts)
- [apps/mobile/src/\_\_tests\_\_/roleGuard.test.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/__tests__/roleGuard.test.tsx)
- [apps/mobile/src/app/\_layout.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/app/_layout.tsx)
- [apps/mobile/src/app/rooms/capture-review.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/app/rooms/capture-review.tsx)
- [apps/mobile/src/app/rooms/capture.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/app/rooms/capture.tsx)
- [apps/mobile/src/app/rooms/new.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/app/rooms/new.tsx)
- [apps/mobile/src/app/settings/index.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/app/settings/index.tsx)
- [apps/mobile/src/capture/capture.api.ts](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/capture/capture.api.ts)
- [apps/mobile/src/capture/capture.ts](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/capture/capture.ts)
- [apps/mobile/src/capture/flow.ts](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/capture/flow.ts)
- [apps/mobile/src/capture/normalizeCapture.ts](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/capture/normalizeCapture.ts)
- [apps/mobile/src/capture/sample.ts](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/capture/sample.ts)
- [apps/mobile/src/capture/store.ts](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/capture/store.ts)
- [apps/mobile/src/capture/types.ts](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/capture/types.ts)
- [apps/mobile/src/i18n/locales/en.json](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/i18n/locales/en.json)
- [apps/mobile/src/i18n/locales/tr.json](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/i18n/locales/tr.json)
- [apps/mobile/src/rooms/FloorPlanCanvas.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/mobile/src/rooms/FloorPlanCanvas.tsx)
- [apps/web/src/editor/three/CapturedObjectsMesh.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/web/src/editor/three/CapturedObjectsMesh.tsx)
- [apps/web/src/editor/three/Viewport.tsx](/Users/ulasctmac/projects/keyif-mobile/apps/web/src/editor/three/Viewport.tsx)
- [apps/web/src/editor/three/capturedObjects.test.ts](/Users/ulasctmac/projects/keyif-mobile/apps/web/src/editor/three/capturedObjects.test.ts)
- [apps/web/src/editor/three/capturedObjects.ts](/Users/ulasctmac/projects/keyif-mobile/apps/web/src/editor/three/capturedObjects.ts)
- [docs/tasks/mobile/M7-01a-review-fixes.md](/Users/ulasctmac/projects/keyif-mobile/docs/tasks/mobile/M7-01a-review-fixes.md)
- [docs/tasks/mobile/M7-01a-room-capture-api-normalizer.md](/Users/ulasctmac/projects/keyif-mobile/docs/tasks/mobile/M7-01a-room-capture-api-normalizer.md)
- [docs/tasks/mobile/M7-01a-verification.md](/Users/ulasctmac/projects/keyif-mobile/docs/tasks/mobile/M7-01a-verification.md)
- [packages/api-client/openapi.json](/Users/ulasctmac/projects/keyif-mobile/packages/api-client/openapi.json)
- [packages/api-client/src/index.ts](/Users/ulasctmac/projects/keyif-mobile/packages/api-client/src/index.ts)
- [packages/api-client/src/schema.d.ts](/Users/ulasctmac/projects/keyif-mobile/packages/api-client/src/schema.d.ts)
- [packages/scene-schema/src/index.ts](/Users/ulasctmac/projects/keyif-mobile/packages/scene-schema/src/index.ts)
