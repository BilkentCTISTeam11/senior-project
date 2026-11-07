# AI-13d: freeform shows the current quick plan (mobile)

ClickUp: z8tj1huez2. Owner phone test 2026-11-03 ("Yazarak oluştur", rectangular AI draft, then Freeform):
"Serbest geçişte de yapılmış planın freeform hali görünmeli." Today Freeform opens an empty grid ("Tap to add
corners", "Polygon must be closed").

Scope: `apps/mobile/src/app/rooms/configurator.tsx`, `apps/mobile/src/rooms/configurator.ts`,
`apps/mobile/src/rooms/aiDraft.ts` and their tests. No API, schema or canvas change.

## Current state (read from the code)

- Quick and freeform keep separate state: `widthText/depthText/quickOpenings` vs `freeform.points/closed` and
  `freeOpenings`. The mode chip only calls `setMode`.
- Quick polygon is `rectangle(w, d) = [[0,0],[w,0],[w,d],[0,d]]`. `signedArea` = w·d > 0, so it is already
  counter-clockwise in the scene-engine convention (the one `aiDraft.ts`/`addCorner` enforce). Wall i of the
  rectangle is edge points[i] → points[i+1] in both modes (`wallsOf` is mode-agnostic), and an opening's `offset` is
  measured from that edge's start. So the identity mapping keeps every quick opening on the same physical wall at
  the same place with the same hinge side; no reindexing, offset flip or swing mirror is needed.
- The canvas remounts on mode switch (key `${mode}-${draftSerial}`) and a closed freeform plan mounts in the AI-13c
  `'fit'` view, so a carried-over plan is centred with no canvas change.
- Draft structures (`DraftStructures`) apply only when `base.mode === mode` (`currentStructures`); a quick draft's
  columns are therefore "hidden" in freeform today. Their base polygon is the draft rectangle.

## Behaviour

1. **Quick → Freeform carry-over.** On pressing the Freeform chip while in quick mode, the freeform state is replaced
   by `{ points: rectangle(width, depth), closed: true }` and `freeOpenings` = a copy of `quickOpenings` (same ids,
   so AI openings stay AI openings for `openingsAfterResize`) **only when**
   - the quick width and depth parse and are within 1–30 m (the same `dimensionsValid` range; an invalid field would
     otherwise carry the preview's 1 m fallback), and
   - freeform is "untouched": no points at all, **or** it still equals the last carried-over plan exactly (points,
     closed and openings deep-equal the snapshot taken at the last carry-over).
   Otherwise the user's own freeform drawing (or a POLYGON draft) is kept untouched.
   The carry-over also resets the freeform selection/tool/length field and server edge/opening highlights. It does
   not mark the form dirty by itself (nothing the user typed is lost on leave).
2. **Applies to every entry, not only AI drafts.** The plain "Build room" default (4.2 × 3.6 m with a door) also
   carries over; to draw from scratch the user presses Clear (one tap; the button is already there). Rationale: one
   rule, and Freeform always shows what Save would otherwise produce. Existing tests and the web e2e that draw on an
   empty freeform grid add a Clear press.
3. **Freeform → Quick unchanged.** Quick keeps its own width/depth/openings; no rectangle is inferred from a polygon.
   Going back to Freeform afterwards re-carries the (possibly edited) quick plan only if freeform is still untouched.
4. **Structures.** A carried-over freeform plan inherits the quick draft's structures: `currentStructures` treats
   `base.mode === 'quick'` as applicable in freeform while the freeform plan descends from a carry-over (the snapshot
   is set). The existing reanchor/validate path then follows wall-length edits like it does for POLYGON drafts. The
   lineage ends on Clear and on applying a new draft. Undo opens the polygon, which hides structures until it is
   closed again (existing behaviour for drafts).
5. **Save** in freeform sends `mode: 'freeform'`, the carried polygon, openings and the current structures through the
   existing polygon path.

## Implementation

- `configurator.ts`: `quickAsFreeform(width, depth, openings)` → `{ points, closed: true, openings }` (pure; copies
  openings) and `canCarryOver(freeform, freeOpenings, snapshot)` (pure).
- `aiDraft.ts`: `currentStructures(base, mode, polygon, openings, carriedFromQuick = false)`; applies when
  `base.mode === mode || (carriedFromQuick && mode === 'freeform' && base.mode === 'quick')`.
- `configurator.tsx`: `carried` state (the snapshot or null), `switchMode(next)` replacing the inline chip handler;
  Clear and `applyDraft` reset `carried`. The AI card's `structuresMode` stays the draft's mode.

## Tests

- Unit (`configurator.test.ts`, `aiDraft.test.ts`): rectangle orientation (signedArea > 0), openings identical with
  same wall/offset/swing, `canCarryOver` cases (empty, equal snapshot, edited points, edited openings, open polygon),
  `currentStructures` with and without lineage.
- Screen (`configuratorScreen.test.tsx`): RECT draft → Freeform shows closed rectangle, same openings, column kept and
  saved with `mode: 'freeform'`; user drawing kept after quick edits; untouched carry re-carries new width; invalid
  width does not carry; Clear ends lineage (structures hidden); default Build room carries the default door.
- Canvas fit is unchanged and covered by `floorPlanCamera.test.tsx` (closed freeform mounts fitted).

## Rev 2 (after architect review)

Architect verdict: approve with required changes. It confirmed the identity mapping (CCW rectangle, same wall
index/offset/swing, origin-anchored so the API min-shift is a no-op), the fit-on-remount path and the "untouched" rule
edge cases (open/partial drawing kept, undo to zero re-carries, undo on a carried plan stops matching the snapshot,
POLYGON draft → quick → freeform kept). Adopted:

1. **Second RECT draft.** `applyDraft` for a quick draft drops a freeform plan that is still carry-able (empty or the
   unchanged carried plan), so the next Freeform switch carries the new rectangle and its structures.
2. **No spurious "overwrite?" prompt.** The AI card's form signature replaces the freeform fields with `null` while
   freeform is empty or the unchanged carried plan (`canCarryOver`), in both the live and the filled signature. Mode
   itself stays in the signature (pre-existing behaviour, unchanged).
3. **Decision 2 narrowed (replaces Behaviour 2).** Carry-over only happens when quick holds the user's work: a quick
   draft was applied or width/depth/openings were edited in quick mode (`quickTouched`). The untouched plain
   "Build room" default keeps today's empty drawing grid and "Tap to add corners" hint; existing tests and the web e2e
   stay unchanged. Owner's case (AI draft) and any user-built rectangle are covered.
4. **Inherited opening rule, stated.** On a freeform wall-length Apply, `openingsAfterResize` keeps AI openings that
   still fit and drops every other opening (`quick-door`, `opening-N`). That rule predates AI-13d; carried plans make
   it more visible.
5. **Lineage vs Clear.** Clear ends the carried-plan lineage (a quick draft's structures are hidden on a redrawn
   freeform room). A POLYGON draft's structures are not reset by Clear (pre-existing; they re-apply via reanchor on a
   redrawn closed polygon). Documented, not changed.

Tests added for 1–3, undo-to-empty re-carry, quick width/depth edits re-carried, invalid width and depth, the resize
rule with the reanchored column in the save payload, and `canCarryOver` with `closed: false`.

## Code review

Independent Code Reviewer: no high findings. Fixed:

- **Medium: Undo to empty kept the lineage.** A hand-drawn room after undoing every corner silently got the quick
  draft's structures. Undo now ends the lineage when it removes the last point (same as Clear). A screen test
  (RECT draft → Freeform → undo ×5 → redraw → structures hidden, `structures: []` saved) fails without the fix.
- **Low: test name.** "moves the column" renamed to "keeps the column": the min corner is unchanged, so the column
  keeps its place.
- **Low: POLYGON draft structures on a carried rectangle** (POLYGON draft → Clear → edit quick → Freeform). Now
  excluded: with a carried plan only a quick draft's structures apply (`currentStructures` unit test).
- **Low: quickTouched through opening edits** now has a screen test (edit the default door width → Freeform carries).
- Accepted as is: invalid quick openings carry over and show the same errors in freeform as quick Save would.

## Validation (2026-11-03)

- `pnpm --config.verify-deps-before-run=false --filter @keyif/mobile test`: Test Suites 84 passed / 84; Tests 1252
  passed, 1 todo, 1253 total.
- `pnpm --config.verify-deps-before-run=false --filter @keyif/mobile typecheck` (`tsc --noEmit`): no errors.
- Targeted: configuratorScreen + configurator + aiDraft suites 68/68. Web e2e unchanged (plain Build room keeps the
  empty grid) and not run here.

Manual phone check (Metro hot-reloads the running stack):

1. Yazarak oluştur → rectangular draft (e.g. "5x4 salon, güneyde iki pencere") → Serbest: closed 5 × 4 plan,
   centred and fitted, both windows on the same wall at the same place, no "Polygon must be closed", Save enabled.
2. If the draft had a column: it shows on the freeform plan, the card does not say it is hidden, and Save keeps it.
3. Hızlı → change width → Serbest: the rectangle follows the new width (plan untouched in freeform so far).
4. In Serbest, tap a wall, change its length, Apply → Hızlı → change width → Serbest: your edited shape stays.
5. Hızlı ↔ Serbest without edits, then send a new description: no "overwrite?" question; the new rectangle shows in
   Serbest.
6. Plain "Oda oluştur" (no edits) → Serbest: empty grid with "Tap to add corners" as before; after changing width,
   Serbest shows the rectangle and Temizle gives the empty grid.
