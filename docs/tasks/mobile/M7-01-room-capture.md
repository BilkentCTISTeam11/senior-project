# M7-01 — Room capture with RoomPlan: scan, review, save as a room

Status: open

Branch `feature/mobile-m7`. Read `docs/tasks/mobile/M7-00-plan.md` first. SRS: FR-CAP-01…07 (capture), FR-SUB-11 (plan
gating), FR-ROOM-*, CON-07 (units/axes), CON-12 (no reconstructed mesh), NFR-MNT-02 (normalize on device),
NFR-PRIV (consent). Background: `docs/ops/mac-ios.md` (capture notes), `docs/tasks/05-vertical-placement-and-roomplan.md`
(schema limits: one flat floor, yaw-only rotation).

## Goal

On a LiDAR iPhone (capability class A), a signed-in customer whose plan allows capture:
1. scans a room with Apple RoomPlan;
2. reviews the result (floor plan, openings, detected furniture, ceiling height, name);
3. saves it as a room (`source: 'CAPTURE'`, `originClass: 'A'`);
4. then continues exactly as after creating a room from a template (create a design and open the editor).

Nothing of the scan leaves the phone except the normalized `RoomDocument`: no images, no point cloud, no mesh.

## Today (verified — read these first)

- **Schema:** `packages/scene-schema/src/index.ts`:
  - `RoomDocumentSchema`: `floorPolygon` ≥ 3 vertices, CCW from +Y, not closed;
  - `ceilingHeight` ≤ 10;
  - `openings[]`: `wallIndex`, `type`, `width`, `height`, `sillHeight`, `offset` along the wall from its start vertex,
    `swing`;
  - `capturedObjects[]`: `category`, `width`, `depth`, `height`, `position` Vec3, `rotationY`, `visible`,
    `userCorrected`;
  - `raisedAreas`.
- **Opening types and swing:** check `OpeningTypeSchema` and `SwingDirectionSchema` in the same file. RoomPlan has
  door, window and opening.
- **API rooms:** `apps/api/src/rooms/rooms.controller.ts` / `rooms.service.ts`:
  - `POST /rooms/rect`, `/rooms/polygon`, `/rooms/from-template`, all `@CustomerOnly()`;
  - quota through the entitlements service (`room.create`);
  - polygon validation (closed, not self-intersecting).
  - Reuse the polygon validation and the quota path.
- **Entitlements:** `apps/api/src/entitlements/entitlements.service.ts`: action `'capture'` throws
  `FeatureNotInPlanException` when `captureEnabled` is false. Seed: `user_free` false, the premium plans true.
- **Consent:** `apps/api/prisma/schema.prisma`: `ConsentType.CAPTURE`, `UserConsent` (`grantedAt`, `withdrawnAt`).
  Nothing writes it yet.
- **Mobile:**
  - `modules/capabilities` (Swift `RoomCaptureSession.isSupported`, iOS 17 deployment target);
  - `src/capabilities/index.ts` (`capabilityClass`);
  - `src/app/rooms/new.tsx` (create-room choices; class-B depth note);
  - `src/rooms/*`: `FloorPlanCanvas.tsx` to draw a polygon with openings, `rooms.api.ts`, `model.ts`, `placement.ts`;
  - after a template room is created, the existing flow creates a design and opens `editor/[designId]`. Reuse it.
  - Plans screen `src/app/plans.tsx`; `useMe()` exposes entitlements.
- **Web:** no capture UI (web is class C). The web editor must render a captured room like any other room (captured
  objects as proxy boxes, if the web editor already draws them; check, and report if it does not).

## What to build

