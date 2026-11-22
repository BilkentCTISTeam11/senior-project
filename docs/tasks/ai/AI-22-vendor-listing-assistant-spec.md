# AI-22: vendor listing assistant (description and tag draft)

ClickUp: 4.14 Vendor AI tools, "Vendor araçları: ilan açıklaması ve etiket önerisi". Plan: AI-21 item 1.
Branch `feat/ai-vendor-listing` from `origin/main` 56dc1129.

## Goal
In the vendor product editor's "AI Yardımcısı" tab (today a placeholder, `AiPlaceholder` in
`apps/web/src/pages/vendor/VendorProductEditPage.tsx`, `vendorProducts.ai.soon`), the vendor presses "AI ile öner" and
gets an editable Turkish description and tag suggestions made from the product's photos and fields. Nothing is saved by
the AI: the vendor applies parts of the draft to the form and saves with the existing Save button.

## Existing pieces to reuse (verify before use)
- `AiClient` / `AiRequest` (`apps/api/src/ai/ai.client.ts`, `ai.types.ts`): single entry point, `vendorId` on the request,
  image input (`{ type: 'image', source: { type: 'base64', ... } }`), `ai_calls` logging, monthly USD ceiling, per-feature
  `AI_TOKEN_CAPS`. Pattern for a one-call feature: `apps/api/src/ai/room-draft/` (controller, DTO, prompt, zod schema,
  normaliser, specs). Output schemas through `provider-schema.ts`.
- Vendor quota: `vendor_ai_usage` (`VendorAiUsage { vendorId, productId?, kind, createdAt }`), counted by
  `apps/api/src/vendor/quota-usage.ts` against `plan.aiEnabled ? plan.aiAllowance : 0`; the vendor plan page already shows it.
- Vendor product routes: `apps/api/src/catalog/vendor-products.controller.ts` (`vendor/products`, ownership checks).
- Vocabularies: `COLOUR_VOCABULARY`, `DEFAULT_STYLE_VOCABULARY` (`apps/api/src/ai/propose/vocabulary.ts`). Product fields:
  `description`, `materials[]`, `colours[]`, `styleTags[]`, category.

## API
`POST /api/v1/vendor/products/:id/ai/listing-draft` (vendor auth; the product must belong to the caller's vendor profile,
otherwise 404 as the other vendor routes do). Body: `{}` (room for `locale` later; Turkish now).

Server steps:
1. Load the product (name, category slug and Turkish name, dimensions, price is NOT sent, current description, materials,
   colours, style tags) and at most 4 of its images (cover first), read server-side from storage. Downscale to at most
   1024 px on the long side if an image helper exists in the API; otherwise skip images larger than 4 MB. No images is allowed.
2. Quota: vendor plan `aiEnabled` and this month's `vendor_ai_usage` count `< aiAllowance`, else `429` with code
   `VENDOR_AI_QUOTA` (`AI_NOT_ENABLED` when the plan has AI off). `AI_NOT_CONFIGURED` passes through as the client raises it.
3. One Haiku call, new feature key `listing` in `AI_TOKEN_CAPS` (about 900 output tokens), `vendorId` set. The product text
   is data, not instructions: put it in a delimited block and say so in the system prompt; no tools.
4. Output schema (zod, strict), then normalise:
   - `description`: Turkish, 200-1200 chars, plain text with paragraph breaks; no price, delivery, warranty or
     superlative claims that are not in the input.
   - `colours`: 0-3, each in `COLOUR_VOCABULARY`; `styleTags`: 0-3, each in the style vocabulary; `materials`: 0-5 short
     Turkish words (<= 30 chars, lower case, deduplicated).
   - `categoryNote`: optional, one sentence when the photos clearly show a different kind of product than the category.
   Values outside a vocabulary are dropped by the normaliser, not an error. Unparseable output -> 502 `AI_INVALID_OUTPUT`.
5. On success only, insert `VendorAiUsage { vendorId, productId, kind: 'LISTING_DRAFT' }`. Return the draft and
   `{ used, limit }` for the month. Nothing is written to the product.

## Web
Replace `AiPlaceholder` with an assistant panel:
- Shows the month's AI usage (`used / limit`, from the response or the existing vendor plan query) and the button
  "AI ile öner". Disabled with a reason when the limit is 0 or reached.
- Loading state; errors mapped to Turkish/English messages (quota, AI off, not configured, invalid output, network).
- Result: editable description textarea and chips for colours / materials / style tags (removable), `categoryNote` as a
  notice. Buttons "Açıklamaya uygula" and "Etiketlere uygula" copy into the editor's form state (the same state the Basic
  tab saves); a short note says the product is saved with the normal Save. Applying marks the form dirty like a manual edit.
- i18n keys in `tr.json` and `en.json` (keep `vendorProducts.tabs.aiHint`; remove `vendorProducts.ai.soon` if unused).

## Tests and checks
- API specs with a fake `AiClient`: ownership 404; quota 429 at the limit and for `aiEnabled=false`; usage row written on
  success and not on failure; vocabulary filtering; invalid output -> 502; at most 4 images sent; product text placed in
  the data block (prompt snapshot).
- Web test: button calls the endpoint, apply buttons fill the form, nothing is saved until Save; quota-reached state.
- Regenerate the API client (`pnpm --filter @keyif/api-client check` must pass), `pnpm lint`, `pnpm typecheck`,
  unit tests of `apps/api` and `apps/web`.
- No live Haiku call in tests. No migration (the table exists).

## Out of scope
Reply drafts and performance insights (rest of 4.14), English output, bulk generation, auto-publish.
