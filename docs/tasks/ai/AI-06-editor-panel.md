# AI-06 — Editor AI panel, `applyAiProposal`, per-slot alternatives

Status: implementation specification only, 2026-10-29. No code, dependency, migration or paid call is part of this document task. It implements step A7 of `AI-00-plan.md` (owner decision 5 and decisions 7 and 8) on top of AI-04 (`POST /designs/:id/ai/propose`, `POST /designs/:id/ai/accept`) as it exists in this worktree after the review fixes (`apps/api/src/ai/propose/**`, commit `cb7bc7a`), and reuses the web patterns of AI-05 (`apps/web/src/rooms/AiRoomDraftCard.tsx`, `aiDraft.ts`). File and line references were read in this worktree on 2026-10-29; every symbol marked **new** does not exist yet. Images (AI-11) and any vision stage are out of scope.

## Goal and scope

A user should not spend hours placing things by hand. In the room editor the user writes a prompt and a price band, picks a mode (`FULL_ROOM`, `PLACE_ONLY`, `PICK_ONLY`), waits for one proposal, reviews it layer by layer (floor, walls, baseboard, ceiling, doors and windows, lighting, furniture, appliances, textiles, curtains), keeps or removes single items or whole slots, can ask "başka öner" for one slot, and applies the result in **one undo step**, every new or moved item marked `origin: 'AI'`. The AI never moves the user's own items except in `PLACE_ONLY` with the explicit "benimkileri de düzenle" consent (owner decision 5; server rule `propose.service.ts:61`). The mobile app shows this same web editor in a WebView, so everything below must work at phone width with touch, a software keyboard and a suspended WebView.

In scope: the panel (idle, pending, review, error, applied), the client request building and retry rules, the editing lock, the review model and its merge function, the new store action `applyAiProposal(proposal, selection)`, the preview, per-slot alternatives, the `AI_ACCEPT` call, allowance display and upsell, the error mapping, three small server additions (`slots[].target`, an alternatives endpoint, an optional `applied` block on accept), i18n (tr and en), tests and the owner's phone checklist.

## Verified code and integration points

| Source | What AI-06 relies on |
| --- | --- |
| `apps/api/src/ai/propose/propose.controller.ts:21-44` | `POST /designs/:id/ai/propose` (`@HttpCode(200)`, `AiUserThrottlerGuard`, 5 per minute per user) and `POST /designs/:id/ai/accept` (no throttle, idempotent by receipt id). `@CustomerOnly()`, `AiErrorFilter`. |
| `propose.dto.ts:15-38` | Body: `requestKey` (`^[\x21-\x7e]{1,128}$`), `baseVersion` (int >= 0), `brief`, `priceBand {min,max}`, `mode`, `allowMoveManual?`, `pinnedProductIds?` (max 12, unique UUIDs), `scene?`. The web body limit is Express' default 100 kB (`apps/api/src/main.ts:15` sets none), the same ceiling `PUT /designs/:id` already lives under. |
| `propose.service.ts:55-145` | Order of effects: ownership, hash from the DTO only (`input-hash.ts:35-44`: `baseVersion`, `scene`, brief, band, mode, flag, sorted pins), **replay before the version check** (`:81`), `409 VERSION_CONFLICT` (`:84-86`), entitlement, `NOTHING_TO_PLACE` (`:97-99`), `BASELINE_BLOCKED`, `PINNED_*`, lease, replay again under the lease (`:119`), limits, pipeline, `finalize` (`:147-164`: one `consumeAiProposal` at `:161`, one receipt, allowance read back). `closeSignal` is honoured only before the first provider call (`:116`, `:127`). |
| `propose.types.ts:32-65` | `ProposalResponse`: `proposalId`, `replayed`, `designId`, `baseVersion`, `mode`, `summary {roomType, style[], title}`, `scene`, `aiItemIds`, `cost`, `band {min,max,proposalTotal,withinMax,belowMin,downgrades}`, `slots[] {slotId, layer, category, status PLACED\|PICKED\|FINISH\|UNPLACED, productId, variantId, itemIds, unitPrice, rationale {reason, note}\|null}`, `unplaced[]`, `warnings[]`, `unlitFixtureItemIds`, `usage`, `allowance {remaining}`. `layer` is one of `FLOOR WALL CEILING DOOR WINDOW LIGHTING APPLIANCE TEXTILE FURNITURE` (`propose.types.ts:22`, derived from the category tree, `vocabulary.ts:156-166`). `rationale.reason` is a closed enum (`:9`), `rationale.note` is server-sanitised or null (`sanitize.ts`). |
| `pipeline.ts:368`, `:523-534`, `:556-562` | In `PLACE_ONLY` + `allowMoveManual` the moved items are solver requests with `slotId: 'moved'`: they appear in `aiItemIds` and (when unplaced) in `unplaced[]` with `slotId: 'moved'`, but **not** in `slots[]`. Pinned products are slots `p1..pN`. `PICK_ONLY` rows have status `PICKED` and no `itemIds`. |
| `compose.ts:27-55`, `:33` | Finishes written into `proposal.scene`: `floor`, `ceiling` (key kept, `productId`/`variantId` added), `defaultWall` or one `walls[]` accent entry, `openings[]` (`productId`/`variantId`), `baseboard` (plain-paint key, height 0.1), `lighting.preset` and `fixtureItemId`. `:33` clears `scene.walls` whenever a non-accent wall pick exists (a review nit that stays; the client merge below does not copy that). |
| `packages/scene-engine/src/layout/candidates.ts:251` | The solver writes `origin: 'AI'` on every item it places or moves. `solve.ts:495` refuses to move `origin: 'MANUAL'` items unless `allowMoveManual`. |
| `packages/scene-schema/src/index.ts:232-253`, `:256-261`, `:287-293`, `:419-449` | `PlacementOriginSchema`, `PlacedItemSchema` (`origin` default `'MANUAL'`, `parentItemId` for surface guests), `MaterialRefSchema`, `CurtainRailSchema` (no link to curtain items), `SceneDocumentSchema`. |
| `apps/web/src/editor/editor.store.ts:131` `UNDO_DEPTH 30`; `:1750-1775` `commit()` (one `past` push, `dirty`, `lastChangeAt`, `validateEditorScene`); `:1777`, `:1874` `addItem`/`addBundle` (`origin: 'MANUAL'` at `:1795,:1866,:1941`); `:1990-2082` `replaceItem`; `:2320-2380` finish setters; `:2344` `addCurtainRail`; `:2458-2480` opening setters; `:2563` `setFixture`; `:2670` `undo`; `:2710` `markSaved`; `:458` `hangCurtains`; `:579` `validateEditorScene`; `:1184-1188` `VIEWER_ACTIONS` + `guardEditing`; `:2925-2929` the loop that wraps every non-viewer action with the `readOnly` guard; `:1376` `load`; `:1441` `addProducts`; `:1602` `openSheet`. | `commit()` is the only mutation path; the guard loop is the cheap place to add an editing lock. `Sheet` union `:118-130` has no AI value yet. |
| `apps/web/src/editor/chrome/ToolRail.tsx:86-148` | The rail is a column: `DropdownMenu` "Özelleştir" (48 px), `Fab` "Ürün ekle", `ZoomButtons` (96 px pill), at `right-3 top-[76px]` on phones. |
| `apps/web/src/editor/sheets/Sheet.tsx:20-62` | md and up: a 420 px floating panel left of the rail. Phone: `absolute inset-0 z-20`, a full-screen dim button (`:43`) that closes the sheet, a bottom card `max-h-[78%]`. The dim layer makes the existing sheet unusable as a preview surface (see "Preview"). |
| `apps/web/src/editor/EditorShell.tsx:134-145` (save pill, `disabled={!dirty \|\| saving}`), `:248-281` (rail and sheet rendering), `:313-324` (undo/redo), `:207-224` (validation pills via `groupIssues`/`issueText`, `issues.ts:11-40`) | Where the AI entry, panel and preview bar are mounted. |
| `apps/web/src/editor/EditorPage.tsx:17,67-100` | `AUTOSAVE_IDLE_MS` (2 min), `doSave`, the idle autosave effect keyed on `[dirty, lastChangeAt]`; `:83-84` `QUOTA_EXCEEDED` navigates to `/plans`. |
| `apps/web/src/editor/three/Viewport.tsx:74` and `FloorPlanView.tsx:23` | Both render from `useEditorStore((s) => s.scene)`; lights, shell, items and the plan all take that one `scene` value as a prop. |
| `apps/web/src/editor/editor.api.ts:122-141` `fetchProductsBatch` (100 ids per request, public, mobile asset mapping at `:144`), `:160-176` `useSaveDesign`; `surfaceProducts.ts:63` `editorProductIds(scene, room)` | Thumbnails, names and prices for the review; `:75` `productSurfaceRef`. |
| `apps/web/src/editor/sheets/CostSheet.tsx:11-38` `useCostSummary` | A client mirror of `summarizeCost` over the store products. |
| `apps/web/src/auth/auth.api.ts:11-21,58-65` | `useMe()` (`staleTime 60 s`, key `['me']`) carries `entitlements.aiEnabled`, `aiAllowanceRemaining`, `placementsPerDesign`, `plan.code`; `usePlans('END_USER')` carries `aiAllowance`. |
| `apps/web/src/api/client.ts:84-120` `api()` | Accepts `signal` (spreads `RequestInit`), refreshes once on 401 and replays the same body, throws `ApiError {statusCode, code, message, details}`, **exposes no response headers** (so `Retry-After` is not readable) and no timeout. `lib/errorText.ts:9-23` `toErrorText(t, error, scope)`: `<scope>.errors.<CODE>` then `apiErrors.<CODE>` then a status text. `components/ui/Toast.tsx:28` `showToast`. |
| `apps/web/src/rooms/aiDraft.ts:23-50`, `AiRoomDraftCard.tsx:48-90` | The AI-05 pattern reused here: a `RETRYABLE` code set, an error view `{text, retryable, reasons}`, `rooms.ai.errors.*` copy for the shared codes (already translated in `tr.json`/`en.json`, 19 codes), pending lock, retry through the normal submit path. |
| `apps/web/src/embed/EmbedHost.tsx:30-33,55,76-90`, `apps/mobile/src/editor/bridge.ts:40-52`, `useEditorBridge.ts:38-55` | `isSaveMutation` treats **any** react-query mutation whose variables carry a numeric `baseVersion` as a save (it feeds `editor/state.saving` to the app). The propose body has `baseVersion`, so it must not go through `useMutation`. `host/back` closes `store.sheet` first. A `nav` to `/plans` makes the app close the editor after a dirty-state confirm (`requestLeave`). |
| `apps/web/playwright.config.ts:27-28`, `e2e/curtain.spec.ts:1-12` | A `mobile` project (Pixel 7, 412 px) and a `desktop` project; canvas drags cannot be driven, DOM can. |

