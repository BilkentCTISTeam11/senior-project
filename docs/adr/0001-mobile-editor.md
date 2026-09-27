# ADR 0001 — The mobile editor is the web editor inside a WebView

- Status: accepted (2026-09-27) — iOS and Android measured on flagship devices; a mid-range Android run is still open
- Context: Figma "Tech Stack — Capture & Room Twin", spike 1; SRS FR-MOB-05, FR-DSN-01 (≥30 fps), NFR-PERF-03

## Decision

The mobile app hosts the existing React Three Fiber editor (`apps/web/src/editor`) in `react-native-webview`
(`apps/mobile/src/app/editor/[designId].tsx`) through a small embed bridge (`apps/web/src/embed/*`). One editor
serves web and mobile. Two conditions make it work on phones:

1. **Mobile asset derivative (M0-06).** Every validated asset also gets a `.mobile.glb`: ≤25k triangles,
   textures ≤1024 px WebP, meshopt. Touch devices load it (`apps/web/src/editor/editor.api.ts`); desktop keeps the
   full asset. CON-06 still governs uploads; the derivative is generated, never uploaded.
2. **Touch-tier interaction costs (M0-07).** On touch devices picking uses bounding boxes, only the dragged item
   re-renders, and validation plus lamp shadow refresh run on release, not per pointer move.

## Measurements

Device: iPhone 17 Pro (iOS 27.0), dev build, WebView editor, page-side rAF meter (`?perf=1`), 20 s rolling
window, room with 12 placed items.

| Scene | Assets loaded on phone | Orbit p50 / p10 | Drag p50 / p10 |
|---|---|---|---|
| Seed models (tiny) | as uploaded | 60 / 51 | — |
| Scanned model with floor, 49k tris, 4×2048² | full (before M0-06) | 3–5 / ~1 | 3–5 / ~1 |
| Orange sofa, 45k tris, 4×2048² | full (before M0-06) | ~5 / ~4 | ~5 / ~4 |
| Orange sofa, 45k tris, 4×1024² | full | 59 / 31–36 | not measured |
| Orange sofa, 4×2048² source | mobile derivative (25k, 4×1024² WebP) | 58 / 33–45 | 6–9 (before M0-07) |
| Orange sofa, 4×2048² source | mobile derivative + M0-07 | **60 / 55** | **~45 / ~42** |

## Android

Device: Samsung Galaxy S24 (SM-S921B, Exynos 2400, Android 16, 120 Hz display), same dev build and protocol,
design "Spike — sofa-2048" (mobile derivative, M0-06 + M0-07), gestures scripted with `adb shell input swipe`:
idle, orbit and a 10 s item drag all **p50 120 / p10 ≥110 fps**.

Findings: texture memory, not triangle count, was the first bottleneck (the same 45k-tri mesh went from ~5 to 59 fps
when textures dropped from 2048² to 1024²). The second was per-move CPU work during drag, above all R3F raycasting
every triangle of every model.

## Consequences

- Features added to the web editor (AI panel, lighting, openings) reach mobile without a second implementation.
- Mobile-specific UX in the editor stays in the embed bridge; editor components stay shared.
- Asset pipeline must keep producing the derivative (`pnpm --filter @keyif/worker mobile:backfill` after seeding).
- Rejected: native editors per platform (RealityKit / Filament) — would duplicate ~8.8k lines of editor logic and
  lose feature parity; revisit only if the Android measurement fails after the same optimisations.

## Open

- Both test phones are flagships. The Figma pass criterion names a mid-range phone; repeat the Android run on a
  mid-range device when one is available (`apps/mobile/e2e/maestro/editor-spike.yaml` + the `adb input swipe`
  sequence in `docs/ops/mobile.md`).
- GPU texture compression (KTX2) for the derivative if Android needs more headroom.
