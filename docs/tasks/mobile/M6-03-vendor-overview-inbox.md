# M6-03 — Vendor overview, account states and inbox workspace; report and restricted conversations

Status: open

Branch `feature/mobile-m6`, after M6-02. Read `docs/tasks/mobile/M6-00-plan.md` first. Web references: PR #10
(vendor portal) and PR #12 (admin panel), both on `main`. SRS: FR-VND-09/12, FR-MSG-02/05/06, FR-MOB-11.

## Decisions (made by the product owner — do not change)

1. **Unapproved vendors follow the web V02 rule in conversations:**
   - a pending vendor reads its inbox;
   - a rejected or suspended vendor reads its conversations **read-only** and cannot write (`VENDOR_READ_ONLY`);
   - only an approved vendor writes.

   `main` still has the older M5-03 rule (non-approved vendor → 404 on thread detail/reply/read, 0 unread, and
   `GET /vendor/inquiries` filtered to approved). This task changes the API to the V02 rule. Announce it in the PR
   (Dilara owns the vendor inbox).
2. **Hybrid:** the vendor overview and the inbox workspace are native. Everything else stays in the web panel
   (M6-02).
3. No push notifications.

## Today (verified — read these first)

**API:**
- `apps/api/src/messaging/messaging.service.ts`:
  - `canAccess` (≈ line 324) lets a vendor in only when `vendor.status === APPROVED`;
  - `listForVendor` (≈ 163) and `unreadCount` (≈ 305) filter `vendor: { status: 'APPROVED' }`;
  - `actingVendor()` reads the membership live;
  - `reply` throws `THREAD_RESTRICTED` (403) when `thread.restrictedAt` is set (≈ 206);
  - `report()` exists.
- `messaging.controller.ts`: `/inquiries/*`, including `POST /inquiries/:id/report` `{reason, note?, messageId?}`.
  `MessageReportReason` = SPAM | MISLEADING | ABUSIVE | OFF_PLATFORM | PERSONAL_DATA | OTHER. A second open report
  answers `409 REPORT_OPEN`; reporting your own message answers `400 REPORT_OWN_MESSAGE`.
- `vendor-inbox.controller.ts` + `vendor-inbox.service.ts` (`/vendor/inquiries/...`):
  - `overview` (`filter` all|unread|awaiting|closed|routed|priority, `q`, `limit`) → `{items, metrics, total, limit,
    hasMore}`;
  - `read-all`, `:id/context`, `:id/close`, `:id/reopen`, `:id/route {routed}`, `PATCH :id/note {note}`.
  - The controller is `@VendorScoped({ access: 'draft' })`: reads are open to every status, REJECTED/SUSPENDED get
    `403 VENDOR_READ_ONLY` on writes (`tenancy/tenant.guard.ts` ≈ 76–96). Writes are `approved` only
    (`VENDOR_NOT_APPROVED`).
  - **None of these routes has an OpenAPI response schema**, and neither has `GET /vendor/me`. In
    `packages/api-client` their 200 bodies are `unknown`.
- Response shapes are in the web client: `apps/web/src/vendor/inbox.api.ts` (`InboxItem`, `InboxMetrics`,
  `InboxOverview`, `InquiryContext`, `InquiryBadge`) and `apps/web/src/vendor/vendor.api.ts` (`VendorMe`).
- Admin restricts a conversation through `admin/message-reports/:id/decide`
  (`api/src/admin/admin-message-reports.controller.ts`). Use it in e2e to get a restricted thread.

**Web reference (behaviour and wording):**
- `apps/web/src/pages/vendor/VendorHomePage.tsx` (V01 overview, V02 banners by status);
- `VendorInboxPage.tsx` (V08 workspace: filters, metrics, search, "load more", mark all read);
- `VendorInquiriesPage.tsx` / `VendorInquiryDetailPage.tsx` (V12/V13);
- the conversation with context panel (V09/V24);
- the customer and vendor "Raporla" dialog and the restricted banner (`apps/web/src/messaging/`, PR #12 commit
  `82d232f`).
