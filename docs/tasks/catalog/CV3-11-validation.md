# CV3-11 — Validation (slice S8: e2e, budgets, visual check)

Date: 2026-12-10. Branch `feature/cv3-11-light-lines`. Spec: `CV3-11-built-in-lighting-extras.md` §7, §9 (S8), §11.

## 1. Setup

- Local Mac, headless Chromium. `desktop` and `iphone` projects. **`iphone` is Chromium with iPhone 15 emulation, not WebKit
  and not a real phone.**
- API on :3201 (DB `keyif_cv3_try`, `LIGHT_LINES_ENABLED` and `DESIGN_ZONES_ENABLED` on, no migration or seed run for
  this slice), web dev server (Vite, so React StrictMode) on :5374.
- Seed: `seedTwoLevelHome` (stair hall with a straight stair), room ceiling frame `LIP` added through the API.
- Run, from `apps/web`:
  `E2E_BASE_URL=http://localhost:5374 S8_GPU=1 corepack pnpm exec playwright test e2e/light-lines.spec.ts --project=desktop --project=iphone --workers=1`
  (`S8_GPU=1` draws on the GPU through ANGLE/Metal; `S8_SHOTS=<dir>` writes the screenshots).
- Web Playwright specs are not part of CI (`.github/workflows` runs only the API e2e), and this one needs a running API
  with the flags above.

## 2. Results

| Check | Result |
|---|---|
| `e2e/light-lines.spec.ts`, desktop + iphone (GPU), last run after all code changes | 4 / 4 passed (26.8 s) |
| `LightLines.ui.test.tsx` (after the washer fix) | 20 / 20 |
| `RoomShell.stairwell.test.tsx` (after the ceiling fix; 1 of 11 failed before it) | 11 / 11 |
| `LightLines.test.tsx` (after the lint cleanup) | 3 / 3 |
| `tsc -p apps/web/tsconfig.app.json --noEmit` | clean |
| eslint on the `.ts`/`.tsx` files the branch changed | 7 errors found in 3 files, fixed; those files now clean |

`apps/web/e2e/light-lines.spec.ts` is not covered by any `tsconfig` (Playwright transpiles it without type checking).

Test 1 builds: a lambri on wall 3 with a niche with all extras, cove, floor shadow gap on wall 1, two slots, a washer on
wall 3, step lights; 12 built-in LEDs. It checks the §7 budgets, 3D day and night, Gizli LED off and on, the refused wall
spot on the free-standing stair, the cost rows, and save + reload equality (saved with the LED off).

Test 2 removes the washer, gap and slot from the sheet, opens the stair editor note, moves the stair against a wall and
sets wall spots, then deletes the stair and the ceiling frame and removes the orphaned step light and cove.

## 3. Budgets (§7), `window.__wallPerf`, identical on desktop and iphone

| Group | Measured | Budget |
|---|---|---|
| Light line strips + profiles | 2 calls, 128 tris | 2 calls, ≤ 2k |
| Light line washes | 1 call, 20 tris | 1 call, ≤ 400 |
| Slot / washer faces | 1 call, 6 tris | 1 call, ≤ 200 |
| `lightLines` total, LED on | 4 calls, 154 tris | — |
| Stair lights (strips 168 + wash 28) | 2 calls, 196 tris | ≤ 2 calls, ≤ 1k |
| Niche with all extras vs top LED only | +0 calls, +72 tris (2036 → 2108) | 0 calls, ≤ +300 |
| Room total (lines + stair + niche extras) | 6 calls, 422 tris | ≤ 6 calls, ≤ 4k |

- The call budget is fully used (6 of 6).
- Wall zones: `zones 1, calls 4, triangles 2108, textureBytes 8192`.
- Gizli LED off: `lightLines {calls 3, tris 134}`, wall `calls 3, triangles 2062`, washes unmounted, strip, face and stair
  `emissiveIntensity` 0 (2.2 when on). The same after a reload.
- Texture bytes of the light line washes (the shared 1 × 64 gradient) are not counted by `__wallPerf`, so "+0 texture
  bytes" was not measured separately.

