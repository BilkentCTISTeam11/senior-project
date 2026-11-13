# CV2-24 — Bedding as separate guest products on beds (66-B soft-host rules, 66-C assets and sets)

Status: SPEC rev 9 (2026-11-14). Rev 7 replaced the orientation tolerances with the depth contract shared with 66-D (§4). Rev 8 makes the bed depth minimum explicit and records the 66-D size-choice and bed-replace behaviours (§5).
- **Rev 9 (owner decision 2026-11-14, after the B2 prototype renders): duvets and bedspreads DRAPE over the bed sides and foot, and throws are visibly folded.**
  The tucked model of rev 8 is superseded. The new geometry is §4.2a, the engine and editor rule is §5a, the agreements the editor window must give are §5b, the risks are §5c, and the step split is in §7. Text of rev 8 that rev 9 replaces carries a "Superseded in rev 9" marker; everything else stands.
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
| Q4 | ~~Tucked look in v1: nothing below the rest plane (`drapeM` = 0), overhanging drape in round 2.~~ **Superseded in rev 9 (D1-D6).** The origin stays `bottom-centre`; the drape is v1 | §4.2a, §5a |
| Q5 | The owner sets the exact prices later. The bands are proposals | §6 |
| Orchestrator | The four leaves, their roles and canonical-leaf overlay rows, and the `textiles.throw` → `battaniye` mapping are **in CV2-22** (rev 3: §0.8, §2.2, §4.1, §4.5, §6.2). CV2-24 does not create categories | §2 |
| Architect 1 | The soft-host v2 migration **fails closed** (`RAISE EXCEPTION`) when a guest leaf is missing. CV2-22 rev 3 §4.5 states the same | §3.2 |
| Architect 6 | **No throw in a set that contains a duvet.** Every set's default arrangement is pairwise disjoint (fit-tested) | §4.4 |
| Architect 9 | Width auto-pick, layering and category spots are owned by **66-D** in the editor window. **B2 goes ACTIVE only after 66-D is live** | §5, §8 |
| D1 (rev 9) | **Duvet and bedspread drape** over both sides and the foot (not the head). Duvet drop 0.30 m, bedspread drop 0.42 m, measured down from the seat plane; neither touches the floor on any B1 bed (§4.2a.2, table 4.2a-3) | §4.2a |
| D2 (rev 9) | **Duvet top cover runs from just below the pillow zone to the foot, per mattress length**: 1.32 m on 190 beds, 1.42 m on 200 beds (`L - 0.58`). Bedspread top stays 1.90 m | §4.2a.3 |
| D3 (rev 9) | **Engine rule: a declared drape allowance.** A per-category table `{side, foot, down}` in scene-engine. The engine treats the guest's *support footprint* (bbox minus the drape) as its footprint, and rests it `down` below the seat plane. The origin rule `bottom-centre` and every importer gate stay unchanged. **No migration** in v1 | §5a |
| D4 (rev 9) | **The size pick still picks by mattress width.** It compares the support footprint, which is the old rev 8 width; the fit matrix gets a v2 | §4.2a.8, §5a.6 |
| D5 (rev 9) | The drape is **ignored** against its own host, the walls, the neighbours and sibling guests. It is **counted** only vertically (floor and ceiling) | §5a.4 |
| D6 (rev 9) | **Throws are folded stacks** (3 layers big, 4 layers small) with the same footprint as before; they rest on top of the duvet and never drape | §4.2a.7 |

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
  - duvet and bedspread foot edge at `bbox.zmax`. *Rev 9: this is the foot edge of the **top cover** (the support footprint, §4.2a). The skirt hangs beyond it, and the rest plane is `down` below the product's y, see §5a;*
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
  - **bbox depth ≥ mattress L + 0.04** (≥ 1.94 for 190 beds, ≥ 2.04 for 200 beds), so the pillow–duvet gap = depth − (0.10 + 0.50 + 1.32) = **depth − 1.92 ≥ 0.02**. *Superseded in rev 9 for the duvet length: the gap is `depth − 0.60 − Lt` with `Lt = L − 0.58` (§4.2a.3), which is `(depth − L) − 0.02 ≥ 0.02` for every mattress length;*
  - **GLB bbox = the asserted dims within 1 mm.** The receipt's outer {w, h, d} is measured from the exported GLB (`glb_stats`) and must match the generator's
    intended dims, because 66-D reads `geometricSize` from the asset bounds.
- **Budgets.** ≤ 25 000 triangles; base colour 2048, ORM and normal 1024; file ≤ 6 MB.
- **Prices.** Bands in §6.

### 4.2 Wave B2 — bedding, `gen_bedding.py` (new)
**Shape model.** The model is parametric and deterministic, like the approved curtain fold model. No cloth simulation is used.
> **Superseded in rev 9:** the *tucked look* of rev 8 (every product inside the mattress footprint, nothing below the rest plane) is replaced for the duvet, the bedspread and the throw by §4.2a. The pillow bullets and everything not marked below are unchanged. The superseded bullets stay for the record.
- **Duvet** (`yorgan-nevresim`).
  - Top layer: a puffed quilted slab, 4-6 cm thick, **inset to ≤ mattress W**.
  - Edge: a rolled edge that goes down and under, with seeded ripples.
  - Nothing below the rest plane (min y = 0). *Superseded in rev 9: the skirt hangs `down` below the rest plane; min y = 0 is now the hem (§4.2a).*
  - *Superseded in rev 9 (§4.2a.3: 1.32 m on 190 beds, 1.42 m on 200 beds).* **Cover length is fixed at 1.32 m for every member** (pinned in params, asserted per receipt within 1.30-1.35). This leaves room for the pillow zone at the
    head. On a 190 bed: pillow head edge 2-6 cm inside the mattress (`bbox.zmin + 0.10`, hb 4-8 cm), 0.50 pillows, then the duvet (foot edge at `bbox.zmax`, ≤ 1 cm past z1). The gap between them is `depth − 1.92`: ≥ 2 cm, because bbox depth ≥ L + 0.04 (§4.1). On a 200 bed it is 10 cm more.
- **Bedspread** (`yatak-ortusu`).
  - Thickness ≤ 1.2 cm, a full cover of the top with a rolled edge.
  - **Length fixed at 1.90 m for every member** (foot-aligned). *Rev 9: this is the length of the top cover; the skirt adds the foot drop (§4.2a).*
  - On a 200 bed, 10 cm at the headboard stays bare under the pillows.
- **Pillow** (`yastik`).
  - A squashed superellipsoid with corner pinch and a seam.
  - It lies flat: **0.70 across (X), 0.50 along (Z)**, 12-14 cm high.
