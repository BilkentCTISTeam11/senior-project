# M5-01 — Inquiry messaging for end users: Messages tab, thread, "Ask the vendor", unread badges

Status: done (M5-01 commit)

Branch `feature/mobile-m5` (from `main` after PR #11). SRS: FR-MSG-01 (an authenticated end user opens a thread about
a product), FR-MSG-02 (both parties exchange ordered, timestamped, attributed text messages), FR-MSG-03 (in-app
indicator and e-mail — the e-mail already exists in the API), FR-MSG-05 (threads with unread indicators), FR-MOB-02,
FR-MOB-14 (notification centre lists inquiry messages), NFR-USE-08. Wireframe (Figma `FMctAMA9lFsTpxxYcjwdst`):
`9:276` inquiry thread.

## Decisions (made by the product owner — do not change)

- **No push notifications in M5.** New messages are indicated in-app; delivery while the app is closed is the
  existing API e-mail. Delivery uses **periodic polling** (8 s while a thread/list is visible, 15 s for the unread
  badge), never sockets.
- Design attachments and the vendor inbox are **M5-02** — do not build them here, but keep the thread view able to
  render an attached design read-only (a simple card: design name, total, vendor count) because existing threads may
  already contain one.

## Today (verified — read these first)

- API `apps/api/src/messaging/messaging.controller.ts` + `messaging.service.ts`:
  - `GET /inquiries` → `ThreadSummary[]`;
  - `GET /inquiries/unread-count` → `{unread}` (correct for both end users and vendors);
  - `POST /inquiries` `{productId? | vendorId?, body 1–4000, designId?}` → `ThreadDetail` (20/min);
  - `GET /inquiries/:id` → `{thread, messages}`;
  - `POST /inquiries/:id/messages` `{body, designId?}` → `MessageView` (60/min);
  - `POST /inquiries/:id/read` → 204;
  - `GET /vendor/inquiries` (vendor, M5-02);
  - errors: `NOT_FOUND`, `VENDOR_REQUIRED`, `THREAD_CLOSED` (403).
  - **None of these routes has an OpenAPI response schema** (`packages/api-client/openapi.json`).
  - The response shapes are in the web client `apps/web/src/messaging/messaging.api.ts` (`ThreadSummary`,
    `MessageView`, `DesignSnapshot`, `ThreadDetail`) and the service's exported types.
- Web reference for behaviour and wording: `apps/web/src/pages/messages/{MessagesPage,ThreadPage,NewMessagePage}.tsx`.
- Mobile:
  - `src/app/(tabs)/messages.tsx` is a placeholder (guest gate + "coming soon").
  - `src/app/(tabs)/_layout.tsx` defines the tabs.
  - `src/app/product/[slug].tsx` has a sticky bar with "Place in a saved room" / "Visit vendor's store" only.
  - `src/account/model.ts` `notificationsFor` + `src/app/notifications.tsx` (derived items; messages were left out
    until now).
  - `src/api/queryClient.ts` already refetches on app focus.
  - `src/editor/bridge.ts` maps the web editor's `/messages/new?design=` exit to the app route
    `/messages/new?design=…` (used in M5-02).

## What to build

### API (contract only — behaviour unchanged)

1. Response DTOs (`implements` the service types, `@ApiOkResponse`/`@ApiCreatedResponse`) for every `/inquiries`
   route and `GET /vendor/inquiries`; regenerate `@keyif/api-client` (`pnpm --filter @keyif/api-client check` clean).
   API e2e for messaging must still pass — run the **whole** suite the isolated way (`docs/ops/mobile.md`: DB
   `keyif_mobile_e2e`, `REDIS_URL=redis://localhost:6379/5`, temporary worker). Never against `keyif_mobile`.

### Mobile

2. **Data layer** `src/messaging/messaging.api.ts` with typed hooks:
   - `useInquiries` (8 s polling while focused);
   - `useThread(id)` (8 s polling while focused);
   - `useUnreadCount` (15 s, only when signed in);
   - `useOpenThread`, `useReply`, `useMarkRead`.
   Use optimistic append for your own reply, with a "sending / failed — tap to retry" state on the bubble.
   Polling stops when the screen is not focused or the app is in the background.
3. **Messages tab** (end users; vendors get the same list for now — M5-02 swaps in the vendor inbox):
   - Each thread row shows the vendor name, the product name (thumbnail when present), the last-message excerpt
     ("You: …" when mine), a relative time and an unread count badge.
   - Pull to refresh, an empty state that explains how to start a conversation ("Ask the vendor" on a product page),
     and an error with retry. Guests keep the existing gate.
4. **Tab badge**: the Messages tab icon shows the unread count (hidden at 0; "9+" cap).
5. **Thread screen** `src/app/messages/[id].tsx` (wireframe 14):
   - Header: vendor name, with the subject line (product name) under it; tapping the subject opens the product.
   - Message bubbles: mine right / theirs left, sender + time, grouped by day. An attached design renders as a
     read-only card.
   - A composer pinned above the keyboard (multiline, 4000 limit with a counter near the limit, send disabled when
     empty).
   - Mark read on open and on each new incoming poll result while visible.
   - `THREAD_CLOSED` → composer replaced by a "This conversation is closed" note.
   - A footnote like the wireframe ("Messages are delivered periodically…") in small text.
   - Deep link `keyif://messages/<id>`.
6. **New inquiry** `src/app/messages/new.tsx?product=<slug>`:
   - Product summary card (image, name, vendor, price) and a message box prefilled with a polite template (editable).
   - Send → `POST /inquiries {productId, body}` → `router.replace('/messages/<id>')`.
   - Guests → auth gate with `returnTo`.
   - If a thread with this vendor about this product already exists in `useInquiries`, show "Continue the existing
     conversation" (opens it) instead of opening a duplicate.
7. **Product detail**: add "Ask the vendor" (always shown for products; guests go through the gate) to the sticky
   bar. Order: Place in a saved room / Ask the vendor / Visit vendor's store.
8. **Notification centre** (`notificationsFor` + screen): add an item "N unread messages" → Messages tab when the
   unread count > 0. The Profile notification count includes it.
9. i18n tr/en; ≥ 44 pt targets; accessibility labels (bubbles read as "You, 10:15: …" / "<Vendor>, 10:12: …").
10. **Tests**:
    - jest:
      - day grouping, "You:" excerpts, badge cap;
      - optimistic reply success/failure;
      - duplicate-thread detection;
      - polling enabled only when focused;
      - notification item.
    - Mobile web e2e `e2e/web/messages.spec.ts`:
      - user asks about a product → the thread opens with the message;
      - a vendor reply appears within one poll. Seed the reply through the API as the seeded vendor account;
        find the credentials in `apps/api/prisma/seed.ts`.
      - the unread badge appears on the tab and clears after opening;
      - a second "Ask the vendor" on the same product offers the existing conversation.
    - Maestro `messages.yaml` (iOS simulator): ask → thread → reply visible.

## Out of scope

Design attachments / cost-sheet entry (M5-02), vendor inbox (M5-02), report thread (FR-MSG-06, no API), push.

## Verify

`pnpm lint` / `pnpm typecheck` (only the known web failures), `pnpm test`, api-client check, isolated API e2e, mobile
eslint / typecheck / jest / `expo-doctor` / `expo export --platform ios|android|web`, full mobile `test:e2e:web`,
Maestro on the booted simulator (Metro `http://localhost:8081`). Do not restart servers in `keyif:servers`. Do not
commit. Report files, test output and what to check by hand on the phones.
