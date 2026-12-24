# OC-43: selling sets, and showing what a set saves

Status: spec, 2026-12-24, revised the same day after an independent architect review. Commits 1, 2 and 3a are done; 3b to 7 are not started. Builds on OC-42.

Goal: a vendor's set (`Product.isBundle` + `BundleMember` rows, own price) is bought like any product, its pieces stay buyable singly, and
the saving is visible. Example: set 104,490 TL, pieces 113,640 TL singly, saving 9,150 TL (8%).

## 1. What blocks it today
**No product at all can be bought on the live site, not only sets.**

- Production refuses to start with `COMMERCE_ENABLED=on` (`apps/api/src/config/env.schema.ts:851`) or with the iyzico sandbox on (`:854`).
- `IYZICO_SANDBOX_CHECKOUT_READY=on` is refused in every environment (`:857`), and `payment-runtime.ts` returns `checkoutReady: false`. Payment
  exists only as a sandbox adapter with fake-provider tests; there is no live provider.
- `docs/ops/commerce-activation.md` lists what must come first: company, live marketplace agreement, legal review, sandbox proof.
- So checkout of sets ships closed. The saving and the room cost work on live without it.

| Place | Today | What it protects |
| --- | --- | --- |
| Cart, checkout, payment | one rule, `!listing.isBundle` in `eligible()` (`apps/api/src/commerce/listing.ts:67`); reached from the cart (`commerce.service.ts:110,139`), checkout (`:196`), reservation (`payment-reservations.ts:83,123`), hold (`payment-hold.service.ts:149`). Answer: 409 `COMMERCE_ITEM_UNAVAILABLE` | SA-1 deferred bundles "until their quantity, pricing or consent rules exist" (`docs/tasks/SA-1-commerce-foundation.md:21`). This spec supplies them |
| Product page | no cart button, because `commerceAvailability` uses the same rule (`listing.ts:109`) | same |
| Samples, AI placing, replace, add on top, curtain layer | refused (`catalog/sample-offer.ts:11`, `ai/candidate-query.service.ts:217`, `ai/chat/design-tools.ts:1030`, `editor.store.ts:2181`, `CatalogSheet.tsx:460`) | one sample, slot or item cannot become many. Stays |
| Room cost, share, quote requests, presentations | not refused, but priced as the sum of the pieces, so the total is too high | see section 3 |

## 2. How an order works now, and what a set needs
| Step | Now | For a set |
| --- | --- | --- |
| Price | server only: `selectionPrice` (`listing.ts:73`); the client sends ids, quantity, cart revision; an HMAC quote token binds the amounts (`commerce.service.ts:89`) | the set's own price, same path. The token must also bind the **contents** |
| Order | one order per vendor and checkout; frozen lines; DB check `subtotal = unit x quantity` (`20261209120000_sa1_commerce:155`) | **one line** for the set, plus a frozen list of pieces |
| Payment | one basket item, split, reservation and refund operation per line; code asserts the counts match (`payment-hold.service.ts:131,138`, `payment-refund-worker.ts:244`) | unchanged, because it stays one line. This is why pieces are not order lines |
| Commission | 8 to 12% by vendor and leaf category, frozen per line (`commission.ts`) | on the set price, by the set's own category |
| Payout, shipping | payout per line after confirmation; one shipment with one tracking number per order (`CommerceShipment`, key `order_id`) | unchanged; the vendor sees the piece list next to the form. Several parcels stay out, as for any order |
| Stock | `product.stock` or variant stock; null means not orderable; reserved at payment, consumed at hold, restored on some refunds | the **set's own** stock. Vendors can already set it on the stock page and by CSV (`vendor-stock.controller.ts:238`) |
| Cancel, return, refund | claims are per order; a refund is FULL or a PARTIAL amount agreed by both sides (`claim-refund-proposal.service.ts`) | unchanged. One damaged piece is a PARTIAL amount; the frozen single price is the reference |
| Consent | made-to-order lines need consent (`made-to-order.ts`) | a set with a made-to-order piece must itself be approved as made-to-order, else not orderable |

A sale also needs a `CommerceApproval` row, written by hand by an operator (no UI), for each set and each piece. Tax is not modelled in the commerce code (section 9).

