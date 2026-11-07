# AI-13 code review (independent, uncommitted diff on feature/ai-assistant)

Checks: mobile jest 82 suites / 1209 tests pass; `tsc --noEmit` clean.

## Findings

### 1. Medium (fix first): opening fields show the previous draft's numbers
`aiDraft.ts:11` gives every draft the same ids (`ai-open-1`, `ai-open-2`, ...). `OpeningEditors.tsx:37` keys each card
by `opening.id`, and `LengthField` (`OpeningEditors.tsx:11-13`) reads `value` into `useState` only when it mounts. The
width and height fields have no key, and offset is keyed by wall only.
Scenario: draft A gives door `ai-open-1` with width 0.9. The user sends a second sentence. Draft B gives `ai-open-1`
as a 1.6 m window on the same wall. The card is reused, so the width field still says "0,9" and the height field
says "2,1", while the state and the save use 1.6 / 1.2. The same happens when one draft fills quick mode and a later
draft fills freeform, and the user then switches mode with the chip: both lists contain `ai-open-1`.
Fix: make ids unique per draft (`ai-open-<serial>-<n>`, and keep `isAiOpening` matching the prefix), or key
`<OpeningEditors>` by `${mode}-${draftSerial}`. Add a test that applies two drafts.

### 2. Low: `aiPending` can stay true forever
`AiRoomDraftCard.tsx:43-44,64-67`: the cleanup aborts the request. The `finally` block then skips `setPending(false)`,
and nothing calls `onPendingChange(false)`. The card unmounts while the screen stays when `aiEnabled` turns false
(configurator.tsx:143). On native, `me` refetches when the app comes back to the foreground, and the plan or AI flag
may have changed by then. In that case the form (`pointerEvents='none'`) and Save stay locked until the user leaves the
screen. Fix: in the unmount cleanup, also call `onPendingChange?.(false)`, or have the parent reset `aiPending` when
`aiEnabled` is false.

### 3. Low: the lock does not stop typing in a field that already has focus
`pointerEvents='none'` (configurator.tsx:147) blocks taps only. The ScrollView uses
`keyboardShouldPersistTaps="handled"`, so if the name or width field has focus when the user taps Submit, the keyboard
stays open and the user can keep typing. When the draft arrives, `applyDraft` overwrites those keystrokes, which is the
case the lock exists to prevent. Fix: call `Keyboard.dismiss()` in `submit`/`send`.

### 4. Nit
`nativeFetch.ts:37`: the `abort` listener added to the upstream signal is never removed. This was already true before
this change and costs nothing for the card's one-time controller.

## Verified correct
- **X-Client-Timeout-Ms**: handled per request. Requests without the header keep the 20 s timeout and are passed on
  unchanged. The header is stripped from `init` and from `Request` inputs; whatwg-fetch 3.6.20 keeps the body and the
  signal when it copies a request. On the web the header is stripped before the request leaves the app, so it does not
  trigger a CORS preflight. The timer is cleared in `finally`. The abort chain works: the card's signal goes into the
  openapi-fetch Request, then the auth middleware copy, then `withTimeout`.
- **Auth and refresh**: `draftRoom` goes through `client.POST`. On a 401 the middleware replays a clone that still has
  the header, back through `options.fetch`, so the retry also gets 130 s and can still be aborted. A timeout or abort
  becomes `NETWORK_ERROR` (status 0) through `unwrap`, which counts as retryable.
- **RECT wall order**: matches the server (`rectangularRoomPolygon` is the same as mobile's `rectangle`).
- **Clockwise polygon fallback**: wall `i` maps to `n-2-i`, the offset is mirrored and the swing is mirrored. All of
  this is correct, and it never runs today because the server always returns counter-clockwise polygons.
- **Structures**: `reanchorStructures` and `validateStructures` run against the original draft. Structures are hidden
  when the mode changes or the room is open. Only valid items are sent, and nothing is sent when the list is empty.
  The design-retry path reuses `createdRoom`.
- **Edge resize**: AI openings are kept only when `signedArea(next) > 0` and they still fit their wall.
- **OPENING editor**: the sill is shown and the swing is hidden. `validateOpenings` requires swing `NONE` for OPENING.
- **freeformFrame**: an empty or small plan gives exactly the old 15 x 12 m grid at 40 px/m, with the same 31 x 25
  lines and the same tap bounds. A larger plan grows the grid to fit, and taps use the same projection.
- **Apply**: resets every field the spec lists. The canvas remounts because its key includes the draft serial.
  `filledSignature` matches what is rendered next.
- **Unmount**: aborts the request, and a late response is ignored.
- **i18n**: every static key exists in both tr and en. The plural keys have `_one`/`_other`. The `rooms.ai` keys are
  the same in both files. Every notice code the server emits has a sentence. Error codes the app has no sentence for
  fall back to the generic message.

## Verdict
**Fix first.** Finding 1 is a small fix and shows wrong numbers to the user. Findings 2 and 3 are one line each. After
these fixes the change is ready to ship.
