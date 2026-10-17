# M8-12b — Retype a scanned item from the editor (room level)

Status: open (architect-reviewed; owner decisions 2026-10-17). Branch `feature/mobile-m8`, worktree
`~/projects/keyif-mobile-m8`.

**Read first:** [M8-12-captured-edits.md](M8-12-captured-edits.md) (owner rule 5: type corrections that state the
room's truth stay in the **room** document; §5 split retype out as M8-12b), [M8-06-review-object-retype.md](M8-06-review-object-retype.md)
(the review-screen retype rules this mirrors), [M8-20-capture-categories.md](M8-20-capture-categories.md), and
[M8-13-proxy-templates.md](M8-13-proxy-templates.md).

**Rules:** no new dependencies; API e2e only through a guarded `/tmp/keyif-m8-12b-e2e.cjs` (keyif_mobile_e2e + Redis db
5 + isolated bucket); never the dev DB or the shared bucket; no seed; no install; no shared harness/CI change; no
servers; no browser e2e; `/tmp/keyif-m8-12b-*`; do not edit `M8-qa-status.md`; do not commit. No migration (JSON).

## Today (verified)
- The editor toolbar shows a scan's type read-only (M8-12). `capturedPermissions(object)` (web `capturedEdits.ts`)
  derives what may be edited from the role and anchor; it lives only in the web app.
- `PATCH /rooms/:id` (`UpdateRoomDto`) cannot change captured objects; `update()` keeps `current.capturedObjects`.
- The mobile review screen retypes before save (M8-06: live keys only, no opening/surface roles, canonical key,
  `userCorrected: true`, anchor cleared if no longer allowed, `rawCategory` kept).
- Designs reference scans by id in `capturedEdits`; `effectiveCapturedObjects` applies moves and replacements without
  checking the role.

## Design
### 1. API
`PATCH /api/v1/rooms/:id/captured-objects/:objectId` with `{ category }` (owner only, like room PATCH; the M6 vendor
and admin read-only editors cannot call it):
- the key must be a live canonical registry key (`getCaptureKeyDef(k)?.key === k`), not an opening or surface role,
  not `unknown`;
- sets `category`, `userCorrected: true`; keeps `rawCategory`, `source`, size and pose; clears `anchor` when the new
  key does not allow it; `colorHex` kept;
- 404 for an unknown object id; no-op (200, same document) when the key is unchanged;
- returns the room view; no design is rewritten.

### 2. Permissions move to the engine
Move `capturedPermissions` into `@keyif/scene-engine` (pure, shared by web and server). `effectiveCapturedObjects`
applies `move` only when `permissions.move`, and `replacedByItemId` only when `permissions.replace`; hide and colour
always apply. So a scan retyped to a structure role in one design's editor stops being moved/replaced in every design,
without rewriting their documents (their edits are kept and would apply again if the type is changed back).

### 3. Editor
- The toolbar's type label becomes a button "Change type" ("Türü değiştir"), only for the room owner in an editable
  editor, and not for opening/surface roles.
- A type sheet like M8-06: suggestions (`retypeCandidates`), a fixed "Building parts" list, Turkish-folded search
  (`searchCaptureKeys`), current key selected, no `unknown`.
- Confirming shows a short notice "This changes the room for all its designs." ("Bu, odanın tüm tasarımlarını
  değiştirir.") with Cancel/Change. On success the store calls `setRoom(updatedRoom)` (re-validates, re-picks the
  proxy); the change is **not** part of the design undo stack (it is a room change). Errors show the existing toast.
- If the new role no longer allows move/replace, the toolbar updates its buttons at once.

### 4. Not in scope
Converting a scan into a room structure from the editor (M8-10 does it at capture); editing size; mobile changes.

## Tests
- API e2e: owner retype round-trips; anchor cleared when disallowed; aliases/deprecated/unknown/opening/surface keys →
  400; other user → 404; unknown object → 404; unchanged key → 200 no change; designs untouched.
- scene-engine: permissions per role/anchor; `effectiveCapturedObjects` ignores move/replace for non-movable roles but
  applies hide/colour; switching back re-applies.
- Web: the type sheet (sections, search folding, selected state), the confirmation, `setRoom` after success, toolbar
  buttons follow the new role, read-only editors hide the button.

## Verify
Builds; scene-engine tests; web typecheck, lint, unit; API lint, typecheck, isolated e2e, `api-client check`; mobile
typecheck/jest (shared packages). Write `docs/tasks/mobile/M8-12b-verification.md` with browser/phone steps.

## Architect review (must follow; overrides anything above)
1. **Corrections.** The web editor has no vendor/admin read-only mode (`designs.controller.ts` ≈ 32 `@CustomerOnly`;
   designs only on the user's own rooms; M6 panels are not the editor): show the button for every non-opening/surface
   scan; the server returns 404 to anyone else. `capturedPermissions` is at web `capturedEdits.ts` ≈ 36–44 (used by the
   store ≈ 443/460/482/506/517, `useCapturedDrag.ts` ≈ 24, `Viewport.tsx` ≈ 155, `CapturedObjectToolbar.tsx` ≈ 53).
   The engine's `effectiveCapturedObjects` (`scene-engine/src/capturedEdits.ts` ≈ 13–46) feeds `validation.ts` ≈ 208
   (`CAPTURED_OVERLAP` WARNING ≈ 508, clearances ≈ 532). `update()` keeps captured objects (`rooms.service.ts` ≈ 221).
2. **Endpoint:** `@ApiBearerAuth() @CustomerOnly() @Patch(':id/captured-objects/:objectId')`, `ParseUUIDPipe` on both;
   `RetypeCapturedObjectDto { @IsString() @MaxLength(80) category }`; load with `findFirst({ id, userId, deletedAt:
   null })` (as `getOwned`, ≈ 82–89).
   - One shared pure `retypeCapturedObject(object, key)` in `@keyif/scene-schema`, ported from mobile `retypeObject`
     (`store.ts` ≈ 101–112), used by server and web (mobile later).
   - MANUAL objects whose anchor the new key disallows → 400 `RETYPE_ANCHOR` (do not clear); scanned objects lose the
     anchor. Errors `RETYPE_KEY_INVALID` (400), `CAPTURED_NOT_FOUND` (404).
   - Unchanged = stored `category === key` (so a legacy label like `sofa` → `seating.sofa` still writes); unchanged →
     no write, no `updatedAt` bump.
   - **Not through `buildDocument`** (old rooms failing today's checks must still retype): parse, map the one object,
     parse again, write.
   - **Concurrency:** `updateMany({ where: { id, userId, updatedAt: existing.updatedAt } })`; count 0 → 409
     `ROOM_CHANGED` (the client reloads). The same guard on `update()` is a follow-up.
   - One structured log line (room, object, from → to); no audit table. OpenAPI + api-client.
3. **Engine permissions:** move `capturedPermissions` verbatim into `scene-engine/src/capturedEdits.ts` (web re-exports
   it). Gate on the **raw** room object. Gate **move only**; keep honouring `replacedByItemId` whatever the role (else a
   replaced scan reappears next to its product). The toolbar still hides Replace for new replacements. Un-retyped rooms
   validate exactly as before (test).
4. **Structure role / M8-10:** `retypeCandidates` keeps roles separate (`taxonomy/index.ts` ≈ 108–124); the fixed
   "Building parts" list (`ObjectCorrections.tsx` ≈ 20–23) is the only item → structure route. The result stays a
   captured object (not a `RoomStructure`): it does not block placement; `isCapturedFloorObstacle` still warns. Clear
   `selectedCapturedId` only if the object becomes invisible.
5. **Proxy/category:** no extra work (template memo on category/anchor; structures → box). Web tests: item → structure →
   box; item → other item → new template.
6. **Store/undo:** the existing room-edit pattern (`StructuresTab.tsx` ≈ 127–129): mutate, then
   `setRoom(result.document)` (re-validates, maps past/future; nothing on the undo stack); also
   `queryClient.setQueryData(['room', id], view)`; `dirty: true` autosaves a no-op version (accepted). Disable the button
   while pending; on 409 refetch the room and toast.
7. **UX/i18n/a11y:** confirmation `role="alertdialog"` with `aria-labelledby/-describedby`, focus on Cancel, Escape
   cancels, focus returns to "Change type"; options `aria-pressed`, 44 px rows; search
   `searchCaptureKeys(...).filter(pickable)`; strip `unknown` from `retypeCandidates`; TR/EN keys; labels from
   `captureKeyLabel` with the UI language.
8. **Other sessions:** design saves validate against the latest room (`designs.service.ts` ≈ 246–250); stale tabs stay
   stale until reload; accepted, documented.
9. **Tests:** API 409 with a stale `updatedAt`; MANUAL disallowed anchor → 400; legacy label → canonical; structures,
   raised areas and colours byte-identical after a retype; unchanged does not bump `updatedAt`. Engine: permissions from
   the raw object; replace still honoured after a role change; an un-retyped fixture gives identical `validateScene`
   output. Web: `setRoom` leaves `past.length` unchanged; the room query cache updated; the 409 path.
10. **Scope:** no size edit, no conversion to a structure, no mobile UI.

## Owner decisions after the review (2026-10-17; override anything above)
1. The editor's type sheet **offers "Building parts"** (it names a misdetected item correctly; turning it into a real
   structure is a later task).
2. The confirmation shows the room's design count from the room view, e.g. TR "Bu, odanın 3 tasarımını değiştirir." /
   EN "This changes all 3 designs of this room." (plural forms). Replaced scans stay replaced after a retype.
