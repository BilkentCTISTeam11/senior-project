# PRO-V1-8: Off-platform products in a client project (placeholder in 3D, separate cost line, supplier report)

ClickUp: v1-8, parent "İç mimar Pro paketi" (z8tj1j61x2). Part 1: branch `feat/pro-v1-8-external-products`. Part 2: branch
`feat/pro-v1-8b-external-products-design`, from `main` 1009d16f7.

Status: **part 1 merged (PR #288); part 2 in progress**. The spec was reviewed independently before part 1. The plan of part 2 was
checked against `main` 1009d16f7 (after PRO-V1-7a, which changed cameras and the render view) and still fits; line numbers below are
of that commit.
D7 (what the report shows) is approved by the owner. The owner's decisions on the open questions are recorded in
section 12.

The task has two parts. **Part 1**: the products of a project and the admin report. **Part 2**: the products inside a design.
Each section says which part it belongs to when it is not obvious.

## 1. Goal and acceptance

An interior designer cannot finish a home with Renoda vendors only. They add a product from elsewhere to a project (photo,
size, price, supplier, link), place it as a simple box, and see it as a separate "platform dışı" line in the cost list and in
the client presentation. Admins see which outside suppliers are used most, as a vendor invitation list.

- **Acceptance 1:** the external product shows in the plan, in the render and in the cost list.
- **Acceptance 2:** the admin report counts suppliers.
- **Never:** an external product in the public catalogue, search, map, AI candidates or another person's account.

## 2. How a scene refers to an external product

|                   | Option 1: project-scoped table + `external:` id (**chosen**)                                                | Option 2: hidden rows in `products` under a platform vendor                                                                                                                                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Leak risk         | None by construction: no query on `products` can return the row.                                            | Every reader needs a guard. About 118 non-spec API files mention `productId`. `GET /products/batch` is anonymous and `editorBatch` returns inactive and deleted products by id (`catalog/products.service.ts:490`), so a name, price and photo would be readable by id. |
| Tenant isolation  | Rows are read by owner; without an owner nothing is read (section 5).                                       | `products` has no owner. The scene loader (`designs.service.ts:1618`) takes no user, so a foreign id would price and draw.                                                                                                                                              |
| Required data     | Only what the designer types.                                                                               | Needs a vendor, a category, a unique slug and a price (`schema.prisma`, `Product`); a fake vendor would enter vendor metrics, inquiries and quote requests.                                                                                                             |
| Readers to change | `itemDims`, the scene loaders, the plan and home readers, cost, sharing, and the AI call sites (section 5). | Few in the editor, many exclusions elsewhere, and each new catalogue feature must remember one more.                                                                                                                                                                    |
| After deletion    | The item carries its own size, so the design stays valid.                                                   | A deleted product is `UNKNOWN_PRODUCT`, always BLOCK (`scene-engine/src/validation.ts:1303`), so the design could not be saved.                                                                                                                                         |

The existing display-only products (Açık Katalog) are no precedent: they are public on purpose.

**Item shape** (part 2; `PlacedItemSchema`, `scene-schema/src/index.ts:631`):

- `productId: "external:<uuid>"`. The field is already a plain non-empty string, so no reader fails to parse it.
- New optional strict `external: { kind, width, depth, height }` (metres). The schema only bounds the block's own values.
- **The pairing and exclusion rules are save rules (BLOCK), not schema errors**, checked after the capability check: an
  `external:` id needs the block and the other way round; not together with `variantId`, `config`, `params`, `runId`, `slot`,
  `runOffset`, `compositionId`, `host`, `shelf`, `fold` or `parentItemId`; anchor FLOOR, WALL or CEILING; `assetVersion` 1. A schema
  error would make a stored design unreadable, and an older client that drops the block would get a confusing 400 instead of the
  409 that tells it to reload.
- Name, price, supplier, link and photo are never in the scene.

The scene copy of the size is the fallback, not a second source: where the row is loaded its size wins, and each save
re-stamps the block from the row.

## 3. Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                  | Why                                                                                                                                                                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **An external product belongs to one project** and is placeable only in designs whose home is linked to that project (`designs.home_id` → `project_homes`).                                                                                                                                                                                                                               | ClickUp: "specific to the project".                                                                                                                                                          |
| D2  | **Fields:** name, kind, anchor, width/depth/height; optional price (TRY), supplier name, link, one photo.                                                                                                                                                                                                                                                                                 | A designer often has the size before the price.                                                                                                                                              |
| D3  | **Kind** is one of `GENERAL`, `RUG`, `TABLE`, `CHAIR`; it only picks the overlap rules (`validation.ts:243-245` works on category slugs: none, `hali`, `masa`, `sandalye`). `RUG`, `TABLE` and `CHAIR` are FLOOR only. No SURFACE items, no items on top of an external one, no light sources.                                                                                            | The existing collision rules need nothing more; the rest needs a real model.                                                                                                                 |
| D4  | **Placeholder is the client-side box** the editor already draws for a product without a GLB, with the photo on its sides (`editor/three/PlacedItemMesh.tsx:1141` `Proxy`, `proxyTexture.ts`). The worker's `generate-parametric` job is not used.                                                                                                                                         | That job writes catalogue assets. The box needs no job, no waiting and no storage, and the render keeps it (`render/buildRenderScene.ts:298-305` skips only `loading` and `failed-fixture`). |
| D5  | **The link is stored and shown, never fetched by the server.** `http`/`https` only, no user info in the URL, at most 2000 characters, rendered with `rel="noopener noreferrer nofollow" target="_blank"`.                                                                                                                                                                                 | No SSRF surface, no scraping.                                                                                                                                                                |
| D6  | **Cost: a separate `external` group.** `CostSummary.total` keeps meaning "Renoda vendors". The screens show both sums and an explicit grand total.                                                                                                                                                                                                                                        | `total` feeds inquiries, the AI budget, quote requests and older clients; silently adding other shops' prices would change them.                                                             |
| D7  | **Admin report** shows supplier name, site host and number of projects only, and only for suppliers used in **at least 2 projects** (`MIN_REPORT_PROJECTS`), plus how many single-project suppliers are hidden. The site host follows the same threshold: it is named only when at least 2 of the supplier's projects used it. Never the designer, client, project, product or full link. | Contents approved by the owner. The threshold keeps one designer's private source, or a person's name typed by mistake, out of the list. Threshold confirmed by the owner.                   |
| D8  | **Client presentation:** ordinary approvable items labelled "Platform dışı ürün", with name, photo, quantity and price, counted in the client's total. Supplier name and link are not shown to the client.                                                                                                                                                                                | The client approves a home, not a vendor list; the source is the designer's trade knowledge. Confirmed by the owner.                                                                         |
| D9  | **Public design share:** the box stays, labelled "Platform dışı ürün". No typed name, price, supplier, link or photo, and no external cost group.                                                                                                                                                                                                                                         | Anyone with the link can open a share; the presentation is the channel for telling the client more.                                                                                          |
| D10 | **Copy to another account:** the item becomes a box with a new, non-resolving `external:` id and its kind and size. No row or photo is copied.                                                                                                                                                                                                                                            | Same direction as cameras and matcher origin, which a copy also drops (`sharing.service.ts:466-470`).                                                                                        |
| D11 | **Home leaves the project:** placed items keep name and price for the owner; no new ones can be placed. **Product, project or account deleted:** rows and photos go, placed items stay as nameless, priceless boxes.                                                                                                                                                                      | A design must never become unsavable or lose furniture because of an action on another page.                                                                                                 |
| D12 | **Pro gate on create only**, with the existing action `project.create`. After a downgrade everything stays readable, editable and deletable.                                                                                                                                                                                                                                              | Same rule as projects (V1-2).                                                                                                                                                                |
| D13 | **Flag `EXTERNAL_PRODUCTS_ENABLED`, default false.** Off: existing rows stay readable and deletable (a photo too); create, edit and photo upload are refused (422 `FEATURE_DISABLED`). The project card shows only when there are rows, and offers only delete. In part 2 new placements are refused and stored items still load, draw and save.                                          | Repo flag rule. Switching a feature off must not lock a person's data in.                                                                                                                    |

## 4. Data model (part 1)

Migration `20261224100000_pro_v1_8_external_products`, expand-only (one enum, one table), rollback in
`apps/api/prisma/rollbacks/`.

`external_products`: `id`, `project_id` → `projects` CASCADE, `name`, `kind`, `anchor` (the existing `AnchorType`, CHECK not
SURFACE), `width`, `depth`, `height` (metres), `price` DECIMAL(12,2) null, `supplier_name` null, `supplier_key` null, `link` null,
`link_host` null, `photo_key` null, `photo_url` null, `created_at`, `updated_at`. Indexes: `(project_id, created_at)`,
`(supplier_key)`. CHECK constraints repeat the limits below, the FLOOR rule of D3, and the pairs that go together (supplier name
and key, link and host, photo key and URL). No price history, no currency column (TRY only).

**The owner is the project's owner.** There is no `user_id` column: every read and write goes through
`project: { userId }`, so a row and its project can never have two owners.

**Limits:** 200 products per project (409 `EXTERNAL_PRODUCT_LIMIT`, counted under the project row lock); name 1–160, supplier
2–120 characters (code points, as the CHECKs count them) after clean-up: spaces collapsed, invisible format characters such as a soft
hyphen or a zero-width space dropped; other control characters refused; each side 0.01–10 m (height ≤ 6 m, stored to the
millimetre); price 0–100,000,000 with 2 decimals; link ≤ 2000, `http`/`https`, no user info, a host with a dot. Writes 30/min, photo
uploads 10/min.

**Supplier name** (`supplier-name.ts`, pure). The server refuses names that look like an e-mail address (also with spaces around
the `@`) or hold 7 or more digits, of any script, with no letter between them (400 `SUPPLIER_NAME_PERSONAL`). "7/24" and one or two
years ("1923-2023") do not count. ™ and ℠ are dropped before step 1, which would spell them out. The key has a fixed order:

1. NFKC. 2. Lower case with `İ` and `I` both to `i`, `ı` to `i`. 3. Diacritics off. 4. Apostrophes removed; every other character that is
   not a letter or digit becomes a space. 5. Spaces collapsed. 6. Company forms dropped from the end, repeatedly (`a.ş.`, `ltd. şti.`,
   `san. ve tic.` and their long forms).

If step 6 leaves nothing, the key is the result of step 5 ("Ticaret Ltd." is a name). If that is empty too ("!!!"), the name is
refused (400 `SUPPLIER_NAME_INVALID`). "İKEA", "Ikea" and "ikea A.Ş." are one supplier.

**Photo:** one file, ≤ 10 MB. The **decoded** format must be JPEG, PNG or WebP (`sharp` metadata, before any processing); the
client's MIME type and file name are not trusted, so an SVG or GIF sent as `image/png` is refused. Input pixel limit 40 million, EXIF
rotation applied, metadata dropped, re-encoded to WebP with the longest side ≤ 1200 px. Anything else: 400 `INVALID_IMAGE`.

- **Memory:** photos are decoded one at a time per API process, because one near the pixel limit takes a few hundred MB and the
  container has 1 GB. The libvips cache is emptied after each photo; without that the last six or so decoded photos stay in memory
  and the queue alone changes nothing. A 16-bit image or an interlaced PNG has a limit of 10 megapixels, checked on the header before
  any pixel is decoded: 400 `PHOTO_TOO_COMPLEX`.
- **A limit for uploads in progress:** 2 per user and 6 in all, for each API process, from the first byte of the form to the answer; otherwise 429 `PHOTO_BUSY`. An upload whose
  connection drops ends as 400 `UPLOAD_ABORTED`. Before the body is read, in this order: session, flag, the product of this user's project, this limit (`upload-places.ts`, shared
  with the project renders and the moodboard). There is no Pro gate, as D12 says.
