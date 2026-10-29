# CV2-13 Mobile editor gestures and page-zoom lock

Status: spec for review (no code written). Date: 2026-10-28. Branch context: `feature/catalog-v2-next`.
Source: owner report at the end of `PR27-manual-test-results.md` (iPhone app WebView and phone browser).
Scope: web editor `apps/web/src/editor` (React Three Fiber) and the editor WebView in `apps/mobile`.

## 1. Findings

Method: read-only code review plus a Chromium run with iPhone 14 Pro emulation against
`http://localhost:5273/editor/<id>` (demo user, throwaway room+design created and deleted afterwards;
Chromium touch events via CDP). Only Chromium is installed, so none of this is WebKit behaviour.

Could reproduce (Chromium): computed CSS on every editor element, the missing selection/touch-action
rules, item-drag versus orbit arbitration, the second finger moving an item, the size of the view at the
minimum camera distance. Could NOT reproduce: iOS pinch page-zoom (Chromium emulation does not apply
page pinch from CDP touches: `visualViewport.scale` stayed 1), iOS text-selection handles/loupe, WKWebView
honouring `user-scalable=no`. Those parts below are reasoned from code and known WebKit behaviour and must
be confirmed on the owner's iPhone.

### 1.1 Gestures hard to perform when zoomed in (owner report 1)

| # | Evidence | Effect |
|---|---|---|
| a | `CameraRig.tsx:28` `MIN_DISTANCE = 1.2`, used at `:96`; `:353` passes it to OrbitControls. fov 50 (`:29`). | At the limit a 1.6 m sideboard fills the whole 393x660 viewport (screenshot of the run; 8 zoom-in presses reach the limit). |
| b | `PlacedItemMesh.tsx:1187-1223` pointerdown on any item: `select`, `setPointerCapture`, `setDragging(true)` at once. No slop, no hold time, no "only if already selected". | With the item filling the screen, almost every touch lands on an item, so it is a drag, not an orbit. Run: one-finger swipe starting on the item moved it from (2.1, 1.8) to (1.485, 2.198). |
| c | `CameraRig.tsx:347` `enabled={!dragging && !transitioning}`. | While an item is grabbed the camera ignores everything, including the second finger. |
| d | `PlacedItemMesh.tsx:1226` pointermove has no `pointerId` check. | A second finger moves the item too. Run: a pinch with both fingers on an item moved it to x=0.787 (`dragging:true` mid-gesture), no camera zoom. |
| e | `CameraRig.tsx:374` `touches={{ ONE: rotate ? ROTATE : PAN, TWO: DOLLY_PAN }}`; no `zoomToCursor`. | Pinch zooms toward the orbit target, not under the fingers, so a close view is hard to steer. The target is clamped to the room +/-1.5 m (`:363-372`). |
| f | Limits are measured from the target only (`:96`, `:353`). Nothing looks at walls or items. | The camera can sit inside a wall or an item; there is no near-object behaviour. |
| g | `ZoomButtons.tsx` and `ResetViewButton` exist, but they are small targets at the screen edge and are the only precise zoom. | Fine on a normal view, hard to reach when a gesture is stuck. |

### 1.2 Whole page zooms and stays zoomed (owner report 2)