### Native module (iOS only) — `apps/mobile/modules/room-capture`
1. **A new local Expo module** (`platforms: ["apple"]`; Android and web get a JS stub that reports "unsupported").
   Present Apple's `RoomCaptureView` full-screen (UIKit view controller hosted by the module) with RoomPlan's own
   coaching. Expose:
   - `isSupported(): boolean`;
   - `startCapture(): Promise<CaptureResult>`.
     - It resolves when the user taps Done and RoomPlan finishes processing (`RoomBuilder` with
       `beautifyObjects`).
     - It rejects with `CANCELLED` if the user cancels, or with a typed error otherwise (`UNSUPPORTED`,
       `CAMERA_DENIED`, `INTERRUPTED`, `PROCESSING_FAILED`).
2. **`CaptureResult` is a raw, plain JSON** of the final `CapturedRoom`. Keep the Swift side thin; the geometry logic
   lives in TypeScript so it can be unit-tested:
   - `walls[]`, `doors[]`, `windows[]`, `openings[]`, `objects[]`: each with `transform` (16 numbers, column-major),
     `dimensions` (x, y, z), `category` (objects), `isOpen` (doors, where available) and the parent identifier
     (iOS 17+);
   - `floors[]` with `polygonCorners` (iOS 17+) and transform, when present;
   - `version`.
   - No images, no mesh, no USDZ export.
3. `Info.plist`: `NSCameraUsageDescription` (tr/en reason) through `app.config.ts`.
4. A **new iPhone dev-client build** is needed (new native module). Do not run it on the physical phone yourself; the
   orchestrator builds and installs it (see `docs/ops/mobile.md`). The simulator cannot run RoomPlan:
   `isSupported()` is false there.

### Normalization (TypeScript, on device) — `apps/mobile/src/capture/normalize.ts`
5. `normalizeCapture(raw: CaptureResult): { room: RoomDocument; warnings: string[] }`:
   - **Floor polygon:** from `floors[0].polygonCorners` when present, otherwise from the wall segments (wall
     centre ± half width along its local x axis, joined into a loop). Project to XZ.
     - Translate so the polygon's min corner is at (0,0).
     - Rotate so the longest wall is axis-aligned.
     - Make it CCW from +Y.
     - Merge near-duplicate vertices (< 2 cm) and near-collinear ones (< 1°).
   - If the result is not a simple polygon (self-intersecting, < 3 vertices), fail with a clear error the review
     screen can show ("Scan did not produce a closed floor — try again"). Use the same validation the API uses.
   - **`ceilingHeight`:** the median wall height, clamped to (2.0, 10].
   - **Openings:** each door/window/opening mapped to the nearest wall by its parent id (iOS 17) or by distance:
     - `offset` = distance from the wall start vertex to the opening's left edge along the wall;
     - `width` / `height` from the dimensions; `sillHeight` = bottom edge above the floor (0 for doors);
     - `type` from the RoomPlan kind;
     - `swing: 'NONE'`, because RoomPlan does not give swing reliably.
     - Clamp openings inside their wall; drop and warn on ones that do not fit.
   - **`capturedObjects`:** category (RoomPlan category name, lower-case), width/depth/height from the dimensions,
     position (box centre, y = bottom), `rotationY` from the transform's yaw. Apply the same translate/rotate as the
     floor.
   - **Output:** `schemaVersion` current, `source: 'CAPTURE'`, `originClass: 'A'`, `raisedAreas: []`. The result must
     pass `RoomDocumentSchema.parse`.
6. Jest with fixture JSON:
   - a rectangular room with a door and two windows;
   - an L-shaped room (iOS 17 floor polygon);
   - a room without `floors` (wall-based fallback);
   - a rotated room;
   - furniture objects;
   - an opening that does not fit its wall;
   - a degenerate scan (error).

   Also a property test that `RoomDocumentSchema.parse` accepts every normalized output.

