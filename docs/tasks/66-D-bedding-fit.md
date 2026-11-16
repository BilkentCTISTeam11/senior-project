# Task 66-D: bedding on a bed, size pick, default spots and layering

Owner decisions 2026-11-10 (this window): bedding is separate guest products on the bed; undressed beds are added; a
dressed bed is a set. The catalog-v2 orchestrator owns the categories, soft-host rules and assets (CV2-24,
`/Users/ulasctmac/projects/wt-24/docs/tasks/catalog/CV2-24-bedding-guests.md`, §4.2, §4.3, §5) and asked this window for
the editor part. CV2-24 B2 (bedding ACTIVE) waits for this task.

Branch `feature/editor-bedding-fit`, stacked on `feature/editor-guest-list` (66-A, f99e4b1b), which is on #104. Web and
scene-engine only: no schema, API or data change.

## 1. Inputs (from CV2-24; to verify against code during the review)

- Leaves: `yorgan-nevresim` (duvet + cover), `yatak-ortusu` (bedspread), `yastik` (pillow), `battaniye` (throw). Each
  product is a member of a SIZE family; members carry only a text label, so dimensions come from the family detail
  (`GET /products/:id/family`, `fetchFamily`, `editor.api.ts:282`) or the product batch.
- Duvet: one member per mattress width 90/100/120/140/160/180, outer width W+0.02..W+0.03, length 1.32 m, 4-6 cm thick,
  foot-aligned. Bedspread: same widths, length 1.90 m, ≤ 1.2 cm thick, foot-aligned. Pillow: 1 adet 0.70 × 0.50, 2'li
  1.42 × 0.50 (beds ≥ 140). Throw: katlı büyük ~1.30 × 0.57, katlı küçük ~0.65 × 0.45.
- Undressed beds: bbox width W..W+0.06 (headboard included); soft host `yatak` seat fraction 0.45.
- Axes on a bed: local X = width, +Z = foot (to check against the generated beds' orientation and the editor's
  `placedItemRotationY`).
- Sets (bundles) place bed + duvet + pillows with fixed offsets; no throw.

## 2. Target behaviour

R1. **Size pick** (pure `pickFittingMember(members, host, current, mode)` in scene-engine). A member fits when its
    footprint at its category spot (R2) passes the `surfaceSupport` rule on both host axes (overhang ≤ 2 cm a side,
    the existing rule). It runs before the commit, as part of the same undo step.
    - `match` mode (duvet, bedspread): the largest fitting member. Used on drop on a bed, on "Üstüne ekle", on replace
      of the guest, and when the bed is replaced or swapped to another family member (the carried guest swaps to the
      new matching member).
    - `fitDown` mode (pillow, throw): keep the chosen member while it fits; otherwise the largest fitting member;
      never a larger one. Same triggers.
    - No member fits: the placement or replacement is refused with a notice (`editor.bedding.noSize`), as today's
      refusals do. A bed replacement that leaves a guest without a fitting member is refused as a whole (as
      `computeReplacement` does today for guests that no longer fit).
    - Products outside a SIZE family, or families without usable dimensions, are placed as today.
R2. **Category spots on a bed.** When a bedding product lands on a bed without an explicit point (Üstüne ekle, bundle
    without offsets, replace of a guest), its spot is: duvet and bedspread foot-aligned (foot edge at the mattress foot
    end) and centred across; pillow in the head zone (2 cm from the head end) and centred across; throw on the foot
    zone. A tap-placed guest keeps the tapped point (the existing surface pick). Spots apply only to the four leaves on
    a soft host whose category is `yatak`; other hosts keep 66-A's free-spot search.
R3. **Layering.** Bedding on one bed may overlap in a fixed order: bedspread or duvet (layer 0) < throw (1) < pillow
    (2). For such a pair: no `ITEM_OVERLAP` `surface-guests` warning (`validation.ts:1232`); the upper one rests at the
    lower one's top (seat + lower thickness) within the existing seat range; 66-A's `addOnTop` sibling clearance treats
    a lower layer as free space for an upper layer, so pillows can be added on a full-cover bedspread. Two items of the
    same layer still overlap-warn (two duvets). Non-bedding guests are unchanged.
