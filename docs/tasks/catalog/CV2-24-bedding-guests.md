# CV2-24 — Bedding as separate guest products on beds (66-B soft-host rules, 66-C assets and sets)

Status: SPEC rev 8 (2026-11-10). Rev 7 replaced the orientation tolerances with the depth contract shared with 66-D (§4). Rev 8 makes the bed depth minimum explicit and records the 66-D size-choice and bed-replace behaviours (§5).
- Rev 4 applies the 14 changes the architect required on rev 2.
- Rev 5 applies the rev 4 re-review fixes R-a and R-b.
- Rev 6 aligns with the reviewed 66-D spec (`/Users/ulasctmac/projects/renoda-editor-light-66/docs/tasks/66-D-bedding-fit.md`, §5 rev 2), plus CV2-22 rev 3 and 66-A rev 2.
§0a is the decision log; the review record is in §12.
Docs only. Base `origin/main` c4bd444f, branch `feat/cv2-24-bedding`.

ClickUp: z8tj1hpghk (one tree) and z8tj1hpghp (seed and import). Owner request 2026-11-10 (via the editor window): like IKEA Kreativ, a bed carries separate
bedding products that the user can select, replace or remove.

Split of the work:
- **66-A** (editor window): the "Üzerindekiler" list.
- **66-D** (editor window, new task): bedding placement in the engine and store (§5).
- **CV2-22** (wt-22): creates the four bedding categories (§2).
- **This spec** owns:
  - **66-B**: the soft-host rule change;
  - **66-C**: undressed beds, bedding assets, the import path and the dressed sets.

## 0. Owner decisions in force (2026-11-10)
1. Bedding are **separate products in new categories** (yastık, yorgan/nevresim, yatak örtüsü, battaniye).
   - Each is placed on the bed as a surface guest (`parentItemId` = the bed).
   - Each can be selected, replaced and removed on its own.
   - Bedding is never part of a bed GLB.
2. Add **undressed beds** (open mattress, nothing on top). Existing dressed beds stay.
3. The "Üzerindekiler" list is done by the editor window (66-A).
4. A dressed bed can be added in one step as a **SET** through the existing bundle mechanism, with price = sum of the parts. After placement, each part can be
   replaced.

## 0a. Decision log
| # | Decision | Where |
|---|---|---|
| S1 | The four leaves sit **flat under `dekorasyon`, next to `kirlent`** | §2 |
| S2 | Undressed beds come in **six sizes**: 90×190, 100×200, 120×200, 140×190, 160×200, 180×200. 8 families × 6 = **48 beds** | §4.1 |
| Q2 | `yorgan-nevresim` is **one product (duvet + cover) per mattress width**: 90/100/120/140/160/180. `yatak-ortusu` follows the same rule. **The editor auto-picks the fitting size** (66-D) | §4.2, §5 |
| Q3 | `battaniye` also goes on `kanepe`, `moduler-kanepe`, `koltuk` and `berjer`. `cocuk-karyolasi` takes bedding | §3.1, §4.2 |
| Q4 | **Tucked look in v1**: origin `bottom-centre`, nothing below the rest plane (`drapeM` = 0). The overhanging drape is **round 2** | §4.2, §9 |
| Q5 | The owner sets the exact prices later. The bands are proposals | §6 |
| Orchestrator | The four leaves, their roles and canonical-leaf overlay rows, and the `textiles.throw` → `battaniye` mapping are **in CV2-22** (rev 3: §0.8, §2.2, §4.1, §4.5, §6.2). CV2-24 does not create categories | §2 |
| Architect 1 | The soft-host v2 migration **fails closed** (`RAISE EXCEPTION`) when a guest leaf is missing. CV2-22 rev 3 §4.5 states the same | §3.2 |
| Architect 6 | **No throw in a set that contains a duvet.** Every set's default arrangement is pairwise disjoint (fit-tested) | §4.4 |
| Architect 9 | Width auto-pick, layering and category spots are owned by **66-D** in the editor window. **B2 goes ACTIVE only after 66-D is live** | §5, §8 |

## 1. Verified facts (origin/main c4bd444f; file:line)

### 1.1 Soft hosts (task 63)

**The v1 rules**
- `yatak` is a soft host with guests `{kirlent}` and seat fraction 0.45.
- `kanepe`, `moduler-kanepe` and `koltuk` use 0.5 and `berjer` 0.44, all with `{kirlent}`.
- Source: `apps/api/prisma/seed/category-soft-host-v1.json:3-9`; migration `20261107120000_catalog_soft_host/migration.sql:28-34`.
- That migration is M13 and is live (CV2-22 rev 3 §1).

**How v1 was written**
- The v1 migration writes a rule only while both columns are still empty (`migration.sql:42-43`).
- So changing `yatak` needs a **new** migration.
- The v1 file and migration are generated and byte-pinned (`apps/api/prisma/scripts/genCategorySoftHost.ts:7-8,29-60`).
- The snapshot schema allows at most 8 guests per host and a fraction in 0.05..0.95 (`genCategorySoftHost.ts:10-19`).
- The dev seed reads only v1 (`apps/api/prisma/seed/catalog.ts:9,416,435`).

**Where guests rest**
- `softSeatFraction` applies only to a FLOOR host whose model height is in 0.3..1.3 m.
- Below 0.6 m the seat plane is 0.9 × H instead of the rule's fraction (`packages/scene-engine/src/softHost.ts:12-35`).
- `hostAcceptsGuest` accepts a guest when the host has `carriesItems`, or when the guest's category is in the host's soft-host list (`softHost.ts:41-45`).
- Seat support is footprint support with its top at `bottom + fraction × H`.
- Validation accepts any y between 5 % and 95 % of the host height (`softHost.ts:47-67`; `validation.ts:1134-1157`).

**Overhang**
- A guest reaching more than `SURFACE_OVERHANG` = 0.02 m past the host's bbox half-extents is refused with reason `footprint` (`surfaceSupport.ts:4,122-133`).
- The editor path `supportGuestDetailed` → `itemSurfaceSupport` → `softSeatSupport` applies the same check (`editor.store.ts:2204-2254`).
- `clampSurfaceGuest` can only pull a guest back to `half-extent + 0.02 − guest half-extent` (`surfacePlacement.ts:115-145`). It never rescues a guest that is too wide.

**Nesting and siblings**
- A guest's host must be a root (FLOOR or WALL, no parent), so nesting is refused (`surfaceBindings.ts:11-35`; `editor.surface.nested`).
- `surfaceSpot` ignores siblings (`surfacePlacement.ts:75-112`).
- Two guests overlapping on the same host only raise a WARNING `ITEM_OVERLAP` `surface-guests` (`validation.ts:1218-1234`).
- If a host stops being soft, its saved guests degrade to a WARNING `SURFACE_HOST_NO_LONGER_ALLOWED` (`validation.ts:1137-1141`).

