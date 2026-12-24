# OC-43: selling sets, and showing what a set saves

Status: spec, 2026-12-24. No code yet, no independent review yet. Builds on OC-42, whose open fixes are not repeated here.

Goal: a vendor's set (`Product.isBundle` + `BundleMember` rows, own price) is bought like any product, its pieces stay buyable singly, and
the saving is visible. Example: set 104,490 TL, pieces 113,640 TL singly, saving 9,150 TL (8%).

## 1. What blocks it today
**No product at all can be bought on the live site, not only sets.**

- Production refuses to start with `COMMERCE_ENABLED=on` (`apps/api/src/config/env.schema.ts:851`) or with the iyzico sandbox on (`:854`).
- `IYZICO_SANDBOX_CHECKOUT_READY=on` is refused in every environment (`:857`), and `payment-runtime.ts` returns `checkoutReady: false`. Payment
  exists only as a sandbox adapter with fake-provider tests; there is no live provider.
- `docs/ops/commerce-activation.md` lists what must come first: company, live marketplace agreement, legal review, sandbox proof.

So checkout of sets ships closed. The saving and the room cost work on live without it.

| Place | Today | What it protects |
| --- | --- | --- |
| Cart, checkout, payment | one rule, `!listing.isBundle` in `eligible()` (`apps/api/src/commerce/listing.ts:67`); reached from the cart (`commerce.service.ts:110,139`), checkout (`:196`), reservation (`payment-reservations.ts:83,123`), hold (`payment-hold.service.ts:149`). Answer: 409 `COMMERCE_ITEM_UNAVAILABLE` | SA-1 deferred bundles "until their quantity, pricing or consent rules exist" (`docs/tasks/SA-1-commerce-foundation.md:21`). This spec supplies them |
| Product page | no cart button, because `commerceAvailability` uses the same rule (`listing.ts:109`) | same |
| Samples, AI placing | refused (`catalog/sample-offer.ts:11`, `ai/candidate-query.service.ts:217`, `ai/chat/design-tools.ts:1030`) | one material per sample, one item per slot. Stays |
| Replace, add on top, curtain layer | refused (`editor.store.ts:2181`, `CatalogSheet.tsx:460`) | one item cannot become many. Stays |
| Room cost, share, quote requests, presentations | not refused, but priced as the sum of the pieces, so the total is too high | see section 3 |

## 2. How an order works now, and what a set needs
| Step | Now | For a set |
| --- | --- | --- |
| Price | server only: `selectionPrice` (`listing.ts:73`); the client sends ids, quantity, cart revision; an HMAC quote token binds the amounts (`commerce.service.ts:89`) | the set's own price, same path. The token must also bind the **contents** |
| Order | one order per vendor and checkout; frozen lines; DB check `subtotal = unit x quantity` (`20261209120000_sa1_commerce:155`) | **one line** for the set, plus a frozen list of pieces |
| Payment | one basket item, split, reservation and refund operation per line; code asserts the counts match (`payment-hold.service.ts:131,138`, `payment-refund-worker.ts:244`) | unchanged, because it stays one line. This is why pieces are not order lines |
| Commission | 8 to 12% by vendor and leaf category, frozen per line (`commission.ts`) | on the set price, by the set's own category |
| Tax | not modelled anywhere in the commerce code; SA-3 leaves it out explicitly | unchanged. Mixed VAT rates inside a set: accountant question, section 9 |
| Payout, shipping | payout per line after confirmation; one shipment with one tracking number per order (`CommerceShipment`, key `order_id`) | unchanged; the vendor sees the piece list next to the form. Several parcels stay out, as for any order |
| Stock | `product.stock` or variant stock; null means not orderable; reserved at payment, consumed at hold, restored on some refunds | the **set's own** stock. Vendors can already set it on the stock page and by CSV (`vendor-stock.controller.ts:238`) |
| Cancel, return, refund | claims are per order; a refund is FULL or a PARTIAL amount agreed by both sides (`claim-refund-proposal.service.ts`) | unchanged. One damaged piece is a PARTIAL amount; the frozen single price is the reference |
| Consent | made-to-order lines need consent (`made-to-order.ts`) | a set with a made-to-order piece must itself be approved as made-to-order, else not orderable |