## 3. How the room cost works now
- `summarizeCost` (`packages/scene-engine/src/cost.ts`) makes one line per placed item and sums them. Server and web run the same function
  (`designs.service.ts:1693`, `apps/web/src/editor/costOf.ts`).
- **Nothing remembers the set.** `addBundle` (`editor.store.ts:6122`) writes independent items; the schema comment on `BundleMember` says so.
  Deleting, swapping, recolouring or duplicating one piece is therefore an ordinary single-item edit today.
- Consumers that add up `cost.lines` themselves: home cost (`home-designs.rules.ts:110`), quote requests (`quote-request.snapshot.ts:102`),
  presentations (`presentation.snapshot.ts:103`), inquiry snapshot (`design-snapshot.ts:37`), vendor inbox (`vendor-inbox.service.ts:401`).
  So a vendor who receives a quote request also sees the too-high total.

## 4. Where a set's price is shown
| Surface | File | Change |
| --- | --- | --- |
| Web card (catalogue, home, favourites, vendor page, "other products") | `components/catalog/ProductCard.tsx:285` | saving |
| Web product page | `pages/ProductPage.tsx:195` | parts total and saving under the price |
| Editor catalogue | `editor/sheets/CatalogSheet.tsx:580` | saving |
| Editor and share cost sheet; home cost | `editor/sheets/CostSheet.tsx`, `rooms/HomeDesignCostSheet.tsx`, `homeDesignCostCsv.ts` | set line |
| Vendor form, set section | `pages/vendor/VendorProductEditPage.tsx:1129` | the saving customers will see, or why there is none |
| Mobile card and product page | `apps/mobile/src/catalog/ProductCard.tsx:85`, `app/product/[slug].tsx:54` | saving (3a); the page also gets the piece list, which it lacks today (3b) |
| Search suggestions, inbox, admin, vendor list, assistant, SEO | various | set price only, unchanged |

## 5. Design
### 5.1 One rule for the saving (server)
`apps/api/src/catalog/set-offer.ts`. `singlePrice(product)` is what one piece costs on its own, or null when that can not be claimed:
- the product must pass `PUBLIC_PRODUCT_INPUT` (checked by the query), not be display-only, and not have an importer's estimate (`isPriceIndicative`);
- null for a configurable piece (`configTemplate`) and for a made-to-measure one (`paramSpec`): their price depends on choices the set does not record;
- otherwise the **lowest price it is offered at**: the "Standart" price or the cheapest available variant. `priceDelta` has no minimum
  (`vendor-product.dto.ts:45`), so a variant can cost less than the base. "Standart" counts because the product page offers it next to the variants;
- above 0, and buyable now: a tracked stock of 0, or variants none of which is available and in stock, means no saving. Untracked stock is not sold out.

`setOffer(set, pieces)` returns `{ partsTotal, saving, savingPercent | null }` or null. `partsTotal` is one single price per `BundleMember` row (four
cushions count four times). Null unless every piece and the set have a single price in one currency, the set has no variants of its own, and
`partsTotal > set price`. Decimal arithmetic; the percent is rounded **down** (9,150 / 113,640 = 8.05%, shown as 8%) and is null below 1%.
Computed on every read, never stored, so a changed piece price can not leave a stale claim. A page of cards costs two extra queries, whatever the number
of sets, and none when it holds no set.

### 5.2 Selling a set
`eligible()` accepts a set when all of these hold; otherwise it stays inquiry-only as today:
0. `COMMERCE_SETS_ENABLED` is on: a switch of its own, off by default and refused in production like `COMMERCE_ENABLED`, so opening checkout does not open sets;
1. the set has its own approval, a price above 0, tracked stock, and no variants;
2. it has at least one piece, and every piece is public, purchasable, from the same vendor and itself `eligible()` (approval, no imported
   source, not configurable) with a price above 0, and has no variants, since `BundleMember` can not say which one is delivered (owner decision 8);
3. no made-to-order piece in a set approved as stocked.

`commerceListings` loads the pieces of the sets it was asked for with a second batched query through the same public filter, so a hidden piece
is missing and the set is refused. A set's quote carries `pieces: [{ productId, name, sku, quantity, singleMinor }]`, sorted by product id.