| # | Evidence | Effect |
|---|---|---|
| a | `apps/web/index.html:5` viewport is `width=device-width, initial-scale=1.0, viewport-fit=cover`: no `maximum-scale`, no `user-scalable=no`. | Browser zoom is allowed everywhere. Safari ignores `user-scalable=no` since iOS 10 anyway; WKWebView honours it unless the app overrides it (unverified here). |
| b | `touch-none` exists only on the canvas wrapper (`Viewport.tsx:185`, OrbitControls also writes `touch-action: none` on it). Editor root `EditorPage.tsx:156` and all HUD buttons compute `touch-action: auto` (verified in the run). | A pinch that starts on a button, the tool rail, a sheet (the sheet backdrop is a full-screen button, `Sheet.tsx:41`), the item toolbar or the header pills is a browser pinch. |
| c | `FloorPlanView.tsx:57` is a plain SVG with no pointer/touch handling and no `touch-action`; plan zoom is buttons only. | Pinching the 2D plan always zooms the page. |
| d | `grep gesturestart\|gesturechange` over `apps/web/src`: no hits. | Safari's pinch is never cancelled. |
| e | `apps/mobile/src/app/editor/[designId].tsx:121-125`: `allowsBackForwardNavigationGestures={false}`, `bounces={false}`, `overScrollMode="never"`, `contentInsetAdjustmentBehavior="never"`, `setBuiltInZoomControls={false}`. `setBuiltInZoomControls` and `scalesPageToFit` are Android-only in react-native-webview 13.16.1 (`WebViewTypes.d.ts:811,914`; nothing in `apple/`). | No iOS zoom lock from the shell. No injected CSS/meta (`injectedBootstrap` only sets `__KEYIF_HOST__`, `embed/bridge.ts:52`). |
| f | Root is `position: fixed; inset: 0` (`EditorPage.tsx:156`); HUD is `absolute` inside it. | After a page pinch, fixed layers stay on the layout viewport while the visual viewport is smaller/offset: the HUD looks "bent inward" and the bottom-left Kamera button (`EditorPage.tsx:320-325`) leaves the screen. A WebView has no browser UI to reset zoom, only an opposite pinch. Nothing in the app detects `visualViewport.scale != 1`. |

### 1.3 Text selection while moving (owner report 3)

| # | Evidence | Effect |
|---|---|---|
| a | `grep user-select\|touch-callout\|tap-highlight` over `apps/web/src`: no hits. Computed `user-select: auto` on html, body, editor root, canvas and HUD (run). Programmatically selecting the price/summary pill text succeeds (`"₺0\nÖzet"`). | There is real text on screen (price, labels, rotation field, notices) so iOS can start a selection on a long-press or a hold-then-drag that is not a pure pointer gesture. |
| b | `[designId].tsx:107-130` does not set `textInteractionEnabled` (default true, `RNCWebViewImpl.m:196`) or `allowsLinkPreview` (default YES, `:169`). The library documents `textInteractionEnabled` for exactly this "selection loop" case. | Native selection handles and loupe are on. |
| c | Item grab does not `preventDefault` the pointerdown and holds the finger still before the first move. | A 0.5 s still hold triggers iOS long-press selection. |

### 1.4 Other observations

- Safe area: bottom row uses `env(safe-area-inset-bottom)` (`EditorPage.tsx:312,320`); header/rail/notices use plain `left-3/right-3/top-3/top-[76px]` (`:179,:201,:225`, `ToolRail.tsx:99`) with no top/left/right inset. Inside the app this is fine because RN already pads `insets.top/bottom` (`[designId].tsx:107`). In phone Safari landscape with `viewport-fit=cover` the left/right HUD can touch the notch. `WalkthroughControls.tsx:131,153` already use left/right insets.
- Sheets (`Sheet.tsx`) use `max-h-[78%]` with inner `overflow-y-auto`; no `overscroll-behavior`, so scroll chaining can drag the page.
- Pointer events: HUD wrappers are `pointer-events-none` with `pointer-events-auto` children (`EditorPage.tsx:312-334`), so empty HUD space reaches the canvas, good. The item toolbar stops pointer events (`PlacedItemMesh.tsx:293-310`), good.

## 2. Part A: quick fixes (small, safe)

Goal: page zoom locked inside the editor only, no selection/callout on the editor surface, defined touch-action,
no overscroll. All reversible, no change to scene logic.

A1. `useEditorGestureLock()` hook (new file `apps/web/src/editor/useEditorGestureLock.ts`, one-line mount in
`EditorPage.tsx`), effects restored on unmount so other pages keep normal zoom/accessibility:
  - swap the viewport meta to `..., minimum-scale=1, maximum-scale=1, user-scalable=no` while mounted (works in
    WKWebView; Safari ignores it, hence A2 and A3);
  - non-passive `gesturestart` / `gesturechange` / `gestureend` listeners on `document` calling `preventDefault()`
    (iOS Safari pinch); also `dblclick` default prevention is not needed (A2 covers double-tap zoom);
  - `visualViewport` `resize` guard: if `scale > 1.01`, re-assert the viewport meta (toggle `maximum-scale` off and
    on) so a stuck zoom heals itself; log a debug counter.