A sale also needs a `CommerceApproval` row, which an operator writes by hand (no UI); each set and each piece needs one.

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
| Web product page | `pages/ProductPage.tsx:195` | full block, and piece prices in the contents list |
| Editor catalogue | `editor/sheets/CatalogSheet.tsx:580` | saving |
| Editor and share cost sheet; home cost | `editor/sheets/CostSheet.tsx`, `rooms/HomeDesignCostSheet.tsx`, `homeDesignCostCsv.ts` | set line |
| Vendor form and preview | `pages/vendor/VendorProductEditPage.tsx:1129,1773` | parts total and saving as customers will see them |
| Mobile card and product page | `apps/mobile/src/catalog/ProductCard.tsx:85`, `app/product/[slug].tsx:54` | saving; the page also gets the piece list, which it lacks today |
| Search suggestions, inbox, admin, vendor list, assistant, SEO | various | set price only, unchanged |

## 5. Design
### 5.1 One rule for the saving (server)

New pure function `setOffer(set, pieces)` in the API catalogue module. It returns `{ partsTotal, saving, savingPercent }` or `null`.

- `partsTotal` = sum of the pieces' current list prices, one per `BundleMember` row (four cushions count four times), base price without a variant.
- Null unless **every** piece passes `PUBLIC_PRODUCT_INPUT`, is not display-only, has no importer estimate price, costs more than 0 and has the
  set's currency, the set itself passes the same tests, and `partsTotal > set price`.
- Decimal arithmetic. The percent is rounded **down** (9,150 / 113,640 = 8.05%, shown as 8%) and is null below 1%.
- Computed on every read, never stored, so a changed piece price can not leave a stale claim. Cards use one grouped query for the sets on the page.

### 5.2 Selling a set
`eligible()` accepts a set when all of these hold; otherwise it stays inquiry-only as today:

1. the set has its own approval, a price above 0, tracked stock, and no variants;
2. it has at least one piece, and every piece is public, purchasable, from the same vendor and itself `eligible()` (approval, no imported
   source, not configurable), with no variants, since `BundleMember` can not say which variant is delivered;
3. no made-to-order piece in a set approved as stocked.

`commerceListings` loads the pieces of the sets it was asked for with a second batched query through the same public filter, so a hidden piece
is missing and the set is refused. A set's quote carries `pieces: [{ productId, name, sku, quantity, singleMinor }]`, sorted by product id.

**Contents are part of the agreement.** Editing `bundle_members` changes no price, so today nothing would notice a vendor removing a chair
between cart and payment. Therefore:

- a cart holding a set signs with a new HMAC domain (`cart-quote/v3`) that adds product ids and quantities of the pieces. Carts without a set keep
  v1 or v2 byte for byte. A change gives the existing `COMMERCE_QUOTE_CHANGED`;
- reservation, dispatch and hold compare the live pieces with the frozen ones where they compare price now. A difference takes the existing paths
  (`COMMERCE_CHECKOUT_REQUIRES_REFRESH`, or manual review once money has moved);
- a piece's **own price** changing is not a contents change: the buyer pays the set price.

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

`summarizeCost` prices a record as a set when all hold:

- every id exists in the scene once and belongs to no earlier record;
- the items' product ids, with repeats, equal the set's **current** members;
- no item has a variant, `params` or `config`;
- the set has a `setOffer`. If it saves nothing, the pieces are priced singly, so a set never raises the room total.

The server loads the set by id and checks this itself; a forged record gains nothing without the real pieces.
The result is **one** `CostLine` for the set in place of the piece lines, with `productId` = the set, `unitPrice` = the set price and an optional
`set: { itemIds, pieces: [{ productId, name, quantity }], partsTotal, saving, savingPercent }`. Every consumer in section 3 that adds up lines
is then correct without a second rule. `itemCount` keeps counting pieces. The home merge adds up the savings of equal sets.

| Action | Result |
| --- | --- |
| Move or turn a piece | still a set |
| Delete, swap, change size or colour of a piece | the remaining pieces count singly; a notice says so, with the existing one-tap undo |
| Undo, or swap back to the same product | a set again (the record is part of the scene; ids that are missing are tolerated) |
| Duplicate a piece | the set stays; the copy counts singly |
| Place the set twice | two records, judged separately; breaking one leaves the other |
| Vendor changes members, hides the set or a piece | single prices from the next load (a changed price: the new price) |
| Copy a design, share it | records are kept. The share keeps only those of published sets, by the filter it uses for items (`sharing.service.ts:149`) |
| Designs saved before this ships | single prices, as now. Their origin was never stored and is not guessed; placing the set again fixes it |

