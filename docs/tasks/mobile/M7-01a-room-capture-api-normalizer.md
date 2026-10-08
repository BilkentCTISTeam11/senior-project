# M7-01a — Room capture: API, on-device normalizer, review flow, 3D proxy boxes (no native module yet)

Status: open (revised after an architecture review)

Branch `feature/mobile-m7`. Part 1 of 2: **M7-01b** adds the Swift RoomPlan module and the device QA. Read
`docs/tasks/mobile/M7-00-plan.md`. Everything in this task is testable without a LiDAR iPhone.

SRS: FR-CAP-01…07, FR-SUB-11, FR-ROOM-*, CON-07, CON-12, NFR-MNT-02, privacy/consent.

## Decisions (product owner — do not change)
1. Captured furniture is kept. It renders in the 3D editor as **semi-transparent grey proxy boxes**, so the collision
   rule that already treats visible captured objects as obstacles is understandable.
2. **Capture consent can be withdrawn** in the app settings now. The consent text version is not stored yet.
3. On a class-A iPhone with a plan **without** capture, the "Scan your room" card is shown with "Available on
   Premium" and opens the plans screen; it never starts a scan. Class B shows the existing depth note, class C (web)
   nothing.
4. Nothing of the scan leaves the phone except the normalized room geometry: no images, no point cloud, no mesh, no
   USDZ.

## Today (verified by review)
- **Schema:** `packages/scene-schema` `RoomDocument`: one flat `floorPolygon`, `ceilingHeight` ≤ 10, `openings[]`,
  `capturedObjects[]` (`category`, `width`/`depth`/`height`, `position` Vec3, `rotationY`, `visible`,
  `userCorrected`), `raisedAreas`. The schema has no other upper bounds.
- **Real limits:** `apps/api/src/rooms/dto/room.dto.ts`:
  - polygon 3–40 vertices;
  - openings ≤ 20;
  - opening width and height 0.3–6 m, `sillHeight` 0–3;
  - `ceilingHeight` 2–6.

  `PATCH /rooms/:id` uses the same caps.
- **Room creation:** `rooms.service.ts`:
  - private `buildDocument()` runs `ensureCounterClockwise` + `validatePolygon` (`@keyif/scene-engine`) and
    re-anchors the polygon at (0,0); errors `POLYGON_INVALID`, `OPENING_WALL`, `OPENING_TOO_WIDE`.
  - private `create()` hard-codes `capturedObjects: []`, regenerates opening ids (they become `room_openings`
    primary keys) and calls `prisma.room.create` outside a transaction.
- **Winding:** "CCW" in this codebase means positive `signedArea` in (x, z) (`scene-engine/polygon.ts`, `wallsOf`:
  interior to the left). Never derive the winding yourself; use `ensureCounterClockwise`, `validatePolygon` and
  `wallsOf`.
- **Opening offset:** measured along `wall.dir` from `wall.start` (`geometry.ts` ≈ 190, `FloorPlanSvg.tsx`).
- **Object yaw:** `atan2(-m[2], m[0])` = `atan2(-col0.z, col0.x)` (column-major: m[2] is col0.z), matching `footprintCorners`.
- **Entitlements:** action `'capture'` → `FeatureNotInPlanException` when `captureEnabled` is false (seed:
  `user_free` false, premium true). Quota action `room.create`.
- **Consent:** `ConsentType.CAPTURE` and `UserConsent` (`grantedAt`, `withdrawnAt`) exist. `/users/me` already
  returns `consents[]` (type, grantedAt, withdrawnAt). Nothing writes CAPTURE yet.
- **Mobile:**
  - `modules/capabilities` exposes `KeyifCapabilities.getCapabilityClass()`; JS `capabilityClass` in
    `src/capabilities`;
  - `src/app/rooms/new.tsx` holds the create choices;
  - `src/rooms/FloorPlanCanvas.tsx` draws the polygon and openings, with no prop for objects;
  - the "create design and open editor" step is `applyTemplate()` in `src/app/rooms/templates.tsx`; it keeps the
    `?place=` param and sends `QUOTA_EXCEEDED` to `/plans?reason=quota`;
  - customer routes live inside the customer `Stack.Protected` in `src/app/_layout.tsx` (M6-01).
- **Web editor:** the 2D `apps/web/src/editor/FloorPlanView.tsx` draws visible captured footprints. The 3D
  `editor/three/*` does not render them. `scene-engine/validation.ts` treats visible captured objects as collision
  obstacles. The phone editor is this web editor in a WebView.

## What to build

