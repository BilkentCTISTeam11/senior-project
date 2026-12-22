# RD-00 — Whole-room design from the chat assistant

Status: rev 2 after architect review (APPROVE WITH CHANGES, 2026-12-11). Branch: `feat/ai-room-design`
(from `feat/ai-design-rules`).

## Problem (observed 2026-12-11, local, design 01a213d5…)

The user asked the chat for "japandi tarzda bir salon tasarla" (later: "bütün bir salon olsun, koltuğundan halısına").
The chat answered with one `propose_placement` card of 5 products and no wall, floor, ceiling or lighting change. The
owner expects the assistant to own the whole room: furniture, wall colour, floor/parquet, ceiling, lighting, curtains,
doors/windows when asked. The user also reports that the assistant "always suggests the same products".

## Root causes (verified against code by the architect review)

1. **The chat never uses the existing whole-room pipeline.** `POST /designs/:id/ai/propose` with `mode: FULL_ROOM`
   (editor "Odayı tasarla", `apps/web/src/editor/sheets/AiForm.tsx`) designs furniture (≤ `AI_MAX_NEW_ITEMS` 50,
   ≤ `MAX_BRIEF_SLOTS` 30), surfaces (`SURFACE_CATEGORIES`), curtains, baseboard, lighting preset + fixture
   (`compose.ts`), budget split and palette, with `japandi` in `DEFAULT_STYLE_VOCABULARY`. The chat only has
   placement/rearrange/replace/wall-finish/opening/remove cards; `useChatPlacement.tsx:372` always opens the AI form with
   `mode: 'PLACE_ONLY'` and `addProductIds` allows ≤ 6 distinct products.
2. **Style never influences which candidates the selection model sees.** FULL_ROOM slots query without style/colour/
   material (`pipeline.ts:334`), read a `pricing: 'SPREAD'` pool of `RELAXED_POOL` 20 over stratified pages and cut it to
   `CANDIDATE_LIMIT` 8 by `spreadByPrice` (`pipeline.ts:255,1199-1202`). With ~152 of 4,725 products tagged, styled
   rows rarely survive the price spread. (Surface colour wishes already have a hard-then-relaxed path, `pipeline.ts:1212`.)
3. **Deterministic order.** The listing order is price, created_at DESC, id; the same brief yields the same 8 rows per
   slot. The web also reuses the previous `requestKey` when the body is unchanged (`ai.store.ts:541-543`), so "başka
   seçenek" with the same brief replays the stored proposal (`propose.service.ts:191-192`). Chat `search_products`
   ranks by `ts_rank_cd` then id.
4. **Vocabulary mismatch.** The enrichment vocabulary (`minimal`, `iskandinav`, …; colours without `açık meşe`, `kum`,
   `ekru`, …) differs from the whole-room vocabularies. Fixed in RD-2 (done, uncommitted).

## Goal

"Japandi bir salon tasarla" in the chat yields ONE pending card that opens the editor's "Odayı tasarla" review with a
complete, coherent proposal (furniture, walls, floor, ceiling, curtains, lighting) in the requested style, and "başka
seçenek" yields a different but equally valid selection.

## Parts (order: RD-2 → RD-1 → RD-3)

### RD-2 Catalogue tags (scripts + data) — in progress
- Done: enrichment styles = `DEFAULT_STYLE_VOCABULARY`; colours ⊇ `COLOUR_VOCABULARY`; prompt `catalog-enrich-v3`.
- Done: `enrich:generate` (full catalogue, resumable, cost-capped) and `enrich:apply` (fill-only, `--dry` default,
  applied manifest, `--revert`), verified locally (write + revert round-trip identical md5).
- Next: local full run (≈ 3 USD, cap 5 USD), apply locally. Live: separate authorised step, same results file
  (stable product ids), backup first, owner go, deploy procedure. No second provider spend for live.

