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
   The products already shown are left out by the query itself, so "Daha fazla" is offered as long as a cheaper one is left.
   It ends when more than 40 products were shown for a slot: the client sends back its last 40 ids only, and the first ones would come again. A `maxUnitPrice` under half the price now reads the cheaper products instead of answering
   empty. Sizes for the model and the cards are rounded to 0.1 cm.
3. **Candidates.** A price of 0 (base or variant) is never a candidate. A base price of 0 also leaves the product out when every variant has a price: the base
   can be picked and is the price the cards show, so it would be offered for 0. A product without variants is left out when it is sold out by the rule the public pages use
   (`availabilityOf`): stock 0 and no preparation time. Stock `null` (not tracked) and stock 0 with `leadTimeDays` (made to order, as in the vendor's stock page)
   stay. Products with variants keep their rule: the variant's `available` flag. A product the user chose by name (`pinnedFor`) is not a suggestion and is not
   refused for these two reasons.
4. **Three questions** (`chat/question-limit.ts`). The server counts the questions of the assistant's answers since the last result; three are allowed, in one
   answer or in several.
   - Every question counts, also the one that closes an advice answer. The only exception is an offer without content, a short closed list of whole sentences
     ("Yardımcı olayım mı?", "Başka bir önerim ister misin?", "Devam edeyim mi?" and the English forms). An offer that names a thing ("Perde ister misiniz?") counts.
   - A result starts the count again: an answer with a product link, a turn that made a card or a map, or an answer that has no question and was not cut.
   - Limit reached: the request carries a line that tells the model to go on with stated assumptions instead of asking.
   - Whatever the model does, questions over the limit are cut from the answer before it is stored, and the client replaces the streamed text (`reset_text`).
     Whenever a question was cut, the rest of the answer is followed by "Üç soru sordum, artık soru sormayacağım. Eksik bilgileri tek mesajda yazabilir ya da
     "sen karar ver" diyebilirsin; makul varsayımlarla devam ederim." and the same in English (this DTO carries no locale; same form as the other server texts).
     In the stored messages the text also marks the answer as cut, so it is not taken for a result.
   - The server's own fixed questions (which item, how far, which part of the room) are asked only when it cannot act without the answer. They count as one each
     and are always shown.
   - An answer that brings a result may still ask, at most three questions.
   - It works for signed-in and anonymous chats, because it reads the messages of the request. A question without a question mark is not recognised.
5. **Notes** (`propose/note-facts.ts`). Every sentence of a model note that states a price or a size is checked; one that is not confirmed is dropped, never rewritten,
   and a note without sentences left is not shown. The rule fails closed: a missing sentence costs less than a wrong size.
   - Note under a product: only that product is meant, the one that is really in the proposal (after a budget change too). A number has to agree with the dimension
     named beside it ("210 cm yüksekliğinde" is wrong for 210 x 90 x 80); without a dimension word, with one of the product's own. "210 x 90 x 80" needs
     three different dimensions. A distance ("önünde 90 cm boşluk") is no size of the product and is dropped.
   - Designer notes and notes about existing items: no price and no size at all, right or wrong. Which item a sentence means cannot be told without doubt (names
     in two languages, "Kanepe" for a modular sofa), and the size stands on the item's card.
   - The one exception there is advice about a distance ("Kanepe ile sehpa arasında 45 cm mesafe idealdir"): the number stands with a word for a gap, no dimension is
     named, the gap is not said to exist ("180 cm boşluk kalıyor"), and the sentence has a form that recommends: "bırakın", "olsun", "mesafe/boşluk idealdir",
     "aim for", "leave", "keep". Any other wording is dropped.
   - Title of the proposal: the user's budget and the area of the room, no other number.
   - A number without a unit has to be the price, or the size where a dimension is named. Counts ("3 kişilik", "5 yıl", "2 adet", "%100 pamuk", "2700 K") are left
     alone; a discount rate is not, the catalogue holds none. Numbers in words with a unit ("iki metre") count as unconfirmed.
     Known limits: the order in "90 x 210 x 80" is not checked; a price claim without a number ("bedava") is not recognised; true sizes and other true advice ("halıyı 20 cm öne çekin") are lost in designer notes.

## Files

`apps/api/src/ai`: `candidate-fit.ts`, `candidate-query.service.ts`, `sentences.ts`, `chat/{design-tools,tools,chat.service,tool-data,question-limit,recovery-turn}.ts`,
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
