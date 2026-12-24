# PRO-V1-24: Moodboard (concept board of a project, carried to the editor, approved by the client)

ClickUp: v1-24, parent "İç mimar Pro paketi" (z8tj1j61x2). Branch `feat/pro-v1-24-moodboard`, from `main` 18b45057c.
Builds on `PRO-V1-2` (projects), `PRO-V1-5` (presentation), `PRO-V1-8` (off-platform products), `PRO-PENDING-FILE-DELETIONS.md` and
`PRO-PRESENTATION-IMAGE-STEP.md`. The last two are merged before PR 1.

Status: **draft, waiting for an independent review. No product code yet.** The decisions in section 13 are the owner's; until they are
answered the recommendation in the table applies to the text above it.

## 1. Goal and acceptance (from ClickUp)

The design process starts with a concept, not with a layout. A project gets a moodboard with catalogue products, surface materials, a
colour palette, free pictures and short notes. Off-platform products can be added. Products and materials go to the editor with one press.
The board is the first section of the client presentation, and the client approves the concept or comments on it.

- **A1:** 5 products and 2 materials chosen on a moodboard are carried to the editor.
- **A2:** the client sees the moodboard through the link and approves it.
- **A3:** a concept can be published before the project has a home or a design.
- **A4:** nothing marked as private, no supplier and no link of an off-platform product reaches the client.

## 2. What exists and is reused

| Need | On `main` |
| --- | --- |
| Product facts for a tile | `fetchProductsBatch` (`GET /products/batch`): name, vendor, first picture, price, variants, surface targets, model. A product that is no longer offered comes back with `available: false`. |
| Materials | A material is a catalogue product with `kind = SURFACE` and targets `FLOOR`, `WALL`, `CEILING`. |
| Products waiting in a design | The tray "Yerleştirilecekler" (`pendingPlacements.ts`, `usePendingPlacements.ts`): at most 16 chips per design, kept in the browser, each placed by the designer, with the plan limit checked. |
| Finishes of a room | `setFloor`, `setWall` (all walls), `setCeiling`; `applyNewRoomDefaults` puts several finishes in one undo step. |
| Finishes of a whole home | "Toplu kaplama" on the design set page. |
| Off-platform products in the editor | The list "Platform dışı" in the add catalogue of every design whose home is in the project. |
| Client answers | `presentation_responses` with a free `item_key`, append-only; status from the latest approval or change request. |
| Pictures | `presentations/<user tag>/<project tag>/<folder>/<name>.webp`, the shared image step, `copyPresentationObject`, `withNewFiles`. |

## 3. Decisions

| # | Decision | Why |
| --- | --- | --- |
| D1 | **One board per project,** made of tiles. There is no board row: a project without tiles has an empty board. | ClickUp: "a moodboard on the project". Several boards later need one nullable column. |
| D2 | **Five kinds of tile:** `PRODUCT` (furniture and materials of the catalogue), `EXTERNAL`, `PHOTO`, `COLOR`, `NOTE`. The colour tiles together are the palette. | Everything in the scope is one of these. |
| D3 | **An ordered grid,** tiles small or large, no free positions. | Works with a keyboard, at 390 px and in the client's page without a second layout. |
| D4 | **A tile refers to a product and copies only its name.** Picture, vendor, price and availability are read when the board opens. The name is the fallback for a product that is gone. | A copied price or picture would be wrong the next day. |
| D5 | **The board is the project's product list for the concept.** No second list is added to the project page. Off-platform products are in the project's own list already. | A copy of the same products would have to be kept in step. |
| D6 | **"Editöre taşı" goes to one room design at a time:** finishes are applied at once in one undo step, products wait in the tray (section 7). | A product needs a position, a finish does not. |
| D7 | **Each tile has "Müşteri görür".** On for every kind except `NOTE`, where it starts off. The server leaves hidden tiles out of the snapshot. | Notes are working notes first; showing one is a decision. |
| D8 | **No price in the client's moodboard.** The designer's board shows the current price. | Prices belong to the product and cost list of the design (PRO-V1-5). |
| D9 | **The client answers for the board as a whole,** once per published version, with the three existing answers. | "Approves the concept". Product by product approval exists for the design. |
| D10 | **A presentation can hold the board, a design set, or both.** | A3: the concept comes before the layout. |
| D11 | **Pictures by upload only.** The server never fetches an address, and the form takes no link. | No request to foreign sites; the designer decides about the right to use a picture. |
| D12 | **Pro gate on adding a tile only,** action `project.create`. After a downgrade the board stays readable, editable and deletable, and can be carried to the editor. Publishing keeps its own gate. | Same rule as projects and off-platform products. |
| D13 | **Flag `MOODBOARD_ENABLED`, default `false`** (section 9). | Repo flag rule. |