### RD-1 Chat → FULL_ROOM card (API + web), behind `AI_CHAT_ROOM_DESIGN` (default off until accepted)
- Tool `propose_room_design {designId, style? (closed list), budgetMaxTry?}`. The **brief is built server-side** from the
  user's own messages of the conversation (not tool output, not model prose) plus closed-list style/room values, ≤ 2000
  chars; briefs that are mostly tool data are refused. The pipeline keeps its untrusted data block (`brief.ts:226`).
- Card `{kind: 'room_design', designId, designVersion, brief, style}`; shows the FULL_ROOM credit cost
  (`roomDesignCost`) on top of the already charged chat turn; start is gated on `insufficient` like `AiForm.tsx:78`.
- Web: `intentSchema` gains `room_design` (brief up to 2000, not the 200-char `note`); the handler does
  `setForm({mode:'FULL_ROOM', brief, pins:[], moveConsent:false, min:null, max:null})`, `submit()`, and opens the AI sheet
  in **review** (no `watchProposal` auto-apply: budget, notes, swaps, skip baseboard/light preset stay the user's choice).
- Prompt/tool text: whole-room / restyle requests use `propose_room_design`; `propose_placement` stays for single items.
  With the flag off, tool descriptions and system prompt are byte-identical to today (pattern `design-tools.ts:209-211`).
- No replace mode: FULL_ROOM never removes items automatically; it offers MOVE/SWAP/REMOVE rows the user ticks.
  Openings follow the existing brief rule (`brief.ts:184`). "Redo everything" is a follow-up on those rows.

### RD-3 Style-aware pool, scoring and variety (API), behind `AI_STYLE_RANKING=off|shadow|on`
- In `fetchCandidates`, between the 20-row pool and the 8-row cut: add ONE preference-filtered query (slot category +
  fit + price, plus style/colour/material from the brief and the style profile) and union it with the spread pool;
  `candidatesFor` stays a pure filter.
- Score each pooled row: style tag match + profile colour/material match − avoid-list hits + price-band term; pick the 8
  by score with a seeded tie-break; keep price spread as a secondary term so cheap/expensive choices still appear.
- **Style profiles** `ai/propose/style-profiles.ts` for every `DEFAULT_STYLE_VOCABULARY` entry (preferred colours,
  materials, avoid). Also feed surfaces' `wishColours` when the brief names no colour (existing hard-then-relaxed path;
  the `COLOUR_MATCH` contract is unchanged).
- **Variety**: seed = server `requestKey`; a `variation` nonce field in `ProposeDto` (included in `proposalInputHash`)
  so "başka seçenek" gets a new key. Penalise products in this design's recent FULL_ROOM proposals, read from
  `ai_proposal_receipts.proposal_json` filtered by `proposalJson->>'designId'` within a bounded recent window (no new
  index without owner sign-off), and the scene's current `productId`s.
- Scoring takes seed/clock ports so tests pin it. `off` = byte-identical fixtures; `shadow` = trace only.
- Chat `search_products`: optional `excludeIds` + seeded tie-break among equal ranks (same flag).

## Acceptance
- Unit: tool schema, server-built brief (user text only), card kind, web mapping (review, no auto-apply), score,
  profiles, seeded determinism (same seed ⇒ same 8-row set fed to selection), variation nonce in the input hash.
- No regression: `AI_STYLE_RANKING=off` ⇒ pipeline fixtures/snapshots byte-identical; flag off ⇒ chat prompt identical.
- Pipeline fixture (enriched catalogue fixture), living room 4×5 m, "japandi salon": ≥ 10 object items incl. sofa,
  coffee table, TV unit, rug, lighting; floor + wall + ceiling set; two different seeds differ in ≥ 30 % of picks over
  slots with ≥ 2 candidates.
- Live eval (local, authorised spend, per-prompt cost cap): japandi salon, iskandinav yatak odası, endüstriyel çalışma
  odası, "başka seçenek", "sadece mobilyaları değiştir"; screenshot review.

## Out of scope
Replace mode; live data write (own step); new products; wallpaper/tile rendering.
