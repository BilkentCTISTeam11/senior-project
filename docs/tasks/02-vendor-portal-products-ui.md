# 02 — Vendor portal: product management UI (web)

Status: done

Summary: Added localized vendor product listing and create/edit flows, category and product query hooks, image and variant management, responsive portal navigation, and mobile/desktop E2E coverage.

## Goal

Implement the vendor-facing product management screens in `apps/web` against the API that
already exists (`/api/v1/vendor/products…`, see `apps/api/src/catalog/vendor-products.controller.ts`
and `apps/api/src/catalog/dto/vendor-product.dto.ts`). Web-only by design (SRS FR-VND-14).
No API changes.

## Context you need (read first)

- `apps/web/src/api/client.ts` — `api<T>(path, { method, body })` wrapper; `ApiError`.
  For multipart uploads use `fetch` directly with the bearer token from
  `useAuthStore.getState().accessToken` (do NOT set content-type; let the browser set the
  boundary). Add a small `apiUpload(path, formData)` helper next to `api()` for this.
- `apps/web/src/auth/auth.api.ts` — TanStack Query hook conventions (`useQuery`/`useMutation`,
  invalidate on success). Follow the same style.
- `apps/web/src/components/ui/*` — Button, Field/TextArea, Card/SectionLabel, ListRow,
  PageHeader, Alert. Reuse; add new primitives here only if genuinely missing (e.g. a
  `Select`, a `Chips` input for materials/colours/style tags, a `Toggle`).
- `apps/web/src/pages/vendor/VendorHomePage.tsx` and `apps/web/src/layouts/VendorLayout.tsx`.
- `apps/web/src/router.tsx` — add routes under `/vendor`.
- i18n: EVERY string goes into `apps/web/src/i18n/locales/tr.json` AND `en.json` (NFR-LOC-01).
  Turkish is the primary language; keep keys under a new `vendorProducts.*` namespace.
- Design language: warm neutral palette in `apps/web/src/styles.css` (`ink-*`, `accent-*`),
  Tailwind 4. Desktop-first for the portal (NFR-USE-05 says web ≥ 1280 px), but must not
  break at 390 px.
- API shapes: `GET /vendor/products` → `{ items[], page, pageSize, total, entitlements }`;
  `POST /vendor/products` (CreateProductDto) → product; `PATCH /vendor/products/:id`;
  `POST /vendor/products/:id/activate|deactivate`; `DELETE /vendor/products/:id`;
  `POST /vendor/products/:id/images` (multipart `file`) → image; `PUT
  /vendor/products/:id/images/order` `{ imageIds }`; `DELETE
  /vendor/products/:id/images/:imageId`; `GET /categories` → tree (pick a LEAF only).
  Error body is always `{ statusCode, code, message, details? }` — show `message`, and for
  `VALIDATION_FAILED` list `details[]`; for `QUOTA_EXCEEDED` show an upgrade hint linking to
  `/vendor/plan` (route may not exist yet — link to `/vendor` then).

## Deliverables

1. `apps/web/src/vendor/products.api.ts` — hooks: `useVendorProducts(query)`,
   `useVendorProduct(id)`, `useCreateProduct`, `useUpdateProduct`, `useActivateProduct`,
   `useDeactivateProduct`, `useDeleteProduct`, `useUploadProductImage`,
   `useReorderImages`, `useDeleteImage`, `useCategoryTree` (shared; put it in
   `apps/web/src/catalog/categories.api.ts` since the end-user side will reuse it).
2. `apps/web/src/pages/vendor/VendorProductsPage.tsx` (`/vendor/products`): table/list of own
   listings with thumbnail, name, category, price, status chip (DRAFT/ACTIVE/INACTIVE),
   asset status chip (none / PENDING / VALIDATED / REJECTED with reason tooltip), views,
   placements, inquiries; status filter chips; quota line "12 / 25 aktif ürün" from
   `entitlements.activeListings`; "Yeni ürün" button; row actions: edit, activate/deactivate,
   delete (confirm dialog).
3. `apps/web/src/pages/vendor/VendorProductEditPage.tsx` (`/vendor/products/new` and
   `/vendor/products/:id`): one form component for create + edit.
   - Fields exactly per `CreateProductDto`: name, description, category (cascading
     3-level select; only leaves selectable), price (TRY), width/depth/height in **cm in
     the UI, converted to metres for the API** (CON-07; show "2.10 m" preview), anchorType
     (radio with short explanations: zemin / duvar / tavan / yüzey), fixtureType (only when
     category is under `aydinlatma` or anchorType is CEILING/WALL), materials / colours /
     styleTags as chip inputs (type + Enter), externalUrl.
   - Variants editor: list of rows {name, type (MATERIAL/COLOUR/FINISH), value (colour
     picker when COLOUR, text otherwise), priceDelta, available}; add/remove/reorder;
     note that dimensions are shared across variants (FR-VND-06).
   - Photos section (edit mode only, after first save): drag-and-drop or file picker
     upload (JPEG/PNG/WebP ≤ 8 MB), thumbnails grid, reorder (move left/right buttons are
     fine), delete. Show upload progress state per file. Explain that ≥1 photo is needed to
     publish.
   - 3D asset section: placeholder card "3D model yükleme bir sonraki adımda eklenecek"
     (Faz 3) — no upload control yet (NFR-USE-07: don't show a control that can't succeed).
   - Sticky footer: Save (draft) · Publish (calls save then activate) · status text.
   - Client-side validation mirrors the DTO (required, ranges); server errors mapped to fields
     where `details[]` mentions the field name.
4. `VendorLayout` nav: add links Dashboard (`/vendor`), Ürünler (`/vendor/products`).
5. Playwright spec `apps/web/e2e/vendor-products.spec.ts`: approve a fresh vendor via the
   API as admin (pattern in `apps/web/e2e/auth.spec.ts`), then through the UI: create a
   product, upload a generated PNG (use `page.setInputFiles` with a buffer), publish, see it
   ACTIVE in the list, deactivate, delete. Run with `pnpm --filter @keyif/web test:e2e`
   (api :3000 + web :5173 must be running: `pnpm dev` at repo root).

## Acceptance

- `pnpm lint && pnpm typecheck` pass at the repo root.
- The Playwright spec passes on both projects.
- No strings hardcoded in JSX; tr.json and en.json stay in sync (same keys).
- Nothing under `apps/api` or `packages/*` is modified. Do not commit; leave the working
  tree for review and set `Status: done` with a summary at the top of this file.