## Decisions

| # | Decision | Why |
| --- | --- | --- |
| D1 | One new `Sheet` value `'ai'`, opened from a **dedicated rail button** (sparkles, between "Özelleştir" and "Ürün ekle"), plus a floating status pill when the panel is closed while a request runs or a result is waiting. | Discoverability is the owner's goal; the rail has room (276 px from `top-[76px]`, bottom row starts near 572 px on a 640 px phone; verify on 360x640). |
| D2 | AI request state lives in its own store (`ai.store.ts`), not in the panel component and not in react-query. | The panel can be closed (host back button, rail) while the request runs; `useMutation` would also be mistaken for a save by `EmbedHost` (`isSaveMutation`). |
| D3 | **Lock editing** while a request is pending and while a result is under review; do not allow edits and discard. | A proposal is computed from the scene that was sent. An edit during the 10 to 60 s wait, or during review, makes the result stale; discarding it would silently throw away a charged proposal, and merging blindly could collide with the new edit. The lock is bounded (client timeout 90 s) and one tap ("Vazgeç") releases it in review. |
| D4 | **Pause every save while pending** (manual, Ctrl+S, autosave); allow saves during review. | A save bumps the design version (`designs.service.ts:219`, `version: { increment: 1 }`), and a same-key retry after a lost response with no receipt would then meet `VERSION_CONFLICT`. Review is safe because apply merges onto the current scene and does not depend on the version. |
| D5 | Apply = a **delta merge onto the current scene** (pure function `mergeAiProposal`), validated with `validateEditorScene`, committed once. It never replaces the scene with `proposal.scene`. | Handles the resume case (editor reloaded after the response), keeps user finishes the proposal would clear (`compose.ts:33`), supports keep/remove and swaps with one code path, and the preview uses the very same function. |
| D6 | `AI_ACCEPT` is sent **on apply** (right after the commit succeeded), not on save. | Accept means "the user took the proposal"; a save may never happen or happen much later, undo does not revoke it, the endpoint is idempotent by receipt id (`propose.service.ts:180-206`). |
| D7 | "Başka öner" is **not** a proposal call. It is a code-only alternatives lookup (no model call, no `ai_calls` row, no allowance, no lease) followed by a client-side in-place swap. | AI-04 has no single-slot entry; a Haiku re-run would be the full A1 to A6 pipeline (about $0.003 to $0.005, 1 allowance of 3 per month on the free plan). See "Başka öner". Owner decision O1. |
| D8 | Preview = **the same renderer with the merged scene substituted** (3D by default, one tap to the existing 2D plan). No ghost materials. | `Viewport.tsx:74` and `FloorPlanView.tsx:23` take one `scene`; substituting it is a two-line change in each, nothing new is rendered, and it works on phones as soon as the products are loaded. |
| D9 | A network failure or a client timeout is an **unknown outcome**: retry with the exact same body and `requestKey`; the body and key are persisted per design so an editor reload or a suspended WebView can fetch the finished proposal for free. | AI-04 replay (`propose.service.ts:81`) exists exactly for this; it works even after the design was saved again. |
| D10 | The AI entry is shown for every customer; when `aiEnabled` is false it is shown locked and opens the upsell state. | The free plan has AI (decision 8), so this only affects plans without it; showing it keeps the upsell visible. Owner decision O7. |

## 1. Entry, panel layout and states

**Entry.** `ToolRail.tsx` gets a `Fab` (`label=t('editor.ai.open')`, `Sparkles`, `active={sheet === 'ai'}`) between the dropdown and the "Ürün ekle" button, enabled in every camera mode, including `FLOOR_PLAN` (the plan is a valid preview surface; unlike "Ürün ekle", which is disabled there, `ToolRail.tsx:92,:140`). A small dot on the Fab shows `pending` (animated) or `review` (static). `EditorShell.tsx` renders `<AiSheet>` next to the other sheets (`:250-281`) when `!readOnly && !walking && store.sheet === 'ai'`, and `<AiStatusPill>` (top centre, under the notices, `:196-200` area) when `aiPhase !== 'idle' && store.sheet !== 'ai'`: "Öneri hazırlanıyor…" (pending) or "Önizleme · Uygula · Vazgeç" (review). `Sheet` type (`editor.store.ts:118-130`) gains `'ai'`; `ToolRail`'s `Tool` exclusion (`:22`) gains `'ai'`.

**Layout.** The panel reuses `Sheet` with two additive props: `modeless` (no dim layer; the wrapper becomes `pointer-events-none` and the card `pointer-events-auto`, so on phones orbit and pinch still reach the canvas) and `compact` (`max-h-[46%]` instead of `78%`, plus a drag handle that toggles 46 % and 78 %). The form and the error state use the normal modal sheet (`modeless` false); **pending and review use `modeless compact`** so the preview stays visible above the sheet. Desktop (md and up) is the existing 420 px floating panel for all states. The footer (totals and Apply/Vazgeç) is `sticky bottom-0` inside the scroll area, so it stays reachable above the keyboard and the safe-area inset. All tap targets are at least 44 px; text inputs use at least 16 px so iOS does not zoom on focus.

**States** (`ai.store.ts`, `phase`):

| State | Content | Leaves by |
| --- | --- | --- |
| `idle` (form) | Heading "Yapay zekâ ile tasarla"; allowance line; brief textarea (1 to 1200 characters, counter, three example chips); **price band** ("Eklenecek ürünler için bütçe": max required, min optional, quick chips 25.000, 50.000, 100.000, 250.000 TL; hint "Odadaki mevcut ürünler (X TL) bu bütçeye dahil değil", X from `useCostSummary`); **mode** as three radio cards; mode extras (below); "Öner" button (`loading` while sending); a one-line promise "Uygulamadan önce hiçbir şey değişmez." | submit, close |
| `pending` | Progress text (below), elapsed seconds, "Paneli kapat, arka planda sürsün" (the request keeps running), no cancel button (the server charges a finished proposal whatever the client does, D9). Editing locked (D3), save paused (D4). | success, error |
| `review` | Header (title `summary.title` as plain text, style chips from `summary.style`, room type), the layer groups, totals bar, warnings, unplaced, footer actions. Editing locked; preview shown. | apply, discard, "Yeniden öner" |
| `error` | Error view (table in section 7): text, optional detail lines, one primary action (retry same key / back to form / upsell / reload). | any action |
| `applied` | "Öneri uygulandı: N ürün, M kaplama." with **"Geri al"** (visible only while the apply commit is still the top of `past`, via `undo()`), "Yeni öneri iste", "Kapat". | close, new request |

**Mode extras.**
- `FULL_ROOM`: "Odandaki ürünlere dokunulmaz." No other control.
- `PLACE_ONLY` ("Sadece yerleştir"): a switch **"Benimkileri de düzenle"** (default off). Turning it on shows an inline confirmation (`Alert` warning) "Odandaki {{n}} ürünün yeri değişebilir. Ürünler silinmez ya da değişmez; tek adımda geri alabilirsin. AI'nın eklediği ürünler her zaman yeniden düzenlenebilir." with "Evet, düzenleyebilir" / "Vazgeç"; only the confirmed state sets `moveConsent`. Consent is per request: it resets to off on mode change and after every request. Below it a list "Yerleştirilecek ürünler (isteğe bağlı)" with an "Ürün seç" button that opens the catalog in a new `mode='pin'` (`CatalogSheet.tsx:13-36`: a product tap calls `onPin(product)` instead of `addItem`; objects only, `has3d`, not bundle, not SURFACE or opening products, which AI-04 refuses as `UNSUPPORTED_KIND`); at most 12, removable chips. "Öner" is disabled until there is at least one pin or a confirmed move consent (mirrors `NOTHING_TO_PLACE`).
- `PICK_ONLY` ("Sadece ürün seç"): "Kaplamalar uygulanır, mobilya ve diğer ürünler yalnızca listelenir."

