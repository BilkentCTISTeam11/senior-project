# CV3-10 validation (part 10-5): end to end and the wall performance budget

Date: 2026-12-01. Branch `feature/cv3-09m`. Nothing pushed, no PR.
Spec: `CV3-10-built-in-walls-lighting.md` §7 (budget), §8 (test plan), §6 10-5.

**Verdict.** The Playwright spec passes on the `desktop` and `iphone` projects. With the room cap of 4 treatment zones, the zones use
exactly the §7 call cap (16 calls) and about 11 % of the triangle cap. No fallback is needed. The frame rate on a real iPhone is still
the owner's to check (as for CV3-09): the browser here renders through ANGLE, so its fps says nothing about a phone.

## 1. Stack

| Part | Value |
|---|---|
| API | 3201, `DESIGN_WALLS_ENABLED` + `WALL_TREATMENTS_ENABLED` on (also custom storage, storage line seeded), current engine `dist` |
| Web | 5374 (Vite, HMR) serving this worktree, `E2E_BASE_URL=http://localhost:5374` |
| Run | `playwright test e2e/wall-treatments.spec.ts --project=desktop --project=iphone --workers=1` |

## 2. What ran

| Check | Result |
|---|---|
| Playwright `e2e/wall-treatments.spec.ts` (1 test x 2 projects, one worker) | 2 passed (desktop 42.7 s, iphone 35.8 s); first run, no retries |
| Web vitest `src/editor/wallTool` (incl. the two 10-4 review fixes) | 15 passed |
| Web typecheck (`tsc -b` + `tsconfig.e2e.json`) | exit 0 |

The spec, in a fresh 5 x 4 m room: both wall cards are live in the hub → Lambri on wall 1, half height (1.0 m), SLAT, LED on top, the
estimate line in the footer → a niche with 2 shelves (lining 15 cm, no BLOCK) → TV duvarı on wall 3: 3 zones (FLAT / SLAT / FLAT, one
`groupId`, all on wall 3) + 1 TV run in **one** history entry; undo removes all of it and redo brings it back; no "Duvarı değiştir" on a
group part → the `__wallPerf` budget (section 3) → "Gizli LED" off writes `builtInLedOn: false` and drops the 4 washes, on removes the key,
saved off → "Kaydet" (PUT 200) → reload: the 4 zones are equal to the saved ones (niche, shelves, LED edge), the run and the switch are back,
the hub lists the lambri row and one "TV duvarı" row.

The §8 "night screenshot is darker on the wall band" check is replaced by the `__wallPerf` reading (the washes leave the frame when the
switch is off); the look itself was checked on the Mac GPU in 10-2 / 10-4 (`CV3-10-after/10-4-*`, day and night with Gizli LED on / off).

## 3. Performance (`window.__wallPerf`, 4 zones: lambri with a niche + TV duvarı)

Desktop and iphone read the same numbers (same geometry on the phone, §7).

| Zone | Calls | Tris | Panel tris | Lining + recesses + shelves tris | LED strip + wash tris |
|---|---|---|---|---|---|
| Lambri SLAT, half height, LED top, 1 niche / 2 shelves | 4 | 1 378 | 1 320 | 44 | 14 |
| TV duvarı left FLAT panel, lit niche / 3 shelves | 4 | 106 | 40 | 52 | 14 |
| TV duvarı centre SLAT band, LED top | 4 | 432 | 410 | 8 | 14 |
| TV duvarı right FLAT panel, lit niche / 3 shelves | 4 | 106 | 40 | 52 | 14 |
| **Room (LED on)** | **16** | **2 022** | | | |
| Room, "Gizli LED" off | 12 | 2 014 | | | |

| §7 budget | Limit | Measured | |
|---|---|---|---|
| Panel per zone | 1 call, ≤ 3k tris | ≤ 1 320 tris | pass |
| Lining + recesses + shelves per zone | 1 call, ≤ 1.5k tris | ≤ 52 tris | pass |
| LED strips + wash per zone | ≤ 2 calls, ≤ 200 tris | 14 tris | pass |
| Room cap (4 zones) | ≤ +16 calls, ≤ +18k tris, ≤ +0.1 MB texture | 16 calls, 2 022 tris, 256 B (one 1 x 64 gradient) | pass (calls at the cap) |

The calls are at the cap: a fifth treatment zone in view would go over it. The spec asserts the per-zone and room limits, so a change that adds a call fails here.

## 4. Left open

- Real iPhone frame rate (owner round, as CV3-09 §5).
- Prices are still the placeholder constants (`TODO(owner Q1)`).
- Mirror CI run of the spec (§6 "spec green on the mirror CI"): not run from here.
