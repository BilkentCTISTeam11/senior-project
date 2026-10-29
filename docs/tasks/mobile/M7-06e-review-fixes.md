# M7-06e review fixes (Code Reviewer + Mobile App Builder)

Apply these to the uncommitted M7-06e work. Same rules:
- no dependencies, no device build;
- `/tmp/keyif-m7-06e-*` paths;
- e2e only with the no-server config;
- do not commit, do not edit `M7-qa-status.md`.

1. **Orphan prune race** (`src/app/(tabs)/rooms.tsx` ≈ 28–31).
   - Pass `rooms.dataUpdatedAt` into `pruneCaptureSummaries`.
   - Prune only entries with `savedAt < dataUpdatedAt − 60 s`, so a summary written during a refetch that does not
     yet contain the new room survives.
   - Test it, together with the untested `!isError` / `!isFetching` guards.
2. **Announce only a pending message** (`src/app/rooms/capture.tsx` ≈ 31–37).
   - Keep a `pendingAnnounce` ref, set only when `AppState.currentState !== 'active'` at the time the message is set.
   - Announce once on return to `active`, then clear it.
   - Fix the B5 test: in the active case there is a toast and an inline message, and no announcement on later
     returns.
3. **Scan-summary hints card** (`src/app/rooms/[id]/scan-summary.tsx` ≈ 57).
   - Consent inactive → "Hints need room scan consent." / "İpuçları için oda tarama onayı gerekir."
   - `me` pending, or the purge pending → spinner.
   - "Only on the phone that scanned this room" only when consent is active and no entry exists.
   - Add a line that the hints describe the original scan. Use `key` with an index suffix.
4. **Tests that would pass with the feature broken:**
   - the stored summary for a v2 scan with attributes: `objects` match the categories + meta attributes, and the raw
     stored JSON has no `sourceId` / `identifier`;
   - the redundant guard at `flow.ts` ≈ 44: drop it, or test it;
   - the storage-failure test must fail on an unhandled rejection (assert that no `unhandledRejection` handler is
     called);
   - `scanSummary.test.tsx`: hints stay hidden while the purge is pending (`purged === false`, consent withdrawn).
5. **Copy consistency** (object-capture tips): use "object" / "Nesneyi" like the neighbouring tips:
   - EN: "Place the object on a plain, matte surface that contrasts with it (not a patterned rug)."
   - TR: "Nesneyi düz, mat ve nesneden farklı renkte bir zemine koy (desenli halı olmasın)."

Then run:
- mobile eslint, typecheck and full jest;
- the full browser e2e (no-server config);
- the Swift typecheck (unchanged, for completeness).

Update the verification doc.
