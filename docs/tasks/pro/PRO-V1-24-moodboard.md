# PRO-V1-24: Moodboard (concept board of a project, carried to the editor, approved by the client)

ClickUp: v1-24, parent "İç mimar Pro paketi" (z8tj1j61x2). PR 1 on `feat/pro-v1-24-board-api`, from `main` f745d88b1.
Builds on `PRO-V1-2` (projects), `PRO-V1-5` (presentation), `PRO-V1-8` (off-platform products), `PRO-PENDING-FILE-DELETIONS.md`,
`PRO-PRESENTATION-IMAGE-STEP.md` and part 1 of `PRO-V1-7b-batch-render.md`. All of them are on `main`.

Status: **PR 1 is built on `feat/pro-v1-24-board-api` (2026-12-25), the flag is off; PR 2 to PR 4 are not started.** Reviewed independently before that and checked against `main` f745d88b1. The owner accepted the recommendations of section 13 on 2026-12-24.

## 1. Goal and acceptance (from ClickUp)

The design process starts with a concept, not with a layout. A project gets a moodboard with catalogue products, surface materials, a
colour palette, free pictures and short notes. Off-platform products can be added. Products and materials go to the editor with one press.
The board is the first section of the client presentation, and the client approves the concept or comments on it.

- **A1:** 5 products and 2 materials chosen on a moodboard are carried to the editor: the materials are on their surfaces, and the products wait in the tray
  until the designer places them.
- **A2:** the client sees the moodboard through the link and approves it.
- **A3:** a concept can be published before the project has a home or a design.
- **A4:** nothing marked as private, no supplier and no link of an off-platform product reaches the client.

## 2. What exists and is reused

| Need | On `main` |
| --- | --- |
| Product facts for a tile | `fetchProductsBatch` (`GET /products/batch`): name, vendor, first picture, price, variants, surface targets, model. A product that is no longer offered comes back with `available: false`. |
| Materials | A material is a catalogue product with `kind = SURFACE` and targets `FLOOR`, `WALL`, `CEILING`. |
| Products waiting in a design | The tray "Yerleştirilecekler" (`pendingPlacements.ts`, `usePendingPlacements.ts`): at most 16 chips per design, kept in the browser, each placed by the designer, with the plan limit checked. |
| Finishes | `applyHomeDesignOp` (`scene-engine`), the pure operation behind "Toplu kaplama" on the design set page: it sets one floor, wall or ceiling finish and reports what kept its own. |
| Off-platform products in the editor | The list "Platform dışı" in the add catalogue of every design whose home is in the project. |
| Client answers | `presentation_responses` with a free `item_key`, append-only; status from the latest approval or change request. |
| Pictures | `presentations/<user tag>/<project tag>/<folder>/<name>.webp`, the shared image step (`prepareImage`, `photoQueue`), `copyPresentationObject`, `withNewFiles`. |
| Uploads in progress | The publish and the project renders each let 2 uploads per user and 6 in all be in progress, for each API process. |

## 3. Decisions

