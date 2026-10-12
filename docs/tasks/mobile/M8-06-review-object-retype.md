# M8-06 — Retype and hide captured objects on the review screen

Status: open. Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`. Runs after M8-05 (`4c3cc63`).

Read first:
- [M8-05-captured-object-keys.md](M8-05-captured-object-keys.md) and its verification ("M8-06 must" notes);
- [M8-03-taxonomy-constants.md](M8-03-taxonomy-constants.md) for the registry helpers (`retypeCandidates`,
  `searchCaptureKeys`, `captureKeyLabel`, `getCaptureKeyDef`);
- [M8-04-review-opening-corrections.md](M8-04-review-opening-corrections.md) for the review-screen pattern this
  task copies (list → editor sheet, plan highlight, Done/Cancel on a copy).

**Rules:**
- no new dependencies;
- no native changes;
- no API, Prisma or editor change (the API already accepts the fields);
- never start Metro or any server;
- jest only (the existing servers do not serve this worktree);
- `/tmp/keyif-m8-06-*` paths;
- no `.expo` symlink or `.gitignore` edits;
- do not commit.

## Why
RoomPlan names many things `storage` or `table`. Field test 1 had a TV unit, a fridge and a bulkhead all as
"storage". Today the review screen only offers a visibility checkbox per object. Plan item 5 asks for retyping on
the review screen, including structure types (wall stub, column, bulkhead, stairs), and hiding.

## What to build

### 1. Store (`src/capture/store.ts`)
**`retypeObject(index, key)`:**
- Sets `category = key`.
- Keeps `rawCategory`: it marks the record as new.
- Sets `source` to `'ROOMPLAN'` if it was missing.
- Sets `userCorrected: true`.
- Clears `anchor` unless it is in the new key's `allowedAnchors`. It never writes a derived anchor.
- No-op once `roomId` is set or while `saving`. Returns false for a key that is not live (`!isCaptureKey`, or a
  deprecated key), and for opening or surface roles.

**`setObjectVisible` keeps its behaviour.** Hiding stays "visible: false", so the object is still sent and can be
shown again in the editor later.

**`objectEdited: boolean[]`:**
- memory-only, parallel to `input.capturedObjects`, built in `reviewCapture`;
- set by retype and by visibility changes;
- never sent.

**Stale attributes:** once a row is retyped, the UI must not show names derived from `meta.objects[i].attributes`.
`captureCategoryName` already lets the key win when `rawCategory` is present (M8-05). Keep it that way and add a
test.

### 2. Review UI (`capture-review.tsx` + new `src/capture/ObjectCorrections.tsx`)
**The list.** Replace the checkbox list with a "Furniture and fittings" card ("Eşyalar ve sabit elemanlar"), in the
style of `OpeningCorrections`.
- Each row is a button: the name in the app language, size "W × D × H" in the locale format (`formatLength`), and
  badges "edited" ("düzenlendi") and "hidden" ("gizli").
- Sort order: as captured (index order). Do not re-sort; ids are index-based.
- Row label for accessibility: starts with the visible name.

**The editor sheet** (modal; copy the structure of the opening sheet):
- **Title:** the current name, as a header.
- **Visibility:** a "Show in the room" switch or checkbox ("Odada göster").
- **Type picker, three sections:**
  1. **Suggestions:** `retypeCandidates(currentKey)`, the first 8, plus the parent if it is not already listed.
  2. **Building parts** ("Yapı elemanları"): a fixed short list, always shown, in this order:
     `structure.wall`, `structure.half_wall`, `structure.column`, `structure.bulkhead`, `structure.beam`,
     `structure.stairs`, `structure.step` and `utilities.duct_box`. This is the plan's "structure types" crossover:
     an item can become a structure and the reverse.
  3. **Search:** a text field using `searchCaptureKeys(query, locale)`. Show at most 20 results, excluding the
     opening and surface roles.
  - The current key is marked selected (`accessibilityState.selected`). Each option is a 44 pt row.
- **Done** applies the retype and the visibility on a copy; **Cancel** discards both.
- **"Restore scanned type"** ("Taranan türe dön") resets to the key `roomPlanBaseKey(rawCategory, attributes from
  meta)` would give. Show it only when the key differs from that.

**On the plan:**
- Add an optional `highlightObjectId` prop to `FloorPlanCanvas`: copper stroke and a thicker outline. Keep
  existing props working.
- Hidden objects are not drawn today; while the sheet is open on a hidden object, draw its outline dashed so the
  user sees where it is.

**Counts:** `capture.counts` keeps the total object count.

**i18n and accessibility:**
- TR/EN for every new string, TR informal.
- The sheet has `accessibilityViewIsModal`, and its title is a header.
- The search field has a label.
- 44 pt targets and the 1.6× font cap.
- Announce "Type changed to X" through `announceError`'s sibling pattern, or `AccessibilityInfo.announceForAccessibility`.

### 3. Privacy and payload
The save payload keeps the M8-05 per-object allow-list exactly:
`category, rawCategory, width, depth, height, position, rotationY, visible, userCorrected, source` (+ `anchor`
only if it was already present and allowed). `objectEdited` never appears in the body. Extend the existing privacy
test with a retyped and a hidden object.

## Tests (jest)
- **Store:**
  - `retypeObject` sets the fields above;
  - keeps `rawCategory`;
  - clears a disallowed explicit anchor and keeps an allowed one;
  - rejects deprecated, unknown-format, opening and surface keys;
  - is a no-op once `roomId` is set or while `saving`;
  - `objectEdited` is aligned with the objects.
- **Sheet:**
  - each section renders;
  - choosing a building part (`structure.bulkhead` on a `storage` item) and pressing Done changes the payload;
    Cancel does not;
  - search folds Turkish ("kose" finds Köşe koltuk) and never lists openings or surfaces;
  - "Restore scanned type" appears only after a change and works.
- **Names:** after a retype, the row shows the new key's name even when `meta.objects[i].attributes` has
  `storageType: 'shelf'`.
- **Plan:** `highlightObjectId` is passed while editing, and the hidden object is outlined while selected.
- **Hints:** `scanHints` is computed from the captured scan, not re-run on edits. Confirm the current behaviour and
  keep it.
- **Accessibility:** row labels, the modal, the header, selected state.

## Verify
- Mobile: eslint, typecheck, full jest, and `expo export --platform ios|android|web` to `/tmp/keyif-m8-06-export`.
- Build `@keyif/scene-schema` first.

Write `docs/tasks/mobile/M8-06-verification.md` with the owner's phone steps:
1. Scan a room with a TV unit and a bulkhead (or a tall cabinet).
2. Retype the TV unit's "storage" to "TV ünitesi".
3. Retype the bulkhead to "Asma tavan kutusu".
4. Hide one item.
5. Cancel one edit.
6. Save, then check the editor still opens and the walkway warnings change as expected.

## Architect review (must follow; overrides anything above)
1. **One store action for Done.** Add `applyObjectCorrection(index, { category, visible }): boolean`, modelled on
   `applyOpeningCorrection` (`store.ts` ≈ 111–122), with `retypeObject` as an internal helper.
   - `userCorrected` and `objectEdited[index]` are set only when the category or the visibility actually changed.
   - A Done with no change keeps the state reference. Retyping to the current key returns true and changes nothing.
   - The `roomId` / `saving` guards return false.
   - `objectEdited: []` goes into `empty` (`store.ts` ≈ 23), and `reviewCapture` builds it all false.
   - `setObjectVisible` also sets `objectEdited[index]`, and hiding keeps `userCorrected: true`.
   - Add the new action to the guard test in `capturedOpenings.test.ts` ≈ 113–120.
2. **Live keys only.**
   - Accept a key only if `getCaptureKeyDef(k)?.key === k.trim().toLowerCase()`. `isCaptureKey` alone is not
     enough, because it accepts deprecated keys.
   - Its role must not be opening or surface.
   - Store the definition's canonical `key`.
3. **No `unknown` in any picker section.** Filter it out of the suggestions, building parts and search.
   "Restore scanned type" may still lead back to `unknown`.
4. **Search:**
   - filter results by role (no opening, no surface, no `unknown`);
   - an empty query shows no results;
   - at most 20 results.
5. **"Restore scanned type":**
   - the target is `roomPlanBaseKey(object.rawCategory, meta?.objects[index]?.attributes)`;
   - hide the button when `rawCategory` is undefined (a missing meta or a v1 scan means no attributes);
   - compare the target with the **draft** key, and apply it to the draft only (Done commits it).
6. **Stale attributes in the summary.** `flow.ts` ≈ 57–60 saves the summary with the scanned `meta` attributes.
   - Write an object's `attributes` there only when
     `object.category === roomPlanBaseKey(object.rawCategory, attrs)`, i.e. not retyped.
   - Test it.
7. **Existing tests:**
   - Keep `capture-object-${index}` as the testID of the row button, which now opens the sheet.
   - Update `captureFlow.test.tsx` ≈ 412, 690–691 and 1367–1369. The row label starts with the name and keeps the
     `label ?? rawCategory ?? category` fallback.
   - Update `apps/mobile/e2e/web/capture.spec.ts` ≈ 45: open the row, untick visibility, Done.
8. **Sheet testIDs:**
   - `capture-object-modal`, `capture-object-visible`, `capture-object-search`, `capture-object-restore`,
     `capture-object-done` and `capture-object-cancel`;
   - options use `capture-object-option-{suggest|structure|search}-${key}`.
   - Cancel stays enabled while the screen is disabled, and `onRequestClose` means Cancel (as in
     `OpeningCorrections.tsx` ≈ 123).
   - Show the current key as a selected row at the top of the sheet.
9. **Screen state.**
   - Save is disabled while the object sheet is open, as with `selectedOpening` (`capture-review.tsx` ≈ 208).
   - Opening one sheet clears the other's selection.
10. **FloorPlanCanvas:**
    - the filter becomes `o.visible || o.id === highlightObjectId`;
    - a selected hidden object is drawn with `strokeDasharray`, following the saved visibility, not the draft;
    - test it in `capturePlan.test.tsx`, which renders the real canvas.
11. **i18n:**
    - add a new `capture.objects.*` block (title, row, size with the unit, edited, hidden, show, suggestions,
      structures, search label, restore, changed) to `tr.json` and `en.json`;
    - do not reuse `capture.furniture`, which `scan-summary.tsx` ≈ 48 uses;
    - `formatLength` returns no unit, so put "m" in the size string.
12. **Announcement.**
    - Add `announce(message)` next to `announceError` in `src/ui/announceError.ts`. It is native only and uses
      `AccessibilityInfo.announceForAccessibility`.
    - Call it after a Done that changed the category ("Type changed to X").
13. **Smaller items:**
    - row text uses a small local row with `maxFontSizeMultiplier`, not `Checkbox`;
    - the sheet uses `maxHeight: '60%'`, so the plan highlight stays visible;
    - the hints card gets a short line saying hints describe the original scan;
    - the verification doc records the decision to keep index order, with no grouping by kind.