R4. **Hosts.** Duvet and bedspread are accepted only on soft hosts with category `yatak` (CV2-24 E5); pillows and
    throws follow the soft-host rules the catalogue sets.
R5. **Limits written down, not fixed here:** beds whose bbox includes a wide headboard may pick a wider member (CV2-24
    E7); beds above 1.3 m take no guests; nesting stays refused.

## 3. Design notes

- `pickFittingMember` is pure and takes member dims; the store fetches the family once per product (cached query) and
  must not block the drop on a network round trip that is already cached; when the family is not cached the drop
  waits for it (show the existing busy state) or falls back to the chosen member with a check afterwards: pick one in
  the review and test it.
- The swap uses the existing family-member swap path (`swapFamilyMember`) logic inside the same commit, not a second
  commit.
- Layer order is a small table keyed by category slug in scene-engine next to the soft-host code.

## 4. Tests

Unit (scene-engine): `pickFittingMember` on every width 90..180 × every duvet/bedspread width (exactly the matching
member), fit-down for pillows (1 adet kept on 160; 2'li swapped to 1 adet on 120) and throws (large → small on a
berjer); both axes; no fit → null. Layering: pillow over bedspread and duvet no warning, two duvets warn, pillow rest
height. Spots: duvet foot-aligned, pillows at the head, on a rotated bed.
Store: drop, Üstüne ekle, replace, bed replace (160 → 120 swaps the duvet to 120 and the 2'li to 1 adet, one undo
entry), refusal when nothing fits.
Playwright (desktop, mobile): a test bed and bedding family created through the API like the task-63 e2e world:
add the duvet and pillows from "Üzerindekiler", check members and spots, replace the bed with a narrower one, check the
swap and no issue; evidence `docs/tasks/66-D-evidence/`.

## 5. Revision 2 (architect review 2026-11-10); overrides sections 1 to 4 where they differ

1. **Member data.** `GET /products/:id/family` returns per member width/depth/height (listing dims), price, anchors,
   `has3d`, `available`, axis and label (`product-families.query.ts:198-221`), but no categorySlug, soft-host fields or
   heightMap, and the engine measures with `geometricSize` (asset bounds). So the pick runs on real EditorProducts:
   `fetchFamily`, keep available + has3d + picker-axis members, `fetchProductsBatch(ids)` (precedent
   `recessSiblingsOf`, CatalogSheet.tsx:241-253), store them with `addProducts` and keep a member cache keyed by
   `familyId`. Listing dims are only a prefilter. No API change.
2. **Async boundary.** Store actions stay synchronous. Prefetch in the async callers: `CatalogSheet.add` (it already
   awaits a batch) for the four leaves, and the bed replace / family-swap flows for the families of the bed's guests.
   Uncached family: add, drop and Üstüne ekle place the chosen member (the support rule still refuses an oversize one);
   bed replace falls back to today's whole-replace refusal.
3. **Drop.** The surface pick builds its host list through `candidates()` (editor.store.ts ~2440) from the chosen
   member's `surfaceSpot`, and `previewSurface` / `placeSurface` (~3000 / ~3025) refuse on any reason. Both must try the
   family, and `pick.preview.productId` carries the picked member. Dragging a bedding guest to another bed
   (`moveSurfaceGuest`, ~3073) does not re-pick in v1: written down as a limit.
4. **Bed replace hook.** Not `carryGuests` (a rigid carry shared by drags and rotates). The swap goes into
   `computeReplacement`'s guest loop (~2838), in the same commit (one undo entry; the AI trial swap shares it), which
   returns the member products to cache and re-derives the R2 spot for each swapped guest (a 160×200 → 120×190 replace
   otherwise carries the old foot offset and is refused).
