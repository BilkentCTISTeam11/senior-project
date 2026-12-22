# M6-03a review fixes (Code Reviewer + API Tester)

Apply to the uncommitted M6-03a work. Same rules:
- do not commit;
- do not restart servers in `keyif:servers`;
- run API e2e only with `/tmp/keyif-m6-api-e2e.cjs` (isolated DB `keyif_mobile_e2e`, Redis index 5).

Line numbers are from the reviews; re-check them.

## API

1. **`GET /vendor/me` leaks the raw Prisma record** (`vendor-me.controller.ts` ≈ 44).
   - The response includes `taxId`, `decidedById`, `reviewChecklist` (with admin ids), `documentsRequestNote`,
     `planId`, `averageRating`, location `longitude`, and plan `id` / `period`, and MEMBER accounts get it too.
   - Fix: map to the DTO fields only. First check that the web `VendorMe` usage (`apps/web/src/vendor/vendor.api.ts`
     and its call sites) needs nothing else. If the web reads a field not in the DTO, add that field to the DTO
     rather than breaking the web.
   - Change `vendor-access.e2e.ts` ≈ 90 to an exact `toEqual` on the key set, and add a check that the sensitive
     fields above are absent. Also check `decidedAt` as an ISO string and `decisionReason` after a suspension.
2. **Old snapshots: the vendor sees the whole design's total** (`vendor-inbox.service.ts` ≈ 328–331).
   - Fix: when a stored snapshot contains other vendors' lines, compute `total` from the store's own lines (the same
     rounding rule as M5-03 `designAttachment`) and keep the currency of those lines.
   - Make the e2e fixture's whole-design total differ from the own subtotal, so the test catches it.
3. **Removed member gets 404 on unread-count** (`messaging.service.ts` ≈ 308): return `{unread: 0}` as before. Test it,
   and also that `GET /vendor/inquiries` after removal is 403/404 as the tenant guard decides (assert the current
   behaviour).
4. **Customer-side `vendorAvailable: false` is untested.** After the suspension, assert it on the customer's
   `GET /inquiries` and `GET /inquiries/:id`. Also: a **different** END_USER replying to the suspended store's thread
   gets 404, not `VENDOR_UNAVAILABLE` (access before status).
5. **Positive mail check:** after reinstatement the customer's reply sends one mail to the vendor (the spy count goes
   up). This proves the suspended-case "no mail" assertion means something.
6. **Teammate, other direction:** when the owner replies, the MEMBER's unread count does not include it and a MEMBER
   read leaves `readAt` null on the owner's message. Suspended `read-all`: check `marked` and that teammate messages
   stay unread.
7. **OpenAPI:**
   - add `format: date-time` to the inbox/context date fields (`vendor-inbox.response.ts` ≈ 460, 468, 476–477, 502,
     504, 555);
   - document the 403 codes `VENDOR_READ_ONLY` and `VENDOR_UNAVAILABLE` on `POST /inquiries/{id}/messages` (an
     `@ApiForbiddenResponse` with a description is enough);
   - regenerate the client.
8. Restore the `eslint-disable consistent-type-imports` header lines you removed from Dilara's messaging files. The
   diff must stay minimal; they are harmless.

## Mobile

9. **Approved vendor wrongly shown read-only** (`app/messages/[id].tsx` ≈ 104). When `vendorMe.data` is undefined
   (loading or error), the vendor must not be gated: gate only on a **known** non-APPROVED status or on a
   `VENDOR_READ_ONLY` / `VENDOR_NOT_APPROVED` failure. Add tests for loading and error.
10. **Role while `me` loads** (`[id].tsx` ≈ 32, 49, 106): use `useSession().principal?.role` for "is vendor"
    (synchronous), as `useMarkRead` does. Otherwise a vendor briefly sees the customer text and teammate messages in
    the divider count.
11. **Test that passes whatever the gating does** (`messagingScreens.test.tsx` ≈ 208–216): set `mockVendorMe` before
    `render`, and make the test fail if a waiting or blocked state comes back.
12. **Profile shows a stale vendor status** (`(tabs)/profile.tsx` ≈ 80): vendors no longer use the `(tabs)` profile
    (M6-01). If this row is still reachable for a vendor, read `useVendorMe`; if it is not, remove the vendor-only
    row.
13. **`useVendorMe` duplicate request:** do not `refetch()` on focus right after mount. Use the query's
    `refetchOnWindowFocus` / `useFocusEffect` with a "skip first focus" guard, or `staleTime` of a few seconds.
14. **Overview error with data:** show the full error block only when there is no data. With stale data plus a failed
    refetch, show a small inline "Couldn't refresh — retry" instead.
15. **Pending vendor inbox:** removing the waiting state is intended (the decision: reading at any status). Show the
    M6-03b empty state now: "Customers can write to you once your store is approved" for PENDING with no threads.
    Remove the unused `messages.vendorWaiting*` i18n keys.
16. **e2e hygiene** (`e2e/web/vendor-overview.spec.ts`):
    - Do not create a SUPER_ADMIN by raw SQL with a known password in the dev database.
    - Use the seeded admin (`admin@keyif.local`; read the password from the root `.env` `ADMIN_PASSWORD` in the spec
      setup, default the former dev admin default).
    - If that is impossible, create the admin with a random password and make cleanup run even when a test fails
      (`try/finally` around the suite, or Playwright's `afterAll` plus a pre-run cleanup of leftovers by e-mail
      prefix).

Then run:
- API lint/typecheck and the **isolated** e2e;
- mobile eslint / typecheck / jest / full `test:e2e:web`;
- `expo export --platform ios|android|web`.

Report files and results.