**Other limits**
- The soft-host fields are stripped from public cards; they reach the editor batch only (`apps/api/src/catalog/placement.ts:33-41`).
- Size is fixed per product (scale 1). Stretch is behind `ITEM_PARAMS_ENABLED`, which is off (`CV2-16e0-product-params-stretch.md` §1.1).

### 1.2 Categories (CV2-22 rev 3, wt-22 `9896525e`)
- **The four leaves.**
  - Slugs: `yastik`, `yorgan-nevresim`, `yatak-ortusu`, `battaniye`.
  - Placed under `dekorasyon` at sort 10-13, SURFACE-only, carries false, gated.
  - Room types: BEDROOM, KIDS and HOSPITALITY; `battaniye` adds LIVING.
  - They are created by CV2-22's **M2 `20261110120100_catalog_cv222_tree`** in release **W0b** (CV2-22 §2.2, §4.2).
- **Roles row.** Each leaf gets `role: object`, `mounts: ['surface']`, `defaultMount: 'surface'` and `originRules.surface['renoda-fixture'] = 'bottom-centre'`.
  - It comes from the frozen tree into `category-roles-cv222.json`.
  - `canonical-leaves-cv222.json` lists the four leaves.
  - Both are generated in **W0a** (CV2-22 §2.2 lines 90-92, §4.1).
- **Capture.** `textiles.throw` → `battaniye` is in CV2-22 §6.2, step 4.
- **Migration order.** CV2-22's M3 is `20261110120200_catalog_cv222_widening`; W0b's pinned migration set is exactly {M2, M3}. CV2-22 §4.5 states that:
  - CV2-24's `catalog_soft_host_v2` deploys after W0b;
  - it sorts after M3;
  - it has its own release;
  - it fails closed.
- **Visibility.** New categories are hidden until they hold ≥ 2 ACTIVE **cards**; a family counts once (`CV2-16a-taxonomy.md` §3; `categories.controller.ts:106-130`).
- **Other bed-like leaves.** `cocuk-karyolasi`, `ranza` and `besik` exist; none of them is a soft host.

### 1.3 Bundles (task 19)
- **Data model.** A bundle is a Product with `isBundle = true` and no model. Each `BundleMember` carries offsets (x, y, z), `rotationDelta` and `sortOrder`
  (`schema.prisma:740-742,1003-1021`).
- **API invariants** (`vendor-products.controller.ts:499-525`):
  - at least one member;
  - no self reference;
  - each member at most once (`@@unique` at `schema.prisma:1016`);
  - members are the same vendor's OBJECT products;
  - a member is not itself a bundle.
- **Placement.** `addBundle` places all members or none (`editor.store.ts:3909-4066`).
  - It uses one drop point plus each member's offsets.
  - A SURFACE member gets y = 0 and binds to the first member host that passes `supportGuest`.
  - Members are independent items afterwards.
- **Price.** The bundle's price is its own `price` field; nothing computes it.
- **Import.** No importer writes bundles today.

### 1.4 Beds in the catalogue
- **Counts.** Seed (`seed-v2-metadata.json`) holds 14 `yatak` + 2 `ranza`, all ABO (CC-BY-4.0). Bulk (`selection-r4-bulk.json` × `abo-mapped.json`) holds 143
  `yatak` + 3 `ranza`.
- **Not recorded anywhere:** which beds are dressed, which are only headboards or frames (e.g. "Katama Slipcover Queen Headboard"), and which are not beds
  (`B07H8PWFFS` "Cinca", 1.30 × 0.67 × 0.14).
- **Out of band.** Several beds are taller than 1.3 m (e.g. `B07DBCFNFR`, 1.57), so they take no guests.
- **ABO has no bedding.** It has no duvet, bedspread or blanket models. Its 275 `PILLOW` items are decorative: 200 map to `kirlent` and 25 to
  `bahce-mobilyasi`. All bedding is own CC0 generation.

### 1.5 Generator and import pipeline
- **Generators** live in `tools/catalog-cv216/blender/`.
  - `gen_common.py` holds the primitives, UV, bake, `patch_glb`, receipts and the render rig.
  - `gen_textile.py` holds the curtains: fold model, numpy textures, sheen.
- **Run.** Pinned `renoda/blender:4.2.3`, `--network none`, twice on ai-server via the owner's SSH pane, sha compare; then Mac freeze (`buildMobileDerivative`,
  pins); PR; then the live runbook (backup, rehearsal G-B1, R2, apply `--hidden`, canary G-A1, `--after-canary`, ACTIVE). Sources: `gen_textile.py:4-17`,
  `CV2-16g1a-door-import.md` §3.7, `CV2-16g3a-validation.md`.
- **Path B (opening delta).**
  - The set registry `OPENING_SETS` has `OpeningSetName = 'g1a'|'g1b'|'g2a'|'g3a'` (`opening-sets.ts:79-80`). Its kinds are `opening` and `textile`
    (`:176`), and each set carries `mobileGlass` (`:108`).
  - Hard-coded leaf keys: `OpeningDefaultsSchema.leaves` `{kapi, pencere, perde}` (`opening-delta.ts:183-188`); the kind check in `loadOpeningDefaults`
    (`:217`); the `['kapi','pencere','perde']` list in the defaults build (`:379`).
- **Gate.** A `renoda-fixture` record with role `object` passes natively when its roles row has the mount and origin rule (`gate.ts:282-299,414-422`).
- **Mobile budget.** 25 000 triangles and 1024 px (`derive-mobile.ts:20`). Primary budget 50 000 (`apps/worker/src/config.ts:22`).

## 2. Categories (created by CV2-22; nothing created here)
- **CV2-22 W0b creates the four leaves.** The leaves, rules and gating are exactly CV2-22 §2.2.
- **CV2-22 W0a creates the overlay rows.** That is the roles and canonical-leaf rows that the import path needs (step 5 depends on it).
- **The capture key `textiles.throw` → `battaniye` is CV2-22 §6.2 step 4.**
- **Check in this spec:** CV2-24 step 2 adds one cross-check test. It reads `catalog-cv222-tree-v1.json` and asserts the following for the four leaves:
  - slug, parent `dekorasyon`, sort 10-13, anchors SURFACE/SURFACE, carries false, soft host null;
  - the roles rows from `category-roles-cv222.json`.
- **Hosts:** 66-D accepts bedding **only via a host's soft-host list** (a desk refuses a duvet). `cocuk-karyolasi` therefore takes bedding only through its v2 soft-host row (§3.1).

## 3. Soft-host rules v2 (66-B, owned here)

