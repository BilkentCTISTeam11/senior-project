# 03 — Room creation and My Rooms (web)

Status: done

Summary: Added localized one-time room onboarding, My Rooms and design management, quick/freeform configurators, template creation, shared SVG floor plans, complete room/design API hooks, and mobile/desktop E2E coverage.

## Goal

Implement the end-user room flow in `apps/web` against the existing rooms/designs API:
route selection → quick rectangular configurator → freeform polygon configurator →
template library → My Rooms list (rooms + saved designs). The 3D editor itself is a
separate task; this task ends at "room saved, open in editor" (`/editor/:designId`, which
may 404 for now — link to it anyway).

## Context (read first)

- API: `apps/api/src/rooms/rooms.controller.ts`, `designs.controller.ts`, `dto/room.dto.ts`
  and the services next to them. OpenAPI at http://localhost:3000/docs. Shapes:
  - `GET /rooms/templates` (public) → `RoomView[]`; `GET /rooms` → mine; `GET /rooms/:id`
  - `POST /rooms/rect` `{ name, ceilingHeight, width, depth, openings? }`
  - `POST /rooms/polygon` `{ name, ceilingHeight, floorPolygon: [[x,z],…], openings? }`
  - `POST /rooms/from-template` `{ templateKey, name? }`
  - `PATCH /rooms/:id`, `DELETE /rooms/:id`
  - `GET /designs?roomId=` / `POST /designs { roomId, name }` / `DELETE /designs/:id` /
    `PATCH /designs/:id { name }` / `POST /designs/:id/duplicate`
  - Errors: `{ statusCode, code, message, details? }`. `QUOTA_EXCEEDED` (403) → show the
    plan-comparison prompt: navigate to `/plans` with `state: { reason: 'quota' }` (that
    page already renders the "You've hit a limit" heading). `POLYGON_INVALID` (400) →
    `details[]` has `{ code, message, edgeIndex?, edgeA?, edgeB? }` — highlight those edges.
- Contract: `packages/scene-schema/src/index.ts` — `RoomDocument` (metres, polygon with
  positive signed area in (x,z), openings with `wallIndex`, `offset` along the wall,
  `swing`). Geometry helpers you may import from `@keyif/scene-engine`: `validatePolygon`,
  `wallsOf`, `polygonArea`, `ensureCounterClockwise`, `extrudeRoom`.
- Auth/guards: `apps/web/src/auth/RequireAuth.tsx` — `/rooms` is already wrapped in
  `RequireAuth` (guest gate, FR-ACC-08). Onboarding: `useMe().data.onboardingSeen` and
  `useSetOnboardingSeen()` in `apps/web/src/auth/auth.api.ts`.
- UI kit and conventions: `apps/web/src/components/ui/*`, TanStack Query hooks style in
  `apps/web/src/auth/auth.api.ts`, i18n in `apps/web/src/i18n/locales/{tr,en}.json` (all
  strings, both files, new namespace `rooms.*`). Palette in `apps/web/src/styles.css`.
- Wireframes (Figma file `FMctAMA9lFsTpxxYcjwdst`, 390 px): 02 Onboarding (node 5:20),
  06 Room route selection (7:118), 07 Configurator quick mode (7:146), 08 Freeform polygon
  (7:172), 09 Templates (8:156), 16 My Rooms (14:310). Use the Figma MCP
  `get_screenshot` tool with those node ids to see them. Layout is mobile-first (390 px)
  and must also look right at 1280 px.

## Deliverables

1. `apps/web/src/rooms/rooms.api.ts` — hooks for every endpoint above (`useRooms`,
   `useRoom`, `useTemplates`, `useCreateRectRoom`, `useCreatePolygonRoom`,
   `useCreateFromTemplate`, `useUpdateRoom`, `useDeleteRoom`, `useDesigns(roomId?)`,
   `useCreateDesign`, `useDeleteDesign`, `useRenameDesign`, `useDuplicateDesign`), with
   typed `RoomView` / `DesignView` interfaces copied from the API response shapes.