- **Throw** (`battaniye`): a folded slab with soft fold edges, in two members (below). *Superseded in rev 9: a folded stack of layers (§4.2a.7).*
- **Footprint assertions** (receipt and `recordCheck`). *Superseded in rev 9 for the duvet and bedspread by §4.2a.9: the outer width is no longer in [W + 0.02, W + 0.03]; that interval now describes the support footprint, and the GLB bbox equals support + drape:*
  - **duvet and bedspread outer width: W + 0.02 ≤ outer ≤ W + 0.03**, where W is the nominal mattress width (a 1.0-1.5 cm rolled edge a side);
  - length ≤ the pinned length + 0.015;
  - min y = 0 within 1 mm;
  - **GLB bbox = the asserted footprint within 1 mm** (width, length, height measured from the exported GLB). 66-D's pick uses `EditorProduct`s fetched by
    member id, with `geometricSize` taken from the asset bounds, so the GLB bounds must be the receipt footprints.
  - The bed bbox is between W and W + 0.06, and the 2 cm overhang applies a side. So the matching member always fits, and the next-wider member never does:
    W + 0.10 + 0.02 > W + 0.06 + 0.04. *Rev 9: the same inequality holds on the support footprint with a larger margin (§4.2a.8: W + 0.125 > W + 0.10).*
  - **Pure pick test** (catalog-manifest, from the frozen receipts): run `pickFittingMember` (or its shared pure reference) over every B1 bed × every B2
    duvet/bedspread family and expect exactly the member of the bed's mattress width.
    - Each fit is checked on **both host axes**, with the `surfaceSupport` footprint rule (width and depth, after placement at the category spot).
    - Pillow and throw families are checked for fit-down (§5 R1).

**Products** (shared colourways across `yastik` and `yorgan-nevresim`; no brand designs):

| Leaf | Looks × colours | SIZE family members | Count |
|---|---|---|---|
| `yorgan-nevresim` (one product = duvet + cover) | ranforce düz: beyaz, gri, bej, toz pembe; pamuk saten: ekru, antrasit; çizgili: lacivert-beyaz; keten-look: haki | one per mattress width **90, 100, 120, 140, 160, 180** (cover 1.32 m on 190 beds, 1.42 m on 200 beds since rev 9; default 160) | 8 × 6 = **48** |
| `yatak-ortusu` (pike / kapitone) | waffle pike: beyaz, ekru; kapitone: gri, mavi | one per mattress width **90, 100, 120, 140, 160, 180** (length 1.90; default 160) | 4 × 6 = **24** |
| `yastik` | the same 8 colourways | **1 adet** 0.70 × 0.50 (beds 90-120); **2'li** 1.42 × 0.50 (two pillows with a 2 cm gap, beds ≥ 140: 1.42 ≤ 1.40 + 0.04) | 8 × 2 = **16** |
| `battaniye` | örgü (knit): krem, gri, hardal; peluş: antrasit; müslin: bej | **katlı büyük** (130 × 170 folded in three: ~1.30 × 0.57 × 0.04, bed foot and sofa seat); **katlı küçük** (quarter-folded: ~0.65 × 0.45 × 0.05, koltuk and berjer seats) | 5 × 2 = **10** |

*Rev 9: the throw heights in this row become 0.06 (large) and 0.08 (small), footprints unchanged (§4.2a.7).*

Total **98 bedding products**. Every leaf has ≥ 2 families at the first ACTIVE wave (gate): 8, 4, 8 and 5.

- **Member naming.** Each member carries the Turkish sales size and the width, e.g. `Ranforce Nevresim + Yorgan, Gri — Çift kişilik (160×200 yatak)`.
- **Receipt data for the pick.**
  - `nominalMattress.w` (for throws: `nominalSeat.w`).
  - 66-D's `pickFittingMember` reads the member dimensions from the family, not from the receipt name.

**Materials and budgets**
- Opaque fabric with `KHR_materials_sheen`, baked base colour + ORM + normal, tileable numpy synthesis.
- No material name hits `isGlassName`, and there are **0 glass primitives**.
- Triangles: pillow ≤ 4 000, duvet and bedspread ≤ 15 000, throw ≤ 6 000. *Rev 9: duvet and bedspread ≤ 20 000 (§4.2a.2).*
- Base colour 1024 (duvet 2048), ORM and normal 1024, file ≤ 4 MB.

**Code isolation**
- **`gen_textile.py` and `gen_common.py` stay byte-identical.** All new code goes into `gen_bed.py` and `gen_bedding.py`.
- If a `gen_common.py` helper is unavoidable, it is additive only. A test then re-runs the G3a curtain check and proves its outputs unchanged.
- B2 room renders build the matching bed through `gen_bed.py`'s builder. B2 receipts therefore record `genBedSha256` and `bedParamsSha256` next to their own
  script and params shas.

#### B2 implementation notes (step 4, `gen_bedding.py`, `params-24b2.json`)
> **Rev 9:** these notes describe the committed tucked generator (commits 2940667b and 0c8c8155). The *Footprints*, *Pick reference*, *Room render bed* and *66-D parity* notes are superseded where §4.2a changes them (footprints, lengths, throw heights, fit matrix v2). Everything else (asset ids, sales names, receipt keys, materials, importer keys, textures, script sha) stays.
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

### 4.2a Draping bedding (rev 9, owner decision 2026-11-14)
**Decision.** After the B2 prototype renders the owner decided: duvets and bedspreads **drape over the bed sides** like real bedding instead of lying as a flat slab inside the mattress footprint. The duvet **covers most of the bed**, not only the foot-side 1.32 m. Throws look **folded**, not like a flat mat. Pillows stay as they are. This section replaces the tucked geometry of §4.2 for the duvet, the bedspread and the throw. The engine and editor side is §5a.

**4.2a.1 Terms and frame**
- **Top cover**: the quilted slab lying on the mattress. **Rest plane**: the underside of the top cover. **Support footprint**: the outline of the top cover at the rest plane. The engine treats it as the product's footprint (§5a.3).
- **Skirt**: the part of the product below the rest plane, hanging on the two sides and the foot. There is **no skirt at the head end**: the head edge keeps the rolled, tucked edge of rev 8 and stays at or above the rest plane.
- **Drape** `{side, foot, down}`: how far the outer face of the skirt reaches beyond the support footprint on each side (`side`) and at the foot (`foot`), and how far the hem hangs below the rest plane (`down`).
- **Axes and origin do not change** (§4): X = bed width, +Z = the foot, Y up, origin bottom-centre of the **outer bbox** (min y = 0 is now the hem). The rest plane is the plane y = `down` of the GLB. The engine rests the product `down` below the seat plane, so the rest plane lands on the seat plane (§5a.2). The `OriginRule` enum (`bottom-centre`, `back-centre`, `back-bottom`), the roles rows, the gate and the worker normaliser stay untouched.
- Bbox relations, per product: outer w = support w + 2 × `side`; outer l = support l + `foot`; outer h = top thickness + `down`. The bbox is centred in x and z (the existing check), so the support footprint is centred in x and shifted `−foot/2` along z from the origin.

