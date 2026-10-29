# AI-02 — Bounded catalogue candidates for design slots

Status: implementation specification only, 2026-10-29. Implements A3 of `AI-00-plan.md`; independent of the AI SDK. Existing code citations below were checked in this worktree. Proposed symbols/files are labeled as new.

## Goal and scope

Given a validated slot and room context, return at most N compact, public, usable catalogue products, default 10. Reuse the existing product listing filters rather than reproducing catalogue SQL. The LLM receives descriptions of eligible choices, never authority to fetch arbitrary products.

Include OBJECT selection with strict current validated assets, opening-size screening, conservative room-size screening and SURFACE selection with publishable finish specifications. Exclude SDK calls, scene placement, changing the room/openings, budget optimization, editor changes, bundle expansion and new public endpoints. AI-04 owns selected-ID/variant revalidation immediately before proposing a scene.

## Verified integration points

| Existing source | Contract / implication |
| --- | --- |
| `apps/api/src/catalog/dto/product-query.dto.ts:35` | kind, surfaceTarget, category, roomType, priceMax, arrays, anchorType and has3d filters; pageSize max 60 at `:138`. |
| `apps/api/src/catalog/products.service.ts:49`, `:59` | PUBLIC_WHERE and `list(q: ProductQueryDto): Promise<ProductPage>`; public active/non-deleted/non-taken-down/approved-vendor rules. |
| `apps/api/src/catalog/products.service.ts:66`, `:83`, `:97`, `:108`, `:119` | Category descendants, effective room category traversal, numeric/tag predicates, has3d and primary anchor predicates. Array matching is OR within an attribute and AND across attributes. |
| `apps/api/src/catalog/products.service.ts:123` | Stable sort ends in product id, necessary for bounded page scans. |
| `apps/api/src/catalog/products.service.ts:167`, `:198` | Cards do not carry individual tag arrays/variants/specs; has3d includes bundles. |
| `apps/api/src/catalog/products.service.ts:263`, `:285`, `:312`, `:326` | SURFACE has no model; editorBatch returns availability, strict currentValidatedAsset plus historical versions. It also returns inactive products, so it is not a public-candidate filter by itself. |
| `apps/api/src/catalog/products.controller.ts:29`, `:45` | GET controller records search events; batch HTTP cap is 100. Call the service, not HTTP/controllers. |
| `apps/api/src/catalog/catalog.module.ts:28` | ProductsService already exported. |
| `packages/scene-engine/src/productDims.ts:25`, `:45` | ProductDimsSource and `productDimsOf(source: ProductDimsSource): ProductDims`. Supply measured strict-current geometry, allowed anchors and gate-aware metadata. |
| `packages/scene-engine/src/geometricSize.ts:14` | Per-axis positive measured bounds take precedence over listing dimensions. |
| `packages/scene-engine/src/openingProducts.ts:23`, `:57` | `roomOpenings(room)` includes interior openings; `productFitsOpening(product: {width; height}, opening: Pick<RoomOpening, 'width'|'height'>, tolerance = 0.05): boolean`. |
| `apps/api/src/catalog/surface-spec.ts:11`, `:50` | Zod finish schema and `surfaceSpecProblem(spec: unknown, active = false)`; active M2 finishes require a colour map. |
| `apps/api/prisma/schema.prisma:579` | ProductOpeningSpec uses `openingType` (DOOR/WINDOW), not a `type` field. |
| `apps/api/prisma/schema.prisma:595`, `:603` | Metre dimensions; SURFACE placeholder dimensions; materials/colours/styleTags reside on Product. |
| `apps/api/test/helpers/app.ts:29`, `:61`, `apps/api/test/catalog.e2e.ts:15`, `:37` | Nest app helper, unique fixture names, setup and owned-row cleanup pattern. |

## Proposed files and dependency wiring

Create `apps/api/src/ai/candidate-query.service.ts`, `candidate-query.types.ts`, `candidate-fit.ts`, `candidate-query.service.spec.ts`, `candidate-fit.spec.ts`; add provider/export to the AI-01 proposed `apps/api/src/ai/ai.module.ts` importing CatalogModule. AI-02 can supply a minimal AiModule if merged first; coordinate ownership rather than creating two modules. Add `apps/api/test/ai-candidates.e2e.ts`. No database migration or new dependency.

Use `ProductsService.list` directly with pageSize 60 and `sort: ProductSort.PRICE_ASC` (review S-8: pass the internal `{ skipFacets: true, skipCount: page > 1 }` option, so facets are never computed and the full-set `count(*)` runs once, on page 1; skipped aggregates answer `total: 0` / empty facets and `GET /products` behaviour is unchanged), then `ProductsService.editorBatch` for those IDs (at most 60). Add a new internal `ProductsService.aiCandidateTagsByIds(ids)` selecting only id, materials, colours and styleTags for the same bounded IDs, with public visibility predicates; no copy of the category/room/price/tag SQL. This method is hydration, not a second search implementation, and does not change public card/DTO shapes. Restore the list's order by ID map after hydration, deduplicate IDs and skip rows that disappeared or became unavailable. Never use the legacy `asset` fallback when `currentValidatedAsset` is null.

