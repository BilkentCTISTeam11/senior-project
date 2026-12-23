# PRO-V1-8: Off-platform products in a client project (placeholder in 3D, separate cost line, supplier report)

ClickUp: v1-8, parent "İç mimar Pro paketi" (z8tj1j61x2). Branch `feat/pro-v1-8-external-products`, from `main` 858bc075f.

Status: **spec, not reviewed, nothing implemented**. D7 (report contents) is approved by the owner. The other decisions are
defaults; Q1–Q2 in section 12 are the owner's.

## 1. Goal and acceptance

An interior designer cannot finish a home with Renoda vendors only. They add a product from elsewhere to a project (photo,
size, price, supplier, link), place it as a simple box, and see it as a separate "platform dışı" line in the cost list and in
the client presentation. Admins see which outside suppliers are used most, as a vendor invitation list.

- **Acceptance 1:** the external product shows in the plan, in the render and in the cost list.
- **Acceptance 2:** the admin report counts suppliers.
- **Never:** an external product in the public catalogue, search, map, AI candidates or another person's account.

## 2. How a scene refers to an external product

|                   | Option 1: project-scoped table + `external:` id (**chosen**)                      | Option 2: hidden rows in `products` under a platform vendor                                                                                                                                                                                                             |
| ----------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Leak risk         | None by construction: no query on `products` can return the row.                  | Every reader needs a guard. About 118 non-spec API files mention `productId`. `GET /products/batch` is anonymous and `editorBatch` returns inactive and deleted products by id (`catalog/products.service.ts:490`), so a name, price and photo would be readable by id. |
| Tenant isolation  | Rows are read by owner; without an owner nothing is read (section 5).             | `products` has no owner. The scene loader (`designs.service.ts:1618`) takes no user, so a foreign id would price and draw.                                                                                                                                              |
| Required data     | Only what the designer types.                                                     | Needs a vendor, a category, a unique slug and a price (`schema.prisma`, `Product`); a fake vendor would enter vendor metrics, inquiries and quote requests.                                                                                                             |
| Readers to change | `itemDims`, the scene loaders, cost, sharing, and five AI call sites (section 5). | Few in the editor, many exclusions elsewhere, and each new catalogue feature must remember one more.                                                                                                                                                                    |
| After deletion    | The item carries its own size, so the design stays valid.                         | A deleted product is `UNKNOWN_PRODUCT`, always BLOCK (`scene-engine/src/validation.ts:1303`), so the design could not be saved.                                                                                                                                         |

The existing display-only products (Açık Katalog) are no precedent: they are public on purpose.

**Item shape** (`PlacedItemSchema`, `scene-schema/src/index.ts:631`):

- `productId: "external:<uuid>"`. The field is already a plain non-empty string, so no reader fails to parse it.
- New optional strict `external: { kind, width, depth, height }` (metres). Both or neither: an `external:` id without the block,
  or the block with another id, is a schema error.
- Not allowed together with `variantId`, `config`, `params`, `runId`, `slot`, `runOffset`, `compositionId`, `host`, `shelf`,
  `fold` or `parentItemId`. Anchor is FLOOR, WALL or CEILING. `assetVersion` is 1.
- Name, price, supplier, link and photo are never in the scene.

The scene copy of the size is the fallback, not a second source: where the row is loaded its size wins, and each save
re-stamps the block from the row.

## 3. Decisions

