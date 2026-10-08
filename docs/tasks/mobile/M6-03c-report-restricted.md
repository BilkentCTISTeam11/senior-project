# M6-03c — Report a conversation; restricted conversations (customer and vendor)

Status: open (after M6-03b is committed)

Part 3 of 3. Read `M6-00-plan.md`, `M6-03a-…` and `M6-03b-…`.

## Today (verified)
- `POST /inquiries/:id/report {reason, note?}` → 201 `{id, number, status, createdAt}` (typed in M6-03a).
  - Reasons: SPAM, MISLEADING, ABUSIVE, OFF_PLATFORM, PERSONAL_DATA, OTHER; `note` up to 1000 chars.
  - Errors: a second open report → `409 REPORT_OPEN`; reporting your own message → `400 REPORT_OWN_MESSAGE`.
  - Both parties can report, including a read-only (suspended) vendor (web `VendorConversation.tsx` ≈ 34).
- Restricted conversations:
  - An admin restricts one through `admin/message-reports/:id/decide` with `RESTRICT`, a `reasonCode` and a `note` of
    3–500 chars (`api/src/admin/admin-message-reports.controller.ts` ≈ 26–38). It needs an open report first.
  - Then `ThreadSummary.restricted` is true, and replies answer `403 THREAD_RESTRICTED` for both sides.
- Web reference: `apps/web/src/pages/messages/ThreadPage.tsx` ≈ 65–110 (report dialog), ≈ 217–285 (restricted
  banner); `vendor/components/VendorConversation.tsx` ≈ 34, 111. The web report is **conversation-level only**.
- M6-03b made `THREAD_RESTRICTED` a permanent failure that flips `thread.restricted` in the cache.

## What to build
1. **"Report conversation"** in the thread header menu, for customers and for vendors of every status:
   - a sheet with a reason picker (6 reasons, tr/en) and an optional note (1000 chars, counter near the limit);
   - on success: a toast with the report number;
   - on `409 REPORT_OPEN`: "You already reported this conversation; the team is reviewing it";
   - other errors: retry.
   - Conversation-level only, as on the web.
2. **Restricted:**
   - When `thread.restricted` is true, both sides see a banner "This conversation was restricted by the Renoda team.
     It stays readable, but nobody can write." The composer, canned replies and vendor write actions are hidden.
   - Reporting is still available unless the web hides it there.
   - The customer Messages list and the vendor inbox show a small "Restricted" marker on such rows, if the list data
     carries the flag (check `InboxItem`; if it does not, skip it in the vendor list and say so).
3. i18n tr/en; accessibility (the sheet is a modal with focus on open; the banner has role alert on first show).

## Tests
- jest: report sheet validation, success toast, 409 message; restricted banner and hidden write UI for both sides.
- **Mobile web e2e** (new `e2e/web/report.spec.ts`):
  1. A customer opens a thread with the seeded vendor and reports it.
  2. A second report shows the 409 message.
  3. The e2e admin restricts the thread through the admin API.
  4. Both sides see the banner and no composer.
  5. The vendor can still report.
- **Maestro:** a short flow that reports a conversation from the customer side on the simulator.

## Out of scope
Admin moderation screens (M6-07), per-message report, any API or web change.

## Verify
mobile eslint / typecheck / jest / full `test:e2e:web` / `expo export --platform ios|android|web` / Maestro. Do not
restart servers. Do not commit. Report files, test output and what to check by hand.