## Input contract (new)

```ts
type CandidateSlot = {
  slotId: string;
  category: string; // one exact category slug; descendants follow the existing list semantics
  kind: 'OBJECT' | 'SURFACE';
  surfaceTarget?: 'FLOOR' | 'WALL' | 'CEILING';
  anchorType?: AnchorType;
  roomType?: RoomType;
  style: string[]; colour: string[]; material: string[];
  priceMax: number; // TRY base price ceiling; SURFACE price per M2/LITRE
  maxDims?: { width: number; depth: number; height: number }; // metres
};
type CandidateContext = {
  room: RoomDocument;
  openingId?: string; // required for a door/window slot
  openingKind?: 'DOOR' | 'WINDOW';
  limit?: number; // default 10, integer 1..20
};
type CandidateResult = {
  slotId: string; candidates: CompactCandidate[];
  scanned: number; truncated: boolean;
  emptyReason?: 'NO_MATCH' | 'NO_USABLE_ASSET' | 'NO_FIT';
};
```

Validate at this service boundary (internal calls do not run Nest ValidationPipe): positive finite dimensions, finite nonnegative priceMax, real enum values, slotId/category length 1..80, category one slug (no commas), tag arrays max 8 each and strings max 40. Parse room with RoomDocumentSchema. SURFACE requires surfaceTarget and forbids anchorType/maxDims/opening context; OBJECT forbids surfaceTarget. Opening context must name an existing roomOpenings entry of the requested type; door/window category without explicit opening context is invalid, not an unrestricted furniture search. AI-04 is responsible for choosing that category/slot type consistently from its validated stage schema. Fail invalid context with a proposed `AI_SLOT_INVALID` domain error before queries.

## Selection algorithm

1. Build a ProductQueryDto-shaped value from only validated slot fields. Set has3d=true **for OBJECT only**; do not send it for SURFACE. Keep room/category/tag/primary-anchor semantics exactly as GET /products. Never relax tags, ceiling or visibility when zero matches are found.
2. Read up to five pages of 60 results (300 examined maximum), stop early after N accepted candidates or exhaustion. After each page hydrate editor data and tags in batches; preserve list order. Return fewer than N when fit checks exhaust this budget. `truncated=true` when unexamined list results remain, even if N has been filled; this is a bounded search, not a claim that the whole catalogue lacks alternatives.
3. Require `available=true`, matching kind, currency TRY and finite nonnegative price within ceiling. Reject bundles for this first solver contract: bundle has3d is not a validated product asset, and its listing dimensions are informational. OBJECT must have currentValidatedAsset with a nonempty glbUrl; copy that strict asset into the ProductDimsSource's asset field and retain the already gate-aware recess fields from editorBatch. Do not derive recess state from raw asset metadata.
4. Pass OBJECT through productDimsOf and the pure `candidate-fit.ts` screen. Reject nonfinite/nonpositive dims. For both the room's XZ bounding rectangle and optional maxDims, reject if product height exceeds the height bound, footprint area exceeds rectangle area, footprint diagonal exceeds rectangle diagonal, or the product's shorter footprint side exceeds the rectangle's shorter side (epsilon 1e-6 m for length comparisons, 1e-6 m² for area). These are conservative necessary conditions across all yaw angles; do not reject merely because neither 0° nor 90° fits. L-shaped rooms, columns, raised floors, anchors, support and exact clearance still require AI-03's scene validation; a candidate is not a guaranteed placement.
5. For a door/window require opening spec presence and `opening.openingType` matching the context/room opening type, then call productFitsOpening with listing frame-inclusive width/height and the actual opening; asset measured bounds are for furniture geometry, not this manufacturing-size test. Keep room unchanged. Its ±5cm tolerance expresses the editor's resize offer; AI-04/05 must either obtain explicit room-change consent or restrict the final proposal to exact-compatible dimensions. Candidate fit alone never authorizes resizing.
6. For SURFACE require surfaceSpecProblem(surface, true) === null and requested target membership. Do not run productDimsOf against placeholder dimensions, require a GLB or invent an Asset3D. Pricing is unit price, not installed room cost; AI-04 later calls summarizeCost with areas/coverage.
7. Keep only available variants whose total base+delta price is finite/nonnegative and <= priceMax; an empty variant array means base product choice. If a product has variant definitions but none are available/within ceiling, omit it. No stock=0 rule is introduced beyond existing availability semantics. Sort variants by ID and cap emitted variants at 8 with a truncation flag; preserve server-side complete data for later selected-variant revalidation.

The screen is pure and shared between service tests and geometry tests. Query and paging orchestration are unit tested with stub ProductsService; no second SQL builder and no network/LLM.

## Compact rows sent to the LLM

Use bounded JSON rows, not delimiter text (names may contain pipes). Proposed discriminated union:

