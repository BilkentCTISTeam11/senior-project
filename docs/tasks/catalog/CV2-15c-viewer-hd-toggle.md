# CV2-15c — product viewer HD is a real toggle

ClickUp z8tj1hubpf (owner report): in the product 3D viewer, after switching to HD the user cannot switch back.
Follow-up to CV2-15 Part B (`CV2-15-texture-tier.md`, PR #56). Web only; no API, DB, asset or dependency change.

## 1. Facts (origin/main 8fc13a6b)

All in `apps/web/src/components/catalog/ProductViewerCanvas.tsx` unless noted.

- `requestHigh` (435-440) is a one-way latch: `wantHighRef`/`wantHigh` are set to true and never reset.
- `prewarmed` (455) sets `swapped = true`; `highShown = swapped && !upgradeOff` (430) unmounts the derivative (500).
- The HD button renders only while `!swapped` (534): after the swap it disappears, so there is no way back. This is
  the reported bug. The button has no `aria-pressed`; its label (`catalog.modelHdLabel`, `tr.json:2481`) is an action
  ("…modeli yükle").
- `CloseUpTrigger` (325-361) latches `fired` and is enabled by `autoUpgrade && upgrade && !upgradeOff` (521); there is
  no notion of a user preference that should block it.
- `useUpgradeLifecycle` (175-220) is one-shot: `disposeNow` sets `disposed` and runs only on unmount (deferred one
  macrotask, StrictMode-safe) or on a context loss after an upgrade (476). It cannot release the 2048 model and later
  start again.
- Failure path: `UpgradeBoundary`/`onFailed` → `stayLow` → `upgradeOff = true` (441-447); the button hides
  (`!upgradeOff`). Unit test "a failed primary keeps the derivative silently and hides the button"
  (`ProductViewerCanvas.test.tsx:218`) and e2e `product3d.spec.ts:160` cover it.
- The derivative's GLTF is cached by `useGLTF` and never cleared or disposed (`ProductModel` uses `dispose={null}`), so
  remounting it after a swap does not suspend.

## 2. Design

### 2.1 HD preference state machine (pure, `modelTier.ts`)

```
type HdMode = 'auto' | 'user-on' | 'user-off';
interface HdState { mode: HdMode; closeUp: boolean }   // initial { mode: 'auto', closeUp: false }
hdReducer(state, 'closeUp' | 'toggle'): HdState
  closeUp: mode === 'auto' ? { ...state, closeUp: true } : state     // user choice wins over zoom
  toggle:  wantsHd(state) ? { mode: 'user-off', closeUp } : { mode: 'user-on', closeUp }
wantsHd(s)        = s.mode === 'user-on' || (s.mode === 'auto' && s.closeUp)
autoUpgradeArmed(s) = s.mode === 'auto'
```

Once the user has pressed the button (on or off) the close-up trigger is disabled for this viewer: zooming never
re-enables HD after an explicit "off"; only the button does.

### 2.2 Viewer

- `shown: 'low' | 'high'` replaces `swapped`. `want = wantsHd(hd) && !upgradeOff`; `highShown = shown === 'high' && !upgradeOff`.
- Up (unchanged path): `HighTier` mounts hidden when `want`; after prewarm `shown = 'high'` (ignored if `want` turned
  false meanwhile) and the derivative unmounts in the same commit.
- Down (new, no flicker): when `want` turns false while `highShown`, the derivative mounts **hidden** beside the still
  visible 2048 model (`ProductModel` gets a `visible` flag on a wrapping group; the Suspense fallback box is shown only
  when no model is visible). It is flicker-free because the derivative's GLTF stays resident (its `useGLTF` entry is
  never cleared and its resources never disposed), so it mounts without suspending. Its first frame (`onReady`) sets
  `shown = 'low'`: in one commit the derivative becomes visible and `HighTier` unmounts. No camera re-fit (`fit` stays
  false once ready).