## 4. Behaviour checked in the browser (including what S7 had not seen)

- Cost summary: Kartonpiyer LED 22,40 m ~₺12.100; Gölge boşluğu Duvar 1 6,60 m ~₺6.300; two Lineer slot 2,00 m ~₺2.500
  each; Duvar yıkayıcı Duvar 3 6,00 m ~₺6.100; Basamak ışığı 12,60 m ~₺6.800; band ₺29.100–43.700, not in the grand total.
  With wall spots: "Basamak ışığı · 14 adet ~₺12.600". Prices are the placeholders marked TODO(owner) in the engine.
- Gizli LED off darkens the stair lights too.
- A wall spot on a stair with no wall at that side is refused with a message.
- An orphaned step light and an orphaned cove show their message and "Hattı kaldır"; nothing is drawn for them, the save
  succeeds after removal.
- The stair editor shows "Merdiven ışığı tasarımda ayarlanır" (only after a design in the same app session used light
  lines, as coded).
- No horizontal page overflow on the iphone project.
- The floor shadow gap stops at the door jamb. It takes the longest free stretch of the wall (6,60 of 8 m), so the 0.5 m
  on the other side of the door stays unlit.

## 5. Bugs found and fixed

1. **A washer could not be added under a cove frame.** The default 30 cm offset falls on the frame edge, and on a short wall
   the span ends fall in the side walls' frame band. A new washer now insets its span by the frame width and takes the
   first free offset (`42acb1f0b`).
2. **Stairwell-cut ceiling drawn at floor height under StrictMode** (floor z-fighting, "missing" ceiling, a ghost line next
   to each slot). Present on `main` before CV3-11 (`0333543b4`), dev builds only; separate commit `3931006b4` so it can be
   dropped or moved.
3. Lint errors from this branch (refs passed during render in `LightLines.tsx`, two unused names) (`2c477b466`).

## 6. Visual check (§11)

Screenshots: `CV3-11-after/s8-*.jpg`. They were taken after fixes 1 and 2 and before the lint cleanup (fix 3), and carry
the `?perf=1` overlay.

| §11 item | Seen |
|---|---|
| 1 Cove, night | Even glow band, strip not visible from eye height. |
| 2 Shadow gap | **Floor edge only.** Day: a hard black line; it is even more prominent with the LED off. The ceiling edge was not seen (refused under the frame). |
| 3 Slots | Flush diffusers with a dark reveal. **Two parallel slots, not crossing, not in a dropped area.** |
| 4 Washer over SLAT lambri | Grazing light on the panel, day and night. |
| 5 Niche with all extras | Lit, no obvious double-bright patches; only seen small, no close-up. |
| 6 Step lights, night | Even riser wash. |
| 7 Gizli LED off | Everything dark, same prices. **Render view not run.** |
| 8 Phone | Same look, no overflow. **Control sizes (≥ 44 px) not measured.** |

Visual problems seen, none fixed here:

- Slot reveal outlines and far cove strips alias: thin dark or dashed lines, clearest with the LED off.
- Lambri slats show moiré at distance.
- Wall spots and the handrail stay drawn when their wall is faded in the dollhouse view, so they look like they float. Light
  lines fade with the wall, the stair layer does not.
- Seen from its high end the stair body looks open at the back, with the lit step faces visible inside. Cause not
  investigated.
- Phone: the floating "+ Duvar … tahmini KDV dahil" pill wraps to three lines over the 3D view (CV3-10 element), the lights
  sheet shows only a small part of its content at once, and in the stair editor the sticky plan preview covers part of the
  railing cards.

## 7. Not verified

- Real iPhone, WebKit/Safari, phone GPU cost or frame rate; the Pixel `mobile` project (skipped by the spec).
- Production build. The e2e run on the software renderer was not repeated for both projects after the last changes.
- Ceiling-edge shadow gap, crossing slots, slots in a dropped area, L-shaped rooms, spiral / L / U stairs.
- Render view / path tracer.
- Behaviour with the feature flags off (in the browser).