- Customer e-mail and phone are never shown to the vendor (KVKK).

**Mobile:**
- `src/messaging/InquiryList.tsx` (M6-01 shared list); `src/app/(vendor)/inbox.tsx`; `src/app/(vendor)/vendor.tsx`
  with `src/account/RoleOverview.tsx` (store name, status line, Web tools from M6-02).
- `src/app/messages/[id].tsx`:
  - the thread screen, with vendor mode;
  - optimistic replies with failed/auto-retry;
  - the "New messages" divider (M5-04);
  - unread sorting in lists (M5-04, `unreadFirst`).
- `inboxAccess(me)` in `src/messaging/designs.ts` returns `waiting` for non-approved vendors. That waiting screen
  goes away with the V02 rule.
- `src/messaging/messaging.api.ts`: hooks, polling 8 s / 15 s, `networkMode: 'always'` on sends.

## What to build

### API (keep it small; Dilara owns these files — announce in the PR)
1. **V02 rule in `messaging.service.ts`:**
   - A vendor-side caller can read (thread detail, list, unread count, mark read) when the thread belongs to its
     vendor, **whatever the vendor status**.
   - Replying needs `APPROVED`; otherwise answer `403 VENDOR_READ_ONLY` (same code as the tenant guard).
   - Remove the approved filters from `listForVendor` and `unreadCount`.
   - Admin and customer behaviour unchanged.
   - Update `apps/api/test/messaging.e2e.ts`: the `it.each(['reject','suspend'])` case (≈ 356) now expects detail
     200, reply `403 VENDOR_READ_ONLY`, unread count still counted. Add a pending-vendor case if one can have a
     thread (it cannot open one; skip if impossible).
2. **Response DTOs** (contract only, behaviour unchanged), with `@ApiOkResponse`, following the shapes in the web
   client, for:
   - `GET /vendor/me`;
   - `GET /vendor/inquiries/overview`, `GET :id/context`;
   - `POST read-all`, `close`, `reopen`, `route`, `PATCH note`;
   - `POST /inquiries/:id/report`.

   Regenerate `@keyif/api-client` (`pnpm --filter @keyif/api-client check` clean after commit).
3. API e2e: run the whole suite the isolated way (`docs/ops/mobile.md`: DB `keyif_mobile_e2e`,
   `REDIS_URL=redis://localhost:6379/5`, temporary worker). Never against `keyif_mobile`.

### Mobile
4. **Vendor overview** (`(vendor)/vendor.tsx`, V01/V02), from `GET /vendor/me`:
   - Store name and slug, plus a status banner per account status with the web's wording:
     - approved: can publish;
     - pending: next steps and a document upload link into the panel (`/vendor` V02 card);
     - rejected or suspended: read-only, with the decision reason if the API gives it, and an "Appeal" link into
       the panel (`/vendor/appeal`).
   - Key numbers: active listings / quota, new inquiries, plan name. A tap on new inquiries opens the inbox.
   - Keep the M6-02 "Web tools" section below.
   - Loading, error with retry, pull to refresh.
5. **Inbox workspace** (`(vendor)/inbox.tsx`, V08), from `GET /vendor/inquiries/overview`:
   - Filter chips (all, unread, awaiting reply, priority (> 24 h), closed, routed to store) with their counts from
     `metrics`. Search field (customer, product or request number), debounced.
   - Rows:
     - customer name, product name or "Design" / "Store", last message excerpt, relative time, request number;
     - badges (new / awaiting / answered / closed / routed, like the web `InquiryBadge`);
     - the M5-04 unread emphasis.
   - Keep the server order inside the filter, but put unread rows first in the "all" filter, as M5-04 does.
   - "Load more" pages by raising `limit` up to the API maximum.
   - "Mark all as read" (approved only, with confirmation).
   - Pull to refresh; 8 s polling while focused.
   - **All statuses see the inbox.** Remove the waiting screen. Read-only vendors get a banner "Your account is
     read-only; you can read conversations but not reply" and no write actions anywhere.
