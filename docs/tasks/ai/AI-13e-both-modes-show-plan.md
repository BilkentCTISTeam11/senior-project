# AI-13e: both modes show the room (mobile)

Follow-up to AI-13d (d0a09a8a). Owner decision 2026-11-03 (verbatim):

> "serbest çizim tarafında eğer ben describe ai ile odayı yaratmışsam hem serbest çizim tarafında hem de rectangular
> form tarafında ikisinin de karakteristik özelliklerine göre planı görmek isterim. Boş olmasın tabii ki. Sadece oda
> yoksa boş olmalı."

Meaning: whenever there is a room (an AI draft of either shape, or a plan the user made), both modes show it in their
own form. Freeform is empty only when there is no room at all.

Scope: `apps/mobile/src/app/rooms/configurator.tsx`, `apps/mobile/src/rooms/configurator.ts`, mobile locales, their
tests and `apps/mobile/e2e/web/configurator.spec.ts`. No API, schema, scene-engine or canvas change.

## Current state (read from the code, after AI-13d)

- Quick → Freeform carries the quick rectangle (`quickAsFreeform`) only when `quickTouched` (a RECT draft or a quick
  edit), the quick size is 1–30 m and freeform is empty or still the last carried plan (`canCarryOver`). The plain
  "Build room" default (4.2 × 3.6 m, one door `quick-door`) therefore opens Freeform as an empty grid.
- Freeform → Quick never changes quick; after a POLYGON draft quick keeps the 4.2 × 3.6 default (or an earlier RECT
  draft).
- A new draft only drops the other mode's plan in one case: a RECT draft drops a carry-able freeform plan.
- The AI card asks before overwriting when `[mode, name, width, depth, ceiling, quickOpenings, freeformSignature]`
  differs from the signature of the last fill.
- Clear in freeform returns the canvas to the plain grid (`FloorPlanCanvas`: an empty plan always resets the view), so
  drawing after Clear behaves like a fresh grid.

## Definitions

- **Quick has a room** when width and depth parse and are within 1–30 m (`dimensionsInRange`, the Save rule). Quick
  always holds some values; an empty or out-of-range field is "no room".
- **Freeform has a room** when the plan is closed and `validatePolygon` reports no issue.
- **Freeform is not the user's work** (`canCarryOver`, unchanged): empty, or still exactly the last carried plan.
- **Quick is not the user's work**: `quickTouched === false`. `quickTouched` becomes true on any quick edit
  (width/depth/opening) and on a RECT draft (AI-13d); it becomes false again when quick is (re)derived from freeform.
- **Fresh form**: nothing was edited since the last fill (`signature === filledSignature`). The mode is removed from
  the signature (see decision 5).

## Behaviour

1. **Quick → Freeform (changed).** On switching to Freeform, when freeform is not the user's work:
   - quick has a room → freeform becomes the quick rectangle (AI-13d `quickAsFreeform`, identity opening mapping),
     whatever `quickTouched` is. The `quickTouched` narrowing is dropped.
   - quick has no room → freeform becomes empty (a stale carried plan is cleared; an empty one stays empty).
   A user drawing or a POLYGON draft in freeform is never replaced (AI-13d).
   *Plain Build room:* Freeform now shows the closed 4.2 × 3.6 m rectangle with the default door, fitted
   (`closedHint`, Save enabled). Clear gives the empty grid ("Tap to add corners") for drawing from scratch.
2. **Freeform → Quick (new).** On switching to Quick, when freeform has a room, freeform is not the carried copy of
   quick (`!canCarryOver`), and quick is not the user's work, quick becomes the polygon's characteristic rectangle
   (`freeformAsQuick`, below): width/depth fields filled (`formatLength`), quick openings replaced by the mapped ones,
   `quickTouched = false`, `derived = { dropped }` remembered. If the rectangle would be outside 1–30 m quick is left
   as it is. Freeform is not modified.
3. **Note in quick.** While quick shows a derived rectangle (`derived` set and `!quickTouched`), a short note under the
   size fields says it is the outer size of the Freeform plan, that Freeform keeps the exact shape, and that Save
   saves the mode on screen. If openings could not be placed, a second sentence gives the count
   (`configurator.derivedNote`, `configurator.derivedDropped_one/_other`, tr + en).
