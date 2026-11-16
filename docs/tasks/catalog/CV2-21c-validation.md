# CV2-21c validation: layered rail editor UX

Spec: `CV2-21-layered-curtain-rods.md` rev 5, step 21c (section 5, the 21c notes). Branch `feat/cv2-21-layered-curtains`, local commits only. Everything below is
behind `design.features.curtainLayers` (`CURTAIN_LAYERS_ENABLED`): with the flag off no layer control, chip or picker scope is shown and no layer action writes.

## What changed

- **Store actions** (`editor.store.ts`, each one undo step): `setCurtainRailLayerCount` (grow; shrink with compaction into free lower layers and a confirm before deleting
  what does not fit, `reason: 'CONFIRM'`; a legacy rail turns layered, an overlapping stack is split, a lone curtain is slotted by role), `addCurtainToLayer`
  (hangs on the layer line at the window span centre; SIZE-family fit: largest width <= span + 0.05, else the smallest), `swapCurtainLayers`, `moveCurtainLayer`,
  `splitCurtainStack` ("Katmanlara ayır": only the overlapping stack, side-by-side curtains stay), `openCurtainLayerPicker` (`layerTarget`, valid only for its
  `catalogSession`). Engine helpers: `shrinkCurtainLayers`, `swapCurtainLayerSlots`, `pickCurtainFamilyMember`.
- **Refusals carried into 21c**: adding a layer to a ceiling korniş, or switching a 2-3 layer rail from WALL to CEILING, is refused when a track would cross a
  recessed ceiling spot (`editor.curtainRail.layers.recessBlocked`; the editor validator runs before and after and the rail's `recess-overlap` BLOCKs are compared).
  A layer change that lowers the one-profile rod shows "Ön katmanın rayı daha alçak bir tavanın altına denk geliyor; korniş {{cm}} cm aşağı indi." (O2).
- **Rail card** (`sheets/CurtainLayerControls.tsx`): "Katmanlar" with Tek / Çift / Üç, one row per layer (front first; "Ön katman (odaya yakın)" / "Orta katman" /
  "Arka katman (pencereye yakın)", "Ön" / "Arka" for two) with thumbnail and name or "Boş", Perde ekle / Değiştir / Kaldır, Öne al / Arkaya al, the shrink confirm,
  the legacy-stack notice with "Katmanlara ayır", and the stack-back hint. 44 px targets, vertical list, the action group never wraps under the name.
- **Selection toolbar** (`three/CurtainLayerChips.tsx`): Arka · Orta · Ön chips (the selection pressed; a filled chip selects that layer's curtain, an empty one is
  "+ Orta" and opens the scoped picker) and Öne al / Arkaya al.
- **Picker**: the perde catalogue opens titled "{{layer}} için perde seç" with the hint "Tül arka katmanda, fon ön katmanda en iyi görünür."; the pick hangs on that layer
  as the SIZE-family member that fits.
- **Render-only**: while a back or middle curtain is selected, the curtains in front of it on the rail fade to 0.35 alpha (`layerGhosted`, through the existing item fade);
  on touch a tap that lands on a closed front curtain belongs to it (`tapBelongsToFront`), the chips reach the others.
- Copy: `editor.curtainRail.layers.*` in tr and en (section 5.3 plus the notices).

## Evidence

- Unit: `curtainLayers.actions.test.ts` (16), `sheets/StyleSheets.curtainLayers.test.tsx` (11, the card at a 375 px layout width, flag off, rows, chips, confirm, split),
  `three/curtainLayerRender.test.tsx` (22, ghost and pick preference added), engine `curtainLayers.test.ts` (39). The recess refusal tests use a real recessed ceiling spot.
- Playwright, the real editor with the API mocked at the network edge (`e2e/curtain-layers-editor.spec.ts`, 9 tests = 3 flows x desktop Chrome, a Chromium phone and
  iPhone 14 WebKit, all passed): flag-off card has no layer block; Çift, tül on Arka and kadife fon on Ön through the picker (GLBs served by the test), z one pitch
  apart, chips (Arka / Ön, selection pressed), select the front one through its chip, Arkaya al swaps the slots; "Katmanlara ayır" on a legacy tül + fon stack.
  Screenshots in `assets/cv2-21c/<project>-<name>.png`. Run: `CV221C_EVIDENCE=1 E2E_BASE_URL=http://localhost:<port> pnpm exec playwright test -c e2e/harness/playwright.curtain-layers.config.ts e2e/curtain-layers-editor.spec.ts`
  (vite on port 5391; no API, no database, ports 3000/3100/3101/5173/5273/5274/8081/8082 untouched).
- WebKit prints "WebGL: INVALID_OPERATION ... Mismatch between texture format and sampler type" while the editor draws, also with no curtain in the scene (the room shell, not
  this feature); the spec ignores that message and fails on any other console or page error.

## Open / limits

- Bundles: a bundle's curtain members still refuse a layered rail (`editor.curtainRail.layers.full`); laying a bundle out in layers is not done.
- The open / closed toggle per layer and the panel animation are 21d.
- The elevation view shows only the front curtain (they share the span); the layer order is visible in the room view and through the chips.