### 3.1 Frozen input `apps/api/prisma/seed/category-soft-host-v2.json`
```json
{
  "schemaVersion": 2,
  "revision": "soft-host-2",
  "hosts": {
    "yatak":           { "from": { "guests": ["kirlent"], "seatFraction": 0.45 },
                         "to":   { "guests": ["kirlent", "yastik", "yorgan-nevresim", "yatak-ortusu", "battaniye"], "seatFraction": 0.45 } },
    "cocuk-karyolasi": { "from": null,
                         "to":   { "guests": ["kirlent", "yastik", "yorgan-nevresim", "yatak-ortusu", "battaniye"], "seatFraction": 0.45 } },
    "kanepe":          { "from": { "guests": ["kirlent"], "seatFraction": 0.5 },  "to": { "guests": ["kirlent", "battaniye"], "seatFraction": 0.5 } },
    "moduler-kanepe":  { "from": { "guests": ["kirlent"], "seatFraction": 0.5 },  "to": { "guests": ["kirlent", "battaniye"], "seatFraction": 0.5 } },
    "koltuk":          { "from": { "guests": ["kirlent"], "seatFraction": 0.5 },  "to": { "guests": ["kirlent", "battaniye"], "seatFraction": 0.5 } },
    "berjer":          { "from": { "guests": ["kirlent"], "seatFraction": 0.44 }, "to": { "guests": ["kirlent", "battaniye"], "seatFraction": 0.44 } }
  }
}
```
- **Excluded hosts.**
  - `ranza`: a bunk bed has no single seat plane.
  - `besik`: crib bedding is a separate size class.
  - The `cocuk-karyolasi` 70×140 mattress size is out of scope. No bedding member fits it, so 66-D's pick refuses with a notice.
- **Fractions** are unchanged everywhere. On a bed, 0.45 means "the mattress top".

### 3.2 Migration `20261112120000_catalog_soft_host_v2`
- **Generation.**
  - Generated by the new `apps/api/prisma/scripts/genCategorySoftHostV2.ts`.
  - The timestamp sorts after every migration on main, including CV2-22's M3 `20261110120200`, CV2-21's `20261110140000` (live) and #123's `20261111120000_search_prefix` (not live). Renamed from `20261110130000` at step 2 (2026-11-12): a name below a live migration would sort before it. If main moves, rename the migration at merge time, as CV2-22 §4.3 does.
  - The v1 snapshot, the v1 generator output and the v1 migration stay byte-identical.
- **Header.** "Generated … Do not edit.", then `SET LOCAL lock_timeout = '10s';`, then one `DO $$` block.
- **Preflight (fail closed).**
  - Every `to` guest must exist as a leaf (`NOT EXISTS child`). Otherwise `RAISE EXCEPTION 'catalog_soft_host_v2: guest leaf % missing'`.
  - Every host slug must exist as a leaf with a rule row. Otherwise `RAISE EXCEPTION`, because all six exist on live (CV2-02 tree and M13).
- **Per host.**
  - Write `to` only while the row equals `from` exactly (`from` null = both columns empty).
  - A row already equal to `to` → `NOTICE 'already'` (idempotent).
  - Any other value is an admin edit → `RAISE NOTICE`, row kept.
- **Postcondition.** NOTICE with the counts written / already / kept.
- **INVERSE** (`--|` lines, one transaction): restore `from` only while the row still equals `to`.
  - It must run **before CV2-22's M2 inverse**, because it names the bedding leaves.
  - After it runs, already placed bedding degrades to the WARNING `SURFACE_HOST_NO_LONGER_ALLOWED` (`validation.ts:1137-1141`). Designs stay saveable.
    **Accepted.**
- **Seed.** `catalog.ts` uses a new `softHostRulesMerged()` (v1, then v2 `to` wins).
- **Tests.**
  - `category-soft-host.test.ts` keeps pinning v1.
  - The new `category-soft-host-v2.test.ts` covers:
    - byte-for-byte regeneration;
    - the guard SQL;
    - fail-closed preflight strings;
    - ≤ 8 guests;
    - every guest is a leaf of `catalog-cv222-tree-v1.json` or `catalog-v2-tree.json` (+`kirlent`);
    - the merged seed equals the post-migration state on a scratch DB;
    - an admin-edited `yatak` row is kept;
    - a second deploy is a no-op.
- **Scene-engine tests.**
  - A `yorgan-nevresim` guest is accepted on `yatak` and `cocuk-karyolasi`, and refused on `ranza` and `kanepe`.
  - A `battaniye` guest is accepted on `kanepe` and `koltuk`.

### 3.3 Third release: R-CV224 (after CV2-22 W0b is live; owner go G-D1)
- **When.** The PR with the v2 migration merges **only after W0b is live**. Its pinned migration set is exactly {`20261112120000_catalog_soft_host_v2`}. If origin/main also holds other not-yet-live migrations (e.g. `20261111120000_search_prefix`), the owner passes them in the env var `CV224_EXTRA_MIGRATIONS` (space-separated names); the script then pins {v2} plus exactly those names, and without the variable any extra migration is a STOP.
- **Script.** `ops/cv224-soft-host-deploy.sh`, following `ops/m13-deploy.sh`.
- **Pre phase (read-only, aborts on any failure).**
  1. **W0b proof:** `20261110120100_catalog_cv222_tree` and `20261110120200_catalog_cv222_widening` are in `_prisma_migrations`, finished and not rolled
     back.
  2. **Leaves:** the four bedding leaves exist as leaves under the root `dekorasyon`.
  3. **Hosts:** the six host rules are read and printed.
  4. **Backup:** a manual backup is taken.
- **Deploy.** `prisma migrate deploy`.
- **Post phase.**
  - The 6 rule rows are read back and must equal `to`, or be reported as kept by the NOTICE.
  - A second `migrate deploy` must report nothing to apply.
  - Public tree output is unchanged (the soft-host fields are not public).
- **Rollback.** The `--|` inverse, run before any CV2-22 inverse.

## 4. Assets (66-C)
- **Axis convention** for every GLB and receipt: **X = bed width, +Z = the foot, −Z = the headboard, Y up**.
- **Origin** is bottom-centre of the bbox.
- **Orientation contract** (66-D): a bed faces +Z, the headboard is at −Z, and the foot is the +Z end of the bed bbox.
- **Depth contract** (shared with 66-D; spots are computed from the bed **bbox**, not from a mattress box):
  - pillow head edge at `bbox.zmin + BED_HEAD_ZONE_OFFSET`, with `BED_HEAD_ZONE_OFFSET` = 0.10. The constant is exported once from scene-engine next to the
    bedding layer table (66-D spec §5 item 11), and cited here. The spots apply on every soft host whose guest list includes the bedding category,
    `cocuk-karyolasi` included;
  - duvet and bedspread foot edge at `bbox.zmax`;
  - B1 beds guarantee it (§4.1): footboard `bbox.zmax − z1 ≤ 0.01`, and headboard depth `hb = z0 − bbox.zmin` in [0.04, 0.08]. So the pillow head edge lies
    2-6 cm inside the mattress head end;
  - sets (§4.3) and 66-D's "Üstüne ekle" use the same rule, so both land identically.
  - The step-1 audit records the orientation of every ABO bed. **v1 limit:** an ABO bed with another orientation gets wrong bedding spots (e.g. pillows at the
    foot), and so does a thick ABO headboard or footboard (the bbox ends are not the mattress ends). This is documented, not fixed.

