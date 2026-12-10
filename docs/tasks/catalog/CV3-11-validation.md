# CV3-11 — Validation (slice S8: e2e, budgets, visual check)

Date: 2026-12-10. Branch `feature/cv3-11-light-lines`. Spec: `CV3-11-built-in-lighting-extras.md` §7, §9 (S8), §11.

## 1. Setup

- Local Mac, headless Chromium. `desktop` and `iphone` projects. **`iphone` is Chromium with iPhone 15 emulation, not WebKit
  and not a real phone.**
- API on :3201 (DB `keyif_cv3_try`, no migration or seed run for this slice), web dev server (Vite, so React StrictMode)
  on :5374. Flags the spec needs on the API: `LIGHT_LINES_ENABLED`, `DESIGN_ZONES_ENABLED`, `DESIGN_WALLS_ENABLED`,
  `WALL_TREATMENTS_ENABLED`.
- The spec writes users, homes and designs into that API's database, so it skips unless `E2E_BASE_URL` is set.
- Seed: `seedTwoLevelHome` (stair hall with a straight stair), room ceiling frame `LIP` added through the API.
- Run, from `apps/web`:
  `E2E_BASE_URL=http://localhost:5374 S8_GPU=1 corepack pnpm exec playwright test e2e/light-lines.spec.ts --project=desktop --project=iphone --workers=1`
  (`S8_GPU=1` draws on the GPU through ANGLE/Metal; `S8_SHOTS=<dir>` writes the screenshots).
- Web Playwright specs are not part of CI (`.github/workflows` runs only the API e2e).

Wording below: "asserted" means the spec fails if it does not hold; "logged" is read from the run's console output; "by
eye" is read from the screenshots.

## 2. Results

| Check | Result |
|---|---|
| `e2e/light-lines.spec.ts`, desktop + iphone (GPU), last run after all code changes (review fixes included) | 4 / 4 passed (1.0 min) |
| `LightLines.ui.test.tsx` (with the washer gate tests) | 24 / 24 |
| `RoomShell.stairwell.test.tsx` (after the ceiling fix; 1 of 11 failed before it) | 11 / 11 |
| `LightLines.test.tsx` + `HomeStairsLayer.test.tsx` (with the wall spot fade tests) | 11 / 11 |
| `tsc -p apps/web/tsconfig.app.json --noEmit` | clean |
| eslint on the `.ts`/`.tsx` files the branch changed | clean (7 errors found in 3 files during S8, fixed) |

`apps/web/e2e/light-lines.spec.ts` is not covered by any `tsconfig` (Playwright transpiles it without type checking).

Test 1 builds: a lambri on wall 3 with a niche with all extras, cove, floor shadow gap on wall 1, two slots, a washer on
wall 3, step lights; 12 built-in LEDs. It checks the §7 budgets, 3D day and night, Gizli LED off and on, the refused wall
spot on the free-standing stair, the cost rows, and save + reload equality (saved with the LED off).

Test 2 removes the washer, gap and slot from the sheet, opens the stair editor note, moves the stair against a wall and
sets wall spots, checks that they hide when their wall fades, then deletes the stair and the ceiling frame and removes the
orphaned step light and cove.

## 3. Budgets (§7), `window.__wallPerf` and the scene meshes

The budgets are asserted as upper limits. The exact numbers are logged; desktop and iphone logged the same.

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
- Gizli LED off (logged): `lightLines {calls 3, tris 134}`, wall `calls 3, triangles 2062`. Asserted: washes unmounted,
  strip, face and stair `emissiveIntensity` 0 (2.2 when on), and after a reload the same intensities and the same
  `lightLines` numbers.
- `textureBytes` counts the wall zones' textures only; asserted unchanged by the light lines. The light line washes'
  shared 1 × 64 gradient is not counted, so "+0 texture bytes" was not measured for it.

## 4. Behaviour checked in the browser (including what S7 had not seen)

- Cost summary (amounts logged; the step light row, "adet" for wall spots, and an identical lighting group with the LED
  on and off are asserted): Kartonpiyer LED 22,40 m ~₺12.100; Gölge boşluğu Duvar 1 6,60 m ~₺6.300; two Lineer slot 2,00 m ~₺2.500
  each; Duvar yıkayıcı Duvar 3 6,00 m ~₺6.100; Basamak ışığı 12,60 m ~₺6.800; band ₺29.100–43.700, not in the grand total.
  With wall spots: "Basamak ışığı · 14 adet ~₺12.600". Prices are the placeholders marked TODO(owner) in the engine.
- Gizli LED off darkens the stair lights too (asserted).
- A wall spot on a stair with no wall at that side is refused (code asserted).
- Wall spots hide when their wall fades in the dollhouse view and show again from inside (asserted on the mesh; by eye in
  `s8-3d-stair-wall-spot-faded-*.jpg`).
- An orphaned step light and an orphaned cove are removed with "Hattı kaldır", nothing is drawn for them and the save
  succeeds (asserted). Their message texts are logged and seen by eye.
- The stair editor shows "Merdiven ışığı tasarımda ayarlanır" (only after a design in the same app session used light
  lines, as coded).
- No horizontal overflow of the wall tool, the lights section or the cost group (asserted, both projects).
- The floor shadow gap starts at the door jamb: span 1.4–8 m of wall 1 (asserted). It takes the longest free stretch, so
  the 0.5 m on the other side of the door stays unlit.

## 5. Bugs found and fixed

1. **A washer could not be added under a cove frame.** The default 30 cm offset falls on the frame edge, and on a short wall
   the span ends fall in the side walls' frame band. A new washer now insets its span by the frame width and takes the
   first free offset (`42acb1f0b`). Review follow-up (`c25715639`, `5ed37d49f`): it moves only when the cove frame alone
   causes the refusal (the picked washer is clean without the frame), never past a dropped area, column or skylight, and
   a short line says where it went.
2. **Stairwell-cut ceiling drawn at floor height under StrictMode** (floor z-fighting, "missing" ceiling, a ghost line next
   to each slot). Present on `main` before CV3-11 (`0333543b4`), dev builds only; separate commit `3931006b4` so it can be
   dropped or moved.
3. **Wall spots stayed visible when their wall faded** (from S7). Fixed in `8b581a02d`. The handrail is older and was not
   changed.
4. Lint errors from this branch (refs passed during render in `LightLines.tsx`, two unused names) (`2c477b466`).

## 6. Visual check (§11)

Screenshots: `CV3-11-after/s8-*.jpg`, by eye. They were taken after fixes 1 (first version) and 2 and before the lint
cleanup; only the two `wall-spot-faded` ones were taken after the review fixes. All carry the `?perf=1` overlay.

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
- The handrail stays drawn when its wall is faded in the dollhouse view, so it looks like it floats (the stair layer
  itself does not fade).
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
- Wall spot fade on spiral / L / U stairs. A spot counts as mounted on a room wall when it is within 15 cm of its face, so
  a spot further off (a `wallSide` set on a stair standing away from the wall) does not fade.
