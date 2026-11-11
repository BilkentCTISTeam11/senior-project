# MOD manual test run — 2026-11-10 (Claude, Dilara's Mac)

Test page: "Modüler kanepe testi" (owner's artifact, 25 steps). Run by Claude in the built-in browser against the
local MOD test env, not on a real phone. Results are **not** marked on the owner's artifact.

## Environment
- Worktree `Senior Project-worktrees/mod`, local branch `test/mod-env-dilara` = `docs/mod-handoff-dilara` + `origin/main`
  f630730b merged (not pushed).
- DB `keyif_mod_e2e`, Valkey 13, bucket `keyif-mod`. API :3301 (`MODULAR_ENABLED=true`), Vite :5474. tmux `renoda:mod`.
- Data from `apps/web/e2e/fixtures/modular-testenv.mjs` (19 Bagley GLBs: 13 Dove + 6 Linen), LAN `192.168.1.155`.
- Viewports: desktop 1280×800, phone 375×812 (emulated; no real iPhone touch, no fps).
- Evidence for editor steps: saved scene read back from `designs.scene` after each step (positions, `compositionId`).

## Results

| Step | Result | Note |
|---|---|---|
| A1 System list | Geçti | Bagley "Yayında", Stone & Beam (test), 19 eşleme. No horizontal page scroll at 1280 / 675 / 375 px (table scrolls inside its card). |
| A2 Modules tab | Geçti | 13 modules, 2 finishes (dove, linen), 6 presets; JSON view shows the same (13 / 2 / 6). |
| A3 Mapping | Geçti | Dove column full (13). Linen ("Keten") 6 filled, rest "—". All deltas green (`#1a8552`), max −0.6 / +0.8 cm. |
| A4 Validate preview | **Sorun var** | Perspective 3D: modules joined, no gaps; Linen shows unmapped modules as grey boxes. **"Üstten bak" is broken:** Dove top view is washed out almost white; Linen top view shows a white canvas with a black wedge. |
| A5 Read-only role | Geçti | ANALYST: 164/171 controls disabled (fieldset); only tabs, Form/JSON, Görüntüle live; 45/45 mapping actions disabled; Doğrula shows "Doğrulama … salt okunur rolde çalışmaz." |
| P1 Product page block | Geçti | "Bu ürün Bagley modüler serisinin parçası" + Yapılandır; phone sticky bar has Yapılandır; page bottom not covered. |
| P2 Badge | Geçti | Search "Bagley": 19/19 cards "Modüler". Home: 5 non-Bagley cards without the badge. |
| C1 Opening | Geçti | 3D renders and rotates; ₺143.700 and 401 × 99 cm. Zoom by wheel not clearly visible. |
| C2 Presets | Geçti | L sağ 247×253 "Kollar: 247 + 139 cm", L sol 253×247 "139 + 247", Düz 401×99; active preset `aria-pressed`. Changing an edited layout asks "Düzen değiştirilsin mi?". |
| C3 Add / remove | Geçti | Closed ends have no "+" (expected). After × on the right end: open-end warning + "Sağ uca modül ekle" offering only right-end modules (no left-arm ones). Price/size update at once (₺113.650 → ₺165.450). |
| C4 Group colour | Geçti | Keten with no tile selected: "2 modülde yok", those stay Dove; price recomputed. |
| C5 Single colour | Geçti | Tile selected → "Renk (Sol kollu ikili)"; only that module changes, tile shows "Farklı renk"; "Grupla aynı" reverts. |
| C6 Place in room | Geçti | Room picker → test design → editor opens with the configurator sheet filled; saved design still had 0 items (not auto-added). Minor: the picker banner names one product ("Sol kollu ikili — Dove için bir oda seç"), not the sofa. |
| E1 Place | Geçti | Sheet closes, 3 modules placed as one composition in a free spot, ₺143.700. Camera-restore part not checkable (editor opened straight into the sheet). |
| E2 Group selection | Geçti (görsel not) | Group toolbar correct (Yeniden yapılandır, Kaplama, Döndür ±15°, Dağıt, Kaldır) and group moves as one. **Only the tapped module gets the selection outline**; nothing shows that the whole group is selected (spec keeps `selectedId` on the tapped member; outline is per item). |
| E3 Move / rotate | Geçti (not) | Drag: all 3 moved by the same Δ. +15°×2 → rotY 0.5236 on all; −15°×2 → rotY 0. Arrow → ×4 = +0.20 m on all. **Note:** the ±15° round trip left the group ~0.50 m further from the wall (clamp during rotation is not undone). |
| E4 Module guard | Geçti | Kaplama lists only that module's finishes ("Yalnızca bu modül için üretilen kaplamalar…"). Cmd+D → "Grubu yapılandır". Height / product swap are not offered in the group toolbar. |
| E5 Reconfigure | Geçti | Swapped right end to Sağ kollu üçlü + Uygula: anchor (laf-loveseat) kept its exact position; ₺165.450. |
| E6 Remove module | Geçti (not) | "Modülü çıkar" removed only that module; the rest stay joined (edges meet at x = 4.0375). Open-end issue raised. **Note:** the remaining modules shifted +0.1075 m. |
| E7 Save + reload | Geçti | v9 reloads with the same 2 modules and positions; group selection works. |
| E8 Second sofa | Geçti | Card tap → "Bu ürün modüler bir kanepenin parçası: Tek ürün ekle / Yapılandır". L sağ placed in a free spot, saved v10 without error, ₺246.650. |
| E9 Dağıt + undo | Geçti | Dağıt → loose items (normal toolbar with Çoğalt); undo → same composition id back. |
| E10 Delete sofa | Geçti | "Kanepeyi sil" removed all 3; one undo restored them (same composition id). |
| N1, N2 App | Atlandı | No mobile dev build pointed at this env. |

**Summary:** 22 passed (3 with notes), 1 issue (A4 top view), 2 skipped.

## Findings to file
1. **A4 — "Üstten bak" in the admin Doğrula preview renders wrong.** Dove: washed-out, near-white sofa. Linen: white canvas
   with a black shape. Perspective view is fine.
2. **E2 — no visual cue for the selected group.** Only the tapped member is outlined. Consider outlining every member
   (or the group bounds) while `selectedCompositionId` is set.
3. **E3 — rotation clamp drift.** +15°, +15°, −15°, −15° near a wall returns the angle but not the position (~50 cm).
4. **E6 — remove-module drift.** Removing the left end re-anchors the rest and shifts it by ~11 cm.
5. **C6 — room-picker banner** names a single module instead of the composition.

## Automated checks (Claude, run one at a time after Codex's run)
Codex's task 67 run (`docs/tasks/67-mod-test-run.report.md`) is **not usable as evidence**: it started all suites in
parallel (load average ~800), ran typecheck before the build finished, and its sandbox could not launch Chromium.
Its leftover vitest processes were stopped (owner OK). Re-run sequentially:

| Check | Result |
|---|---|
| `pnpm --filter @keyif/catalog-manifest build` then `pnpm -r typecheck` | pass, 0 errors (Codex's TS7016 errors were a missing `dist/*.d.ts` mid-build) |
| API e2e `modular-systems.e2e.ts` + `modular-guard.e2e.ts` | 2 files, **50/50 passed** |
| Playwright `admin-modular.spec.ts` + `modular-configurator.spec.ts` (fixture installed by hand, `--timeout=120000`) | **8 passed**, 2 skipped (flag-off cases, by design) |
| web vitest `src/configurator`, `src/admin/modular`, editor modular | 13 files, **228/228** |
| scene-engine vitest `src/compositions` | **28/28** |
| Full web / API / engine unit suites | not re-run (long; Codex's numbers were load timeouts) |

Notes:
- With the default 30 s test timeout, Playwright timed out at a different line each run on this Mac (dev Vite); with
  120 s everything passed. Not a product failure.
- No `psql` on this Mac: the specs need `modular-bagley.sql` applied by hand
  (`docker exec -i keyif-postgres-1 psql -U keyif -d keyif_mod_e2e < apps/web/e2e/fixtures/modular-bagley.sql`).
  Interrupted runs leave `e2e-bagley-sistemi-*` systems behind and the next admin run fails on "Oluştur"; purge with
  `-v purge_only=1`. The fixture was purged after the run.

## Root causes (Codex read-only review, task 67)
| Finding | Where | Class |
|---|---|---|
| A4 top view | `apps/web/src/admin/modular/ModularPresetCanvas.tsx:81` (TopCamera) and 104–117 (lighting, OrbitControls target) | MOD bug, exact cause unproven |
| E2 group outline | `editor/three/Viewport.tsx:179` outlines `item.id === selectedId` only; `selectedCompositionId` unused for outline | MOD gap (spec fixes identity, not the outline) |
| E3 rotation drift | `editor.store.ts:5733` → `modularEditing.ts:130 relayoutGroup` → `compositions.ts:1346 clampComposition` each turn | wall clamp applied per step; per spec, but not invertible |
| E6 removal drift | `compositions.ts:680 removeModule` keeps the neighbour, then `editor.store.ts:5717` relayout + wall snap (0.12 m threshold) | conflicts with MOD-00:256 "without moving it" |
| C6 banner | `configurator/ConfiguratorPage.tsx:72` passes one `place=` product; `pages/RoomsPage.tsx:150` names it | reused copy; composition text unspecified |

## Not MOD (environment)
- The test design's room has no window or lamp → "Aydınlatma yetersiz (≈0 lx)", the scene is almost black. A window
  was added to the test design (Duvar 4) to see anything. Re-running `modular-testenv.mjs` resets the design.
- The test design now holds two compositions (v15) from E5–E10.

## Dilara's manual run on `fix/mod-findings` (2026-11-11)
Owner's test page, local env (192.168.1.155:5474), after MOD-FIX-01 A–E.
- 23/25 marked: all pass after one fix. N1/N2 (app) skipped: no mobile dev build.
- E3 found a new issue: after clicking Döndür ±15° with the mouse the arrow keys did not move the group (a mouse-focused
  toolbar button blocked the nudge). Fixed in 580aacbd (MOD-FIX-01 F); re-tested OK.
- E4: the step's wording ("yükseklik / ürün değiştirme") does not match the UI — the group toolbar offers neither. What can be
  checked: Kaplama lists only that module's finishes, Cmd+D gives "Grubu yapılandır". Re-tested OK. Update the step text on the
  owner's test page.
- Note: a Bagley product added with "Tek ürün ekle" is an ordinary item (Değiştir/Çoğalt toolbar, no group behaviour) — test
  E2–E10 on a sofa placed through the configurator.