**4.2a.2 Drape numbers** (params block `drape`, per leaf, pinned; the same numbers as the engine table, §5a.1)

| Leaf | Top thickness | `side` | `foot` | `down` | Skirt panel thickness | Edge radius | Ripple (skirt) |
|---|---|---|---|---|---|---|---|
| `yorgan-nevresim` | 0.055 | 0.055 | 0.055 | **0.30** | 0.03 | 0.03 | 0.012 |
| `yatak-ortusu` | 0.010 | 0.035 | 0.035 | **0.42** | 0.012 | 0.012 | 0.006 |

- **Why these reaches.**
  - A B1 frame stands at `hx = W/2 + sideT` (`sideT` 0.02 for three styles, 0.025 for `dosemeli-cerceve`; the B1 validation allows up to 0.03). The divan base fills `x ≤ hx` from y 0.07 up to the mattress bottom; the wood and metal rails and legs also stay inside `hx`; the foot face is at `bbox.zmax`.
  - The skirt's **inner face is therefore ≥ W/2 + 0.035** on the sides (duvet: `W/2 + 0.0125 + 0.055 − 0.03` = W/2 + 0.0375; bedspread: `W/2 + 0.0125 + 0.035 − 0.012` = W/2 + 0.0355) and ≥ `zmax + 0.02` at the foot. It never intersects a B1 frame.
  - Between the rolled edge (W/2 + 0.0125) and the inner face the cloth flares out by 0.025 over the **first 0.08 m below the edge**; below that the panel is vertical. This reads as a soft belly, not a step, and the flare is finished above the highest frame part (the metal foot posts stand to 0.1 m above the mattress bottom, which is 0.135 m below the mattress top).
- **Skirt shape.** A profile sweep along the support outline on the two sides and the foot: top surface → rolled edge (`edgeRadius`) → flare → vertical panel → rounded hem. The two foot corners are rounded (radius 0.06 at the rest plane) with a double fold. The panel has seeded vertical ripples (amplitude `Ripple`, pitch about 0.10 m). The hem line rises by a seeded 0-0.015 m but one point of it stays at y = 0, so the bbox min y = 0 is the hem. The mesh stays closed and watertight (the existing `is_watertight` test).
- **UV continuity.** The skirt continues the top cover's planar UV by unrolled path length from the rolled edge (no top-down projection on vertical faces, which would stretch the texture). Test: the 3D-area to UV-area ratio of ≥ 99 % of the skirt triangles stays within 2× of the top cover's median.
- **Budgets.** Duvet and bedspread ≤ **20 000** triangles (was 15 000; the skirt adds a perimeter sweep), base colour 2048 (duvet) / 1024, ORM and normal 1024, file ≤ 4 MB. Pillow ≤ 4 000 and throw ≤ 6 000 are unchanged. Mobile (25 000) and primary (50 000) budgets are unaffected.

**4.2a.3 Top cover lengths (duvet covers most of the bed)**
- Duvet top length `Lt = L − 0.58`, per mattress length class: **1.32 m** on the 190 beds (widths 90 and 140) and **1.42 m** on the 200 beds (widths 100, 120, 160, 180). Asserted per member `|Lt − (L − 0.58)| ≤ 0.005`.
- Derivation: the B1 contract gives bbox depth `D ≥ L + 0.04` (§4.1) and the pillow zone ends at `bbox.zmin + 0.10 + 0.50`. The cover's foot edge is at `bbox.zmax` (§4), so its head edge is at `zmin + D − Lt ≥ zmin + 0.62`: **a gap of at least 2 cm to the pillows on every B1 bed** (4.8 cm with the B1 params: `D − L = 0.068`). With the pillows, the cover reaches from the pillow zone to the foot, and the skirt hangs over the sides and the foot.
- Rev 8 used a fixed 1.32 m on every member. It is unchanged on the 190 beds and 10 cm longer on the 200 beds. Within a colourway the members now have two length classes; the width still identifies the member (§4.2a.8).
- **Bedspread top length** stays **1.90 m** for every member (foot-aligned; on a 200 bed 10 cm at the headboard stays bare under the pillows, unchanged).
- Pillow–duvet disjointness (Architect 6) and the set offsets (§4.3) keep holding because the gap is `(D − L) − 0.02 ≥ 0.02`.

**4.2a.4 Resulting bbox and heights**

Table 4.2a-3, per member (metres). Support = the top cover at the rest plane; outer = the GLB bbox the receipt must match within 1 mm.

| Member (bed) | Duvet support w × l | Duvet outer w × l × h | Bedspread support w × l | Bedspread outer w × l × h |
|---|---|---|---|---|
| 90 (90×190) | 0.925 × 1.32 | 1.035 × 1.375 × 0.355 | 0.925 × 1.90 | 0.995 × 1.935 × 0.430 |
| 100 (100×200) | 1.025 × 1.42 | 1.135 × 1.475 × 0.355 | 1.025 × 1.90 | 1.095 × 1.935 × 0.430 |
| 120 (120×200) | 1.225 × 1.42 | 1.335 × 1.475 × 0.355 | 1.225 × 1.90 | 1.295 × 1.935 × 0.430 |
| 140 (140×190) | 1.425 × 1.32 | 1.535 × 1.375 × 0.355 | 1.425 × 1.90 | 1.495 × 1.935 × 0.430 |
| 160 (160×200) | 1.625 × 1.42 | 1.735 × 1.475 × 0.355 | 1.625 × 1.90 | 1.695 × 1.935 × 0.430 |
| 180 (180×200) | 1.825 × 1.42 | 1.935 × 1.475 × 0.355 | 1.825 × 1.90 | 1.895 × 1.935 × 0.430 |

Support w = W + 0.025 (rolled edge 1.25 cm a side, as in rev 8). Outer height = top thickness + `down` (duvet 0.055 + 0.30, bedspread 0.010 + 0.42).