| # | Decision | Why |
| --- | --- | --- |
| D1 | **One board per project,** made of tiles. There is no board row: a project without tiles has an empty board. | ClickUp: "a moodboard on the project". Several boards later need one nullable column. |
| D2 | **Five kinds of tile:** `PRODUCT` (furniture and materials of the catalogue), `EXTERNAL`, `PHOTO`, `COLOR`, `NOTE`. The colour tiles together are the palette. | Everything in the scope is one of these. |
| D3 | **An ordered grid** of equal tiles, no free positions. | Works with a keyboard, at 390 px and in the client's page without a second layout. |
| D4 | **A tile refers to a product and copies only its name and the name of its variant.** Picture, vendor, price and availability are read when the board opens. The names are the fallback for a product or variant that is gone. | A copied price or picture would be wrong the next day. |
| D5 | **The board itself is taken as the "product list" of the ClickUp text.** The project page gets no separate list of catalogue products. Off-platform products are in the project's own list already. | A copy of the same products would have to be kept in step. |
| D6 | **"Editöre taşı" goes to one room design at a time:** finishes are applied at once in one undo step. **For a product "carried" means that it waits in the tray until the designer places it** (section 7). | A product needs a position, a finish does not. |
| D7 | **Each tile has "Müşteri görür".** On for every kind except `NOTE`, where it starts off. The server leaves hidden tiles out of the snapshot. | Notes are working notes first; showing one is a decision. |
| D8 | **No price in the client's moodboard.** The designer's board shows the current price. | Prices belong to the product and cost list of the design (PRO-V1-5). |
| D9 | **The client answers for the board as a whole,** with the three existing answers. A later version can show the approved concept again, read-only (section 8). | "Approves the concept". Product by product approval exists for the design. Nobody is asked twice about an unchanged concept. |
| D10 | **A presentation can hold the board, a design set, or both.** | A3: the concept comes before the layout. |
| D11 | **Pictures by upload only.** The server never fetches an address, and the form takes no link. | No request to foreign sites; the designer decides about the right to use a picture. |
| D12 | **Pro gate on adding a tile only,** action `project.create`. After a downgrade the board stays readable, editable and deletable, and can be carried to the editor. Publishing keeps its own gate. | Same rule as projects and off-platform products. |
| D13 | **Flag `MOODBOARD_ENABLED`, default `false`** (section 9). | Repo flag rule. |

## 4. Data (PR 1)

Migration `20261226140000_pro_v1_24_moodboard`, expand only: one enum, one table, and `DROP NOT NULL` on `project_presentations.home_design_id` for concepts without
a design (section 8). The API of PR 1 already accepts null there. The rollback in `prisma/rollbacks/` drops the table and the enum, writes `''` into the null rows, and then
sets `NOT NULL` again. Its notes say what comes before it (section 12, "Back").

**Who reads `project_presentations.home_design_id`:** nobody uses the value, so null changes no answer. Checked in the API, the worker, the web and mobile apps, `packages/`, `infra/` and the seeds:

| Place | What it does | With null |
| --- | --- | --- |
| `PresentationsService.publish` | The only writer: always the id of the checked set until PR 4. The created row goes through `detailView`. | `detailView` does not read it. |
| `PresentationsService.list`, `get`; `PresentationViews.publicLatest` (project page and share link) | Read whole rows, so the column is loaded, and hand them to `summaryView`, `detailView`, `publicView`. `PresentationRow` does not have the field. | Nothing. The names of the home and the set come from the snapshot. |
| `respond`, `markSeen`, `notify`, `unseenProjectIds`, the counts, `isNamed` | Name their columns; this one is not among them. | Nothing. |
| `HomeDesignsService.remove`, the homes, project and account deletion | Do not look for presentations of a set (no foreign key); presentations go with the project. | Nothing. |
| Worker, mobile app, seeds, SQL in `infra/` | Never touch the table. | Nothing. |
| Web: `PresentationCard`, `PublicPresentation`, `ProjectPage` | No answer has the id. `homeDesignId` stands only in the publish request. `PublicPresentation` leaves out empty names of home and set already. | Nothing in PR 1. PR 4 makes the request field optional. |
| The API before PR 1 | Its Prisma client expects a value in every row it loads. | It must not meet a null row: section 12, "Back". |

`designs.home_design_id` (nullable already) and `project_quote_requests.home_design_id` (stays `NOT NULL`) are other columns and do not change.

`moodboard_items`:

| Column | Notes |
| --- | --- |
| `id`, `project_id` → `projects` CASCADE, `kind`, `created_at`, `updated_at` | No `user_id`: the owner is the project's owner, every read and write goes through `project: { userId }`. |
| `sort_order` int | A new tile is the last one. |
| `client_visible` boolean | D7. |
| `text` null | Caption of a picture (≤ 120), name of a colour (≤ 60), a note (≤ 500, line breaks kept). |
| `product_id` null → `products` SET NULL, `product_name` null, `variant_id` null, `variant_name` null | `variant_id` has no foreign key, as in `sample_request_items`; null is the standard version. Id and name of the variant are set together. |
| `external_product_id` null → `external_products` CASCADE | Must be a product of the same project. |
| `color_hex` null | `#rrggbb`, lower case. |
| `photo_key`, `photo_width`, `photo_height` null | Set together. The address is built from the key (`publicUrlFor`), as for project renders. |

