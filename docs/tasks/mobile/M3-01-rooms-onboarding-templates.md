# M3-01 — My Rooms, per-client onboarding, capability class, room routes and templates

Status: done (M3-01 commit)

Branch `feature/mobile` (M2 is in PR #8; continue on top of it). SRS: FR-ACC-10 (onboarding on first entry to My
Rooms, once **per account per client**, persisted flag, skippable, re-openable from profile), FR-CAP-01 (capability
class from hardware at session start; a non-LiDAR iOS device is B), FR-CAP-02 (only supported routes; on B/C no
capture entry point anywhere), FR-CAP-03, FR-CAP-04 (informational note about what a higher class adds — not a modal,
not a paywall), FR-MOB-04/09, FR-ROOM-05 (templates open directly in the editor), FR-ROOM-06 (save, name, list,
edit, delete rooms subject to quota), FR-DSN-12 (list, open, rename, duplicate, delete designs), FR-SUB-10 (quota
shown). Wireframes (Figma `FMctAMA9lFsTpxxYcjwdst`): `5:20` onboarding · routes, `7:118` room routes (class B/C),
`8:156` templates, `14:310` My Rooms · saved designs.

The configurator (quick + freeform) is **M3-02**. In this task the "Build a room" route opens a placeholder screen
that M3-02 replaces — keep it out of reachable UI until then: the route card is shown, and tapping it opens
`rooms/configurator`, a stub that says "coming in the next build" **only in `__DEV__`**; in non-dev builds hide the
card. (We will not ship between M3-01 and M3-02.)

## Decisions (made by the product owner — do not change)

- Onboarding is tracked per client with a new DB column `onboardingSeenMobile` (web keeps `onboardingSeen`).
- Room capture (class A) does not exist until M7. Until then **no capture route is shown on any device** — class A
  only changes the stored `originClass` and removes the FR-CAP-04 note. Never show a disabled capture control.
- Mobile rooms are created with `originClass` = the device class (`A` on LiDAR iPhones with RoomPlan support, else
  `B`); web keeps `C`.

## Today (verified — read these first)

- API `apps/api/src/rooms/*`: `GET /rooms/templates`, `GET/POST /rooms` (`rect`, `polygon`, `from-template
  {templateKey, name?}`), `PATCH/DELETE /rooms/:id`; `apps/api/src/rooms/designs.controller.ts`: `GET/POST
  /designs`, `GET/PUT/PATCH/DELETE /designs/:id`, `POST /designs/:id/duplicate`, `POST /designs/:id/check`. Errors
  include `QUOTA_EXCEEDED` (403), `TEMPLATE_UNKNOWN`, `NOT_FOUND`. **None of these have OpenAPI response schemas**
  (the mobile client would get `unknown`).
- `apps/api/src/users/users.controller.ts`: `PATCH /users/me/onboarding {seen}` sets `User.onboardingSeen`
  (`MeResponse.onboardingSeen`). Web uses it in `apps/web/src/rooms/RoomsOnboarding.tsx` + `pages/RoomsPage.tsx`
  (sessionStorage dismissal) and Profile "show introduction again".
- Web reference for behaviour and wording: `apps/web/src/pages/RoomsPage.tsx` (rooms + designs lists, rename,
  duplicate, delete, new design, quota → `/plans` with reason), `RoomNewPage.tsx` (routes), `RoomTemplatesPage.tsx`,
  `rooms/rooms.api.ts`, `rooms/FloorPlanSvg.tsx`.
- Mobile: `src/app/(tabs)/rooms.tsx` is a placeholder (guest gate for guests); `src/app/editor/[designId].tsx` is the
  WebView editor (its `nav` bridge maps the web `/rooms` exit back to the tab); `src/app/plans.tsx` supports
  `?reason=quota`; `useMe` in `src/api/client.ts`.
- Local Expo modules go in `apps/mobile/modules/*` (Expo Modules API, autolinked in the monorepo; see AGENTS.md).

## What to build

### API (small, behaviour of existing endpoints unchanged)

1. Prisma migration `…_onboarding_seen_mobile`: `User.onboardingSeenMobile Boolean @default(false)
   @map("onboarding_seen_mobile")`. `PATCH /users/me/onboarding` accepts optional `client: 'web' | 'mobile'`
   (default `'web'` → current behaviour). `MeResponse`/`MeResponseDto` gains `onboardingSeenMobile`.
2. OpenAPI response DTOs (`implements` the existing interfaces, `@ApiOkResponse`/`@ApiCreatedResponse`) for every
   rooms, templates and designs route listed above (`/check` included). Regenerate `@keyif/api-client`.