| #   | Decision                                                                                                                                                                                                                                                                                      | Why                                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **An external product belongs to one project** and is placeable only in designs whose home is linked to that project (`designs.home_id` → `project_homes`).                                                                                                                                   | ClickUp: "specific to the project".                                                                                                                                                          |
| D2  | **Fields:** name, kind, anchor, width/depth/height; optional price (TRY), supplier name, link, one photo.                                                                                                                                                                                     | A designer often has the size before the price.                                                                                                                                              |
| D3  | **Kind** is one of `general`, `rug`, `table`, `chair`; it only picks the overlap rules (`validation.ts:243-245` works on category slugs: `hali`, `masa`, `sandalye`, none). `rug` and `chair`/`table` are FLOOR only. No SURFACE items, no items on top of an external one, no light sources. | The existing collision rules need nothing more; the rest needs a real model.                                                                                                                 |
| D4  | **Placeholder is the client-side box** the editor already draws for a product without a GLB, with the photo on its sides (`editor/three/PlacedItemMesh.tsx` `Proxy`, `proxyTexture.ts`). The worker's `generate-parametric` job is not used.                                                  | That job writes catalogue assets. The box needs no job, no waiting and no storage, and the render keeps it (`render/buildRenderScene.ts:298-305` skips only `loading` and `failed-fixture`). |
| D5  | **The link is stored and shown, never fetched by the server.** `http`/`https` only, no user info in the URL, at most 2000 characters, rendered with `rel="noopener noreferrer nofollow" target="_blank"`.                                                                                     | No SSRF surface, no scraping.                                                                                                                                                                |
| D6  | **Cost: a separate `external` group.** `CostSummary.total` keeps meaning "Renoda vendors". The screens show both sums and an explicit grand total.                                                                                                                                            | `total` feeds inquiries, the AI budget, quote requests and older clients; silently adding other shops' prices would change them.                                                             |
| D7  | **Admin report** shows supplier name, site host and number of projects only. Never the designer, client, project, product or full link.                                                                                                                                                       | Approved by the owner.                                                                                                                                                                       |
| D8  | **Client presentation:** ordinary approvable items labelled "Platform dışı ürün", with name, photo, quantity and price, counted in the client's total. Supplier name and link are not shown to the client.                                                                                    | The client approves a home, not a vendor list; the source is the designer's trade knowledge. See Q1.                                                                                         |
| D9  | **Public design share:** the box stays, labelled "Platform dışı ürün". No typed name, price, supplier, link or photo, and no external cost group.                                                                                                                                             | Anyone with the link can open a share; the presentation is the channel for telling the client more.                                                                                          |
| D10 | **Copy to another account:** the item becomes a box with a new, non-resolving `external:` id and its kind and size. No row or photo is copied.                                                                                                                                                | Same direction as cameras and matcher origin, which a copy also drops (`sharing.service.ts:466-470`).                                                                                        |
| D11 | **Home leaves the project:** placed items keep name and price for the owner; no new ones can be placed. **Product, project or account deleted:** rows and photos go, placed items stay as nameless, priceless boxes.                                                                          | A design must never become unsavable or lose furniture because of an action on another page.                                                                                                 |
| D12 | **Pro gate on create only**, with the existing action `project.create`. After a downgrade everything stays readable, editable and deletable.                                                                                                                                                  | Same rule as projects (V1-2).                                                                                                                                                                |
| D13 | **Flag `EXTERNAL_PRODUCTS_ENABLED`, default false.** Off: no card, no editor entry, create and new placements refused (422 `FEATURE_DISABLED`); stored items still load, draw and save.                                                                                                       | Repo flag rule.                                                                                                                                                                              |

## 4. Data model

Migration `20261224100000_pro_v1_8_external_products`, expand-only (one new table), rollback in `apps/api/prisma/rollbacks/`.