Indexes: `(project_id, sort_order)`, `(product_id)`, `(external_product_id)`. CHECK constraints say which columns each kind has: `PRODUCT` needs
`product_name` (its `product_id` may become null), every other kind has exactly its own columns, and the limits above are repeated.

**Limits:** 60 tiles per project (409 `MOODBOARD_LIMIT`), 30 of them pictures (409 `MOODBOARD_PHOTO_LIMIT`), counted under the project row lock; for a picture
also before its body is read. Texts are cleaned with `cleanText`; a note line by line, so it keeps its line breaks. Writes 60 per minute, pictures 20 per minute.

**When something behind a tile changes**

| Event | The board | The client |
| --- | --- | --- |
| Price changes | Shows the new price. | Never saw one (D8). |
| Product is not offered any more | The tile stays, "Şu anda sunulmuyor". It cannot be carried. | Left out of the next version; the designer is told how many. Published versions stay, also when a vendor is suspended. |
| Product is removed from the catalogue | The tile stays with its last name and without a picture. | The same. |
| Variant is gone or not available | The tile keeps the stored variant name and says "Bu seçenek artık sunulmuyor". It cannot be carried until the designer picks another variant. | Left out of the next version until then, and counted. |
| Off-platform product is edited | Shows the new name and photo. | Published versions keep theirs. |
| Off-platform product is deleted | The tile goes with it; the delete question says so. | Published versions keep their copy. |
| Home leaves the project | Nothing changes. | Nothing changes. |

## 5. Pictures (PR 1)

- **Order of the checks:** flag → plan → project → room for one more tile and picture → uploads in progress, **before the body is read** → then the form (one file of at most 10 MB, in memory, and one text of at
  most 1 KB) → decode → store → one transaction with the project row locked: both limits again, then the tile. A project or an account that was deleted meanwhile is the 404 of that transaction, and the file goes.
- **A limit for uploads in progress:** 2 per user and 6 in all, for each API process, from the first byte of the form to the answer; otherwise 429 `PHOTO_BUSY`. An upload whose connection drops ends as 400
  `UPLOAD_ABORTED`. The count is this route's own.
- **Image step:** `photoQueue.run` with `prepareImage`: JPEG, PNG or WebP by content, at most 40 megapixels (a 16-bit or interlaced PNG 10), metadata dropped, one WebP with the longest
  side ≤ 1600 px, width and height returned. One picture is one place in the line; the page sends several files one after the other.
- **Place:** `presentations/<user tag>/<project tag>/moodboard/<uuid>.webp` in the public bucket, cached for one day like product photos and project renders. The project and account purges
  clear it, and `apps/api/src/storage` does not change. The address is long and random but public.
- **Writing:** `withNewFiles`: `store` the file, then `commit` the tile. A tile's picture is never replaced; a new picture is a new tile. An upload has no key of its own: when its answer is lost and the designer
  sends it again, there are two tiles, and one is deleted by hand.
- **Deleting:** `DELETE … RETURNING photo_key` and `addPendingFileDeletions(tx, FileBucket.PUBLIC, …)` in one transaction, `deleteNow` after the commit. `withNewFiles` and `deleteNow` use the public bucket when none is named.
- **Allow-list:** the existing `file` pattern of the project folder covers `moodboard/<uuid>.webp` and the version's copies `<uuid>/board-<n>.webp` of PR 4. **Its `isNamed` also asks `moodboard_items.photo_key`,** beside
  `external_products`, `project_renders` and the snapshots, in the same PR as the column, with a fixture of its own.
- The upload hint says: only pictures the designer may use and show to the client; no pictures of recognisable people without their consent.

### 5a. One helper for uploads in progress (PR 1, a commit of its own before the board)

The board's pictures are the third user of this limit. `ProjectRenderUpload` and the board's upload would be the same but for the name of the field, the limits of the form and the check of the rights. So
`apps/api/src/projects/upload-places.ts` gets what the publish and the project renders have twice today:

