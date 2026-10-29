# M7 — Native capabilities: room capture, AR, object capture, visual search

Status: in progress (branch `feature/mobile-m7`, from `main` after PRs #15 and #16)

## Decisions (made by the product owner on 2026-10-08 — do not change)

1. **Order:**
   1. room capture (RoomPlan);
   2. AR preview;
   3. object capture;
   4. visual search, last.
2. **The rest of M6 waits until after M7.** That is M6-03c report/restricted, M6-04 products and stock, M6-05 reviews,
   M6-06/07 admin native screens and the M6-08 gate. Until then the in-app web panel covers those functions.
3. **Visual search backend:** not decided yet. Prepare an options comparison (model, embeddings in pgvector, cost)
   before M7-04; no code until the team decides.
4. **No push notifications**, as before.

## Facts (verified on `main`)

- **Scene schema** (`packages/scene-schema`):
  - `RoomDocument` already has `source: 'CAPTURE'`, `originClass: 'A' | 'B' | 'C'` and `capturedObjects[]` (category,
    oriented box, `visible`, `userCorrected`; never a reconstructed mesh, CON-12);
  - `openings[]` (wallIndex, offset, width, height, sillHeight, swing);
  - `raisedAreas`;
  - a single flat floor polygon (CCW from +Y) and one `ceilingHeight`.
  - Units: metres, Y-up, right-handed (CON-07), the same as RoomPlan.
- **API:**
  - no `POST /rooms/capture` yet (rooms: `rect`, `polygon`, `from-template`);
  - entitlement action `capture` exists (`captureEnabled` per plan: false on `user_free`, true on the premium plans);
  - `ConsentType.CAPTURE` and `UserConsent` exist in Prisma but nothing writes them.
- **Mobile:**
  - local Expo module `modules/capabilities` (iOS: `RoomCaptureSession.isSupported` → class A, else B; Android → B;
    web → C);
  - `capabilityClass` in `src/capabilities`;
  - deployment target iOS 17.0;
  - `rooms/new.tsx` shows the depth note for class B.
- **USDZ:** `usdzUrl` exists on product assets but the worker never fills it (Blender mode `off`). iOS AR Quick Look
  needs it.
- **Object capture reference:** `~/projects/object capture 3d/mobile/objectCapture3d`. It is the owner's Swift
  prototype: `ObjectCaptureSession` → `PhotogrammetrySession` (`.reduced`, on device) → `model.usdz`, with a
  RealityView preview.

## Tasks

| Task | Content | Notes |
|---|---|---|
| M7-01a | Room capture: `POST /rooms/capture` (CAPTURE consent + withdrawal, `capture` entitlement), on-device normalizer to the room shape, review flow, 3D proxy boxes for captured furniture in the web editor | testable without a LiDAR phone |
| M7-01b | RoomPlan Expo module (Swift), raw scan export, real-scan golden tests, iPhone QA | new iPhone dev-client build |
| M7-02 | AR preview: Android Scene Viewer (GLB); iOS AR Quick Look (USDZ produced by the worker) | worker/Blender work for USDZ |
| M7-03 | Object capture: port the prototype as an Expo module; upload the model as a vendor product asset or a customer-owned object (to decide) | needs a decision on who uploads what |
| M7-04 | Visual search: options comparison first, then backend + camera/gallery search | after the team decides |
| M7-05 | Gate: accessibility, evidence, Reality Checker; phone tests | — |