4. **Conflict: quick edited after a derivation, then Freeform.** Freeform holds a polygon (user drawing or POLYGON
   draft), so it is the user's work and is kept; the quick edit is not pushed into it. Rationale: a drawing (or the
   exact AI polygon) is more information than a rectangle and cannot be rebuilt from it; the two modes can now
   differ, but Save saves exactly the plan on screen; Clear + switching back carries the rectangle if wanted. No
   dialog (one more tap on every switch for a rare case). The derived rectangle keeps being re-derived on every switch
   to Quick as long as quick is not edited, so freeform edits flow to quick.
5. **Drafts.** A draft fills its own mode as before. The other mode:
   - RECT draft: freeform is dropped (and so re-carried on the next switch) when it is not the user's work **or the
     form is fresh** (an unedited earlier POLYGON draft is not the user's work; it is the previous answer).
   - POLYGON draft: quick becomes the derived rectangle when quick is not the user's work **or the form is fresh**
     (an unedited earlier RECT draft is replaced). Otherwise quick keeps the user's edits.
   The mode is removed from the AI card's form signature: switching modes is not an edit (both modes now show the
   same room), so it neither triggers the overwrite question nor makes the form "not fresh". The overwrite question
   still appears for any real edit in either mode.
6. **Structures.** AI-13d rules unchanged. A derived rectangle only exists when the draft structures are a POLYGON
   draft's (or there are none): `currentStructures` already hides `base.mode === 'freeform'` structures in quick, and
   the card shows the existing hidden-count message ("…only saved in “Freeform” mode…"). Invariant: a RECT draft sets
   `quickTouched`, so quick is never derived while a quick draft's structures are current.
7. **Save.** Unchanged: the mode on screen decides `mode` (`/rooms/rect` with width/depth, or `/rooms/polygon` with the
   freeform points). Freeform state is never written by a derivation, so a POLYGON draft saved from Freeform sends
   the identical payload whether or not the user visited Quick (test compares the whole payload).

## `freeformAsQuick(points, openings)` (pure, `configurator.ts`)

- Returns `null` for fewer than 3 points. Bounding box: `minX, minZ, maxX, maxZ`; `width = round2(maxX - minX)`,
  `depth = round2(maxZ - minZ)` (the fields show two decimals, so the opening mapping uses the same rounded size).
  Returns `null` when `!dimensionsInRange(width, depth)`.
- Why the axis-aligned box and not the minimum-area rectangle: AI POLYGON drafts and grid drawings are axis-aligned
  (L/T/U rooms); for them the box is exact on every outer wall. A rotated plan gets a larger box, which the note
  calls an approximation; the minimum-area rectangle would also need the openings rotated and adds code for a rare
  case.