| Part | Used by |
| --- | --- |
| `UploadPlaces(all, perUser)` with `hold(owner, work)`: takes a place or answers 429 `PHOTO_BUSY`, and gives it back once when `work` ends, however it ends | Publish, renders, board |
| `uploadAborted()`: the 400 `UPLOAD_ABORTED` | Publish, renders, board |
| `PictureUpload`, the interceptor for one picture in memory: rights → place → "is the client still there?" → form → handler, as `ProjectRenderUpload` is today | Renders, board: each a few lines with its field, limits and rights |

- **No behaviour changes:** the same numbers, answers and order, and a count for each route. The present suites `project-renders.upload.spec.ts` and `presentation-uploads.spec.ts` stay as they are and have to pass.
- **The publish keeps the rest of its own:** its folder on the disk, its time limits and its own question whether the client has gone. A place is given back after the folder is removed, as today.
- The board's own upload tests cover its field, its limits and its rights, and that its place is free after a success, a refusal and a dropped connection.

### 5b. Time limits for clearing a project's folder (PR 1)

`PresentationViews.deleteFiles` waits for each storage call as the other file deletions do (`answered`, 30 s, exported for it). It stops at the first call without an answer and says `pending`. When a **project** is deleted it also starts no
further call after 30 s (so it takes at most about 60 s: a list may be answered just before that, and one delete then waits its own 30 s): the record written in the same transaction stays, and the daily job clears the rest. The deletion of an **account** has no such total; its own daily retry goes on after `pending`. The answer of the project deletion
stays 204. About ten lines and three tests (a list without an answer, a delete without an answer, the total); no contract change.

