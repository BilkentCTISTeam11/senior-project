# AI-13: text-to-room draft in the native mobile configurator

Status: rev 2 (2026-11-02), architect review AI-13-spec-review.md (approve with changes) resolved below. Owner request during the phone test: "mobil uygulamaya da ekle".

## Problem

AI-05 (text → room draft, `POST /api/v1/rooms/ai/draft`) exists only in the web configurator
(`apps/web/src/rooms/AiRoomDraftCard.tsx`, `aiDraft.ts`, wired in `RoomConfiguratorPage.tsx`). The native mobile
"New room → Build room" screen (`apps/mobile/src/app/rooms/configurator.tsx`) has no such entry, so a phone user
cannot describe a room in text. The editor AI panel works on mobile only because the editor is a WebView.

## Goal

Same behaviour as the web card, native, in the mobile configurator. No API change. No allowance debit (drafts
never debit; 20/day limit stays server-side).

## Scope

1. **API call** (`apps/mobile/src/rooms/rooms.api.ts`): `draftRoom(input)` → `POST /api/v1/rooms/ai/draft`. The AI
   endpoints are not in `@keyif/api-client`'s generated paths (regeneration is a separate pre-PR step), so use the
   same `client` with a narrow cast or the client's raw fetch, typed with local `AiRoomDraftInput` /
   `AiRoomDraftResponse` interfaces copied from `apps/web/src/rooms/rooms.api.ts`. Errors must surface as
   `ApiError` with `code`, `statusCode`, `details` (same as other mobile calls through `unwrap`).
   `createConfiguredRoom` gains optional `structures?: RoomStructure[]`, sent only when non-empty.
2. **Pure helpers** (`apps/mobile/src/rooms/aiDraft.ts`): port of web `aiDraft.ts` — `AI_TEXT_MIN 3`,
   `AI_TEXT_MAX 2000`, `aiDraftError` (retryable set, `ROOM_DRAFT_INVALID` reasons from `details`),
   `describeNotice`, `currentStructures` (reanchor + validate; `dropped`, `hidden`), `isAiOpening`,
   `keepFittingAiOpenings`, plus `draftToForm(response)` that returns the mode (`RECT`→quick, `POLYGON`→freeform),
   name, ceiling, width/depth or polygon (CCW), openings with ids `ai-open-<n>`, and structures. Error text: mobile's
   existing error-text helper if one exists, else `t('rooms.ai.errors.<CODE>')` → `t('apiErrors.<CODE>')` → generic.
   Server English `message` is never shown.
3. **Card** (`apps/mobile/src/rooms/AiRoomDraftCard.tsx`): shown above the mode chips only when
   `me.entitlements.aiEnabled === true` and no room has been created yet (`createdRoom` null). Contents as web:
   title + body, multiline `Field` (maxLength 2000, counter `n / 2000`), units choice (auto / m / cm, reuse
   `Choice`), submit button (disabled under 3 chars or while pending, label "Hazırlanıyor…" while pending),
   overwrite confirm when the form is dirty, error block with reasons and retry for retryable codes, result block
   (summary, hint, assumptions, warnings, notes, structure chips, dropped/hidden warnings). While pending the rest
   of the form is non-interactive (`pointerEvents="none"`), and save is disabled.
4. **Configurator wiring** (`apps/mobile/src/app/rooms/configurator.tsx`):
   - apply: set mode, name, ceiling/width/depth text (via `formatLength`), quick openings or freeform
     `{points, closed: true}` + openings, clear server error state, `setSelected(undefined)`, remember the draft's
     structures `{items, polygon, mode}`; dirty becomes true (leaving asks to discard) but the card's own
     "overwrite?" check compares against the signature of the last applied draft, like web.
   - Geometry edits: existing behaviour clears freeform openings on edge resize; keep AI openings that still fit
     (`keepFittingAiOpenings`), like web. Quick width/depth edits keep openings (validated as today).
   - Save sends `currentStructures(...).items` with the room.
   - Tapping "Build room" with a 9.73 × 5.70 m polygon from the draft must fit the canvas (FloorPlanCanvas already
     fits the document bounds — verify).
