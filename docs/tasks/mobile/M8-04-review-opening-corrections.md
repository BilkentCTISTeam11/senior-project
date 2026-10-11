# M8-04 — Opening corrections on the capture review screen

Status: open. Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`. It runs after M8-02 is committed;
both touch the capture screens.

**Rules:**
- no npm dependencies;
- no native changes;
- `/tmp/keyif-m8-04-*` paths;
- **never start Metro or any server** from this worktree;
- browser e2e only with a temporary config that starts no server, **and only if the existing servers serve this
  worktree; otherwise jest only, and say so**;
- no dev-DB writes;
- do not commit.

## Why
Field test 1 showed that **openings are the weakest part of a scan**: they are off by 20–55 cm and get merged.
- A curtained 3.20 m window and its balcony door came out as **one 3.75 m window**.
- Doors measured 0.65 / 0.76 m where the owner measured 0.96 / 0.85 m. The owner measures doors **including the
  frame**; RoomPlan measures the clear opening.
- The M7-06c hints (`WIDE_WINDOW`, `LOW_CONFIDENCE_OPENINGS`) tell the user to check, but the review screen offers
  no way to fix anything.

The M8 plan, item 5, asks for review-screen corrections: opening width and type, splitting a window into window +
door, and hiding.

This task uses the **existing schema**: the `POST /rooms/capture` body already carries `openings` (`OpeningInputDto`:
`wallIndex`, `type` DOOR/WINDOW/OPENING, `width`, `height` 0.3–6, `sillHeight` 0–3, `offset`, `swing`). There is no
API, schema or editor change.

## What exists to reuse
- `src/rooms/OpeningEditors.tsx`: the configurator's per-opening card. It has a wall choice, width / height / offset
  / sill fields, a swing choice and remove; `LengthField` parses with the locale.
- `src/rooms/configurator.ts`: `validateOpenings`, `MAX_OPENINGS = 20`, `SWINGS`, `formatLength` / `parseLength`.
  - `validateOpenings` **rejects doors with `swing: 'NONE'`**, but every captured door has `swing: 'NONE'`.
  - It does not know the `OPENING` type (a passage with no door).
- `src/capture/store.ts`: `input.openings` (no ids; the review screen adds `opening-${i}`), `setObjectVisible` as
  the pattern for review edits; edits are blocked once `roomId` is set.
- `src/app/rooms/capture-review.tsx`: renders `FloorPlanCanvas`, counts, hints, warnings and the object list.

## What to build

### 1. Validation for captured openings (`src/rooms/configurator.ts`)
- Add `validateCapturedOpenings(polygon, openings)`: the same fit and range checks as `validateOpenings`, except:
  - doors may have `swing: 'NONE'` (unknown) or any of `SWINGS`;
  - `OPENING` has `swing: 'NONE'` and `sillHeight: 0`.
- Keep `validateOpenings` unchanged for the configurator.
- Return the invalid indices (or ids) and a reason code per opening: `WALL`, `RANGE`, `FIT`, `SWING`, `COUNT`. The
  UI shows a specific message for each.

### 2. Store operations (`src/capture/store.ts`)
All of them are no-ops once `roomId` is set or while `saving`, and all keep `input.openings` in the DTO shape.
- `updateOpening(index, patch)`: change `type`, `width`, `height`, `sillHeight`, `offset`, `swing`, `wallIndex`.
  - Changing the type normalises the dependent fields:
    - DOOR → `sillHeight: 0`;
    - WINDOW → `swing: 'NONE'`, keeps its sill;
    - OPENING → `swing: 'NONE'`, `sillHeight: 0`.
- `removeOpening(index)`: this is "hide"; the opening is not sent.
- `splitOpening(index, { doorWidth, doorSide: 'start' | 'end' })`: turns one WINDOW (or OPENING) into a DOOR plus a
  WINDOW on the same wall.
  - The two parts are contiguous: door offset and window offset follow `doorSide`, and the widths add up to the
    original width.
  - Door: `height` = max(original height, 2.0) clamped to `ceilingHeight − 0.05`, `sillHeight: 0`, `swing: 'NONE'`.
  - Window: keeps the original height and sill.
  - Reject (return false) when either part would be under 0.3 m, or the total would exceed `MAX_OPENINGS`.
- Track per-opening edits in a parallel, memory-only array, `openingEdited: boolean[]`, the same way `meta` works.
  Never send it.

### 3. Review screen UI (`capture-review.tsx` + a new `src/capture/OpeningCorrections.tsx`)
**The list.** A new "Doors and windows" section under the plan.
- One row per opening: localized type, wall number, width in the locale format (e.g. "Pencere · Duvar 2 · 3,75 m"),
  and an "edited" badge when changed.
- Tapping a row opens an editor sheet (modal), built from the `OpeningEditors` building blocks: reuse `LengthField`
  and `Choice`; extract `Choice` if it is not exported.

**The editor sheet:**
- Type (Door / Window / Opening) and the measures.
- For doors: an optional swing ("unknown" plus the four directions).
- Help text: "RoomPlan measures doors inside the frame. If you measured with the frame, subtract the frame width."
  (TR: "RoomPlan kapıyı kasanın içinden ölçer. Kasayla ölçtüysen kasa payını çıkar.")
- A **Split into window + door** action for WINDOW and OPENING: door width (default 0.9 m) and door side (start /
  end of the wall, shown as "left / right as seen from inside").
- Remove ("Hide this opening").
- **Done** applies the changes; **Cancel** discards them, so the editor works on a copy.
- Invalid values show the reason message, and Done is disabled while invalid.

**On the plan:** highlight the selected opening on `FloorPlanCanvas` while the sheet is open. Add an optional
`highlightOpeningId` prop: thicker stroke, copper colour. Keep the existing props working for the configurator.

**Hints:** when the `WIDE_WINDOW` hint is shown, add an action "Split it" that opens the editor on the widest window.
When `LOW_CONFIDENCE_OPENINGS` is shown, mark the low-confidence openings in the list. This needs per-opening
confidence: add `meta.openings[i] = { confidence? }` from the v2 raw scan in the normalizer, parallel to
`input.openings` (sorting and the 20 cap included). It is memory-only and never sent.

**Save:** disabled while any opening is invalid, with a summary message above the button.

**i18n and accessibility:**
- TR/EN for everything, TR informal.
- Rows are buttons with a label that starts with the visible text.
- The sheet has `accessibilityViewIsModal`, the title is a header, and errors are announced (use the M7-05
  `announceError` helper if it exists on this branch; if not, add a minimal one in the same style and note it for
  the merge).
- 44 pt targets and the 1.6× cap.

### 4. Privacy and payload
The save payload stays the API DTO shape. Extend the existing privacy assertions in `captureFlow.test.tsx`:
`openingEdited`, `meta.openings` and `confidence` never appear in the POST body.

## Tests (jest)
- **`validateCapturedOpenings`:** NONE-swing doors are OK, OPENING is OK, each reason code fires, the count limit.
- **Store:** each operation, the type normalisation, blocking once `roomId` is set.
- **`splitOpening`:**
  - widths add up to the original;
  - the parts are contiguous for both sides;
  - door height is clamped by the ceiling;
  - rejected under 0.3 m and above 20 openings.
- **Normalizer:** `meta.openings` stays aligned after sorting and the cap.
- **Review screen:**
  - edit → Done changes the save payload; Cancel does not;
  - remove hides it from the payload;
  - split from the `WIDE_WINDOW` hint;
  - Save is disabled while invalid;
  - `highlightOpeningId` is passed while editing.
- **Accessibility:** row labels, modal, header.

## Verify
- Mobile eslint, typecheck and full jest.
- `expo export --platform ios|android|web` to `/tmp/keyif-m8-04-export`.
- Browser e2e only under the condition in the rules.

Write `docs/tasks/mobile/M8-04-verification.md` with the owner's phone steps:
1. Scan the room with the curtained balcony window.
2. Split the wide window into window + door.
3. Fix a door width.
4. Hide one opening.
5. Save and check the editor.

## Architect review (must follow; overrides anything above)

**Data model**
1. **i18n keys.**
   - Add `configurator.OPENING` (EN "Opening", TR "Açıklık") and `configurator.swings.NONE` (EN "Unknown", TR
     "Bilinmiyor") to both locales, next to the existing `configurator.*` keys (tr ≈ 683–720).
   - Add the new `capture.openings.*` keys for this screen.
2. **Parallel arrays move together.**
   - `meta.openings` is built as pairs inside the normalizer's push loop (after the `continue` drops). Openings and
     meta are **sorted and capped together**: sort pairs by area, then cap at 20.
   - `removeOpening` and `splitOpening` splice / insert `input.openings`, `meta.openings` and `openingEdited` at
     the same index.
   - Test the alignment after a remove and a split.
3. **Do not change the entrance silently.**
   - The scene engine treats the **first DOOR** as the room entrance (`walkway.ts` ≈ 30–32), and door fronts are
     DOOR-only (`validation.ts` ≈ 187–194).
   - Insert a split door **right after its source opening**, never re-sort, and never move an existing door ahead of
     another.
   - If an edit retypes or removes the current first door, show a short note: "This changes which door is the
     entrance." Do not block.

**Validation**
4. **Save gate.**
   - Save is disabled while `validateCapturedOpenings` reports a blocking reason, or the name is empty.
   - The check re-runs when the ceiling stepper changes, because the height and ceiling checks depend on it.
   - The summary message sits above Save.
5. **Overlap and height are non-blocking warnings.**
   - `OVERLAP`: two openings on one wall overlap by more than 1 mm; touching edges are allowed. Fresh scans can
     already overlap.
   - `HEIGHT`: `sillHeight + height > ceilingHeight`.
   - Both are shown as warnings and never block.
   - A split must produce parts that touch but do not overlap.
6. **Offsets.**
   - On a wall change, centre the opening on the new wall: offset = (wall length − width) / 2, clamped at ≥ 0.
   - On a width change, clamp the offset to `wall.length − width`, so FIT does not fire on routine edits.
   - Keep everything inside the server's mm-rounded wall length (1e-6 tolerance). Test the boundaries and a split
     next to a wall end.

**Split and hints**
7. **Split defaults.**
   - Door width default = `min(0.9, original − 0.3)`.
   - Split is disabled when the original is under 0.6 m, and rejected when either part would be under 0.3 m.
8. **Hint actions use the current state.**
   - Show "Split it" only while some WINDOW in `input.openings` is wider than `hintThresholds.wideWindowMinWidth`,
     and target the widest such window in `input`.
   - Mark low-confidence rows from `meta.openings`. Note in the verification doc that the hint's raw count can be
     higher than the marked rows (dropped openings).

**Plan, guards and ids**
9. **Plan rendering.** Draw `OPENING` with a dashed stroke in `FloorPlanCanvas`, so it differs from a NONE-swing
   door. Keep the configurator unchanged otherwise.
10. **Guards.** The new operations are no-ops while `saving` or once `roomId` is set. Make `setObjectVisible` ignore
    edits while `saving` too, for consistency.
11. **Ids.** The review builds ids from the index (`opening-${i}`). Close the editor sheet on remove, so the
    highlight never points at a shifted id.
12. **Rebase.** `captureFlow.test.tsx` and `capture.tsx` changed in M8-02. Start from the committed M8-02 state.
