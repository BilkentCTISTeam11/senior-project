# M6-03a — Suspended-store conversation rule, vendor API contracts, native vendor overview

Status: open

Branch `feature/mobile-m6`, after M6-02. Part 1 of 3 (M6-03a API + overview, M6-03b inbox workspace, M6-03c report
and restricted). Read `docs/tasks/mobile/M6-00-plan.md` first. Revised after an architecture review.

## Decisions (made by the product owner — do not change)

1. **Conversation access by vendor status (web V02 rule).** In practice it only matters for **SUSPENDED** stores:
   REJECTED/PENDING vendors cannot have threads, because `reject` only moves PENDING → REJECTED and opening a thread
   needs APPROVED.
   - A suspended store **reads** its conversations (list, detail, unread count, mark read, its private notes, report)
     and **cannot write** (reply, close/reopen, route, note edits).
   - **Customers cannot write to a suspended store either.** Both sides are read-only.
     - The customer sees "This store is not taking messages right now".
     - The store gets no new-message e-mails.
     - When the store is reinstated, the conversation continues where it stopped.
   - Reading by a read-only vendor still marks customer messages read: the customer sees "Read". This is the web
     behaviour.
2. Hybrid: the vendor overview is native; everything else stays in the web panel (M6-02) until its native task.
3. No push notifications. Dilara owns the vendor inbox API: keep the diff small and announce it in the PR.

## Today (verified)

**Messaging service.** `apps/api/src/messaging/messaging.service.ts`:
- `canAccess` (≈ 329–335) lets a vendor in only when `vendor.status === APPROVED`.
- `listForVendor` (≈ 144–146) and `unreadCount` (≈ 299–310) filter `vendor.status = 'APPROVED'`.
- `reply()`:
  - throws `THREAD_RESTRICTED` (≈ 206);
  - for a customer it has no vendor-status check, and the e-mail goes to the vendor (≈ 230).
- `actingVendor()` reads the membership live. Membership removal must keep giving 404.
- `unreadCount` and `markRead` count and stamp every message with `senderId != me`. On the vendor side that includes
  a teammate's (MEMBER) messages, which shows a false read receipt to the teammate. Overview counts only customer
  messages (`vendor-inbox.service.ts` ≈ 78).
- `report()` returns `{id, number, status, createdAt}` with HTTP **201**.

**Tenant guard.** `tenancy/tenant.guard.ts` (≈ 79–97): `draft` routes give REJECTED/SUSPENDED `403 VENDOR_READ_ONLY`
on writes; `approved` routes give `403 VENDOR_NOT_APPROVED`. Every vendor-inbox **write** route overrides the class
with `access: 'approved'` (`vendor-inbox.controller.ts` ≈ 104, 124, 141, 156, 174), so a suspended vendor gets
`VENDOR_NOT_APPROVED` there (already asserted in `vendor-inbox.e2e.ts` ≈ 175–177).

**E2E that the V02 change breaks.**
- `apps/api/test/messaging.e2e.ts` ≈ 356: a single suspend case expecting 404.
- `apps/api/test/vendor-access.e2e.ts` ≈ 268–277: 404 on reply/detail after suspend. Membership removal must
  still give 404 there.

**Vendor overview API.**
- `GET /vendor/me` (`vendor/vendor-me.controller.ts` ≈ 41) returns a raw Prisma spread with no OpenAPI schema. The
  web type is `apps/web/src/vendor/vendor.api.ts` ≈ 7–28 (`VendorMe`).
- Web V01/V02 is `apps/web/src/pages/vendor/VendorHomePage.tsx`:
  - status banners;
  - "new inquiries" = unread-count, with `_count.inquiries` as fallback (≈ 59);
  - the documents card is shown to OWNER only (≈ 93).
- Appeal and document endpoints are owner-only (`vendor-appeals.controller.ts` ≈ 61,
  `vendor-documents.controller.ts` ≈ 47).

**Mobile.**
- `src/app/(vendor)/vendor.tsx` → `src/account/RoleOverview.tsx` (store name, status line, Web tools).
- `useMe().vendor.status` can be stale. `/vendor/me` also has `memberRole`.

## What to build

### API (small; announce in the PR)
1. **Status rule in `messaging.service.ts`:**
   - `canAccess` for vendors: membership `vendorId` matches the thread, whatever the status.
   - Remove the approved filters from `listForVendor` and `unreadCount`.
   - `reply()`:
     - **vendor side:** if the acting vendor is not APPROVED → `403 VENDOR_READ_ONLY`;
     - **customer side:** if the thread's vendor is not APPROVED → `403 VENDOR_UNAVAILABLE` ("This store is not taking
       messages right now"), and no e-mail.
     - Check order: access (404) → status (403 above) → closed (`THREAD_CLOSED`) → restricted (`THREAD_RESTRICTED`).
       Test it.
   - `ThreadSummary` gets `vendorAvailable: boolean` (vendor status is APPROVED) so the clients can show the state
     before a send fails. Add it to the DTO.
   - Vendor-side unread semantics: `unreadCount` and `markRead` count and stamp **customer** messages only
     (`senderId = thread.userId`), matching the overview. Customer side unchanged.