Table 4.2a-4, where the hem ends on each B1 style (the product's y = seat plane − `down`; seat plane = B1 mattress top):

| B1 style | Mattress top | H = top / 0.45 | Duvet hem above floor | Bedspread hem above floor | Seat-range minimum 0.05 × H | Bedspread margin to it |
|---|---|---|---|---|---|---|
| `baza-kapitone` | 0.52 | 1.156 | 0.22 | 0.10 | 0.058 | 0.042 |
| `ahsap-karyola` | 0.50 | 1.111 | 0.20 | 0.08 | 0.056 | 0.024 |
| `metal-karyola` | 0.49 | 1.089 | 0.19 | 0.07 | 0.054 | 0.016 |
| `dosemeli-cerceve` (lowest) | 0.48 | 1.067 | **0.18** | **0.06** | 0.053 | 0.007 |

- **Neither product touches the floor on any B1 bed.** The lowest bed gives a duvet hem 18 cm and a bedspread hem 6 cm above the floor; the highest gives 22 and 10 cm. The bedspread is "to about 5-10 cm above the floor".
- The bedspread margin to the engine's seat range is only 7 mm on the lowest bed (and the range would fail a 1.0 m ABO bed outright). That is why §5a.3 tests the **rest plane** (y + `down`) against the seat range and not the product's y.
- The limit on `down` is the vertical admission of §5a.5 (`seat − down ≥ 0.02`): on the lowest B1 bed (seat 0.48) the largest admissible `down` is **0.46 m**. The seat range does not limit it, because §5a.3 tests the rest plane.

**4.2a.5 Frame clearance (pure test, all 48 B1 beds)**
- Build each bed's frame boxes from `gen_bed.derive` (divan base `x ≤ hx`, `y` 0.07..bottom; wood rails and legs; metal rails and posts; foot face `z ≤ zmax`).
- Place each member of the bed's width at its spot (§5a.6) and assert that no skirt vertex lies inside a frame box, with ≥ 5 mm clearance. The metal foot posts are part of the check. The head end (headboard, head posts) is outside it, because there is no skirt at the head.

**4.2a.6 Pillow** is unchanged (0.70 × 0.50 × 12-14 cm, 2'li 1.42 wide, §4.2).

**4.2a.7 Throw (`battaniye`): folded stacks, never draped**
- **Footprint, height and pick.** Footprints, `nominalSeat` and the fit-down pick are **unchanged** (large 1.30 × 0.57, small 0.65 × 0.45). Height rises: large **0.06** (3 layers × 2 cm), small **0.08** (4 layers × 2 cm).
- **Fold look.**
  - Layers are visible: each upper layer is inset by 8 mm on the open long side, so the open edge shows `layers − 1` ledges. The folded long side is one rounded roll (radius 1 cm) that joins the layers.
  - The short ends are open and show the layer edges. The small throw is quarter-folded, so it has fold lines on both axes.
  - The top layer carries a seeded ripple ≤ 3 mm. Textures and looks are as in rev 8.
- **It stays on top.** It has no skirt (`side = foot = down = 0`), min y = 0, and rests on the seat plane or on the duvet below it (66-D layer lift = the duvet's thickness above the seat plane, §5a.7). It is placed at the foot zone as before.
- **Receipt.** `folds {layers, layerT, stagger}`. Tests: height = layers × layerT within 1 mm; the mesh has `layers − 1` ledges on the open long side; footprint unchanged within 1 mm; triangles ≤ 6 000.

**4.2a.8 Pick contract (decision D4)**
- The pick compares the **support footprint** (§5a.6). For the duvet and bedspread that is W + 0.025, the rev 8 width, so **the member of the mattress width is still the only fit**. The fit matrix expected picks do not change.
- Inequalities with real margin (B1 hosts: `sideT` 0.02-0.03 gives bbox width `host.w` in [W + 0.04, W + 0.06]; `host.d ≥ L + 0.04`):
  - the matching member fits: support w = W + 0.025 ≤ `host.w` + 0.04, with ≥ 0.055 margin;
  - the next-wider member never fits: its support w ≥ W + 0.125 > `host.w` + 0.04 (≤ W + 0.10), by ≥ 0.025;
  - depth: support l (≤ 1.90) ≤ `host.d` + 0.04 (≥ L + 0.08 ≥ 1.98);
  - vertical admission (§5a.5): seat − `down` ≥ 0.02. Every B1 bed passes (smallest hem 0.06).
- The outer bbox (Table 4.2a-3) is **not** used by the pick. The guest may exceed the host's bbox by more than 2 cm a side; the declared drape allows that (§5a.4).
- **Fit matrix v2** (`fit-matrix-24b2.json`, regenerated by the generator's `fit_fixture`; the Python reference stays the parity source for 66-D's `pickFittingMember`):
  - each member keeps `w`, `l` = the **GLB bounds** (the outer bbox, what `geometricSize` gives the engine) and adds `supportW`, `supportL`, `outerH` and `drape {side, foot, down}`; each host carries `seat` (the seat-plane height) and its `softHostGuests` (the leaf) with seat fraction 0.45;
  - **How the TS parity test builds its inputs:** each member as `{productId, width: w, depth: l, height: outerH, categorySlug: leaf}` (the engine derives the support footprint itself with `drapeOf`, so the test must not pre-subtract it, or the drape is subtracted twice), each host as a soft host that lists the leaf (without the list `softSeatFraction` is null and the synthetic low hosts would admit the duvet);
  - rows: 48 beds × 25 families = 1 200 (as before) **plus two synthetic low-seat hosts** (`w` 1.64, `d` 2.068, H 0.444 and 0.333, seat 0.40 and 0.30 via the 0.9 × H low-model rule) × 25 families = 50, so **1 250 rows**;
  - expectations on the synthetic hosts: duvet fits at seat 0.40 (hem 0.10) and is refused at seat 0.30 (hem 0.00 < 0.02); the bedspread is refused at both (0.42 > 0.38); pillows and throws are unaffected;
  - the 66-D parity run (1 250 / 1 250) is redone once `drape.ts` exists (§5b item 8).

**4.2a.9 Receipt and `recordCheck` for the duvet and bedspread** (replaces the §4.2 footprint assertions for them)
- The receipt records `drape {side, foot, down}`, `support {w, l}`, `restPlaneY` and the outer `{w, l, h}` measured from the exported GLB.
- Assertions, per product:
  - outer w = support w + 2 × `side`, outer l = support l + `foot`, outer h = top thickness + `down`, each within 1 mm of the generator's intent and of the GLB bbox;
  - **support w in [W + 0.02, W + 0.03]** (the old outer-width interval, now the support footprint's);
  - support l: duvet `L − 0.58` ± 5 mm, bedspread 1.90 ± 5 mm;
  - min y = 0 within 1 mm (the hem), bbox centred in x and z (|lo + hi| ≤ 0.002);
  - **rest plane**: the vertices of the top cover's underside lie at y = `down` ± 1 mm; the head-edge vertices are ≥ `down` − 1 mm;
  - thickness: duvet top 4-6 cm, bedspread top ≤ 1.2 cm;
  - the frame clearance of §4.2a.5;
  - 0 glass primitives, the budgets above.
- **Drift tripwire.** The drape table lives once in `packages/scene-engine/src/drape.ts` (§5a.1) and is mirrored byte-for-byte as `tools/catalog-cv216/blender/drape-table-v1.json`. A pytest asserts `params-24b2.json` `drape` equals the JSON file; a vitest asserts `DRAPE_BY_CATEGORY` equals it. A change to a number then fails both sides until both change.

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
  - duvet `offsetZ = bbox.zmax − 0.66` (foot edge at `bbox.zmax`, half of the 1.32 cover). **Superseded in rev 9:** the guest origin is the centre of the outer bbox and the **support** foot edge is at `bbox.zmax` (§5a.6), so `offsetZ = bbox.zmax − Lt/2 + foot/2` with `foot` 0.055: **zmax − 0.6825** for the 200 beds (sets 1, 2, 3, 5: `Lt` 1.42) and **zmax − 0.6325** for the 190 beds (sets 4 and 6: `Lt` 1.32). `offsetY` stays 0: the y comes from `supportGuest`, which now sinks by `down` (§5a.2);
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
     - duvet and bedspread outer width in [W + 0.02, W + 0.03]; the pinned cover length (1.32) or bedspread length (1.90). **Superseded in rev 9** by the assertions of §4.2a.9: the interval and the lengths apply to the support footprint (duvet `L − 0.58`), and the outer bbox equals support + drape;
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
  - every duvet and bedspread member on its own width and on the next-wider width (the pick boundary). *Rev 9: the fit matrix v2 of §4.2a.8, plus the frame clearance of all 48 beds (§4.2a.5); the renders show the skirt on the lowest bed `dosemeli-cerceve` and the highest `baza-kapitone`;*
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
- **Bundles:** `addBundle` is untouched (no pick, no layering). Sets rely on disjoint frozen offsets (§4.3). *Rev 9: `addBundle`'s own code stays untouched, but its y comes from `supportGuestDetailed`, which gains the drape sink (§5a.2); the six sets are tested again (§5a.9 test 11).*
- **Hosts:** bedding is accepted only through a host's soft-host list. A `carriesItems` host such as a desk refuses a duvet.
- **Category spots** (orientation contract, §4): duvet and bedspread foot-aligned, pillow in the head zone, throw at the foot. *Rev 9: foot-aligned means the support footprint's foot edge at `bbox.zmax`; the drape rule, its call sites and its tests are §5a.*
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

### 5a Drape rule in the engine and the editor (rev 9, decision D3)
**The rule in one sentence.** A bedding guest that declares a drape may exceed its host's top footprint **downward and outward only by its declared drape**. The engine treats the guest's **support footprint** (bbox minus the drape) as its footprint everywhere, and rests the guest `down` below the seat plane. The drape itself is never counted against the host, the walls, the neighbours or sibling guests.

Code references are file:line on `origin/main` (534f7591) unless marked **66-D** (branch `feature/editor-bedding-fit`, 2dafc26e, not on main).

**5a.1 Where the drape is declared (D3). No migration.**
- A new pure module `packages/scene-engine/src/drape.ts`, exported from the package index:
  - `DRAPE_BY_CATEGORY`: `yorgan-nevresim` → `{side 0.055, foot 0.055, down 0.30}`, `yatak-ortusu` → `{side 0.035, foot 0.035, down 0.42}` (§4.2a.2). All other categories, throws and pillows included, have no entry.
  - `drapeOf(dims)`: the entry of `dims.categorySlug`, **only if the model really has the drop**: `dims.height ≥ down + 0.005`, `dims.depth ≥ foot + 0.5` and `dims.width ≥ 2 × side + 0.5`. Otherwise `null`. A flat or tucked product in the same category (a vendor model, the rev 8 prototype) therefore behaves exactly as today.
  - `supportDimsOf(dims)`: `{width: width − 2 × side, depth: depth − foot, cz: −foot / 2}` in the guest-local frame (+Z = the foot). Without a drape: the dims and `cz` 0.
  - `drapeDownOf(dims)`: `down`, or 0.
- **Why a category table.** The duvet and the bedspread are separate leaves, so the leaf identifies the drape. This adds no field to `ProductDims`, `productDimsOf` (`productDims.ts:73`), the API, the DTOs or Prisma.
- **Alternative kept for later (not v1): per-asset metadata.** Needed only when vendors upload their own bedding with other drops. It would be additive nullable columns on `Asset3D` (`drape_side`, `drape_foot`, `drape_down`, a DB CHECK `0 ≤ x ≤ 0.6`) with a DTO and an importer write, like `recessDepth` (`schema.prisma:1209`). `productDimsOf` would then fill `dims.drape` and `drapeOf` would prefer it. **No engine call site changes then.** That would be a migration; v1 needs none.
- Importer and generator: the receipt and `recordCheck` assert that the GLB's drape equals the table (§4.2a.9); the drift tripwire keeps the two copies equal.

**5a.2 Base height.** `surfaceGuestBase(topY, depth = 0)` (`surfacePlacement.ts:11`) is generalised by `surfaceGuestBaseOf(topY, guestDims)` = `topY − (recess depth for a recess guest, else drapeDownOf(guestDims))`. Recess and drape are mutually exclusive (a bedding guest is never a recess guest). Every place that sets a guest's y from `topY` uses it:
- `surfacePlacement.ts:95` (`surfaceSpot`);
- `layout/candidates.ts:461` (the AI layout solver sets `y = support.topY` directly; it must also subtract `down`);
- `ceilingCheck.ts:64`;
- web `editor.store.ts:2607` (`supportGuestDetailed`, which `addBundle` and every guest path use) and `:3528` (drag preview); `guests.ts:151`;
- **66-D**: `bedding.ts:67` (`beddingSpot`), `beddingLayers.ts:30` and `:61` (`layeredBase` seat), and through them `beddingFit.ts:126`, `editor.store.ts:2294` and `:3161`, `guests.ts:157`; `candidates.ts:439`.
- The origin rule is unchanged (bottom-centre): the model's min y is the hem, the engine places that hem at `seat − down`, so the rest plane (y = `down` in the GLB) lands on the seat plane.

**5a.3 Support footprint and validation.**
- `footprintOf(item, dims, polygon)` (`validation.ts:455`) returns the **support footprint** for a drape guest: width and depth from `supportDimsOf`, centre shifted by `cz` along the guest's local +Z, rotated by the item's rotation (`dx = cz·sin θ`, `dz = cz·cos θ`, the convention of `footprintCorners`). It is the same single function that validation (`placedEntryOf`, `validation.ts:914`), `itemSurfaceSupport` (`surfacePlacement.ts:15`), `clampSurfaceGuest` and 66-D's `beddingLayerItemOf` already call, so they all see the top cover without further changes. A new `outerFootprintOf` returns the full bbox for the renderer, the 2D plan, the selection box and snapping.
- **Seat range** (`validation.ts:1172-1186`): the stored y is compared as the **rest plane** `y + down` against the seat range and against `support.topY`. Testing the stored y directly would leave the lowest B1 bed 7 mm above the 5 % lower bound and fail any host whose bound is above `seat − down` (for example a 1.0 m ABO bed with seat 0.45 and the bedspread: y = 0.03 < 0.05, although the bedspread fits).
- `clampSurfaceGuest` (`surfacePlacement.ts:115-146`) clamps with the off-centre support rectangle (today it assumes a centred one). A test proves the clamped rectangle stays within host + 2 cm on both axes.

**5a.4 How collisions and clearance treat the drape**

| Against | Treatment | Why |
|---|---|---|
| Its own host (`surfaceSupport` overhang ≤ 0.02 a side, `surfaceSupport.ts:4,126-133`) | **Ignored**: the check runs on the support footprint | the skirt hangs outside by design |
| Room boundary (`ROOM_BOUNDARY`, `validation.ts:663`) and clearance to walls (`validation.ts:1377`) | **Ignored**: they use the support footprint | a bed flush to a wall must stay valid; a BLOCK would make the design unsaveable |
| Neighbours, walkway, nightstands | **Ignored**: floor pairs, the walkway and the neighbour list are FLOOR-only already (`validation.ts:1289`, `:1378-1398`); a guest never enters them | cloth presses against furniture |
| Sibling guests (`surface-guests` overlap, `validation.ts:1257`) | support footprints; the 66-D layer exemption stays as it is | pillow and throw lie on top of the cover |
| Floor and ceiling (`VERTICAL_BOUNDARY`) | **Counted**: y is the hem, height the full bbox | a skirt below the floor is a real error |
| The host bed's own bbox | unchanged: the bed keeps its bbox for clearance; bedding never enlarges it | the guest is not a floor item |

- **Visual limit (documented, not fixed):** against a wall or a nightstand the skirt (1.5 to 5 cm) visually clips into the neighbour. The 2D plan draws the support footprint unless the editor window chooses `outerFootprintOf`.

**5a.5 Vertical admission.** A member fits only if `seat − down ≥ host bottom + 0.02` (`DRAPE_FLOOR_CLEARANCE`). `softSeatSupport` (`softHost.ts:57-67`) and `itemSurfaceSupport` return `{supported: false, reason: 'drape-floor'}` otherwise (a new member of the reason union at `surfaceSupport.ts:13`), and validation blocks it with the same reason string. B1 beds always pass (hem ≥ 0.06). The ABO soft-host seat planes run about 0.27 to 0.585 m, so the 0.42 m bedspread is refused on every host with a seat below 0.44 m, and the 0.30 m duvet below 0.32 m; those hosts get the "no fitting member" notice (new key `editor.bedding.tooLow`, Turkish text from the editor window).

**5a.6 Pick and spots (66-D `bedding.ts`).**
- `beddingSpotLocal` (**66-D** `bedding.ts:36-45`): duvet and bedspread `z = host.depth/2 − guest.depth/2 + foot`, so the **support** foot edge sits at the host bbox `zmax` (the depth contract of §4 is kept). Pillow and throw: unchanged (`foot` = 0).
- `fitsHost` (**66-D** `bedding.ts:74-83`): the guest footprint is `supportDimsOf(member)` centred at `spot.x`, `spot.z + cz`, plus the vertical admission of §5a.5. `pickFittingMember` (`:93-116`) keeps its algorithm; `area(m)` and the width tie-break use the support dims. **It still picks by mattress width**: the support width is the rev 8 width (§4.2a.8).
- `beddingSpot` (**66-D** `:52-68`): y = `surfaceGuestBaseOf` (§5a.2).

**5a.7 Layer lift (66-D).** `beddingLayerY` (**66-D** `bedding.ts:137-152`) keeps its arithmetic. `beddingLayerItemOf` (`:155-161`) passes `y: item.position.y + down` and `height: dims.height − down`, so `y + height` is the seat plane plus the cover's thickness whether or not the sibling's y is known (`y ?? seatY`). A pillow on a duvet rests at the seat plane plus 5.5 cm, inside the seat range; a throw likewise.

**5a.8 Server and deployment.** The server validates with the same scene-engine through `catalogFor` → `productDimsOf`. No API, DTO or Prisma change. The web editor and the API must deploy the engine change **together** (one release of the shared package): an API without it would block a draped duvet with `footprint`.

**5a.9 Acceptance tests (engine and editor)**
1. `drape.test.ts`: `drapeOf` returns the table entry for a model with the drop and `null` for a flat model, a pillow, a throw and any other category; the table equals `drape-table-v1.json`.
2. `supportDimsOf` and `footprintOf`: the support footprint is offset `−foot/2` along the guest's +Z at rotations 0, 90, 180 and 270 degrees; a non-drape product's footprint is byte-identical to today.
3. Base height: a duvet on a B1 bed is placed at `seat − 0.30` and a bedspread at `seat − 0.42`; a recess guest is unchanged.
4. Validation on all 48 B1 beds × every duvet and bedspread member of the matching width: no `ANCHOR_SURFACE`, `ROOM_BOUNDARY` or `VERTICAL_BOUNDARY`; the same guest saved at `y = seat` is a `base-height` BLOCK; the lowest bed's bedspread (y = 0.06) is accepted.
5. Walls: a bed flush against a wall with the skirt crossing the wall line validates; a support footprint outside the polygon is still a `ROOM_BOUNDARY` BLOCK.
6. Vertical admission: the duvet fits a host with seat 0.40 and is refused with `drape-floor` at 0.30; the bedspread is refused at 0.40 (the synthetic hosts of the fit matrix v2).
7. `pickFittingMember` parity with the generator's `fit_fixture` fixture: **1 250 / 1 250** rows (§4.2a.8), including `expectedWhenCurrentIsSmallest`.
8. `beddingSpotLocal`: the support foot edge is at the host `zmax` for every duvet and bedspread member on its bed, at four host rotations; the pillow spot is unchanged.
9. Layers: a pillow over a duvet rests at `seat + 0.055`, with the duvet's y known and unknown; the stack pillow over throw over duvet still stacks.
10. `clampSurfaceGuest` with the off-centre rectangle stays within host + 2 cm on both axes.
11. Web store: `addBundle` of the six sets (§4.3) places every member, binds every SURFACE member to the bed and raises no `ITEM_OVERLAP` `surface-guests`; `supportGuestDetailed`, drag preview and replace give the same y.
12. Server parity (`designs-bedding.spec.ts` style): a design holding a draped duvet and bedspread validates the same on the server.
13. Existing 66-D, soft-host and recess tests stay green and unchanged (the drape is a no-op without a drape model).

### 5b What the editor window (66-D owner) must agree to
1. **Scope and order.** The drape core (`drape.ts`, `footprintOf`, `surfaceGuestBaseOf`, the seat-range change, the `drape-floor` reason, the generator drift test) is a small, separate PR on `main` that is a no-op without a drape model. 66-D then adapts `bedding.ts` and its store paths (§5a.6, §5a.7) in its own PR. The editor window decides who writes the core; this spec only fixes the rule.
2. **`footprintOf` meaning.** For a drape guest it returns the support footprint, not the bbox. The editor window audits every use of `footprintOf` and of `dims.width / depth` for a guest (2D plan, selection box, drag handles, snapping, hit tests) and moves the drawing ones to `outerFootprintOf`.
3. **Every `surfaceGuestBase(topY)` site** of §5a.2 switches to `surfaceGuestBaseOf`, including the AI layout solver's `y = support.topY` and `addBundle` (which relies on `supportGuestDetailed`).
4. **A new refusal.** The reason `drape-floor` and a notice (`editor.bedding.tooLow`, en and tr) in every path that already shows `editor.bedding.noSize`. The new member of the `SurfaceSupport` reason union (`surfaceSupport.ts:13`) also widens `RecessSupportFailure` (`recessPlacement.ts:88`) and any exhaustive mapping over reasons (the recess notice keys), so the drape core is a no-op at runtime but not at type level; the editor window either updates those mappings or scopes the reason to the soft-seat path. When a bed replacement makes a kept guest's drape not fit, the guest is refused or removed with the notice, as for a width mismatch.
5. **The pick** adds the vertical admission to `fitsHost`, keeps picking by width, and keeps the algorithm, the modes and the tie-breaks.
6. **66-D spec section 5** gets a rev 3: spot formula, `fitsHost`, layer item, the new refusal and the tests of §5a.9.
7. **Documented limits:** the skirt clips into a wall or a nightstand; a duvet rotated 180 degrees hangs its foot drop over the headboard (the drape rotates with the guest, the footprint stays consistent); the 2D plan shows the support footprint; `cocuk-karyolasi` rail beds and ABO beds clip the skirt (§5 v1 limits); lower hosts refuse the bedspread.
8. **The parity run** of `pickFittingMember` against the fixture (1 250 rows) is run by the editor window once `drape.ts` exists, and a vitest loads the fixture.
9. **Frozen numbers.** The drape table v1 (§4.2a.2) is frozen on both sides; changing a number needs both PRs (the drift tripwire).
10. **One release.** The web editor and the API deploy the engine change together. **B2 goes ACTIVE only after 66-D and the drape core are live** (§8).

### 5c Risks
| # | Risk | Mitigation |
|---|---|---|
| 1 | A product in a drape leaf that is not a drape model (vendor upload, rev 8 prototype) | `drapeOf` guard on the model's real height and size; per-asset metadata is the follow-up if vendors ship bedding |
| 2 | The engine table and the generator numbers drift | one JSON mirror, a pytest and a vitest, plus the receipt assertions |
| 3 | Skirt clips into walls and nightstands | documented v1 limit (§5a.4); a later `DRAPE_AGAINST_WALL` warning is possible |
| 4 | Bedspread refused on low hosts (ABO platform beds, seat < 0.44 m) | notice `editor.bedding.tooLow`; owner may ask for a shorter ABO-only variant later |
| 5 | The 7 mm seat-range margin of the lowest B1 bed | the engine tests the rest plane, not y; test 4 of §5a.9 |
| 6 | `footprintOf` meaning change breaks a caller that wants the bbox | the audit in §5b item 2; the new `outerFootprintOf`; no-op for non-drape products |
| 7 | AI layout solver sets y from `topY` directly | `candidates.ts:461` is in the change list; test 3 covers it |
| 8 | Skirt mesh grows triangles and file size | budget 20 000 triangles and 4 MB asserted per asset; mobile budget unaffected |
| 9 | Skirt intersects a B1 frame or post | the all-48-beds frame clearance test (§4.2a.5); flare finished within 0.08 m |
| 10 | Texture stretch on vertical faces | UV continuity test (§4.2a.2) |
| 11 | Rev 8 text and fixtures stale | markers in the text; fit matrix v2; the B2 receipts are regenerated, the rev 8 prototypes are discarded |
| 12 | Drape assets imported before the engine is live | they stay HIDDEN; ACTIVE is gated on 66-D and the drape core (§8) |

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
| 4a | B2 `gen_bedding.py` tucked generator + params + pytest + fit matrix (commits 2940667b, 0c8c8155) | M | **done; geometry superseded by 4b in rev 9.** Pillow, material, receipt and importer-key parts stay |
| 4b | **B2-drape generator** (rev 9): skirt sweep for the duvet and bedspread, top lengths `L − 0.58` / 1.90, folded throws, `drape` params block, `drape-table-v1.json`, receipt keys, tests, **fit matrix v2 (1 250 rows)**, prototype (one duvet on `baza-kapitone` and on `dosemeli-cerceve`, one bedspread, both throws, one pillow) → owner look | M | §4.2a.2-9: outer = support + drape within 1 mm, rest plane, min y 0, frame clearance on all 48 beds, UV continuity, budgets 20 000 / 6 000, drift tripwire (pytest side), pick test on the support footprint, `gen_textile.py`/`gen_common.py` unchanged; owner OK |
| 4e | **Drape core** (engine and editor, §5a, §5b; editor window): `drape.ts`, `footprintOf`, `surfaceGuestBaseOf` and its call sites, seat-range rest plane, `drape-floor`, drift test (vitest side), tests 1-6, 10, 12, 13 of §5a.9 | M | a no-op without a drape model; every test of §5a.9 that does not need 66-D green; the 1 250-row parity run after 4b |
| 4f | **66-D adaptation** (editor window): `beddingSpotLocal`, `fitsHost`, `beddingLayerItemOf`, `beddingSpot`, notices, tests 7-9 and 11 of §5a.9 | S | on 66-D's branch or after its merge; 66-D spec rev 3 |
| 5 | Path B `object` kind b1/b2 (§4.4 items 1-8) on top of CV2-22 W0a overlays | M | catalog-manifest/worker tests; scratch-DB plan/apply/rollback; g1a/g1b/g2a/g3a byte-identical |
| 6 | Server double run + Mac freeze + pins (B1, then B2) | S | 0 sha differences; `verify --freeze` admissible, 0 blockers |
| 7 | B3 `bundle` kind, `bundle-sets-cv224-b3.json`, bundle step, `addBundle` + disjointness tests | S | §4.3 tests; invariants refuse; price = live sum; rollback order enforced |
| 8 | Live (owner go each): R-CV224 after W0b; B1; B2 (ACTIVE after 66-D); B3 | — | canaries ACTIVE after glance; leaves visible at ≥ 2 cards |

**Order**
- 0 → (1 ∥ 3) → 4b. *Rev 9: 4b and 4e run in parallel; 4f follows 4e and the 66-D merge.*
- 2 starts after CV2-22 W0a merges and merges after W0b is live. Its branch stacks on the W0b branch: without M2 the fail-closed preflight (missing guest leaf) stops CI chain S1.
- 5 starts after CV2-22 W0a.
- 6 follows 4b and 5; 7 follows 6; 8 comes last. *Rev 9: step 4 now means 4b, and the B2 live step needs 4e and 4f as well (§8).*

**Which of 4b and 4e can ship first (rev 9)**
- **4e (engine) first is always safe.** Without a drape model `drapeOf` is `null`, so every guest, the committed tucked prototypes included, behaves byte-identically; the soft-host, recess and 66-D tests stay green. It can merge and deploy at any time and it unblocks 66-D.
- **4b (generator) first is safe only while the assets stay unreleased.** On an engine without 4e a drape model is wrong twice: its bbox exceeds the host by more than 2 cm a side (`footprint` refusal) and, if placed, it floats `down` above the bed. Frozen receipts and the HIDDEN import are harmless; **ACTIVE must wait for 4e + 4f.** The generator tests are pure (no engine) and never break the engine's CI.
- **The only coupling is data**: the drape table (JSON mirror with a pytest and a vitest tripwire) and the fit matrix fixture. Neither step can merge a change that silently breaks the other, but a table change needs both.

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
| **Rev 9:** the drape core 4e and the 66-D adaptation 4f (§5a, §5b) merged to main and deployed together (web + API) | B2 ACTIVE (duvet and bedspread) |
| 66-A ("Üzerindekiler", replace host check) | user flow; not a gate for import |

## 9. M9 / detector, and out of scope
**M9 / detector**
- No new detector classes. The detector already has `bed` and `cushion`, and the 100-class plan has no bedding.
- `textiles.throw` → `battaniye` comes through CV2-22 §6.2.
- Note for M9 (renoda-m9-23), sent when B1 lands on a branch:
  - a matched `bed` should prefer undressed beds, then offer a SET;
  - bedding is never auto-placed from a scan.

**Out of scope**
- ~~Overhanging drape (round 2)~~: **in v1 since rev 9** (§4.2a, §5a). Still out of scope: cloth simulation, any drape on sofas (throws never drape), per-asset drape metadata (the follow-up of §5a.1), a wall-contact warning for the skirt.
- Stretch (`ITEM_PARAMS`).
- Crib, bunk-bed and 70×140 kids' bedding.
- Sheets as products; duvet inserts without a cover.
- Bundle quantities.
- Re-categorising ABO decorative pillows.
- Changing dressed ABO beds.

## 10. Owner questions
The 2026-11-10 answers are in §0a. The exact prices come later (Q5). **Open after rev 9** (each has a default that this spec already uses):
1. **Drops.** Duvet 0.30 m, bedspread 0.42 m (hem 6-10 cm above the floor on the B1 beds, 18-22 cm for the duvet). OK, or different? No B1 bed admits a drop above 0.46 m (seat 0.48 minus the 2 cm floor clearance, §4.2a.4); a longer drop would need a different clearance rule.
2. **Duvet length.** 1.32 m on the 190 beds and 1.42 m on the 200 beds (`L − 0.58`), instead of one fixed 1.32 m. OK?
3. **Low hosts.** On a host whose seat is below 0.44 m (some ABO platform beds) the bedspread is refused with a notice. Accept, or ask for a shorter variant later?
4. **Walls and nightstands.** The skirt is ignored by the collision rules and clips visually into a wall or nightstand (1.5-5 cm). Accept for v1, or add a warning?
5. **Sets.** Keep "no throw in a set" (Architect 6) now that a folded throw lies on the duvet by the layer rule?
6. **Storage.** The drape numbers live in a scene-engine table (no migration). Choose the per-asset metadata (a migration, like `recessDepth`) only if vendors will upload their own bedding.
7. **Order with the editor window.** Does the drape core 4e land on main before 66-D merges, or inside the 66-D PR? (§5b item 1)
8. **Listing size.** `Product.width/depth/height` of a draped duvet: the outer bbox (customer card shows 1.735 × 1.475 × 0.355 m for the 160) or the support size (1.625 × 1.42)? This spec does not decide it: the engine reads the GLB bounds, so only the card text is affected. Default: the outer bbox, as every other product.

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
| Owner (rev 9, 2026-11-14) | After the B2 prototype renders: duvet and bedspread drape over the sides and foot (duvet 0.30 m, bedspread 0.42 m), duvet covers most of the bed (`L − 0.58`), throws are folded stacks. Engine: declared drape allowance in a scene-engine category table, support footprint as the guest footprint, sink by `down`, drape ignored against host, walls, neighbours and siblings, counted vertically; pick still by width on support dims; no migration; fit matrix v2 (1 250 rows); supersedes Q4 and the tucked text; step split 4b / 4e / 4f. **Pending review:** architect (engine rule, §5a) and web/editor (§5b agreements) | §0a, §4.2a, §4.3, §4.4.4, §4.5, §5, §5a, §5b, §5c, §7, §8, §9, §10 |
