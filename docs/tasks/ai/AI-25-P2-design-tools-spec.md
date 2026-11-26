# AI-25 P2: design tools and the editor chat panel

Plan: `AI-25-assistant-plan.md` (P2). Builds on P1 (`apps/api/src/ai/chat/`). Verify names before use; report deviations.

## Tools (owner-scoped; user from auth only; anonymous chat gets none of them)
| tool | input | does | returns |
|---|---|---|---|
| `get_my_rooms` | – | the user's rooms and their designs | `[{roomId, name, widthM, depthM, ceilingM, designs:[{designId, name, itemCount, totalTry}]}]` (max 20) |
| `get_my_design` | `designId` | `DesignsService.get` (owner check) | room size, openings count, items `[{name, category, dimsCm}]` (max 40), current total |
| `check_fit` | `designId`, `productId` | free floor, size vs room, door/walkway rough check via `candidate-fit.ts` | `{fits, reasons[]}` |
| `propose_placement` (action) | `designId`, `productIds` 1-6 | **does not place**: returns a pending card; nothing runs until the user confirms | `{pending:true}` + event `placement {designId, products}` |
| `plan_budget` | `budgetTry`, `roomType`, `categories?` | splits a budget over categories (existing budget shares in `ai/propose/budget.ts`/vocabulary) | `[{category, shareTry}]` |
Wrong owner / missing design -> `is_error` `NOT_FOUND`. Results trimmed and wrapped as untrusted data like P1.

## Placement confirmation
Event `placement {designId, products[]}` -> web card "Tasarıma yerleştir" -> opens `/editor/:designId` and starts the
existing AI flow in PLACE_ONLY with these products pinned (`pinnedProductIds`, AI-06/AI-12), so the user reviews and
applies in the existing AI review. No server-side placement from chat.

## Web
- Editor side panel: "Asistan" rail button in the editor opens the P1 chat panel (desktop right panel / phone sheet),
  passing the open `designId` as context; the chat sends `designId` with each message (validated owner-side) so the
  model can call design tools without asking.
- Cards: placement card (products + button), fit result line, budget split as a small table.
- i18n tr/en.

## Router
A message with an open design or words like "odama", "tasarımıma", "sığar mı", "bütçeyi böl" scores `standard`.

## Tests / checks
Owner scoping per tool (other user's design -> NOT_FOUND), trimming, placement card never calls propose, budget sums
equal input, editor panel opens and sends `designId`. `pnpm lint`, `pnpm typecheck`, api + web unit tests
(`--maxWorkers=4`), api-client check (CI env file as before). No live Anthropic calls. Do not commit.
