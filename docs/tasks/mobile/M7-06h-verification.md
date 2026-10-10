# M7-06h verification — Scene Viewer occlusion

Implemented on `feature/mobile-m7`, starting at `d306d7e` (2026-10-10).

## Change

`apps/mobile/src/product/arCommon.ts` now appends `&disable_occlusion=true` to the
HTTPS Scene Viewer URL. The existing URL encoding, mobile-GLB preference, full-GLB
fallback, `ar_preferred` mode and fixed model size remain intact. The exact URL
assertion in `apps/mobile/src/__tests__/ar.test.tsx` was updated; the Android test
also verifies that availability checks and opening use this URL without the native module.

This follows the owner's S24 tunnel evidence: the thin chair jumped toward the camera
and appeared to grow with occlusion enabled, while the sofa dragged normally. The chair
dragged well when launched through the ARCore intent with occlusion disabled. The owner
accepted drawing the model in front of real objects and chose occlusion off by default.

## Automated checks

All requested checks passed:

- Mobile ESLint: passed with zero warnings.
- Mobile typecheck: passed.
- Mobile Jest: 57 suites passed; 807 tests passed, 1 todo. The suite emitted a
  `ScanSummary` React `act(...)` diagnostic; it did not fail any test.
- `git diff --check`: passed.

Commands run from the repository root:

```bash
mkdir -p /tmp/keyif-m7-06h-tmp
pnpm --filter @keyif/mobile exec eslint . --max-warnings 0
pnpm --filter @keyif/mobile typecheck
TMPDIR=/tmp/keyif-m7-06h-tmp pnpm --filter @keyif/mobile test --runInBand --cacheDirectory=/tmp/keyif-m7-06h-jest-cache
git diff --check
```

Logs: `/tmp/keyif-m7-06h-mobile-lint.log`,
`/tmp/keyif-m7-06h-mobile-typecheck.log`, `/tmp/keyif-m7-06h-mobile-jest.log`.

## Owner device verification — pending

1. On the Galaxy S24, use the app's View in AR button with a thin product such as
   the regenerated chair and a reachable HTTPS model URL through the tunnel.
2. Confirm the Scene Viewer launch URL contains `disable_occlusion=true`. Repeatedly
   drag the chair across the detected surface and toward/away from the camera.
   Acceptance: the chair drags without jumping toward the camera or appearing to grow.
3. Confirm scale and placement remain usable, and check the sofa still drags correctly.
   The model drawing in front of real objects is accepted by the owner.

The Google-app HTTPS route's handling of this parameter has not been verified on a
device here. If it ignores the parameter, a separate follow-up should add a small
Android native call opening the ARCore intent directly.

No native code, dependencies, native builds, server restarts, backfill runs or commits
were made. `M7-qa-status.md` was not edited.
