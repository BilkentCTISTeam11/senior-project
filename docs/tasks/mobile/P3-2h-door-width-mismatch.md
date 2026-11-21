# P3-2h — One door, two widths: reconcile linked openings

Status: spec **rev 2**, 2026-11-01. The architect approved rev 1 with changes; all are applied (§10 overrides §3–§6 where they differ). The owner approved the subtask on 2026-11-01.
Branch: `feature/p3-0-home-model` (HEAD `dc657e02`). All paths are under `apps/mobile/src/` unless stated.

## 1. Problem (field data, home "yeşiltepe zemin", 2026-11-01)
The same doorway was measured twice, once from each room, and the two sides disagree:

| Side | Opening | Width | Home-frame centre |
|---|---|---|---|
| Corridor / Hall 2 | DOOR `20b8891b`, medium confidence | 0.87 m | (0.04, 0.06) |
| Living room (big room) | OPENING `2be0af68`, high confidence | 1.37 m | (0.16, 0.04) |

- The owner confirmed that 0.87 m is the real door.
- From the big room, RoomPlan also took the glazed side panels next to the door, so the opening grew to 1.37 m.
- `captureConnections` (`capture/homeDoors.ts`) linked them as one DOOR connection. It matches by centre distance
  (≤ 0.6 m) and tangential offset (≤ 0.35 m) and never compares widths.
- Result: the shared wall has an 87 cm hole on one side and a 137 cm hole on the other. That is physically
  impossible, and the editor and the plan show both.
- Projected onto the big room's wall, the 0.87 m door lies inside the 1.37 m span. About 0.13 m is left on one side
  and 0.37 m on the other.

## 2. Goal
1. **Detect:** in the home review, each linked pair whose widths differ by more than `WIDTH_MISMATCH = 0.15 m` is
   flagged.
2. **Choose:** the user picks which side is right.
3. **Reconcile:** one click makes both sides describe the same doorway.

The flag never blocks saving, like every other review hint. Capture-time matching does not change.

## 3. Detection (pure, `capture/homeReview.ts`)
`widthMismatches(home, spaceId, draft, placed?) → WidthMismatch[]`
- **Inputs:** the same shapes as `neighbourDoorHints`. `draft` is this room's live draft, so applying an action
  clears the hint at once.
- **Connections:** live connections only (`!stale`), of kind DOOR or OPENING, that involve `spaceId`, with both opening
  ids set and both openings found. This room's opening is looked up in `draft` by id. The other room's opening comes
  from `home`.
- **Placement:** both spaces must be in `placed` when it is given, the same rule as the neighbour hints.
- **Projection:** both openings are taken to the home frame with `spaceToHome`. The other opening's two ends are then
  projected onto this opening's wall line and expressed in this wall's coordinates (`along` from the wall start).
  This gives `otherSpan = { offset, width }` in this room's terms, clamped to [0, wallLength].
- **Threshold:** a mismatch is flagged when `|mine.width − other.width| > WIDTH_MISMATCH`.
- **Result fields:**
  - `connectionId`, `openingId` (mine), `otherRoomName`;
  - `mineWidth`, `otherWidth`;
  - `side: 'wide' | 'narrow'`, meaning which side this room is on;
  - `otherSpan`.
- **Constant:** `WIDTH_MISMATCH` sits next to `DOOR_MATCH` in `capture/homeDoors.ts` and is exported.

**Room row:** `ReviewRoom.widthMismatches: number` is filled in `buildReviewModel` the way `neighbourDoors` is
(saved room on the server, with no draft). The row text:
- TR: "{{count}} kapı iki odadan farklı genişlikte ölçüldü"
- EN: "{{count}} door(s) measured at different widths from the two rooms"

## 4. Actions (`capture/HomeRoomOpenings.tsx`, the room's "Açıklıklar" sheet)
**Card per mismatch.** Each mismatch gets a card placed above the neighbour-door hints:
- testID `home-openings-width-mismatch-<n>`
- TR text: "Bu kapı {{room}} tarafında {{other}} m, burada {{mine}} m ölçüldü. Hangisi doğru?"
- EN text: "This door measured {{other}} m from {{room}} and {{mine}} m here. Which is right?"

