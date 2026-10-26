# M5-02 — Design-attached inquiries and the vendor inbox (reply from the phone)

Status: done (M5-02 commit)

Branch `feature/mobile-m5`, after M5-01. SRS: FR-MSG-04 (attach a design snapshot and its product list — the flow
that replaces the cart), FR-VND-12 (vendor inbox; replying from the phone is part of the §10.1 demo slice),
FR-MSG-02/05, FR-MOB-02, NFR-USE-08.

## Today (verified — read these first)

- From M5-01: `src/messaging/messaging.api.ts` hooks, Messages tab, thread screen (renders an attached design
  read-only), new inquiry screen (`?product=`), unread badge, regenerated api-client with response schemas.
- API:
  - `POST /inquiries {vendorId, body, designId}` opens a vendor-level thread with a design snapshot (owner only;
    `NOT_FOUND` otherwise).
  - `POST /inquiries/:id/messages {body, designId?}` attaches a design to a reply.
  - `GET /designs/:id` returns the design including `cost.vendors[] {vendorId, companyName, itemCount, subtotal}` and
    `currency` (see `apps/web/src/pages/messages/NewMessagePage.tsx`, which opens **one thread per vendor** of the
    design).
  - `GET /vendor/inquiries` → the store's threads (vendor role, **approved vendors only** — pending/rejected get
    403).
  - `GET /inquiries/:id`, reply and read work for the vendor party too.
- Web reference: `NewMessagePage.tsx` (design mode), `pages/vendor/VendorInboxPage.tsx`, `ThreadPage scope="vendor"`.
- Mobile:
  - The editor's cost sheet "message vendors" exit arrives as the route `/messages/new?design=<id>` (see
    `src/editor/bridge.ts` `mapWebPathToRoute` → `messageVendor`). Today that route does not handle `design`.
  - `useMe` exposes `role` and `vendor {status}`.
  - My Rooms (`src/rooms/*`) has a designs list hook.

## What to build

1. **New inquiry, design mode** (`src/app/messages/new.tsx?design=<id>`):
   - A design summary (name, room, total) and the list of vendors in the design with item count and subtotal; each
     vendor is pre-selected and can be deselected.
   - One message box (prefilled template mentioning the design).
   - Send → one `POST /inquiries {vendorId, body, designId}` per selected vendor (sequential; show per-vendor
     progress; partial failure lists which vendors failed with retry).
   - When finished: a single thread → open it; several → Messages tab with a toast "Sent to N vendors".
   - Guests → gate. A design with no vendor products → an explanatory empty state.
2. **Entry points**:
   - the editor exit (already mapped — verify it lands here with the design id);
   - My Rooms saved-design row action "Ask vendors about this design";
   - in a thread, the composer gets an "Attach design" button that opens a sheet listing the user's saved designs →
     the selected one is sent with the next message (`designId` on reply), shown as a removable chip above the input.
     End users only; vendors cannot attach designs.
3. **Design snapshot card** (in bubbles):
   - design name, room, version, captured date, total;
   - per-vendor lines (the recipient vendor's lines highlighted when the viewer is that vendor);
   - expand to the product line list (name, variant, unit price);
   - tapping a product opens the product page.
4. **Vendor inbox** — for `role === 'VENDOR_USER'`:
   - **Approved vendor**: the Messages tab shows the store inbox (`GET /vendor/inquiries`): customer name, product or
     "Design: <name>", last excerpt, unread badge, 8 s polling. Opening a row uses the same thread screen in vendor
     mode (header shows the customer name; "You" = the store). Replying from the phone works.
   - **Pending / rejected vendor**: the tab shows an explanatory state ("Your inbox opens once your vendor account is
     approved") — no request that would 403.
   - The tab badge uses `unread-count` (already vendor-aware).
5. i18n tr/en; accessibility labels; ≥ 44 pt targets.
6. **Tests**:
   - jest: per-vendor send with partial failure and retry, vendor selection, attach-design chip lifecycle, snapshot
     card highlighting, vendor-state gating (approved / pending / rejected).
   - Mobile web e2e `e2e/web/vendor-inbox.spec.ts`:
     - a user with a design containing products from the seeded vendor sends "Ask vendors" → a thread with the
       snapshot exists;
     - sign in as the seeded approved vendor → the inbox lists it with unread → open → reply → the user sees the
       reply (poll);
     - a pending vendor sees the waiting state.
   - Maestro `vendor-inbox.yaml`: sign in as the vendor → open the newest inquiry → send a reply.

## Out of scope

Vendor console/listings (M6), thread closing/reporting (no API), push.

## Verify

`pnpm test`; mobile eslint / typecheck / jest / `expo-doctor` / `expo export --platform ios|android|web`; full mobile
`test:e2e:web`; Maestro on the booted simulator. Do not restart servers in `keyif:servers`. Do not commit. Report
files, test output and what to check by hand on the phones (vendor replying from the S24 while the user watches on
the iPhone).
