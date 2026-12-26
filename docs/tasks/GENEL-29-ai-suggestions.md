# GENEL-29: what the assistant suggests is true, available and not a questionnaire

ClickUp z8tj1j8tpp, z8tj1j8tq5, z8tj1j8tmz, z8tj1j8tmy, z8tj1j8tnj. Branch `fix/genel-ai-oneri`, from `main` 763e83fba.
Status: implemented, not merged. Bug fixes, no flag, no migration, no OpenAPI change.

## Goal

A "does it fit" card is right, a cheaper product can be found, nothing free of charge or sold out is offered, the assistant asks at most three
clarifying questions, and no note next to a product states another price or size than the catalogue.

## Causes

1. **Fit card (z8tj1j8tpp).** `check_fit` used `fitsRoomAndMax`, a screen of necessary conditions (area, diagonal, shorter side, height). A 4.80 x 1.00 m sofa
   passes all of them in a 4 x 4 m room, although it needs 4.10 m at its best angle.
2. **Cheaper alternative (z8tj1j8tq5).** "Başka öner" reads the catalogue between 0.5 and 1.5 times the current price. The lower edge is deliberate
   (`AI-06-editor-panel.md`, S2): the listing is cheapest first and at most 20 rows are kept, so without it only the 20 cheapest rows would be ranked.
   It also hides every product under half the price. Sizes were sent to the model as `metres * 100` without rounding (112.99999999999999).
3. **Candidates (z8tj1j8tmz).** `evaluate` refused only a negative price and never read the stock of a product without variants.
4. **Questions (z8tj1j8tmy, FReq4.2).** The prompt says "one question at a time"; nothing counted them. Seven in seven turns, and six in one answer, were shown.
5. **Notes (z8tj1j8tnj).** `safeNote` removes contact details only, `designerNoteText` also money, but neither compares a number with the product.

## Behaviour

1. **Fit card.** `roomFit` (`candidate-fit.ts`) answers in four ways:
   - rectangular room: exact, over all turns (rectangle in rectangle). `STRAIGHT` (parallel to the walls), `ANGLED` (only turned) or `NO`;
   - any other outline: `NO` when even its bounding rectangle cannot hold the product, `STRAIGHT` when a place parallel to one of its walls is found, else
     `UNKNOWN`.
   `NO` is "Oda boyutları yetersiz görünüyor". `ANGLED` keeps the tick and adds `ONLY_AT_AN_ANGLE`, because the replace card, which keeps the turn of the old
   item, may say that it does not fit there. For a product that hangs on a wall `ANGLED` counts as `NO`. `UNKNOWN` gives no tick: "Yerleşim için kontrol
   gerekiyor" with `ROOM_SHAPE_UNCERTAIN`. The rough-check line stays: columns, other items and clearances are not part of this test.
   `fitsBound` and `fitsRoomAndMax` stay as they are: the candidate query uses them as a screen and the layout solver decides afterwards.
2. **Cheaper alternative.** The window of 0.5 to 1.5 stays the first choice. When it holds no more unseen products than one answer shows, a second query reads
   the products below it (spread over their price range, not only the cheapest), and they follow after the window, in the same order (style, then nearest price).
   "Daha fazla" is therefore offered as long as a cheaper product is left. A `maxUnitPrice` under half the price now reads the cheaper products instead of answering
   empty. Sizes for the model and the cards are rounded to 0.1 cm.
3. **Candidates.** A price of 0 (base or variant) is never a candidate. A product without variants is left out when it is sold out by the rule the public pages use
   (`availabilityOf`): stock 0 and no preparation time. Stock `null` (not tracked) and stock 0 with `leadTimeDays` (made to order, as in the vendor's stock page)
   stay. Products with variants keep their rule: the variant's `available` flag. A product the user chose by name (`pinnedFor`) is not a suggestion and is not
   refused for these two reasons.
4. **Three questions** (`chat/question-limit.ts`). The server counts the questions of the assistant's answers since the last result. A result is an answer with
   a product link, a turn that made a card or a map, or an answer without any question. The assistant may ask three; in one answer or in several.
   - Limit reached: the request carries a line that tells the model to go on with stated assumptions instead of asking.
   - Whatever the model does, questions over the limit are cut from the answer before it is stored, and the client replaces the streamed text (`reset_text`).
     The user then sees the rest of the answer and "Üç soru sordum, artık soru sormayacağım. Eksik bilgileri tek mesajda yazabilir ya da "sen karar ver"
     diyebilirsin; makul varsayımlarla devam ederim." with the same in English under it (this DTO carries no locale; same form as the other server texts).
   - The assistant's own fixed questions (which item, how far) count as one each and follow the same limit.
   - An answer that brings a result may still end with a question, at most three.
   It works for signed-in and anonymous chats, because it reads the messages of the request. A question without a question mark is not recognised.
5. **Notes** (`propose/note-facts.ts`). Every sentence of a model note that states a price or a size is compared with the data; a sentence that differs is
   dropped, never rewritten, and a note without sentences left is not shown.
   - Note under a product: price and sizes of the product that is really in the proposal (after a budget change too).
   - Title of the proposal: the user's band and the room.
   - Designer notes and notes about existing items: sizes of the items named in the sentence, of the room when it is named, else of anything in the design.
     Advice stays allowed ("90 cm boşluk bırakın"); a measured distance ("180 cm boşluk kalır") does not.
   A number that cannot be read ("iki metre") counts as different.

## Files

`apps/api/src/ai`: `candidate-fit.ts`, `candidate-query.service.ts`, `sentences.ts`, `chat/{design-tools,tools,chat.service,chat.prompt,question-limit,recovery-turn}.ts`,
`propose/{alternatives.service,note-facts,pipeline}.ts`; `apps/api/src/catalog/products.service.ts` (stock in the internal tag read);
`apps/web/src/assistant/DesignCards.tsx`, web locales. Tests next to them and `apps/api/test/ai-candidates.e2e.ts`.

## Acceptance

- 4.80 x 1.00 m in 4 x 4 m: no tick, "Oda boyutları yetersiz görünüyor"; the replace card agrees. 2.10 x 0.90 m: tick.
- A 9,000 TL sofa can be reached from a 20,000 TL one with "Başka öner" and "Daha fazla".
- Price 0 and sold out: not in the list that is sent to the model; untracked and made to order: in it.
- Seven questions in seven turns: three are shown. Six in one answer: three are shown.
- "Sadece 99 TL, ölçüsü 9 x 9 m" under a 1.000 TL product is not shown; a note without numbers is.

## Not in this task

- The assistant's free chat text above a product card (price and size there are still the model's words; the card beside it is from the catalogue).
- Chat search (`search_products`) still lists sold-out and free products, as the catalogue does.
- Notes of the room draft (`room-plan.normalize.ts`): they are about the user's own text, not about products.
- The candidate screen lets a product through that fits at no angle; the solver refuses it later.