2. Onboarding (screen 02, FR-ACC-10): shown once on the **first entry to My Rooms** by an
   authenticated account whose `onboardingSeen` is false — never at registration. Three
   cards explaining the routes available on this device: web = configurator + templates
   only; the capture card is **absent** (FR-CAP-02 — never show a control that cannot
   succeed on Class C), with one informational line that capture exists on LiDAR iPhones
   (FR-CAP-04). "Başla" sets the flag via `useSetOnboardingSeen` and continues. Re-openable
   from `/profile` → add a `ListRow` "Tanıtımı tekrar göster" that clears a local flag and
   navigates to `/rooms/new` with `state: { showOnboarding: true }`.
3. `/rooms` — My Rooms (screen 16): list of rooms (name, source label, area "12,0 m²",
   ceiling, design count, updated) with per-room saved designs expandable; actions:
   open design (link `/editor/:designId`), new design in room (prompt for name), rename,
   duplicate, delete (confirm); room actions: rename, delete (confirm). Empty state with a
   big "Oda oluştur" button. Quota line from `useMe()` (`entitlements.rooms`).
4. `/rooms/new` — Route selection (screen 06): two cards: "Oda düzenleyici" (→
   `/rooms/new/configurator`) and "Hazır şablon" (→ `/rooms/new/templates`), plus the
   informational capture note.
5. `/rooms/new/configurator` — one page with two modes (tabs): **Quick** (screen 07):
   width / depth / ceiling inputs in **cm** (convert to metres), live 2D preview drawn with
   SVG (top-down, scaled to fit, dimension labels), door position control (wall + offset
   + swing, sensible default: door on wall 0, 90 cm, INWARD_LEFT) and optional window;
   **Freeform** (screen 08, FR-ROOM-02): an SVG grid (10 cm minor, 1 m major) where the
   user taps to add corners in order; snapping to the grid and to the first corner to
   close; each edge shows its length and is **numerically editable** (tap the label →
   input in cm → moves the next corner along the edge direction); undo last corner;
   clear; self-intersections shown in red using `validatePolygon` live; a closed polygon
   shows area. Openings: after closing, tap an edge to add a door/window with width and
   offset (metres along the wall; default centred), swing for doors. Name + ceiling
   height fields; "Kaydet ve düzenleyiciyi aç" → `POST /rooms/…` then
   `POST /designs { roomId, name: room name }` then navigate to `/editor/:designId`.
6. `/rooms/new/templates` — Template library (screen 09, FR-ROOM-05): grid of templates
   with an SVG floor-plan thumbnail generated from `document.floorPolygon` + openings,
   name, area, "2 pencere · 1 kapı"; tap → confirm sheet with name field → `from-template`
   → new design → `/editor/:designId`.
7. Shared component `apps/web/src/rooms/FloorPlanSvg.tsx` (`{ document, width, height,
   showDimensions?, highlightEdges? }`) rendering the polygon, wall lengths, doors as arcs,
   windows as thick segments. Reused by 07, 08, 09, 16 and later the editor's floor-plan
   mode.
8. Playwright spec `apps/web/e2e/rooms.spec.ts`: register a fresh user via the API,
   visit `/rooms` → onboarding appears once → route selection → quick configurator
   (320 × 360 cm) → save → lands on `/editor/…` (only assert the URL) → back to `/rooms`
   shows one room with one design; template route on a second fresh user; freeform: draw a
   4-corner room by clicking grid points and assert the area label; quota: a second room on
   the same user is refused and the plans page opens with the limit heading.

## Acceptance

- `pnpm lint && pnpm typecheck` at the root; `pnpm --filter @keyif/web test:e2e` (all
  specs, both projects) pass. api :3000 and web :5173 are already running — do not restart.
- No hardcoded strings; tr/en keys in sync. Nothing under `apps/api`, `apps/worker` or
  `packages/*` modified. Do not commit; set `Status: done` with a summary at the top.