The notice matters: deleting one 800 TL piece from the example set **raises** the total by 8,350 TL.
**Older clients.** They would drop the unknown field on save, so it gets a capability key `placed-sets-v1` and flag `PLACED_SETS_ENABLED`, like every
such field (`packages/scene-schema/src/capabilities.ts`). An old open tab gets the existing "reload" answer. The installed mobile app does not
write scenes itself; no direct scene save was found in `apps/mobile/src`. With the flag off: `addBundle` writes no record, new records are
refused, stored ones stay saveable and are priced singly, and a copy drops them.

### 5.4 Data model and migration
`2026MMDDhhmmss_oc43_order_line_pieces`, additive, no backfill:

```prisma
model CommerceOrderLinePiece {
  orderLineId String  @map("order_line_id")
  productId   String  @map("product_id")      // snapshot, no foreign key, like CommerceOrderLine.productId
  productName String  @map("product_name")
  sku         String?
  quantity    Int                              // per one set
  singleMinor BigInt  @map("single_minor")     // list price of one piece at checkout; information, never charged
  orderLine   CommerceOrderLine @relation(fields: [orderLineId], references: [id], onDelete: Restrict)
  @@id([orderLineId, productId])
  @@map("commerce_order_line_pieces")
}
```

Checks: `quantity BETWEEN 1 AND 40`, `single_minor > 0`. Reservation refuses a line whose product is a set but which has no pieces.
`sets` lives in the design JSON and needs no migration. Rollback file: refuses while the table has rows, then drops it, as the OC-42 one does.

### 5.5 API (all additive; regenerate `openapi.json` and `schema.d.ts`)
- Card, product detail, editor batch, vendor detail: `setOffer: { partsTotal, saving, savingPercent | null } | null`.
- Editor batch: `setPieces: [{ productId, quantity }]` for sets, so the web cost uses the server's figures. The editor and the share also load the
  set products named in `scene.sets`, not only the items' products.
- Cart quote, buyer order line, vendor order line: `pieces?: [{ productId, productName, sku, quantity, singleMinor }]`.
- `CostLine.set?` as in 5.3, carried into quote, presentation and inquiry snapshots as an optional field; stored snapshots stay valid.
- No new endpoint and no new request field on cart or checkout. The client never sends a price, a saving or a list of pieces.

### 5.6 Web and mobile
- One small `SetPrice` component per app: set price first, parts total struck through, saving. Read out as text ("Tek tek 113.640 TL"), not as a bare strike.
- Cart, checkout, buyer order and vendor order list the pieces under the set line, "6 x Sandalye"; quantity is per set, with the line quantity kept visible.
- Cost sheet: one row for the set with its pieces folded under it, and the saving.
- Mobile shows the cart button whenever the API says `commerceAvailable`, so its product page must list the pieces **before** sets become orderable.

### 5.7 New sentences
| Key | tr | en |
| --- | --- | --- |
| `catalog.set.partsTotal` | Parçalar tek tek: {{amount}} | Pieces bought singly: {{amount}} |
| `catalog.set.saving` | Takım olarak {{amount}} daha uygun (%{{percent}}) | {{amount}} less as a set ({{percent}}%) |
| `catalog.set.savingNoPercent` | Takım olarak {{amount}} daha uygun | {{amount}} less as a set |
| `catalog.set.savingShort` | {{amount}} avantaj | Save {{amount}} |
| `editor.costSet.pieces` | Takım, {{count}} parça | Set, {{count}} pieces |
| `editor.costSet.broken` | Takım bozuldu. Kalan parçalar tek tek fiyatlandırılıyor. | The set is no longer complete. The remaining pieces are priced singly. |
| `commerce.setContents` | Takımın içindekiler | What is in the set |
| `vendorProducts.bundle.offer` | Müşteriye gösterilen avantaj: {{amount}} | Saving shown to customers: {{amount}} |
| `vendorProducts.bundle.noOffer` | Avantaj gösterilmiyor. Tüm parçalar yayında olmalı ve toplamları takım fiyatını geçmeli. | No saving is shown. Every piece must be published and together cost more than the set. |

## 6. What stays out
- Lifting the production gate or connecting live payment: its own release with the activation checklist.
- Shared stock between set and pieces (5.2), several parcels per order, and refunding a piece automatically.
- Choosing colours inside a set, sets with variants, nested sets, sample requests and AI placement of sets.
- Buying a whole room or a placed set from the editor (no cost line can be bought there today), coupons, "was" prices, guessing sets in old designs.

