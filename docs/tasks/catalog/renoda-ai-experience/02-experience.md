# Renoda AI | Assistant experience specification

**Draft for design and engineering · 18 December 2026**  
[Turkish plan](00-plan-tr.md) · [Click-through in Turkish](studio.html) · [Architecture](01-architecture.md) · [Acceptance](03-acceptance.md)

**Product promise.** The user can see the room, understand the proposed change, control what may change and recover the previous version. No user should need to understand a “proposal”, select an internal solver or remember whether the previous screen saved the scene.

The [interactive concept](studio.html) illustrates the core editor decision and several failure states. It uses the archived lounge coordinates, one measured offline alternative and a separate scripted [dining example](studio.html#dining). Its upholstery and materials are illustrative. No photorealism, model output, authorization, deployment or live save is implied. Requirements marked **proposed** describe the product implementation, including flows beyond the demo.

## 1 · What the current screens do

Browser pass using the actual Chrome-rendered web components in plan view, TR locale, reduced motion, mocked authenticated HTTP and SSE, email and prices from synthetic fixtures. Used the length of a recorded reply, injected an explicit budget of ₺90,000 and a warning into the existing `proposal.full-room.json` fixture. The fixture uses illustrative pricing. [Visibility data](evidence/review-inputs.json) measures clipping against viewport and scroll ancestors. No inference about finger taps, real devices, screen readers, customer frequency or trained-model accuracy.

| CSS viewport | Current container | CTA visible on card arrival | First review, visible/total scroll height, developer block hidden | Apply / quality warning visible |
|---|---|---:|---:|---:|
| 1440 × 900 | 420 px modal | 0% | 659 / 3013 | 100% / 0% |
| 1280 × 720 | 420 px modal | 0% | 479 / 3013 | 100% / 0% |
| 768 × 1024 | 420 px modal | 0% | 783 / 3013 | 100% / 0% |
| 390 × 844 | 725 px bottom sheet | 0% | 426 / 3049 | 100% / 0% |
| 360 × 740 | 646 px bottom sheet | 0% | 347 / 3065 | 100% / 0% |

Repeated with developer alternatives visible and with only that Vite flag hidden inside the controlled browser. In the latter check, the CTA was still below the fold about 2.5 s after arrival. Scrolling finds it. “En yeniye git” exists. In the developer view on the smallest viewport the apply control was about 75% visible. No production build was deployed or measured.

**Before screens.** [Mobile entry](evidence/390x844-home.png) · [Card before scrolling](evidence/390x844-room-card-2s.png) · [Review entry](evidence/390x844-review.png) · [Warning after scrolling](evidence/390x844-floor.png) · [Desktop review](evidence/1280x720-review.png) · [Standalone](evidence/1440x900-standalone.png).

| Current surface / source under `apps/web/src/` | Problem | Decision |
|---|---|---|
| `assistant/FloatingAssistant.tsx:11–15,180–205`, `assistant/AssistantPage.tsx:10–27` | Global launcher, full page and editor have different context. Shared history alone cannot guarantee an open scene. | Make the active room explicit, transfer a thread pointer intentionally, verify owner and revision on handoff. |
| `editor/chrome/ToolRail.tsx:187–199`, `editor/ai-panel/AiPanel.tsx:67–145` | Re-entry goes home. Desktop modal with focus trap makes the canvas unavailable while the user judges placement. At 768 px it consumes 55% of the width. | Restore active thread or pending snapshot. Use a docked region beside the canvas at sufficient widths. Reserve a true modal for a blocking decision. |
| `assistant/Assistant.tsx:293–355,902–963`, `AiPanelHero.tsx` | Hero, history, entry cards, suggestions and composer compete for space. The scroll anchor can leave the action after a long answer out of sight. | One compact header, one turn stream, one decision area. When the user is at the end, surface the latest decision. When reading older text, show a pinned “Öneriyi gör”. |
| `editor/ai-panel/AiPanel.tsx:21–60,132–145`, `editor/sheets/{AiSheet,AiReview}.tsx` | Review strip duplicates actions already in the review. The hero and optional developer UI displace the decision. The helper sheet phase map does not govern every enclosing panel. | Use a single outcome summary and one primary action. Developer diagnostics behind a dev-only disclosure outside the main path. |
| `assistant/DesignCards.tsx:229–259`, `editor/useChatPlacement.tsx:364–375` | Room card exists before generation. Submission and completed placement are different states. | “Tasarım isteği hazır” → “Oda planı hazırlanıyor” → “Önizleme” → “Kaydedildi”. Never indicate completion on submit. |
| `editor/alternatives/DesignAlternativesPanel.tsx:39–130,186–250` | Raw diagnostic details and independently scrollable choices are expensive to read. | Integrate a grouped comparison inside the original turn, retaining the existing server verification and mutual exclusion. |
| `assistant/ApplyFooter.tsx:30–77`, `editor/ai-panel/interactionLog.ts` | Partial approval and Undo exist. Availability, timing and consequences differ by route. | Present the same labels and disable stale actions. Reuse the correct route's transaction. Keep the exact undo boundary explicit. |

## 2 · Proposed information architecture

### One assistant, three entry contexts

**Everywhere.** Consistent brand, history, composer, attachment consent, message actions and human-readable outcomes. Preserve the existing Turkish default patterns and EN translations. Keep technical mode selection under a settings disclosure. Always show actual credit cost and the action it pays for before a billable request. Credits and spending on products occupy separate rows.

**Home, search and product detail.** Use the floating entry. Show selected product and variant if known. Answer questions, compare dimensions, show why an option was shortlisted and when fit is unknown. No direct room mutation here. “Odamda dene” asks the user to pick an authorized design or opens the previously confirmed design. Carry product and variant IDs, version, variant-specific price, quantity and the original request. If the current pins interface cannot preserve the variant, ask for explicit reselection before generating. Recheck price, availability and geometry. A product detail question alone starts no room generation.

**Full page `/assistant`.** Wide screens use a 256 px history rail, reading column capped at 760 px and an optional 320 px product/room context drawer when space permits. On narrow screens, put history behind a labelled button. The empty state depends on context. Without a room, ask “Ne arıyorsun?” with “Ürün karşılaştır”, “Ölçülerimi kontrol et” and “Oda seç”. With a room, show the design name and a clear “Editörde aç” handoff. Preserve draft and scroll on return. Do not imply a thread has current geometry merely because the title names the room.

**Editor.** One AI entry toggles the existing room conversation. New room state shows “Bu odada ne yapmak istersin?” with at most three relevant tasks. Empty room — “Bir düzen tasarla”, “Tarz seç”, “Ürün bul”. Furnished room — “Mevcutları düzenle”, “Yerleşimi incele”, “Ürün ekle”. Selected object — contextual chip “Kanepe seçili ×” with “Taşı”, “Benzerini bul”, “Yerini koru”. Selection is a reference hint. A lock must be explicit and server-enforced. Hide inapplicable suggestions. Keep the rail entry compact in walking, embedded and read-only contexts according to existing capabilities.

**Mobile host.** Validate the web layout both in a browser and under the existing native bridge (`apps/mobile/src/editor/useEditorBridge.ts`, `apps/mobile/src/embed/`). Preserve safe-area insets, back navigation and unsaved-change prompts. No independent native placement flow is proposed.

### Adjacent screens and content handoff

- **Room creation.** `pages/RoomConfiguratorPage.tsx:424–462` and `rooms/AiRoomDraftCard.tsx:39–78` handle a separate draft before there is a saved design. Keep shape, dimensions, openings, dropped structures, source and confirmation in the room form. “Odanın ölçülerini kontrol et” and then “Odayı oluştur” precede furnishing. A form draft cannot grant permission to spend design credits or place products.
- **Product page.** Respect the fixed mobile order bar registered at `pages/ProductPage.tsx:426`. Place the assistant launcher above it with an inset, hide it inside the fullscreen viewer. Hand off exact variant, quantity and return path. For size questions show known width, actual measured space, uncertainty and “Odamda kontrol et”. No commerce event follows from a placement preview.
- **Attachments.** Preserve `editor/sheets/BriefPhotosField.tsx:25–67` consent, per-form state, revocation and image removal. Show the purpose of a file before upload. A reference photo can guide a palette. It cannot establish dimensions, budget or permission to replace furniture. Retain draft text across interruptions without persisting private media.
- **Continuity.** Render an active-room chip only with an authorized snapshot. On navigation distinguish unsent, pending, rejected, applied and undone. Replace stale actions with an explanation and recovery. Never reuse approval for another room. History and model choice belong in the assistant header. Selection and locks stay adjacent to content.

### Size and composition

| Available editor width | Editor arrangement | Interaction |
|---|---|---|
| ≥ 1100 px | Side-by-side canvas and 384–416 px assistant dock. Header 56–64 px. Preserve the real plan camera, fit the free canvas rectangle. | Pan, zoom, orbit, select and compare remain available when permitted. Editing during preview invalidates its approval. Collapse restores prior camera. |
| 768–1099 px | 336–360 px dock if it leaves ≥ 480 px of canvas. Otherwise use bottom-sheet behavior. | Fit the scene again after the transition without resetting orientation. Offer “Planı büyüt” and a compact return handle. |
| < 768 px or constrained height | Snaps at approximately 20%, 46%, and up to 88% of usable viewport. Review starts near half-height. Use content minimums and reserve the decision footer. | Plan, old/new switch and essential warning remain visible together for a normal review. Explicit tap or drag can expand details. In landscape or keyboard mode use the usable visual viewport and compact controls. |

The numbers are design targets. Preserve readable content and the safety warning at large font sizes. If both cannot fit, expand the sheet and provide an accessible “Planı göster” return. Never truncate a material warning or hide it below an enabled primary action. Use one scrolling region per surface with top and bottom insets. Avoid pinned controls covering transcript text.

### Visual language

- Reuse `apps/web/src/styles.css:11–52` and the installed Bricolage Grotesque display face, Inter/system for text. Warm `ink-50` page, near-white work surface, `ink-950` headings, `emerald-600` primary action, quiet sage selection. Copper highlights proposed movement or a measured difference. Keep red for a blocked state. Use icon + text as well as colour.
- 4 px grid. 8 px icon gaps, 12 px related controls, 16 px cards, 20–24 px panel padding, 24–32 px sections. Reserve organic texture for the room view. No decorative hero in an active review. Gentle border, one shallow shadow for floating controls, 12–18 px radii, pills for filters and context only.
- Heading 22–28 px, chat body 16/24 px, controls 14–16 px, metadata 13/18 px with tabular numerals. At least 44 × 44 CSS px per action. Verify text contrast at 4.5:1 or higher for normal text, 3:1 for non-text controls. Prefer the darker existing green for white label contrast. Keep actual Turkish dotted letters, currency, pluralization and decimal comma.
- Order the header by assistant identity, room name, save status, history and collapse. Put new chat, settings and credit explanation in overflow. Never lose the last pending decision when switching away.
- Compare actual furniture geometry when assets are known. Label schematic, failed model and estimated measurements. In plan mode use a dashed previous footprint, a solid proposed one and one contextual dimension. In 3D use the same camera and lighting for both states. Move labels to a list when they would obscure an object. No decorative universal design score.
- Restrained 140–200 ms changes, reduced-motion fallback, no auto-orbit, typing animation or artificial delays. Make camera controls and comparison available with keyboard equivalents.


## 3 · Proposed interaction specification

### Which decision belongs on which turn?

| Intent | First response and permission | After action |
|---|---|---|
| Advice only | Explain the observed issue with “Planda göster”. Show uncertainty and units. Any change requires a new, scoped action. | No write or inferred preference. |
| “Kanepeyi 30 cm geri al.” | If the frame or seat is ambiguous, highlight candidates and ask once. Otherwise show the affected object, displacement, protected references, cost if applicable and one “Kanepeyi taşı”. | Same card shows inline progress. A complete, verified result within the approved scope with no further approval requirement applies atomically, followed by “Geri al”. No second approval or surprise tab. |
| “Masayı cama ortala, çevresine dört sandalye ekle.” | Show one coordinated change. Identify the existing table, chosen window, product ×4, total, anchors and items that stay. | Re-evaluate the table's final center plus all chair uses. An accepted, complete result applies once. The present sealed movement-plan route excludes product additions. The mixed move/add tool needs final relationship verification before claiming this outcome. A missing chair or changed anchor requires explicit review. Never create a duplicate table to mask a missing context. |
| “Salon daha ferah olsun.” | When ambiguous, ask “Mevcut eşyalarla mı çalışayım, yeni ürün de önereyim mi?” Show locked items before generating alternatives. | Show current plus **up to** three verified and materially distinct choices. Only the displayed choice can be approved. No measured gain leads with preserving the current plan. |
| “Japandi tarzında bir salon tasarla, en fazla 90.000 TL.” | Editable summary of room, style, protected items, surfaces, budget basis and generation credits. “Tasarımları hazırla · {credit} kredi” only when the scope and price are valid. | Present one verified recommendation first. Show selected product count, removals, additions subtotal, complete-room value and missing evidence separately. Reprice and recheck subsets. |
| Rejected or conflicting result | Clarify a single consequential decision or preserve the room. “Pencereye giden geçiş kapanıyor. Sehpayı yerinde bıraktım.” | Keep follow-up in the same thread. Offer “Başka bir konum dene” only when it changes the search. A different movable object requires its own permission. |

### Cost, approval and data dependencies

| Path | Current operation | Required user-facing behavior |
|---|---|---|
| Chat and product lookup | A message can cost credits according to its mode. | Show the live quote beside Send, even when a request will need a separate proposal. |
| Direct replace, remove, wall or opening edit | Existing local editor handlers, no second room-design proposal in those branches. | Exact object, variant, finish, scope and affected children before confirmation. No extra invented design fee. |
| Placement, targeted and coordinated propose, FULL_ROOM | `apps/api/src/billing/catalogue.ts:18–34` lists auto room design at 2 credits, product suggestion at 1, with chat charged separately. `apps/api/src/ai/propose/propose.service.ts:173–174,420–436` can finalize even refused non-shadow plan results. | Use the actual account quote at runtime, label whether generation rather than application costs credits, explain charge uncertainty and insufficient credit before submission. Never promise a free retry. Accepted and rejected outcomes need distinct language. |
| Development alternatives | Existing developer-only service and verification. | Never imply availability, pricing or approval outside that gate. |

**Precondition for a true one-click result.** The existing `/ai/accept` path for ordinary proposals logs after saving. Add a server-checked precondition to the established AI commit transaction for the exact subset, price, source revision and movement permissions. Do not delegate enforcement to the panel. `satisfied + requiresApproval` stays gated. A missing required item, a material reduction or a floor warning alone cannot take the silent fast path. A hard prohibition, unverifiable price under a strict ceiling or unsafe pose is ineligible. A preference-only disagreement can be presented as a choice.

**Waiting states.** `apps/api/src/ai/propose/propose.controller.ts:22–46` exposes a result request and recovery lookup. `editor/sheets/AiPending.tsx:7–15` uses elapsed time for copy. Until the server provides trustworthy stage events, use an indeterminate “Öneri hazırlanıyor”, elapsed time, and a safe way to return. An elapsed timer does not prove a stage completed.

### State and transaction model

Use one rendering adapter for existing operations. It must never convert a model message into an executable operation. Suggested view data fields are `turnId, operationId, designId, revision, outcome, scope, protectedIds, unmet[], warnings[], measurements[], cost, alternatives[], activeAlternativeId, availableActions, undoAvailability`. Authoritative executability stays on the server. Presentation state is scoped to user, design and turn.

| State | Primary surface | Actions and invariant |
|---|---|---|
| Empty / drafting | Context-aware greeting, input and room/selection chip | Preserve draft, history and selection. Enter sends outside composition, Shift+Enter adds a line. Voice can be reviewed before sending. |
| Clarification | One short question with concrete choices, free text available | Continue or cancel. No billable downstream generation before missing scope is resolved. |
| Confirm scope | What changes, what stays, surfaces, known costs and credits | “Öneri hazırla”, “Kapsamı düzenle”. Starting generation cannot save edits. |
| Checking / generating | Skeleton inside the original turn, truthful live stage and cancel/hide | Disable duplicate submission. Show only server-observed stages. If cancellation cannot abort remote work, say “Gizle”. No fake progress, retry or implied refund. |
| Ready | Room view, change summary, one measured benefit and one compromise | “Öneriyi uygula”, “Vazgeç”. Non-mutating Current/Proposed switch. On Current, label which result would be applied or disable Apply. |
| Equal / no gain | “Mevcut düzen de aynı ölçüleri karşılıyor.” | Default “Mevcut düzeni koru”. A valid alternative remains available for explicit taste-based choice. |
| Partially satisfied | Persistent amber block above the primary button, met and missing requirements separately | “Yalnızca bu değişikliği uygula” and “Vazgeç”. Require a separate, exact partial approval. If a missing part is a non-waivable restriction, budget or safety failure, remove the apply action. |
| Below floor / cannot verify | Name the affected items, measured value and remaining gap. Offer a valid alternative when one exists. Unknown evidence is its own state. | Do not present a below-floor result as successful. No “recommended” badge. Never bypass the route's policy. Keep original by default. |
| Blocked / exhausted | Distinguish physical conflict, unsupported action, transient failure, unavailable price, quota and bounded search exhaustion. | No mutation. A time limit means “Bu denemede uygun yer bulamadım.” A verified blockage can highlight the path. |
| Stale / offline | “Oda değişti. Bu öneri eski düzene ait.” | “Güncel odayı kontrol et”. Keep the draft. Revalidate before any new approval. Never reuse an old receipt on a new revision. |
| Applied locally / saving / saved | Surface “Kaydediliyor” until the matching revision is acknowledged. | One commit. Mark all sibling alternatives used. On failure show unsaved state and preserve recovery. No duplicate writes on retry. |
| Rejected / undone | “Oda değişmedi” or “Önceki yerleşim geri geldi.” | Focus composer. A stale undo never erases later manual work. Invalidate any dependent proposal. Deduplicate repeated acts across tabs at the server. |

### Review anatomy

1. **Sticky context.** “Salon · 22,68 m²”, edit status and restrained close action. For a selection, use the product name and tiny matching thumbnail. No UUID in user copy.
2. **Compare in place.** “Mevcut / Öneri” swaps only the transient scene. Preserve camera, scale, orientation, light, selected option and thread. Current is a reference. When several options exist, use meaningful labels such as “Sohbet odaklı” only with supporting evidence. Hide duplicates.
3. **One sentence and one exposed measurement.** The offline comparison supports “Kanepeyi 30 cm geri alınca sehpayla arası 7,6 cm’den 37,6 cm’ye çıkıyor.” Dimension the nearest measured edges. Follow with “Kanepe arkasındaki boşluk 30 cm azalıyor.” The remaining chair and circulation findings must remain discoverable. The sample title cannot say every issue is fixed.
4. **Evidence on demand.** “Ne değişecek?” expands changed and unchanged items, independent requirements, camera focus, unsupported requests, product details and unresolved evidence. A new SKU shows quantity, variant, price and fit. A missing GLB carries “Temsili görünüm”. Compare alternatives using the same baselines.
5. **One decision footer.** One primary, one secondary and optional overflow. All material warnings and the applicable total stay adjacent. A long decision list requires a readable summary plus expanded details before a risky approval. No duplicate “İncele”, “Uygula” and “Vazgeç” pairs. After completion return the composer and undo in place.

### Accessibility, resilience and tests

- Use a named complementary region for a non-modal dock. Provide “Plana geç” and “Sohbete dön”. Trap focus only inside an actual modal. Escape closes the top transient surface without deleting chat, approval or draft. Restore focus to the source card.
- Logical next focus after streaming is the new decision **only when initiated**. Do not steal reading focus. Announce completed decision summaries once via polite status, errors via alert. Accessible scene changes need a text alternative with the same distances. Avoid a stream of token announcements.
- Handle 320 px width, 200% zoom, Turkish/English string expansion, browser keyboard, safe area, portrait/landscape, long product names, slow font load, outage and empty catalogue. Test real Safari and iOS/Android host separately. No hover-only action. Current browser evidence covers Chrome viewports only.
- Keep the composer stationary when streaming starts. Reserve space for the decision region and failures. When expanded, allow scrolling back without forcing the end. Preserve the active card across panel close, editor remount and intentional route handoff. Defer product grids and long explanations until requested.
- Track card visible/total area after layout settles, active decision visible, deliberate cancel, time to usable preview, first authorized write, rejection follow-up, stale rejection, duplicate request and undo result. Use pseudonymous turn IDs, state codes and coarse timings. Keep prompt text, private photos and raw scene data out of product telemetry.

### Prototype coverage

[Desktop](evidence/concept-desktop.png) · [Phone](evidence/concept-phone.png) · [Masa ve 4 sandalye](evidence/concept-dining.png) · [Phone dining](evidence/concept-dining-phone.png). Open the standalone HTML and select “Akışı dene”. Eight examples restart on selection. “Mevcut” is read-only. “Öneri” allows a simulated local change. Undo restores the prior drawing. The dining geometry and example product amounts come from a scripted engine run, the 30 cm sofa case from an offline comparison. No commerce or project save occurs. The real product still needs credits for applicable operations, verified approval receipts, actual renders, native keyboard handling and usability testing. [Interaction checks](evidence/concept-checks.json).

## 4 · Delivery sequence

**UX-1** Fix material-warning and budget visibility in `DesignCards`, `AiReview` and `ApplyFooter`. Include `useChatPlacement` and a shared pre-write outcome guard. Server-enforced selected prices are a release dependency. Exercise the existing five viewports before restyling.  
**UX-2** Adapt `AiPanel`, `Assistant`, `ai-panel.store` and `useChatPlacement` into a single conversation and inline review shell. Use existing proposal and plan events. Do not make the whole chat state the save authority.  
**UX-3** Add non-modal desktop and adaptive mobile placement with shared context, camera refitting, history and accessible controls. Test embedded navigation with real keyboards.  
**UX-4** Move alternative comparison and facts into the same rendering surface behind its current development gate. Expand visual catalogue and style evidence only after model and metadata checks.  
**UX-5** Unify the catalogue launcher and standalone handoff. Use the same status vocabulary, language and identity checks across entry points. Keep history, dictation, commerce, photo consent and model-cost controls available.

Run each slice as a reversible, isolated change against the [acceptance matrix](03-acceptance.md). A screen that looks complete while its price or authorization is indeterminate cannot pass.