5. **Layer lift.** `supportGuestDetailed`, `previewSurface` and `moveSurfaceGuest` reset y to the seat plane
   (`itemSurfaceSupport`). One shared helper gives an upper layer's y = seat + the largest height of the lower-layer
   siblings it overlaps; used by those three and by `onTopSpot`. When a lower layer is deleted or moved, the upper ones
   are re-seated in the same commit. Validation needs no y change (y within `softSeatRange`). The overlap exemption is
   at `validation.ts:1232`, keyed on the categories; validation is shared with the server, so add an API parity test.
   `onTopSpot` treats lower layers as free for an upper layer.
6. **Hosts (R4 replaced).** Which soft hosts take bedding is data (`softHostGuests`; CV2-24 also lists
   `cocuk-karyolasi`). The gap is `carriesItems` hosts, which accept any guest (`hostAcceptsGuest`,
   `validation.ts:~1128`): a shared engine rule accepts the four bedding categories only through a host's soft-host
   list, and 66-A's `cardAcceptedBy` follows it.
7. **Bundles out.** `addBundle` is not touched (set offsets are authored disjoint); a test that the six CV2-24 sets
   still place cleanly.
8. **Axes.** Host-local → world is `x*(c,-s) + z*(s,c)`; local +Z is the facing direction at `rotationY`; footprints
   are centred. Foot = +Z, head = −Z, using the bed's bbox ends (mattress ends are not in the API). Beds with another
   orientation get a wrong spot: v1 limit, written down.
9. **Commits:** (1) scene-engine: `pickFittingMember`, layer table, overlap exemption, host rule, layer-lift helper,
   tests; (2) store: member cache and prefetch, Üstüne ekle, drop path; (3) `computeReplacement`: guest replace, bed
   replace and swap, re-spot; (4) layer lift wired into moves and deletes; (5) Playwright and evidence.
10. **Tests added:** layered pillow drag, deleting the lower layer, undo; reload of a design with an uncached family;
    family fetch failure and unavailable / no-3D members; `cocuk-karyolasi` and a desk refusing a duvet; kirlent
    regression; server parity; pillow fit-down is not restored to 2'li when the bed is widened again (documented).
11. **Spot contract (agreed with the catalogue window, CV2-24):** one constant `BED_HEAD_ZONE_OFFSET = 0.10` in
    scene-engine. Pillow head edge at host bbox.zmin + 0.10, centred across; duvet and bedspread foot edge at
    bbox.zmax, centred across; throw on the foot zone. Generated beds keep footboard bbox.zmax − mattress foot ≤ 0.01 and
    headboard depth 0.04..0.08, so pillows clear a tufted headboard and duvets do not ride over a footboard. Spots apply
    on every soft host whose guest list includes the bedding category (cocuk-karyolasi too), not only `yatak`.

## 6. Results of the Playwright part (2026-11-16)

- `apps/web/e2e/bedding-fit.spec.ts`: foot-aligned duvet, pillow head zone, no overlap between pillows, layers without a warning
  and re-seating on delete, desk refuses a duvet, dressed bed saves and reloads: pass on desktop and mobile.
- **Not covered end to end:** the three flows that need a SIZE family (duvet picks the matching member, 2'li stays 2'li, bed replace
  160 → 120 swaps the guests with one undo). No API creates a product family; the only fixture (`family-variants.sql`) refuses
  anything but a database named `*_e2e`. They stay `test.skip` with their steps; the logic is covered by unit tests
  (`editor.bedding.fit/replace/layers.test.ts`, `bedding.test.ts`) and must be checked by hand once a family exists.
- **v1 limit (decision):** an upper layer's lift is capped by the seat range (95 % of the host height, shared with server
  validation). On a 0.45 m bed a pillow therefore sits at most 0.0225 m above the seat plane: under a bedspread of at most 0.012 m
  it rests on top; under a 0.04 m duvet or throw it sinks about 1.75 cm into it. Raising the cap for bedding would change the
  shared validation and is left for a later task.