A2. Editor root class: `touch-action: pan-x pan-y` (blocks pinch and double-tap zoom, still lets sheets scroll;
    do NOT use `manipulation`, it still allows pinch-zoom, and do NOT use `none` on the root, it kills sheet scroll).
    Canvas wrapper keeps `touch-none`. Also add `touch-none` to the plan SVG.
A3. Editor root: `select-none`, `-webkit-touch-callout: none`, `-webkit-tap-highlight-color: transparent`.
    Exempt `input, textarea, [contenteditable]` with `user-select: text` (iOS Safari cannot focus an input with
    `-webkit-user-select: none`), so catalogue search and the rotation field keep working.
A4. Overscroll: while the editor is mounted set `overscroll-behavior: none` on `html` and `body` and
    `overflow: hidden`; add `overscroll-contain` to the sheet scroll area (`Sheet.tsx:64`).
A5. Mobile WebView (`[designId].tsx`): add `textInteractionEnabled={false}`, `allowsLinkPreview={false}`,
    `dataDetectorTypes="none"`; keep the existing props (the Android-only ones are harmless). Same props for the
    ProductViewer and panel WebViews are optional, out of scope here.
A6. Tests: a unit test that the hook sets/restores the meta and listeners; a Playwright test (Pixel 7 and iPhone
    14 Pro emulation) asserting computed `touch-action`, `user-select` on root/HUD, and that inputs keep
    `user-select: text`; manual iPhone checklist in section 5.

Can this land before PR #27 merges? Yes. PR #27 (`origin/main...feature/catalog-v2`) does not touch
`index.html`, `styles.css`, `CameraRig.tsx`, `Sheet.tsx` or the mobile editor screen. It does touch
`EditorPage.tsx` and `Viewport.tsx`, but A1-A4 need only one mount line in `EditorPage.tsx` plus a class on the root
div, and no change in `Viewport.tsx`. Recommended path: implement after the A6 agent releases `EditorPage.tsx`,
on its own branch off `main` (independent of M7/M8 and of this branch), small PR, owner re-test on the iPhone,
merge/deploy only with the owner's go. If it must wait, stack it on `feature/catalog-v2-next`; the rebase is trivial.

## 3. Part B: gesture model redesign

Principle: the camera is the default for every touch; an item only moves when the user clearly meant it.

B1. Mapping (touch):
  - 1 finger on empty space, wall, floor or an unselected item: orbit (3D) or pan (2D top view). A tap (< 6 px,
    < 300 ms) selects/deselects as today.
  - 1 finger on the selected item: drag the item, after 6 px slop (not on pointerdown). Optionally also allow grab
    through the toolbar drag handle only (see owner question 1).
  - 2 fingers anywhere: pinch zoom toward the pinch centre (`zoomToCursor`), two-finger drag pans (keep
    DOLLY_PAN), optional twist rotates the selected item in 15 degree steps (part C).
  - A second finger during an item drag cancels the drag cleanly (restore or commit, one choice, tested) and hands
    both fingers to the camera. Filter item move by `pointerId` of the grabbing pointer (`PlacedItemMesh.tsx:1226`).
  - Double tap on an item: focus it (existing `requestCamera('focus')`); double tap on empty: reset view.
  - Mouse and desktop stay as they are (left rotate, right pan, wheel zoom).
B2. Camera limits and near-object behaviour:
  - Min distance becomes relative: `max(0.5, 1.4 x selectedRadius)` when an item is selected, otherwise 1.2 m as
    now (CameraRig `distanceLimits`, `:96`). Zoom buttons and `dollyLimitsOf` use the same value.
  - Keep the camera out of geometry: after each OrbitControls update, push the camera back along the
    target-to-camera ray to the first wall/item hit minus a margin (cheap AABB/ray test on room walls and item
    boxes; no per-frame allocations, see `flight` ref pattern at `:104`). Never below the near plane (0.05).
  - Item-aware pan: keep the target clamp (room +/-1.5 m) and add a soft zoom-out when the selected item is
    off-screen.
  - Reduce speeds a little at close range (rotate and pan scale with distance) so the same finger travel is not a
    huge view change.