## 4. Data (PR 1)

Migration `<timestamp from the lead>_pro_v1_24_moodboard`, expand only: one enum, one table. Rollback in `prisma/rollbacks/`.

`moodboard_items`:

| Column | Notes |
| --- | --- |
| `id`, `project_id` → `projects` CASCADE, `kind`, `created_at`, `updated_at` | No `user_id`: the owner is the project's owner, every read and write goes through `project: { userId }`. |
| `sort_order` int | A new tile is the last one. |
| `large` boolean, `client_visible` boolean | D3, D7. |
| `text` null | Caption of a picture (≤ 120), name of a colour (≤ 60), a note (≤ 500, line breaks kept). |
| `product_id` null → `products` SET NULL, `variant_id` null, `product_name` null | `variant_id` has no foreign key, as in `sample_request_items`; null is the standard version. |
| `external_product_id` null → `external_products` CASCADE | Must be a product of the same project. |
| `color_hex` null | `#rrggbb`, lower case. |
| `photo_key`, `photo_url`, `photo_width`, `photo_height` null | Set together. |

Indexes: `(project_id, sort_order)`, `(product_id)`, `(external_product_id)`. CHECK constraints say which columns each kind has: `PRODUCT` needs
`product_name` (its `product_id` may become null), every other kind has exactly its own columns, and the limits above are repeated.

**Limits:** 60 tiles per project (409 `MOODBOARD_LIMIT`), 30 of them pictures (409 `MOODBOARD_PHOTO_LIMIT`), counted under the project row lock. Texts
are cleaned with `cleanText`; a note keeps its line breaks. Writes 60 per minute, pictures 20 per minute.

**When something behind a tile changes**

| Event | The board | The client |
| --- | --- | --- |
| Price changes | Shows the new price. | Never saw one (D8). |
| Product is not offered any more | The tile stays, "Şu anda sunulmuyor". It cannot be carried. | Left out of the next version; the designer is told how many. Published versions stay. |
| Product is removed from the catalogue | The tile stays with its last name and without a picture. | The same. |
| Variant is gone | The tile shows the standard version. | The same. |
| Off-platform product is edited | Shows the new name and photo. | Published versions keep theirs. |
| Off-platform product is deleted | The tile goes with it; the delete question says so. | Published versions keep their copy. |
| Home leaves the project | Nothing changes. | Nothing changes. |

## 5. Pictures (PR 1)

- **Image step:** the shared one: JPEG, PNG or WebP by content, at most 10 MB and 40 megapixels, metadata dropped, WebP with the longest
  side ≤ 1600 px, width and height returned. One picture is one place in the line; the page sends several files one after the other.
- **Place:** `presentations/<user tag>/<project tag>/moodboard/<uuid>.webp`, cached for one day like product photos. The project and account purges
  clear it, and `apps/api/src/storage` does not change. The address is long and random but public.
- **Writing:** `withNewFiles`: `store` the file, then `commit` the tile. A tile's picture is never replaced; a new picture is a new tile.
- **Deleting:** `DELETE … RETURNING photo_key` and `addPendingFileDeletions` in one transaction, `deleteNow` after the commit.
- **Allow-list:** the existing `file` pattern covers the key. **`isNamed` also asks `moodboard_items.photo_key`,** in the same PR as the column, with
  its own fixture.
- The upload hint says: only pictures the designer may use and show to the client; no pictures of recognisable people without their consent.

