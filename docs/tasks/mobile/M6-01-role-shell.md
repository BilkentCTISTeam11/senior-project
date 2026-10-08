# M6-01 — Role-based shell: vendor and admin accounts get their own tabs, no customer side

Status: open

Branch `feature/mobile-m6` (from `main` after PR #14). Read `docs/tasks/mobile/M6-00-plan.md` first; its decisions
apply. This task needs nothing from PRs #10/#12, so it uses only APIs that are on `main` today.

## Why

On the web (PRs #10, #12), vendor and admin accounts have no customer side:
- The customer pages redirect them to `/vendor` or `/admin`.
- The API answers their tokens with `403 ROLE_FORBIDDEN` on rooms, designs, favorites, `GET/POST /inquiries`,
  `users/me/plan` and `users/me/onboarding`.

The mobile app still shows vendors and admins the customer tabs (Discover, My Rooms, …). Once those PRs merge, these
tabs would only show errors.

## Today (verified — read these first)

- `src/app/(tabs)/_layout.tsx`: one tab set for everybody (Discover, My Rooms, Messages with unread badge, Profile).
- `src/app/(tabs)/messages.tsx`:
  - customer list and the vendor inbox;
  - `inboxAccess(me)` in `src/messaging/designs.ts` returns `user` | `vendor` | `waiting`;
  - pending/rejected vendors see a waiting state.
- Role checks:
  - `src/app/(tabs)/profile.tsx` (`profileRows(role)` in `src/account/model.ts`);
  - `src/app/(tabs)/rooms.tsx`;
  - `src/app/settings/index.tsx`;
  - `src/app/messages/[id].tsx`.
- `useMe()` (`src/api/client.ts`) returns `role: 'END_USER' | 'VENDOR_USER' | 'ADMIN'` and `vendor { status }`. The
  session principal (`src/auth/session.ts`) also has `role` before `/users/me` loads.
- Login: `src/app/auth/login.tsx` → `router.replace(safeReturnTo(returnTo))`. Guest gate: `src/app/auth/gate.tsx`.
- Customer-only screens:
  - `rooms/*`, `editor/*`, `favorites`, `plans`, `messages/new`;
  - placing a product (product detail "Place in a saved room");
  - the customer Messages list.
- Public screens: product, vendor store, search, map. They are a customer storefront; the web hides them from vendors
  and admins too.
- `src/api/queryClient.ts` (`ApiError` from `@keyif/api-client`); session expiry toast in `src/app/_layout.tsx`.

## What to build

1. **Role shells (Expo Router groups)** — keep `(tabs)` for guests and end users. Add:
   - `(vendor)` tabs:
     - **Overview** — placeholder card: store name, account status from `me.vendor.status`, a "Full vendor panel on
       the web" button that opens `${WEB_URL}/vendor` in the system browser for now (M6-02 replaces it with the in-app
       web panel);
     - **Inbox** — the existing vendor inbox from `(tabs)/messages.tsx` with its unread badge; move or share the
       component, no behaviour change;
     - **More**.
   - `(admin)` tabs:
     - **Overview** — placeholder: "Admin tools are coming to the app"; the same web button opening `${WEB_URL}/admin`;
     - **More**.
   - **More** (both roles): account (name, e-mail), change password, language, privacy notice, sign out. Reuse the
     existing settings screens. No plan row and no customer notification items.
2. **Routing by role:**
   - After bootstrap and after login, a vendor lands on `(vendor)` and an admin on `(admin)`. A `returnTo` pointing at
     a customer route is ignored for them.
   - Deep links: `keyif://messages/<id>` keeps working for vendors (thread screen in vendor mode).
3. **Customer-only guard:**
   - One shared hook or layout check. A vendor or admin opening any customer-only or storefront screen (list above;
     deep link or a stale route) is redirected to its shell home, without fetching customer endpoints first.
   - Guests and end users are unchanged.
   - Keep the guard in one place (e.g. a `useCustomerOnly()` used by those layouts/screens, or a group layout).
4. **Suspended accounts:**
   - Any API error `403` with code `ACCOUNT_SUSPENDED` signs the user out locally (the same path as an expired
     session) and shows a toast "Your account is suspended. Contact support." (tr/en).
   - Do it once, centrally (query/mutation error handling or the client's error hook), not per screen.
   - The code is harmless on `main` today: no endpoint returns it yet.
5. **i18n** tr/en for every new string: tab names, placeholders, buttons, the toast.
6. **Accessibility:** tab labels, 44 pt targets, header roles; the placeholder text works with the 1.6× font cap.

## Tests

- jest:
  - role → shell home mapping;
  - guard redirect for vendor/admin on a customer route;
  - `returnTo` ignored for vendor/admin;
  - `ACCOUNT_SUSPENDED` signs out once even if several queries fail together;
  - More tab rows per role.
- Mobile web e2e:
  - new `e2e/web/roles.spec.ts`:
    - the seeded approved vendor logs in → vendor Overview, Inbox tab works;
    - opening `/rooms` or `/favorites` as the vendor lands on the vendor home;
    - the seeded admin (`admin@keyif.local`, see `apps/api/prisma/seed.ts`) lands on the admin shell;
    - a customer still sees Discover/My Rooms/Messages/Profile.
  - Update `vendor-inbox.spec.ts` and `messages.spec.ts` if their navigation changes.
- Maestro: update `vendor-inbox.yaml` for the new vendor tabs.

## Out of scope

- Real vendor/admin screens (M6-03…07).
- The in-app web panel (M6-02).
- The V02 read-only inbox: it needs the API from #10, so keep today's waiting state for non-approved vendors until
  M6-03.
- Any API or web change.

## Verify

mobile eslint / typecheck / jest / full `test:e2e:web`, `expo export --platform ios|android|web`, Maestro
`vendor-inbox.yaml` on the booted iOS simulator (Metro `http://localhost:8081`). Do not restart servers in the
`keyif:servers` tmux session. Do not commit. Report files, test output and what to check by hand on the phones
(vendor on the S24, admin and customer on the iPhone).