### 4.1 Wave B1 — undressed beds, `gen_bed.py` (new)
- **Source and identity.**
  - Own parametric generation, licence CC0-1.0, author Renoda.
  - Vendor `renoda-studyo`, source `renoda-fixture`.
  - Category `yatak`, anchor FLOOR (from the leaf rule).
- **Styles** (generic; colour families in brackets):
  - `baza-kapitone`: storage divan + tufted headboard (gri, bej, antrasit);
  - `ahsap-karyola` (meşe, ceviz);
  - `metal-karyola` (siyah, beyaz);
  - `dosemeli-cerceve` (adaçayı yeşili).
- **Sizes.** Six mattress sizes per family: 90×190, 100×200, 120×200, 140×190, 160×200, 180×200. Default 160×200. One SIZE family per style × colour gives
  **48 products**.
- **Mattress.**
  - Bare, quilted ticking with a piped edge.
  - Visible height 22-25 cm, top at 0.48-0.55 m.
  - **Nothing on top.**
- **Receipt assertions** (pytest and the import `recordCheck`, §4.5):
  - the receipt records `mattress {w, l, topY, x0, x1, z0, z1}` (z0 = head end, z1 = foot end, bed-local);
  - `|mattress.topY − 0.45 × H| ≤ 0.01` and `0.6 ≤ H ≤ 1.3`, so H is derived from the mattress top. Example: top 0.52 → H 1.156;
  - **mattress W ≤ bed bbox width ≤ mattress W + 0.06** (headboard included), so 66-D's pick by host width selects the matching member (§4.2);
  - mattress centred in X (|x0 + x1| ≤ 0.005);
  - **depth contract** (§4): footboard `bbox.zmax − z1 ≤ 0.01`; headboard depth `hb = z0 − bbox.zmin` in [0.04, 0.08], with the headboard at −Z;
  - **bbox depth ≥ mattress L + 0.04** (≥ 1.94 for 190 beds, ≥ 2.04 for 200 beds), so the pillow–duvet gap = depth − (0.10 + 0.50 + 1.32) = **depth − 1.92 ≥ 0.02**;
  - **GLB bbox = the asserted dims within 1 mm.** The receipt's outer {w, h, d} is measured from the exported GLB (`glb_stats`) and must match the generator's
    intended dims, because 66-D reads `geometricSize` from the asset bounds.
- **Budgets.** ≤ 25 000 triangles; base colour 2048, ORM and normal 1024; file ≤ 6 MB.
- **Prices.** Bands in §6.

### 4.2 Wave B2 — bedding, `gen_bedding.py` (new)
**Shape model: tucked look.** The model is parametric and deterministic, like the approved curtain fold model. No cloth simulation is used.
- **Duvet** (`yorgan-nevresim`).
  - Top layer: a puffed quilted slab, 4-6 cm thick, **inset to ≤ mattress W**.
  - Edge: a rolled edge that goes down and under, with seeded ripples.
  - Nothing below the rest plane (min y = 0).
  - **Cover length is fixed at 1.32 m for every member** (pinned in params, asserted per receipt within 1.30-1.35). This leaves room for the pillow zone at the
    head. On a 190 bed: pillow head edge 2-6 cm inside the mattress (`bbox.zmin + 0.10`, hb 4-8 cm), 0.50 pillows, then the duvet (foot edge at `bbox.zmax`, ≤ 1 cm past z1). The gap between them is `depth − 1.92`: ≥ 2 cm, because bbox depth ≥ L + 0.04 (§4.1). On a 200 bed it is 10 cm more.
- **Bedspread** (`yatak-ortusu`).
  - Thickness ≤ 1.2 cm, a full cover of the top with a rolled edge.
  - **Length fixed at 1.90 m for every member** (foot-aligned).
  - On a 200 bed, 10 cm at the headboard stays bare under the pillows.
- **Pillow** (`yastik`).
  - A squashed superellipsoid with corner pinch and a seam.
  - It lies flat: **0.70 across (X), 0.50 along (Z)**, 12-14 cm high.
- **Throw** (`battaniye`): a folded slab with soft fold edges, in two members (below).
- **Footprint assertions** (receipt and `recordCheck`):
  - **duvet and bedspread outer width: W + 0.02 ≤ outer ≤ W + 0.03**, where W is the nominal mattress width (a 1.0-1.5 cm rolled edge a side);
  - length ≤ the pinned length + 0.015;
  - min y = 0 within 1 mm;
  - **GLB bbox = the asserted footprint within 1 mm** (width, length, height measured from the exported GLB). 66-D's pick uses `EditorProduct`s fetched by
    member id, with `geometricSize` taken from the asset bounds, so the GLB bounds must be the receipt footprints.
  - The bed bbox is between W and W + 0.06, and the 2 cm overhang applies a side. So the matching member always fits, and the next-wider member never does:
    W + 0.10 + 0.02 > W + 0.06 + 0.04.
  - **Pure pick test** (catalog-manifest, from the frozen receipts): run `pickFittingMember` (or its shared pure reference) over every B1 bed × every B2
    duvet/bedspread family and expect exactly the member of the bed's mattress width.
    - Each fit is checked on **both host axes**, with the `surfaceSupport` footprint rule (width and depth, after placement at the category spot).
    - Pillow and throw families are checked for fit-down (§5 R1).

**Products** (shared colourways across `yastik` and `yorgan-nevresim`; no brand designs):

| Leaf | Looks × colours | SIZE family members | Count |
|---|---|---|---|
| `yorgan-nevresim` (one product = duvet + cover) | ranforce düz: beyaz, gri, bej, toz pembe; pamuk saten: ekru, antrasit; çizgili: lacivert-beyaz; keten-look: haki | one per mattress width **90, 100, 120, 140, 160, 180** (cover 1.32 m; default 160) | 8 × 6 = **48** |
| `yatak-ortusu` (pike / kapitone) | waffle pike: beyaz, ekru; kapitone: gri, mavi | one per mattress width **90, 100, 120, 140, 160, 180** (length 1.90; default 160) | 4 × 6 = **24** |
| `yastik` | the same 8 colourways | **1 adet** 0.70 × 0.50 (beds 90-120); **2'li** 1.42 × 0.50 (two pillows with a 2 cm gap, beds ≥ 140: 1.42 ≤ 1.40 + 0.04) | 8 × 2 = **16** |
| `battaniye` | örgü (knit): krem, gri, hardal; peluş: antrasit; müslin: bej | **katlı büyük** (130 × 170 folded in three: ~1.30 × 0.57 × 0.04, bed foot and sofa seat); **katlı küçük** (quarter-folded: ~0.65 × 0.45 × 0.05, koltuk and berjer seats) | 5 × 2 = **10** |

