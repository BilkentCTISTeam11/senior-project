# 63 — Placement rules: cushions on sofas/beds, wall-item overlap, art behind furniture (rev 2)

ClickUp: z8tj1hv4ez. Owner findings on live 2026-11-04/07. Base: main 202a6d57 (`feature/editor-placement-rules`).
Rev 2 (2026-11-07) folds in the owner decisions and the interior-architect and software-architect reviews. Three parts:
A cushion on soft hosts, B wall-vs-wall overlap (BLOCK), C wall-vs-floor (WARNING). Commits: engine+data, API, editor+tests.

## Owner decisions (2026-11-07)
- Q3: legacy wall-wall overlaps are a hard BLOCK too. **No baseline softening** (this removes the stored-scene baseline key, and with it architect blockers 1 and 2).
- Q2: curtains/rails/`stor`/`tul` are never checked against furniture (exempt from C). Q4: radiator is a WARNING, only when furniture is closer than 10 cm to its face AND covers >= 50 % of its length.
- Q1: seat fractions are tunable data (admin field), values from the interior review.

## Part A — Cushion (kirlent) on a sofa or bed
Root cause (verified): SURFACE hosts need `carriesItems` (`editor.store.ts` `hostEligible`; `validation.ts` ANCHOR_SURFACE `host-disabled`); sofa/armchair/bed rules keep `carriesItems:false` (owner rule 2026-10-24), so a cushion was refused.
- **Capability, not `carriesItems`:** per-category `softHostGuests: string[]` + `softHostSeatFraction: number|null` on `CategoryPlacementRule`. A vase on a sofa stays refused.
- **Seat height = fixed fraction of the model height** (architect #11: heightMap path cut, follow-up). Soft hosts are **FLOOR hosts only** (#6). `softSeatFraction()` (`packages/scene-engine/src/softHost.ts`) returns null (fail closed, ordinary `host-disabled`) when the fraction is missing or outside 0.05..0.95, the guest slug is not listed, the anchor is not FLOOR, or the model height is outside 0.3-1.3 m (sanity band). Models under 0.6 m (platform/divan beds, low sofas) use `0.9 x height` instead of the rule's fraction, because their top is the mattress/seat itself (tested with a 0.45 m bed; a 0.2 m model still fails closed).
- **Seeded values (interior review):** kanepe, koltuk, moduler-kanepe 0.50; berjer 0.44; yatak 0.45. Guests: `kirlent` only. Verified against the catalogue: `battaniye`, `pike`, `yastik`, `tul`, `vestiyer`, `askilik`, `tv-paneli` do not exist (pinned absent in `category-soft-host.test.ts`; add a rule when one appears).
- **One shared rule** `hostAcceptsGuest(hostDims, hostAnchor, guestDims)` used by picker/drag/bundles/replace/mount-switch in `editor.store.ts` (`hostEligible` now takes host dims) and by validation. Dims arrive through the shared `productDimsOf` (`ProductDims.softHostGuests/softHostSeatFraction`; the guest category is the existing `categorySlug`) (#6).
- **Support:** `softSeatSupport()` = `surfaceSupport` footprint test (+-2 cm) without heightMap, `topY = bottom + fraction * height`. `itemSurfaceSupport()` (`surfacePlacement.ts`) is soft-aware, so `surfaceSpot` (catalogue add, drag snap) puts the cushion on the seat plane.
- **Validation y rule (#3):** a soft guest is valid at any y in `[bottom + 0.05h, bottom + 0.95h]` (+1 cm); the fraction is the preferred spot, never required. A saved cushion whose host stopped being soft (rule rolled back, fraction edited) keeps its `SURFACE_HOST_NO_LONGER_ALLOWED` warning and its y is accepted in the seat range, so it never becomes unsavable; a new cushion on such a host is a BLOCK.
- **Known limit:** the spot search starts at the host centre and does not avoid other guests, so a second cushion lands on the first (existing `surface-guests` overlap warning, as on tables). Not changed here.

### Data, migration, API
- Schema: `soft_host_guests text[] default '{}'`, `soft_host_seat_fraction double precision null` (+ CHECK 0.05..0.95).
- Frozen seed `apps/api/prisma/seed/category-soft-host-v1.json`; `prisma/scripts/genCategorySoftHost.ts` generates `migrations/20261107120000_catalog_soft_host/migration.sql` byte for byte (test). `catalog.ts` `seedPlacementRules` writes the same values create-only. Test: seed rows equal the migration VALUES (#4).
- **Live-data migration (call out):** `ADD COLUMN IF NOT EXISTS` x2, constraint drop/add, one DO block updating 5 rule rows **only `WHERE soft_host_guests = '{}' AND soft_host_seat_fraction IS NULL`** (an admin value is never overwritten; re-run is a no-op), skips missing/non-leaf slugs with NOTICE, INVERSE in comments. No product row touched. Needs a backup and the owner's go before `infra/deploy.sh`.
- API: `placement.ts` select; `designs.service.ts` passes the fields (and `name`) to `productDimsOf`; the fields are exposed **only on the editor batch DTO** (`ProductBatchResponse`), cards and detail use `publicPlacement()` (#5). Admin PUT `rules/:id` takes `softHostGuests` (<= 8 slugs, `^[a-z0-9-]+$`) and `softHostSeatFraction` (null clears); omission preserves; audited; every guest slug must be an existing leaf category and guests + fraction must be set or cleared together (400 `PLACEMENT_SOFT_HOST`, `PLACEMENT_SOFT_HOST_GUEST`). Admin page: plain comma-separated text field + number field. OpenAPI/api-client regenerated.
- Editor UX: catalogue add with a sofa as the only host opens the surface pick on the seat plane; a drag snaps to the seat plane; a vase finds no host (existing no-host notice).

## Part B — Two wall items overlap (BLOCK)
- Code `ITEM_OVERLAP`, `details.kind='wall'`, **BLOCK**; details name both items (`a`,`b` from `ProductDims.name`). Predicate for every unordered WALL pair (the run-member shortcut of the old `validation.ts:1199` is gone): vertical band > `WALL_PLACEMENT_TOLERANCE` (2 cm, one named constant for B and C, #13), then bounding boxes, then `convexPolygonsOverlap` (cheap rejects first, #12). Code: `packages/scene-engine/src/wallItemChecks.ts`.
- Exemptions, **by category slug/kind, never by id** (#9): any pair with the same `compositionId` (#8, no double report with `COMPOSITION_SELF_OVERLAP`); derived run members, resolved corner pairs, slot guest/host (existing `overlapExempt`); `kapi`/`pencere` vs anything (own check); `yatak-basligi` vs `tablo`/`duvar-aplik`/`ayna`; `duvar-aplik` vs `ayna`; window dressing (`perde`,`kornis`,`stor`,`tul`) vs **every** other non-opening wall item (radiator, shelf, cabinet, hood, art; owner Q2; only two pieces of the same slug still overlap); `tablo`/`ayna`/`duvar-saati` vs `duvar-rafi` when the art's bottom is within 3 cm of the shelf top (a guest on the shelf is a SURFACE item, never a WALL pair). Wall TV vs TV panel: no such category exists (pinned). A detached run member vs a free shelf stays an overlap (test kept, #8).
- Legacy: hard BLOCK; a saved design with an overlap cannot be saved until fixed (owner decision). Duplicate (#7): a wall copy searches +-1..6 steps and a wall-kind overlap is never an acceptable fallback (`findDuplicatePlacement`).
- Copy (`issues.ts` kind chain, #14 -> `editor.issues.ITEM_OVERLAP_WALL`): TR "«{{a}}» ile «{{b}}» duvarda üst üste biniyor; birini kaydırın." EN "“{{a}}” and “{{b}}” overlap on the wall; move one of them."

## Part C — Wall item against floor furniture (WARNING)
- `ITEM_OVERLAP`, `details.kind='wall-floor'`, WARNING. Wall item vs non-rug FLOOR item: vertical band > 2 cm, bounding boxes, polygon overlap of the plan footprints (a painting directly behind a sofa back overlaps in plan; art above the back, or within 2 cm of its top, passes).
- Exempt: window dressing (Q2); thin floor items (`lambader`, `bitki`, plan area < 0.12 m2); `yatak-basligi` over `yatak`; same `compositionId`; run/corner/slot pairs; two run members (the run engine owns them, e.g. RUN_STACK_CONFLICT); rugs. `vestiyer`/`askilik`/`tv-paneli` do not exist (pinned). A wall TV over a TV unit has disjoint bands and passes; wall shelves use the same predicate.
- Radiator (`petek`): a face test instead of the plan overlap: in the radiator's frame, furniture on its room side with gap to the face < 10 cm and a projection covering >= 50 % of the radiator length, plus the 2 cm band.
- Copy `editor.issues.ITEM_OVERLAP_WALL_FLOOR`: TR "«{{a}}», «{{b}}» adlı mobilyanın içine ya da arkasına giriyor; daha yüksek monte edin veya mobilyayı kaydırın." EN "“{{a}}” runs into “{{b}}”; mount it higher or move the furniture." Legacy: warning only.

## Tests
- Engine `placementRules63.test.ts` (soft hosts, y range, rollback warning, height band, missing fraction, WALL host refused, hostAcceptsGuest, surfaceSpot seat y; B BLOCK/tolerance/exemptions/composition/legacy hard BLOCK/300-item perf; C cases incl. radiator); updated `runs/issues.test.ts`, `anchors.test.ts`, `recessGateOff.test.ts` digest (wall pairs now BLOCK).
- API: `category-soft-host.test.ts` (generator byte for byte, seed == migration, pinned slugs), admin DTO and `publicPlacement` specs, seed spec update, `catalog-cv216-tree.test.ts` guard narrowed to the category tree.
- Web: `softHost.test.ts` (store add lands on the seat plane, vase refused), `editor.duplicate.test.ts` (wall copy searches wider).
- Playwright `e2e/placement-rules.spec.ts`, desktop + mobile: cushion on sofa (API save + catalogue add), cushion above the sofa and vase refused, AC over painting BLOCK/unsavable then savable, art behind sofa warning then clean. Evidence `docs/tasks/63-evidence/*.png`. Bed and curtain cases dropped (#16).

## Risks and open questions
1. Seat fractions are estimates; tune per category in the admin field without a deploy.
2. The wall-overlap BLOCK makes existing overlapping live designs unsavable until fixed (owner accepted).
3. The migration touches 5 live rule rows (additive); backup + owner go before deploy.
4. The migration is meant to run exactly once (`migrate deploy` records it); re-running its SQL by hand is a safe no-op, but its INVERSE comments are the only rollback.
5. A second cushion stacks on the first (existing spot search); a free-seat search is a follow-up.

## Amendment 2026-11-10 (deploy check)

Window dressing never blocks other window dressing: a sheer behind a blackout is normal and both carry the slug `perde` (there is no `tul` category in the seeded tree). Only two rails (`kornis`) in the same place still count as a wall-wall overlap. Found by `apps/api/prisma/scripts/countWallOverlapDesigns.ts` on local data (2 of 2068 designs, both layered curtains).