**Actions.** They edit only this room's draft. The user then saves with the existing Save button (PATCH with ids and
`baseUpdatedAt`, 409 reload). The other room is never written from here.

- **This room is the wide side:**
  1. **"Dar olan doğru, yanları cam" / "Narrow is right, glass on the sides"** (first, recommended):
     - The linked opening keeps its id (so the connection stays live), with `offset/width = otherSpan` and the other
       side's `type` (DOOR or OPENING; both keep the link, see `breaksConnection`). The kind is cleared, so the row
       asks for a kind again.
     - The two remainders of the old span, `[old.offset, otherSpan.offset]` and
       `[otherSpan.end, old.end]`, each become a new opening only when they are ≥ 0.30 m wide (the opening minimum in
       `rooms/configurator.ts`):
       - type WINDOW, kind FIXED_GLAZING;
       - sillHeight 0;
       - height = the old opening's height;
       - no id.
     - A remainder under 0.30 m becomes wall. The card's status line says so (TR: "{{cm}} cm'lik parça duvar
       sayıldı", EN: "The {{cm}} cm piece was treated as wall").
     - In the field case the result is a DOOR of 0.87 m, plus FIXED_GLAZING of 0.37 m, plus 0.13 m of wall.
  2. **"Dar olan doğru, yanları duvar" / "Narrow is right, wall on the sides":** the same, but no glazing is added.
  3. **Wide side right:** no action here. The card says "Genişi doğruysa {{room}} odasını aç ve orada genişlet" /
     "If the wide one is right, open {{room}} and widen it there".
- **This room is the narrow side:**
  1. **"Geniş olan doğru" / "The wide one is right":** the linked opening keeps id and type, with
     `offset/width = otherSpan`.
  2. **Narrow side right:** the card says "Dar olan doğruysa {{room}} odasını aç ve orada daralt" /
     "If the narrow one is right, open {{room}} and narrow it there".

**Validation.** It runs through the existing `issues` / `blocking` path (wall fit, overlap with other openings and
structures, `MAX_OPENINGS`). If the result does not fit, Save stays blocked with the existing reason text and the
user adjusts in the editor. The action is applied anyway, so the user can see why.

**Locking.** While the sheet is locked (`disabled || saving`), while an opening is selected, or while adding, the
action buttons are disabled, as the neighbour-door add button is.

**Announcements.** Each action sets `status` (announced), for example TR "Kapı 0,87 m yapıldı, 1 sabit cam eklendi",
EN "Door set to 0.87 m, 1 fixed glazing added".

## 5. Pure helpers (`capture/openingEdits.ts`)
- `reconcileToSpan(...)`: superseded by §10 R1–R6.
  - The opening at `index` keeps its id. It takes the span, and `type` if given; its kind is dropped when the type
    changes.
  - It appends the glazing remainders as described in §4.
  - It is pure and has no rounding beyond millimetres.
- Spans are rounded to millimetres before the 0.30 m comparison. The usual `1e-9` slack applies.

## 6. Tests
- **`homeReview.test.ts`:**
  - the field fixture numbers from §1 (rotations −37° and −36°, both placements) give one mismatch on each side, with
    `side` correct and `otherSpan` within 1 cm of the projected door;
  - a 0.10 m difference gives none;
  - a stale connection gives none;
  - an unplaced space gives none;
  - a draft edit clears the mismatch.
- **`openingEdits.test.ts`:**
  - `reconcileToSpan`: two remainders above 0.30 m;
  - one remainder above and one below 0.30 m (the field case);
  - none (exact span);
  - a span reaching the wall end;
  - the id is kept and the kind is cleared on a type change.
- **Component test (`homeOpenings` test file):**
  - the card renders;
  - each action changes the draft as specified;
  - Save sends a PATCH with the kept id, the new glazing without an id, and no kind on the changed type;
  - the buttons are disabled when the sheet is locked;
  - the card disappears after the action.
- **`buildReviewModel`:** the `widthMismatches` count appears on the row.

