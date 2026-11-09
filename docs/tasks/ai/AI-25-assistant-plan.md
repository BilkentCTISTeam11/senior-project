# AI-25: Renoda assistant (chat) - plan

ClickUp: 4.16 Commerce AI, "AI asistanı (katalog arama araçlarıyla)", "AI chatbot ui", "AI chatbot modeli", "AI tool
calling ile chatten algılayıp mobilya yerleştirecek". Branch `feat/ai-chat` from `origin/main` 56dc1129.

## Owner answers (2026-11-09)
- Model: picked automatically from the complexity of the request, switchable by the user; a large model may orchestrate
  and hand small jobs to Haiku. What a user may use is defined per plan; asking for more than the plan allows ends in an
  upgrade offer.
- History: kept 30 days, deletable by the user.
- Scope: catalogue search/compare/recommend, read the room and place products, quote-request drafts, visual search, plus
  further feasible ideas (rendered room image, custom furniture through headless Blender) to be evaluated.

## Goals
A conversational assistant that knows the catalogue and the user's own rooms, answers in Turkish (English when asked),
recommends real, available products with reasons, and acts in the app only through explicit user confirmation.
Measurable: correct tool use on an eval set, no hallucinated products or prices, cost per conversation within the plan.

## Architecture
- **API module** `apps/api/src/ai/chat/` (pattern: `room-draft/`, `propose/`):
  `POST /chat/conversations`, `GET /chat/conversations`, `GET /chat/conversations/:id`, `DELETE /chat/conversations/:id`,
  `POST /chat/conversations/:id/messages` answered as **Server-Sent Events** (text deltas, tool progress, product cards,
  usage, final message id, typed error/upsell events). Abort on client disconnect.
- **Agent loop on the server** with `@anthropic-ai/sdk` streaming: client tools defined with strict JSON schemas,
  `tool_choice: auto` (forced tool choice is rejected on Sonnet 5.5 / Opus 5.5), every tool input validated with zod before
  it runs, all `tool_result`s of one turn returned in one user message, `is_error` on failures, a turn cap (e.g. 8 tool
  rounds) and a per-turn output cap. Adaptive thinking; effort per tier (low for Haiku/chat, medium for Sonnet/Opus).
- **Prompt caching**: frozen system prompt and a deterministic tool list first, one `cache_control` breakpoint on the
  last stable block and one on the latest message; volatile context (date, user plan, open design summary) only after the
  breakpoint or as a mid-conversation system message. Verify with `cache_read_input_tokens`.
- **Refusals**: check `stop_reason` before reading content; `refusal` -> a polite Turkish message, logged with its category.
- **Accounting**: every model call goes through `AiClient` accounting into `ai_calls` (feature `chat`, `chat-router`,
  `chat-worker`, model id), counted against the global monthly ceiling and the per-user monthly cap; AI-23 shows it.
  `AiClient` gains a streaming tool-use method; the existing one-shot JSON method stays as is.

## Model routing and plans
- Tiers: **Hızlı** = Haiku 5.5, **Dengeli** = Sonnet 5.5, **Güçlü** = Opus 5.5 (ids from config, not hard-coded).
- **Automatic routing**: a deterministic pre-check (length, attachments, words like "karşılaştır", "tüm oda", "bütçe",
  number of constraints, whether a design is open) plus, when undecided, one tiny Haiku classifier call returning
  `simple | standard | complex` with a confidence. simple -> Haiku, standard -> Sonnet, complex -> Opus as orchestrator.
  The router never picks a tier above the user's plan; it then uses the best allowed tier and says so once.
- **Orchestrator**: on the Opus/Sonnet tier the model has a `delegate` tool that runs a bounded Haiku worker for
  bulk jobs (scan 50 search results and shortlist 8 with reasons, summarise reviews, normalise a product list). Workers
  get no other tools than read-only catalogue search and return structured JSON; their cost is accounted separately.
- **Model picker** in the UI: Otomatik (default), Hızlı, Dengeli, Güçlü, each with a plan badge. A tier the plan does
  not include, or exhausted credits, returns a typed `CHAT_UPGRADE_REQUIRED` event (current plan, required plan, what the
  user gets) -> an upgrade card with a link to the plans page and a "Hızlı ile devam et" button. Never a silent downgrade.
- **Plan fields** (migration, admin plan editor): `chatEnabled`, `chatTiers` (allowed tiers), `chatMonthlyCredits`
  (credits = metered cost units, e.g. 1 credit = $0.001 of model spend, so Opus naturally costs more), `chatDailyMessages`.
  Values are an owner decision (proposal in the open questions).