### API
1. **`POST /rooms/capture`** (`@CustomerOnly()`).
   - **Body DTO** (no client ids):
     - `name`;
     - `ceilingHeight` (2–6);
     - `floorPolygon` (3–40 Vec2);
     - `openings: OpeningInputDto[]` (≤ 20, the existing DTO);
     - `capturedObjects: CapturedObjectInputDto[]` (≤ 150; `category` ≤ 40 chars; width/depth/height 0.05–10;
       position finite; `rotationY` finite; `visible`);
     - `consent?: boolean`.
   - The server sets `source: 'CAPTURE'` and `originClass: 'A'`, and generates every id (openings and captured
     objects).
   - **Check order:**
     1. customer guard;
     2. DTO validation;
     3. `capture` entitlement (403 feature not in plan);
     4. consent requirement: 400 `CAPTURE_CONSENT_REQUIRED` when there is no active CAPTURE consent and
        `consent !== true`;
     5. `room.create` quota (existing error);
     6. geometry (`buildDocument`, existing 400 codes).
   - Write the consent row (if new) and the room in **one `$transaction`**: extend the private `create()` with a `tx`
     parameter and a `capturedObjects` argument; the other routes keep passing `[]`.
   - Express's default 100 kB JSON limit stays (a normalized room is far below it).
   - Returns `RoomResponse`. Add OpenAPI DTOs and regenerate `@keyif/api-client`.
2. **Withdraw capture consent:** `POST /users/me/consents/capture/withdraw` (or `DELETE /users/me/consents/CAPTURE`;
   pick one, keep it small).
   - It sets `withdrawnAt` on the active row and is idempotent (204).
   - The next capture asks again. Existing rooms stay.
3. **API e2e** (isolated way only: `docs/ops/mobile.md`, DB `keyif_mobile_e2e`, Redis index 5, temporary worker):
   - premium user: 201, consent row written, `source` / `originClass` stored, captured objects stored with server
     ids;
   - free user → feature not in plan;
   - no consent → `CAPTURE_CONSENT_REQUIRED`;
   - second capture without `consent` → 201;
   - withdraw, then capture without consent → `CAPTURE_CONSENT_REQUIRED`;
   - invalid polygon / opening on no wall / limits exceeded → 400 with the existing codes;
   - quota exceeded → the existing quota error;
   - vendor or admin → 403;
   - consent and room are atomic: a geometry failure writes no consent row.

### Shared normalizer — `apps/mobile/src/capture/`
4. **Types:** `CaptureResult`, the raw contract M7-01b's Swift module will return.
   - `version`;
   - `walls[]`, `doors[]`, `windows[]`, `openings[]`, `objects[]`, each with:
     - `identifier`, `parentIdentifier?`;
     - `transform`: 16 numbers, column-major (columns 0–2 axes, column 3 translation);
     - `dimensions` (x, y, z);
     - `category` for objects, `isOpen?` for doors;
   - `floors[]` with `transform` and `polygonCorners` (local plane coordinates, Vec3).
5. **`normalizeCapture(raw): { input: CaptureRoomInput; warnings: string[] }`.** `CaptureRoomInput` is the
   `POST /rooms/capture` body minus `name` and `consent`. Steps:
   1. **Floor:**
      - take `floors[0]`;
      - if `floors` is empty, fail ("The scan did not produce a floor. Try again.");
      - if there is more than one, take the largest and warn;
      - world corners = T·[c, 1]; check the transformed y values agree within 2 cm (warn otherwise);
      - `floorY` = their mean; project to XZ.
   2. **One rigid 2D transform for all points:** rotate so the longest edge is axis-aligned, then translate so the
      minimum corner is (0,0). Never mirror. Add the same rotation to every object's `rotationY`.
   3. **Simplify:**
      - merge vertices closer than 2 cm and near-collinear runs (< 1°); curved walls become their chord vertices;
      - then `ensureCounterClockwise` and `validatePolygon` from `@keyif/scene-engine`;
      - more than 40 vertices after simplification → fail ("Room too complex; scan one room at a time").
   4. **`ceilingHeight`:** the median wall height, clamped to [2.0, 6.0]. One shared constant with the DTO and the
      review stepper.
   5. **Openings** (doors, windows, openings), after the transform:
      - assign each to the polygon edge (`wallsOf`) nearest to its centre **and** parallel to it (≤ 10°), with
        `parentIdentifier` only as a tie-breaker;
      - `offset = dot(centre − edge.start, edge.dir) − width / 2`;
      - `sillHeight = centreY − height / 2 − floorY` (0 for doors);
      - `swing: 'NONE'`;
      - clamp into the wall; drop and warn on ones outside 0.3–6 m or that do not fit; keep at most 20 (the largest),
        warn on drops.
   6. **Objects:**
      - `category`: lower-case RoomPlan category;
      - width/depth/height from `dimensions` (x, z, y);
      - position: the transformed centre with `y = centreY − height/2 − floorY`;
      - `rotationY = atan2(-col0.z, col0.x)` + the alignment rotation;
      - `visible: true`, `userCorrected: false`;
      - at most 150.
   7. The result must pass the API DTO bounds and, once wrapped by the server, `RoomDocumentSchema`.
