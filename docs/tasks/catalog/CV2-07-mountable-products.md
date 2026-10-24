# CV2-07 — Mountable products: one product, floor or wall, chosen in the editor

ClickUp: Katalog v2 (parent z8tj1hpghh); relates to subtask 1 (category tree/editor) and 4 (catalogue
import). Status: architect-reviewed plan (2026-10-24, APPROVE WITH CLARIFICATIONS, §5 binding); implementation after CV2-05a2. Owner request 2026-10-24: products such as
TVs, cabinets, shelves, mirrors can be placed on a wall like a mirror; the catalogue lists them under a
"Montelenebilir" (mountable) heading and the editor shows/lets them be mounted.

## 1. Current state (verified at `057c9f2`)

- `Product.anchorType` is a single value (FLOOR/WALL/CEILING/SURFACE); the editor places an item with
  that anchor (`editor.store.ts` addItem ~:491/:561); the scene item stores `anchor` (+ `wallIndex` for
  WALL, host for SURFACE) (`packages/scene-schema/src/index.ts:194-197`).
- `CategoryPlacementRule { defaultAnchor, allowedAnchors[] }` exists (admin A22 page, admin product
  moderation "mismatched" counts) but the editor never offers a second anchor.
- Mirrors/art/sconces work as WALL items today; ABO wall items are back-face-centred, ABO floor items
  bottom-centred (A handoff); CV2-05a's role table now holds `mounts[]` + `defaultMount` per leaf.

## 2. Proposal

1. **Product capability = category rule ∩ product override.** A product's effective `allowedAnchors`
   = its category rule's `allowedAnchors`, optionally narrowed per product by the vendor/admin
   (new nullable `Product.allowedAnchors`; null = inherit). `anchorType` stays the default anchor
   (must be in the effective set). Seed/import fill the category rules from the CV2-05a role table
   (`mounts` → anchors, `defaultMount` → defaultAnchor) for leaves such as `televizyon`,
   `mutfak-dolabi`, `lavabo-dolabi`, `duvar-rafi`, `ayna`, `tablo`, `klima`, `davlumbaz`.
2. **Mountable = effective set contains WALL and at least one other anchor.** API exposes
   `allowedAnchors` and a derived `mountable` flag on product cards/editor batch; product list filter
   `?mountable=true`. The catalogue sheet and discover page get a "Montelenebilir" chip that filters
   to them (a filter, not a separate category — keeps the single tree from CV2-02).
3. **Editor:** for a mountable item the inspector shows "Zemine koy / Duvara monte et"; switching
   re-anchors the item with the existing wall-snap logic (nearest wall, `wallIndex`, default mounting
   height per category, e.g. TV centre 1.10 m, wall cabinet bottom 1.40 m), and back. Placement from the
   catalogue uses the default anchor; dragging a mountable item onto a wall may offer the switch.
4. **Geometry:** the model is not re-authored. The engine derives the wall offset from measured bounds
   (back face = bounds min z after the model's front +Z convention) so a bottom-centred floor model can
   hang flush; validation (collision, wall fit, height limits) uses the item's current anchor.
   Origin conventions per mount come from the role table so CV2-05a gate and editor agree.
5. **Persistence/compat:** scene items already store `anchor`; old scenes keep their anchor. Server
   design validation accepts an item anchor only if it is in the product's effective set (today it
   assumes `product.anchorType`). Cost/estimates unaffected.
6. **Mobile:** read-only display of mounted items works through the same scene data; the mount switch
   is web/editor-first (WebView editor covers mobile).

## 3. Delivery split (each with its own concrete spec and reviews)

- **07a API/data:** `Product.allowedAnchors` (nullable) + effective-set helper, DTO/OpenAPI fields,
  `?mountable` filter, design validation using the effective set, category rules for the CV2-02 leaves
  seeded from the role table; admin/vendor product form can narrow anchors.
- **07b editor/web:** inspector mount switch, re-anchoring + wall offset from bounds, default mounting
  heights, catalogue/discover "Montelenebilir" chip, i18n; e2e on a TV and a wall cabinet.
- Mobile follow-up only if the WebView path needs it.

## 4. Questions for the architect

Is a nullable per-product override needed now (vs category rule only)? Where should default mounting
heights live (category rule column vs constant table)? Does any scene-engine/validation path assume
`anchor === product.anchorType`? Interaction with CV2-03 surface products and CV2-04 opening-bound
products (both excluded from mounting).

## 5. Architect clarifications (2026-10-24, binding)

B1. Correction: `designs.service.ts` does not check anchors itself; it passes `anchorType` into dims
    (`:228`) and the shared engine blocks at `validation.ts:239`; the editor feeds the same check
    (`editor.store.ts:287`). Fix in `ProductDims` (add `allowedAnchors`) and both callers.
B2. Engine/dims change ships in 07a with the API (safe: no UI writes a non-default anchor yet).
B3. No per-product override now: effective set = category rule ∪ {`anchorType`}; no rule →
    {`anchorType`}. Mounting heights: one constant table in scene-engine shared by web and server
    (move `heightRules.ts` logic), no DB column. Follow the item's actual anchor in: rug rule
    (`validation.ts:65`), `heightRules.ts:20-32`, CatalogSheet replace filter (`:22/:58`), `replaceItem`
    (`:172`), `proxyTexture.ts:86`, `Lights.tsx:62`. Mountable only for OBJECT products whose role is
    `object`; SURFACE kind and CV2-04 openings excluded.
B4. Placement rules are only admin-written today: a data migration seeds rules for the listed leaves
    with `ON CONFLICT DO NOTHING`, respecting the CHECK (default anchor ∈ allowed).
B5. A stored anchor that is no longer allowed after a rule is narrowed is a WARNING for existing items
    (not a BLOCK); new placements must use an allowed anchor.
B6. Re-anchoring sets/clears `wallIndex` and `rotationY` (WALL ignores rotation), handles hosted
    children, and is one undo step.
B7. The stored item position is a model-independent reference point; the pivot/back-face offset is a
    render-time adjustment from bounds, so server collision checks stay valid.
B8. The gate checks the origin for the record's own mount only; the editor derives the other mount's
    offset at runtime.