**Contents are part of the agreement.** Editing `bundle_members` changes no price, so today nothing would notice a vendor removing a chair
between cart and payment. Therefore:
- a cart holding a set signs with a new HMAC domain (`cart-quote/v3`): product ids and quantities of the pieces, **plus everything v2 binds** (fulfilment
  mode per line, consent version), so a made-to-order set loses nothing. Carts without a set keep v1 or v2 byte for byte. A change gives `COMMERCE_QUOTE_CHANGED`;
- reservation, dispatch and hold **lock the piece ids together with the set id** (sorted, one statement) and compare ids and quantities with the frozen
  ones where they compare price now. A difference takes the existing paths (`COMMERCE_CHECKOUT_REQUIRES_REFRESH`, or manual review once money has moved);
- `singleMinor` is read and frozen at checkout and is **never compared later**: a piece's own price is information, the buyer pays the set price.

**Known limit: the set and its pieces do not share stock.** Selling a set does not lower the pieces' stock, so the last cushion could be sold twice.
Reserving pieces means several reservations per line in the hold, refund and restore code (section 2), the riskiest part of the module. Commerce is
off, so v1 does not do it; it becomes a condition in `commerce-activation.md` before live sales (owner decision 4).

### 5.3 A placed set in the room cost
The scene remembers it, as an optional list next to `compositions`:

```ts
sets?: { id: string; setProductId: string; itemIds: string[] }[]   // at most 40 records, 1 to 40 ids each
```

Why a list and not a tag on each item: a duplicated item gets a new id, so a copy can never join the set by accident (`findDuplicatePlacement`
spreads the source item, `editor.store.ts:2812`). Why not guess from the pieces present: two sets can share the same pieces
(OC-42 has such a pair), so a guess is ambiguous.

`summarizeCost` gets `options.sets?: ReadonlyMap<setProductId, { name, price, currency, vendor, members: productId[], offer }>`. **Absent means single prices**,
so no caller changes by accident. With it, a record is priced as a set when all hold: every id exists once and belongs to no earlier record; the
items' product ids, with repeats, equal the set's **current** members; no item has a variant, `params` or `config`; the set has an `offer`. If it saves
nothing the pieces are priced singly, so a set never raises the total. The server loads the sets itself; a forged record gains nothing without the pieces.

The result is **one** `CostLine` in place of the piece lines: `itemId` = `set:<record id>` (never an item id, so nothing mistakes it for one piece),
`productId` = the set, `unitPrice` = the set price, and `set: { itemIds, pieces: [{ productId, name, quantity }], partsTotal, saving, savingPercent }`.
Consumers that add up lines are then right without a second rule. `itemCount` keeps counting pieces; the home merge adds up equal sets. Set rows go
only into `options.sets`, never into `dims`: a set is not something that stands in the room.

| Caller of `summarizeCost` | `sets` |
| --- | --- |
| `designs.service.ts:1011, 1696, 1882` (save, view, share), `messaging/design-snapshot.ts:37`, web `costOf.ts:57` | passed |
| `ai/chat/design-tools.ts:1004` (remove card) | passed for the totals; piece prices from a second call without it |
| `ai/chat/design-tools.ts:1035`, `ai/propose/budget.ts:112` (one item, scratch scene) | absent, stays so |

**Assistant.** Three readers look a line up by item id: the remove card (`design-tools.ts:1014`), the pipeline's `costLines` (`pipeline.ts:1276`) and
`existing-suggestions.ts:218, 249`. A piece of a set has no line, so a removal would read as 0 TL. They get single prices from a call without
`sets`. The remove card and the suggestions take the change of the **total** from calls with it and say so when it goes **up**: today
`saving > 0 ? ...` hides an increase.

