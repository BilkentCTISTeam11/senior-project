# M8-21 — Review fixes

Two read-only reviews (Frontend Developer: editor; Code Reviewer: API, mobile, backfill); no MUST-FIX. Apply all items;
the M8-21 rules still apply (guarded `/tmp/keyif-m8-21-e2e.cjs` unchanged, never the dev DB or the shared bucket, the
backfill never run against a shared environment, no seed, no install, no migration file, no shared harness change, no
browser e2e, `/tmp/keyif-m8-21-*`, do not edit `M8-qa-status.md`, no commit).

## Editor
1. **Dimensions retry after a 409** (`DimensionsTab.tsx` ≈ 126–171, 250–255): keep the user's values only when the shape
   type (rectangle vs free-form) and wall count are unchanged; otherwise reset the drafts from the refreshed document and
   show "The room changed; the fields were reset." (TR "Oda değişti; alanlar yenilendi."). Tests for both directions.
2. **Draft opening after a refresh** (`refreshRoom.ts` ≈ 30–39): keep it only if its wall exists **and**
   `offset + width ≤ wall length` and it does not overlap an opening added elsewhere (`findFreeOffsetOnWall`); otherwise
   cancel with the notice. Test a wall shrinking under the draft.
3. **Cancelled draft leaves no finish** (`refreshRoom.ts` ≈ 41): call `cancelOpeningDraft()` before `setRoom`.
4. **`activeOpeningId` (and a deep-linked structure focus) clear**: on openings-tab unmount (like `StructuresTab.tsx`
   ≈ 95–100), in `setRoom` when the id is gone, and in `openSheet` for other sheets; the structure focus clears the same
   way when the structures tab never mounted.
5. **Structure errors stay specific** (`StructuresTab.tsx` ≈ 141): map `details[0].code` through
   `editor.structures.errors.*` (helper ≈ 41–43) before falling back to `toErrorText`.
6. (NIT) If `refreshRoom` throws, show `apiErrors.CONFLICT` with a reload hint instead of "it was refreshed".
7. (NIT) Opening cards are selectable by keyboard (`onFocusCapture`).
8. Tests: OpeningsTab 409 during draft Confirm (kept vs cancelled, notice, finish cleanup); Escape during an owned drag
   with an input focused still cancels the drag first (architect item 2 order).

## API / mobile / backfill
9. **Backfill job ids and counts** (`room-capture-backfill.ts` ≈ 80–86): `getJob(id)` first and remove a completed or
   failed job before re-adding (keep the deterministic id), count `enqueued` from jobs actually added, report skipped
   ones. Test an existing completed/failed job.
10. **e2e for the guard** (`room-edit-guard.e2e.ts`): assert `roomOpening` rows are unchanged after a 409; two parallel
    PATCHes with the same `baseUpdatedAt` → exactly one 200 and one 409; a capture room after a geometry PATCH and a
    confirm accepts the next PATCH with the new `updatedAt`.
11. **`openRoom` keeps the latest options** (`openRoom.ts` ≈ 13–15): the latest `panel`/`focus` win (stored in a ref and
    read at `router.push` time) while the in-flight dedupe stays. Test two quick taps with different focus.
12. (NIT) A rename on a room deleted meanwhile returns 404, not 500 (`updateMany` + count).
13. (NIT) In production a dry run prints the DB/Redis targets without `--yes`; only `--apply` needs `--yes`.
14. (NIT) `--rules-version`: a non-integer or missing `rulesVersion` counts as 0 (regex-guarded cast), not a query error.
15. (NIT) `freshCaptureRoomIds` uses the states `getJobs` already returns (no per-job `getState`).

## Not changed (owner informed)
A rename still bumps `updated_at`, so an open editor's next geometry save after a rename elsewhere gets a 409 and
refreshes. This is safe; list ordering relies on `updatedAt`.

## Verify
Web typecheck, lint, unit; mobile eslint, typecheck, jest; API lint, typecheck, unit, the whole isolated e2e;
`api-client check`; worker tests. Add a "## Review fixes" section to `M8-21-verification.md`.