Total **98 bedding products**. Every leaf has ≥ 2 families at the first ACTIVE wave (gate): 8, 4, 8 and 5.

- **Member naming.** Each member carries the Turkish sales size and the width, e.g. `Ranforce Nevresim + Yorgan, Gri — Çift kişilik (160×200 yatak)`.
- **Receipt data for the pick.**
  - `nominalMattress.w` (for throws: `nominalSeat.w`).
  - 66-D's `pickFittingMember` reads the member dimensions from the family, not from the receipt name.

**Materials and budgets**
- Opaque fabric with `KHR_materials_sheen`, baked base colour + ORM + normal, tileable numpy synthesis.
- No material name hits `isGlassName`, and there are **0 glass primitives**.
- Triangles: pillow ≤ 4 000, duvet and bedspread ≤ 15 000, throw ≤ 6 000.
- Base colour 1024 (duvet 2048), ORM and normal 1024, file ≤ 4 MB.

**Code isolation**
- **`gen_textile.py` and `gen_common.py` stay byte-identical.** All new code goes into `gen_bed.py` and `gen_bedding.py`.
- If a `gen_common.py` helper is unavoidable, it is additive only. A test then re-runs the G3a curtain check and proves its outputs unchanged.
- B2 room renders build the matching bed through `gen_bed.py`'s builder. B2 receipts therefore record `genBedSha256` and `bedParamsSha256` next to their own
  script and params shas.