- Release: a **layout** effect fires in the commit that unmounted `HighTier` and calls the new `life.release()`:
  disposes the 2048 GLTF's geometries, materials and textures (each once) and clears its `useGLTF` cache entry. Being
  part of that commit, no "on" click can land between the unmount and the release. `setLoaded` (only called by a mounted
  `HighTier`) re-arms the cycle as well, so a scene loaded after a release is always recorded and disposed later. A
  later "on" calls `markStarted()` and loads again. Unmount (`disposeNow`, deferred, StrictMode-safe) keeps its
  semantics; `disposeNow` = mark disposed + `release()`, so nothing is disposed twice.
- Context loss: any upgrade requested at least once in this viewer (`everUpgraded`), including on → off, takes the
  recover path: `preventDefault`, `disposeNow` (a no-op if the off already released the primary), `upgradeOff` (button
  hidden, stays on the derivative). Only a viewer that never requested HD reports the loss as an error.
- `CloseUpTrigger enabled = autoUpgrade && upgrade && !upgradeOff && autoUpgradeArmed(hd)`; it dispatches `closeUp`.
- HD button: rendered when `upgrade && ready && !upgradeOff` (stays after the swap). `aria-pressed = want`. While a
  transition is in flight (`want !== highShown`) it is `aria-disabled`/`aria-busy` and presses are ignored (as before;
  no cancel of an in-flight load). Text: "HD" or "HD yükleniyor…" while going up. Label becomes a noun for a toggle:
  `catalog.modelHdLabel` = "HD – yüksek ayrıntılı model" / "HD – high-detail model".
- Status region: `modelHdDone` when high is shown, `modelHdLoading` while going up, new `modelHdOff`
  ("Standart model gösteriliyor" / "Standard model shown") after the user switched back; empty initially.
- Failure path unchanged: `upgradeOff` hides the button, keeps the derivative, posts no error; the 2048 entry is now
  released as soon as the boundary unmounts instead of only on viewer unmount. Focus hand-off (`restoreFocus`) still
  runs when a focused button disappears (failure or context loss).

## 3. Tests

Unit (`modelTier.test.ts`): reducer — auto + closeUp wants HD; toggle from auto (no close-up) → user-on; toggle after
auto close-up → user-off; closeUp in user-off and user-on is a no-op; user-off → toggle → user-on; armed only in auto.

Unit (`ProductViewerCanvas.test.tsx`, existing jsdom R3F mock):

- after the swap the button stays, `aria-pressed="true"`; pressing it mounts the derivative hidden while the 2048 model
  stays visible (no `loading-box`), then after one frame shows the derivative, unmounts the 2048 group, reports tier
  `low`, disposes the 2048 geometry/material/textures once and clears only `HIGH`; `aria-pressed="false"`.
- on again → loads, swaps, `high`; unmount afterwards disposes the second cycle once (no double dispose).
- desktop auto-upgrade, then off, then zoom closer again → no new 2048 request; pressing the button → upgrade.
- desktop with auto-upgrade armed: press on, then off **before any close-up**, then zoom in → no new 2048 request,
  `aria-pressed="false"` (the close-up trigger never fired, so only the user-off gate stops it).
- lifecycle: a scene recorded after a release (no new `markStarted`) is still disposed on unmount.
- context loss after on → off recovers (default prevented, no error, button hidden, the primary cleared once).
- existing failure, lifecycle, StrictMode, context-loss and focus tests keep passing (focus tests move to the failure
  path since the button no longer disappears after a swap).

E2E (`product3d.spec.ts`, desktop + mobile projects): on `/embed/product/<slug>` press HD → `data-model-tier=high`,
`aria-pressed=true`; press again → `low`, `aria-pressed=false`, no new GLB request; on desktop zoom in afterwards stays
`low`; press again → `high`. Run self-contained: the spec routes the product JSON and serves a repo GLB
(`seed/proxy-meshes/chair.glb`) for both tiers, every other `/api/**` request is answered 404 by the route, the web dev
server runs on 5274 with `WEB_DEV_API_PROXY=http://localhost:3101` (nothing is started there), so no database, Redis or
object storage is used. Existing seed-backed product3d tests need the e2e seed DB and are not re-run here.

Checks: `pnpm --filter @keyif/web typecheck lint test`.
