# M5-03 — Inquiry API hardening: per-vendor design snapshots, approved-vendor access, design name in thread lists

Status: done (M5-03 commit)

Branch `feature/mobile-m5`, after M5-02. Findings from the M5-02 security and code reviews; decisions by the product
owner. SRS: FR-MSG-04, FR-VND-12, FR-ACC-04.

## Decisions (made by the product owner — do not change)

1. **A vendor only sees its own part of an attached design.** When a design is attached to an inquiry or reply, the
   snapshot stored for that message contains **only the recipient vendor's** lines and vendor entry. Other vendors'
   products, prices and names are not stored in that message.
   - `total` becomes the recipient vendor's subtotal.
   - A new `otherVendorCount` (number of other vendors in the design, no names) is added.
   - `designName`, `roomName`, `version`, `capturedAt` and `currency` stay as they are.
   - Old messages keep whatever they already stored; no data migration.
2. **Only approved vendors can use their store's conversations.** A `VENDOR_USER` whose vendor profile is not
   `APPROVED` gets `404 NOT_FOUND` on thread detail, reply and mark-read, and `0` from `unread-count`.
   - Use the vendor profile status **from the database**, not the access token: a token can be up to 15 minutes old.
3. **Thread lists carry the design name.** `ThreadSummary` gets `designName: string | null`: the name of the design
   attached to the thread's first message, when the thread has no product. The mobile app uses it and drops its
   per-thread detail lookups.

## Today (verified — read these first)

- `apps/api/src/messaging/messaging.service.ts`:
  - `designAttachment(userId, designId, _vendorId)` (≈ line 177) builds the snapshot from `summarizeCost(scene,
    priced)` with **all** vendors and lines; `_vendorId` is unused.
  - `openThread` calls it with the thread vendor. Check `reply`: it should pass the thread's vendor.
  - `canAccess(user, thread)` (≈ line 170) checks only `user.vendorId === thread.vendorId` for vendors.
  - `unreadCount` scopes by `user.vendorId`.
  - `summarize()` and `summaryInclude()` build `ThreadSummary`. The last message is included; the first message's
    `attachedSummary` is not.
- Response DTOs are in `apps/api/src/messaging/messaging.response.ts`, from M5-01. The generated client is
  `packages/api-client`; check it with `pnpm --filter @keyif/api-client check`, which now really detects drift.
- Web renders snapshots in `apps/web/src/pages/messages/ThreadPage.tsx` (`DesignSnapshot` in
  `apps/web/src/messaging/messaging.api.ts`). It must keep working with filtered snapshots. Do not change web files
  unless a type error forces it: an extra optional field is fine.
- Mobile:
  - `src/messaging/designs.ts` (`parseSnapshot`) and `DesignSnapshotCard.tsx` render snapshots.
  - `src/messaging/messaging.api.ts` has the design-subject lookup to remove.
  - The thread list rows are in `(tabs)/messages.tsx`.
- API e2e helpers are in `apps/api/test/helpers/app.ts`: `registerUser`, `registerVendor`, `adminToken`, `bearer`.
  Existing messaging cases are in `apps/api/test/messaging.e2e.ts`.

## What to build

### API
1. `designAttachment(userId, designId, recipientVendorId)`: filter `vendors` and `lines` to the recipient, set
   `total` to that vendor's subtotal (0 when the vendor has no line in the design) and add `otherVendorCount`.
   - Make sure both `openThread` and `reply` pass the thread's vendor.
   - Update the snapshot type and the response DTO for `otherVendorCount`.
2. Approved-vendor access:
   - Load the thread with `vendor: { select: { status: true } }` wherever `canAccess` is used. For `VENDOR_USER`,
     also require `thread.vendor.status === 'APPROVED'`.
   - `unreadCount` returns 0 for a vendor user whose profile is not approved (one DB lookup).
   - Admins are unaffected.
3. `ThreadSummary.designName`:
   - Include the first message's `attachedSummary` (`orderBy sentAt asc, take 1`) only as much as needed.
   - Set `designName` from the snapshot's `designName` when `product` is null, otherwise null.
   - Add it to the DTO and regenerate the api-client.
4. API e2e, extending `messaging.e2e.ts` and run the whole suite the isolated way (`docs/ops/mobile.md`: own DB,
   `REDIS_URL=redis://localhost:6379/5`, temporary worker):
   - a design with products from two approved vendors, asked to both: each vendor's thread detail contains only its
     own lines, its own subtotal and `otherVendorCount = 1`;
   - a reply with a design is filtered the same way;
   - a vendor rejected by an admin after a thread exists gets 404 on detail, reply and read, and unread 0;
   - `GET /inquiries` and `GET /vendor/inquiries` return `designName` for design threads and null for product
     threads.

### Mobile
5. `parseSnapshot` accepts optional `otherVendorCount`. The snapshot card shows "+N other vendors in this design"
   (with tr/en plurals) when it is > 0. Old snapshots without the field render as before.
6. Thread rows use `thread.designName` for design threads ("Design: <name>"). Remove the per-thread subject lookup
   and its cache entirely, and adjust its tests.
7. jest for the parser and the row subject. Run the full mobile web e2e (`vendor-inbox.spec.ts` must still pass and
   should assert the vendor sees only its own lines when the seeded design spans two vendors, if seed data allows;
   otherwise cover it in API e2e only).

## Out of scope

Data migration of old snapshots, web UI changes, push.

## Verify

`pnpm test`; `pnpm lint` / `pnpm typecheck` (only the known web failures). Regenerate the client with `pnpm
--filter @keyif/api-client check`; it exits non-zero while the regenerated files are uncommitted, which is expected —
leave them modified (I commit and re-run the check). Run
the isolated API e2e, then mobile eslint / typecheck / jest / full `test:e2e:web`. Do not restart servers in
`keyif:servers`; the API runs in watch mode. Do not commit. Report files, test output and the exact snapshot shape
now stored.