### API — `POST /rooms/capture`
7. Body: `{ name, room: RoomDocument, consent: true }`, `@CustomerOnly()`.
   - The service validates `RoomDocumentSchema`, `source === 'CAPTURE'` and `originClass === 'A'` (else 400),
     runs the same polygon validation as `/rooms/polygon`, enforces the `capture` entitlement
     (`FeatureNotInPlanException`, the existing error shape) and the `room.create` quota.
   - Consent: if the user has no active `UserConsent` of type CAPTURE, `consent: true` is required (400
     `CAPTURE_CONSENT_REQUIRED` otherwise) and a row is created. If one exists, `consent` may be omitted.
   - Returns `RoomResponse` (same as the other create routes).
   - Limits:
     - payload size;
     - polygon ≤ 64 vertices;
     - openings ≤ 64;
     - captured objects ≤ 200;
     - every number finite;
     - dimensions within the schema bounds.
   - Also `GET /users/me/consents` (or include `captureConsent: boolean` in `/users/me`; pick the smaller change and
     say which) so the app knows whether to ask.
   - OpenAPI DTOs and regenerated `@keyif/api-client`.
8. API e2e (isolated, `docs/ops/mobile.md`: DB `keyif_mobile_e2e`, Redis index 5, temporary worker; never
   `keyif_mobile`):
   - premium user creates a captured room (201, consent row written, `source` and `originClass` stored);
   - free user → feature-not-in-plan;
   - missing consent → `CAPTURE_CONSENT_REQUIRED`;
   - second capture without `consent` → 201;
   - invalid polygon / wrong source / too many objects → 400;
   - quota exceeded → the existing quota error;
   - vendor/admin → 403 (customer only).

### Mobile flow
9. **Entry:** in `rooms/new.tsx` a "Scan your room" card **only** when `capabilityClass === 'A'`
   (FR-CAP-02: never show a control that cannot work).
   - If the plan has no capture: the card shows "Available on Premium" and opens the plans screen.
   - Class B keeps the existing depth note; class C (web) shows nothing.
10. **Consent:** the first time, a short screen explains what is processed and what leaves the phone (only the floor
    plan, openings and furniture boxes; no photos or 3D scan). Accept → continue; the API records the consent with
    the save.
11. **Scan:** `startCapture()`. Cancel goes back. Errors show a friendly message with retry; camera denied explains
    how to enable it in Settings.
12. **Review screen** (`rooms/capture-review`):
    - `FloorPlanCanvas` with the polygon, openings and object boxes;
    - wall count, opening count, detected furniture list (toggle `visible` per object, sets `userCorrected` when
      changed);
    - editable ceiling height (2.0–5.0 m stepper) and room name (default "Scanned room" + date);
    - show the normalization warnings.
    - "Save" → `POST /rooms/capture` → the existing "create design and open editor" step.
    - "Scan again" discards.
    - The review screen must not lose the scan on app backgrounding: keep it in memory for the session; no disk
      persistence.
13. i18n tr/en; accessibility (labels; the native capture view is Apple's); the 1.6× font cap.

## Tests
- jest: normalizer (above); entry visibility by class and plan; consent gating; review edits (visibility, ceiling,
  name); API error mapping (`CAPTURE_CONSENT_REQUIRED`, feature-not-in-plan, quota).
- API e2e as above.
- Mobile web e2e: the scan card is absent on web (class C) and `rooms/capture-review` is not reachable without a scan.
- No Maestro for the native view (the simulator cannot run RoomPlan). Add a jest-level test of the module stub on
  Android/web.

## Out of scope
- Multi-room scans (`CapturedStructure` with several rooms): take the room the user scanned last, warn if more.
- Sloped or stepped floors, wall textures, the 3D mesh and USDZ export.
- AR (M7-02), object capture (M7-03).
- Any change to the web editor beyond reporting whether captured objects render.

## Verify
- API: lint/typecheck, **isolated** e2e (whole suite), `api-client check`.
- Mobile: eslint / typecheck / jest / full `test:e2e:web`, `expo export --platform ios|android|web`,
  `expo prebuild --platform ios --no-install` (or the equivalent) to show the module links. Do not build or install
  on physical devices.

Do not restart servers in `keyif:servers`. Do not commit. Report files, test output, the exact `CaptureResult` shape
and what to check by hand on the iPhone 17 Pro.