- **Line for the decoding:** at most 8 photos, 2 of one user; the next gets 429 `PHOTO_BUSY` and the form offers a retry. Processing stops after 10
  seconds, so a stuck photo does not hold the line. The line is one per API process and is shared with the project renders, the moodboard
  and the publishing of a presentation, so pictures of the same user waiting there count too.

- **Place:** `presentations/<user tag>/<project tag>/product-photos/<uuid>.webp`, inside the project's existing folder
  (`presentationPrefix`). The project and account purges already clear that folder, and local storage already serves it, so
  `apps/api/src/storage` does not change. The URL is unguessable but public, like presentation renders, and is cached for one day, not
  for a year, so a deleted photo leaves the edge caches soon.
- **Account deletion** (`users/account-deletion.service.ts`) clears the folder once more after its last step: an upload still in
  flight after the content step can store a photo whose row the last step then removes. If that fails, the object-data step is
  reopened (`purge_pending`).
- Part 2 copies the photo when a presentation is published (section 7), so a product photo can always be deleted.

## 5. API

**Part 1**

| Endpoint                                            | Notes                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /projects/:id/external-products`               | Owner only; newest first. Works with the flag off.                                                     |
| `POST /projects/:id/external-products`              | JSON. Flag, Pro gate, limit.                                                                           |
| `PATCH /projects/:id/external-products/:pid`        | Flag. The merged row must hold the FLOOR rule of D3.                                                   |
| `DELETE /projects/:id/external-products/:pid`       | Works with the flag off.                                                                               |
| `PUT /projects/:id/external-products/:pid/photo`    | Flag. Multipart, one `photo`.                                                                          |
| `DELETE /projects/:id/external-products/:pid/photo` | Works with the flag off; idempotent.                                                                   |
| `GET /projects/:id`                                 | Gains optional `features: { externalProducts: boolean }`.                                              |
| `GET /admin/external-suppliers`, `.../export.csv`   | Section 8.                                                                                             |
| `GET /admin/me`                                     | Gains optional `externalProductsEnabled`, sent only when true, so the console hides the tab otherwise. |

A foreign or unknown project or product is the same 404 everywhere. The client's public project view does not change. The flag is
documented in `env.schema.ts`, `.env.example` and `infra/.env.production.example`.

**Part 2: scene save and check** (`apps/api/src/rooms/designs.service.ts`)

- `GET /designs/:id/external-products`, owner only: `{ project: {id, name} | null, placeable: [...], placed: [...] }`, products in the
  shape of the project page. `placed` holds the rows of the ids in the stored scene, also of a project the home has left. While the flag
  is off `project` is null and `placeable` empty; `placed` still answers.
- `GET /designs/:id` gains `features.externalProducts`.
- New capability `external-products-v1` at the end of `SCENE_CAPABILITIES` (after `saved-cameras-v2`), with entries in `SCENE_CAPABILITY_FLAGS`, `SCENE_FEATURE_CHECKS`,
  `features()` and `assertCopyFeatures`. **It is required when an item has the `external:` prefix or the block**, either one.
- The web app from before this part opens such a design read-only, without the boxes, and asks for a reload (checked in a browser). Any
  client that saves without the capability gets 409 `SCENE_CAPABILITY_REQUIRED` and nothing is written.
- Order: capability, flag, pairing rules (BLOCK), reference rule.
- **Reference rule.** An id that is **not in the stored scene** must be a row of this user, in the project linked to the design's
  home. Otherwise 422 `EXTERNAL_PRODUCT_INVALID`, with one body for foreign, unknown, deleted and unlinked ids. `check` applies the same
  rule. An id already in the stored scene stays savable, and **may also be duplicated** after an unlink or a deletion: the rule is
  about ids, not items, and a copy reveals nothing new. The server re-stamps the blocks from the row; without a row it keeps the
  stored block and ignores the client's.
- `newlyPlacedItems` (`place-events.ts`) skips external items: `interaction_events.product_id` is a foreign key to `products`.
- **Writers that spread an old item and change its product** would carry the block over to a catalogue product:
  `computeReplacement` (`editor.store.ts:3829`, used by the replace sheet, `replaceFit.ts` and `ai/mergeProposal.ts`) and `apps/api/src/ai/propose/existing-suggestions.ts:145` and `:267`. The web writers strip `external`; the AI
  suggestions never offer a swap for an external item and strip the block. Each gets a test that saves the result.

**Loaders.** `SceneCatalogue` gets a separate map `external` (id → name and price). Sizes go into `dims` under the `external:` id (the
row's size, else the item's block). External rows never enter `priced`, so they cannot reach `lines`, `vendors`, `itemCount` or
`unpriced` by accident. With `'none'` the map is absent, and so is `cost.external`. The choice is `external: { ownerId } | 'none'` and
**defaults to `'none'`**: a caller that forgets it shows a box without a name and price, never another person's data, and the AI and
messaging callers stay untouched. The owner is always the authenticated user, never derived from `scene.roomId` (which `check` does not
compare with the design). `'none'` reads no row; the boxes then have only a size.

| Caller                                                                                                  | Choice | Why                                            |
| ------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------- |
| `designs.service.ts` read, save, check (`:536`, `:770`, `evaluate` from `:375`)                         | owner  | The owner's editor and cost.                   |
| `designs.service.ts:797` (modular systems)                                                              | none   | Reads no item product.                         |
| `designs.service.ts:909` `shareView`                                                                    | none   | D9.                                            |
| `home-designs.service.ts:319` apply, `:571` cost                                                        | owner  | Cost sheet, CSV, presentation, quote requests. |
| `home-designs.service.ts:474` contents                                                                  | none   | Boxes only.                                    |
| `home-designs.service.ts:539` furniture plan                                                            | owner  | The legend shows the name.                     |
| `rooms.service.ts:842`, `:893`                                                                          | none   | Room edits check geometry only.                |
| `messaging.service.ts:443`                                                                              | none   | A vendor must not see them.                    |
| AI chat (`ai/chat/design-tools.ts`, 19 calls), `evaluate` from AI, `pipeline.ts`, `layout-alternatives` | none   | No typed text goes to the AI provider.         |

**Sizes for readers of the map.** `itemDims` falls back to the item's block, but 76 lines under `scene-engine/src/layout` read
`products.get(item.productId)` directly: the solver would see no obstacle there, and `cohesion.ts` assumes a hit. A helper
`withExternalDims(dims, items)` adds the block sizes to the map. The loaders that receive a scene call it themselves.
`catalogForProductIds` receives ids only, and has **seven** callers that must call it:

- `home-designs.service.ts:474` (home boxes) and `:539` (furniture plan). `buildFurniture` keeps only items with
  `dims.has(productId)`, so without this the plan would silently drop every external item as `unknownProduct`.
- `ai/propose/pipeline.ts:720, 940, 1269, 1277` and `ai/layout-alternatives/layout-alternatives.service.ts:423`. Of the four in the
  pipeline only the first two needed the call: `:1269` reads `fixtures` alone and `:1277` asks for catalogue candidates.

**Dependency of part 2: `apps/api/src/ai`.** The five calls above, the two writers in `existing-suggestions.ts`, a neutral label in
the AI chat ("Platform dışı ürün": it lists items by name and would otherwise say nothing or show the raw id), and the
layout-alternatives apply and undo, which call `prepareSave` without the client's capabilities and therefore would answer 409 on a
design with external items: they forward `external-products-v1` from the client's header and no other capability. The solver's candidate
scenes keep the block too (`scene-engine/src/layout/candidates.ts` rebuilt items without it). All of these are approved (Q4), only as far as needed so that the AI code neither breaks on nor
leaks an off-platform product.

## 6. Engine, plan, cost (part 2)

- **Validation, collision, home view:** through `itemDims`; no `UNKNOWN_PRODUCT` for an external item. `homes.contents.ts` works
  unchanged and shows the size of the last save.
- **A larger size can block a design.** When a product grows on the project page, its boxes grow with it and may overlap something or
  leave the room; the design is then BLOCKED at its next save, like a catalogue product whose size changed. The edit form warns
  about this whenever a side gets larger than the stored one (the project page does not know whether the product is placed). Recovery is moving or deleting the item, or making the product smaller; each has a
  test.
- **Plan (V1-3) and PDF (V1-4):** drawn and numbered like other furniture. `GET /home-designs/:id/furniture` sends `external: true` and
  `vendorName: null` on such an item; **the web writes the localised "Platform dışı"** in the vendor column, and "Platform dışı ürün" as
  the name of a deleted product. The server sends no Turkish label. `furnitureKey` already separates by id and size.
- **Cost:** `CostSummary.external?: { lines: [{ productId, name | null, quantity, unitPrice | null, total | null }], subtotal, unpricedCount }`.
  Absent when the scene has none. `name` is null for a deleted product (the web writes the label). It never holds the supplier, so no
  cost sheet or CSV can hand the supplier's name to the client. Built from the separate map only; `lines`, `vendors`, `itemCount`, `total` and `unpriced` keep their
  values whether or not the scene has external items (tested on both). An unpriced line reads "Fiyat girilmedi" and is not
  counted as 0. `mergeCosts` merges the group over rooms; the CSV gets a "Platform dışı" section through the existing formula-safe
  `cell`. A room row of the home cost sheet and of its CSV shows the room's full amount and count with its off-platform products, as the
  client's presentation does, and says how many pieces have no price; "Renoda toplamı" is its own line. The API's per-room `total` and
  `itemCount` stay Renoda's; the web adds the room's `cost.external`. The guard on `estimateCost` callers (`cost-estimate.guard.spec.ts`) accepts the new
  `external` option.
- **Quote requests and design inquiries** read `lines` and `surfaceLines` only (`quote-request.snapshot.ts` `splitByVendor`,
  `messaging/design-snapshot.ts`), so external items never reach a vendor. Tests pin this.

## 7. Sharing and presentation (part 2)

- `publicShare` keeps only items of published products today (`sharing.service.ts`), so external items would vanish. They are kept with
  a per-response random `external:` id and the block; nothing else is sent, and `publicShare` **drops `cost.external`** explicitly.
- `accept` replaces every external id with a new uuid (equal ids stay equal) before the scene is written.
- **Snapshot item:** `PresentationItemSchema` gets optional `external: true`; `vendorName` is `""` for such an item. Version 1 snapshots
  still parse.
- **Unpriced item:** `unitPrice` and `total` stay numbers and are `0`, with `priceMissing: true` (optional) on the item, so the
  schema's required fields and older pages keep working. The page shows "Fiyat tasarımcıdan sorulacak" instead of ₺0. When a
  presentation has such items, the snapshot carries `unpricedCount` and the page writes under the total: "{{count}} ürün toplama dahil
  değil" / "{{count}} items are not included in the total".
- Room and grand totals of the snapshot add the external subtotal explicitly (they come from `cost.total`, which excludes it).
- **Photo:** publishing copies the product photo into the presentation's own folder and the snapshot points there, so
  editing or deleting the product never changes a published version. One new method in `StorageService` (approved, nothing else in that
  folder): a copy inside the public bucket, both keys checked against the shape of a `presentations/` key, content type and cache control
  set explicitly, with a time limit.
  - The source key comes from the owner's own row in **this** project; both keys are built on the server.
  - The copy lies under the project's presentation prefix, so deleting the project or the account clears it. When publishing fails, the
    copies made so far go with the renders and plans (`PRO-PENDING-FILE-DELETIONS.md`, section 3).
  - **A photo that cannot be copied is left out; publishing does not fail** (a missing photo is no reason to lose the version). The answer of
    the publish call says how many were left out (`photosLeftOut`) and the page tells the designer. When the home was moved to another
    project, a product still belongs to the old one and its photo is not taken along; that is counted and explained apart
    (`photosOtherProject`). The snapshot never points at the
    product's own file.
- A deleted product appears as "Platform dışı ürün" without a price.

## 8. Admin report (part 1)

`GET /admin/external-suppliers` (paged), area `vendors`, `@Roles(ADMIN)`: items `{ supplierName, host | null, projectCount }` and
`{ minProjects, hiddenSuppliers }`. Most projects first, then by key. `export.csv` holds the same three columns, not on the phone, written
with `common/csv-write.ts` `csvLine`, which defuses formulas.

- `MIN_REPORT_PROJECTS = 2` is one constant. `hiddenSuppliers` is the number of suppliers below it, without names.
- **Spelling:** the one used in most projects; on a tie the first in code-point order. **Host:** the same two rules among
  the hosts that at least `MIN_REPORT_PROJECTS` of the supplier's projects used; `null` when there is none, or when it reads as a phone number. The answer is therefore stable between requests.
- Grouping is by name, not host: a marketplace host would merge many sellers. Products without a supplier name are not in the
  report.
- `projectCount` is the number of distinct projects that hold at least one product of the supplier, placed or not. Deleting a project
  lowers it. It counts projects, not designers.
- The report works with the flag off (stored data), but the console shows its tab only when the flag is on.

## 9. Web

**Part 1**

- **Project page** (`pages/ProjectPage.tsx`): card "Platform dışı ürünler" after Homes. List with photo, name, size in cm, price,
  supplier and link; add/edit form; delete asks first. The delete text says that the product and its photo are deleted; it does
  **not** mention placed boxes until part 2. Empty state explains what the list is for; a load error has "Tekrar dene"; a failed photo
  upload keeps the saved product and offers a retry.
- The form says: write the company name, not a person's; **the supplier name, the site and the number of projects are visible to Renoda
  administrators**.
- Link rendering: `rel="noopener noreferrer nofollow" target="_blank"`, and only for `http(s)` values.
- **Admin:** page `/admin/external-suppliers` with a sub-navigation on the vendors section, hidden while the flag is off.
- Texts in both locale files. Desktop and 390 px checked, screenshots in the PR.

**Part 2**

- **Editor:** a "Platform dışı" chip in the add mode of `CatalogSheet`, shown when the flag is on and the design's home is in a
  project. It lists the project's products and has the same form, so a designer can add one without leaving. Empty state links to
  the project. In the file the edit is one wrapper, `ExternalCatalogSwitch` (`editor/external/`): two chips above the sheet's content,
  and with "Platform dışı" chosen the catalogue with its filters is not rendered. Quota and too-tall rules apply; only the "no 3D model" refusal is skipped, in a new store action
  `addExternalItem` (`addItem` and `placeDecision` stay as they are).
- **Inspect sheet** for an external item: name, size, price, supplier, link; move, turn, duplicate and delete. No variant,
  colour, "similar" or favourite actions. Replace stays: it opens the whole catalogue (no equivalents list) and turns the box into a
  catalogue product, without the block.
- **When the rows cannot be read** the design still opens: the boxes have their stored size and a neutral name, and the cost and
  inspect sheets say so with a retry. A save refused with `EXTERNAL_PRODUCT_INVALID` takes the named items out, says why and saves
  the rest.
- **Two small edits in `editor/three`** (reported first, approved): the toolbar of a selected item gets one more button, for an external
  item only, that opens the inspect sheet (its component lives in `editor/`); and the texture of the placeholder box is cached by name
  too, and drawn again when only the name changes, so a renamed product does not keep its old caption.
- The toolbar is unmounted while a sheet is open, so the button takes the focus back itself when the inspect sheet closes.
- The box texture asks for the photo as `<url>?texture`: the plain address is already in the browser cache from the product card, without
  the CORS header a texture needs.
- The inspect sheet exists only for the owner in the editor. A shared or read-only view has no toolbar, never opens it and receives
  none of its data.
- A single mapper builds an `EditorProduct` (no asset) from the row, or from the item's block when there is no row (share, copy,
  deleted, failed request). `external:` ids are left out of `fetchProductsBatch` and of every product link.
- **Cost sheets** (`editor/sheets/CostSheet.tsx`, `rooms/HomeDesignCostSheet.tsx`): vendor subtotals, "Renoda toplamı", the
  off-platform group, "Genel toplam". The editor's cost pill shows the grand total.
- The project card's delete text then also says that placed boxes stay without a name and price, and that presentations already published
  keep the product's name, price and photo.
- **A product changed while a design is open:** a write makes the lists of the project and of every design stale, a refused save
  (`PLACEMENT_BLOCKED`) reads the list of the design again, and a changed size or kind is validated as soon as it reaches the editor, so the issues panel
  shows the reason.
- A design without such products never waits for the list.
- **Mobile app:** the editor is this web editor in a WebView (ADR 0001). The native cost card keeps the Renoda total and says
  "Yalnız Renoda ürünleri; platform dışı ürünler web'de" when the answer holds off-platform products.
- **No other edits in `editor/{chrome,three,render}`.** If one turns out to be needed, it is reported first.

## 10. KVKK

Assumptions A1–A11 of PRO-V1-2 apply. New data: product facts typed by the designer and a product photo. The supplier name is
free text and can name a sole trader: the form asks for a company name, the server refuses e-mail-like and phone-like names, and the
report hides suppliers used in one project. The form tells the designer what administrators can see. The admin report reads no user,
client or project field. Logs carry ids and codes only, never the name, supplier or link. Rows and photos go with the project or account.

## 11. Tests and checks

**Part 1**

- **Unit:** supplier key (order, company forms, empty results), refused names, link rules, photo formats by content.
- **API e2e, two users:** every endpoint with a foreign and an unknown project and product; limits and validation; Pro gate and
  downgrade; flag off for every method; photo as SVG and GIF sent as `image/png`, a pixel bomb, metadata gone, size; replace deletes
  the old object; a delete racing an upload; files gone after project and account deletion; the client's public view unchanged;
  report counts, threshold, hidden number, ties, admin only, CSV with a `=HYPERLINK(...)` name.
- **Web unit:** card states, form, photo retry, flag off with and without rows; admin page. **Browser:** card and report at 1440 × 900 and
  390 px: empty, error, filled, flag off.
- `pnpm lint`, `typecheck`, `test`, API e2e, `api-client check`, `test:migration-chain`.

**Part 2**

- **scene-schema / engine:** capability by prefix and by block; pairing rules as BLOCK, never a parse error; `itemDims` with and
  without a row; overlap per kind; cost group, unpriced line, unchanged `total`; the layout solver treats the box as an obstacle.
- **API e2e, two users:** placing a foreign, unknown, deleted and unlinked id gives the same 422 on save and check; no foreign name or
  price in any response; a stored item survives unlink, product and project deletion, and can be duplicated; a grown product blocks
  and is recovered by move, delete and shrink; old client 409; `/home-designs/:id/furniture` with a live and a deleted product; each
  product-changing writer followed by a save; share and copy carry no typed data and no `cost.external`; no vendor receives an
  external item; a published photo survives the product's deletion.
- **Web unit:** cost sheets, mapper fallback, plan label. **Browser:** add, place, plan, render, cost, present at desktop and 390 px.

**Rollback.** Part 1: flag off; the table can stay (or be dropped with the reviewed script after the code is reverted). Part 2: turn the
flag off; stored items keep working. Reverting part 2's code after scenes hold external items would make those items
`UNKNOWN_PRODUCT` (BLOCK), so from then on the flag is the rollback, not a revert, and the table rollback must not be used.

**Known edges:** undoing the deletion of an item whose product was meanwhile deleted or unlinked gives the 422 on the next
save; the editor removes the item and says why. A size edited on the project page reaches the home view and the AI at the
design's next save, so an AI proposal can be a little off until then. A photo whose storage delete fails stays until the project is
deleted (logged, no retry).

## 12. Delivery and open questions

Too large for one reviewable PR. Proposed split, one after the other:

1. **PR 1: products and report.** Section 4, the part 1 rows of section 5, section 8, the project page card. Useful alone: a
   sourced-products list per project and the invitation list. Contains the migration.
2. **PR 2: in the design.** Everything marked part 2. Starts after PR 1 is merged. The flag stays off until PR 2 is live, so no
   published presentation can miss external items.

The owner's answers (23 December 2026):

- **Q1.** The client does not see the supplier name of an off-platform product (D8).
- **Q2.** Two PRs for this task.
- **Q3.** The report names a supplier from 2 projects on (D7).
- **Q4.** Part 2 may edit the five `catalogForProductIds` call sites in `apps/api/src/ai`. The other edits section 5 lists in that folder (the two
  writers in `existing-suggestions.ts`, the neutral label in the chat, the capabilities in the layout-alternatives apply) were asked
  again before part 2 and are approved too, only as far as needed.

**Known limits of part 1**

- Prices show in whole lira on the list, as elsewhere on the site; the form shows and stores the exact amount.
- A site with non-ASCII letters shows in its `xn--` form. Safe, only less readable.
- The console offers the CSV button in the phone app too, where the API refuses it, as on the vendors page.
- The report counts projects, not designers: one designer with two projects is enough to name a supplier.
- Photo files are deleted best effort when a product or a project is deleted. When storage fails while an account is deleted, the
  daily job deletes the project files (photos and presentation files) again until they are gone, and the account is erased only then.

Out of scope: publishing or inviting from the report, reading product data from a link, uploading a 3D model, light sources,
items on top of external ones, reuse across projects, other currencies, off-platform lines in the native mobile cost card.
