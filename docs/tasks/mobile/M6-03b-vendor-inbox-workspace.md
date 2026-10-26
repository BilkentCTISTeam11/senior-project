# M6-03b — Vendor inbox workspace, conversation context and actions, no endless retries

Status: open (after M6-03a is committed)

Part 2 of 3. Read `M6-00-plan.md` and `M6-03a-vendor-api-overview.md` (its decisions and the `useVendorMe` hook
apply).

## Today (verified)
- **API** (typed after M6-03a):
  - `GET /vendor/inquiries/overview?filter&q&limit`:
    - `filter` = all | unread | awaiting | closed | routed | priority;
    - `limit` maximum is 200 (`MAX_PAGE_SIZE`);
    - returns `{items, metrics, total, limit, hasMore}`;
    - `metrics.unread` counts **threads**, while the tab badge (`unread-count`) counts messages.
  - `GET :id/context`.
  - `POST read-all`, `:id/close`, `:id/reopen`, `:id/route {routed}`, `PATCH :id/note {note}`. All writes are
    approved-only: `403 VENDOR_NOT_APPROVED`.
- **Web reference:**
  - `apps/web/src/pages/vendor/VendorInboxPage.tsx` (V08);
  - `VendorInquiriesPage.tsx` / `VendorInquiryDetailPage.tsx` (V12/V13);
  - `vendor/components/VendorConversation.tsx` (V09/V24): context panel, actions, **`QUICK_REPLIES` canned replies**
    (≈ 12, client-side constants), mark read (≈ 40);
  - types in `apps/web/src/vendor/inbox.api.ts` (`InboxItem`, `InboxMetrics`, `InquiryContext`, `InquiryBadge`).
  - Customer e-mail and phone are never shown to vendors.
- **Mobile:**
  - `src/messaging/InquiryList.tsx` is shared by the customer Messages tab (`(tabs)/messages.tsx` ≈ 8) and the vendor
    Inbox, with `inboxAccess(me)` / a `waiting` state (`src/messaging/designs.ts`).
  - `src/app/messages/[id].tsx`: thread screen, vendor mode, optimistic outbox, M5-04 divider.
  - `FailedReply` auto-retries every 10 s with no limit for **any** error; only `closed` stops it (≈ 166–171).
  - `LocalMessage` (`src/messaging/model.ts` ≈ 3) stores no error code.
  - `THREAD_CLOSED` already flips the cached thread to closed (`messaging.api.ts` ≈ 119).

## What to build
1. **New `VendorInbox`** component and screen (`(vendor)/inbox.tsx`) on the overview endpoint (`InboxItem` shape); do
   not build it on `InquiryList`.
   - Remove the vendor branch, `inboxAccess` and the `waiting` state from `InquiryList`; it becomes customer-only.
   - Update the tests that depend on them:
     - `messagingScreens.test.tsx` ≈ 206;
     - `designInquiries.test.tsx` ≈ 37–42;
     - `messaging.test.tsx` ≈ 242;
     - `e2e/web/vendor-inbox.spec.ts` ≈ 97;
     - the `vendorWaiting*` i18n keys.
2. **Workspace (V08):**
   - Filter chips with counts from `metrics`; a debounced search (customer, product or request number).
   - Rows:
     - customer name;
     - product name or "Design" / "Store";
     - last message excerpt and relative time;
     - request number;
     - a badge like the web `InquiryBadge`;
     - the M5-04 unread emphasis.
   - Keep the **server order** (no client unread-first sorting; the "unread" filter covers it).
   - "Load more" raises `limit`; at 200 with `hasMore`, show "Refine your search to see older conversations".
   - "Mark all as read" with confirmation, approved only.
   - Pull to refresh; 8 s polling while focused.
   - **Empty states:** pending vendor — "Customers can write to you once your store is approved"; approved with no
     threads — the web text.
   - Read-only vendors (`useVendorMe`): a banner, no write actions.
3. **Conversation, vendor mode (V09/V24)** in `messages/[id].tsx`:
   - **Context section** (collapsible), from `GET :id/context`, fetched on open and after mutations (no polling):
     - request number, source, status;
     - product name, thumbnail, and variants with stock / lead time;
     - design summary;
     - customer name only.
   - **Actions menu** (approved only): close / reopen; "Routed to my store" toggle with a one-line explanation;
     private note sheet (2000 chars, empty clears).
     - Read-only vendors see the note but cannot edit it.
     - Optimistic updates go into both `['inquiry', id]` and the overview cache, with rollback on error.
   - **Closed:** composer replaced by "This conversation is closed", plus "Reopen" for an approved vendor.
   - **Canned replies:** port the web `QUICK_REPLIES` (tr/en) as chips above the composer. Approved vendors only;
     tapping one fills the input and does not send.
4. **No endless retries** (both sides):
   - Store the error code, or a `permanent` flag, on a failed local message.
   - Auto-retry only network/timeout/5xx/408/429. Any other 4xx is permanent: no auto-retry, a clear message instead
     of "Tap to retry", and the cache updated:
     - `THREAD_RESTRICTED` → `thread.restricted = true`;
     - `VENDOR_READ_ONLY` / `VENDOR_NOT_APPROVED` → refetch `useVendorMe`;
     - `VENDOR_UNAVAILABLE` → `thread.vendorAvailable = false`.
5. i18n tr/en; accessibility; 1.6× font cap.

## Tests
- **jest:**
  - workspace filter/search/load-more/200 cap/empty states;
  - read-only gating;
  - optimistic close/reopen/route/note with rollback in both caches;
  - canned replies fill but do not send;
  - permanent vs transient failures (no timer for 4xx; the cache flags above);
  - `InquiryList` customer-only.
- **Mobile web e2e:** update `vendor-inbox.spec.ts`. The seeded vendor:
  - filters and searches;
  - opens a thread and reads the context;
  - closes and reopens it;
  - toggles routed;
  - saves a note;
  - uses a canned reply.
- **Maestro:** update `vendor-inbox.yaml` for the new list.

## Out of scope
Report / restricted UI (M6-03c), products and stock (M6-04), any API or web change (if one is needed, stop and report).

## Verify
mobile eslint / typecheck / jest / full `test:e2e:web` / `expo export --platform ios|android|web` / Maestro on the
booted simulator. Do not restart servers. Do not commit. Report files, test output and what to check by hand.
