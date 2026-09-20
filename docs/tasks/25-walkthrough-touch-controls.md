# 25 — Walkthrough: on-screen joystick + turn controls (touch-friendly), keyboard mirrored on screen

Status: done — committed as "feat(web): walkthrough on-screen joystick and turn controls (task 25)". ClickUp: "Editör: Walkthrough kısmında mobil uyumlu olacak şekilde yön tuşu ve sağa
sola dönüşleri sağlayacak ekranın üstünde bulunacak. Kişi isterse bu joystick gibi olan ve dönüşü sağlayacak
hareket tuşlarını kullanabilecek. Klavyede kullanılan tuşlar olduğunda ise bu hareket algılayıcılar tarafından
gösterimi sağlanacak." (`z8tj1h94vw`)

In plain terms: in the first-person walkthrough there must be **on-screen movement controls** — a joystick-like
direction control and left/right turn controls — that work by touch (and mouse), so the walkthrough is usable on
a phone; when the user uses the **keyboard** instead, those on-screen controls **light up / move** to show the
keys being pressed.

## Today (verified — read these first)

- `apps/web/src/editor/three/WalkthroughRig.tsx`: keyboard state in `held: Set<Dir>` (`KEYS`: W/↑ f, S/↓ b,
  A/← l, D/→ r, Q tl, E tr, Shift run, R reset), consumed in `useFrame` (velocity damping `ACCEL`, `WALK_SPEED`
  1.5 m/s, `RUN_SPEED` 3, `TURN_SPEED` 100°/s, collision `clampMoveToPolygon`, eye height logic). Mouse-look is
  `PointerLockControls` (click the canvas via `WALK_LOCK_SELECTOR`). Pointer lock has no touch story.
- `apps/web/src/editor/chrome/Walkthrough.tsx`: `WalkthroughButton` **returns null on touch-first devices**
  (`isTouchFirst()` — now also in `apps/web/src/lib/device.ts`), `WalkthroughExit` (exit pill at the bottom
  centre, one-time hint overlay, "click to look" chip, crosshair). `EditorPage.tsx` renders them while walking and
  hides the rest of the editing chrome; its Escape handling for the walkthrough must keep working.
- Editor chrome conventions: `chrome/Fab.tsx`, Tailwind, `lucide-react` icons, i18n in `apps/web/src/i18n/locales/
  {tr,en}.json` (same key order), touch targets ≥ 44 px, 390 px wide phones (portrait) and 844×390 landscape.

## What to build

1. **Input abstraction (`apps/web/src/editor/three/walkInput.ts`, new, pure parts unit-tested).** A small mutable
   input object shared by the rig and the UI, e.g. `{ move: [x, z] (each −1…1, x = strafe right, z = forward),
   turn: −1…1 (left positive, like Q), run: boolean }` for the **on-screen** controls, plus a pure
   `resolveWalkInput(keys: ReadonlySet<Dir>, screen: ScreenInput) → { forward, strafe, turn, run }` that merges the
   keyboard and the on-screen input (sum, then clamp the movement vector's length to 1; run if either says run).
   `WalkthroughRig`'s `useFrame` reads only this resolved input (single movement code path — keep the existing speeds,
   damping, collision, eye height). No React state updates per frame.
2. **On-screen controls (`chrome/WalkthroughControls.tsx`, new)** shown only while walking (rendered from
   `EditorPage.tsx` next to `WalkthroughExit`):
   - **Left: analog joystick** (base circle + knob). Pointer events with `setPointerCapture`, `touch-action: none`,
     10 % dead zone, the knob follows the finger within the base and springs back on release/cancel; output is the
     `move` vector. Works with touch and mouse.
   - **Right: two turn buttons** (left / right, hold to keep turning at `TURN_SPEED`) and a **run** toggle
     (aria-pressed). They are real `<button>`s with `aria-label`s and 44 px+ hit areas; pointer-hold works, keyboard
     activation (Space/Enter hold is not needed) may toggle for the duration of the key press.
   - **Keyboard mirroring:** while the user presses W/A/S/D/arrows the **joystick knob deflects** in that direction
     (visual only, don't feed it back as input twice), Q/E **highlight the turn buttons** (`aria-pressed` true while
     held), Shift lights the run toggle. Release restores them. Drive this from the same input object (a tiny
     `requestAnimationFrame`/subscription that only touches DOM styles or a ref — no per-frame React state).
   - Layout: never overlap the exit pill or each other at 390×844 and 844×390, respect
     `env(safe-area-inset-*)`, and keep the pointer-events layering right so the controls do not swallow taps meant
     for the canvas elsewhere. Semi-transparent, high-contrast (WCAG 3:1 for the control outlines). The joystick has
     `role="group"` + an `aria-label` and a short visually-hidden note that WASD/arrows also work.
3. **Touch look:** on touch pointers (pointerType `touch`) dragging on the canvas (outside the controls) rotates
   the view (yaw and clamped pitch, same `PITCH_LIMIT`), so a phone user can look around without pointer lock. Mouse
   keeps using `PointerLockControls`; make sure mounting/using both is safe (hybrid laptops), and that a tap on a
   touch device does not try to pointer-lock or throw.
4. **Entry on touch devices:** `WalkthroughButton` is no longer hidden on touch-first devices. The one-time hint and
   the "click to look" chip must be device-appropriate (touch: joystick + drag-to-look wording; desktop: the current
   key hints, plus a line that the on-screen controls also work). New i18n keys in **both** locale files.
5. Do not change the walkthrough's speeds, collision, eye-height logic, the exit behaviour, or the editing chrome
   hiding. Escape and the exit pill keep working.

## Tests

- `walkInput.test.ts`: `resolveWalkInput` — keyboard only, screen only, both summed then clamped to length 1,
  opposite keys cancelling (W+S), diagonal normalisation, run from either source, turn combining, empty input.
- Playwright (`apps/web/e2e/walkthrough.spec.ts`, new; same setup style as `raised-floor.spec.ts`): enter the
  walkthrough on **both projects** — the entry button is now present on mobile too; assert the joystick group, the two
  turn buttons and the run toggle are visible and inside the viewport; press `q` / `e` / `Shift` and assert the
  corresponding buttons report `aria-pressed="true"` while held and `false` after release; press and hold `w` and
  assert the joystick reports a forward deflection (expose it through a `data-*` attribute on the joystick, e.g.
  `data-dir="forward"`); dispatch pointer events on the joystick (down, move, up) and assert the same attribute and
  that it resets on release; assert the exit pill still leaves the walkthrough. Keep it fast; set a sensible timeout.
- All existing tests (esp. `editor.spec.ts`, which asserts the mobile project has **no** "Odada gez" button — update
  that assertion, the button now exists on mobile) stay green.

## Out of scope

Changing walking speed/collision, gyroscope look, haptics, gamepad support, a minimap, jumping, changing the pointer-lock
desktop experience, or the room editing UI.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; `pnpm --filter @keyif/web test:e2e --project=desktop` **and**
`--project=mobile`. Do **not** commit. Report your design choices and what I should look at: the walkthrough on a
390×844 phone and 844×390 landscape (controls placement, no overlap with the exit pill), joystick walking and turning,
touch drag-look, WASD/Q/E/Shift mirrored on the controls on desktop, the hint texts on both device types, entering and
leaving repeatedly (no stuck keys / lingering listeners), and that mouse-look still works.
