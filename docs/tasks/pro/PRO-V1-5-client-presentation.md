# PRO-V1-5: Client presentation link (renders, plan, product and cost list, per-product approval and comments)

ClickUp: [v1-5. Müşteri sunum linki](https://app.clickup.com/t/z8tj1j61x9), parent "İç mimar Pro paketi" (z8tj1j61x2). Branch
`claude/v1-5-client-presentation`, from `main` 98bcf9cc (v1-4 merged).

Status: implemented, **not reviewed by the team**. D1–D10 are defaults the owner has not confirmed; each is cheap to change.

## 1. Goal and acceptance (from ClickUp)

"Satışın gerçekleştiği yer." The project already has a read-only share link (PRO-V1-2 A9). v1-5 adds the presentation and the
approval flow to that same link.

- A presentation of a project: chosen renders, the furniture plan, the product and cost list per room.
- The client sees it through the link without an account (the existing public share token).
- Per product: approve / ask for a change / comment. The designer is notified.
- The presentation version is frozen: the client sees (and approves) exactly what was published.
- **Acceptance:** from the link the client approves 3 products and comments on 1; the designer sees this on the project page.
  Covered by `apps/api/test/project-presentations.e2e.ts` ("acceptance: …").

## 2. Decisions (owner has not confirmed)

| #   | Decision | Why |
| --- | -------- | --- |
| D1  | **A presentation is an immutable published snapshot** (`project_presentations`): version number per project (1, 2, …), the home design set it was built from, a title, an optional note, and a JSON snapshot of the rooms and their product lines with prices at publish time. Editing the design afterwards never changes a published version; the designer publishes a new version. At most 20 versions per project (409 `PRESENTATION_LIMIT`). | "Sunum versiyonu sabitlenir." A snapshot is the only way prices and products the client approved stay what they approved. |
| D2  | **One design set per presentation.** The designer picks one live design set of a home linked to the project. The cost comes from the same code as `GET /home-designs/:id/cost` (per-room `CostSummary`). | Sets are the unit of a home-wide design (P3-7). A presentation of two homes is two presentations. |
| D3  | **Items.** Per room: one item per (product, variant, unit price) of the room's product lines, with quantity and subtotal; one item per finish line (floor / wall / ceiling product) with quantity, unit and total. Configured modules and run lines are listed per room as "fiyat teklifle" and are not approvable. Each item has a stable key within its version. The product's first catalogue image is copied into the snapshot as a URL. | "Ürün ve maliyet listesi (oda bazında)." Grouping identical products keeps the list short; finishes cost real money and are approved too. |
| D4  | **Renders are uploaded at publish time** (up to 12 images, JPEG / PNG / WebP, at most 10 MB each). The API re-encodes each with sharp to WebP, longest side at most 2400 px, metadata stripped, and stores it under `presentations/<user tag>/<project tag>/<random folder>/`, where a tag is a one-way hash of the id (the user prefix lets the account deletion find every file, and the public file URLs reveal no ids). | The render view (LV-8i) produces images in the browser and only saves or shares them; there is no server-side render library yet. Upload at publish keeps the snapshot self-contained. A "send this render to a project" button in the render view is a later step. |
| D5  | **Plan.** The designer's browser builds the furniture plan sheet of each level of the set's home with the v1-4 code (A3, 1/50, falling back to 1/100; a level that fits neither is left out and the dialog says so), turns it into SVG with `planSheetToSvg`, and uploads it with the publish. The API accepts at most 8 SVG files of at most 2 MB, accepts only what `planSheetToSvg` writes (one page of paths and texts, with its own attributes and value forms), and stores them as `image/svg+xml`. The public page shows them only through `<img>`, where scripts never run. | Re-uses v1-4's vector sheet exactly, so the plan the client sees is the plan the designer would print. Building it on the server would need the whole home geometry pipeline in the API. |
| D6  | **The public link shows the latest version.** `GET /public/project-shares/:token` gains `presentation` (the latest version with renders, plans, rooms, items, each item's current status and comments), or `null` before the first publish. Older versions stay visible to the designer only. | One link the client keeps. The client always approves what they see on screen, because responses are tied to the version they were given on. |
| D7  | **Responses** (`presentation_responses`, append-only): `APPROVED`, `CHANGES_REQUESTED` or `COMMENT`, with an optional body (≤ 1000 characters, required for a comment) and an optional display name (≤ 80, kept in the browser). An item's status is its latest `APPROVED` / `CHANGES_REQUESTED`. Posting is allowed only to the latest version of a live link (an older version answers 409 `PRESENTATION_SUPERSEDED`). At most 1000 responses per version (409 `RESPONSE_LIMIT`); the endpoint is throttled (30 per minute per IP). | Append-only keeps the history the designer may need ("first asked for a change, then approved"). |
| D8  | **Notification.** (a) In the app: each version stores `lastResponseAt` and `designerSeenAt`; the project list and the project page show a "yeni yanıt" badge while a response is newer than the designer's last look, and opening the version marks it seen. (b) By e-mail: at most one mail per version per 30 minutes, to the designer's verified address, naming the project and the counts, never the client's text. | The repo has no in-app notification centre for this; a badge on the project is where the designer looks. Throttling avoids one mail per click. Leaving the client's words out of mail keeps client content inside the app. |
| D9  | **Pro gate on publish only** (`entitlements.proTools`, action `presentation.publish`, 403 `FEATURE_NOT_IN_PLAN`). Reading versions and responses, and the client's link, keep working after a downgrade. | Same rule as projects (PRO-V1-2 A7): data is never locked away. |
| D10 | **Deletion.** Deleting a project removes its presentations and responses (cascade) and, best-effort, the stored files under `presentations/<user tag>/<project tag>/`. The account content step removes `presentations/<user tag>/` and keeps the purge open (`pending`) while files are left. A single version cannot be deleted (it may hold the client's approvals). | A presentation belongs to its project. |

## 3. Model

Migration `20261214120000_pro_v1_5_presentations` (expand only, reviewed rollback in `prisma/rollbacks/`):

- enum `PresentationResponseKind` (`APPROVED`, `CHANGES_REQUESTED`, `COMMENT`).
- `project_presentations` (id, project_id → projects CASCADE, version, home_design_id (no FK: the set may be deleted later; the
  snapshot is self-contained), title, note?, snapshot JSONB, created_by_id → users CASCADE, published_at, last_response_at?,
  designer_seen_at?, notified_at?), UNIQUE (project_id, version).
- `presentation_responses` (id, presentation_id → project_presentations CASCADE, share_id → project_shares SET NULL, item_key,
  kind, body?, author_name?, created_at), index (presentation_id, item_key, created_at). CHECK body ≤ 1000, author_name ≤ 80.

Snapshot (`PresentationSnapshotV1`, validated by zod on write and read): `{ v: 1, currency, total, homeName, setName,
renders: [{ url, width, height }], plans: [{ level, url }], rooms: [{ roomId, name, total, items: [...], quoteOnly: [...] }] }`.
An item: `{ key, kind: 'product' | 'surface', name, variantName, vendorName, imageUrl, quantity, unit, unitPrice, total }`.

## 4. API

| Method | Path | Notes |
| ------ | ---- | ----- |
| `POST` | `/projects/:id/presentations` | multipart: `meta` (JSON: `homeDesignId`, `title`, `note?`, `planLevels?: string[]` naming each `plans` file in order), `renders` files (≤ 12), `plans` files (≤ 8, SVG). Pro gate. Owner only; the set must be a live set of a home linked to the project (else 404). |
| `GET`  | `/projects/:id/presentations` | versions, newest first, with counts (approved, changes requested, comments) and `unseen` |
| `GET`  | `/projects/:id/presentations/:version` | the snapshot with every response per item |
| `POST` | `/projects/:id/presentations/:version/seen` | marks it seen (204) |
| `POST` | `/public/project-shares/:token/responses` | `@Public`, throttled. Body: `version`, `itemKey`, `kind`, `body?`, `authorName?`. Answers the item's new status and comments. |

`GET /projects` and `GET /projects/:id` gain `presentationUnseen` (boolean). `GET /public/project-shares/:token` gains
`presentation` (D6). Client contact data stays out of every public answer. The client's page and an open
version on the designer's project page always link to `/credits`, because their pictures may show credited catalogue products
(`docs/legal/abo-display-only.md`, section 2).

## 5. Web

- `/projects/:id`: a "Sunum" card: choose the design set, title, note, render files, "Mobilya planını ekle" (default on), publish.
  The list of versions with counts and the "yeni yanıt" badge. Opening a version shows its rooms and items with the client's
  status and comments, and marks it seen.
- `/projects`: the badge on a project with unseen responses.
- `/share/project/:token`: when there is a presentation: renders, plan images, rooms with items (image, name, vendor, quantity,
  price, total) and per item **Onayla**, **Değişiklik iste**, **Yorum yaz**; the status and comments under each item; the total.
  The old home and design overview stays below it.

## 6. Tests

- API e2e `apps/api/test/project-presentations.e2e.ts`: acceptance (publish, client approves 3 items and comments on 1 through
  the link, the designer reads them, unseen then seen); Pro gate; foreign project and foreign set 404; superseded version 409;
  revoked link 404; SVG with a script refused; snapshot frozen after the design changes.
- API unit: snapshot builder (grouping, surfaces, quote-only lines, keys), SVG check (a real v1-4 sheet passes), status derivation;
  the new mail in the mail snapshot. The mail throttle is covered by the e2e (one mail for several answers).
- Web: the publish form (title required, one multipart request), the version view (items, answers, marked seen), the projects
  list badge, and the public page's approve and comment buttons.

## 6a. Placement

The write side lives in a new `PresentationsModule` (it needs `HomeDesignsModule` for the set's cost, and `ProjectsModule` cannot
import it without a module cycle); the read side (`PresentationViews`: the public latest version, the unseen marks, the file purge)
lives in `ProjectsModule`, which the public link and the account deletion already use.

## 7. Out of scope

- A "send to project" button in the render view; choosing design thumbnails as renders.
- Client e-signature or a binding approval (an approval here is a note to the designer, not a contract).
- Quotes, payments and orders from the presentation (v1-6 and later).
- A notification centre; push notifications.
- Deleting or editing a published version.