## 7. Phone test (E9, added to the test artifact)
1. Open "yeşiltepe zemin" → Living room → Açıklıklar. The card should show 0.87 / 1.37 m.
2. Tap "Dar olan doğru, yanları cam", then Save. Expected: a door of about 0.87 m, a fixed glazing of about 0.37 m,
   and the status line naming the wall piece.
3. Open Corridor / Hall 2: the card is gone there too, because the pair now matches.
4. Check the web editor: both rooms show the same doorway.

## 8. Out of scope
- Changing capture-time matching (`captureConnections`).
- Writing both rooms in one request.
- Interior-wall openings (P3-2g-f).
- A "keep as is" dismissal that persists. The hint stays until the widths agree. It never blocks.

## 9. Open question
**Q1 (owner):**
- Do the glazed sides of this door start at the floor, or above a solid panel?
- The default here is sill 0 and the door's height. If panels are usual, the default becomes sill 0.9 like the porch
  (P3-1 §3f).
- Either way, the user can still edit it in the editor.

## 10. Rev 2 changes (architect review of rev 1)
These override §3–§6 where they differ.

- **R1 Type.** A linked door never becomes OPENING.
  - The reconciled opening's type becomes DOOR when the other side is a DOOR; otherwise it stays unchanged.
  - `breaksConnection('DOOR','OPENING')` is true, and a pair needs at least one DOOR (`homeDoors.ts:72`).
- **R2 Kind.** The kind is set explicitly, never cleared:
  - the other side's effective kind when it fits the result type;
  - otherwise the type's default (DOOR → DOOR).

  The reconciled door therefore needs no review: no ADJACENT reason, no "to check" row. `captureConfidence` stays as
  stored (API keep-by-id).
- **R3 Clamp.** On the wide side, `otherSpan` is first shifted to lie inside `[old.offset, old.offset + old.width]`.
  It is narrower, so it fits.
  - The projection carries placement error, up to the 0.35 m tangential tolerance.
  - The status line adds: TR "Kapının yerini düzenleyicide kaydırabilirsin", EN "You can move the door in the editor".
- **R4 Projection guard.**
  - Both ends of the other opening are projected, and min/max are used, because the other wall runs anti-parallel.
  - `along` is measured from this room's wall start in the home frame (`spaceToHome`), as in `neighbourDoorHints`.
  - No mismatch is returned when this draft opening's wall is not parallel to the other wall
    (|cos| ≤ `DOOR_MATCH.parallel`), or when the wall lines are more than `DOOR_MATCH.centre` apart.
  - The door edges are rounded to millimetres first, and the remainders are built from the rounded edges, so the
    parts tile exactly.
- **R5 Blocking.** The existing convention applies (`partsBlocked` in `HomeRoomOpenings.tsx`).
  - An action whose result is blocking (FIT, OVERLAP, COUNT) is refused, and a status line names the reason.
  - Exception: when only COUNT fails (`draft.length + glazing > MAX_OPENINGS`), the "wall on the sides" variant is
    applied instead, and the status line says so.
  - "Applied anyway" is dropped.
- **R6 Height and sill.** The reconciled opening is built through `editedOpening`, so the sill and swing resets match
  the editor. Its height is taken from the other side, with sill 0 for a DOOR.
  - The glazing keeps the old opening's height, with sill `GLAZING_SIDE_SILL = 0`, a single constant pending Q1.
- **R7 Tests (added to §6):**
  - `captureConnections` on the reconciled pair (server-shaped spaces) still links the same ids and never pairs the
    glazing;
  - a DOOR-wide / OPENING-narrow pair keeps DOOR;
  - after the action, `openingReviewReasons` gives no reason for the reconciled door;
  - the clamp case (projection sticking out of the old span);
  - the wall-change guard (draft opening moved to a non-parallel wall → no mismatch);
  - COUNT fallback and FIT/OVERLAP refusal.
- **R8.** The row text uses i18next `_one` / `_other` keys in TR and EN.
- **Note.** The capture re-check fingerprint compares geometry, so this edit changes the re-check result like any
  other review edit. Not new.
- **Noted gap, out of scope.** `splitCapturedOpening` gives the original id to the remainder, not to the door, so
  splitting a linked OPENING keeps the link on the passage part. Logged for a follow-up.