`external_products`: `id`, `project_id` → `projects` CASCADE, `user_id` → `users` CASCADE (always the project's owner), `name`,
`kind`, `anchor`, `width_m`, `depth_m`, `height_m`, `price` DECIMAL(12,2) null, `supplier_name` null, `supplier_key` null,
`link` null, `link_host` null, `photo_key` null, `photo_url` null, `created_at`, `updated_at`. Indexes: `(project_id, created_at)`,
`(user_id)`, `(supplier_key)`. CHECK constraints repeat the limits below. No price history, no currency column (TRY only).

**Limits:** 200 products per project (409 `EXTERNAL_PRODUCT_LIMIT`, counted under the project row lock); name 1–160, supplier
2–120 characters, control characters refused; each side 0.01–10 m (height ≤ 6 m); price 0–100,000,000. Photo: JPEG, PNG or WebP,
≤ 10 MB in, re-encoded with sharp like presentation renders (`presentations.service.ts` `prepareRender`: input pixel limit,
metadata dropped) to WebP ≤ 1200 px. Writes 30/min, photo uploads 10/min. Placed items count toward `MAX_SCENE_ITEMS` and the
plan's placement quota like any other.

**Photo storage:** a prefix of its own with one-way user and project tags, as `presentationPrefix` does. The URL is
unguessable but public, like presentation renders. Replacing or deleting removes the old object, unless a published
presentation of the project uses it; then it stays until the project is deleted. Project and account deletion purge the prefix
inside `ProjectsService.remove` and `purgePresentationFiles`, so `apps/api/src/users` needs no edit.

## 5. API

| Endpoint                                                    | Notes                                                                                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /projects/:id/external-products`                       | Owner only; newest first.                                                                                                                  |
| `POST /projects/:id/external-products`                      | JSON. Pro gate, flag, limit.                                                                                                               |
| `PATCH` / `DELETE /projects/:id/external-products/:pid`     | Owner only.                                                                                                                                |
| `PUT` / `DELETE /projects/:id/external-products/:pid/photo` | Multipart, one file; 400 `INVALID_IMAGE`.                                                                                                  |
| `GET /designs/:id/external-products`                        | Owner only: `{ project: {id, name} \| null, placeable: [...], placed: [...] }`. `placed` also covers items of a project the home has left. |
| `GET /admin/external-suppliers` (+ `.csv`)                  | Section 8.                                                                                                                                 |

A foreign or unknown id is the same 404 everywhere.

**Scene save and check** (`apps/api/src/rooms/designs.service.ts`):

- New capability `external-products-v1` in `SCENE_CAPABILITIES`, with entries in `SCENE_CAPABILITY_FLAGS`, `SCENE_FEATURE_CHECKS`,
  `features()` and `assertCopyFeatures`. An older client gets the usual 409 `SCENE_CAPABILITY_REQUIRED` and opens read-only.
- A reference that is **not in the stored scene** must be a row of this user, in a project linked to the design's home. Otherwise
  422 `EXTERNAL_PRODUCT_INVALID`, with one body for foreign, unknown, deleted and unlinked ids. `check` applies the same rule.
- References already in the stored scene stay savable. The server re-stamps their block from the row; when there is no row it
  keeps the stored block and ignores the client's.
- The loaders (`catalogFor`, `catalogForScenes`, `catalogForProductIds`) get an optional `externalOwnerId`. **Absent means no
  external row is read.** The owner is always the authenticated user, never derived from `scene.roomId` (which `check` does not
  compare with the design).
- `newlyPlacedItems` (`place-events.ts`) skips external items: `interaction_events.product_id` is a foreign key to `products`.

**AI.** The engine's `itemDims` falls back to the item's block, but 76 lines under `scene-engine/src/layout` read
`products.get(item.productId)` directly: the solver would see no obstacle there, and `cohesion.ts` assumes a hit. A helper
`withExternalDims(dims, items)` adds the block sizes to the map. The loaders that receive a scene call it themselves;
`catalogForProductIds` receives ids only, so its five callers (`ai/propose/pipeline.ts:720, 940, 1269, 1277`,
`ai/layout-alternatives/layout-alternatives.service.ts:423`) must call it. **That is outside this task's folders and needs the
lead's go.** The AI gets a category and a size; the typed name, price, supplier and photo are never sent to the provider.

## 6. Engine, plan, cost

- **Validation, collision, home view:** through `itemDims`; no `UNKNOWN_PRODUCT` for an external item. `homes.contents.ts` works
  unchanged and shows the size of the last save.
- **Plan (V1-3) and PDF (V1-4):** drawn and numbered like other furniture; the legend shows the name and "Platform dışı" in the
  vendor column (a deleted product: "Platform dışı ürün"). `furnitureKey` already separates by id and size.
- **Cost:** `CostSummary.external?: { lines: [{ productId, name, quantity, unitPrice | null, total | null }], subtotal, unpricedCount }`.
  Absent when the scene has none. An unpriced line reads "Fiyat girilmedi" and is not counted as 0. `mergeCosts` merges it over
  rooms; the CSV gets a "Platform dışı" section through the existing formula-safe `cell`.
- **Quote requests and design inquiries** read `lines` and `surfaceLines` only (`quote-request.snapshot.ts` `splitByVendor`,
  `messaging/design-snapshot.ts`), so external items never reach a vendor. Tests pin this.

## 7. Sharing and presentation

- `publicShare` keeps only items of published products today (`sharing.service.ts`), so external items would vanish. They are kept with a
  per-response random `external:` id and the block; nothing else is sent.
- `accept` replaces every external id with a new uuid (equal ids stay equal) before the scene is written.
- `PresentationItemSchema` gets optional `external: true`; `vendorName` is empty for such an item. Version 1 snapshots still parse.
  Room and grand totals of the snapshot add the external group explicitly (they come from `cost.total`, which excludes it).
  The snapshot copies name, photo URL and price at publish time, so later edits do not change a published version. A deleted
  product appears as "Platform dışı ürün" without a price.

## 8. Admin report

`GET /admin/external-suppliers?page=`, area `vendors`, `@Roles(ADMIN)`: `{ supplierName, host | null, projectCount }`, most projects
first, CSV with the same three columns.

- `supplier_key` is computed on write: NFKC, Turkish lower case, `ı`→`i`, diacritics folded, punctuation removed, spaces
  collapsed, trailing company forms dropped (`a.ş.`, `ltd. şti.`, `san. tic.`). "İKEA", "Ikea" and "ikea" are one supplier.
- The row shows the most common spelling and the most common link host. Grouping is by name, not host: a marketplace host would
  merge many sellers. Products without a supplier name are not in the report.
- `projectCount` is the number of distinct projects that hold at least one product of the supplier, placed or not. Deleting a
  project lowers it.

## 9. Web

- **Project page** (`pages/ProjectPage.tsx`): card "Platform dışı ürünler" after Homes. List with photo, name, size, price,
  supplier and link; add/edit form; delete asks first and says placed boxes stay. Empty state explains what it is for; load error
  has "Tekrar dene"; a failed photo upload keeps the saved product and offers a retry.
- **Editor:** a "Platform dışı" chip in the add mode of `CatalogSheet`, shown when the flag is on and the design's home is in a
  project. It lists the project's products and has the same form, so a designer can add one without leaving. Empty state links to
  the project. Quota and too-tall rules apply; only the "no 3D model" refusal is skipped, in a new store action
  `addExternalItem` (`addItem` and `placeDecision` stay as they are).
- **Inspect sheet** for an external item: name, size, price, supplier, link; move, turn, duplicate and delete. No variant,
  colour, "similar" or favourite actions.
- A single mapper builds an `EditorProduct` (no asset) from the row, or from the item's block when there is no row (share, copy,
  deleted, failed request). `external:` ids are left out of `fetchProductsBatch` and of every product link.
- **Cost sheets** (`editor/sheets/CostSheet.tsx`, `rooms/HomeDesignCostSheet.tsx`): vendor subtotals, "Renoda toplamı", the
  off-platform group, "Genel toplam". The editor's cost pill shows the grand total.
- **Mobile app:** the editor is this web editor in a WebView (ADR 0001). The native cost card shows `total` (Renoda only) until
  it is updated; listed as a follow-up.
- Texts in both locale files. Desktop and 390 px checked, screenshots in the PR.
- **Edits in `editor/{chrome,three,render}`: none planned.** If the box or its caption turns out to need one, it is reported first.

## 10. KVKK

Assumptions A1–A11 of PRO-V1-2 apply. New data: product facts typed by the designer and a product photo. The supplier name is
free text and can name a sole trader; the form says "firma adı, kişi adı yazmayın". The admin report reads no user, client or
project field. Logs carry ids and codes only, never the name, supplier or link. Rows and photos go with the project or account.

## 11. Tests and checks

- **scene-schema / engine:** both-or-neither rule and excluded fields; capability detection; `itemDims` with and without a row;
  overlap per kind; plan legend; cost group, unpriced line, unchanged `total`; the layout solver treats the box as an obstacle.
- **API e2e, two users:** every endpoint with a foreign project and product; placing a foreign, unknown, deleted and unlinked id
  gives the same 422 on save and check; no foreign name or price in any response; a stored item survives unlink, product
  deletion and project deletion; flag off; downgrade; old client 409; photo type, size and metadata; files gone after project and
  account deletion; share and copy carry no typed data; no vendor receives an external item; report counts and normalisation;
  report is admin only.
- **Web unit:** form validation, card states, cost sheets, mapper fallback. **Browser:** add, place, plan, render, cost, present
  at desktop and 390 px.
- `pnpm lint`, `typecheck`, `test`, API e2e, `api-client check`, `test:migration-chain`.

**Rollback:** turn the flag off; stored items keep working. Reverting the code after scenes hold external items would make those
items `UNKNOWN_PRODUCT` (BLOCK), so from then on the flag is the rollback, not a revert. The table rollback is only for a database
without such scenes.

**Known edges:** undoing the deletion of an item whose product was meanwhile deleted or unlinked gives the 422 on the next
save; the editor removes the item and says why. A size edited on the project page reaches the home view and the AI at the
design's next save. An AI proposal can be a little off until then.

## 12. Delivery and open questions

Too large for one reviewable PR. Proposed split, one after the other:

1. **PR 1: products and report.** Sections 4, 5 (project endpoints), 8, the project page card. Useful alone: a sourced-products
   list per project and the invitation list. Contains the migration.
2. **PR 2: in the design.** Scene reference, engine, AI map, editor, plan, render, cost, CSV, share, copy, presentation. Starts after
   PR 1 is merged. The flag stays off until PR 2 is live, so no published presentation can miss external items.

Questions for the owner:

- **Q1.** In the client presentation, should the client see the supplier name of an off-platform product? Default: no (D8).
- **Q2.** Two PRs for this task (AGENTS.md: one per task unless he says otherwise)?

Out of scope: publishing or inviting from the report, reading product data from a link, uploading a 3D model, light sources,
items on top of external ones, reuse across projects, other currencies, the native mobile cost card.