#### B2 implementation notes (step 4, `gen_bedding.py`, `params-24b2.json`)
Decisions the spec left open:
- **Mattress pad.** Not generated: the §4.2 table lists four leaves only (98 products).
- **Asset ids.** `yorgan-nevresim-<look>-<colour>-<width>` (width 90…180), `yatak-ortusu-<look>-<colour>-<width>`, `yastik-<look>-<colour>-<1adet|2li>`, `battaniye-<look>-<colour>-<buyuk|kucuk>`. Colourways: ranforce beyaz/gri/bej/toz-pembe, saten ekru/antrasit, cizgili lacivert-beyaz, keten haki (shared by duvet and pillow); pike beyaz/ekru, kapitone gri/mavi; orgu krem/gri/hardal, pelus antrasit, muslin bej.
- **Sales names** (receipt `titleTr`): 90 Tek kişilik, 100 Tek kişilik geniş, 120 1,5 kişilik, 140 and 160 Çift kişilik, 180 Çift kişilik geniş; the width × length of the bed in brackets makes every title unique.
- **Footprints.** Rolled edge 1.25 cm a side, so outer width = W + 0.025 for duvet and bedspread; the length is exactly the pinned 1.32 / 1.90 (no length overhang). The height-field peak is normalised to the params height, so the GLB height equals the asserted one: duvet 5.5 cm, bedspread 1.0 cm, pillow 13 cm, throws 4 / 5 cm. Pillow extents are normalised to exactly 0.70 × 0.50; the 2'li pair is two seeded meshes in one primitive, 1.42 wide.
- **Receipt nominal data.** Duvet / bedspread `nominalMattress {w, l}`; pillow `nominalMattress.w` = the narrowest bed the member is for (1 adet 0.90, 2'li 1.40); throws `nominalSeat.w` = the footprint width (1.30 / 0.65).
- **Pick reference.** `pick_member`: the widest member whose width and length both fit the host bbox plus 2 cm a side (surfaceSupport footprint rule). Pillows and throws use `fit_down` (§5 R1: keep the chosen member when it fits, else the largest fitting smaller one, never upsize): the big member (2'li, large throw) fits beds ≥ 140 only. Both are local pure references (66-D's `pickFittingMember` is not on main yet); the catalog-manifest pick test on the frozen receipts (step 5) must run the real one.
- **Room render bed.** Built with `gen_bed.build_bed` as `baza-kapitone` / `bej`; duvet and bedspread on the bed of their width, pillow 1 adet on 120×200, 2'li on 160×200, big throw on 160×200, small throw on 120×200, all at the §4 spots.
- **Materials.** One fabric material per leaf (`Duvet`, `Bedspread`, `Pillow`, `Throw`), `doubleSided` true, sheen from the look. Textures are planar top-down UV (x, z) tiles of 0.5-0.6 m; the kapitone tile is 0.6 m with a 0.2 m diamond so the texture seams line up with the geometry diamonds.
- **Script sha.** `scriptSha256` covers `gen_bedding.py`, `gen_common.py` and `gen_textile.py` (numpy helpers are imported unchanged; a test pins both files' sha256); receipts also record `genBedSha256` and `bedParamsSha256`.

- **66-D parity.** `tools/catalog-cv216/blender/fit-matrix-24b2.json` holds the 1200 fit rows (48 beds × 25 families: host w/d/H, members, mode, current member, expected pick). On 2026-11-14 the Python reference was parity-checked against 66-D `pickFittingMember` (`packages/scene-engine/src/bedding.ts:93` on branch `feature/editor-bedding-fit`, not on main yet) with 1200/1200 matches. No vitest was added to main; once `bedding.ts` is on main, a test can load this fixture (match rows: `expectedPick`; fitDown rows: from `current`, plus `expectedWhenCurrentIsSmallest`).
- **Importer keys.** B1 beds and the B2 bedspread both start with `yatak-` (`yatak-ortusu-*`); the ids are disjoint (tested) but the importer must key on the receipt `leaf` / `style`, never on the id prefix.
- **Textures.** Texture noise is seeded per leaf + colourway (all widths of a colourway share one texture); geometry stays seeded per asset.

### 4.3 Wave B3 — dressed SETS (bundles; registry kind `bundle`)
**Members.** Each set holds the bed, the duvet of the same width, and pillows (2'li for widths ≥ 140, otherwise 1 adet). **No throw**, because the throw would
overlap the foot-aligned duvet (decision Architect 6).

| Set | Bed | Duvet | Pillows |
|---|---|---|---|
| 1 | baza-kapitone gri 160×200 | ranforce beyaz 160 | 2'li beyaz |
| 2 | baza-kapitone bej 180×200 | pamuk saten ekru 180 | 2'li ekru |
| 3 | ahşap meşe 160×200 | keten-look haki 160 | 2'li haki |
| 4 | metal siyah 140×190 | çizgili lacivert-beyaz 140 | 2'li lacivert-beyaz |
| 5 | döşemeli adaçayı 160×200 | ranforce toz pembe 160 | 2'li toz pembe |
| 6 | ahşap ceviz 90×190 | ranforce gri 90 | 1 adet gri |

**Frozen data `packages/catalog-manifest/data/bundle-sets-cv224-b3.json`.** It is generated from the frozen B1/B2 receipts and holds, per set:
- the member model ids and their receipt sha256;
- the offsets, derived from the bed receipt's **bbox** by the depth contract (§4), so a set lands exactly where "Üstüne ekle" puts the same members. Bed
  member at 0, 0, 0; `offsetX` 0; `offsetY` 0, since SURFACE members get y from `supportGuest`; z in bed-local bbox coordinates:
  - pillows `offsetZ = bbox.zmin + 0.10 + 0.25` (`BED_HEAD_ZONE_OFFSET` + half the pillow depth);
  - duvet `offsetZ = bbox.zmax − 0.66` (foot edge at `bbox.zmax`, half of the 1.32 cover);
  - `rotationDelta` 0.

**Tests**
- A web unit test runs `addBundle` with these offsets on all six sets in a test room. It asserts all members are placed, every SURFACE member binds to the bed,
  and there is **no `ITEM_OVERLAP` `surface-guests`** issue.
- A pure fit test (the bed × family disjointness test) asserts that the depth-contract spots are pairwise disjoint and fit on both axes. It covers the six sets **and** every B1 bed × every duvet/bedspread and pillow family (the "Üstüne ekle" spots).
- **`addBundle` is untouched by 66-D**: no pick and no layering. The set offsets alone must keep the members fitting and disjoint, which is why the bed and
  bedding widths in each set match and both tests above are required.

**Bundle step in the delta**
1. **Same invariants as the API** (§1.3): one vendor (`renoda-studyo`), members are OBJECT products, no member is a bundle, no duplicates, and **every member is
   ACTIVE**. Any violation refuses.
2. **Price** = the sum of the **live member prices read at apply time**. The data file carries no price.
3. **Card image.** The set's studio and room renders from B2 travel the normal R2 path: upload plan, content-addressed key, sha pin. They count in the B3 upload
   plan and its pin.
4. **Upsert and rollback.** It upserts the bundle product and its members idempotently. Rollback deletes only these bundles.

**Rollback order.** A B1 or B2 rollback **refuses while any CV2-24 bundle references one of its products**, so B3 is rolled back first.

### 4.4 Import path B: touch points
Every set below is a new registry entry. Pins of g1a/g1b/g2a/g3a stay byte-identical, proven by one test over all four sets (verify output, upload plan and
defaults sha unchanged).

1. **Registry** (`opening-sets.ts:79-80,176`):
   - `OpeningSetName` and `OPENING_SET_NAMES` gain `b1`, `b2`, `b3`;
   - new kind types:
     - `ObjectKindSet {kind: 'object', categories, familyAxis: 'SIZE', …}` for b1 (`['yatak']`) and b2 (the four bedding leaves);
     - `BundleKindSet {kind: 'bundle'}` for b3.
2. **Per-set categories** replace the hard-coded leaf keys:
   - `OpeningDefaultsSchema.leaves` (`opening-delta.ts:183-188`) becomes a record keyed by the set's categories;
   - the kind check in `loadOpeningDefaults` (`:217`) compares with `set.categories`;
   - the defaults build list (`:379`) uses `set.categories`.
   - The g1a/g2a/g3a outputs stay identical, and a test proves it.
3. **Descriptors.** `opening-descriptors.ts` gets its own `object` branch with no opening block. `OPENING_KIND_CATEGORY` gains `bed → yatak`, `pillow → yastik`,
   `duvet → yorgan-nevresim`, `bedspread → yatak-ortusu` and `throw → battaniye`.
4. **Object `recordCheck`** (per record, refusing):
   - beds:
     - seat plane error ≤ 0.01;
     - 0.6 ≤ H ≤ 1.3;
     - mattress W ≤ bbox width ≤ mattress W + 0.06;
     - depth contract: `bbox.zmax − z1 ≤ 0.01`, `z0 − bbox.zmin` in [0.04, 0.08], headboard at −Z;
     - bbox depth ≥ mattress L + 0.04 (pillow–duvet gap = depth − 1.92 ≥ 0.02);
   - bedding:
     - duvet and bedspread outer width in [W + 0.02, W + 0.03];
     - the pinned cover length (1.32) or bedspread length (1.90);
   - beds and bedding: GLB bbox = receipt outer dims within 1 mm;
     - min y = 0;
   - all records: triangles and file size within budget.
5. **Mobile.** `mobileGlass: 'identical'`, with 0 glass primitives asserted.
6. **Anchors.** `anchor_type` and the allowed anchors come from the leaf rule (yatak FLOOR; bedding SURFACE), not from the set.
7. **Gate.** Records pass natively through the roles rows: `yatak` from the pinned `category-roles.json`, bedding from CV2-22's `category-roles-cv222.json`.
   - This needs `mergedRoles` and `mergedCanonicalLeaves` from CV2-22 W0a, so **step 5 depends on CV2-22 W0a being merged**.
   - No `role_unsupported` lift and no new origin rule.
8. **Per-set rollback.** Rolling back b1 or b2 refuses while a b3 bundle references the set (§4.3).
9. **Path A** (`object-import.ts`) is not used: it is spot-specific.
10. **Canaries:** b1 `yatak-baza-kapitone-gri-160x200`, b2 `yorgan-nevresim-ranforce-gri-160`, b3 set 1.

### 4.5 Step-1 audit, QA renders, owner approval
- **Bed audit.**
  - Read-only. Any live read goes through the owner's SSH pane; nothing is written.
  - Every `yatak`/`ranza` product is classified dressed / bare mattress / frame-only / not-a-bed from thumbnails and the GLB top profile (height-map tool).
  - Each row records the seat-plane error vs 0.45 × H (or 0.9 × H), whether H is out of the 0.3-1.3 band, and the bbox width minus the mattress width where
    measurable.
  - Frozen as `packages/catalog-manifest/data/bed-audit-cv224.json`, with a short doc `CV2-24-bed-audit.md`.
  - **v1 limit, stated in the release note:** bedding on a dressed ABO bed clips into the baked bedding.
- **Renders.** Per asset: `studio.webp` and `room.webp`; bedding is shown on its matching B1 bed. Per wave: a contact sheet.
- **B2 fit matrix** (outside the sha gate, with per-asset wall time recorded):
  - every duvet and bedspread member on its own width and on the next-wider width (the pick boundary);
  - one ABO tall bed and one ABO low bed at their 0.45 / 0.9 plane;
  - the large throw on an ABO `kanepe`;
  - the small throw on an ABO `koltuk` and an ABO `berjer`;
  - the six sets.
- **Owner approval.** An Artifact page, like the CV2-16g review. Prototype renders (1 bed; 1 duvet, pillow and throw) come first, before the full run.

### 4.6 Run, freeze, ship (B1 → B2 → B3; each live step is an owner go)
1. Prototype → owner look approval.
   - Generator outputs are staged in `.tmp-<assetId>` directories; the importer and `freeze` must ignore `.tmp-*` (a crashed run leaves one behind, it is incomplete).
2. Full run on ai-server (pinned image, `--network none`) **twice**; refuse on any sha difference.
3. Mac `freeze` → pins → commit.
4. PR → merge → live: backup, rehearsal G-B1, R2, apply `--hidden`, canary G-A1, glance, `--after-canary`, ACTIVE.

Release dependencies:
- **B1** may go live any time; `yatak` exists.
- **B2** needs CV2-22 W0b + R-CV224 (§3.3) live to import, and **66-D live before ACTIVE**.
- **B3** needs B1 and B2 ACTIVE.

## 5. Editor work (66-A / 66-D, editor window)
66-D is specified and reviewed in `/Users/ulasctmac/projects/renoda-editor-light-66/docs/tasks/66-D-bedding-fit.md` (§5 rev 2). This spec's assets are built to its contract:

- **R1 Size pick.** `pickFittingMember` works on `EditorProduct`s fetched by member id, with `geometricSize` from the asset bounds (hence the 1 mm GLB bbox
  assertion, §4.1, §4.2). A member fits when its footprint passes the `surfaceSupport` rule on **both host axes** at its category spot.
  - **Duvet and bedspread: match the width** on drop, replace and bed replacement (`carryGuests`, `surfacePlacement.ts:36`). With B1 beds this is exactly the
    member of the mattress width (pure test, §4.2).
  - **Pillow and throw: fit down only.** Swap to the largest fitting member only when the chosen one does not fit; never upsize.
  - No fitting member: refused with a notice.
  - **66-D behaviours:** an explicit size choice within the same family is kept, not re-matched. When a bed is replaced and a guest's family is not cached, 66-D falls back to the rigid carry, so a narrower bed then refuses that guest.
  - Replace checks `hostAcceptsGuest`.
- **Bundles:** `addBundle` is untouched (no pick, no layering). Sets rely on disjoint frozen offsets (§4.3).
- **Hosts:** bedding is accepted only through a host's soft-host list. A `carriesItems` host such as a desk refuses a duvet.
- **Category spots** (orientation contract, §4): duvet and bedspread foot-aligned, pillow in the head zone, throw at the foot.
- **Layering:** an `ITEM_OVERLAP` `surface-guests` exemption between bedding layers (bedspread/duvet 0, throw 1, pillow 2). A pillow on a full-cover bedspread
  rests at `seat + bedspread thickness` (≤ 1.2 cm), which stays in the seat range. No nesting.
  - The exemption lives in the **shared validation** (`packages/scene-engine`), so the server picks it up with the editor change.
  - **Merge dependency:** the 66-D validation change must be on main and deployed with the API before B2 goes ACTIVE. Otherwise server validation still warns.
- **v1 limits (documented, not fixed):**
  - dragging a bedding item to another bed does not re-pick its size;
  - a pillow fitted down (2'li → 1 adet) is not restored to 2'li when the bed is later widened;
  - an ABO bed with a non-standard orientation, or a thick headboard or footboard, gets wrong spots (§4);
  - on ABO beds the 0.45 × H plane is approximate, and a bbox wider than mattress + 6 cm can make the pick choose a wider member;
  - beds above 1.3 m take no guests;
  - dressed ABO beds clip (§4.5).
  - The audit (§4.5) lists the affected ABO beds; a heightMap seat or a per-product seat/mattress override is a follow-up.
- **Public cards:** the soft-host fields are editor-batch only (`placement.ts:33-41`). The "Üzerindekiler" suggestions use the editor batch or a server-side filter.

## 6. Pricing
The owner sets the exact prices before the freeze, in `seed-import-defaults-beds-b1.json` and `seed-import-defaults-bedding-b2.json`. Proposed bands (TRY,
multiples of 50):

| Product | Band |
|---|---|
| undressed bed, 90/100 | 8,000-16,000 |
| undressed bed, 120 | 10,000-20,000 |
| undressed bed, 140/160 | 14,000-32,000 |
| undressed bed, 180 | 18,000-38,000 |
| yorgan + nevresim, 90-120 | 1,500-3,500 |
| yorgan + nevresim, 140-160 | 2,200-5,000 |
| yorgan + nevresim, 180 | 2,800-6,500 |
| yatak örtüsü, 90-120 | 700-1,800 |
| yatak örtüsü, 140-180 | 1,000-3,500 |
| yastık 1 adet | 350-900 |
| yastık 2'li | 650-1,600 |
| battaniye katlı büyük | 500-2,500 |
| battaniye katlı küçük | 350-1,200 |
| sets | sum of live member prices at apply |

Within a family, the price rises with width.

## 7. Step split with acceptance
| Step | Content | Size | Acceptance |
|---|---|---|---|
| 0 | Rev 4 re-check by the architect; 66-D opened in the editor window | S | APPROVE; 66-D task exists |
| 1 | Bed audit (read-only) → `bed-audit-cv224.json` + doc | S | every live/seed bed classified; owner sees the not-a-bed list |
| 2 | **66-B = soft-host v2 only**: frozen file, `genCategorySoftHostV2.ts`, migration `20261112120000`, `softHostRulesMerged()`, tests (§3.2), CV2-22 leaf cross-check, R-CV224 script (§3.3) | M | v1 byte-identical; CI chain S1-S6 green with CV2-22 M2/M3 before it; fail-closed preflight tested; admin edit kept; second deploy no-op; scene-engine tests (§3.2) |
| 3 | B1 `gen_bed.py` + params + pytest + prototype → owner look | M | determinism, bounds, seat error ≤ 1 cm, W ≤ bbox ≤ W + 0.06, budgets; owner OK |
| 4 | B2 `gen_bedding.py` + params + pytest + prototype + fit matrix → owner | M | determinism, outer width in [W + 0.02, W + 0.03], the bed × family pick test (§4.2), cover 1.32 / bedspread 1.90, min y 0, 0 glass, budgets; `gen_textile.py`/`gen_common.py` unchanged; owner OK |
| 5 | Path B `object` kind b1/b2 (§4.4 items 1-8) on top of CV2-22 W0a overlays | M | catalog-manifest/worker tests; scratch-DB plan/apply/rollback; g1a/g1b/g2a/g3a byte-identical |
| 6 | Server double run + Mac freeze + pins (B1, then B2) | S | 0 sha differences; `verify --freeze` admissible, 0 blockers |
| 7 | B3 `bundle` kind, `bundle-sets-cv224-b3.json`, bundle step, `addBundle` + disjointness tests | S | §4.3 tests; invariants refuse; price = live sum; rollback order enforced |
| 8 | Live (owner go each): R-CV224 after W0b; B1; B2 (ACTIVE after 66-D); B3 | — | canaries ACTIVE after glance; leaves visible at ≥ 2 cards |

**Order**
- 0 → (1 ∥ 3) → 4.
- 2 starts after CV2-22 W0a merges and merges after W0b is live. Its branch stacks on the W0b branch: without M2 the fail-closed preflight (missing guest leaf) stops CI chain S1.
- 5 starts after CV2-22 W0a.
- 6 follows 4 and 5; 7 follows 6; 8 comes last.

**Reviewers**
- architect: steps 2 and 5;
- code: all steps;
- API/security: steps 2 and 7;
- web/editor: step 7 (`addBundle`) and the 66-D handshake.

## 8. Dependencies outside this spec
| Dependency | Needed for |
|---|---|
| CV2-22 W0a (generator, `category-roles-cv222.json`, `canonical-leaves-cv222.json`) merged | steps 2 and 5 |
| CV2-22 W0b (M2 `20261110120100`, M3 `20261110120200`) live | R-CV224 deploy; B2 import |
| 66-D (`pickFittingMember`, hooks, category spots, soft-host-only hosts, layering exemption in shared validation) merged to main and deployed (web + API) | B2 ACTIVE |
| 66-A ("Üzerindekiler", replace host check) | user flow; not a gate for import |

## 9. M9 / detector, and out of scope
**M9 / detector**
- No new detector classes. The detector already has `bed` and `cushion`, and the 100-class plan has no bedding.
- `textiles.throw` → `battaniye` comes through CV2-22 §6.2.
- Note for M9 (renoda-m9-23), sent when B1 lands on a branch:
  - a matched `bed` should prefer undressed beds, then offer a SET;
  - bedding is never auto-placed from a scan.

**Out of scope**
- Overhanging drape (round 2): it needs a per-category overhang allowance and a rest-plane origin.
- Stretch (`ITEM_PARAMS`).
- Crib, bunk-bed and 70×140 kids' bedding.
- Sheets as products; duvet inserts without a cover.
- Bundle quantities.
- Re-categorising ABO decorative pillows.
- Changing dressed ABO beds.

## 10. Owner questions
None open. The 2026-11-10 answers are in §0a. The exact prices come later (Q5).

## 11. Optional review items adopted
- Frozen bed audit.
- Dressed-ABO clipping stated as a v1 limit.
- Fit matrix outside the sha gate, with wall time.
- Tucked top layer inset to ≤ W with a rolled edge.
- `softHostRulesMerged()`.
- `cocuk-karyolasi` 70×140 out of scope.
- E5 resolved by 66-D: bedding is accepted only through soft-host lists.

## 12. Architect review record (rev 2 → rev 4)
| # | Required change | Where |
|---|---|---|
| 1 | Missing guest leaf fails closed (`RAISE EXCEPTION`) | §3.2 |
| 2 | Timestamp after M3 `20261110120200`; PR after W0b live; third release with pre/post checks; inverse before M2; accepted degradation to `SURFACE_HOST_NO_LONGER_ALLOWED` | §3.2, §3.3 |
| 3 | Resolved CV2-22 state; no standalone fallback; step 2 = soft-host v2 only; step 5 depends on CV2-22 overlays | §0a, §2, §4.4.7, §7 |
| 4 | Stale rev-1 text removed (sales sizes, 53 total, rest-plane branches) | whole document |
| 5 | One duvet cover length 1.32 (1.30-1.35), pinned and asserted | §4.2, §4.4.4 |
| 6 | No throw in sets with a duvet; disjointness fit test | §4.3 |
| 7 | Bundle offsets from the measured mattress box, frozen with receipt shas; no `surface-guests` overlap asserted | §4.3 |
| 8 | Bed bbox W..W + 0.06 asserted (re-review R-a); ABO limitation for the pick | §4.1, §5 "v1 limits" |
| 9 | 66-D size pick, category spots, layering (§5); B2 ACTIVE gated on 66-D | §5, §8 |
| 10 | Quarter-folded throw member; ABO koltuk and berjer in the fit matrix | §4.2, §4.5 |
| 11 | Pillow 70 across × 50 along; 2'li 1.42 for beds ≥ 140, 1 adet for 90-120; pick covers pillows; axis convention | §4, §4.2, §5 |
| 12 | Rollback refusal while bundles reference members; API invariants in the bundle step; price = live sum; bundle images through the R2/pin path | §4.3, §4.4.8 |
| 13 | Path B touch points; byte-identical test over the four sets; `bundle` kind for b3 | §4.4 |
| 14 | `gen_textile.py` and `gen_common.py` byte-identical; B2 receipts record the `gen_bed.py` and bed params shas | §4.2 |
| R-a | Outer width of duvet and bedspread in [W + 0.02, W + 0.03]; bed bbox in [W, W + 0.06]; pure bed × family pick test | §4.1, §4.2, §4.4.4 |
| R-b | Pick semantics: duvet and bedspread match width; pillow and throw fit down only, never upsize; fit checked on both host axes | §5 R1 |
| optional | Step 2 stacks on W0b; pillow gap "6 cm on a 190 bed" | §7, §4.2 |
| 66-D (rev 6) | GLB bbox = receipt footprint within 1 mm; `addBundle` untouched (disjoint offsets); soft-host-only hosts; orientation contract asserted in B1, ABO exceptions documented; shared-validation merge dependency; v1 limits (no re-pick on drag, no upsize restore) | §4, §4.1, §4.2, §4.3, §4.4.4, §5, §8 |
| 66-D (rev 7) | Shared depth contract (`BED_HEAD_ZONE_OFFSET` 0.10, foot edge at `bbox.zmax`, B1 footboard ≤ 0.01, hb 0.04-0.08); bbox-based set offsets; bed × family disjointness test; thick-board limit; `cocuk-karyolasi` gets category spots (66-D §5 item 11); stale §12 labels fixed | §4, §4.1, §4.2, §4.3, §4.4.4, §5 |
| 66-D (rev 8) | B1 bbox depth ≥ mattress L + 0.04 (receipt + recordCheck), pillow–duvet gap = depth − 1.92 ≥ 0.02; 66-D keeps an explicit size choice, and an uncached family uses the rigid carry on bed replace | §4.1, §4.2, §4.4.4, §5 |