## 6. API (PR 1)

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/projects/:id/moodboard` | `{ items }`: all tiles in order; PR 4 adds `concept` beside it. An `EXTERNAL` tile carries name and photo of its product. Works with the flag off. |
| `POST` | `/projects/:id/moodboard/items` | One tile of any kind but `PHOTO`. Flag, Pro gate, limits. |
| `POST` | `/projects/:id/moodboard/photos` | Multipart: one `photo`, optional `text`. 413 above 10 MB, 429 `PHOTO_BUSY` (uploads in progress or a full image line), 400 `INVALID_IMAGE` or `PHOTO_TOO_COMPLEX`. |
| `PATCH` | `/projects/:id/moodboard/items/:itemId` | `text`, `clientVisible`, `colorHex` (colour), `variantId` (product). Flag. |
| `PUT` | `/projects/:id/moodboard/order` | `{ ids }`: every tile once, else 409 `MOODBOARD_CHANGED` and the page reads the board again. Answers like the `GET`. Flag. |
| `DELETE` | `/projects/:id/moodboard/items/:itemId` | Works with the flag off. |
| `GET` | `/projects/:id` | `features.moodboard`. |

- A foreign or unknown project or tile is the same 404. The project is checked before the body of a picture is read.
- `PRODUCT`: the product must be offered now (`PUBLIC_PRODUCT_INPUT`, the rule of the shop), and `variantId` must be one of its available variants; the server stores both names. `EXTERNAL`: a product of **this** project. Otherwise 422
  `MOODBOARD_PRODUCT_INVALID`, one body for unknown, foreign, deleted and not offered.
- The service is `apps/api/src/projects/moodboard.*` in `ProjectsModule`. Texts, colours and addresses are never logged.

## 7. Carry to the editor (PR 3)

**On the board:** "Editöre taşı" opens a dialog.

1. **Where:** home → design. A single design is chosen directly; in a design set the designer also picks the room. A room that has no design in the set, a home without a
   design and a project without a home are not chosen here: the dialog links to the home, or to the homes of the project. With one possible target it is already chosen.
2. **Products:** a list with checkboxes. It offers as many as the tray of that design has room for (16 minus the waiting chips), the first ones chosen. Shown with the reason, and
   not to be chosen: not offered, variant gone, no 3D model, a set, a door or window (`opening`: they are put into a wall opening in the editor), and the same product with the same variant
   that waits in the tray already.
3. **Materials:** for each one a surface that it supports: "Zemin", "Duvarlar", "Tavan", or "Taşıma". Each surface is used once. The dialog says that the present
   finish of that surface is replaced, and that walls, zones and columns with a finish of their own keep it.
4. **Off-platform products** need no step: a line says that they are ready in the editor under "Platform dışı".

**In the editor:** the board leaves one hand-off in memory (`editor/boardHandoff.ts`: user, design, products with variants, finishes) and opens `/editor/:designId`.
`useBoardHandoff` takes it once: when that design is loaded and editable, its stored tray has been read, and the plan limit is known.

- **Finishes:** one new store action `applyBoardFinishes({ floor, wall, ceiling })`. It runs `applyHomeDesignOp` for each surface on the same scene and makes **one `commit`**, so one "Geri al" brings all
  of them back. Walls, zones and columns with a finish of their own stay, and the notice names them with the texts of "Toplu kaplama" (`keptParts`). A skirting that follows
  the floor changes with it. The references carry the variant. The result is saved like any other edit.
- **Products:** the queueing part of the host's hand-off is taken out of `usePendingPlacements.ts` as a function, without a change for the host: one plan-limit check for each product
  and a count of what did not fit. `PendingSource` gains `board`. **Undo** of a chip is "Kaldır".
- **The chosen variant stays with the product.** A chip gets an optional `variantId` (`PendingPlacement`, `sanitize`, `writePendingEntries`, `addPendingPlacements`) and shows the variant's name.
  `addItem` gets `options.variantId` and uses it at its three places that create an item (on top of something, curtain, all others), so the item is placed with its variant in one undo step.
  A chip without a variant is placed as before. When the variant is gone by then, the chip says so and is not placed.
- **Reading the tray:** the clean-up after a design loads looks only at the products it asked for. A chip that is added while the answer is on its way stays.
- A notice says what happened: "2 kaplama uygulandı, 5 ürün yerleştirilmeyi bekliyor", and what kept its own finish.
- The products are read again at this moment. A finish that is not offered any more is skipped and named.
- A design that opens read-only takes nothing and says so. A hand-off for another user or design is dropped. After a reload before the editor was ready
  the designer presses again; nothing is applied twice.

**Whole home:** finishes for several rooms stay with "Toplu kaplama". The API does not change in this part.

## 8. Presentation (PR 4)

**Publish.** `meta` gains `includeMoodboard?: boolean` and `conceptVersion?: number`, never both (400). `homeDesignId` becomes optional when `includeMoodboard` is true; without
either it is 400. Plan sheets need a design set; pictures (`renders`, and the project's own through `renderIds`) do not.

- **Snapshot:** optional `moodboard: { mark, items }` in `PresentationSnapshotSchema`; `v` stays 1. An item is one of
  - `product`: name, variant name, vendor name, picture address, `material: true` for a surface product;
  - `external`: name, the version's own copy of the photo or none;
  - `photo`: the version's own copy, width, height, caption; `color`: hex, name; `note`: text.
- **Never in the public answer:** an id field, a price, a supplier, a link, a hidden tile, or `mark`. The address of a catalogue picture may contain the product id, which is public. For off-platform
  products and pictures there is no id of a row at all, also not in an address.
- **`mark`** is a hash over the visible tiles in order: their ids, what they refer to with the variant, texts, colours, and for an off-platform product its name and photo. `GET /projects/:id/moodboard`
  gains `concept: { version, status, changed, approvedVersion }`: the latest version with a board and its answer, whether the board differs from its mark, and the latest approved one.
- **Without a design set** `rooms` and `plans` are empty, `total` is 0, `currency` is the platform's (TRY), `homeName` and `setName` are `""`, and `home_design_id` is null. The page then has its own line
  without a place and shows no total.
- **Copies:** through `copyPresentationObject` into the version's folder (`board-<n>.webp`) inside `withNewFiles`, five at a time, with the time budget of product photos. A photo of an off-platform product that is
  also in a room is copied once. **A picture tile that cannot be copied fails the publish,** as a chosen render does: the rows are read again; a missing one means that the tile was deleted meanwhile, 409 `MOODBOARD_CHANGED`, otherwise 503 `MOODBOARD_COPY_FAILED`. No version, no files left, and the form keeps its content. An
  off-platform product whose photo cannot be copied stays as a tile without a picture and is counted in `photosLeftOut`.
- **Left out:** products that are not offered and products whose variant is gone. Their number is `moodboardLeftOut`, only in the answer of the publish call. The form says it before publishing, too.
- No visible tile: 422 `MOODBOARD_EMPTY`. Flag off: 422 `FEATURE_DISABLED`, for the board only.

**The approved concept in a later version.** With `conceptVersion: n` the snapshot stores only that number. The server checks that version n belongs to this project and has a board of its own; otherwise
404. The public and the designer's answer add `concept: { version, items, status, statusAt }`, read from version n, without actions. It works with the flag off, because it shows what was published.

**Answers.** `item_key` is `moodboard` (the other keys are 22-character hashes). `respond` accepts it only for a version with a board of its own. The public and the designer's answer
hold `moodboard: { items, status, statusAt, comments }`; the counts, the badge and the mail include it. The summary of a version gains `hasMoodboard`.

**Older versions** have none of these fields and look as before.

**Publish form.** "Tasarım yok, yalnız konsept" joins the list of sets when the board has a visible tile. Two choices:

| Choice | Shown | On at first |
| --- | --- | --- |
| "Moodboard'u ekle" | The board has a visible tile and the flag is on. | Until the client has approved the latest version with a board, and again when the board changed since that version. |
| "Onaylanan konsepti göster" | "Moodboard'u ekle" is off, a set is chosen, and there is an approved version with a board. | Yes. The designer can switch it off. |

**Client's page:** the board, or the approved concept with "Onaylandı" and its date, is the first section, before the renders: the grid and the palette as swatches with names. Under a board of this version:
"Konsepti onayla", "Değişiklik iste", "Yorum yaz" and the answers so far. An off-platform product is labelled "Platform dışı ürün". **A picture that is missing or cannot be loaded** leaves the name on a
neutral surface. `publicHint` and the `hint` of the project card speak of the concept too, not only of products.

## 9. Flag, isolation, personal data

- **Flag off:** no "add", edit, order or upload (422 `FEATURE_DISABLED`), no board in a new version. Tiles can be read and deleted. The project card shows only when there are
  tiles, and offers only opening and deleting. Published versions keep their board, and the client can still answer.
- The flag is documented in `env.schema.ts`, `.env.example` and `infra/.env.production.example`, and `design-flags-guard.spec.ts` pins its default.
- **Share link:** the client sees the board only inside a published version. `GET /public/project-shares/:token` never reads `moodboard_items`.
- **No secret in an address:** the board's paths hold ids of the owner's project and tiles, behind the session. The client reads and answers through the existing `/public/project-shares/:token`, which `redact-url.ts` and the log filter of
  `Caddyfile.tunnel` cover already. Neither changes, also not in PR 4.
- **Sessions:** no change to `close-sessions`. The board starts and ends no session. An account that is deleted during an upload loses its project first, so the tile is refused (section 5).
- **Vendors, AI and the admin** get nothing from the board: no event, no count, no text.
- **Personal data:** assumptions A1–A11 of PRO-V1-2 apply. New: pictures, captions and notes written by the designer. All of it goes with the project or the account. A
  picture may be served from a cache for up to one more day. Copies inside a published version stay until the project or the account is deleted; the delete question says so.

## 10. Web (PR 2)

- **Route** `/projects/:id/moodboard`, page `pages/ProjectMoodboardPage.tsx`. On the project page a card "Moodboard" after the client card: the number of tiles and
  a link.
- **Look:** existing components only (`PageHeader`, `Card`, `Button`, `Chip`, `Field`, `Alert`, toast) and the existing colours. Four columns at 1440 px, two at 390 px. The palette is one row above the grid. The same grid component, without actions, draws the client's section.
- **Add:** a row of buttons: "Ürün", "Malzeme", "Platform dışı", "Fotoğraf", "Renk", "Not". Product and material open one picker over `useInfiniteProducts` with search (materials also by
  surface); it stays open for several picks and marks what is on the board. A product with variants asks for one, the standard version first. "Platform dışı" lists the project's products and shows only while that feature is on.
- **Facts of the products** are read with `placement=saved`, so a tile's product comes back whatever the flags for new placements say. One request holds all tiles (60 of at most 100 ids).
- **Tile:** picture or colour, name, vendor and price for the designer, "Müşteri görmez" when hidden. A menu holds edit (also the variant), "Müşteri görür", "Öne al", "Geriye al", delete.
- **Order:** "Öne al" and "Geriye al", the same for mouse, keyboard and touch. A live region says the new place.
- **Keyboard:** the grid is a list; every action is a real button; the picker and the menus close with Escape and give the focus back; after a delete the focus goes to the next tile.
  A colour always has its hex value as text. Touch targets are at least 44 px.
- **Empty:** one sentence about what the board is for and the add buttons. **Errors:** a failed load has "Tekrar dene"; a failed upload keeps the file in the list with a retry and names the
  limit; a refused order reads the board again; tiles stay visible when the product facts cannot be read, with the stored name.
- **Texts** in both locale files under `projects.moodboard.*` and `editor.board.*`. **Not in the mobile app:** its project screens do not exist.

## 11. Tests

- **API e2e, two users:** every endpoint with a foreign and an unknown project and tile; an off-platform product of another own project and of another user; each refused product gives one body;
  limits also with two requests at once; order with a missing, extra and repeated id; Pro gate and downgrade; flag off for every method; the CHECK of each kind.
- **Pictures:** by content, too large, metadata gone; the picture limit before the body is read and again with two uploads at once; the limit for uploads in progress; a failed write, a failed delete and a refused commit leave no file after the job; `isNamed` fixture; files gone with the tile, the project and the account; storage that does not answer while a project is deleted (section 5b).
- **Presentation:** A2; A3; the board next to a design; a hidden tile, a supplier, a link and a price searched for in the whole public answer; no id field, and no id of an off-platform product or a tile
  anywhere in it, addresses included; snapshot unchanged after the tile, its picture and its product are edited and deleted; a snapshot from before this task; key `moodboard` refused for a version without a board of its
  own; superseded version; counts and mail; a picture copy that fails (503, nothing left) and an off-platform photo that fails (tile stays, counted).
- **Concept again:** `conceptVersion` of another project, unknown, or without a board (404); both choices at once (400); approval and date shown, no answer possible; `changed` after each kind of edit, after a new order
  and after hiding a tile, not after a price change.
- **Web unit:** page states, each tile kind, picker, variant gone, order by button, dialog (surface used once, room left in the tray, every reason), publish form (both choices in each state, with and without sets), a client's
  tile whose picture cannot be loaded.
- **Editor unit:** hand-off once, other design, read-only, before the tray or the plan limit is known; finishes in one undo step, own finishes kept and named, skirting that follows the floor; the variant through a reload, on the chip and
  on the item at all three places, in one undo step; a chip added while the tray's answer is delayed stays; the tray's existing suite unchanged.
- **Browser** (own config, `--workers=1`) at 1440×900 and 390×844: A1 with 5 products (one with a variant) and 2 materials, place, undo and save; A2 from the link; keyboard only; empty, error and flag-off states. Screenshots in the PRs.
- `pnpm lint`, `typecheck`, `test`, API e2e, `api-client check`, and `test:migration-chain` with the rollback on a filled table in PR 1.

## 12. Delivery

Each PR can be merged alone; the flag stays off until all four are in.

| PR | Content | Files | After |
| --- | --- | --- | --- |
| 1 | Three commits: the helper of 5a, the time limits of 5b, the board (table, endpoints, pictures, flag). **The only migration.** | `apps/api/prisma/{schema.prisma,migrations,rollbacks}`, `apps/api/src/projects/` (new `moodboard.*`, `upload-places.ts`; `presentation-uploads.ts`, `project-renders.controller.ts`, `presentation.views.ts`, `pending-file-deletions.{ts,service.ts}`, `projects.{service,dto,module}`), `apps/api/src/config/`, env files, `apps/api/test/`, `packages/api-client` (generated) | Everything it needs is on `main` |
| 2 | Board page and project card | `apps/web/src/projects/` (new `moodboard/`), `pages/ProjectMoodboardPage.tsx`, `pages/ProjectPage.tsx`, `routes/consumer.tsx` and `routes/allRoutes.baseline.json`, the delete text in `ExternalProductsCard`, locale files | PR 1 |
| 3 | Carry to the editor | `apps/web/src/projects/moodboard/`, `apps/web/src/editor/` (new `boardHandoff.ts`, `useBoardHandoff.ts`; `usePendingPlacements.ts`, `pendingPlacements.ts`, `PendingPlacementsTray.tsx`, `editor.store.ts`, one line in `EditorPage.tsx`), locale files | PR 2 |
| 4 | Presentation and approval | `apps/api/src/projects/presentation*` and `moodboard.*` (`concept`), `apps/api/test/`, `packages/api-client` (generated), `PresentationCard.tsx`, `PublicPresentation.tsx`, `projects.api.ts`, locale files | PR 2 |

PR 3 and PR 4 do not depend on each other. Part 2 of PRO-V1-7b (the batch in the editor) shares only the locale files with this task.

**Not touched:** `apps/api/src/storage`, `packages/scene-schema`, `packages/scene-engine`, `editor/{three,render,chrome}`, `EditorShell.tsx`, the host protocol (`embed/`), AI, messaging, the mobile app.

**Back:** turn the flag off. PR 4 can be reverted alone: the API of PR 1 reads its snapshots without the board, also the rows without a design set; a version that holds only a concept is then shown without items.
Going back to before PR 1, after a backup and with the flag off, in this order:

1. Write `''` into the null rows of `project_presentations.home_design_id`. The API that runs then does not mind, and the older one can load every row.
2. Put the older API in place. It does not know `moodboard_items` in `isNamed`, so the daily deletion of files is paused, or the table is empty.
3. Run the rollback script, which repeats step 1. The picture files then go with the project or the account.

**Later, prepared here:** v1-25b, "ask for samples" from the board, calls `addToSampleList(userId, projectId, items)`; a `PRODUCT` tile has every field it needs (`product_id`, `variant_id`,
`product_name`, `variant_name`). Its menu and a selection on the board are the place for it.

**Known limits**

- The catalogue has no fabrics as a material. A fabric goes on the board as a picture with a caption, or as an off-platform product, and cannot be carried to a surface.
- A colour of the palette is not applied to a wall by "Editöre taşı". Paint products are.
- A finish for one wall, a zone, a column or a skirting of its own is chosen in the editor.
- The tray lives in the browser: carried products that were not placed yet do not follow the designer to another device.
- Concept versions count towards the 20 versions of a project.
- The board in two tabs: the last edit wins, tile by tile. A design that is open in two tabs gets the existing version conflict after a carry.

**Out of scope:** import from Pinterest, Canva or a link; a browser extension; free positions, rotation and drawing; tiles of different sizes and dragging (both can follow); creating a room design from the dialog; several boards; templates; colours read from a picture; a PDF of the board; comments
on single tiles; AI; adding to the board from a product page or from favourites.

## 13. Decisions of the owner (2026-12-24: as recommended)

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Ordered grid or a free canvas like Miro? | **Ordered grid** (D3). A free canvas is several times the work and needs a second layout for phones. |
| Q2 | One board per project, or several concepts side by side (A and B)? | **One** (D1). Several can be added later without moving data. |
| Q3 | ClickUp says that products go to "the project's product list". This spec takes **the board itself** as that list. Should the project page get a separate list of catalogue products? | **No, the board is the list** (D5). |
| Q4 | "Carried to the editor" means here: the finishes are applied, and the products **wait in the tray until the designer places them**, one room design at a time. Is that enough? | **Yes** (D6), with the chosen variant. Placing furniture without the designer would be an AI layout, which exists separately. |
| Q5 | Does the client see prices and vendor names on the board? | **Vendor names yes, prices no** (D8). |
| Q6 | Are notes private until the designer shows them? | **Yes** (D7). |
| Q7 | One approval for the whole board? What does the client see in later versions? | **One approval** (D9). The board is asked about again only when it changed. Otherwise a later version shows the approved concept read-only, with the date; the designer can switch that off. |
| Q8 | May a concept be published without a design? | **Yes** (D10). |
| Q9 | Pictures: is the hint about rights and people enough, or do the terms need a sentence about uploaded pictures? | **Hint now;** the legal texts are checked before the flag is turned on. |
| Q10 | Fabric: a picture for now, or wait for fabric materials in the catalogue? | **Picture for now.** |