6. **jest with hand-made fixtures:**
   - a rectangle with a door and two windows;
   - an L shape;
   - a rotated room;
   - a room whose raw polygon has the opposite winding (openings must stay on the right walls);
   - an object parallel to a wall stays parallel after alignment;
   - floor at y = −1.3 (sill and object heights relative to it);
   - an opening that does not fit;
   - `floors` empty → error;
   - two floors → the largest, plus a warning;
   - more than 40 vertices → error;
   - a seeded random generator for a "normalized output always validates" test (do not add fast-check).

   M7-01b adds golden tests from real scans.

### Mobile flow (works with a fixture until M7-01b)
7. **Entry** (`rooms/new.tsx`): a "Scan your room" card when `capabilityClass === 'A'`.
   - With capture in the plan (`useMe().entitlements.captureEnabled`, or the field the API returns; check), it starts
     the flow.
   - Without capture, it shows "Available on Premium" and opens `/plans?reason=capture`.
8. **Consent screen**, shown the first time and after a withdrawal: what is processed and what leaves the phone.
   - Accepting sets `consent: true` for the save.
   - Compute the state from `useMe().consents`; invalidate `['me']` after a save.
9. **Capture step:**
   - `src/capture/capture.ts` exposes `startCapture(): Promise<CaptureResult>`. M7-01b fills in the native call;
     until then it rejects with `UNSUPPORTED` on every platform.
   - In `__DEV__` only, a "Use sample scan" action on the consent screen loads a fixture, so the review screen can be
     exercised on the simulator and on web e2e.
   - Keep the scan in a module-level store, not in route params. It is lost when the app restarts; no disk
     persistence.
10. **Review screen** (`rooms/capture-review`, inside the customer `Stack.Protected`):
    - `FloorPlanCanvas` gets an optional `objects` prop and draws footprints;
    - wall, opening and object counts;
    - a furniture list with a visibility toggle per object (sets `userCorrected`);
    - a ceiling stepper [2.0, 6.0];
    - a name field (default "Scanned room" + date);
    - the warnings.
    - **Save:**
      - `POST /rooms/capture`, then keep the returned `roomId`;
      - then the same design creation and editor navigation as `applyTemplate()`, carrying `?place=`;
      - if the design step fails (design quota), go to plans **without** posting the room again;
      - `FEATURE_NOT_IN_PLAN` → `/plans?reason=capture`, without losing the scan.
    - **Scan again:** discard the scan and restart.
11. **Settings:** under privacy, "Room scan consent", shown when it is active, with a "Withdraw" action
    (confirmation → API → invalidate `['me']`).
12. i18n tr/en; accessibility; 1.6× font cap.

### Web editor (small, isolated; announce in the PR)
13. A new `apps/web/src/editor/three/CapturedObjectsMesh.tsx` draws each **visible** captured object as a
    semi-transparent grey box (position, size, `rotationY`; bottom at `position.y`), non-interactive.
    - Mount it in the viewport next to the room shell. Nothing else in the editor changes.
    - Add a render test if the editor has a pattern for it; otherwise a test of the geometry helper.

## Tests
- API e2e as above.
- **jest:**
  - the normalizer (above);
  - entry visibility by class and plan;
  - consent gating and withdrawal;
  - review edits;
  - the save flow, including the design-quota and feature-not-in-plan paths;
  - the `UNSUPPORTED` stub.
- **Mobile web e2e:**
  - the scan card is absent on web;
  - in dev mode on web (if web e2e runs with `__DEV__`; otherwise jest only), the review route with the sample scan
    saves with a premium test user and opens the editor, and the editor shows the proxy boxes (one assertion on the
    canvas or the store);
  - settings withdraw.
- Web unit test for the proxy mesh helper.

## Out of scope
The Swift module and device QA (M7-01b), multi-room structures, sloped floors, AR, object capture.

## Verify
- **API:** lint/typecheck, the **isolated** e2e (whole suite), `api-client check`.
- **Mobile:** eslint / typecheck / jest / full `test:e2e:web` / `expo export --platform ios|android|web`.
- **Web:** unit tests and typecheck for the touched files.

Do not restart servers in `keyif:servers`. Do not commit. Report files, test output and the final `CaptureResult`
type.