- Openings: for polygon wall `w` (direction `dir`, skipped when its length is 0), pick the rectangle wall `k` whose
  direction (`[1,0]`, `[0,1]`, `[-1,0]`, `[0,-1]`, i.e. walls 0–3 of `rectangle`) has the largest dot product with
  `dir` (first wins on a tie). Both polygons are counter-clockwise, so the same direction means the same outward
  side and the hinge side is preserved: swing unchanged. The opening centre `start + dir·(offset + width/2)` is moved
  by `-(minX, minZ)` and projected on wall `k`; `offset = clamp(round_mm(along - width/2), 0, floor_mm(length_k -
  width))` (the upper bound is floored so `offset + width` never passes the wall end). An opening wider than wall `k`,
  or overlapping an opening already kept on wall `k` (scene-engine `openingsOverlap`, the API's own 1e-6 test), is
  dropped (`dropped` counts them; the API rejects overlaps on `/rooms/rect`). An opening on an inner wall of an L/T
  plan moves to the outer box side facing the same way, where the real plan has no wall; the note says the rectangle
  is an approximation. Ids, type, height, sill and swing are
  kept, so AI openings stay AI openings.

## Implementation

- `configurator.ts`: `dimensionsInRange` moves here (exported, reused by the screen); `freeformAsQuick`.
- `configurator.tsx`: `derived` state (`{ dropped: number } | null`); `switchMode` handles both directions;
  `deriveQuick(points, openings)` sets width/depth/openings/`quickTouched=false`/`derived`; `applyDraft` uses `fresh`;
  form signature without mode; note under the size fields (`testID="configurator-derived-note"`). Any quick edit
  sets `quickTouched` (existing) which hides the note; `derived` is cleared by a RECT draft.
- Locales: `configurator.derivedNote`, `configurator.derivedDropped_one/_other` (tr, en).
- Web e2e (`apps/mobile/e2e/web/configurator.spec.ts`): the two freeform tests press Clear after the Freeform chip
  (the default rectangle now carries). Not run here: the e2e needs the M7/M8-owned servers on 8081; unit and screen
  tests cover the change.

## Tests

- Unit (`configurator.test.ts`): `freeformAsQuick` on a rectangle (identity), an L shape (box size, openings on the
  matching side with offsets, swing kept), a shifted polygon (min corner moved to the origin), an opening too wide
  for its side and two openings that overlap after projection (dropped count), a too-small polygon (`null`), a
  diagonal wall (deterministic side).
- Screen (`configuratorScreen.test.tsx`): plain Build room → Freeform shows the default rectangle and door, Clear gives
  the empty grid; invalid quick width clears a carried freeform plan; POLYGON draft → Quick shows the box size,
  mapped openings and the note; dropped openings counted in the note; freeform edits re-derive quick; a quick edit
  hides the note and survives a round trip while the freeform polygon is kept; POLYGON draft saved from Freeform after
  visiting Quick sends the identical payload; POLYGON draft with a column → Quick shows the hidden message and saves
  `structures: []`; Quick save after a derivation sends the derived width/depth/openings; RECT draft then POLYGON
  draft (fresh) → quick derived from the polygon; RECT then a user quick edit then POLYGON draft → quick kept; mode
  switching alone does not trigger the overwrite question. Existing tests that drew on the empty default grid press
  Clear first.

## Rev 2 (after architect review)

Architect verdict: approve with required changes. It confirmed that carry and derivation cannot loop (a derivation
needs `!canCarryOver`, a carry needs `canCarryOver`), that `freeformAsQuick` keeps the hinge side for counter-clockwise
plans and yields openings `/rooms/rect` accepts, and the save byte-identity. Adopted (these replace the matching parts
of Behaviour 2, 3 and 5 above):

1. **A draft always fills both modes.** The overwrite question (`AiRoomDraftCard`, asked whenever the form changed)
   is the guard, so after it the other mode follows the new room too: a RECT draft always drops freeform (the
   rectangle carries on the next switch), a POLYGON draft always derives quick (quick is kept only when the polygon
   has no rectangle in 1–30 m). The "fresh form" rule is removed.
2. **Quick unchanged since the last carry is not the user's work.** Quick is re-derived on a switch when
   `!quickTouched` **or** quick still equals the plan last carried into freeform (`quickAsFreeform(width, depth,
   quickOpenings)` equals `carried`). So RECT draft (or quick edit) → Freeform → wall resize → Quick shows the edited
   plan's rectangle. Structures on this path: the RECT draft's structures (`base.mode === 'quick'`) are re-anchored
   onto the derived box by `currentStructures` and re-validated (kept or counted as dropped); a POLYGON draft's
   structures stay hidden in quick with the existing message. Decision 6's invariant is restated accordingly.
   A quick edit made after the last carry is never replaced on a switch (conflict rule, Behaviour 4, unchanged).
3. **No stale note.** `derived` is cleared whenever a switch to Quick does not derive (freeform open/empty/invalid, or
   quick is the user's) and when a POLYGON draft has no rectangle; a RECT draft clears it as before.
4. **Spec text matches the code**: overlap uses `openingsOverlap` (1e-6, as the API), the offset's upper clamp is
   floored to millimetres, and inner-wall openings are documented (section above).
5. **Mode switch is not an edit, stated.** The mode is not in the form signature. This works because applyDraft's
   `filledSignature` holds exactly the quick values a later `deriveQuick` produces (same `formatLength` locale, same
   opening key order from `{ ...opening, wallIndex, offset }`), so POLYGON draft → Quick → Freeform → Quick → new draft
   asks nothing; tested in Turkish (comma decimals).

Not adopted (optional): one `source` field replacing `quickTouched`/`carried`/`derived` (larger refactor of AI-13d
state); an "approx." wording only for rotated plans (the note is short and always true for the bounding box).

Tests added for every item: confirmed POLYGON draft replaces quick edits, confirmed RECT draft replaces a hand drawing,
freeform edit after a carried RECT draft reaches quick with the column re-anchored and saved, quick edit after a carry
kept, note cleared after Undo opens the polygon, Undo on the carried default keeps the open plan, Turkish round trip
without the overwrite question, millimetre overlap dropped, clamp never overhangs, inner L wall, out-of-range box.

## Code review

Independent Code Reviewer: no high findings. Fixed:

- **Medium: Clear/Undo cut the link to the last carry.** `quickInFreeform` compared quick with `carried`, which Clear and
  Undo-to-empty reset, so RECT draft → Freeform → Clear → draw → Quick kept the old 5 × 4. A separate `carriedQuick`
  snapshot (the quick plan at the last carry, reset only by a draft) now decides; `carried` keeps its AI-13d role
  (carry-over and structure lineage). Consequence, accepted: a RECT draft's column is re-anchored onto the derived
  box in quick (quick-draft structures belong to quick) while it stays hidden on the redrawn freeform plan (AI-13d).
  Screen test added.
- **Low: freeform edited back to exactly the carried plan** left a derived quick stale; quick is now re-derived when it
  is currently derived and freeform equals the carried plan (identity map, no loop). Screen test added.
- **Low: tests.** A non-round box test (4.236 → 4.24, 4.234 → 4.23, far-end opening still valid); the "re-derive" screen
  test now uses an edit that changes the box (depth 5.70 → 7.00) and `parseLength`; the identical-payload test also
  asserts the opening ids and polygon.
- **Nit: note wording** now quotes the chip and button labels (“Serbest çizim”, “Odayı kaydet” / “Freeform”,
  “Save room”).
- Not changed: a carry made before an over-precise field ("4.255") is blurred and reformatted can make quick look
  edited (pre-existing AI-13d behaviour; the only effect is that quick is not re-derived). Openings skipped for an
  unknown wall are counted as "did not fit" (acceptable).

## Validation (2026-11-03)

- `pnpm --config.verify-deps-before-run=false --filter @keyif/mobile test`: Test Suites 84 passed / 84; Tests 1279
  passed, 1 todo, 1280 total.
- `pnpm --config.verify-deps-before-run=false --filter @keyif/mobile typecheck` (`tsc --noEmit`): no errors.
- Targeted: configurator + configuratorScreen + i18n suites 93/93.
- Web e2e (`apps/mobile/e2e/web/configurator.spec.ts`) updated (Clear after the Freeform chip) but **not run**: it needs
  the web stack on 8081, which this window does not own. Pending.

Manual phone check (Metro hot-reloads the running stack):

1. Oda oluştur (plain, no edits) → Serbest çizim: closed 4,20 × 3,60 plan with the door, fitted; Save enabled.
   Temizle → empty grid with "Köşe eklemek için dokun".
2. Temizle, draw an L room → Dikdörtgen: width/depth are the L's outer size, the note under the fields is shown,
   doors/windows sit on the matching sides. Back to Serbest çizim: the L is unchanged.
3. Yazarak oluştur → an L/T description (POLYGON draft) → Dikdörtgen: outer size, note, openings; a column from the
   draft shows the "only saved in Serbest çizim" message. Save from Serbest çizim: the room is the exact polygon.
4. Yazarak oluştur → "5x4 salon" (RECT) → Serbest çizim: the 5 × 4 rectangle (AI-13d) → change a wall length →
   Dikdörtgen: the new outer size with the note.
5. In Dikdörtgen after step 2/3, change the width → note disappears → Serbest çizim: the drawing is kept → Dikdörtgen:
   your width is kept.
6. Switch modes a few times without editing, then send a new description: no "overwrite?" question; both modes show
   the new room.
7. Width "0,5" in Dikdörtgen → Serbest çizim: empty grid (no room).