5. **OPENING type**: drafts can contain `type: 'OPENING'` (plain opening, swing NONE, sill 0). Mobile
   `OpeningEditors` shows a swing choice for any non-WINDOW type; for OPENING show neither swing nor sill. Header
   label `configurator.OPENING` exists already (capture corrections use it). `validateOpenings` must accept
   OPENING with swing NONE (it does) and the quick-mode "add/remove window" button must not count OPENING as window.
6. **Strings** (`apps/mobile/src/i18n/locales/tr.json`, `en.json`): `rooms.ai.*` subset copied from web
   (title, body, textLabel, placeholder, counter, units*, submit, working, retry, overwrite.*, resultHint,
   assumptionsTitle, warningsTitle, notesTitle, assumptions.*, warnings.*, invalid.*, errors.*, structures.*,
   structureKinds.*, compass.*, fields.*, reasons.*). Same Turkish copy as web; the mobile file's existing key
   layout decides the exact parent key — no collisions with existing `rooms.*` keys.
7. **Tests** (jest, `apps/mobile/src/__tests__/`):
   - `aiDraft.test.ts`: draftToForm for RECT and POLYGON; error mapping (VALIDATION_FAILED min/max, ROOM_DRAFT_INVALID
     reasons, retryable vs not, unknown code fallback, server message not shown); currentStructures dropped/hidden.
   - `configuratorScreen.test.tsx` additions: card hidden when `aiEnabled` false; submit → mocked response fills
     quick mode fields and openings; polygon response switches to freeform closed; save sends structures; dirty
     form asks before overwrite; pending locks save.

## Out of scope

- API, editor AI panel, web.
- Interior walls/columns editing in the configurator (ClickUp z8tj1hu3jb).
- Regenerating `packages/api-client` (pre-PR step).

## Checks

`pnpm --filter mobile exec tsc --noEmit`, `pnpm --filter mobile test` (all green), lint on touched files. Manual:
phone dev client (Metro 8093) → New room → Build room → AI card → desc-v2 text → polygon with 5 openings → save →
editor opens.

## Review resolution (rev 2) — these override the sections above

1. Timeout: mobile aborts every request at 20 s (`apps/mobile/src/api/nativeFetch.ts`). Add a per-request override
   (e.g. an `X-Client-Timeout-Ms` header that `withTimeout` reads and strips before sending); the draft call uses
   130 000 ms. `NETWORK_ERROR` and status 0 are retryable for the draft. Abort the request when the screen unmounts.
2. Call through `client.POST` with a narrow path cast + `unwrap` (keeps auth/refresh); never raw fetch.
3. Errors: no shared helper on mobile. Use `rooms.ai.errors.<CODE>` → `rooms.ai.errors.generic`; list every AI code
   the web lists plus `NETWORK_ERROR`, `VALIDATION_FAILED` ({{min}}–{{max}}), `RATE_LIMITED`, `FEATURE_NOT_IN_PLAN`.
4. Notice params: point `type` and `wall` lookups at `configurator.<TYPE>` and `configurator.wallNumber`
   (add `configurator.OPENING` if missing in either locale).
5. Canvas: FloorPlanCanvas is fixed 40 px/m on a 15 × 12 m grid. Applying a draft must remount the canvas
   (key includes a draft serial) and the canvas must fit a document larger than the grid (extend grid/scale to
   bounds) so rooms up to 30 × 30 m are visible. Keep tap-to-add-corner behaviour unchanged for empty freeform.
6. Edge resize: keep fitting AI openings only when `signedArea(next) > 0`; otherwise clear all (wall numbers change).
7. Multiline: add a multiline variant of `Field` (height 120, top-aligned, internal scroll, counter); sending only
   via the button; verify no double keyboard shift on iOS.
8. OPENING: hide swing, show sill (drafts may give sill up to 1.5 m); `validateOpenings` keeps swing NONE for it.
9. Apply resets `tool='select'`, `selected`, `lengthText`, `serverEdges`, `serverPolygonInvalid`,
   `serverOpeningIds`, `error`, and replaces the default quick door (a draft with no openings has no door — that is
   the draft's choice). In quick mode hide the "remove window" toggle when AI openings are present.
   Structures are not drawn on the canvas in this task (chips only). Tests also cover the design-retry path and
   tr/en key parity for `rooms.ai`.