## Tools (v1; all read-only unless marked)
| Tool | Purpose | Backed by |
|---|---|---|
| `search_products` | text + filters (category, price range, colour, style, material, max dims, anchor, vendor, in stock) | catalogue search service / candidate query |
| `get_product` | full detail incl. variants, dimensions, vendor, delivery | products service |
| `compare_products` | 2-4 products side by side (price, size, material, fit for the open room) | products + candidate-fit |
| `get_my_rooms` / `get_my_design` | the user's rooms and the open design: size, openings, items, current total | rooms/designs services, owner-scoped |
| `check_fit` | does product X fit room/slot Y (free floor, door swing, walkway) | candidate-fit, scene-engine |
| `propose_placement` (**action**) | place chosen products in the open design | the existing propose pipeline (PLACE_ONLY + pinned products) -> a proposal the user reviews and applies in the AI review UI |
| `visual_search` | products that look like an attached photo | product `embedding vector(512)` (endpoint to verify; else AI-24 style brief from the photo + text search) |
| `draft_inquiry` (**action**) | a quote/question message to a vendor | inquiries API; shown as a draft the user edits and sends |
| `configure_modular` | build a modular sofa / system configuration | MOD-3a configurator `?compose=` codec + modular systems API; returns a link/preview |
| `delegate` | Haiku worker for bulk read-only jobs | AiClient |
Actions never run on their own: the tool returns a pending card, the user confirms in the UI, the existing endpoint does
the work.

## Safety
- Identity and tenant from auth only; tools call services, never SQL. Product, review and vendor text is untrusted data
  in a delimited block; tests with injected instructions in a product description must not change tool calls.
- Photos in chat follow AI-24 (consent, re-encoded, never stored); the stored message keeps a placeholder.
- Per-user rate limit, daily message cap, tool-round cap, output cap, abort on disconnect.
- No price or stock claims the tools did not return; every product named links to a real product id.

## Persistence
`ai_conversations` (user, title, tier preference, created/updated, deletedAt) and `ai_chat_messages` (role, content JSON
incl. tool calls/results without photos, model, usage). A worker job hard-deletes conversations older than 30 days and
those the user deleted. Privacy page text to be updated (owner/legal).

## Web
Floating "Asistan" button on catalogue/product/home pages and a side panel in the editor (phone: bottom sheet / WebView).
Streaming text, tool progress chips ("Katalogda arıyor…"), inline product cards (image, price, vendor, "Tasarıma ekle",
"Karşılaştır"), comparison table, placement card that opens the existing AI review, inquiry draft card, model picker,
upgrade card, conversation list with delete, empty-state starter prompts.

## Extras evaluated
| Idea | Feasible? | How | Phase |
|---|---|---|---|
| Photo-real render of the user's design | Yes | Render the saved scene server-side: headless Blender (Cycles/EEVEE) on ai-server (CV2 item 5 brings Blender to the live composition) or the three.js scene in headless Chromium for a fast preview. Claude does not generate images. | P6 |
| AI-generated "inspiration" images | Only with an image-generation provider | e.g. a fal.ai image model; paid, owner decision (AGENTS: only owner-named fal models) | later |
| Custom furniture | Partly | Not free-form generated geometry (unreliable). Parametric: the assistant fills sizes/options of existing configurable systems (CV3 config lines, MOD modular sofas); Blender renders the preview. | P4 / P6 |
| "Shop the look" from a photo | Yes | photo -> style/colour brief (AI-24) + visual search -> product set within budget | P4 |
| Budget planner | Yes | split a budget over a room's categories, then search per category | P2 |
| Price-drop / back-in-stock alerts from chat | Yes, small | favourites + notification job | later |

## Phases (one PR each)
- **P1 Chat core**: module, persistence, SSE streaming, Haiku/Sonnet automatic routing, plan fields + credits + upgrade
  event, `search_products`/`get_product`/`compare_products`, web chat panel (catalogue pages), injection tests.
- **P2 Design tools**: `get_my_rooms`/`get_my_design`/`check_fit`/`propose_placement`, editor side panel, budget planner.
- **P3 Orchestrator**: Opus tier, `delegate` Haiku workers, model picker, upgrade UI, admin plan editor fields.
- **P4 Commerce**: `draft_inquiry`, `visual_search` / shop-the-look, `configure_modular`.
- **P5 Quality**: conversation eval set (scripted multi-turn cases, graded tool use and product grounding), cost tuning
  (caching hit rate, effort per tier), retention job verified.
- **P6 Render**: design render via headless Blender after the owner's go.

## Owner decisions on the open questions (2026-11-09: "hepsine evet")
1. Plan values as proposed; Opus (Güçlü) is premium-only.
2. The KVKK/privacy text is drafted by the orchestrator from what the code actually stores, then reviewed and completed
   by the team (data-controller identity, contact, legal review).
3. An image-generation provider for inspiration images is wanted; which model and its cost need the owner's pick before
   it is built (AGENTS: paid endpoints only when the owner names them).
4. Logged-out visitors may use the assistant (search only, Hızlı tier, no stored history, IP rate limit), behind a flag.

## Open questions for the owner (original)
1. Plan values: proposal - free: Hızlı + Dengeli, 300 credits/month (~$0.30), 30 messages/day; premium: all tiers,
   3,000 credits/month (~$3), 200 messages/day. Is Opus premium-only?
2. KVKK/privacy text for 30-day chat history (the `/privacy` page is still a placeholder).
3. Image generation provider for inspiration images: wanted or not?
4. Should the assistant appear for logged-out visitors (search only, no history)?