## 7. Commits, in order
| # | Commit | Size | Live effect |
| --- | --- | --- | --- |
| 1 | `setOffer`, API fields, client regeneration | about 350 lines | none visible |
| 2 | Saving on web cards, product page, editor catalogue, vendor form; sentences | about 350 | **saving visible** |
| 3 | Saving and piece list on mobile | about 200 | with the next app release |
| 4 | Scene `sets`, capability and flag, `summarizeCost`, server and share loading, snapshots and home merge | about 600 | none, flag off |
| 5 | Editor: write the record, notice, cost sheet, home cost and CSV | about 400 | **room total right** once the flag is on |
| 6 | Order pieces: migration, eligibility, quote v3, checkout, reservation, dispatch and hold comparison | about 600 | none, commerce off |
| 7 | Pieces in cart, checkout, buyer and vendor orders (web); activation checklist entries | about 250 | none, commerce off |

Sizes are estimates including tests. 1 to 3, 4 to 5 and 6 to 7 can ship separately; 6 depends on 3 for mobile. Commit 6 needs an API and a security review.

## 8. Tests
- `setOffer`: the example; a repeated piece counted each time; null for a hidden, deleted, display-only, estimated, free or other-currency piece;
  null when equal or dearer; percent rounded down, null below 1%. Card list: a constant number of queries for a page of sets.
- `summarizeCost`: whole set; each row of the table in 5.3; two copies with one broken; two different sets sharing products; an item in two records;
  missing ids; changed members; a scene without `sets` gives byte-identical output.
- Agreement: web and API give the same total for the same design; the sum of lines equals the vendor subtotal in home, quote, presentation, inquiry and inbox.
- Scene: old client answered 409; flag off keeps, refuses and copies as in 5.3; a share hides an unpublished set; delete, undo and redo.
- Commerce e2e (existing fake provider): buy a set and one of its pieces together; every refusal in 5.2; a member removed or repeated between cart and
  checkout, checkout and reservation, dispatch and hold; tokens for carts without sets unchanged; same request key returns the same order; commission
  on the set price; full and partial refund; order still readable after the set and a piece are deleted; another buyer or vendor can not read the pieces.
- Migration chain, rollback, rollback refused while rows exist; web and mobile components, screen-reader text, tr and en complete.

## 9. Risks and questions for a lawyer or accountant
1. **Reference price.** A struck-through amount can read as "this used to cost". Ours is the current sum of the pieces, so the text says
   "pieces bought singly" and avoids the words discount and old price. Turkish price-label and advertising rules may limit which reference price can
   be shown next to a discount, and may look at the lowest recent price. This is not legal advice and was not researched here: ask a lawyer
   before commit 2 goes live.
2. **Inflated piece prices.** A vendor could raise piece prices to make a set look cheaper. The pieces are really on sale at that price, which limits
   it; no price history is kept to detect it.
3. **Before live sales:** VAT on one line of goods with different rates (accountant); may a buyer return two of six chairs, at which price (lawyer).
4. **Overselling** through separate stock (5.2). **Old snapshots**: quote requests sent before commit 4 keep the higher total, on purpose.

## 10. Deploy
Only through `main` and `infra/deploy.sh origin/main`, on the owner's go; OC-42 first.

1. Commits 1 and 2 after the answer to risk 1. No migration.
2. Commits 4 and 5 with `PLACED_SETS_ENABLED` off; check the site; turn it on; place, break and undo a set on a test design. To undo, turn the flag off:
   totals return to single prices and nothing is lost. Do not deploy an API older than commit 4 after that, since it would drop the records.
3. Commits 6 and 7: manual backup, migration, `COMMERCE_ENABLED` stays off. To undo, previous build first, then the rollback file.

## 11. Decisions for the owner
| # | Question | Recommended default |
| --- | --- | --- |
| 1 | Checkout is closed on live for every product. Ship the saving and room cost now and keep set checkout ready but closed? | Yes |
| 2 | How to show the saving? | Parts total struck through, labelled "Parçalar tek tek", with TL and percent, after a lawyer's yes. Until then the TL saving without a strike |
| 3 | After one piece is removed, do the rest go to single prices? | Yes, with a notice and undo |
| 4 | Separate stock for set and pieces at first? | Yes while checkout is closed; shared stock before live sales |
| 5 | Commission on a set: by the set's own category, on the set price? | Yes |
| 6 | Does a set use one place of the plan's per-room limit, or one per piece (a sofa set of six and a dining set of nine; free plan: 10 per room, 30 in total)? | One per piece, as now. If a set counted as one, deleting a chair would raise the count and could block saving. If this hurts, raise the limit instead |
| 7 | Return of single pieces from a set? | Only by agreement through the existing partial refund, until the legal review |
