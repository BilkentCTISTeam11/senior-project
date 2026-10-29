# CV2-07a — Effective anchors, mountable flag and engine/API support

Concrete part 1 of `CV2-07-mountable-products.md` (plan §2 + architect clarifications B1-B8, binding).
Base `9064ea5`. No editor UI (07b). ProductKind admission stays closed; SURFACE hosting is CV2-08.

## 1. Effective anchor set (shared definition)

`effectiveAnchors(product, rule) = rule ? unique(rule.allowedAnchors ∪ {product.anchorType}) :
[product.anchorType]`, ordered FLOOR, WALL, CEILING, SURFACE. `mountable = kind === OBJECT &&
effectiveAnchors includes WALL && length ≥ 2`. One pure helper in `packages/scene-engine` (used by API
and web); no per-product override column (B3).

## 2. Data: placement rules from the role table

- Migration `<ts after 20261024090000>_catalog_placement_rules`: inserts `category_placement_rules` for
  every canonical leaf from a frozen snapshot of `packages/catalog-manifest/data/category-roles.json`
  (mounts → anchors floor/wall/ceiling/surface → FLOOR/WALL/CEILING/SURFACE, defaultMount →
  defaultAnchor, `default_fixture` NONE). `ON CONFLICT (category_id) DO NOTHING` (admin rules win),
  leaf looked up by slug (skip when missing), respects the CHECK (default ∈ allowed). Opening-role
  leaves keep their single wall/ceiling anchor. Generated SQL committed with a byte-equality test
  against the frozen snapshot (CV2-02 pattern); the live role table may evolve later.
- Seed (`apps/api/prisma/seed/catalog.ts`) writes the same rules for dev/CI from the role table
  (create-only, like the migration).
- Lighting leaves keep their existing fixture defaults if any rule already exists (DO NOTHING).

## 3. API

- Product card, detail and editor batch responses add `allowedAnchors: AnchorType[]` (effective set)
  and `mountable: boolean` (DTO + OpenAPI with `enumName: 'AnchorType'`, api-client regenerated;
  additive).
- `GET /products?mountable=true` filters OBJECT products whose effective set satisfies `mountable`
  (SQL over the category rule + product anchor; works with `category`/`roomType`/pagination).
- Design save/validate (`apps/api/src/rooms/designs.service.ts:205-235`) passes `allowedAnchors` in
  `ProductDims`.

## 4. Engine (`packages/scene-engine`)