2. **Snapshot leak:** in `vendor-inbox.service.ts` `context()` (≈ 332), the design `itemCount` must count only the
   recipient vendor's lines (`ownLines.length`), not every line of historical snapshots.
3. **DTOs** (contract only), tied to the service types with `implements` like `ThreadSummaryResponse`
   (`messaging.response.ts` ≈ 30). Export `InboxItem` / `InboxMetrics` from the service and a context type from
   `context()`'s return type.
   - `GET /vendor/me`: only the subset the web `VendorMe` uses, plus `decisionReason` / `decidedAt`. Prisma enums.
   - `GET /vendor/inquiries/overview` and `GET /vendor/inquiries/:id/context` (used in M6-03b).
   - `POST /inquiries/:id/report`: `@ApiCreatedResponse`, `{id, number, status, createdAt}` (used in M6-03c).
   - Mutation responses (`{id,status}`, `{id,routedAt}`, `{id,vendorNote}`, `{marked}`) are optional; skip them to
     keep the diff small.
   - Add named exports in `packages/api-client/src/index.ts` and regenerate the client.
4. **API e2e** (isolated: DB `keyif_mobile_e2e`, `REDIS_URL=redis://localhost:6379/5`, temporary worker; see
   `docs/ops/mobile.md`; never `keyif_mobile`):
   - update the two suspend tests above;
   - suspended store:
     - vendor reads the detail, list and unread count;
     - vendor reply → `VENDOR_READ_ONLY`;
     - customer reply → `VENDOR_UNAVAILABLE` with no e-mail (check Mailpit or the mail spy the suite uses);
     - reinstate → both can write again;
   - membership removal still 404;
   - teammate (MEMBER) message is not counted as unread and gets no `readAt` from a teammate;
   - `vendorAvailable` on summaries;
   - each new DTO route returns the documented shape;
   - context `itemCount` per vendor.

### Mobile
5. **Vendor status source:** a `useVendorMe()` hook (`GET /vendor/me`), refetched on focus. Any `403` with
   `VENDOR_NOT_APPROVED`, `VENDOR_READ_ONLY` or `VENDOR_UNAVAILABLE` from any vendor request refetches it. Use it
   (not `useMe().vendor`) for every vendor gating decision from now on.
6. **Vendor overview** (`(vendor)/vendor.tsx`, V01/V02):
   - Store name and slug.
   - A status banner with the web's wording:
     - approved: can publish;
     - pending: next steps; for OWNER, a "Documents" link into the panel (`/vendor`);
     - rejected or suspended: read-only, the decision reason and date if present; for OWNER, an "Appeal" link into
       the panel (`/vendor/appeal`).
   - Key numbers: active listings / plan quota, new inquiries (unread-count, with `_count.inquiries` as fallback, as
     the web does), plan name. A tap on new inquiries opens the Inbox tab.
   - Keep the M6-02 Web tools below. Loading, error with retry, pull to refresh.
7. **Customer side of a suspended store** (small, here because the API gives the flag now):
   - when `thread.vendorAvailable === false` or a send fails with `VENDOR_UNAVAILABLE`, the thread shows "This store
     is not taking messages right now" instead of the composer;
   - no auto-retry for that error.
8. **Vendor side, read-only:** in the existing thread screen, when the vendor is not approved (`useVendorMe`) or a
   send fails with `VENDOR_READ_ONLY`, the composer is replaced by "Your account is read-only; you can read
   conversations but not reply". The full inbox rework is M6-03b.
9. i18n tr/en; accessibility; 1.6× font cap.

## Tests
- API e2e as above.
- jest:
  - banner per status and per member role (appeal/documents links only for OWNER);
  - numbers and fallback;
  - `useVendorMe` refetch on the three 403 codes;
  - customer `vendorAvailable=false` state;
  - vendor read-only composer.
- Mobile web e2e:
  - extend `e2e/web/roles.spec.ts` or a new `vendor-overview.spec.ts`: the seeded approved vendor sees the overview
    numbers;
  - suspended store: create and approve a vendor with a thread, then suspend it through the admin API (the e2e
    admin):
    - the vendor overview shows the read-only banner;
    - the thread opens without a composer;
    - the customer sees the not-taking-messages state.

## Out of scope
The inbox workspace (M6-03b), report/restricted UI (M6-03c), web page changes, push.

## Verify
- API: lint/typecheck/unit, **isolated** e2e (whole suite), `api-client check`.
- Mobile: eslint / typecheck / jest / full `test:e2e:web` / `expo export --platform ios|android|web`.

Do not restart servers in `keyif:servers`. Do not commit. Report files, test output and what to check by hand.
