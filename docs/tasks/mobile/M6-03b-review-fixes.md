# M6-03b review fixes (Code Reviewer)

Apply these to the uncommitted M6-03b work. Same rules: mobile only, do not commit, do not restart servers. Line
numbers are from the review; re-check them.

1. **Filter chips "routed" and "priority" show raw i18n keys** (`VendorInbox.tsx` ≈ 12, 32). Add tr/en labels for both
   (wording consistent with the web metrics: "Routed to store" / "Mağazaya yönlendirildi", "Priority (24 h+)" /
   "Öncelikli (24 sa+)"). Keep all six chips. Add a jest test that every filter chip renders a translated label, i.e.
   none contains `vendorInbox.`.
2. **Load more, filter and search swap the list for a spinner and lose the scroll position** (`inbox.api.ts` ≈ 25,
   `VendorInbox.tsx` ≈ 35).
   - Use `placeholderData: keepPreviousData` for the overview query.
   - Show the full-screen spinner only when there is no data at all; show a small inline indicator while fetching
     with previous data.
   - Chip counts keep the previous metrics while loading.
   - Test: after "Show more", the list stays mounted and the previous rows stay visible while the bigger page loads.
3. **Pending vendors get the read-only banner** (`VendorInbox.tsx` ≈ 30). PENDING is not read-only; it simply has no
   conversations yet. Show the read-only banner only for SUSPENDED or REJECTED. PENDING shows only the pending empty
   state ("Customers can write to you once your store is approved"). Fix `vendorInbox.test.tsx` ≈ 56 accordingly.
4. **Rollback restores whole snapshots** (`inbox.api.ts` ≈ 53–55, 70–74).
   - Roll back only the fields this mutation patched (thread `status` / `routedAt` / `vendorNote` in the thread cache;
     the one item and the metrics in each overview cache; the context thread fields).
   - Do not overwrite messages or other items.
   - During an action, pause the thread polling for that thread, e.g. `enabled` false while
     `useIsMutating({ mutationKey: ['inquiry-action', id] }) > 0`, so an 8 s poll cannot flip the state back mid-action.
   - Tests:
     - a reply that lands while a route action fails stays visible after the rollback;
     - overlapping actions on two threads don't revert each other;
     - several overview caches (different filter/q/limit) are patched and rolled back.
5. **Close/reopen menu label comes from the unpolled context cache** (`VendorConversationContext.tsx` ≈ 28). Decide
   close vs reopen from the polled thread query (`['inquiry', id]`), the same source as the composer. Test: the thread
   becomes CLOSED by a poll, so the menu offers Reopen.
6. **Permanently failed messages have no way out** (`[id].tsx` ≈ 177, 197).
   - Add "Discard" (removes it from the outbox) and "Copy text" (clipboard) actions to a permanently failed bubble.
   - When the blocking condition goes away (the thread is reopened, the store is approved again, it is no longer
     restricted), show "Retry" again for those bubbles.
   - Test both.
7. **The refresh spinner appears on every 8 s poll** (`VendorInbox.tsx` ≈ 35). Use a manual-refresh flag: true only
   between pull-to-refresh and its settle. Apply the same fix to `InquiryList` if it has the same pattern.
8. **Maestro sends a garbled reply** (`vendor-inbox.yaml` ≈ 80–88): use `eraseText: 200` (or clear the field another
   way) and assert the exact sent text.
9. **Tests that would pass with the feature broken:**
   - `vendorInboxApi.test.tsx` ≈ 37–59: assert the optimistic context patch and the `metrics.closed` / `metrics.routed`
     changes before the rollback; cover several overview keys.
   - Assert canned-reply chips are hidden for read-only vendors and closed threads.
   - Test the code-list fallback for permanent failures at `[id].tsx` ≈ 177 (no `permanent` flag set directly).
10. **act() warning** in `messaging.test.tsx` ≈ 198–210: wait for `reply.isError` (or use
    `mutateAsync().catch(() => {})` inside `act`), so the test is not flaky.

Then run:
- mobile eslint / typecheck / jest (run jest twice to check for flakiness);
- full `test:e2e:web`;
- `expo export --platform ios|android|web`;
- Maestro `vendor-inbox.yaml` on the booted simulator.

Report files and results.