**Progress text** (no streaming exists; the text is time-based and says so only in the copy "yaklaşık"): 0 to 6 s "Odanı ve isteğini okuyorum…"; 6 to 14 s "Ürünleri seçiyorum…"; 14 to 28 s "Yerleşimi hesaplıyorum…"; 28 to 60 s "Biraz uzun sürüyor, en fazla 1 dakika…"; over 60 s "Hâlâ çalışıyor. Paneli kapatsan da sonuç kaybolmaz." The thresholds are tuned after the live test (AI-04 records per-stage `durationMs`).

## 2. Request building, retries and the editing lock

**Body** (`buildProposeBody`, pure, new in `apps/web/src/editor/ai/ai.api.ts`):

```ts
{ requestKey,                       // new per click: crypto.randomUUID() when available, else `ai-${Date.now().toString(36)}-${random}` (the same fallback as editor.store.ts:774-778; insecure WebView origins have no randomUUID)
  baseVersion: editor.version,      // the saved version the editor's scene is based on, exactly as PUT sends it (EditorPage.tsx:74)
  brief,                            // trimmed, whitespace collapsed, 1..1200 chars (the textarea has maxLength 1200; the server clamps silently in `normaliseBrief`, `propose.service.ts:28-33`)
  priceBand: { min, max },          // whole TRY, 0 <= min <= max <= 10_000_000, max > 0
  mode,
  ...(mode === 'PLACE_ONLY' && moveConsent ? { allowMoveManual: true } : {}),   // never sent with another mode: 400 ALLOW_MOVE_ONLY_PLACE_ONLY
  ...(pins.length ? { pinnedProductIds: pins } : {}),
  scene: editor.scene }             // ALWAYS the current editor scene, saved or not
```

Always sending the editor's scene is the rule (not "only when dirty"): the editor repairs detached wall items on load (`editor.store.ts:1376-1395`), so what the user sees can differ from the stored scene, and the server hash and the solver baseline must be built from what the user sees. The body is deep-frozen (`structuredClone` + `Object.freeze`) and kept in the store as `request {requestKey, body, startedAt, attempts}`. A 200-item premium scene is about 50 kB, below the 100 kB body limit; a unit test builds the largest allowed scene (200 items, 150 captured edits) and asserts `JSON.stringify(body).length < 90_000`.

**Sending.** `api('/designs/:id/ai/propose', { method: 'POST', body, signal })` with an `AbortController` and a **90 s** timer (server deadline 60 s plus solve and finalize; AI-04 asks for at least 75 s). It is **not** a `useMutation` (D2). `editor/state.saving` therefore stays false while pending; a test in `EmbedHost.test.tsx` asserts it. The response is parsed with a small guard (`SceneDocumentSchema.safeParse(response.scene)`, array shapes) so a receipt written by an older server never crashes the panel; an unparsable response is the generic "öneri okunamadı" error, not retried with a new key (it is already charged).

**Retry rules** (all with the **same body object and key**):
1. **Network error, client timeout, JSON parse failure of the response** (outcome unknown): up to two automatic retries (after 2 s and 6 s, or at once when `document.visibilityState` becomes `visible` again after the WebView was suspended), then a manual "Tekrar dene". Copy: "Bağlantı koptu. Aynı istek yeniden deneniyor; hakkın iki kez harcanmaz."
2. **`AI_BUSY` (429)** on attempt 1: another AI request of this user (a text-to-room draft in another tab, or a proposal from another device) is running; show the error with a manual "Tekrar dene" that resends the same body and key. On attempt 2 or later the busy lease is most likely our own first request: poll the same key every 8 s, at most 8 times (about 64 s), with the pending text "İlk istek hâlâ sürüyor, bekleniyor…". The client cannot read `Retry-After` (`api()` exposes no headers), so the interval is fixed.
3. **`VERSION_CONFLICT` (409)** on a retry: the design was saved elsewhere (another tab or device) and no receipt exists. Show the existing `editor.conflict` text with the reload action (`EditorShell.tsx:191-203`); the old key is dropped.
4. **Any other server answer** (an HTTP error body) is a definitive outcome: nothing was charged (AI-04 debits only in `finalize`, `propose.service.ts:161`), the persisted request entry is deleted, and the next click generates a **new** key. `AI_IDEMPOTENCY_CONFLICT` should be impossible (we resend the identical body); if seen it is shown as a generic error and the key is renewed.
5. **Success** (`200`, replayed or not): store the proposal, clear nothing yet (see resume), update the allowance (below).

**Resume across reloads (D9).** Before the first send the store writes `localStorage['keyif.ai.pending.v1.<designId>'] = { requestKey, body, sentAt }` inside `try/catch` (private windows and blocked storage must only lose this convenience). The entry is deleted on apply, on discard, on a definitive error, and after 30 minutes. When the editor loads a design that has an entry, the panel's idle state shows a banner: "Yarım kalan bir öneri var. Getir (ücretsiz, hakkın tekrar harcanmaz)." The button resends the stored body unchanged; the server returns the stored proposal as a replay even if the design was saved since (the hash binds the stored `baseVersion` and scene, `input-hash.ts:35-44`). If the editor scene is no longer the scene in the body, the review shows a warning "Sahne öneriden sonra değişti" and applies through the delta merge (D5); nothing else differs.

**Editing lock (D3).** `editor.store.ts` gets `aiPhase: 'idle' | 'pending' | 'review'` and `aiPreview: SceneDocument | null`. The guard predicate at `:2925-2929` becomes `readOnly || aiPhase !== 'idle'`; actions in a new `AI_ACTIONS` set (`setAiPhase`, `setAiPreview`, `applyAiProposal`, `focusAiItem`) and `VIEWER_ACTIONS` (camera, zoom, measurement, walkthrough, `openSheet`) skip it, exactly like `readOnly` today, so selection, drags, moves, finish setters, `undo` and `redo` become no-ops while locked. `openSheet` additionally ignores every sheet except `'ai'` and `'cost'` while locked (`:1602`). The save pill and Ctrl+S: `EditorPage.doSave` returns early when `aiPhase === 'pending'` and the autosave effect adds `aiPhase` to its dependencies so the 2-minute timer is re-armed when pending ends (`:90-101`); `EditorShell` disables the save pill (`:139`) only while `aiPhase === 'pending'` (saving during review is allowed, D4) and disables the undo/redo `Fab`s (`:315,:320`) whenever `aiPhase !== 'idle'`; the status text (`:87-91`) shows "AI önerisi bekleniyor" while pending. `beforeunload` is unchanged (the resume entry makes a reload harmless).

## 3. Result review

**Data.** On `success` the store collects `editorProductIds(proposal.scene, room)` plus every `slots[].productId` and `fetchProductsBatch` them in parallel (`editor.api.ts:122-141`; chunks of 100), then `addProducts` so the viewport, the validator and the cost mirror know them. A failed batch shows "Ürün bilgileri alınamadı" with a retry (no spend, the proposal stays in the store). A product with `available === false` is rendered struck through and cannot be kept (`save` would refuse it). Names, thumbnails and variant names come from the batch; **unit prices come from `slots[].unitPrice`** (they are what the server budgeted) and are shown as `unitPrice x itemIds.length` for objects.

