# P3-6j — stair editor: room for the plan, typed numbers

Status: spec, rev 1 (2026-11-10). Owner's E21 notes on the phone stair editor
(`apps/mobile/src/capture/StairEditor.tsx`, controls in `apps/mobile/src/capture/stairEditor/controls.tsx`), applied to the web
panel (`apps/web/src/rooms/StairEditorPanel.tsx`) where the same problem exists.

## 1. Top bar hides on scroll

The aim is room for both the plan and the controls that change it.

- Scrolling the editor down by more than 8 px hides the top button bar: it slides up and its space is released.
- Any scroll up (more than 4 px) brings it back. It is also shown at the top of the scroll range, while a dialog is
  open, and while a screen reader is on (`AccessibilityInfo.isScreenReaderEnabled`). With reduced motion it appears and
  disappears without the slide.
- The plan (and the 3D view) below it moves up with the released space; nothing else changes.
- Web panel: the same, if the panel scrolls with its header. If the header is outside the scroll area, leave it and say so.
- Phone: animate with Reanimated on the UI thread (the convention in `FloorPlanCanvas.tsx`), driven by the
  `ScrollView`'s scroll offset; no state update per scroll event.

## 2. Numbers can be typed

- Every `Stepper` value (width, steps, riser, going, landing depths, heights, angles, the per-step values) keeps its
  − / + buttons. A tap on the value text opens an inline numeric field with the numeric keypad (`decimal-pad`),
  prefilled with the current value in the unit shown (cm, °, count).
- Turkish decimal comma and the dot both work. On submit or blur the value is parsed, rounded to the stepper's step,
  clamped to its min and max (the same limits as the buttons), and applied through the same handler as the buttons.
  When the clamp changed the value, a short line under the field says which limit applied ("En az 60 cm").
- An empty or unparsable entry restores the previous value. Escape (web) or tapping elsewhere cancels.
- The field has an accessibility label made from the stepper's name; the buttons keep theirs.
- Web: the value becomes an `<input inputmode="decimal">` with the same rules; Enter applies, Escape cancels.
- Strings: reuse existing ones where possible. New keys only if needed, one targeted insertion per locale file.

## 3. Tests

- Phone: scroll down hides the bar, a small scroll up shows it, top of range shows it, screen reader keeps it shown.
- Typed values: comma and dot, rounding, clamp with the limit line, empty restores, the change goes through the same
  handler (undo works the same as for a button press), the keypad type.
- Web: the same for the input.
