# M7-06b review fixes (Mobile App Builder + Privacy Engineer)

Apply these to the uncommitted M7-06b work. Same rules:
- no dependencies;
- no device build;
- `/tmp/keyif-m7-06b-*` paths;
- do not commit and do not restart servers.

Line numbers are from the review.

1. **"Delete all" must be complete and must report failures** (`RoomScanStore.swift` ≈ 171–175, `rawScans.ts`
   ≈ 50–55, `settings/index.tsx` ≈ 29–31).
   - `deleteAll` tries every file, collects failures and throws once at the end.
   - In JS, `afterDelete` (clearing `rawScanId` and invalidating `['rawScans', owner]`) runs in `finally`.
   - In `withdraw()`, if the local delete fails, show the generic error toast. Still withdraw on the server.
2. **Future-dated files** (`RoomScanStore.swift` ≈ 43–58, 115).
   - Files whose epoch is more than 1 day after `now` are treated as expired in `pruningKeys`.
   - Add a pure-helper case for this.
3. **Purge hook** (`rawScans.ts` ≈ 71–81).
   - Add the owner to `purgedOwners` only after the delete resolves; failures are retried next time.
   - Subtract a 5-minute skew margin from the server `withdrawnAt` cutoff.
   - Also call the hook in `raw-scans.tsx`, and hold the list query (`enabled`) until the purge has settled.
4. **Never share or delete an expired scan.** `file()` / `fileURL` (≈ 152) rejects ids older than the retention
   period with `NOT_FOUND`, and prunes first.
5. **Lock scope** (`RoomScanStore.swift` ≈ 128–149). Under the lock, only take a snapshot of the names. Parse
   summaries and run the device-wide prune after unlocking, so a `save()` on main never waits behind JSON parsing.
6. **Unreadable folder ≠ empty** (≈ 119–121, 132). Return `[]` only when the folder does not exist; otherwise throw,
   and the screen shows its error/retry state.
7. **Double fetch** (`raw-scans.tsx` ≈ 25–37). Skip the first focus refetch.
8. **Document only** (`M7-06b-verification.md`):
   - Expiry runs on the next app launch, list, save or share.
   - Logout and account deletion leave files until expiry (bounded by 14 days).
   - The shared file name carries the scan's creation time; this is accepted.
   - Withdraw deletes local files even if the server call then fails offline.
   - A long AirDrop may fail if the phone locks (`.complete` protection). Add a QA note.

Then run:
- mobile eslint, typecheck and full jest;
- the Swift typecheck;
- the simulator pod build.

Update the verification doc.