- `ProductDims` gains `allowedAnchors?: AnchorType[]` (missing → `[anchorType]`, old callers keep
  today's behaviour). Both callers fill it: server (`designs.service.ts`) and web
  (`apps/web/src/editor/editor.store.ts:281-290`).
- Anchor check (`validation.ts:239`): `item.anchor ∉ allowedAnchors` → `ANCHOR_NOT_ALLOWED` BLOCK;
  SURFACE host rules unchanged (CV2-08 changes them).
- B5 compat: the validator accepts an optional `previousAnchors: Map<itemId, AnchorType>`; an item
  whose anchor equals its previous stored anchor but is no longer allowed is a WARNING instead of a
  BLOCK. Server passes the currently stored design's anchors on update; the editor passes the anchors
  of the design as loaded.
- Mounting heights: move `apps/web/src/editor/heightRules.ts` logic into scene-engine
  (`mountRules.ts`) taking the **item anchor** instead of `product.anchorType`; add
  `DEFAULT_WALL_MOUNT` per category slug `{ reference: 'centre' | 'bottom', heightM }`: televizyon
  centre 1.10, ayna centre 1.50, tablo centre 1.50, duvar-rafi bottom 1.20, mutfak-dolabi bottom 1.45,
  lavabo-dolabi bottom 0.50, davlumbaz bottom 1.55, klima bottom 2.10, semsiye-tente bottom 2.20,
  guvenlik-dedektor centre (ceiling-adjacent) 2.30; others bottom 1.00. Web re-exports for current
  callers (no UI change). Rug rule (`validation.ts:65`) follows the item anchor.
- Placement origin vs reference: the stored item position stays a model-independent reference point;
  any wall offset from bounds is render-time (B7) — nothing in 07a changes rendering.

## 5. Tests and checks

Unit: effectiveAnchors/mountable truth table, generated migration byte-equality + CHECK compliance for
every leaf, seed rule creation, DTO fields, `?mountable` filter (incl. combination with category and
pagination), engine allowed/blocked/WARNING-compat cases on web and server paths, mount height table.
API e2e on the isolated stack (keyif_catalog_e2e, Redis 6, API 3101) for the filter, the DTO fields
and design validation of a WALL-mounted TV vs a disallowed CEILING anchor — runner reviewed by the
orchestrator before execution. Scoped lint/typecheck/unit, api-client parity.

## 6. Architect closure clarifications (2026-10-24, binding; override §1-§5)

C1. Compat exemption keyed on **(itemId, productId)**: an item whose stored (id, productId, anchor) is
    unchanged but no longer allowed → WARNING; any other mismatch → BLOCK. Server: parse the stored
    scene before `evaluate` on update (`designs.service.ts:111,124,134`); `get()` (`:63-67`) passes the
    scene's own anchors; `check()` (`:170-172`) passes the stored design's. Editor: one validation
    wrapper holding the baseline in state (all 8 `validateScene` call sites), refreshed after each
    successful save.
C2. Keep issue code `ANCHOR_SURFACE` for the BLOCK (existing e2e/unit assertions) and add
    `ANCHOR_NO_LONGER_ALLOWED` for the WARNING with tr/en `editor.issues.*` texts.
C3. Add `?allowsAnchor=FLOOR|WALL|CEILING|SURFACE` (effective set contains it) for the 07b replace
    filter. 07b carries over: `replaceItem` (`:172`), addItem (`:491/:561`), addBundle,
    `proxyTexture.ts:86`, `Lights.tsx:62`.
C4. **Mountable (orchestrator decision from the owner's description):** effective set contains WALL
    **and** FLOOR or SURFACE (the user chooses floor/surface vs wall). Hood/detector (wall/ceiling) are
    not "mountable". SQL: `EXISTS` rule, `coalesce(allowed_anchors, '{}')`, product anchor included,
    bundles excluded; `mountable=false` = not mountable. A parity test runs the TS helper and the SQL
    on one truth table.
C5. Migration: `updated_at = CURRENT_TIMESTAMP`; skip `material` leaves (boya, parke, fayans,
    duvar-kagidi — CV2-03); missing leaf → skip with `RAISE NOTICE`; `RAISE NOTICE` when an existing
    admin row differs; test the inserted count. Frozen snapshot `apps/api/prisma/seed/
    category-placement-v1.json` + generator `apps/api/prisma/scripts/genCategoryPlacement.ts`
    (genCatalogV2Tree pattern). Pre-deploy (live): read-only check of rule rows and
    `placement.rule_delete` audit entries, because a deleted rule would be recreated.
C6. Before freezing: apply CV2-08 S10 to `category-roles.json` (`televizyon`, `bitki`, `kutu-sepet`,
    `ses-sistemi` also allow `surface`). Until CV2-08, SURFACE + any overlapping host passes; no UI
    writes it (documented).
C7. Seed: `apps/api` adds the workspace dependency `@keyif/catalog-manifest` and validates the role
    table through `CategoryRolesSchema`; migrations run first, so the seed is mostly a no-op (stated).
C8. Heights: not wired into placement in 07a. Fallback bottom 1.40 (matches today's `Math.min(1.4,
    maxY)`); centre references → bottom = height − productHeight/2, clamped to [0, maxY] (klima too);
    `guvenlik-dedektor` top at ceiling − 0.10. Signature `isHeightAdjustable({ anchor, fixtureType,
    categorySlug })`; callers pass `item.anchor` (no behaviour change); engine types never import
    `EditorProduct`.
C9. Rule loading in one place: `catalogFor` include (`designs.service.ts:213`), `toEditorProduct`
    (`products.service.ts:178`) and `memberInclude` (bundle members); helper takes
    `rule: { allowedAnchors } | null` (CV2-08 will add `carriesItems` there).
C10. New lighting rules default fixture NONE (admin page only) — fine.