6. **Conversation, vendor mode** (`messages/[id].tsx`, V09/V24):
   - A context section, collapsible, from `GET :id/context`:
     - request number, source, status;
     - product (name, thumbnail, variants with stock and lead time, as the web shows);
     - for design threads, the design summary;
     - customer name only.
   - An actions menu (approved only): close / reopen; "Routed to my store" toggle with a one-line explanation;
     private note (sheet, 2000 chars, empty clears). Reflect the changes optimistically and refetch on error.
   - A closed conversation: composer replaced by "This conversation is closed" plus "Reopen" for the vendor. The
     customer side already handles `THREAD_CLOSED`.
   - Read-only vendors: composer replaced by the read-only note. A `403 VENDOR_READ_ONLY` from a send shows the same
     note, not a retry loop. Exclude it from the M5 auto-retry: it is a client error.
7. **Report and restricted (both sides, customer and vendor):**
   - "Report conversation" in the thread's header menu: reason picker (the six reasons, tr/en) and an optional
     note (1000 chars). Optionally report one message from the other side (long-press on a bubble opens report
     with that message), if simple; otherwise conversation-level only.
   - `409 REPORT_OPEN` → "You already reported this conversation; the team is reviewing it." On success, a toast
     with the report number.
   - `thread.restricted === true` or a `403 THREAD_RESTRICTED` → a banner "This conversation was restricted by the
     Renoda team" and no composer, for both sides.
8. **Badges:** the vendor tab badge uses `unread-count` for every vendor status (V02 rule).
9. i18n tr/en; accessibility (labels, roles, 44 pt targets); everything works at the 1.6× font cap.

## Tests
- **API e2e (isolated):**
  - V02 rule: rejected and suspended vendors read the detail and get `VENDOR_READ_ONLY` on reply; list and unread
    count include their threads.
  - Each new DTO route returns the documented shape (at least one assertion per route).
  - Report: success, `REPORT_OPEN`, `REPORT_OWN_MESSAGE`.
  - Restricted thread: `THREAD_RESTRICTED` on reply for both sides.
- **jest:**
  - status banner per vendor status;
  - filter/search/load-more state;
  - unread-first in "all" only;
  - optimistic close/reopen/route/note with rollback;
  - read-only gating (no write actions, `VENDOR_READ_ONLY` not retried);
  - report dialog (validation, 409 message);
  - restricted banner for both sides.
- **Mobile web e2e:**
  - Update `e2e/web/vendor-inbox.spec.ts`:
    - the seeded vendor uses filters and search;
    - opens a thread, reads the context, closes and reopens it, toggles routed, saves a note;
    - the customer reports the thread and sees the confirmation;
    - after an admin restricts the thread (API call as the e2e admin), both sides see the banner and no composer.
  - Add a suspended-vendor case: create and approve a vendor with a thread, suspend it through the admin API, then
    check that the inbox reads, the thread opens read-only and no write action shows.
- **Maestro:** update `vendor-inbox.yaml` for the new list (filters may be skipped).

## Out of scope
Canned replies (only if they are server-side in the web; if they are client-side constants, add them as composer
chips), product list/stock (M6-04), reviews (M6-05), admin (M6-06/07), push, any change to web pages.

## Verify
API: lint/typecheck/unit + **isolated** e2e (whole suite), `api-client check`. Mobile: eslint / typecheck / jest /
full `test:e2e:web` / `expo export --platform ios|android|web` / Maestro on the booted simulator. Do not restart servers
in `keyif:servers` (the API runs in watch mode). Do not commit. Report files, test output and what to check by hand
on the phones (vendor on the S24, customer and admin on the iPhone).