```ts
type CompactCommon = {
  id: string; name: string; price: number; currency: 'TRY';
  style: string[]; colour: string[]; material: string[];
  variants: { id: string; name: string; price: number }[];
  variantsTruncated: boolean;
};
type CompactCandidate = CompactCommon & (
  | { kind: 'OBJECT'; dimsM: [number, number, number]; anchorType: AnchorType;
      allowedAnchors: AnchorType[]; assetVersion: number;
      opening?: { type: 'DOOR' | 'WINDOW'; frameSizeM: [number, number] } }
  | { kind: 'SURFACE'; target: 'FLOOR' | 'WALL' | 'CEILING';
      priceUnit: 'M2' | 'LITRE'; coverageM2PerLitre: number | null; coats: number;
      repeatM: [number, number]; paintHex: string | null }
);
```

Object dims order is width/depth/height. Normalise every vendor-authored display string (name, variant name, tags) with `displayText` before it can enter a prompt (review S-7): NFKC, drop format characters (zero-width, bidi overrides, soft hyphen, BOM, Unicode tag characters) and unpaired surrogates, turn control characters and line breaks into spaces, collapse whitespace, then truncate by code point. A product or variant whose name is empty after normalisation is omitted; empty tags are dropped. Clamp name/variant display name to 120 characters, each tag list to eight strings of 40 characters for transport (search uses validated full filter values). All money is numeric TRY, variants contain **total** price, not delta. Include no vendor contact data, descriptions, GLB URLs, signed URLs, credentials or raw asset metadata. IDs, availability and dimensions remain server-authoritative. AI-04 must reject IDs not present in that slot's returned candidates, and must present the rows as untrusted data (JSON, never interpolated into instruction text) in a clearly marked part of the prompt. Keep full precision for fit checks; any display rounding happens after filtering. These rows provide choices, not a final scene schema.

## Note for the AI-04 author (review N-9)

Candidates are always the cheapest N matches in `PRICE_ASC` order over a 300-row scan, so the model is never offered mid- or high-range options when `priceMax` is generous. Budget logic in AI-04 must not assume diversity of price or quality in the returned rows; if variety is wanted, AI-04 should lower/raise `priceMax` bands per slot or a follow-up should add a spread sampler. The `price <= priceMax` check compares the raw base price while the emitted price is rounded to kuruş, which is harmless today.

## Plan corrections

- Requiring validated 3D for SURFACE would eliminate every valid finish: editor mapping explicitly has null asset (`products.service.ts:263`) and schema uses placeholder dimensions (`schema.prisma:595`). Strict current validated assets apply to OBJECT; publishable appearance specs apply to SURFACE.
- has3d=true alone also admits bundles (`products.service.ts:108`); strict usable asset checking and explicit bundle exclusion are necessary for this first item solver.
- ProductCard lacks tags/specs/variants. editorBatch includes unavailable rows and historical asset fallback. Bounded hydration, availability checks and currentValidatedAsset are necessary; do not trust cards or fallback asset alone.
- productDimsOf returns geometry, not a room-fit boolean. This task adds only a conservative necessary-size screen; collision/clearance proof belongs to AI-03.
- productFitsOpening allows tolerance and editor resizing; an existing room must not be resized implicitly by AI.

## Acceptance criteria and tests

Unit fixtures cover exact DTO forwarding (including absent has3d for SURFACE), descendants delegated to list, tag semantics unchanged, unknown/empty category, N boundaries, bounded paging, stable order despite shuffled hydration, duplicate IDs and truncation. Failures do not silently remove price/style/visibility constraints.

Pure fit fixtures cover measured versus listing dimensions, missing/invalid bounds, tall/oversized products, yaw and maxDims cases, nonrectangular room conservatism, door/window type, interior openings, 5cm threshold and invalid opening IDs. Readiness fixtures cover current validated GLB, historical-only GLB, ADMIN_REVIEW/REJECTED, bundles, taken-down/unapproved/unavailable products, invalid surface target/spec, paint and textured finishes, variant availability/total prices, and compact-row field/size bounds.

One new e2e suite follows `catalog.e2e.ts`'s beforeAll/afterAll owned-fixture pattern and `createTestApp`. It obtains CandidateQueryService from `t.app.get`, calls it directly (no test-only HTTP endpoint), and compares IDs with the real GET /api/v1/products under matching filters. Create a unique category/vendor/product set with explicit current VALIDATED versus historical/nonvalidated assets and surface specs; assert only the strict eligible object and valid finish survive, N and fit are enforced, and hidden products never leak. Test fixture GLB URLs are local inert strings; this service does not download models. Remove only this suite's created assets/products/accounts/category rows in FK-safe order and always close the app. No API key or worker required.

## Verification commands (implementation stage only)

```sh
pnpm --filter @keyif/api typecheck
pnpm --filter @keyif/api test -- src/ai/candidate-query.service.spec.ts src/ai/candidate-fit.spec.ts src/catalog/products-list-order.spec.ts
pnpm --filter @keyif/api test:e2e -- test/ai-candidates.e2e.ts
```

These commands have not been run for this docs-only task. Before e2e, inspect `test/helpers/app.ts:14` and `test/global-setup.ts:8`: both load .env and the global setup writes an admin row. Explicitly provision/verify isolated AI test DATABASE_URL, Redis and bucket; never run against inherited mobile/editor/catalog development or live databases. Use no paid API and no SDK calls.