3. API e2e: the mobile flag is independent from the web flag in both directions; default client stays web. Run the
   whole API e2e suite the isolated way (`docs/ops/mobile.md` → "API e2e without touching the dev stack": own DB
   `keyif_mobile_e2e`, `REDIS_URL=redis://localhost:6379/5`, a temporary worker). **Never** run it against
   `keyif_mobile`. Also apply the new migration to `keyif_mobile` (`pnpm --filter @keyif/api exec prisma migrate
   deploy`) so the running API works.

### Mobile

4. **Capability class** — local module `apps/mobile/modules/capabilities` (Expo Modules API):
   `getCapabilityClass(): 'A' | 'B' | 'C'`, synchronous.
   - iOS (Swift): `A` when `RoomCaptureSession.isSupported` (RoomPlan, iOS 16+) — this implies LiDAR — else `B`.
   - Android (Kotlin): `B`.
   - Web: `C`.
   - JS wrapper `src/capabilities/index.ts` with a safe fallback (`B` native / `C` web) if the native module is
     missing (e.g. an older dev client), read once at startup.
   - jest mock.
5. **My Rooms tab** (`(tabs)/rooms.tsx`, wireframe 16), signed-in only (guest gate stays):
   - Header "Rooms used: N / M on the <plan> plan".
   - Room rows (name, source label, relative "updated" time) with actions: open (→ room's latest design in the
     editor, or create one), rename, new design, delete (confirm).
   - A "New room" tile (→ routes screen; when the room quota is full → `/plans?reason=quota`).
   - "Saved designs" rows (name, version, cost when present, relative time): tap → `/editor/<id>`; actions: rename,
     duplicate, delete (confirm).
   - Pull to refresh, empty state, error + retry. Use a bottom action sheet (RN `ActionSheetIOS` on iOS, a simple
     modal sheet elsewhere — no new native dependency) for row actions.
   - Refresh on tab focus.
6. **Onboarding** (wireframe 02): on the first entry to My Rooms by a signed-in account whose
   `onboardingSeenMobile` is false, show a full screen "How do you want to start?" with the routes available on this
   device (per the decisions: Build a room, Use a template) and "Skip for now".
   - Choosing a route or skipping PATCHes `/users/me/onboarding {seen: true, client: 'mobile'}`, then continues.
   - Profile gets a "Show introduction again" row that opens it (does not reset the flag).
   - Never at registration or login.
7. **Room routes** (`rooms/new`, wireframe 06): the two route cards and, on class B only, the FR-CAP-04 note
   ("Devices with a depth sensor can also scan a real room." — informational text block, not a button).
8. **Templates** (`rooms/templates`, wireframe 09): category chips (derived from template data), 2-column grid of
   cards with name + "W × D m" and the `FloorPlanSvg`-like outline via `react-native-svg` (install with `expo
   install` if not present — it is a native dependency, so note it for the rebuild), select one, "Use this
   template" → `POST /rooms/from-template` → `POST /designs` → `router.replace('/editor/<id>')`. `QUOTA_EXCEEDED` →
   plans with reason.
9. i18n tr/en for everything; ≥44 pt targets; accessibility labels.
10. **Tests:**
    - jest: capability wrapper fallback, onboarding gating (shown once, not for guests, skip PATCHes the mobile
      flag), rooms list formatting (quota line, relative time), template filter, quota redirect.
    - Mobile web e2e (`e2e/web/rooms.spec.ts`): sign in (fresh account) → onboarding → template → editor route
      opens; My Rooms lists the room and design; rename + duplicate + delete a design.
    - Maestro `rooms.yaml` (iOS simulator): onboarding → template → editor screen visible → back → My Rooms shows
      it.

## Out of scope

Configurator screens (M3-02), capture (M7), editor changes, web changes (except none — web must keep working with
the default `client`).

## Verify

- `pnpm lint` / `pnpm typecheck` (only the known web `Field.tsx:105` / `favorites.api.ts` failures allowed).
- `pnpm test`; `pnpm --filter @keyif/api-client check`.
- Isolated API e2e (see 3).
- Mobile: eslint, typecheck, `expo-doctor`, `expo export --platform ios|web`, `test:e2e:web`.
- Native rebuild for the new module and `react-native-svg`: iOS simulator
  `pnpm --filter @keyif/mobile exec expo run:ios --no-bundler` (pick the booted simulator), then Maestro. I will
  rebuild the physical devices.
- Do not restart servers in tmux window `keyif:servers` (the API is in watch mode; tell me if it needs a restart after
  `prisma generate`). Do not commit.

Report the files, the migration name, test output and anything to check by hand on the phones.
