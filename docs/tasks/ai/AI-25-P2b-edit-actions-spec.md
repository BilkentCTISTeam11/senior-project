# AI-25 P2b: chat edits of the existing design (rearrange, replace) + unblock placement

Branch `feat/ai-chat`. Builds on P2 (`apps/api/src/ai/chat/design-tools.ts`, `apps/web/src/editor/useChatPlacement.ts`).

## Problems seen in manual test (2026-11-10)
1. "şimdi düzenle" on a design that already has items: the model proposed 4 NEW products. There is no tool to
   rearrange the existing items, although the propose pipeline supports it (`PLACE_ONLY` + `allowMoveManual: true`
   with zero pins, see `propose.service.ts:103`).
2. "ikinci koltuk birincinin aynısı olsun": no tool to replace an item with another product. The editor already has
   `replaceItem(itemId, product)` (`editor.store.ts:580`, undoable).
3. Clicking the placement card while an earlier AI proposal is unresolved shows
   "Finish the current AI proposal before starting this placement again." with no way forward.

## API (design-tools.ts, owner-scoped like P2, untrusted-wrapped, NOT_FOUND on foreign/missing design)
- `get_my_design` items gain `itemId` and `productId` (and product `slug` if cheap) so the model can reference them.
  Keep max 40 items.
- `propose_rearrange` (action) `{designId, note?: string<=200}`: requires >=1 item in the design (else is_error
  `NOTHING_TO_ARRANGE`). Does not change anything; emits event `placement {designId, kind:'rearrange', products:[]}`.
- `propose_replace` (action) `{designId, itemId, productId}`: item must exist in that design, product must be public
  and placeable; emits `placement {designId, kind:'replace', itemId, product}`. "Same as item A" = productId of A.
- Existing `propose_placement` events get `kind:'place'` (backward compatible default when absent).
- Prompt (`chat.prompt.ts`): when the user asks to arrange/tidy/fix the layout ("düzenle", "yerleşimi düzelt",
  "toparla") and the design has items, call `propose_rearrange`, do not add products unless asked. For "aynısı",
  "bununla değiştir" use `get_my_design` then `propose_replace`. Keep answers short.
- Router: "düzenle", "yerleşim", "aynısı", "değiştir" with an open design -> `standard`.
- Fast tier still gets none of these (P5 rule).

## Web
- Chat card per kind: place (existing), rearrange ("Yerleşimi düzenle"), replace ("X yerine Y koy", thumbnails).
- Intent via navigation state as today (`useChatPlacement`), schema becomes a discriminated union on `kind`;
  same once-only consume, user/design checks.
  - rearrange: `ai.setForm({mode:'PLACE_ONLY', pins:[], moveConsent:true, brief: note || t(...)})` then submit
    (verify that `moveConsent` maps to `allowMoveManual`); review/apply in the existing AI review.
  - replace: fetch the product (existing products query), call `editor.replaceItem(itemId, product)`, show the
    existing placement notice; no AI call. Item missing -> notice, no-op.
- Blocked case (problem 3): if an AI proposal is unresolved, open the AI sheet on that proposal and show a notice
  with two buttons: "Önceki öneriyi göster" and "Vazgeç ve yenisini başlat" (calls the existing discard, then runs
  the intent). If the AI store phase is a terminal/error state, reset it automatically and run the intent.
- i18n tr/en.

## Tests / checks
Owner scoping and validation for both new tools, NOTHING_TO_ARRANGE, replace with foreign item -> NOT_FOUND,
events carry kind, web: each kind's intent path (rearrange submits PLACE_ONLY+allowMoveManual with no pins; replace
calls replaceItem; blocked -> discard+retry), router words. `pnpm lint`, `pnpm typecheck`, api + web unit tests
(`--maxWorkers=2`), api-client check if DTOs change. No live Anthropic calls. Do not commit.