B3. Recovery affordances:
  - Reset view stays bottom-left (`ResetViewButton`); also reachable by double tap on empty space and from the
    Kamera menu (existing).
  - "Recover layout" pill: shown when `visualViewport.scale > 1.01`, when the camera is outside the room bounds, or
    when the camera is inside geometry; one tap resets camera and re-asserts the viewport lock (A1).
  - Zoom limit feedback: haptic tick (part C) and the zoom button dims (exists).
B4. HUD in safe areas and out of the way:
  - One HUD container with `padding: max(0.75rem, env(safe-area-inset-*))` on all four sides (header, rail,
    notices, bottom row, selection toolbar), replacing the ad-hoc `left-3/top-3/top-[76px]`.
  - 44 pt minimum targets (rail `size-12` and header `size-11` already satisfy this; check the `0°` field and
    toolbar buttons).
  - While a camera gesture or item drag is active (`orbiting` or `dragging` in the store), fade the HUD to ~35%
    opacity and ignore pointer events on non-active HUD, so close views are not covered. Restore on release.
  - In landscape, rail stays right, bottom row stays inside insets; sheet becomes a side panel below a width
    threshold already used for `md:`.
B5. Plan view: add one-finger pan and pinch zoom to `FloorPlanView` (SVG `viewBox` transform; reuse `PLAN_ZOOM`
    bounds), so pinching the plan never reaches the browser.
B6. Tests: store/unit tests for the arbitration state machine (down on selected item, down on unselected item,
    slop, second finger, cancel); Playwright CDP touch tests (these can run on Chromium, as in this investigation) for
    drag-versus-orbit and for min distance; camera-in-geometry unit test; real-device checklist.

Dependencies: B1 touches `PlacedItemMesh.tsx` and `CameraRig.tsx`, both in PR #27's area, so start after PR #27 merges
and after the A6 agent finishes. B4 conflicts with other HUD changes (CV2-11/12); sequence after them.

## 4. Part C: mobile-specific features worth adding

Native bridge items need the app (`apps/mobile`, `useEditorBridge.ts`); each is separate and optional.
  1. Haptics (expo-haptics) via the bridge: selection, snap to wall/neighbour, zoom limit reached, delete confirm.
  2. Long-press on an item opens a native action sheet (duplicate, replace, delete, lock, add on top/mount).
  3. Shake to undo, with the standard iOS confirmation; three-finger swipe left/right for undo/redo as an
     alternative (only if it does not clash with iOS system gestures).
  4. Two-finger twist to rotate the selected item (15 degree steps with a haptic tick); numeric field remains.
  5. Orientation: allow landscape for the editor with the rail/sheet adapted; remember last view per design.
  6. Share the current view as an image (native share sheet) and "keep screen awake" while the editor is open.
  7. Walkthrough with gyroscope look-around (device motion permission; opt-in).
  8. One-handed mode: option to move the tool rail to the left or bottom (thumb reach on large phones).
  9. VoiceOver/accessibility actions for zoom, reset and undo, so gestures are not the only path.
  10. Spatial tie-in with M8 room scans: "stand here" start pose from the scan (out of scope until M8 merges).

## 5. Verification plan

Automated (Chromium, extend this investigation): computed styles, hook lifecycle, CDP-touch drag/orbit/pinch state,
min distance. WebKit is not installed; installing it (`pnpm exec playwright install webkit`) would let the iPhone
project run real WebKit for gesture events; local download only, ask the owner first. Manual iPhone checklist
(Safari and the app): pinch on header, rail, sheet, plan view, empty canvas; long-press on text and on an item; hold
then drag; rotate device; confirm search field still types; confirm a stuck zoom heals (A1 guard); confirm
Android WebView behaves the same.

