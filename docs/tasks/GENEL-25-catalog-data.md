# GENEL-25: no price below zero, no unpublished product and no vendor-only field in public answers

Branch `fix/genel-katalog-veri`, from `main` a383fee6c. Status: implemented; review findings repaired, waiting for the second look. ClickUp z8tj1j8tn1.
Requirements: FR-VND-01/08 (listings, import), FR-VND-02 (a saved design keeps rendering), FR-CAT-03 (product detail).

## Goal

1. No saved listing has a variant whose price is below zero.
2. A product that is not public is given only to an account whose own design already holds it.
3. Public product and store answers carry the fields of their contract and nothing else.

## Facts (line numbers of `main`)

**Price.** An item has one variant; its price is the base price plus that variant's difference (`packages/scene-engine/src/cost.ts`,
`apps/api/src/commerce/listing.ts`, `apps/api/src/catalog/set-offer.ts`, web `ProductPage.tsx:78`, mobile `catalog/detail.ts`).
Differences are never added up. A base price of 0 is allowed (`@Min(0)`, the form, the CSV); publishing a SURFACE and paying need more
than 0. A negative difference is a normal way to sell a cheaper variant. `priceDelta` had only `@IsNumber()`
(`dto/vendor-product.dto.ts:45-48`). Writers: create and update (`vendor-products.controller.ts`), the CSV import
(`vendor-imports.service.ts`; it changes the base price, never a difference). The catalogue importer writes a difference of 0 only.
Admin pages have no price edit, there is no "duplicate listing", and mobile edits only sizes.

**Batch.** `GET /products/batch` (`products.controller.ts:63`) is public and returned every row by id: drafts, deleted rows, rows of
a store that is not approved, with name, price, sizes and model addresses. Callers of `editorBatch`:

| Caller                                                           | Needs a product that is not public?                                                    |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Web editor opening a design; changing a family member of an item | yes, of the person's own design (`saved: true`)                                        |
| Web: add, replace, chips, AI proposal, modular, bedding          | no, each handles a missing product                                                     |
| Mobile: product link in a message (`DesignSnapshotCard`)         | no, it opens the public page (404) and has a text for a missing one                    |
| Share link and a professional's client view (`sharing.service`)  | no, it asks inside the server for ids it has already filtered to published ones        |
| AI candidates and proposals                                      | inside the server; they read `available` themselves                                    |
| Vendor preview, model review, admin                              | they never call it: the preview uses the form, the others have their own scoped routes |

**Save.** Finishes and doors that changed must be public (`designs.service.ts:697-773`), placed items were not checked: any row that
was not deleted was accepted, and the answer named and priced it.

**Fields.** `products.service.ts:730` spread the variant row (`sku`, `stock`, `minStock`, `leadTimeDays`), and
`vendors-public.controller.ts:47` the location row (`pinDeviationM`, `verifiedAt`, `openingHours`, `appointmentOnly`). No client
reads them from the public answers.

## Decisions

1. **`price + priceDelta >= 0`**, 0 allowed as for the base price.
   - Create compares the request; update compares what will be stored, in its transaction and under the row lock of the listing, so
     two overlapping saves cannot pass it together. Only a request that sends `price` or `variants` is judged: through the
     API an old row can still be renamed or hidden. The web form always sends both, so it asks to repair the price first.
   - Answer: 400 `VARIANT_PRICE_NEGATIVE`. The vendor form says it at the price difference before sending.
   - Import: the row is an error (`E_PRICE_BELOW_VARIANT`). The write itself carries the condition too, so a variant made cheaper
     after the plan was built gives 409 `IMPORT_STALE` and nothing of that batch is written.
2. **Not public means `available: false`** in the editor's own sense. Status alone cannot tell "was public once": a draft can be
   deactivated or deleted. So the right follows the account, not the row: the public route returns available rows to everybody, and
   the others only when a live design of the signed-in caller holds the id (item, finish, door or window), or held it when the caller
   placed it there. `editorBatch` itself is unchanged. Who receives a copy of a design holds its products from then on and gains the same right.
   - The rule is in one file for the batch and for the save: `apps/api/src/catalog/held-products.ts`.
   - "Held before" is proved by the `PLACE` event (account, product, `metadata.designId`). Only `commitPrepared` writes it, after a save that
     passed the rules; no route takes one from a client. Nothing prunes these events; deleting the account unlinks them together with its
     designs. There is no stored earlier version of a design that could serve instead. Default ceiling spots, matched items and items that
     came with a copied design log no event: for these the undo below is refused, with the product's name.
   - The web sends its session only for `saved: true`. A session that is no longer valid gets 401 `TOKEN_INVALID` with
     `placement=saved`, so the client renews it and asks again; otherwise items would be missing without a word.
   - A set with a piece that is not public has an empty `bundleMembers` in the public batch. The editor already refuses such a set.
     The product page already counts those pieces without describing them.
3. **Save and check:** a product that is not offered (the batch's `available`, test listings and hidden demo stores included), not in the
   stored design and not placed in it before is unknown: 400 `PLACEMENT_BLOCKED` with `UNKNOWN_PRODUCT`, the same answer as for an id that
   does not exist, without name or price. The web names the item, so the person knows what to remove. Configured kitchen modules keep their
   own rules.
   - A product that its vendor deleted is still given to the owner's design by the batch, but saving that design is refused with the
     product's name until the item is removed, as before this branch.
   - `POST /designs/:id/opening-product` writes without the save rules and asks the same `offered` rule.
   - Remove, save, undo: an item whose product was withdrawn in between can be saved again in the same design.
   - A new finish, door or window must name an offered product, also at a wall, structure or opening that the room does not have (such a
     reference is ignored, but stored). An id that does not exist is refused alike (the existing 422 codes), so the answer tells nothing.
4. **Fields are listed one by one**, not spread. Reviews of a product that is not public are an empty list, as for a store.

## Existing rows with a price below zero

Nothing fails on them. A buyer sees the negative amount in the product page and the editor total; paying is refused and a set claims no
saving. Read-only query: `SELECT p.id, p.name, p.price, v.id, v.name, v.price_delta FROM products p JOIN product_variants v ON
v.product_id = p.id WHERE p.deleted_at IS NULL AND p.price + v.price_delta < 0;`

## Acceptance criteria

1. Create, update of variants, of the base price alone and of both, two saves at once, and the import: none leaves a price below zero.
   Exactly zero is accepted. An old row can be renamed through the API.
2. A stranger, with or without an account, gets no draft, withdrawn, deleted, taken-down or test product and nothing of an unapproved
   store. The owner's saved design keeps all of its products, also after remove, save and undo; so do the share link's published ones.
3. A stranger cannot save or check a design with such a product and learns neither its name nor its price.
4. Product detail variants and store locations have exactly the contract's keys.
5. No change to the schema, migrations, OpenAPI or `packages/api-client`.

## Follow-ups (not changed)

- `GET /products/:id/family` describes a requested product that is INACTIVE or taken down, as its contract says; a draft that was
  deactivated without ever being public is such a product, if it is in a family.
- The batch description still says that `placement=saved` is "always returned"; changing it changes `openapi.json`.
- Model and photo files are public addresses in object storage: who has an address can open it, whatever the listing's status.
- Undoing the removal of a withdrawn product that has no `PLACE` event (see decision 2) is refused, with its name.