**Groups** (pure `buildReview(proposal, current scene, products)` in `aiReview.ts`; order is the owner's list):

| Group (tr) | Rows | Toggle controls |
| --- | --- | --- |
| Zemin | `slots` layer `FLOOR` (status `FINISH`) | `floor` |
| Duvarlar | layer `WALL`; label "Tüm duvarlar" or "Duvar N" from `slots[].target` | `defaultWall` / one `walls[]` entry |
| Süpürgelik | **derived** row when `proposal.scene.baseboard` differs from the current one ("Süpürgelik: <renk>, 10 cm") | `skipBaseboard` |
| Tavan | layer `CEILING` | `ceiling` |
| Kapı ve pencereler | layers `DOOR`, `WINDOW`, one row per opening ("Duvar 2 · pencere") | `openings[]` entry |
| Aydınlatma | layer `LIGHTING` rows plus a **derived** "Işık modu: <preset>" row when `lighting.preset` differs | items / `skipLightPreset` |
| Mobilya | layer `FURNITURE` | items |
| Beyaz eşya ve cihazlar | layer `APPLIANCE` | items |
| Tekstil ve dekor | layer `TEXTILE`, category not `perde` | items |
| Perdeler | layer `TEXTILE`, category `perde` (the rail rides along, see merge) | items |
| Taşınan ürünlerin | `aiItemIds` that already exist in the current scene (only `PLACE_ONLY` + consent) | one toggle per item: off = the item keeps its old place |
| Seçildi, yerleştirilmedi | `PICKED` rows (`PICK_ONLY`) | none; see below |
| Eklenemeyenler | `unplaced[]` (including `slotId: 'moved'`) | none |

A slot row shows thumbnail (40 px), product name, variant name, category, `rationale.reason` as a chip through i18n ("Stile uygun", "Renge uygun", "Ölçüye uygun", "Fiyata uygun", "Malzeme", "Tamamlayıcı", "Diğer"; `OTHER` shows no chip) and, when present, `rationale.note` as **plain text** (React text node, never HTML, 80 characters at most, shown under the chip). Pinned slots (`p1..`) show "Senin seçtiğin ürün" and cannot be swapped. A slot with `count > 1` is a collapsible row: the switch toggles the whole slot, the expanded lines toggle single items (`removedItems`). Each group header shows the kept subtotal and a "Tümünü kaldır / ekle" switch. Switches are `role="switch"`, 44 px, the whole row is the hit target.

**Totals bar** (sticky): `Önerilen: X TL · Bütçe: Y TL`, a bar, and `Toplam tasarım: Z TL`. X is computed on the client from the **merged preview scene**: `cost(merged).total - cost(current).total` through a pure `costOf(scene, products, room)` extracted from `useCostSummary` (`CostSheet.tsx:11-38`), so it follows every toggle and swap; `proposal.band` supplies `min`, `max`, `belowMin`, `downgrades` ("Bütçe için N ürün daha ucuz bir seçenekle değiştirildi", with the product names). `belowMin` shows "Alt sınırın altında kaldı; yeniden önerebilirsin." The band never disables Apply (the server proved `<= max`; removals and filtered swaps only lower it).

**Warnings and blockers.** The panel validates the merged preview with `validateEditorScene` (`editor.store.ts:579`) on every selection change. New BLOCK issues versus the current scene disable "Uygula" and show the first two through `issueText` (`issues.ts:11-25`), which can happen when a moved item is reverted into the place an AI item took, or when the user's scene changed since the request (resume). Item quota: when `merged.items.length` exceeds `entitlements.placementsPerDesign.limit`, "Uygula" is disabled with "Planında bu tasarım için en fazla {{limit}} ürün var; {{n}} ürünü çıkar." (`save` would answer `QUOTA_EXCEEDED`, `designs.service.ts:200`). `proposal.warnings` are listed with `editor.issues.<CODE>` (existing keys, `issueText`'s fallback is the engine message); `REPAIR_SKIPPED` shows only when `unplaced` is non-empty ("Yerleşim iyileştirmesi atlandı; bazı ürünler yerleşemedi.").

**Unplaced reasons** (`UnplacedCode`, `propose.types.ts:11-16`) are shown as category + one short sentence (tr): `NO_FIT` "Odada yeri bulunamadı", `BLOCKED` "Başka ürüne ya da kapıya çakışıyor", `WALKWAY_BLOCKED` "Yürüme yolunu kapatıyor", `SEARCH_LIMIT` "Uygun yer bulunamadı", `NO_SUPPORT` "Üzerine konacağı bir yüzey yok", `NO_WINDOW` "Odada pencere yok", `NO_WALL` "Uygun duvar yok", `NO_MATCH` "Bu bütçede uygun ürün bulunamadı", `NO_USABLE_ASSET` "3B modeli olan ürün yok", `NOT_SELECTED` "Yapay zekâ uygun ürün bulamadı", `OVER_BUDGET` "Bütçeye sığmadı", `STALE_PRODUCT` "Ürün bu arada değişti", `QUOTA_ITEMS` "Plan ürün sınırı nedeniyle çıkarıldı", `ANCHOR_NOT_ALLOWED`, `INVALID_RELATION`, `DEPENDENCY_*`, `UNKNOWN_PRODUCT`, `FIXED_ITEM`, `DEPENDENCY_CYCLE`, `BASELINE_BLOCKED` "Yerleştirilemedi" (generic). Unknown codes fall back to "Yerleştirilemedi".

**`PICK_ONLY` rows.** Surfaces and opening products are in the scene and apply like any finish. Picked furniture, lighting and appliances are rows with an "Ekle" button (`addItem`, the existing manual add; origin `'MANUAL'` because the AI did not place it) and a group action **"Hepsini yerleştirt"** that returns to the form with mode `PLACE_ONLY` and the picked object product ids pre-filled as pins (a new request: one allowance; the confirm text states it).

**Actions.** "Uygula" (primary), "Vazgeç" (releases the lock and the preview, clears the resume entry; the proposal stays charged, so a confirm "Öneri silinecek; hakkın geri gelmez." appears when the user kept at least one item), "Yeniden öner" (opens the form with the same inputs; confirm "Yeni bir öneri 1 hak harcar (kalan N)."). Tapping a row calls `focusAiItem(id)`, which sets `hoveredItemId` to the first item of the row so the existing hover outline highlights it in the preview (`PlacedItemMesh.tsx:94`); nice to have, dropped if the outline does not render on touch.

## 4. "Başka öner" for one slot

**Decision (D7, owner decision O1): a code-only alternatives lookup plus a client swap. It is not a proposal call, costs no model call and no allowance.**

| | Alternatives lookup (chosen) | Haiku re-run for one slot (not built) |
| --- | --- | --- |
| Entry | new `POST /designs/:id/ai/alternatives` (section 8, S2) | would need a "slot hint" on `propose` (AI-04 left it "for a later revision", `AI-04-propose-pipeline.md` "Out of scope", and the DTO has no such field) |
| Model cost | none, no `ai_calls` rows, no lease | A1, A3, A4, A5 (about 4 calls, $0.003 to $0.005) |
| Allowance | **none** | 1 of 3 (free) or 50 (premium) per month, plus counts toward the 10 attempts per day |
| Placement | in place: the item keeps its position, wall and rotation | a new relation round, may move the item |
| Quality | ranked by code (style overlap, price closeness): no model taste | model-chosen |

The limits that still apply: the route throttle (`AiUserThrottlerGuard`, 20 per minute per user), the receipt requirement (only the owner of a stored proposal for this design can call it), and the DB cost of one `candidatesFor` (at most 5 pages, `candidate-query.service.ts`). An unlimited number of presses is therefore free for the user and for the AI budget.

**Flow.** A swappable row (not pinned, not `PICKED`, status `PLACED` or `FINISH` with a product) has a "Başka öner" button. It calls `alternatives({requestKey, slotId, exclude: [seen ids], maxUnitPrice, limit: 3})`, where `maxUnitPrice` is the row's current unit price plus the remaining headroom per unit: `(band.max - addedTotal) / quantity + currentUnitPrice` (client computed; an object's quantity is its kept item count, a surface's quantity is the area or litres via the same `summarizeCost` the cost mirror uses). The panel shows up to 3 alternatives as small cards (thumbnail from `fetchProductsBatch`, name, unit price, `+/- delta TL`); each card was **trial-swapped on the client** before being offered: `computeReplacement(room, previewScene, products, itemId, product)` (a pure core extracted from `replaceItem`, `editor.store.ts:1990-2082`, which then calls it and commits; behaviour unchanged) for every item of the slot, then `validateEditorScene`; a card that fails either shows "Bu yere sığmıyor" and is disabled, not hidden. "Daha fazla" asks again with the shown ids in `exclude`. Choosing a card sets `selection.swaps[slotId] = {productId, variantId: null}`; `variantId` is always `null` for a swap (the base product), as `replaceItem` does (`:2048`). Surface and opening slots swap the `MaterialRef` (`productSurfaceRef`, `surfaceProducts.ts:75`) or the opening finish product with no geometry check. A swap keeps the slot's toggle state, resets its `removedItems`, and the row shows "Değiştirildi · geri al".

## 5. `applyAiProposal(proposal, selection)` and the merge

**Types** (`apps/web/src/editor/ai/ai.types.ts`, new): `AiProposal` = the `ProposalResponse` shape with `scene: SceneDocument`; `AiSelection = { removedSlots: ReadonlySet<string>; removedItems: ReadonlySet<string>; skipBaseboard: boolean; skipLightPreset: boolean; swaps: Readonly<Record<string, {productId: string; variantId: string | null}>> }`.

**`mergeAiProposal({ current, proposal, selection, room, products }) => SceneDocument`** (pure, `mergeProposal.ts`; used by the preview on every change and by the store action):

