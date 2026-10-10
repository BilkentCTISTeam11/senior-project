# M7-06h — Scene Viewer without depth occlusion (Android)

Status: open. Branch `feature/mobile-m7` (after `d306d7e`).

## Evidence (2026-10-10, Galaxy S24, tunnel test)
- With occlusion on, the regenerated chair (thin legs, thin seat) was hard to drag. It jumped and appeared to "grow"
  as it hopped toward the camera.
- The large sofa dragged fine.
- The chair opened with `disable_occlusion=true` (ARCore intent `com.google.ar.core`) dragged very well.
- **Owner decision 2026-10-10:** occlusion off by default on Android. The model is then drawn in front of real
  objects; this is accepted.

## What to build
1. **URL** (`apps/mobile/src/product/arCommon.ts` ≈ 8): add `&disable_occlusion=true` to the Scene Viewer URL.
   Update `src/__tests__/ar.test.tsx`.
2. **Do not add native code in this task.** The app opens the HTTPS Scene Viewer link through the Google app;
   Google documents `disable_occlusion` for the ARCore intent. Whether the Google-app path honours it is checked on
   the device. If it does not, a follow-up task adds a small Android native call that opens the ARCore intent
   directly.
3. Write `docs/tasks/mobile/M7-06h-verification.md` with the owner step: on the S24 over HTTPS, a thin product
   (chair) drags without jumping.

**Rules:**
- no dependencies;
- do not commit;
- `/tmp/keyif-m7-06h-*` paths.

Run mobile eslint, typecheck and jest.