| Action | Result |
| --- | --- |
| Delete a piece | the record is dropped (`filterSceneItems`, `sceneFilter.ts`, next to `withoutBrokenCompositions`; the editor's delete runs through it, `runs.ts:280`); the rest count singly, and a notice says so |
| Swap, change size or colour of a piece | the record stays but does not match, so single prices and the notice; swapping back makes it a set again |
| Undo | a set again: undo restores the whole scene, record included |
| Move, turn or duplicate a piece | the set stays; the copy counts singly |
| Place the set twice | two records, judged separately; breaking one leaves the other. A 41st set is placed without a record, and a message says it counts singly |
| Vendor changes members, hides the set or a piece | single prices from the next load (a changed price: the new price) |
| Copy one's own design (`designs.service.ts` `duplicate`) | records are kept |
| Accept a copy invite (`sharing.service.ts` `accept`) | `sets` is stripped before `assertCopyFeatures`, as `cameras` is: single prices |
| Share | records of published sets only, none with a hidden piece (`filterSceneItems`). The share sends a slim `sets` list (id, name, price, offer, member ids), never `editorBatch`'s unfiltered members, and `placedSets` in its `features` |
| Designs saved before this ships | single prices, as now. Their origin was never stored and is not guessed; placing the set again fixes it |

The notice matters: deleting one 800 TL piece from the example set **raises** the total by 8,350 TL.
Lighting: `sets` is stripped from the bake signature beside `cameras` (`bakeSignature.ts:123`), or placing a set would make a finished bake stale.
**Older clients.** They would drop the unknown field on save, so it gets a capability key `placed-sets-v1` and flag `PLACED_SETS_ENABLED`, like every
such field (`packages/scene-schema/src/capabilities.ts`). An old open tab gets the existing "reload" answer. The installed mobile app does not
write scenes itself; no direct scene save was found in `apps/mobile/src`. With the flag off: `addBundle` writes no record, new records are
refused, stored ones stay saveable and are priced singly.

### 5.4 Data model and migration
`2026MMDDhhmmss_oc43_order_line_pieces`, additive, no backfill. Table `commerce_order_line_pieces` (`CommerceOrderLinePiece`): `order_line_id` (foreign key, Restrict) and `product_id` (a snapshot without a foreign key, like
the order line's own) as the key; `product_name`; `sku?`; `quantity` per one set; `single_minor`, the price of one piece at checkout, never charged.
Checks: `quantity BETWEEN 1 AND 40`, `single_minor > 0`. Reservation refuses a set line without pieces. Rollback file: refuses while the table has rows,
then drops it, as the OC-42 one does. `sets` lives in the design JSON and needs no migration.

### 5.5 API (all additive; regenerate `openapi.json` and `schema.d.ts`)
- Card, product detail, editor batch: `setOffer: { partsTotal, saving, savingPercent | null } | null`.
- Vendor list and vendor detail (as `setPiecePrices`, by member id): `setPiecePrice: number | 'SOLD_OUT' | null`, by the same functions. The form adds
  these up itself, because the vendor needs the answer for the values on the screen, before saving; the server's rule stays the only one.
- Commit 4b: the set products named in `scene.sets` are loaded for the editor and the share as the slim list of 5.3.
- Cart quote, buyer order line, vendor order line: `pieces?: [{ productId, productName, sku, quantity, singleMinor }]`.
- `CostLine.set?` as in 5.3, optional in quote, presentation and inquiry snapshots; stored ones stay valid. `design-snapshot.ts:52` and
  `vendor-inbox.service.ts:450` copy lines field by field and must name `set`; `quoteBody` lists the pieces under the set, or a vendor reads one name.
- No new endpoint and no new request field on cart or checkout. The client never sends a price, a saving or a list of pieces.

### 5.6 Web and mobile
- Order, on cards, the product page and the editor catalogue: the set price first and largest; then "Parçalar tek tek: ~~113.640 TL~~", the amount
  struck through and its label not; then "Takım olarak 9.150 TL daha uygun (%8)". Never called an old or former price. The strike is only a style on real
  text, so a screen reader hears it. When one of the three amounts has kuruş all three show two decimals, otherwise none does.
- Vendor form: the saving for the prices and pieces on the screen. A draft set has its own sentence, so it does not blame its pieces.
- Cart, checkout, buyer order and vendor order list the pieces under the set line, "6 x Sandalye"; quantity is per set, with the line quantity kept visible.
- Cost sheet: one row for the set with its pieces folded under it, and the saving. Mobile shows the cart button whenever the API says `commerceAvailable`, so its product page must list the pieces **before** sets become orderable.

### 5.7 New sentences
| Key | tr | en |
| --- | --- | --- |
| `catalog.set.partsTotal` | Parçalar tek tek: ~~{{amount}}~~ | Pieces bought singly: ~~{{amount}}~~ |
| `catalog.set.saving` | Takım olarak {{amount}} daha uygun (%{{percent}}) | {{amount}} less as a set ({{percent}}%) |
| `catalog.set.savingNoPercent` | Takım olarak {{amount}} daha uygun | {{amount}} less as a set |
| `editor.costSet.limit` | Bu takım tek tek fiyatlandırılıyor: bir tasarımda en fazla 40 takım tutulur. | This set is priced singly: a design keeps at most 40 sets. |
| `editor.costSet.pieces` | Takım, {{count}} parça | Set, {{count}} pieces |
| `editor.costSet.broken` | Takım bozuldu. Kalan parçalar tek tek fiyatlandırılıyor. | The set is no longer complete. The remaining pieces are priced singly. |
| `commerce.setContents` | Takımın içindekiler | What is in the set |
| `vendorProducts.bundle.offer` | Bu fiyatlarla müşteriye gösterilecek avantaj: {{amount}} | Saving customers will see at these prices: {{amount}} |
| `vendorProducts.bundle.offerDraft` | Takım henüz yayında değil. Yayınlanınca gösterilecek avantaj: {{amount}} | The set is not published yet. Saving shown once it is: {{amount}} |
| `vendorProducts.bundle.noOfferPieces` | Avantaj gösterilmez: parçalardan biri yayında değil ya da sabit fiyatı yok. | No saving will be shown: a piece is not published or has no fixed price. |
| `vendorProducts.bundle.noOfferSoldOut` | Avantaj gösterilmez: parçalardan biri tükendi, tek başına satın alınamıyor. | No saving will be shown: a piece is sold out and can not be bought singly. |
| `vendorProducts.bundle.noOfferStore` | Mağazan henüz onaylı değil; onaylanana kadar müşteriler ürünlerini ve avantajı göremez. | Your store is not approved yet; until it is, customers see neither your products nor the saving. |
| `vendorProducts.bundle.noOfferPrice` | Avantaj gösterilmez: parçaların toplamı ({{amount}}) takım fiyatını geçmiyor. | No saving will be shown: the pieces together ({{amount}}) do not cost more than the set. |
| `vendorProducts.bundle.noOfferVariants` | Avantaj gösterilmez: takımın kendi seçenekleri var. | No saving will be shown: the set has options of its own. |

## 6. What stays out
Lifting the production gate or connecting live payment; shared stock (5.2), several parcels per order, refunding a piece automatically; choosing colours
inside a set, sets with variants, nested sets, samples and AI placement of sets; buying a room or a placed set from the editor (no cost line can be bought
there today); coupons, "was" prices, guessing sets in old designs.

## 7. Commits, in order
| # | Commit | Size | Live effect |
| --- | --- | --- | --- |
| 1 | `setOffer`, API fields, client regeneration | about 350 lines | none visible |
| 2 | Saving on web cards, product page, editor catalogue, vendor form; sentences | about 350 | **saving visible** |
| 3a | Saving on the mobile card and product page | about 200 | with the next app release |
| 3b | Piece list on the mobile product page: needs `bundleMembers` in the detail contract, and `fix/public-set-members` first (hidden pieces) | about 100 | with an app release |
| 4a | Scene field `sets`, capability key, flag, copy, share, pruning, bake signature | about 300 | none, flag off |
| 4b | `summarizeCost` option, set loading, snapshots, quote text, home merge, assistant readers | about 450 | none, flag off |
| 5 | Editor: write the record, notice, cost sheet, home cost and CSV | about 400 | **room total right** once the flag is on |
| 6 | Order pieces: migration, eligibility, quote v3, checkout, reservation, dispatch and hold comparison | about 600 | none, commerce off |
| 7 | Pieces in cart, checkout, buyer and vendor orders (web); activation checklist entries | about 250 | none, commerce off |

Sizes are estimates including tests. 1 to 3, 4a to 5 and 6 to 7 can ship separately; 6 depends on 3b for mobile. Commit 6 needs an API and a security review.
Evidence for 1 and 2 (2026-12-24): affected unit files (API, web, mobile), types and lint pass; `catalog-bundle.e2e.ts` passes on a throwaway stack; looked at in
Chromium at 320 px and 1280 px in both languages: cards, product page, editor catalogue, vendor form.

## 8. Tests
- `setOffer`: the example; a repeated piece counted each time; a cheaper variant used, an unavailable one ignored; null for a hidden, sold-out, deleted, display-only,
  estimated, free, configurable, made-to-measure or other-currency piece; null when equal or dearer; percent rounded down, null below 1%. Card list:
  a constant number of queries. Web: only the labelled parts total is struck; the form's figure follows unsaved prices; a draft gets its own sentence.
- `summarizeCost`: whole set; each row of the table in 5.3; two copies with one broken; two different sets sharing products; an item in two records;
  missing ids; changed members; no `options.sets` or no `sets` in the scene gives byte-identical output; the assistant's piece prices and an increase.
- Agreement: web and API give the same total for the same design; the sum of lines equals the vendor subtotal in home, quote, presentation, inquiry and inbox.
- Scene: old client answered 409; flag off keeps, refuses and copies as in 5.3; a share hides an unpublished set; delete, undo and redo.
- Commerce e2e (existing fake provider): buy a set and one of its pieces together; every refusal in 5.2; a member removed or repeated between cart and
  checkout, checkout and reservation, dispatch and hold; tokens for carts without sets unchanged; same request key returns the same order; commission
  on the set price; full and partial refund; order still readable after the set and a piece are deleted; another buyer or vendor can not read the pieces.
- Migration chain, rollback, rollback refused while rows exist; web and mobile components, screen-reader text, tr and en complete.

## 9. Risks and questions for a lawyer or accountant
1. **Reference price.** A struck-through amount can read as "this used to cost". Ours is the current sum of the pieces, so its label always says "pieces
   bought singly" and no text says discount or old price. Turkish price-label and advertising rules may limit which reference price may stand next to
   a saving. Not legal advice, not researched here: have a lawyer look at it. By the owner's decision this is a note, not a condition for the deploy.
2. **Inflated piece prices.** A vendor could raise piece prices to make a set look cheaper. The pieces are really on sale at that price, which limits
   it; no price history is kept to detect it.
3. **Before live sales:** VAT on one line of goods with different rates (accountant); may a buyer return two of six chairs, at which price (lawyer).
4. **Overselling** through separate stock (5.2). **Old snapshots**: quote requests sent before commit 4b keep the higher total, on purpose.

## 10. Deploy
Only through `main` and `infra/deploy.sh origin/main`, on the owner's go; OC-42 first.
1. Commits 1 and 2, no migration. There is no switch: the saving is visible as soon as they are live. To undo, deploy the previous build.
2. Commits 4a, 4b and 5 with `PLACED_SETS_ENABLED` off; check the site; turn it on; place, break and undo a set on a test design. To undo, turn the flag off:
   totals return to single prices and nothing is lost. Do not deploy an API older than commit 4a after that, since it would drop the records.
3. Commits 6 and 7: manual backup, migration, `COMMERCE_ENABLED` stays off. To undo, previous build first, then the rollback file.

## 11. Decisions for the owner
| # | Question | Recommended default |
| --- | --- | --- |
| 1 | Checkout is closed on live for every product. Ship the saving and room cost now and keep set checkout ready but closed? | Yes |
| 2 | How to show the saving? | **Decided 2026-12-24:** with the parts total struck through and labelled, from the start |
| 3 | After one piece is removed, do the rest go to single prices? | Yes, with a notice and undo |
| 4 | Separate stock for set and pieces at first? | Yes while checkout is closed; shared stock before live sales |
| 5 | Commission on a set: by the set's own category, on the set price? | Yes |
| 6 | Does a set use one place of the plan's per-room limit, or one per piece (a sofa set of six and a dining set of nine; free plan: 10 per room, 30 in total)? | One per piece, as now. If a set counted as one, deleting a chair would raise the count and could block saving. If this hurts, raise the limit instead |
| 7 | Return of single pieces from a set? | Only by agreement through the existing partial refund, until the legal review |
| 8 | Pieces with colour variants (a cushion in five colours): today such a set can show its saving but can not be ordered | Open. Either the vendor fixes one variant per piece, or the buyer chooses; needed before commit 6 |