## 6. API (PR 1)

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/projects/:id/moodboard` | All tiles in order. An `EXTERNAL` tile carries name and photo of its product. Works with the flag off. |
| `POST` | `/projects/:id/moodboard/items` | One tile of any kind but `PHOTO`. Flag, Pro gate, limits. |
| `POST` | `/projects/:id/moodboard/photos` | Multipart: one `photo`, optional `text`. The answers of the image step (`INVALID_IMAGE`, `PHOTO_TOO_COMPLEX`, `PHOTO_BUSY`). |
| `PATCH` | `/projects/:id/moodboard/items/:itemId` | `text`, `large`, `clientVisible`, `colorHex` (colour), `variantId` (material). Flag. |
| `PUT` | `/projects/:id/moodboard/order` | `{ ids }`: every tile once, else 409 `MOODBOARD_CHANGED` and the page reads the board again. Flag. |
| `DELETE` | `/projects/:id/moodboard/items/:itemId` | Works with the flag off. |
| `GET` | `/projects/:id` | `features.moodboard`. |

- A foreign or unknown project or tile is the same 404. The ids are checked before a picture is decoded.
- `PRODUCT`: the product must be offered now; `variantId` is taken for a material only and must be one of its variants. `EXTERNAL`: a product of **this** project. Otherwise 422
  `MOODBOARD_PRODUCT_INVALID`, one body for unknown, foreign, deleted and not offered.
- The service is `apps/api/src/projects/moodboard.*` in `ProjectsModule`. Texts, colours and addresses are never logged.

## 7. Carry to the editor (PR 3)

**On the board:** "Editöre taşı" opens a dialog.

1. **Where:** home → design. A single design is chosen directly; in a design set the designer also picks the room, and a room without a design
   gets one through the existing `PUT /home-designs/:id/members/:roomId`. With one possible target it is already chosen. Without a home or a room
   the dialog says so and links to the homes of the project.
2. **Products:** a list with checkboxes, at most 16 (the size of the tray), the first 16 chosen. A product that the tray cannot take (not offered, no
   3D model, a set) is shown with the reason and cannot be chosen.
3. **Materials:** for each one a surface that it supports: "Zemin", "Bütün duvarlar", "Tavan", or "Taşıma". Each surface is used once. The dialog
   says that the present finish of that surface is replaced, also on walls that have their own finish.
4. **Off-platform products** need no step: a line says that they are ready in the editor under "Platform dışı".

**In the editor:** the board leaves one hand-off in memory (`editor/boardHandoff.ts`: user, design, product ids, finishes) and opens `/editor/:designId`.
`useBoardHandoff` takes it once, when that design is loaded and editable.

- **Finishes:** one new store action `applyBoardFinishes({ floor, wall, ceiling })`, one `commit`, so one "Geri al" brings all of them back. It uses the same
  references as the pickers (`productSurfaceRef`, with the variant). It is saved like any other edit. Zones, columns and skirting keep their finish.
- **Products:** the queueing part of the host's hand-off is taken out of `usePendingPlacements.ts` as a function, without a change for the host: one plan-limit check for each
  product and a count of what did not fit. The board leaves out products that already wait in the tray. `PendingSource` gains `board`. **Undo** of a chip is "Kaldır".
- A notice says what happened: "2 kaplama uygulandı, 5 ürün yerleştirilmeyi bekliyor".
- The products are read again at this moment. A finish that is not offered any more is skipped and named.
- A design that opens read-only takes nothing and says so. A hand-off for another user or design is dropped. After a reload before the editor was ready
  the designer presses again; nothing is applied twice.

**Whole home:** finishes for several rooms stay with "Toplu kaplama". The API does not change in this part.

## 8. Presentation (PR 4)

**Publish.** `meta` gains `includeMoodboard?: boolean`, and `homeDesignId` becomes optional when it is true. Neither of the two is 400. Plan sheets need a
design set; pictures (`renders`) do not.

- **Snapshot:** optional `moodboard: { items }` in `PresentationSnapshotSchema`; `v` stays 1. An item is one of
  - `product`: name, variant name, vendor name, picture address, `material: true` for a surface product;
  - `external`: name, the version's own copy of the photo;
  - `photo`: the version's own copy, width, height, caption; `color`: hex, name; `note`: text;
  - and `large`. **Never:** a tile id, a product id, a price, a supplier, a link, or a hidden tile.
- **Without a design set** `rooms` and `plans` are empty, `total` is 0, `homeName` and `setName` are `""`, and `home_design_id` is stored as `""`. The column stays
  required, so no migration is needed and an earlier API can still read the row. The page then shows no place and no total.
- **Copies:** through `copyPresentationObject` into the version's folder (`board-<n>.webp`) inside `withNewFiles`, five at a time, with the time budget of product
  photos. A photo of an off-platform product that is also in a room is copied once. A picture that cannot be copied is left out and counted in `photosLeftOut`.
- **Left out:** products that are not offered; the answer has `moodboardLeftOut` with their number. The form says the number before publishing, too.
- No visible tile: 422 `MOODBOARD_EMPTY`. Flag off: 422 `FEATURE_DISABLED`.

**Answers.** `item_key` is `moodboard` (the other keys are 22-character hashes). `respond` accepts it when the version has a board. The public and the designer's answer
hold `moodboard: { items, status, statusAt, comments }`; the counts, the badge and the mail include it. The summary of a version gains `hasMoodboard`.

**Older versions** have no `moodboard` field and look as before. A new version asks for a new approval; the earlier one stays readable in the designer's list of versions.

**Client's page:** the board is the first section, before the renders: the grid, the palette as swatches with names, then "Konsepti onayla", "Değişiklik iste", "Yorum
yaz" and the answers so far. An off-platform product is labelled "Platform dışı ürün".

**Publish form:** a checkbox "Moodboard'u ekle", shown when the board has a visible tile, and "Tasarım yok, yalnız konsept" in the list of sets. It is on until a version with
the board is published, then off, so a later design version does not ask about the concept again unless the designer wants it.

## 9. Flag, isolation, personal data

- **Flag off:** no "add", edit, order or upload (422 `FEATURE_DISABLED`), no board in a new version. Tiles can be read and deleted. The project card shows only when there are
  tiles, and offers only opening and deleting. Published versions keep their board, and the client can still answer.
- The flag is documented in `env.schema.ts`, `.env.example` and `infra/.env.production.example`, and `design-flags-guard.spec.ts` pins its default.
- **Share link:** the client sees the board only inside a published version. `GET /public/project-shares/:token` never reads `moodboard_items`.
- **Vendors, AI and the admin** get nothing from the board: no event, no count, no text.
- **Personal data:** assumptions A1–A11 of PRO-V1-2 apply. New: pictures, captions and notes written by the designer. All of it goes with the project or the account. A
  picture may be served from a cache for up to one more day. Copies inside a published version stay until the project or the account is deleted; the delete question says so.

## 10. Web (PR 2)

- **Route** `/projects/:id/moodboard`, page `pages/ProjectMoodboardPage.tsx`. On the project page a card "Moodboard" after the client card: up to four pictures and the number of
  tiles.
- **Look:** existing components only (`PageHeader`, `Card`, `Button`, `Chip`, `Field`, `Alert`, toast) and the existing colours. Four columns at 1440 px, two at 390 px; a large tile takes two
  by two. The palette is one row above the grid. The same grid component, without actions, draws the client's section.
- **Add:** a row of buttons: "Ürün", "Malzeme", "Platform dışı", "Fotoğraf", "Renk", "Not". Product and material open one picker over `useInfiniteProducts` with search (materials also by
  surface); it stays open for several picks and marks what is on the board. "Platform dışı" lists the project's products and shows only while that feature is on.
- **Tile:** picture or colour, name, vendor and price for the designer, "Müşteri görmez" when hidden. A menu holds edit, larger or smaller, "Müşteri görür", "Öne al", "Geriye al", delete.
- **Order:** drag with the mouse, or "Öne al" and "Geriye al", which are the way for keyboard and touch. No new package. A live region says the new place.
- **Keyboard:** the grid is a list; every action is a real button; the picker and the menus close with Escape and give the focus back; after a delete the focus goes to the next tile.
  A colour always has its hex value as text. Touch targets are at least 44 px.
- **Empty:** one sentence about what the board is for and the add buttons. **Errors:** a failed load has "Tekrar dene"; a failed upload keeps the file in the list with a retry and names the
  limit; a refused order reads the board again; tiles stay visible when the product facts cannot be read, with the stored name.
- **Texts** in both locale files under `projects.moodboard.*` and `editor.board.*`. **Not in the mobile app:** its project screens do not exist.

## 11. Tests

- **API e2e, two users:** every endpoint with a foreign and an unknown project and tile; an off-platform product of another own project and of another user; each refused product gives one body;
  limits also with two requests at once; order with a missing, extra and repeated id; Pro gate and downgrade; flag off for every method; the CHECK of each kind.
- **Pictures:** by content, too large, metadata gone; a failed write, a failed delete and a refused commit leave no file after the job; `isNamed` fixture; files gone with the tile, the project and the account.
- **Presentation:** A2; A3; the board next to a design; hidden tile, supplier, link, price and ids searched for in the whole public answer; snapshot unchanged after the tile, its
  picture and its product are edited and deleted; a snapshot from before this task; key `moodboard` refused for a version without a board; superseded version; counts and mail; a copy that fails.
- **Web unit:** page states, each tile kind, picker, order by button, dialog (surface used once, 16 products, reasons), hand-off (once, other design, read-only, plan limit), finishes in one undo step,
  the tray's existing suite unchanged, publish form with and without sets.
- **Browser** (own config, `--workers=1`) at 1440×900 and 390×844: A1 with 5 products and 2 materials, undo and save; A2 from the link; keyboard only; empty, error and flag-off states. Screenshots in the PRs.
- `pnpm lint`, `typecheck`, `test`, API e2e, `api-client check`, and `test:migration-chain` with the rollback on a filled table in PR 1.

## 12. Delivery

Each PR can be merged alone; the flag stays off until all four are in.

| PR | Content | Files | After |
| --- | --- | --- | --- |
| 1 | Table, endpoints, pictures, flag. **The only migration.** | `apps/api/prisma/{schema.prisma,migrations,rollbacks}`, `apps/api/src/projects/` (new `moodboard.*`; `projects.{service,dto,module}`, `pending-file-deletions.ts`), `apps/api/src/config/`, env files, `apps/api/test/`, `packages/api-client` (generated) | `feat/pending-file-deletions`, `chore/presentation-image-step` |
| 2 | Board page and project card | `apps/web/src/projects/` (new `moodboard/`), `pages/ProjectMoodboardPage.tsx`, `pages/ProjectPage.tsx`, `routes/consumer.tsx`, the delete text in `ExternalProductsCard`, locale files | PR 1 |
| 3 | Carry to the editor | `apps/web/src/projects/moodboard/`, `apps/web/src/editor/` (new `boardHandoff.ts`, `useBoardHandoff.ts`; `usePendingPlacements.ts`, `pendingPlacements.ts`, one action in `editor.store.ts`, one line in `EditorPage.tsx`), locale files | PR 2 |
| 4 | Presentation and approval | `apps/api/src/projects/presentation*`, `apps/api/test/`, `packages/api-client` (generated), `PresentationCard.tsx`, `PublicPresentation.tsx`, `projects.api.ts`, locale files | PR 2; not at the same time as part 1 of PRO-V1-7b (same publish code) |

PR 3 and PR 4 do not depend on each other.

**Not touched:** `apps/api/src/storage`, `packages/scene-schema`, `packages/scene-engine`, `editor/{three,render,chrome}`, `EditorShell.tsx`, the host protocol (`embed/`), AI, messaging, the mobile app.

**Back:** turn the flag off. If code has to go back, PR 4 can be reverted alone: earlier code reads the snapshots without their board. The rollback of PR 1 drops the table, after a backup and
after the API went back; the picture files then go with the project or the account.

**Later, prepared here:** v1-25b, "ask for samples" from the board, calls `addToSampleList(userId, projectId, items)`; a `PRODUCT` tile has every field it needs (product id, variant id, both names). Its menu
and a selection on the board are the place for it.

**Known limits**

- A product arrives in the tray in its standard version; its variant is chosen in the editor. The variant on a tile is for materials only.
- The catalogue has no fabrics as a material. A fabric goes on the board as a picture with a caption, or as an off-platform product, and cannot be carried to a surface.
- A colour of the palette is not applied to a wall by "Editöre taşı". Paint products are.
- A finish for one wall, a zone, a column or the skirting is chosen in the editor.
- The tray lives in the browser: carried products that were not placed yet do not follow the designer to another device.
- Concept versions count towards the 20 versions of a project.
- Edits in two tabs: the last one wins, tile by tile.

**Out of scope:** import from Pinterest, Canva or a link; a browser extension; free positions, rotation and drawing; several boards; templates; colours read from a picture; a PDF of the board; comments
on single tiles; AI; adding to the board from a product page or from favourites.

## 13. Decisions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | Ordered grid or a free canvas like Miro? | **Ordered grid** (D3). A free canvas is several times the work and needs a second layout for phones. |
| Q2 | One board per project, or several concepts side by side (A and B)? | **One** (D1). Several can be added later without moving data. |
| Q3 | "Project's product list": is the board itself enough, or should the project page get a separate list of catalogue products? | **The board** (D5). |
| Q4 | Carry to one room design at a time, finishes at once and products into the tray? | **Yes** (D6). Placing furniture without the designer would be an AI layout, which exists separately. |
| Q5 | Does the client see prices and vendor names on the board? | **Vendor names yes, prices no** (D8). |
| Q6 | Are notes private until the designer shows them? | **Yes** (D7). |
| Q7 | One approval for the whole board, and a new one for each version that includes it? | **Yes** (D9). The form leaves the board out of later versions by default. The link always shows the latest version, so the client then no longer sees the concept there; the designer still sees the approval. |
| Q8 | May a concept be published without a design? | **Yes** (D10). |
| Q9 | Pictures: is the hint about rights and people enough, or do the terms need a sentence about uploaded pictures? | **Hint now;** the legal texts are checked before the flag is turned on. |
| Q10 | Fabric: a picture for now, or wait for fabric materials in the catalogue? | **Picture for now.** |