## 6. Risks

- `user-scalable=no` is an accessibility trade-off; it is limited to the editor, which is a fixed-layout canvas tool.
- `user-select: none` must exempt inputs (A3) or iOS typing breaks.
- `touch-action` on the root must be `pan-x pan-y`, not `none`, or sheets stop scrolling.
- B1 changes the feel of item dragging; owner must agree on question 1 before building.
- Camera collision (B2) must not fight the 600 ms camera transition (`CAMERA_TRANSITION_MS`); apply only outside flights.

## 7. ClickUp cards (Turkish, for the orchestrator)

1. **Mobil editör: sayfa yakınlaşmasını kilitle ve yanlış metin seçimini kapat (CV2-13A)**
   Editör içinde iki parmakla tarayıcı/WebView yakınlaştırması kilitlenecek (viewport, gesturestart, touch-action),
   editör yüzeyinde metin seçimi ve callout kapatılacak, overscroll engellenecek. iOS WebView'e
   textInteractionEnabled=false gibi ayarlar eklenecek. Küçük ve güvenli; PR #27'den bağımsız inebilir.
2. **Mobil editör: jest modeli yeniden tasarımı (CV2-13B)**
   Tek parmak = kamera (dönme/kaydırma), seçili ürüne tek parmak = taşıma, iki parmak = yakınlaştırma ve kaydırma;
   ikinci parmak ürün taşımayı iptal eder. Kamera mesafe limitleri ürün boyutuna göre ayarlanacak, duvar/ürün içine
   girme engellenecek; görünümü sıfırla ve "düzeni kurtar" butonu eklenecek; HUD güvenli alanlara oturacak ve jest
   sırasında silikleşecek; 2D plana pinch/pan eklenecek.
3. **Mobil editör: mobile özel özellikler (CV2-13C)**
   Haptik geri bildirim, uzun basınca native aksiyon menüsü, sallayarak geri al, iki parmakla ürün döndürme, yatay
   mod, görünümü paylaş, ekranı açık tut, jiroskopla gezinti, tek elle kullanım için rail konumu ve VoiceOver
   aksiyonları. Hepsi isteğe bağlı ve ayrı ayrı planlanabilir.

## 8. Owner questions (Türkçe)

1. Ürün taşıma: seçili olmayan bir ürüne dokununca sadece seçilsin (kamera dönmeye devam etsin) ve taşımak için ürünün
   seçili olması mı gereksin; yoksa ürünü her zaman tek dokunuşla sürükleyebilmek mi istersin? Ben "seçili ürün
   + küçük kayma eşiği" öneriyorum.
2. Telefon tarayıcısında (Safari) iki parmak yakınlaştırma editörde tamamen kapansın mı? Erişilebilirlik açısından
   sadece editörde kapatmayı öneriyorum; diğer sayfalar (katalog, form) normal kalır.
3. İki parmakla çevirme (twist) ile ürün döndürme istiyor musun, yoksa mevcut döndürme düğmeleri/derece alanı yeterli mi?
4. Yatay (landscape) kullanımı editörde destekleyelim mi, yoksa şimdilik sadece dikey mi kalsın?
5. Jest sırasında arayüz düğmeleri silikleşip dokunmayı geçirsin mi (temiz görüntü), yoksa hep aynı mı kalsın?
6. Gerçek WebKit testi için Playwright WebKit'i yerel olarak indirmemize izin var mı (sadece indirme, deploy yok)?
7. Hızlı düzeltmeler (CV2-13A) PR #27'yi beklemeden `main`'den ayrı küçük bir PR ile mi gitsin, yoksa PR #27 ile birlikte mi?

## Owner answers (2026-10-28)
- Two-finger twist to rotate an item: no.
- Landscape mode in the editor: yes, supported.
- Local Playwright WebKit download for real WebKit gesture tests: yes.
- An item moves only when it is already selected and the finger moved past a small slop: yes.
- Page zoom is locked only inside the editor (catalogue pages keep pinch zoom): yes.
- Double-tap page zoom in the editor (owner, round 2) is part of 13A.