1. Start from `current`. `new items` = `proposal.scene.items` with an id in `aiItemIds` and not in `current.items`; `moved items` = ids in `aiItemIds` that are also in `current.items`.
2. **Items.** A new item is kept when its slot (found through `slots[].itemIds`) is not in `removedSlots` and its id is not in `removedItems`. A new item that belongs to no slot is dropped. Dropping an item also drops every kept AI item whose `parentItemId` points at it, to a fixpoint (a lamp on a removed table). A moved item is kept (moved to the proposal's pose, `origin: 'AI'`) unless it is in `removedItems`, then it stays exactly as in `current` (origin untouched, `MANUAL`).
3. **Swaps.** For each swapped slot, each of its kept items goes through `computeReplacement` against the scene built so far; a failure throws `AiMergeError('SWAP_FAILED')` (the panel prevents it by trial-swapping, so this is a defensive path; apply is refused with "Değişiklik uygulanamadı").
4. **Finishes** (slots with `status: 'FINISH'` not in `removedSlots`, positioned through `slots[].target`, section 8 S1): `FLOOR` sets `floor`; `CEILING` sets `ceiling`; default wall sets `defaultWall` and **keeps the current `walls[]`** (the proposal's `walls: []` from `compose.ts:33` is not copied); an accent wall upserts its `walls[]` entry by `wallIndex`; an opening upserts its `OpeningFinish` by `openingId` keeping the current `style` and `color`. A swap replaces the proposal's `productId`/`variantId` with the swapped one.
5. **Baseboard** and **lighting.** `proposal.scene.baseboard` is applied unless `skipBaseboard`; `lighting.preset` unless `skipLightPreset`. `lighting.fixtureItemId` = the proposal's when that item exists in the result, else the current one when it still exists, else `null`. `lighting.fixtures` entries of items that no longer exist are removed (as `replaceItem` does at `:2069-2078`).
6. **Curtain rails.** A rail present in the proposal and not in `current` is kept only when a kept curtain item hangs on it (same wall index and `along` inside `[offset - 0.3, offset + length + 0.3]`, the predicate of `hangCurtains`, `editor.store.ts:470-472`, which is exported for this); existing rails are never touched. The result then goes through `hangCurtains` so a swapped curtain sits on its rail.
7. Nothing else in `current` is modified: `capturedEdits`, `structureFinishes`, `lighting.exterior`, existing items, existing rails.
8. If nothing differs the function returns `current` itself (identity), so the caller can detect "nothing selected".

**Store action** (`editor.store.ts`, new, in `AI_ACTIONS`): `applyAiProposal(proposal, selection): PlacementResult<{ itemIds: string[]; finishCount: number }>`:
1. Refuse (no state change) with a reason key when `readOnly`, `proposal.designId !== designId`, or `aiPhase === 'pending'`.
2. `merged = mergeAiProposal(...)`; `merged === scene` is `editor.ai.nothingSelected`; a missing product in `products` is `editor.ai.productsMissing`; `AiMergeError` is `editor.ai.swapFailed`.
3. `validateEditorScene(room, merged, products, validationBaseline, surfaceValidationBaseline)`; any BLOCK that the current scene does not already have is `editor.ai.blocked` with the issue list. The item quota is checked by the panel before the button is enabled (the store does not know the plan).
4. **One** `get().commit(() => merged)` (`:1750`): one `past` push, so one `undo()` (`:2670`) restores the previous scene exactly. `commit` already marks dirty, so the normal 2-minute autosave or the save pill persists it through `PUT /designs/:id`, whose rules the server already checked (`AI-04` e2e case 1). No per-field setter is called (that would be many undo steps).
5. After the commit: `set({ aiPhase: 'idle', aiPreview: null, selectedId: null })`. Returns `{ok: true, value}`.

`AiSheet` then (outside the store, so the store action stays synchronous and testable): shows the `applied` state, `showToast(t('editor.ai.applied'))`, clears the resume entry, and **fire-and-forgets `POST /designs/:id/ai/accept {requestKey, applied: {itemCount, totalTry}}`** (one retry after 5 s on a network error or 5xx; a 404 or 4xx is ignored). A failure never blocks or reverts the apply. Undo does not revoke accept, and a partially applied proposal is still one accept. The accepted counts come from the selection (`applied.itemCount` = kept items, `totalTry` = the client's X), so the admin "AI uses" count equals accepted proposals while the metadata shows what was really taken (server change S3).

## 6. Preview

`editor.store.ts` holds `aiPreview`; the panel sets it to `mergeAiProposal(...)` (memoised, recomputed on every toggle or swap) and clears it on apply, discard and error. `Viewport.tsx:74` and `FloorPlanView.tsx:23` change to `useEditorStore((s) => s.aiPreview ?? s.scene)`; the cost mirror, validation pills and save keep reading the real `scene`, so the top-right total keeps showing the current design while the totals bar shows the preview figure. While the preview is active a banner at the top of the viewport reads "Önizleme — henüz uygulanmadı" with the panel's Uygula/Vazgeç, and the existing 3D-or-plan switch (`CameraMenu`, `setCameraMode`) is the only extra control: on touch devices (`isTouchFirst()`, `lib/device.ts`) the panel offers a chip "Plan görünümü (hızlı)" because 20 new GLBs can be heavy on a phone (`fetchProductsBatch` already maps to `mobileGlbUrl`, `editor.api.ts:144`). Chosen because it is the simplest thing that works on phones: nothing new is rendered, undo is not involved (no commit until Apply), and the preview and the applied result are produced by the same function so they cannot differ. Not done: translucent ghost materials (would need `PlacedItemMesh.tsx`, 1441 lines, per-item material overrides); AI items are told apart only by the row highlight and the panel list.

## 7. Allowance, upsell and errors

**Allowance display.** The idle form shows "Bu ay kalan öneri hakkı: **N**" (and "/ T" when `usePlans('END_USER')` knows the current plan's `aiAllowance`), from `useMe().entitlements.aiAllowanceRemaining`. The cost line says "Başarılı her öneri 1 hak harcar; hata olursa harcanmaz." After every success (replayed or not) the store sets `['me']` data to `allowance.remaining` and invalidates it. A replay shows "Önceki öneri getirildi, hakkın tekrar harcanmadı."

**Upsell.** Allowance 0 (`aiAllowanceRemaining <= 0`, or a `403 QUOTA_EXCEEDED` with `details.action === 'ai.propose'`) disables "Öner" and shows a card: "Bu ayki öneri hakkın bitti. Premium planda ayda {{n}} öneri var." (`n` = the cheapest paid END_USER plan's `aiAllowance` from `usePlans`; for a premium user at 0 the card says "Hakkın yenilenince tekrar dene" with no CTA). `aiEnabled === false` or `403 FEATURE_NOT_IN_PLAN`: "Yapay zekâ asistanı planında yok." with the same CTA. The CTA "Planları gör" on the web opens `/plans` in a **new tab** (`window.open(..., 'noopener')`) so unsaved work is not lost; embedded (`isEmbedded()`), it calls `navigate('/plans', { state: { reason: 'quota' } })`, which `EmbedHost` turns into the `nav` message the app already maps (`mapWebPathToRoute`, `bridge.ts:40-45`); the app asks "kaydedilmemiş değişiklik" before closing the editor (`useEditorBridge.ts:38-55`). `/plans?reason=quota` copy ("Ücretsiz planın sınırına ulaştın") is reused (owner decision O6).

**Error mapping** (`aiErrors.ts`, new; the structure of `aiDraft.ts:23-50`; `toErrorText(t, error, 'editor.ai')` first, then `apiErrors.*`). Retry column: S = retry the same key, N = new key on the next click, X = no retry. The codes `AI_BUSY`, `AI_DAILY_LIMIT`, `AI_USER_BUDGET_EXCEEDED`, `AI_RATE_LIMITED`, `RATE_LIMITED`, `AI_BUDGET_EXCEEDED`, `AI_UNAVAILABLE`, `AI_NOT_CONFIGURED`, `AI_TIMEOUT`, `AI_ABORTED`, `AI_REFUSAL`, `AI_OUTPUT_FAILED`, `AI_INPUT_TOO_LARGE`, `AI_INTERNAL`, `FEATURE_NOT_IN_PLAN` already exist under `rooms.ai.errors` in `tr.json` (the draft card) and are copied to `editor.ai.errors` with propose-specific wording.

| Code (HTTP) | tr copy | en copy | Retry |
| --- | --- | --- | --- |
| network, client timeout, unreadable body | Bağlantı koptu. Aynı istek yeniden deneniyor; hakkın iki kez harcanmaz. | Connection lost. Retrying the same request; you are not charged twice. | S (auto x2, then button) |
| `VALIDATION_FAILED` 400 (`details.rule` `PRICE_BAND`; array details) | Bütçeyi ve açıklamayı kontrol et. | Check the budget and the description. | N |
| `NOTHING_TO_PLACE` 400 | Yerleştirilecek ürün yok. Bir ürün seç ya da "Benimkileri de düzenle"yi aç. | Nothing to place. Pick a product or enable "Rearrange my items too". | N |
| `SCENE_INVALID`, `SCENE_ROOM_MISMATCH` 400 | Tasarım verisi okunamadı. Sayfayı yenile. | The design could not be read. Reload the page. | X, reload |
| `PAYLOAD_TOO_LARGE` 413 | İstek çok büyük. Bazı ürünleri çıkarıp tekrar dene. | The request is too large. Remove some items and retry. | N |
| `FEATURE_NOT_IN_PLAN` 403 | Yapay zekâ asistanı planında yok. | The AI assistant is not in your plan. | X, upsell |
| `QUOTA_EXCEEDED` 403, `details.action` `ai.propose` | Bu ayki öneri hakkın bitti. | You have used this month's proposals. | X, upsell |
| `QUOTA_EXCEEDED` 403, `details.action` `design.place` | Bu tasarım plan ürün sınırında ({{limit}}). Bir ürünü çıkar ya da planını yükselt. | This design is at your plan's item limit ({{limit}}). | X, plans |
| `NOT_FOUND` 404 | Tasarım bulunamadı. | Design not found. | X |
| `VERSION_CONFLICT` 409 | Bu tasarım başka bir yerde değiştirildi. | This design was changed elsewhere. | X, reload |
| `AI_IDEMPOTENCY_CONFLICT` 409 | İstek çakıştı. Tekrar dene. | The request clashed. Try again. | N |
| `AI_BUSY` 429 | Başka bir yapay zekâ isteğin çalışıyor. Bitince tekrar dene. | Another AI request of yours is running. Try again when it finishes. | S |
| `AI_DAILY_LIMIT` 429 (`details.limit`) | Bugünkü deneme sınırına ulaştın (günde {{limit}} deneme; başarısız denemeler de sayılır). Yarın tekrar dene. | You reached today's attempt limit ({{limit}} per day, failed attempts count). Try tomorrow. | X |
| `AI_USER_BUDGET_EXCEEDED` 429 | Bu ayki yapay zekâ kullanım sınırına ulaştın. Gelecek ay tekrar dene. | You reached this month's AI usage limit. Try next month. | X |
| `AI_RATE_LIMITED`, `RATE_LIMITED` 429 | Çok sık istek gönderdin. Biraz bekleyip tekrar dene. | Too many requests. Wait a moment and retry. | N after wait |
| `AI_ABORTED` 408 | İstek yarıda kesildi. Tekrar dene. | The request was cut short. Try again. | N |
| `AI_REFUSAL` 422 | Bu açıklamadan öneri çıkaramadım. Farklı kelimelerle anlat. | I could not make a proposal from this description. Rephrase it. | N |
| `AI_INPUT_TOO_LARGE` 422 | Açıklama ya da tasarım çok büyük. Kısaltıp tekrar dene. | Too much input. Shorten it and retry. | N |
| `AI_OUTPUT_FAILED` 502 | Yapay zekâ geçerli bir yanıt veremedi. Hakkın harcanmadı. | The AI could not give a valid answer. You were not charged. | N |
| `AI_TIMEOUT` 504 | Yanıt çok uzun sürdü. Hakkın harcanmadı; tekrar dene. | The answer took too long. You were not charged; try again. | N |
| `AI_UNAVAILABLE`, `AI_NOT_CONFIGURED` 503 | Yapay zekâ şu anda yanıt vermiyor. Biraz sonra tekrar dene. | The AI is not responding. Try again later. | N |
| `AI_BUDGET_EXCEEDED` 503 | Yapay zekâ bu ay için geçici olarak kapalı. | The AI assistant is paused for this month. | X |
| `AI_INTERNAL` 500 | Beklenmeyen bir hata oluştu. Biraz sonra tekrar dene. | Something went wrong. Try again later. | N |
| `AI_PROPOSAL_FAILED` `details.reason`: | | | |
| `BASELINE_BLOCKED` 422 | Tasarımında çakışan ürünler var; önce onları düzelt. (kırmızı uyarılar editörde) | Your design has overlapping items; fix them first. | X |
| `PINNED_UNUSABLE` 422 (`details.products`) | "{{name}}" yapay zekâ ile kullanılamıyor ({{neden}}). | "{{name}}" cannot be used by the AI ({{reason}}). | N |
| `PINNED_OVER_BUDGET` 422 | Seçtiğin ürünler bütçeyi aşıyor ({{pinnedTotal}}). Bütçeyi artır. | Your chosen products exceed the budget. | N |
| `TOO_MANY_ITEMS` 422 | Çok fazla ürünü yeniden düzenlemeye çalışıyorsun (en fazla 64). | Too many items to rearrange (max 64). | N |
| `BUDGET_TOO_LOW` 422 (`details.minimumTotal`) | Bu bütçeyle gerekli ürünler karşılanamıyor. En az {{min}} gerekli. [Bütçeyi {{min}} yap] | This budget cannot cover the essentials. At least {{min}} is needed. | N |
| `NO_CANDIDATES` 422 | Bu açıklama ve bütçeyle uygun ürün bulamadım. Bütçeyi artır ya da açıklamayı değiştir. | No suitable products. Raise the budget or change the description. | N |
| `NOTHING_PLACED` 422 | Hiçbir ürün yerleştirilemedi. Oda dar olabilir ya da bütçe yalnızca kaplamalara yetti. | Nothing could be placed. | N |
| `TOO_LARGE`, `SAVE_RULES`, `RETRIES_EXHAUSTED`, `COST_CAP` 422/502 | Öneri hazırlanamadı. Hakkın harcanmadı; tekrar dene. | The proposal could not be prepared. You were not charged. | N |
| `WALL_TIME` 504 | Öneri çok uzun sürdü. Hakkın harcanmadı; tekrar dene. | The proposal took too long. You were not charged. | N |

Notes: "hakkın harcanmadı" is true for every row (AI-04 debits only in `consumeAiProposal`, `propose.service.ts:161`), but failures after the first model call **do** count toward `AI_PROPOSAL_DAILY_ATTEMPTS` (default 10), which `AI_DAILY_LIMIT` says. `NOTHING_PLACED` after two paid calls for a band that only funds finishes is the existing AI-04 behaviour (review nit left open); the copy tells the user what to change. `AI_ABORTED` is mostly seen when the client closes before the first model call.

## 8. Server additions (AI-04 amendments owned by AI-06)

All three are small, additive and backward compatible with stored receipts. They are part of this task's implementation, with tests.

- **S1 `slots[].target` (optional).** `ProposalResponseSchema` (`propose.types.ts:46-51`) gets `target: { surfaceTarget?: 'FLOOR'|'WALL'|'CEILING'; accentWallIndex?: number; openingId?: string }` on `slots[]`, `.optional()` so receipts stored before it parse. `pipeline.ts` `respond()` (`:556-562`) fills it from the `PlanSlot` (`surfaceTarget`, `accentWallIndex`, `openingId`). Without it the client could only guess which wall slot is the default wall and which the accent, and which opening a door slot belongs to.
- **S2 `POST /designs/:id/ai/alternatives`** (new `AiAlternativesService` + a second route on `AiProposeController`; `@CustomerOnly()`, `AiUserThrottlerGuard` + `@Throttle({default: {limit: 20, ttl: 60_000}})`, `AiErrorFilter`). Body `{ requestKey, slotId, exclude?: uuid[] (max 40), maxUnitPrice?: number > 0, limit?: 1..4 (default 3) }`. Rules: `designs.owned`; the caller's receipt for `requestKey` whose snapshot `designId` equals `:id` (else `404`, as `accept`); the slot must exist, must not be pinned (`p\d+`, `400 SLOT_PINNED`) and must have a `productId`; the plan must have `aiEnabled` (the allowance is not checked and not touched). Builds a `CandidateSlot` from the slot (category; `kind` SURFACE for layers FLOOR/WALL/CEILING with `target.surfaceTarget`; opening context from `target.openingId`; `roomType` from `summary.roomType`; `priceMin: 0`, `priceMax: maxUnitPrice ?? 1.5 x current unit price`), calls `candidateQuery.candidatesFor(slot, {room, limit: 20})`, drops `exclude` and the current product, ranks by (a) overlap of `style` tags with `summary.style` and with the current product's tags (read once through `pinnedFor([currentId])`), (b) smaller `|price - current price|`, (c) id, and returns `{ alternatives: [{ productId, name, kind, unitPrice, variants: [{id, name, price}], dimsM?, allowedAnchors?, assetVersion?, priceUnit? }], more: boolean }`. **No provider call, no ledger row, no lease, no allowance**; the response never contains model text. Errors: `404 NOT_FOUND`, `400 VALIDATION_FAILED | SLOT_PINNED`, `403 FEATURE_NOT_IN_PLAN`, `429`.
- **S3 `accept` body.** `AcceptDto` (`propose.dto.ts:34-37`) gains optional `applied?: { itemCount: int 0..200, totalTry: number >= 0 }`; `accept()` (`propose.service.ts:180-206`) stores them in the event `metadata` (`itemCount`, `totalTry`) when present, else the proposal-level values as today. Idempotency by receipt id is unchanged (the first call wins).

## 9. Mobile (WebView) behaviour

- **Same code, no protocol change.** `protocol.ts` (`web/src/embed/protocol.ts`, mirrored in `apps/mobile/src/editor/protocol.ts`) is unchanged. `editor/state.saving` is unaffected (D2). Leaving the editor with the native close button while pending or in review loses nothing: the resume entry (section 2) fetches the proposal for free next time; the app's own "kaydedilmemiş değişiklik" confirm applies only to a dirty scene.
- **Back button.** `EmbedHost` closes `store.sheet` first (`EmbedHost.tsx:82-83`): back closes the AI panel and leaves the request or the review running; the status pill (section 1) shows it. Back with no sheet leaves the editor as today.
- **Suspension.** iOS may freeze a backgrounded WebView; the fetch then fails or times out on return. The retry rules treat it as an unknown outcome and replay the same key on `visibilitychange`. The 90 s client timeout is longer than the server's 60 s deadline plus solve, so a slow success is not mistaken for a failure.
- **Keyboard and layout.** The brief textarea is inside the scrolling sheet; the footer button is sticky above the safe area; inputs are 16 px; the sheet's `max-h` uses `dvh` where available so the software keyboard does not push the footer off-screen (verify on iOS and Android, checklist items 6 and 7).
- **Touch.** 44 px switches, no hover-only controls, no drag in the panel except the optional sheet handle (also operable by tap), the preview relies on the existing orbit/pinch (the sheet is modeless).
- **Upsell.** `nav` to `/plans` (already built, `BUILT_ACTIONS`, `bridge.ts:12-17`).
- **No mobile code change is required** for v1. An optional follow-up is a `reason=ai` plans variant (owner decision O6).

## 10. Files

New (web): `apps/web/src/editor/ai/ai.api.ts` (types, `newRequestKey`, `buildProposeBody`, `proposeRequest`, `alternativesRequest`, `acceptRequest`), `ai.store.ts` (phase machine, retries, resume), `aiErrors.ts`, `aiReview.ts` (`buildReview`, `costOf` consumer), `mergeProposal.ts`, `ai.types.ts`, `apps/web/src/editor/sheets/AiSheet.tsx` (+ `AiForm`, `AiPending`, `AiReview`, `AiAlternatives`, `AiError`, `AiStatusPill`), `apps/web/src/editor/ai/__fixtures__/proposal.full-room.json` (a contract fixture, below).

Edited (web): `editor.store.ts` (Sheet `'ai'`, `aiPhase`, `aiPreview`, `AI_ACTIONS`, guard predicate, `openSheet` restriction, `applyAiProposal`, extracted `computeReplacement`, exported `hangCurtains`), `chrome/ToolRail.tsx`, `EditorShell.tsx`, `EditorPage.tsx`, `three/Viewport.tsx:74`, `FloorPlanView.tsx:23`, `sheets/Sheet.tsx` (`modeless`, `compact`), `sheets/CatalogSheet.tsx` (`mode='pin'`), `sheets/CostSheet.tsx` (extract pure `costOf`), `i18n/locales/tr.json` and `en.json` (`editor.ai.*`, identical key sets, a test asserts it as for `rooms.ai`).

New/edited (api): `propose.types.ts`, `pipeline.ts` (S1), `alternatives.service.ts`, `alternatives.dto.ts`, `propose.controller.ts` (S2), `propose.dto.ts`, `propose.service.ts` (S3), specs for each, `ai.module.ts` (provider).

## 11. Tests

**Store action (Vitest, no DOM; `editor.store.test.ts` patterns).**
1. `applyAiProposal` with everything selected: exactly one `past` entry added, `undo()` once restores a scene deep-equal to the original; new items and moved items have `origin: 'AI'`; existing items not in `aiItemIds` are untouched (`MANUAL` stays).
2. Slot removal drops its items; item-level removal keeps the rest; removing a host drops its AI guests (`parentItemId`), to a fixpoint; removing the curtain slot drops the new rail; keeping it keeps the rail; an existing rail is never removed.
3. Finishes: floor/ceiling/default wall/accent wall/opening finish applied from the matching `target`; the user's existing `walls[]` survive a default-wall change; `style`/`color` of an opening finish survive; `skipBaseboard` and `skipLightPreset` honoured; `fixtureItemId` falls back correctly; `lighting.fixtures` of removed items are gone.
4. Moved items (`PLACE_ONLY` + consent): kept = new pose and `origin: 'AI'`; reverted = old pose and `origin: 'MANUAL'`; a revert that creates a BLOCK is refused with no commit.
5. Refusals leave state untouched: `readOnly`, wrong `designId`, nothing selected, missing product, a new BLOCK, `aiPhase === 'pending'`.
6. Drift (resume): an item the user added after the request stays, the merge validates, a collision is refused.
7. Lock: while `aiPhase !== 'idle'`, `addItem`, `moveItem`, `setFloor`, `select`, `undo`, `redo`, `openSheet('floor')` are no-ops; camera actions, `openSheet('ai')` and `applyAiProposal` work; `aiPreview` does not touch `scene`, `past`, `dirty`.
8. `computeReplacement`: the existing `replaceItem` tests stay green unchanged; wall, ceiling, surface and fixed-height items.
9. `mergeAiProposal` is pure (inputs frozen with `Object.freeze` deep; no mutation) and returns `current` by identity when nothing changes.

**Review and request logic.** `buildReview`: layer order, derived baseboard and light rows, the curtain group, moved group, `PICKED` and `unplaced` rows (`slotId: 'moved'`), pinned slots not swappable; totals recompute per toggle with `costOf`. `buildProposeBody`: always includes the editor scene; `allowMoveManual` only with `PLACE_ONLY` and consent; consent resets; `requestKey` matches `^[\x21-\x7e]{1,128}$` with and without `crypto.randomUUID`; the body of a retry is deep-equal and the same object as the first (the hash-relevant fields never change between attempts); a 200-item scene body is under 90 kB. `ai.store`: success path and allowance update (`['me']` cache), replay shows the "getirildi" note, network failure retries twice with the same key then stops, `AI_BUSY` polls only after attempt 1, `VERSION_CONFLICT` drops the key, a definitive error clears the resume entry and the next click uses a new key, storage errors do not break the flow, the resume banner resends the stored body unchanged, 30-minute expiry. Every code in the error table has a tr and an en string (the test enumerates `ERROR_CODES` and walks both locale files) and the two files have identical `editor.ai.*` key sets.

**Panel component tests (Vitest + jsdom, `CatalogSheet.test.tsx` pattern: `vi.mock('../../api/client')`, `fetchProductsBatch` mocked, no network).** Form validation (empty brief, max below min, max 0); `PLACE_ONLY` disables "Öner" without a pin or consent; the consent confirmation sets the flag only after "Evet"; pending shows progress text, disables save and undo, `Paneli kapat` keeps the request; review switches update totals, a row note renders as text (a note containing `<img onerror>` is escaped); Uygula disabled on a BLOCK, on the item quota, and enabled otherwise; Uygula calls `applyAiProposal` once and then `accept` with `applied` counts (fake timers for the single retry); "Başka öner" shows trial-swapped cards, a non-fitting card disabled, choosing one changes the total; allowance 0 shows the upsell instead of the button; every error row renders its copy and its action; a saved design (version bump) during review does not block apply.

**Server (API).** S1: `slots[].target` filled for floor, default wall, accent wall, door and window slots and absent on object slots; an old stored snapshot without it still replays. S2: owner-only (another user 404), receipt required, pinned slot `400`, `exclude` honoured, price cap honoured, deterministic ranking, **zero `ai_calls` rows and zero provider requests** (the fake provider's counter), the allowance unchanged, the throttle metadata present. S3: `applied` stored in the event metadata, repeat accept stays one event, absent `applied` keeps today's metadata. **Contract fixture:** `proposal.full-room.json` is produced from the API e2e response shape; an API spec parses it with `ProposalResponseSchema` (reading the web file by path, precedent `vocabulary.spec.ts` for `materials.ts`) and a web test parses it with the web guard, so the two sides cannot drift.

**Playwright (`apps/web/e2e/ai-panel.spec.ts`, `mobile` and `desktop` projects).** `page.route` mocks `**/ai/propose`, `**/ai/alternatives` and `**/ai/accept` with the contract fixture (a real room and design are created through the API as in `panels.spec.ts:1-40`; no model call, no cost). Cases: open the panel from the rail on both projects; fill the form and see the pending text; the review lists the groups; toggle an item and see the total change; the preview banner appears and the save pill stays disabled while pending; Uygula adds N items (assert through the DOM: the item count text `editor.placements` and the running total) and one tap on undo restores the count; allowance 0 shows the upsell; on the `mobile` project the sheet is `modeless` (a tap on the canvas area is not swallowed by a dim layer: assert the dim button is absent) and the footer is inside the viewport at 412 x 915 and 360 x 640. Canvas drags cannot be driven (see `curtain.spec.ts:1-12`), so 3D placement itself is covered by the store tests, not here. Add `data-testid` hooks: `ai-fab`, `ai-sheet`, `ai-review-row-<slotId>`, `ai-total`, `ai-apply`, `ai-preview-banner`.

**Maestro.** The editor is a WebView; `editor-spike.yaml` only opens it and the canvas is not addressable, so a Maestro flow `apps/mobile/e2e/maestro/editor-ai.yaml` is limited to: sign in, open a design in the editor, tap the sparkles button by accessibility label ("Yapay zekâ"), assert the panel title, type a brief, and assert that the pending text appears (the propose endpoint pointed at a stub API in the test environment). The full flow is the owner's manual checklist below; Maestro is a smoke test, not the gate.

## 12. Manual phone test (owner, via the QA artifact)

Preconditions: a phone build with the WebView editor, a test account on the free plan with allowance 3, a design with a room that has a door and a window, a catalogue with floor, wall, sofa, lamp, curtain products, the API reachable.
1. Open the editor. The sparkles button is visible, 48 px, not overlapping the zoom pill or the bottom row (also on a small phone).
2. Tap it: the form opens as a bottom sheet; the allowance line shows 3.
3. Type a brief; counter works; tap "Öner" with an empty budget: refused with a message.
4. Enter a budget; choose "Tam oda"; tap "Öner". The pending text changes over time; the editor, undo and save are inert; closing the panel with the app's back button leaves a "Öneri hazırlanıyor" pill and the request continues.
5. The review appears with the preview visible above a half-height sheet; orbit and pinch still work on the 3D view; the "Plan görünümü" chip switches to the 2D plan.
6. Open the keyboard in the form (before sending) and check the "Öner" button stays reachable; repeat in review with the alternatives list.
7. Rotate to landscape: the sheet is still usable.
8. Switch a furniture slot off: the total and the preview change; switch a whole group off and on.
9. Tap "Başka öner" on the sofa: three cards, some may say "Bu yere sığmıyor"; choose one: the preview shows it in the same place.
10. Tap "Uygula": a toast, the 3D scene shows the items, the running total at the top changed, the save pill says "Kaydedilmemiş değişiklikler".
11. Tap undo **once**: the whole proposal disappears and the scene is as before.
12. Redo, then wait for the autosave (2 minutes) or tap Save: it saves without "PLACEMENT_BLOCKED".
13. Mode "Sadece ürün seç": surfaces apply, products are listed with "Ekle"; "Hepsini yerleştirt" returns to the form in "Sadece yerleştir" with the products pinned.
14. Mode "Sadece yerleştir" with two of your own manually placed items: without the switch the button is disabled; turn the switch on: the confirmation appears; send; moved items are listed under "Taşınan ürünlerin"; revert one; apply; undo once.
15. Start a request and immediately put the app in the background for 30 seconds, then return: the request completes or retries automatically; the allowance dropped by exactly 1.
16. Start a request, kill the app, reopen the editor: the "Yarım kalan öneri" banner appears; "Getir" shows the proposal and the allowance does not drop again.
17. Turn on flight mode just before sending: the error offers a retry; turn it off and retry: one allowance used.
18. Use the 3 allowances: the 4th shows the upsell card and "Planları gör" opens the plans screen (the app asks about unsaved changes first).
19. A very small budget: "Bütçeyi X yap" works and the allowance does not drop on `BUDGET_TOO_LOW`.
20. A brief the model refuses or nonsense text: a friendly message, no allowance used.
21. Turkish and English interface language: no raw keys; every message in the chosen language.
22. Light and dark system themes (the web app has one theme today): text readable.
23. Remove an item the AI placed, move another by hand after applying: the origin chip/behaviour is normal; save and reload keep both.
24. Repeat the whole flow on a second device with the same account: the busy message is shown if a request is still running there.

## 13. Out of scope

Images in the brief and the KVKK consent (AI-11, owner decision 6); any vision judge (AI-09); translucent ghost rendering; a Haiku-backed "başka öner" (needs an AI-04 slot hint and spends an allowance); showing AI provenance chips on items (the data is there: `origin: 'AI'`); native Maestro coverage of the canvas; changing mobile code (an optional `reason=ai` plans variant); server-side decoupling of `compose.ts:33`; the other AI-04 review nits.

## Plan corrections

1. **A7 `applyAiProposal(proposal)` gets a `selection` and merges, it does not replace.** The plan has keep/remove per slot, so the action takes `(proposal, selection)` and applies a delta to the current scene (D5). It also covers moved items, rails and the baseboard/lighting rows, which are scene fields and not slots.
2. **"Başka öner" does not re-run A3 to A6.** The plan says it re-runs the pipeline for one slot; that would be 4 model calls and an allowance per tap, and AI-04 has no slot entry (it deferred a "narrowed slot hint"). It is a free code-only lookup plus an in-place client swap (D7, O1).
3. **`AI_ACCEPT` is written on apply, not on save**, with the kept counts (D6, S3); AI-04's own text left the trigger to this task.
4. **Editing is locked during pending and review (D3), saves are paused during pending (D4).** The plan does not say; the AI-04 contract (replay by exact body, hash from the DTO) is what makes the lock cheap and a discard unnecessary.
5. **AI-04 needs `slots[].target` (S1).** The response cannot tell a default wall slot from an accent wall slot or name the opening of a door slot, which the review needs.
6. **Preview is the real renderer with a substituted scene (D8)**, not a new ghost layer; and the AI panel needs a modeless phone sheet because `Sheet` dims the whole viewport (`Sheet.tsx:43`).
7. **The propose request must not be a react-query mutation**: `EmbedHost.isSaveMutation` would report it to the app as a save because its variables contain `baseVersion` (`EmbedHost.tsx:30-33`).
8. **Resume across reloads** (localStorage entry per design) is added because the WebView can be suspended or killed during the 10 to 60 s a proposal takes, and a new click would otherwise be charged twice.
9. **`compose.ts:33` clears the user's accent walls when a default wall is proposed.** The client merge keeps them, so the preview's cost can differ slightly from `proposal.cost`; the panel therefore shows its own total and uses `proposal.band` only for `min`, `max` and downgrades.
10. **Pinned products in `PLACE_ONLY` need a catalogue pick mode** (`CatalogSheet mode='pin'`); AI-04 accepts only OBJECT, non-opening, non-bundle products, which the picker filters.

## Owner decisions needed

- **O1. "Başka öner":** code-only, free, in-place swap, three alternatives per tap, ranked by code (recommended), or Haiku-backed (1 allowance and about $0.003 to $0.005 per tap, needs an AI-04 slot hint, may move the item).
- **O2. Lock editing during pending and review** (recommended) or allow edits and discard the result.
- **O3. Preview is full-fidelity 3D with a one-tap 2D plan, no translucent ghost** (recommended), or fund a ghost material pass in `PlacedItemMesh`.
- **O4. Pinned products in `PLACE_ONLY` in v1** (adds the catalogue pick mode), or v1 only offers "benimkileri de düzenle" and pinning follows later.
- **O5. "Yeniden öner" and "Hepsini yerleştirt" each cost a new allowance**; the confirm dialogs say so. OK?
- **O6. Upsell target:** reuse `/plans?reason=quota` (no mobile change, recommended) or add `reason=ai` copy in web and app.
- **O7. Show the AI button locked when the plan has no AI** (recommended) or hide it as the room-draft card does.

## Acceptance criteria

- The rail button opens the panel on desktop (floating 420 px) and on a 360 px phone (modeless bottom sheet); form, pending, review, error and applied states exist with tr and en copy and every AI error code has a message.
- One request per click with a fresh `requestKey`; every retry sends the identical body and key; an editor reload or WebView suspension never charges twice (replay); a definitive error never leaves a stored entry; the propose call is invisible to `editor/state.saving`.
- During pending and review no scene mutation, undo or save can happen; the preview never changes `scene`, `past` or `dirty`.
- `applyAiProposal` produces exactly one undo step; every new or moved item is `origin: 'AI'`; user-owned items move only with the confirmed `PLACE_ONLY` consent and a reverted move restores the original item; no BLOCK issue and no quota breach can be committed; the saved result is accepted by `PUT /designs/:id`.
- Keep/remove works per group row, per item and per swap, and the preview, the totals and the applied scene come from the same `mergeAiProposal`.
- "Başka öner" makes no model call, writes no `ai_calls` row and consumes no allowance (asserted in the API spec).
- `AI_ACCEPT` is written once per applied proposal with the applied counts; failures of that call never affect the editor.
- All new tests pass without a network or key; existing editor, store, EmbedHost and API propose tests stay green.

## Verification commands (implementation stage only; not run for this docs task)

```sh
pnpm --filter @keyif/web typecheck
pnpm --filter @keyif/web test -- src/editor src/embed
pnpm --filter @keyif/api typecheck
pnpm --filter @keyif/api test -- src/ai
pnpm --filter @keyif/scene-engine test
pnpm --filter @keyif/web test:e2e -- e2e/ai-panel.spec.ts --project=mobile --project=desktop
```

## Owner decisions (2026-10-29)

- **O1 "Başka öner":** code-only alternatives (`POST /designs/:id/ai/alternatives`) with an in-place client swap. No model call, no ledger row, no allowance.
- **O2 Editing:** locked while a proposal is pending and while the result is under review; unlocked on Apply or Cancel. Saves are paused only while pending.
- **O3 Preview:** full-fidelity 3D with the merged scene, one-tap switch to the 2D plan; no ghost material.
- **O4 Pinned products in PLACE_ONLY:** not in v1. PLACE_ONLY in v1 rearranges existing items ("benimkileri de düzenle"); a catalogue pin mode is a later item.
- **O5 "Yeniden öner" / "Hepsini yerleştirt":** each costs 1 allowance; the confirmation dialog says so and shows the remaining count.
- **O6 Upsell:** reuse `/plans?reason=quota` (web new tab; WebView `nav` message).
- **O7 No-AI plans:** the AI rail button is shown locked with an upsell, not hidden.
