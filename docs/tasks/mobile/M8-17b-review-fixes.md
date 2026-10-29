# M8-17b — Review fixes

One read-only review (Mobile App Builder); no MUST-FIX. Apply all items; the M8-17b rules still apply (mobile only, no
install, no Metro or servers, jest only, `/tmp/keyif-m8-17b-*`, do not edit `M8-qa-status.md`, no commit).

1. **Actions do not scroll** (`RoomCheckCard.tsx` ≈ 77–87, `scan-summary.tsx` ≈ 117–120): only pressing/focusing the
   row selects and scrolls to the plan; "Looks right", "Fix in editor" and "Change type" never scroll. Test: confirm
   keeps the card in view.
2. **Opening a room stays instant** (`openRoom.ts` ≈ 184): if the cached designs list already has a design for the room,
   open it; fetch (staleTime 0) only when the cache has none. Update `roomCheckApi.test.ts` ≈ 88; test offline with a
   cached design. A "new design" request while an open for the same room is running creates a new design (it must not
   reuse the open's result); test.
3. **iOS announcements:** call `announce()` (`ui/announceError`) when the status changes and when a notice is set
   (`accessibilityLiveRegion` is Android only).
4. **"Shown in the plan" only when something is highlighted** (`RoomCheckCard.tsx` ≈ 75, `captureCheckText.ts`
   ≈ 160–167): show the text and scroll only when `captureCheckHighlight` returns a target; pass the ceiling-area id for
   ceilingArea targets. Test.
5. **No polling behind the editor** (`useCaptureRoom.ts` ≈ 206–210): gate `refetchInterval` on `useIsFocused()`.
6. (NIT) `OBJECT_ANCHOR` wording mirrors the server's `needsWall`/`needsCeiling` logic (type + anchor) and uses
   `params.wallGap`.
7. (NIT) Use `CAPTURE_CHECK_THRESHOLDS.maxItems` instead of `50`.
8. (NIT) `CORNER_ANGLE` highlights the corner dot only (not one of its two walls).
9. (NIT) No double GET on mount: skip the focus refetch on the first focus.
10. (NIT) `ObjectTypePicker` filters by `effectiveAnchor` for MANUAL objects (matches the server's `RETYPE_ANCHOR`);
    a 400 `RETYPE_ANCHOR` / `RETYPE_KEY_INVALID` shows a localised message. Test.

## Verify
Mobile eslint, typecheck, full jest, `expo export`. Add a "## Review fixes" section to `M8-17b-verification.md`.
