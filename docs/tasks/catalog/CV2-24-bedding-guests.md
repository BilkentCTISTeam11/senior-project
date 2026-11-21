# CV2-24 — Bedding as separate guest products on beds (66-B soft-host rules, 66-C assets and sets)

Status: SPEC rev 15.1 (2026-11-16: fitted-sheet implementation numbers, steps 4i0/4i; text below) on rev 15 — FINAL, pending implementation (2026-11-15; owner answers Q12-Q17 recorded as D17-D20). **Rev 15 applies the architect review of rev 14 (`CV2-24-architect-review-rev14.md`, F1-F23) and the owner answers to Q12/Q14 (§4.2b).** Rev 14 replaces the drape geometry of rev 9-13 (§4.2a.1, .3, .8 geometry rows, .9, .10) with the owner-accepted rev 16b design of `CV2-24-cloth-drape-plan.md`: a cloth-simulated SLAB duvet, a separate FITTED SHEET (çarşaf) asset, and frozen 4.2.3 cloth meshes (new §4.2b).** Rev 7 replaced the orientation tolerances with the depth contract shared with 66-D (§4). Rev 8 makes the bed depth minimum explicit and records the 66-D size-choice and bed-replace behaviours (§5).
- **Rev 15.1 (2026-11-16, steps 4i0 + 4i implemented; orchestrator decisions):**
  - **Fitted-sheet gate (4.2b.5):** "sink only below the mattress-bottom plane" is replaced by a documented tolerance: above that plane the sheet skin may intrude by at most its own
    0.007 m into a frame box the mattress itself already touches. Measured: 6 mm into every headboard (baza-kapitone `headboard`, ahsap-karyola `boards`, dosemeli-cerceve `headboard`), 3 mm into the
    metal bed's `foot_post` (post-to-mattress gap 4 mm); the receipts keep the literal per-style numbers.
  - **Fitted-sheet extent:** the hem reaches -0.233 below the mattress top (2 mm above the bottom of the 0.235 mattress): bounds height 0.240, `down` 0.233. The prototype's 4 mm shorter extent is corrected.
    Sink below the mattress-bottom plane (allowed): 0 on the 0.235 mattress, 3.05 mm on the 0.230 wood base, 1.45 mm on the 0.230 metal base, 7.85 mm on the 0.225 mattress.
  - **Look and UV:** the sheet uses the duvet's smooth-cotton look (a stripe colourway keeps its stripes); UVs are unwrapped (sides by arc length, caps planar), 1 UV unit = tile metres.
  - **Leaf:** `carsaf` is created HIDDEN (flipped ACTIVE at the 4k release, owner go); one combined frozen file + one migration (`20261119120000_catalog_carsaf_leaf`) instead of a new soft-host file version.
    `slotKind` data (no DB column), see D22: yastik / kirlent pillow, carsaf sheet, yorgan-nevresim / yatak-ortusu top, battaniye throw.
  - **Prices:** `seed-import-defaults-carsaf-b2.json` holds PLACEHOLDER prices (500-1250), real prices are set at the freeze.
  - **Steps:** 4j gains the carsaf roles / canonical-leaf / public-gate overlay (required); a new release step R-CV224 pins {v2, carsaf}.
- **Rev 15 (2026-11-15, architect review of rev 14, verdict "not ready for 4g-4j as written"; owner answers Q12 and Q14):**
  - **Owner answers 2026-11-15 recorded as D17-D20; questions 12-17 closed; status FINAL pending implementation.**
  - **Data model:**
    - a per-`drape_version` rules table in `drape-v1.json` v4, mirrored as an engine constant with a parity test; an unknown version fails closed (F1);
    - no `drape_head_offset` column: a version-keyed head-offset constant, and the depth undersize check uses `supportL + headOffset` (F8);
    - **no migration in 4j**.
  - **Fitted sheet:**
    - it carries `down` with `side = foot = 0` and a per-leaf support margin (F9);
    - 6 models per colourway built to the 0.235 mattress, no `soft_host_mattress_h` (F10, F16). **This changes the owner's Q13 pick of 18; reversible.**
  - **Freeze contract:**
    - the 12 server receipts are committed under `docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3/` (F7);
    - the manifest records input-envelope and params hashes and per-function sim hashes; the frozen format is byte-canonical; the re-bake check is a
      manual release gate, CI guards the frozen bytes; meshes live in the repo without LFS (F11-F14, Q14);
    - only the **6 duvet meshes** are frozen in 4g; the bedspread is rebuilt as a thin slab later (F15, Q12).
  - **New steps:** 4i0 (CV2-22 leaf + soft-host rule for the fitted sheet) and the set-arrangement re-fit (F17, F18).
  - **Minor fixes and defaults:** side/foot measured from the support edge; 0.55 vs the 0.50 reference; centring gate 0.005; the sheet as a non-lifting
    7 mm skin; slot mechanism; the set as a bundle of existing members (F2-F6, F19-F23).
  - **Repo-only steps marked:** 4g-4j and 4l have no live effect.
- **Rev 14 (2026-11-15, owner accepted the rev 16b prototype on 2026-11-14; 4.2.3 server validation 2026-11-15): slab duvet + fitted sheet + frozen cloth meshes.** The owner rejected every skirt version ("olmamış") and, from three IKEA Kreativ screenshots, asked for a thick duvet slab with a short drop that leaves the frame visible; covering the mattress side moves to a new fitted-sheet asset. The drape is now a Blender cloth simulation (`tools/catalog-cv216/blender/cloth_drape/gen_cloth_drape.py`) run ONCE on the pinned `renoda/blender:4.2.3` image; the 12 settled meshes are frozen by sha256 and the generator becomes a deterministic step from them (§4.2b). New and changed contract numbers, the support rule (the duvet starts 0.55 m after the mattress head end), the bundle slots, flags and the implementation steps are in §4.2b, §7 (steps 4g-4l) and §10. The bedspread keeps a single-sheet simulation on the bed and is **pending the owner's look approval** (§4.2b.3).
- **Rev 13 (2026-11-14, owner feedback on the rev 12 prototype + `CV2-24-drape-research.md`): fuller skirt, the top stays close.** The owner confirmed the idealised drop (D9, owner-approved 2026-11-14: duvet 0.30 m, bedspread 0.38 m) and said the cover sticks too close to the base and the mattress so the shapes underneath show; the duvet must stay close on TOP (essential) but needs natural fullness at the sides and foot. Rev 13 (§4.2a.10): **reach 0.055 → 0.075 (duvet) and 0.035 → 0.055 (bedspread)**, panel 0.03 → 0.02 (duvet), a **belly-and-return skirt profile** (rounded shoulder, belly peak = the reach at 45 % of the drop, hem swinging back 1.5 / 1.2 cm, level hem at y = 0 and the drop exactly as approved), **low-frequency fold lobes** below the belly and a **gathered foot corner** (one-sided inward). The top cover, rim, support footprint (W + 0.025 × L + 0.008), thickness, drops, folded models are unchanged; the outer bbox grows by 4 cm in width and 2 cm in length per leaf (outer w = Wm + 0.025 + 2 reach: duvet Wm + 0.175, bedspread Wm + 0.135; outer l = Lm + 0.008 + reach); `drape-v1.json` **version 3** (same shape). The skirt is never closer to a B1 frame than the rev 12 skirt (tested). No schema, CHECK, engine or 66-D code change (§4.2a.10).
- **Rev 12 (2026-11-14, owner feedback on the real 4.2.3 prototype renders): the drape is IDEALISED and UNIFORM.** The owner said the duvet and bedspread show the mattress sponge and that the hem must hang the same all around. The two requirements cannot be met with drops derived from the real retail size (the 160 duvet 200×220 would hang 0.16 m, less than the 0.225-0.235 m mattress side; the foot and the sides differ), so **the 3D model no longer derives its drop from the real size** (§4.2a.9): one pinned drop per leaf, **duvet 0.30 m, bedspread 0.38 m**, on the sides AND the foot, a perfectly level hem. The real size stays in the product name, label, description and receipt (`realSize`, informational `realDrop`); the 12 sizes stay separate sellable products; the folded models keep `Wp/2 × Lp/4`. The 0.36 King-duvet exception is gone. `drape-v1.json` becomes **version 2** (same shape, plus `dropModel: "uniform"`); no schema or CHECK change for 4c. **Owner question 11 (new, §10): is an idealised drop acceptable although a real 200×220 duvet would not hang that far?** §4.2a.3, the synthetic-host expectations of §4.2a.5 and the hem line of §4.2a.8 are marked superseded.
- **Rev 11 (2026-11-14): the architect re-review of rev 10 (`CV2-24-architect-review-rev10.md`, APPROVE WITH CHANGES, findings R10-F1 to R10-F12) is applied.** Steps 4b and 4c may start; 4e needed F1-F4. What changed: the fold and the draped duvet need **scene capabilities** (`bedding-fold-v1`, `bedding-drape-v1`; §5a.1b); the state resolution now includes the footprint and an **undersize bound**, and the folded model does **not** fit every bed: the owner's "too-large size shown folded" holds only where the folded model fits, and is **refused with `fold-fit` for a 200×220 or 220×240 duvet on the 90 bed and a 220×240 on the 100 bed** unless the owner allows a rotated fold (§4.2a.6, §5a.5, §10); `drape` is accepted only if it matches the bounds in use (§5a.1); the importer, worker and mirror touchpoints (§7 step 4c), the migration rollback file and CHECKs (§5a.1), the guard test for `y = support.topY` (§5a.2), a derived skirt position (§5a.5), the fold semantics (§5a.3), the notice keys (§5a.5) and the text fixes are in. **Flat (tucked) bedding is not shipped**: the owner decided on 2026-11-14 to wait for the draping version (§4.6).
- **Rev 10 (2026-11-14): the architect review of rev 9 (`CV2-24-architect-review-rev9.md`, verdict REVISE, findings F1-F12) is applied, and the owner's answers are built in.** Duvets and bedspreads are **sellable products in real standard Turkish retail sizes** (§4.2a.2), the drape is **derived from the real size against the reference bed** (§4.2a.3), a duvet or bedspread that would touch the floor on a low host is **shown folded** (§4.2a.6), the drape is **per-asset metadata** with one additive migration (§5a.1), and the engine uses an explicit `supportFootprintOf` (§5a.3). §4.2a and §5a-§5c of rev 9 are replaced; the rev 9 text of §4.2 markers points to them.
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
| D24 (step 4m-b, 2026-11-21, OPEN) | **Bedspread generator integration as built:** the bedspread is generated from the six frozen 4.2.3 slabs by default (`--legacy-skirt-bedspread` keeps the rev-13 skirt); `drape-v1.json` v4 gets the `yatak-ortusu` rules row (head offset 0.55, margin 0.025 / 0.008, side / foot <= 0.35, height above rest 0.02-0.06, consistency tolerance stays 0.005) and 24 assets; fixtures, SIZE-family e2e fixture and the importer mirror follow. **Deviation (needs an owner / architect decision): the 4.2.3 bake centres only three widths inside D23's 0.010 (120: 0.0007, 160: 0.0026, 180: 0.0099); 90, 100 and 140 settle 0.0119 / 0.0115 / 0.0291 m off-centre in x. The generator gate is an interim 0.030 (`frozen_duvet.BEDSPREAD_GATES`), the specified 0.010 is `BEDSPREAD_OFF_CENTRE_SPEC_M`** | §4.2b.3, §4.2b.7, step 4m-b |
| D23 (step 4m, 2026-11-21) | **Bedspread slab as built (Mac 5.2.2 prototype; the 4.2.3 bake is pending):** the duvet's plateau method with a 1.2 cm rounded shell, plateau 8 cm past the widest frame face (sides and foot), loft 0.024, hang to a side / foot hem 0.18-0.20 m below the mattress top (corner tips ~0.29-0.30 = `down`), no turn-down, **head offset 0.55** (the pillows end at 0.54), mapped foot corners r 0.12, mirror-symmetric seeding, simulated against the fitted-sheet envelope (gates inflate the mattress by the 7 mm skin), pike / kapitone pattern kept with relief × 0.3. Gates as the duvet's except the centring tolerance **0.010 m** (architect F4; measured ≤ 9.3 mm) and the height above the rest plane band **0.02-0.06** (measured 0.040) | §4.2b.3, step 4m |
| D22 (rev 15.1, orchestrator / editor window 2026-11-16) | **Slot kinds:** pillow = yastik, kirlent; sheet = carsaf; top = yorgan-nevresim AND yatak-ortusu (full-bed covers, at most one, mutually exclusive); throw = battaniye (layer 1, not exclusive with top, may lie over a duvet or a bare sheet, several allowed). Corrects the earlier "duvet OR blanket" wording and the frozen `slotKinds` of `catalog-cv224-carsaf-v1.json` | §4.2b.6, 4i0 |
| D21 (rev 15.1, orchestrator 2026-11-16) | **Fitted-sheet numbers:** intrusion tolerance 0.007 m (skin) into frame boxes the mattress touches replaces "sink only below the plane"; hem at -0.233 (bounds 0.240, `down` 0.233); smooth-cotton look, unwrapped UVs; leaf HIDDEN until 4k; combined migration; placeholder prices | §4.2b.5, 4i0, 4i |
| D20 (rev 15, owner 2026-11-15) | **Fitted-sheet leaf `carsaf`** (title "Çarşaf"), with **all 8 duvet colourways** (ranforce beyaz / gri / bej / toz-pembe, saten ekru / antrasit, çizgili lacivert-beyaz, keten haki): every duvet colourway then has a matched "nevresim takımı"; 6 widths × 8 = 48 sheet assets | §4.2b.5, 4i0 |
| D19 (rev 15, owner 2026-11-15) | **Bedspread = thin slab:** side drop 0.15-0.25 m below the mattress top, **no turn-down**, head end **not** under the pillows (it starts after the pillow zone, head offset 0.55 like the duvet) | §4.2b.3, step 4m |
| D18 (rev 15, owner 2026-11-15) | **"Nevresim takımı"** = bundle of existing members with a matched colourway, price = sum, **no set discount**, width resolved at placement, swapping a slot removes that member from the set, 2 pillowcases for widths ≥ 140 and 1 for ≤ 120 | §4.2b.6, step 4l |
| D17 (rev 15, owner 2026-11-15) | **6 fitted sheets per colourway** (one per width, built to the 0.235 mattress, top-aligned), not 18; bedspread rebuilt as a thin slab (Q12); frozen meshes in the repo with a hash manifest (Q14) | §4.2b.2, §4.2b.5 |
| D16 (rev 14) | **Flags and visibility unchanged:** `bedding-fold-v1` / `bedding-drape-v1` behind `BEDDING_DRAPE_ENABLED`; every B2 product stays **HIDDEN** until the engine step and the capability-aware web are live. The engine/editor work is **unowned** (ClickUp z8tj1j079v) | §5a.1b, §4.2b.8 |
| D15 (rev 14, owner; rev 15 defaults) | **Swappable bundle slots on a bed:** pillows; nevresim / fitted sheet; top layer = duvet OR bedspread (exclusive; superseded by D22 for the blanket), each swappable on its own (`slotKind` on the leaf rule). **The baza is not a slot.** "Nevresim takımı" = proposed as a **bundle of existing members with a matched colourway** (price = sum, width resolved at placement, a swapped slot leaves the set); new ids only for new goods (flanged pillowcases) | §4.2b.6 |
| D14 (rev 14, rev 15) | **Support rule:** the duvet starts **0.55 m after the mattress head end** (support l = L + 0.008 − 0.55; owner-accepted value, Kreativ reference 0.50 ± 0.05); the turn-down band sits at its head edge; the pillows lie on the fitted sheet. Head offset = a **version-keyed constant** (no column); depth undersize uses `supportL + headOffset`; centring gate ≤ 0.005 per asset | §4.2b.4 |
| D13 (rev 14, rev 15) | **Bake once, freeze in the repo, generate from the frozen meshes:** simulated on `renoda/blender:4.2.3` (archive sha256 `3a64efd1…`, image digest `sha256:8d97f648…`); evidence = the 12 committed server receipts (`docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3/`, all gates true, byte-identical in-process); 4g freezes the **6 duvet** meshes (byte-canonical, repo, no LFS) with a manifest of mesh, envelope, params and sim-source hashes; GLB bytes deterministic only on the image; re-bake = manual release gate | §4.2b.2 |
| D12 (rev 14, owner; rev 15 architect) | **Fitted sheet (çarşaf) asset** covering the mattress top and sides; the duvet no longer covers the mattress side (coverage gate dropped). Rev 15: **one model per width (6 per colourway) built to the 0.235 mattress, top-aligned**, a `down`-carrying drape-v4 guest with side = foot = 0 (changes the owner's Q13 pick of 18 per colourway; reversible) | §4.2b.5 |
| D11 (rev 14, owner-accepted rev 16b) | **Slab duvet:** cloth-simulated thick slab on the mattress top, short drop (side hem at about mattress-top level, foot corners ~9.5 cm lower), edge 9-10 cm outside the frame face, 6 cm rounded shell, crown, turn-down band, smooth cotton look. Supersedes D9 / D10 for the duvet | §4.2b.1 |
| D10 (rev 13) | **Fuller skirt on a larger reach**: reach 0.075 / 0.055, belly-and-return profile, fold lobes, gathered corner; top cover and rim unchanged; `drape-v1.json` version 3 | §4.2a.10 |
| D9 (rev 12, **owner-approved 2026-11-14**) | **Uniform idealised drop** (supersedes the derivation of D1/D2/§4.2a.3): `down` = 0.30 (duvet) / 0.38 (bedspread) on sides and foot, level hem, covers the mattress side (mattress 0.225-0.235 m, hem ≥ 5 cm below it); real size = name only; drape-v1.json version 2 | §4.2a.9 |
| D1 (rev 9, refined in rev 10) | **Duvet and bedspread drape** over both sides and the foot (not the head). The owner accepted the drops 0.30 m and 0.42 m on 2026-11-14 as maxima; rev 10 derives the drop per real size. **Owner-visible truth:** duvet drops stay ≤ 0.30 m **except the single named 220×240 King duvet on the 180 bed at 0.36 m** (open owner question, built as frozen); bedspread drops are ≤ 0.38 m (< 0.42); the generator enforces the envelope 0.05 ≤ Ds, Df, down ≤ 0.40 and refuses any other duvet above 0.30 (§4.2a.3) | §4.2a |
| D2 (rev 10) | **Real retail sizes.** One distinct standard Turkish size per B1 bed: duvet 155×215, 160×220, 180×220, 195×215, 200×220, 220×240; bedspread 150×200, 160×240, 180×240, 200×230, 200×240, 220×240. The product size is real; the 3D drape is derived from it against the **reference mattress**; the top cover spans the mattress, head end to foot (`Lm + 0.008`), pillows lie on it | §4.2a.2, §4.2a.3 |
| D3 (rev 10) | **Sizes stay separate products in a SIZE family** (a `ProductVariant` has no model or dimensions). Listing size = the outer bbox; the real size is in the name, label and description | §4.2a.4 |
| D4 (rev 9) | **The size pick still picks by the reference mattress width**, comparing the support footprint (W + 0.025); fit matrix v2 | §4.2a.5, §5a.7 |
| D5 (rev 10, honest in rev 11) | **Folded state** instead of refusing on a low host or for an oversized size: a second GLB per duvet or bedspread, stored on the same `Asset3D` row, selected by an optional per-item `fold` flag (a scene capability, `bedding-fold-v1`); automatic at placement, user toggle. **The folded model fits only where its footprint `Wp/2 × Lp/4` fits the host**, so a refusal (`fold-fit`) remains where it does not, e.g. the 200×220 and 220×240 duvets on the 90 bed (§4.2a.6) | §4.2a.6, §5a.5 |
| D6 (rev 9) | **Throws are folded stacks** (3 layers large, 4 layers small), same footprint as before; they rest on top and never drape. No throw in a set (Q5 kept) | §4.2a.7 |
| D8 (rev 11) | **No flat bedding ships.** The rev 8 tucked B2 is never released; B2 goes live only as the draping version (owner, 2026-11-14) | §4.6 |
| D7 (rev 10) | **Engine rule:** per-asset drape metadata (additive migration `20261114120000_catalog_asset_drape`), `supportFootprintOf` (`footprintOf` unchanged), rest plane equals seat plane, the drape ignored against host, walls, openings, structures, neighbours and siblings and counted vertically, rotation locked to the host, layer-aware reload. Clipping accepted for v1 with no warning (owner) | §5a |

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
  - duvet and bedspread foot edge at `bbox.zmax`. *Rev 9/10: this is the foot edge of the **top cover** (the support footprint, §4.2a). The skirt hangs beyond it, and the rest plane is `down` below the product's y, see §5a. The head edge is at the mattress head end `z0`; **pillows lie on the cover** (layer lift), so the duvet no longer stops below the pillow zone;*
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
  - Visible height 22-25 cm, top at 0.48-0.52 m in the B1 params (the receipt band is 0.48-0.55 m; the "lowest 0.48, highest 0.52" numbers of §4.2a come from the params).
  - **Nothing on top.**
- **Receipt assertions** (pytest and the import `recordCheck`, §4.5):
  - the receipt records `mattress {w, l, topY, x0, x1, z0, z1}` (z0 = head end, z1 = foot end, bed-local);
  - `|mattress.topY − 0.45 × H| ≤ 0.01` and `0.6 ≤ H ≤ 1.3`, so H is derived from the mattress top. Example: top 0.52 → H 1.156;
  - **mattress W ≤ bed bbox width ≤ mattress W + 0.06** (headboard included), so 66-D's pick by host width selects the matching member (§4.2);
  - mattress centred in X (|x0 + x1| ≤ 0.005);
  - **depth contract** (§4): footboard `bbox.zmax − z1 ≤ 0.01`; headboard depth `hb = z0 − bbox.zmin` in [0.04, 0.08], with the headboard at −Z;
  - **bbox depth ≥ mattress L + 0.04** (≥ 1.94 for 190 beds, ≥ 2.04 for 200 beds), so the pillow–duvet gap = depth − (0.10 + 0.50 + 1.32) = **depth − 1.92 ≥ 0.02**. *Superseded in rev 9 and 10: the duvet cover now runs from `z0` to `zmax` (§4.2a.3) and the pillows lie on it, so there is no pillow–duvet gap; the depth minimum still guarantees the pillow zone and the foot geometry;*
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
  - *Superseded in rev 9 and 10 (§4.2a.3: the cover is `Lm + 0.008`, 1.908 m on 190 beds, 2.008 m on 200 beds).* **Cover length is fixed at 1.32 m for every member** (pinned in params, asserted per receipt within 1.30-1.35). This leaves room for the pillow zone at the
    head. On a 190 bed: pillow head edge 2-6 cm inside the mattress (`bbox.zmin + 0.10`, hb 4-8 cm), 0.50 pillows, then the duvet (foot edge at `bbox.zmax`, ≤ 1 cm past z1). The gap between them is `depth − 1.92`: ≥ 2 cm, because bbox depth ≥ L + 0.04 (§4.1). On a 200 bed it is 10 cm more.
- **Bedspread** (`yatak-ortusu`).
  - Thickness ≤ 1.2 cm, a full cover of the top with a rolled edge.
  - **Length fixed at 1.90 m for every member** (foot-aligned). *Rev 10: the top cover is `Lm + 0.008` (§4.2a.3); the skirt adds the foot drop.*
  - On a 200 bed, 10 cm at the headboard stays bare under the pillows.
- **Pillow** (`yastik`).
  - A squashed superellipsoid with corner pinch and a seam.
  - It lies flat: **0.70 across (X), 0.50 along (Z)**, 12-14 cm high.
- **Throw** (`battaniye`): a folded slab with soft fold edges, in two members (below). *Superseded in rev 9: a folded stack of layers (§4.2a.7).*
- **Footprint assertions** (receipt and `recordCheck`). *Superseded in rev 9 for the duvet and bedspread by §4.2a.8: the outer width is no longer in [W + 0.02, W + 0.03]; that interval now describes the support footprint, and the GLB bbox equals support + drape:*
  - **duvet and bedspread outer width: W + 0.02 ≤ outer ≤ W + 0.03**, where W is the nominal mattress width (a 1.0-1.5 cm rolled edge a side);
  - length ≤ the pinned length + 0.015;
  - min y = 0 within 1 mm;
  - **GLB bbox = the asserted footprint within 1 mm** (width, length, height measured from the exported GLB). 66-D's pick uses `EditorProduct`s fetched by
    member id, with `geometricSize` taken from the asset bounds, so the GLB bounds must be the receipt footprints.
  - The bed bbox is between W and W + 0.06, and the 2 cm overhang applies a side. So the matching member always fits, and the next-wider member never does:
    W + 0.10 + 0.02 > W + 0.06 + 0.04. *Rev 9/10: the same inequality holds on the support footprint with a larger margin (§4.2a.5: W + 0.125 > W + 0.10).*
  - **Pure pick test** (catalog-manifest, from the frozen receipts): run `pickFittingMember` (or its shared pure reference) over every B1 bed × every B2
    duvet/bedspread family and expect exactly the member of the bed's mattress width.
    - Each fit is checked on **both host axes**, with the `surfaceSupport` footprint rule (width and depth, after placement at the category spot).
    - Pillow and throw families are checked for fit-down (§5 R1).

**Products** (shared colourways across `yastik` and `yorgan-nevresim`; no brand designs):

| Leaf | Looks × colours | SIZE family members | Count |
|---|---|---|---|
| `yorgan-nevresim` (one product = duvet + cover) | ranforce düz: beyaz, gri, bej, toz pembe; pamuk saten: ekru, antrasit; çizgili: lacivert-beyaz; keten-look: haki | one per mattress width **90, 100, 120, 140, 160, 180** (real size 155×215, 160×220, 180×220, 195×215, 200×220, 220×240 since rev 10; default 160) | 8 × 6 = **48** |
| `yatak-ortusu` (pike / kapitone) | waffle pike: beyaz, ekru; kapitone: gri, mavi | one per mattress width **90, 100, 120, 140, 160, 180** (real size 150×200, 160×240, 180×240, 200×230, 200×240, 220×240 since rev 10; default 160) | 4 × 6 = **24** |
| `yastik` | the same 8 colourways | **1 adet** 0.70 × 0.50 (beds 90-120); **2'li** 1.42 × 0.50 (two pillows with a 2 cm gap, beds ≥ 140: 1.42 ≤ 1.40 + 0.04) | 8 × 2 = **16** |
| `battaniye` | örgü (knit): krem, gri, hardal; peluş: antrasit; müslin: bej | **katlı büyük** (130 × 170 folded in three: ~1.30 × 0.57 × 0.04, bed foot and sofa seat); **katlı küçük** (quarter-folded: ~0.65 × 0.45 × 0.05, koltuk and berjer seats) | 5 × 2 = **10** |

*Rev 9/10: the throw heights in this row become 0.06 (large) and 0.08 (small), footprints unchanged (§4.2a.7). Rev 10: every duvet and bedspread also ships a folded model (§4.2a.6); the product count stays 98, the GLB count is 98 + 72.*

Total **98 bedding products**. Every leaf has ≥ 2 families at the first ACTIVE wave (gate): 8, 4, 8 and 5.

- **Member naming.** Each member carries the Turkish sales size and the width, e.g. `Ranforce Nevresim + Yorgan, Gri — Çift kişilik (160×200 yatak)`.
- **Receipt data for the pick.**
  - `nominalMattress.w` (for throws: `nominalSeat.w`).
  - 66-D's `pickFittingMember` reads the member dimensions from the family, not from the receipt name.

**Materials and budgets**
- Opaque fabric with `KHR_materials_sheen`, baked base colour + ORM + normal, tileable numpy synthesis.
- No material name hits `isGlassName`, and there are **0 glass primitives**.
- Triangles: pillow ≤ 4 000, duvet and bedspread ≤ 15 000, throw ≤ 6 000. *Rev 9/10: duvet and bedspread ≤ 20 000, folded models ≤ 6 000 (§4.2a.8).*
- Base colour 1024 (duvet 2048), ORM and normal 1024, file ≤ 4 MB.

**Code isolation**
- **`gen_textile.py` and `gen_common.py` stay byte-identical.** All new code goes into `gen_bed.py` and `gen_bedding.py`.
- If a `gen_common.py` helper is unavoidable, it is additive only. A test then re-runs the G3a curtain check and proves its outputs unchanged.
- B2 room renders build the matching bed through `gen_bed.py`'s builder. B2 receipts therefore record `genBedSha256` and `bedParamsSha256` next to their own
  script and params shas.

#### B2 implementation notes (step 4, `gen_bedding.py`, `params-24b2.json`)
> **Rev 9/10, rev 11:** these notes were written for the tucked generator (commits 2940667b and 0c8c8155). Step 4b (branch `feat/cv2-24-b2-gen-bedding`, rev 11) replaced the *Sales names*, *Footprints*, *Pick reference*, *Room render bed* and *66-D parity* notes with the **Step 4b implementation decisions** at the end of this block; the other notes (asset ids, receipt keys, materials, importer keys, textures, script sha) stand.
Decisions the spec left open:
- **Mattress pad.** Not generated: the §4.2 table lists four leaves only (98 products).
- **Asset ids.** `yorgan-nevresim-<look>-<colour>-<width>` (width 90…180), `yatak-ortusu-<look>-<colour>-<width>`, `yastik-<look>-<colour>-<1adet|2li>`, `battaniye-<look>-<colour>-<buyuk|kucuk>`. Colourways: ranforce beyaz/gri/bej/toz-pembe, saten ekru/antrasit, cizgili lacivert-beyaz, keten haki (shared by duvet and pillow); pike beyaz/ekru, kapitone gri/mavi; orgu krem/gri/hardal, pelus antrasit, muslin bej.
- **Sales names** (receipt `titleTr`): 90 Tek kişilik, 100 Tek kişilik geniş, 120 1,5 kişilik, 140 and 160 Çift kişilik, 180 Çift kişilik geniş; the width × length of the bed in brackets makes every title unique. *Rev 10: the real retail size and the sales classes of §4.2a.2 replace these names (180 becomes King (battal)); the asset id keeps the reference mattress width.*
- **Footprints.** Rolled edge 1.25 cm a side, so outer width = W + 0.025 for duvet and bedspread; the length is exactly the pinned 1.32 / 1.90 (no length overhang). The height-field peak is normalised to the params height, so the GLB height equals the asserted one: duvet 5.5 cm, bedspread 1.0 cm, pillow 13 cm, throws 4 / 5 cm. Pillow extents are normalised to exactly 0.70 × 0.50; the 2'li pair is two seeded meshes in one primitive, 1.42 wide.
- **Receipt nominal data.** Duvet / bedspread `nominalMattress {w, l}`; pillow `nominalMattress.w` = the narrowest bed the member is for (1 adet 0.90, 2'li 1.40); throws `nominalSeat.w` = the footprint width (1.30 / 0.65).
- **Pick reference.** `pick_member`: the widest member whose width and length both fit the host bbox plus 2 cm a side (surfaceSupport footprint rule). Pillows and throws use `fit_down` (§5 R1: keep the chosen member when it fits, else the largest fitting smaller one, never upsize): the big member (2'li, large throw) fits beds ≥ 140 only. Both are local pure references (66-D's `pickFittingMember` is not on main yet); the catalog-manifest pick test on the frozen receipts (step 5) must run the real one.
- **Room render bed.** Built with `gen_bed.build_bed` as `baza-kapitone` / `bej`; duvet and bedspread on the bed of their width, pillow 1 adet on 120×200, 2'li on 160×200, big throw on 160×200, small throw on 120×200, all at the §4 spots.
- **Materials.** One fabric material per leaf (`Duvet`, `Bedspread`, `Pillow`, `Throw`), `doubleSided` true, sheen from the look. Textures are planar top-down UV (x, z) tiles of 0.5-0.6 m; the kapitone tile is 0.6 m with a 0.2 m diamond so the texture seams line up with the geometry diamonds.
- **Script sha.** `scriptSha256` covers `gen_bedding.py`, `gen_common.py` and `gen_textile.py` (numpy helpers are imported unchanged; a test pins both files' sha256); receipts also record `genBedSha256` and `bedParamsSha256`.

- **66-D parity.** *Superseded by fit matrix v2 (§4.2a.5, step 4b decision 9):* the 1 200-row fixture of the tucked generator and its 1200/1200 parity run are discarded; the 1 329-row `fit-matrix-24b2.json` and the separate `explicit-size-matrix-24b2.json` replace them, and the parity run is redone once the engine step exists (§5b item 8).
- **Importer keys.** B1 beds and the B2 bedspread both start with `yatak-` (`yatak-ortusu-*`); the ids are disjoint (tested) but the importer must key on the receipt `leaf` / `style`, never on the id prefix.
- **Textures.** Texture noise is seeded per leaf + colourway (all widths of a colourway share one texture); geometry stays seeded per asset.

**Step 4b implementation decisions (rev 11; the spec left these open, `gen_bedding.py` and `params-24b2.json` as committed on `feat/cv2-24-b2-gen-bedding`).**
1. **Asset ids are unchanged** (98: `yorgan-nevresim-<look>-<colour>-<90..180>` and so on); the id keeps the reference mattress width, the real retail size is in the title and the receipt `realSize`. Titles follow §4.2a.2: `Ranforce Nevresim + Yorgan, Gri, Çift kişilik 200×220 (160×200 yatak için)`; the old per-bed sales names are gone (`widths[].salesTr` removed).
2. **Inputs.** `bedding-sizes-v1.json` holds, per drape leaf, the six real sizes in whole centimetres, the sales names and the edge allowance `c` (0.04 / 0.02); `drape-v1.json` is generated by `gen_bedding.py --params … --write-drape <path>` (pure, no Blender) and is **checked against the table by every generator entry point** (`--check-params`, `generate`, the drift test), so an edit of either file alone is refused. Receipts record `sizesSha256` and `drapeSha256` next to `paramsSha256`. `params-24b2.json` lost `lengthM` and `overhangM`; the rolled edge 0.0125 a side and the foot gap 0.008 are contract constants of the generator, the table of §4.2a.3 (thickness 0.055 / 0.010, reach 0.055 / 0.035, panel 0.03 / 0.012) is pinned in the params validation.
3. **Skirt geometry.** `[top cover, skirt]` are two closed meshes. The top cover is the old height-field slab on the support footprint (support l = Lm + 0.008) with its rim and flat underside on the rest plane. The skirt is a profile swept around the **sharp support rectangle** (down the left side, round the foot, up the right side; **no head skirt**, flat end caps at the head edge): the outer face flares by a smoothstep over `min(0.08, hem − panel/2 − 0.02)` m to the reach, then runs vertical; the panel is a knife edge at the rim and `panel` thick below the flare; the hem is a half circle of radius `panel/2`; the profile has 19 points (4 flare + 2 vertical rows, 5 cap points). The two foot corners are rounded by revolving the profile about the support corner (4 segments), so the outer corner radius is the reach (5.5 / 3.5 cm). **The hem blends from Ds to Df over 0.30 m of path centred on each foot corner**, not inside the tiny corner arc (a blend inside the arc shears the surface and breaks the UV continuity). The seeded **ripple only raises the hem**, and the lowest hem of the longest segment is exactly y = 0 (so min y = 0 and outer h = thickness + `down` hold to the micron; when Ds = Df both segments are long). There is no horizontal ripple, so the outer bbox equals support + reach exactly.
4. **UV.** The cover keeps the planar (x, z) tile mapping. The skirt unrolls the path length (u, corners measured at the panel mid radius) and the profile length (v) in tiles of the look; side and foot panels map 1:1, the thin rows of the foot-corner cones are stretched. The continuity test (§4.2a.8) measures 3D-to-UV area against the cover's median: ≥ 99.1 % of skirt triangles on all 72 members (the hem blend and 4 corner segments were chosen for that margin). The skirt vertices at the knife edge and the end caps are separate vertices at one position (so each keeps its own UV): the cap's hem pentagon is emitted as three explicit triangles (no n-gon is left to Blender's triangulation); the skirt is closed **after welding by position** (`is_watertight(m, weld=True)`), and has no zero-area triangle.
5. **Folded models** (`<assetId>.fold.glb`): eight closed puffy slab layers on the footprint `Wp/2 × Lp/4` (duvet layer 0.03, bedspread 0.008), each layer on the one below and inset by 8 mm (duvet) / 6 mm (bedspread) on the open +z side, so the open edge shows seven ledges; the −z side is the rounded fold; only the top layer carries the look's quilt pattern, the lower layers use a coarse grid. 2.7k-3.7k triangles, same material, textures and sheen as the draped GLB (folded GLBs measured at 0.47-0.92 MB on three samples, limit 2 MB, asserted for all 72). **Throws** use the same stack (3 × 0.02 and 4 × 0.02, 8 mm stagger, fold roll 1 cm on the −z side); the old grooves are gone.
6. **Budgets measured.** Draped duvet / bedspread 10.0k-15.3k triangles (limit 20 000), folded 2.7k-3.7k (limit 6 000), throws ≤ 6 000, pillows unchanged.
7. **Frame clearance** is a pure test on all 48 B1 beds (and the 90/100/… members at ±1 cm of seat error): the smallest distance from any skirt vertex to the mirrored frame boxes is 17.5 mm (duvet) and 15.5 mm (bedspread), 5 mm less on `dosemeli-cerceve` (sideT 0.025), and 5.5 mm for a bedspread at the validated worst sideT 0.03. The frame boxes are a mirror of `gen_bed.build_bed` (pure, in `gen_bedding.py`; `gen_bed.py` is untouched); a Blender test builds the four styles through the real builder and asserts every non-mattress part lies inside the mirrored boxes. Only members whose hem reaches the base (down ≥ ~0.235) can meet the frame at all; the 160 duvet (down 0.16) never does.
8. **Placement and renders.** The engine rule is used for the room renders: y = seat − down, support foot edge at the bed bbox zmax. `room.webp` is the bed of params `bed` (`baza-kapitone` / `bej`, top 0.52, the highest), `room-low.webp` the lowest bed (`bed.lowStyle`, `dosemeli-cerceve` / `adacayi`, top 0.48), `fold.webp` the folded model at the foot zone of a bare synthetic low host (seat 0.279, width Wm + 0.04); `--room-bed style/colour` overrides the first. The receipt `fold` block has exactly `{glb, w, l, h, layers, layerT, sha256}`; the folded bounds, triangle count, bytes and the render beds are in `measured`.
9. **Fit matrix v2 and the references.** `bedding_state`, `pick_match`, `fit_down` are the Python references (`DRAPE_UNDERSIZE_MAX` 0.12, floor clearance 0.02). **Footprint rule:** the width axis may overhang 0.02 per side (2 × 0.02 in total); the **length axis is one-sided, 0.02 at the foot end only** (`support l − host.d ≤ 0.02`), because a foot-flush guest cannot overhang the head end (the first version of the fixture used 2 × 0.02 on both axes; no existing row flipped when this was corrected, and the 200-long members on a 190 bed no longer count as an exact tie but as a 0.04 overhang that is refused). All comparisons are **rounded to a micron**; 66-D parity must round the same way. **Pick rule:** `pick_match` takes the **widest draped-eligible member by support dims** (ties by outer w), which with the undersize bound and the next-wider member never fitting is the member of the host's mattress width; this is the same outcome as \"the draped member of the host's width first\" of §5a.5 on every row of the fixture, but the reference does not look at the width label. If none is draped-eligible it takes the shopper's `current` member folded if it fits, else the member with the largest folded footprint (area, then width) that fits, else none. **Hosts:** `seat` is **authoritative** in every fixture host; `seatSource` says how it was derived (`fraction`: 0.45 × h for hosts with h ≥ 0.6, the B1 beds; `low-model`: 0.9 × h for h < 0.6, where `seatFraction` 0.45 is informational only). Fixture rows carry the host `{id, w, d, h, seat, seatFraction 0.45, seatSource, softHostGuests [leaf]}`, `current`, `expectedPick` and `expectedState`; `fit-matrix-24b2.json` is 1 329 rows (one compact row per line): 48 B1 beds × 25 families, 5 synthetic hosts × 25 (the four low-seat hosts plus a depth-edge host w 1.64 × d 1.978 where support l − d = 0.030 ∈ (0.02, 0.04], so the 160 members are folded, never draped), and 4 rows with a non-matching `current` (branches `draped-wins`, `chosen-folded`, `largest-folded`). The explicit-size table `explicit-size-matrix-24b2.json` is 48 rows on `baza-kapitone` / `gri` (host widths do not depend on the colour; `dosemeli-cerceve` would only widen sideT by 5 mm and changes no outcome). Both are written by `gen_bedding.py --write-fixtures <dir>` and pinned by tests. A 220×240 duvet on the 90 or 100 bed and the 200×220 on the 90 bed (and the bedspread cases of §4.2a.6) are `None` (`fold-fit`) in the explicit table, 7 of 48 rows.
10. **Owner question (new): the 180 duvet exceeds the owner's 0.30 duvet maximum.** The frozen table gives the 220×240 King duvet on the 180×200 bed Df = (2.40 − 2.00) − 0.04 = **0.36**; every other duvet is ≤ 0.285 and every bedspread ≤ 0.38. The generator builds the frozen table (the more specific decision) and a test names this single exceedance. A 220×230 King duvet would give Df 0.26.

### 4.2b Rev 15: slab duvet, fitted sheet and frozen cloth meshes (owner-accepted 2026-11-14; architect review `CV2-24-architect-review-rev14.md` applied; supersedes the drape geometry of §4.2a)

**What stays from §4.2a.** These still apply:
- the real retail sizes and names (§4.2a.2, D2);
- sizes as separate products in a SIZE family (§4.2a.4, D3);
- the pick by reference mattress width (§4.2a.5, D4), with the depth change of §4.2b.4;
- the folded models and their fit table (§4.2a.6, D5), still generated by `gen_bedding.py` from the real size;
- throws and pillows (§4.2a.7);
- the receipt and `recordCheck` framework (§4.2a.8), with the new numbers below.

**Superseded:** the skirt geometry, the pinned or derived drops, the level hem, the coverage rule for the duvet, `drape-v1.json` versions 2-3, and the
consistency formulas of §5a.1 for version 4 (replaced by the rules table of §4.2b.7). This covers §4.2a.1 "skirt" / "rest plane", §4.2a.3, §4.2a.9,
§4.2a.10 and the geometry rows of §4.2a.8.

**Sources:** `docs/tasks/catalog/CV2-24-cloth-drape-plan.md` ("Rev 16b", "Rev 16b on 4.2.3"), and the server receipts in
`docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3/` (12 `*.report.json`, `summary.json`, `README.md`).

**Repo-only steps.** 4g, 4h, 4i, 4j (generator, fixtures, json files) and 4l (spec) are repo-only and have **no live effect**. Nothing is imported live
before the engine step 4k. Products stay HIDDEN (§4.2b.9).

**4.2b.1 Duvet (yorgan-nevresim): the slab**

*Method* (per mattress width; the colourway changes only textures):
- **Sheet and collider.** A quad sheet (grid 0.03 m) is simulated with Blender cloth over an invisible **plateau** collider, never over the bed. The
  plateau is the mattress top + 0.075 m loft. It reaches **0.12 m past the widest B1 frame face on the long sides and 0.10 m past the foot face**, with an
  edge radius of 0.04 m.
- **Edge and corners.** The sheet is only 0.07 m larger than the plateau per edge, so its edge rolls over and droops a few cm. The two foot corners are
  rounded r 0.10 by mapping the corner square onto the quarter disc, so the hem has no stair steps.
- **Pinning and variation.** The inner top is pinned. A seeded small perturbation (8 mm waves, 2 cm corner lift) makes the corners uneven.
- **Post-process:**
  - a 2.5 cm crown;
  - a planar dissolve, then a collapse decimate restricted to the flat top (target 7 000);
  - a **6 cm shell** grown inward with Solidify "complex" mode and a ROUND boundary, thinner (60 %) in the corner folds. The Bevel modifier was rejected
    because it left run-to-run UV noise;
  - a separate **turn-down band** slab (0.28 m long, 0.035 m thick) at the duvet's head edge, in the same GLB and material;
  - a smooth cotton texture (production: a params change of the duvet looks).

*Measured on 4.2.3* (all six widths; `summary.json`). `side` and `foot` are measured **from the support-footprint edge** (W + 0.025, L + 0.008 − 0.55). From
the true mattress edge add 0.0125 on the side and 0.008 at the foot (F2).

| Ref. bed | GLB outer w × l × h (m) | `down` | side / foot (from the support edge) | hem outside the widest frame face, min | off-centre x / z (mm) | triangles | GLB bytes |
|---|---|---|---|---|---|---|---|
| 90 | 1.331 × 1.523 × 0.227 | 0.0967 | 0.203 / 0.162 | 0.0985 | −0.9 / −1.4 | 9 472 | 528 336 |
| 100 | 1.412 × 1.616 × 0.222 | 0.0929 | 0.194 / 0.155 | 0.1078 | −3.5 / −1.2 | 10 262 | 545 716 |
| 120 | 1.620 × 1.624 × 0.224 | 0.0948 | 0.198 / 0.164 | 0.1026 | −0.4 / −1.2 | 10 744 | 556 320 |
| 140 | 1.829 × 1.522 × 0.224 | 0.0945 | 0.202 / 0.162 | 0.0978 | +0.1 / −1.2 | 10 922 | 560 236 |
| 160 | 2.029 × 1.6275 × 0.226 | 0.0966 | 0.202 / 0.167 | 0.0977 | +2.0 / −1.4 | 11 926 | 582 324 |
| 180 | 2.227 × 1.625 × 0.229 | 0.0988 | 0.201 / 0.164 | 0.1013 | +1.1 / −1.3 | 12 340 | 591 432 |

- `down` is the mattress top above the GLB origin; the deepest point is a foot-corner tip. It is **measured per asset**: 0.093-0.099.
- The side hem sits at about mattress-top level.
- Height above the rest plane = outer h − `down`, 0.129-0.130.
- Frame clearance is ≥ 0.110 m on the raw sheet (every frame box of all four B1 styles) and ≥ 0.072 m on the final mesh.
- Penetration into the mattress plus the fitted sheet's outer surface is 0.
- `seat − down` ≥ 0.381 on every style.

*Gates* (asserted per asset by the generator):
- zero penetration (mattress + fitted sheet; raw and final mesh; vertices, edge midpoints and face centroids);
- frame clearance ≥ 5 mm (raw) / ≥ 1 mm (final);
- **hem outside the widest frame face ≥ 0.05 m** (2D horizontal distance of every hem vertex except the head row);
- floor rule `seat − down ≥ 0.02` on the lowest B1 bed;
- **|off-centre| ≤ 0.005 m** in x and z (F4; measured ≤ 3.5 mm);
- `0.05 ≤ outer h − down ≤ 0.20`;
- ≤ 20 000 triangles, ≤ 4 MB, one fabric primitive with `KHR_materials_sheen`.

Not gated:
- **Coverage** (hem below the mattress bottom) is dropped for the duvet: the fitted sheet covers the mattress side. It is still reported.
- Self-intersections of the 6 cm shell in corner folds (≈ 750-1 080 face pairs) are reported only; they are not visible in renders.

**4.2b.2 Bake / freeze contract (D13; F7, F11-F15)**

*Bake.* Simulate on `renoda/blender:4.2.3` with `-t 1`, `PYTHONHASHSEED=0` and `--network none`. The image was rebuilt on ai-server from the Oct-22
Dockerfile with the published Blender 4.2.3 archive (sha256 `3a64efd1…`); its image digest is `sha256:8d97f648…`.

*Evidence (committed).* `docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3/` holds the 12 reports, a summary and the exact server commands.
- All 12 jobs (6 duvets, 6 old single-sheet bedspreads) have `gatesOk` true and are byte-identical across two in-process runs.
- Duvet 160 was also run in a separate default-thread process, and all four GLB hashes were equal.
- **When the 4g receipts are produced, each duvet also gets one cold process** (F12c).

*What is frozen (4g): the 6 duvet meshes only (F15).* The bedspread is rebuilt as a thin slab (owner Q12, 2026-11-15). It enters a later manifest version
after that rebuild and a re-bake against the fitted-sheet envelope.

*Frozen format: byte-canonical, in the repo, no LFS (F13, F14; owner Q14).*
- **Location:** `tools/catalog-cv216/blender/cloth_drape/frozen/cloth-drape-v1/<leaf>-<width>.bin`.
- **File layout:** a fixed 64-byte little-endian header (magic `CDM1`, counts), then:
  - vertices as int32 micrometres;
  - faces as int32 triangle indices;
  - per-vertex METRIC UVs (`x`, `z − z0`) as int32 micrometres.
- There are no timestamps and no GLB; the sha256 covers exactly these bytes. Size is about 100-200 KB per duvet, under 1.5 MB for six.
- **Licence:** CC0-1.0, author Renoda (own parametric output; Blender's licence does not attach to the geometry), recorded in the manifest.

*Manifest:* `frozen/cloth-drape-v1/manifest.json`. Per file it records:

| Field | Content |
|---|---|
| `sha256`, counts | the frozen bytes |
| `blender`, `imageDigest`, `archiveSha256` | the bake image |
| `seed`, `tune` | the canonical-JSON tune |
| `envelopeSha256` | canonical JSON of the collider inputs: the per-style B1 frame boxes from `gen_bed.derive` / `frame_boxes`, the mattress envelope, the floor, the plateau profile, and the sheet constants `sheetOffsetM`, `sheetThickM` and `MATTRESS_EDGE_R` |
| `paramsSha256` | `params-24b1.json`, `params-24b2.json`, `bedding-sizes-v1.json` |
| `simSourceSha256` | a function-level hash of `build_cloth`, `build_colliders`, `tent_collider`, `simulate`, `post_process`, `soften`/`fold_band` (off) and the tune defaults |
| `scriptSha256` | the whole-file hash, informational only |
| `serverReceipt` | the path of the receipt in the receipts directory |

**The mesh hashes are the contract.** The other hashes say what produced the meshes.

*Generation* (`gen_bedding.py`, 4h):
- It reads a frozen mesh and verifies its sha256 against the manifest.
- It divides the UVs by the colourway look's `tileM`, then normalises, exports, bakes textures and writes receipts.
- **No solver runs at generation time.**
- **GLB bytes are deterministic only on the 4.2.3 image** (F12a): the exporter and the Cycles texture bake are Blender-version dependent. The plan doc shows
  the fitted sheet h230 GLB differs between 4.2.3 and 5.2.2 although its geometry is identical. The importer's GLB sha256 values therefore come from the
  image.
- Mac CI verifies only pure-Python parts:
  - frozen bytes against the manifest;
  - the loader (counts equal the manifest);
  - the gates recomputed on the frozen mesh;
  - UV scaling;
  - the sheet geometry.

*Re-bake rule (F12b).* The re-bake check is a **documented manual release gate**, not CI: a script plus a receipt, run through the owner's SSH pane on the
4.2.3 image before any manifest version bump. It must reproduce every frozen hash.
- Any change of the envelope inputs (frame boxes, sheet constants), the tune or the sim sources means a new manifest version (`cloth-drape-v2`), a new
  `drape_version`, an importer re-run and a scene note (§5c risk 11).
- Why the solver cannot run at generation time: the 160 duvet on 5.2.2 arm64 vs 4.2.3 x86_64 differs by a mean surface distance of 0.6 mm, p99 ≤ 4.9 mm,
  max 1.5 cm in one foot-corner fold. Byte identity holds only within one image on one architecture.

**4.2b.3 Bedspread (yatak-ortusu): thin slab (owner Q12/Q16, D19; built in step 4m, D23)**
- The single-sheet bedspread (long 0.38 m skirt, ragged stair-step r 0.30 corners, simulated without the fitted sheet) is **rejected**; its old numbers are in the
  receipts.
- **Method (as built, `gen_cloth_drape.py` `DEFAULTS["yatak-ortusu"]`):** the duvet's plateau collider (never the bed) at mattress top + 0.024, reaching 0.08 m past
  the widest B1 frame face on the long sides and at the foot, edge radius 0.04, a vertical face 0.36 m deep; the sheet is 0.20 m longer than the plateau arc per
  edge, so the edge rolls over and hangs to a side / foot hem **0.18-0.20 m below the mattress top** (the owner's 0.15-0.25 m), corner tips ~0.29-0.30 m.
  Grid 0.03, bending 0.8, mass 0.10, 150 frames, pinned inner top, **mirror-symmetric** seeded perturbation (keeps the bbox centred), mapped foot corners
  r 0.12; post-process: crown 0.008, planar dissolve + collapse on the flat top (7 000), a **1.2 cm** rounded shell (Solidify complex, ROUND boundary).
- **No turn-down; head offset 0.55** (the bedspread starts after the pillow zone, which ends 0.54 m after the mattress head end; D19).
- **Simulated against the fitted-sheet envelope:** the plateau sits above the sheet's 7 mm skin and every penetration gate inflates the mattress by the skin.
- **Look:** the pike / kapitone pattern is kept, its relief scaled × 0.3 (like the duvet's relief), so the waffle reads but does not dominate.
- **Mac 5.2.2 prototype numbers (all six widths pass every script gate; the 4.2.3 bake will move them by ~mm):** `down` 0.287-0.302, side / foot overhang
  (from the support edge) 0.183-0.206 / 0.171-0.189, hem outside the widest frame face ≥ 0.059, raw frame clearance ≥ 0.059, final ≥ 0.052, 0 penetration into
  mattress + sheet, triangles 9 040-11 376, GLB 503-555 KB, height above the rest plane 0.040, off-centre ≤ 9.3 mm (x), `seat − down` ≥ 0.178. In-process
  repeats and two processes give identical frozen bytes (160).
- **Gates differing from the duvet's:** centring ≤ **0.010** (architect F4 allows it for the bedspread; the long hang's corners settle up to 9 mm asymmetrically),
  height above the rest plane **0.02-0.06**.
- The 4.2.3 bake, the merge into `cloth-drape-v1` and the re-pin follow `cloth_drape/frozen/cloth-drape-v1/README.md` ("Step 4m"); the generator integration is 4m-b (as built below in "Step 4m-b as built"; the 4.2.3 bake centres three widths worse than the 0.010 above, D24).

**4.2b.4 Support footprint, placement, engine numbers (D14; F3, F5, F6, F8)**

*Support rule.*
- **The duvet starts 0.55 m after the mattress head end** (`headOffset`). 0.55 is the owner-accepted rev 16b value; the Kreativ reference measures 0.50 ± 0.05
  (F3), so nobody "corrects" it.
- The pillows lie on the fitted sheet in the head zone.
- Support footprint: w = Wm + 0.025, **l = Lm + 0.008 − 0.55** (1.458 on 200 beds, 1.358 on 190 beds). The support foot edge is at the bed bbox `zmax`.
- In B1, `zmax = z1 + footGapM` (0.008): the mattress foot edge `z1` is 8 mm inside the bbox foot. The cloth script asserts that all four styles share `z0`,
  `z1` and `zmax`; 4h re-asserts it per bed (F6).

*Engine formula.* Unchanged in form:
- product y = seat − `down`;
- product z-centre = `zmax − (support l − foot)/2`;
- `drape {side, foot, down}` comes from the per-asset metadata (measured);
- support l = outer l − `foot`, support w = outer w − 2 `side`.

*Head offset: a version-keyed constant, not a column (F8).*
- `drape-v1.json` v4 carries `headOffsetM: {"yorgan-nevresim": 0.55, "yatak-ortusu": 0.55}` inside the version-4 rules (§4.2b.7). *(Step 4m, D23: the bedspread's
  offset is 0.55, not 0.0. The pillows end 0.54 m after the mattress head end on every B1 bed (HEAD_ZONE_OFFSET 0.10 + pillow depth 0.50 from the bbox head,
  minus the 0.06 headboard zone), and D19 says the bedspread's head end does not go under the pillows; 0.0 would put 0.54 m of it under them.)*
- scene-engine exports `DRAPE_RULES_BY_VERSION` with a parity test against the JSON.
- The **depth undersize check** becomes `host.d − (supportL + headOffset) ≤ DRAPE_UNDERSIZE_MAX` (0.12). The width check is unchanged (`host.w − supportW`;
  B1 0.015).
- A different offset later needs a new drape version, not a data edit; per-asset offsets would need new frozen meshes anyway.
- **No migration for this.**

*Centring (F4).*
- The generator asserts |off-centre| ≤ 0.005 per asset.
- The engine tests use the receipt values.
- The version-4 consistency rules keep their 0.005 metadata tolerance.

*Overhangs (F6).*
- Duvet side ~0.20 / foot ~0.16-0.17 m are inside the CHECK widened on main (#146 merged): `0 ≤ side, foot ≤ 0.35`.
- `0 < down ≤ 0.6` and `down < bounds_height` hold (0.093-0.099 < 0.222-0.229).
- `drape_ref_w/l` stays within 0.5-2.5.

*Layering (F5): the sheet is a 7 mm skin that no guest lifts for.*
- The duvet's `down` is measured against a plateau that already clears the sheet's outer surface. With the sheet slot empty, the duvet floats at most
  7 mm above the mattress; this is accepted and stated.
- Pillows rest on the seat (they sink 7 mm into the sheet, invisible).
- A throw on the duvet is lifted by the duvet's height above its rest plane (≈ 0.13).
- This removes a sheet-lift rule from 4k.

**4.2b.5 Fitted sheet (çarşaf) asset (D12; F9, F10, F16; the owner's Q13 pick changed)**

*Geometry.* Procedural, pure Python and deterministic; copied from `gen_cloth_drape.py` `fitted_sheet` into `fitted_sheet.py` in 4i (the cloth script stays unchanged; the hem is 4 mm lower than the prototype, rev 15.1).
- A closed 3 mm shell, 4 mm outside the mattress envelope, following the rolled top edge (r 0.025) and running down the sides to -0.233 below the mattress top (rev 15.1: bounds height 0.240,
  `down` 0.233). Corners are rounded by the offset.
- 1 228 triangles.
- Zero penetration into the mattress. The geometry is identical on 4.2.3 and 5.2.2; only the GLB encoding differs.

*One model per width (6 per colourway), built to the tallest mattress (0.235), top-aligned at the mattress top (F10, F16).*
- **Owner accepted 6 per colourway on 2026-11-15 (D17)**, replacing his earlier pick of 18. The three B1 mattress heights differ by only 5 mm steps
  (0.225/0.230/0.235). On a 0.225 mattress the hem runs 8-10 mm below the mattress bottom, into the opaque base/frame top, which hides it.
- There is no engine stretch (the scene schema has no per-item scale), no `soft_host_mattress_h` column, no importer or mirror write and no pick-by-height
  rule.
- Decided (D17).
- 4i gate (rev 15.1): sheet vs all four B1 frame-box styles at the engine placement. Above that style's mattress-bottom plane the sheet may intrude by at most its own skin
  0.007 m, only into a frame box the mattress itself already touches (measured: 6 mm headboards, 3 mm metal foot posts); below the plane it may sink freely (receipt `sinkBelowMattressM`,
  0 / 3.05 / 1.45 / 7.85 mm on baza / wood / metal / dosemeli). The receipts keep the literal per-style numbers. Sheet vs mattress: 0.
- Fall back to two heights (12 per colourway) only if that gate fails on a style.

*The sheet is a `down`-carrying drape-version-4 guest (F9).* The catalogue origin is bottom-centre (Q4), and the sheet runs from ≈ −0.233 to +0.007 around
the mattress top. A guest without `down` would float 0.23 m high.
- Metadata: `side = foot = 0`, `down = bounds_height − 0.007` (so `down < bounds_height` holds), `refW / refL` = the mattress.
- Support = outer footprint (Wm + 0.014 × Lm + 0.014); its per-leaf support margin is in the version-4 rules table instead of the duvet's fixed
  0.025 / 0.008 − 0.55.
- Engine footprint rule: 14 mm wider than the mattress and narrower than the host bbox (`host.w` = W + 0.04-0.06), so it fits under the +0.02 per side
  overhang.
- Not folded. Layer 0 on the soft host.

*Product.* Own leaf `carsaf` ("Çarşaf", step 4i0), own material, **all 8 duvet colourways** (D20), own receipts.

**4.2b.6 Bundle slots and the "nevresim takımı" set (D15; F19-F23; proposed defaults)**

*Slots on a bed* (owner), each swappable on its own:
1. pillows;
2. fitted sheet (nevresim);
3. top layer = duvet **or** bedspread (a full-bed cover; at most one, exclusive);
4. throw = the folded blanket `battaniye` (layer 1, not exclusive with the top slot: it may lie over a duvet or a bare sheet; several allowed).

The baza is **not** a slot: it belongs to the bed product.

*Mechanism (F19).*
- Each bedding leaf gets a `slotKind` in the soft-host rules entry: `pillow` (yastik, kirlent), `sheet` (carsaf), `top` (yorgan-nevresim, yatak-ortusu) or `throw` (battaniye). The `top` slot is exclusive: a duvet
  replaces a bedspread on the same bed and vice versa. `throw` is not exclusive and does not replace the top.
- Swapping is a replace of the guest in that slot (66-A / 66-D replace flow).
- This is an engine/editor item for 4k; nothing in 4g-4j depends on it.

*Set "nevresim takımı" (F20-F23; owner-decided 2026-11-15, D18).*
- It is a **bundle (registry kind `bundle`, §4.3) of existing members with a matched colourway**: duvet (cover) + fitted sheet + pillowcases. It is **not**
  new product ids for existing goods.
- New ids only for genuinely new items (pillowcases with a flange edge, a later pillow task).
- Pricing: price = sum of the members, **no set discount**. The set does not replace the separate products.
- Pillowcases: 2 for widths ≥ 140, 1 for ≤ 120.
- The width is resolved at placement from the bed (the existing width auto-pick), so there is one set per colourway, not per width.
- After placement each member is an independent guest. A swapped slot leaves the set: the price is shown per item, no discount is lost silently, the
  matched colourway is not enforced after a swap, and duvet ↔ bedspread exclusivity holds.
- The "Birlikte gider" relation is optional later metadata.
- Specified in step 4l.

**4.2b.7 Data: `drape-v1.json` version 4 with a rules table (F1, F9; no migration)**

`drape-v1.json` v4 is generated from the frozen manifest. Per asset id it holds:
- `ref {w, l}` and `realSize`;
- the measured `drape {side, foot, down}`;
- `support {w, l}`;
- `fold` (unchanged).

It also holds a top-level **`rules`** table keyed by `drape_version`. Version 4:

| Leaf | `headOffsetM` | support margin w / l | consistency checks (tolerance 0.005 unless stated) |
|---|---|---|---|
| yorgan-nevresim | 0.55 | 0.025 / 0.008 | `|width − 2 side − (refW + 0.025)|`, `|depth − foot − (refL + 0.008 − 0.55)|`, and `0.05 ≤ height − down ≤ 0.20` (no thickness equality) |
| carsaf (fitted sheet) | 0 | 0.014 / 0.014 | side = foot = 0, `|width − (refW + 0.014)|`, `|depth − (refL + 0.014)|`, `|height − down − 0.007| ≤ 0.002` |
| yatak-ortusu | 0.55 (D19, D23) | 0.025 / 0.008 (proposed, as the duvet) | width / depth as the duvet, side / foot ≤ 0.35, `0.02 ≤ height − down ≤ 0.06` (row added in 4m-b with the frozen bedspreads; the 0.005 tolerance is unchanged, the centring is a generator gate, not a rules-table number) |

- scene-engine mirrors the table as `DRAPE_RULES_BY_VERSION`, with a parity test against the JSON.
- **An unknown `drape_version` fails closed**: no drape, the product is flat, like a vendor model.
- The §5a.1 `productDimsOf` guard uses the row of the asset's version; version 3 is no longer accepted for new imports.
- **No new columns and no migration** (F8, F10). The merged #146 migration is not edited.
- The fit matrix (1 329 rows) and the explicit-size table (48 rows) are regenerated. Changes: support l with the head offset, the sheet family and rows,
  guard rows (version 4 accepted, version 3 rejected, unknown version rejected).
- Receipts gain `clothManifestSha256`, `clothMeshSha256`, `envelopeSha256`, `imageDigest`, and `sinkBelowMattressM` for the sheet.

**Step 4j as built (repo-only; deviations from the table above are marked).**
- `tools/catalog-cv216/blender/drape-v1.json` is version 4, generated by `gen_bedding.py --write-drape` from the frozen duvet meshes and `fitted_sheet.py` (never hand-edited). Top level:
  `{version, generatedFrom, rules, assets}`. `rules["4"] = {toleranceM 0.005, headOffsetM {yorgan-nevresim 0.55, carsaf 0}, leaves {<leaf>: {supportMarginM {w, l}, sideM {min, max}, footM {min, max}, heightAboveRestM {min, max}}}}`;
  every number comes from the owning module (head offset from the frozen manifest tune, the duvet margin from SUPPORT_OVERHANG / FOOT_GAP, its height band 0.05-0.20 from the frozen gates, the
  sheet's 0.014 margin and 0.007 +- 0.002 skin from `fitted_sheet.py`, the side / foot ceiling 0.35 from the DB CHECK). The sheet's `|height - down - 0.007| <= 0.002` is stored as the equivalent
  range `heightAboveRestM {0.005, 0.009}` so one evaluator serves every leaf. **No `yatak-ortusu` row and no bedspread entry** until the slab rebuild (4m): a bedspread fails closed. (Spec table says
  head offset 0.55 for the bedspread (D19) while the 4.2b.4 snippet said 0.0; resolved in 4m: 0.55, D23.)
- `assets[<id>] = {leaf, colourway, member, ref {w, l}, realSize (duvet; null for the sheet), outer {w, l, h} (the GLB bounds), drape {side, foot, down} (MEASURED), support {w, l} (nominal), fold (duvet only)}`:
  48 frozen duvets + 48 fitted sheets. The engine derives support as bounds minus drape (`outer.l - foot`), which for the duvet is 2-3 mm longer than the nominal `support.l` (the rolled head rim),
  inside the 0.005 tolerance.
- Guard: `drape_rules.py` (reference), `packages/catalog-manifest/src/drape-rules.ts` (importer mirror), `drape-guard-matrix-24b2.json` (cases both sides must agree on); reasons `unknown_version`, `no_leaf_rule`,
  `width`, `depth`, `side`, `foot`, `down`, `height_above_rest`. The importer reports them as `drape_unknown_version`, `drape_no_leaf_rule`, `drape_rule_<reason>` for records of the drape leaves only.
- Fixtures: `fit-matrix-24b2.json` has 1 541 rows (53 hosts x 29 families (duvet 8, sheet 8, pillow 8, throw 5) + 4 non-matching rows; no bedspread), `explicit-size-matrix-24b2.json` 48 rows (6 duvet + 6 sheet
  sizes on 4 beds). Members carry `drapeVersion` (the engine reads the head offset from the rules); the depth undersize check is `host.d - (supportL + headOffset) <= 0.12`.
- `gen_bedding.py`: the frozen duvet is the default; `--legacy-skirt-duvet` keeps the rev-13 skirt duvet (drape version 3, not in `drape-v1.json`, refused for new imports); the bedspread uses the skirt model until 4m.

**Step 4m-b as built (repo-only, no live effect; D24).**
- `frozen_duvet.py` takes a `leaf` (`load_frozen(member, directory, pinned, leaf)`, `frozen_gates(..., leaf)`); `FROZEN_LEAVES = (yorgan-nevresim, yatak-ortusu)`, `GATES_BY_LEAF`. The duvet's numbers and behaviour are
  unchanged (the default leaf). The pinned manifest sha (step 4m) is unchanged; the whole set (duvets + bedspreads) is verified on every load, so a tampered bedspread file also stops the duvet.
- Bedspread gates = the duvet's except the height above the rest plane **0.02-0.06** (measured 0.0399-0.0400) and the centring (see the deviation below). Recomputed on the frozen meshes (Mac, pure Python), all six widths:
  mattress penetration 0, frame clearance 0.052-0.057, hem outside the widest frame face 0.061-0.074, `down` 0.276-0.304, triangles 9 040-11 336 (equal to the 4m receipts), outward winding positive,
  side 0.169-0.197, foot 0.172-0.195, `seat - down` >= 0.176 on every B1 style. The version-4 depth residual (`outer l - foot - (refL + 0.008 - 0.55)`) is <= 0.0003, so the rules table keeps
  its 0.005 tolerance for the bedspread.
- Look: `look_of` mirrors `gen_cloth_drape.export_glb`: the bake tune `reliefOnlyScale` 0.3 keeps the look's kind (pike = waffle, kapitone = quilt) and scales only `reliefM`; the UVs are the frozen metric UVs / the look's
  `tileM` (0.48 / 0.6). `params-24b2.json` is unchanged.
- `gen_bedding.py`: the frozen bedspread is the default; `--legacy-skirt-bedspread` generates the rev-13 skirt bedspread (drape version 3, refused for new imports, never in `drape-v1.json`); `--legacy-skirt-duvet`
  now drops only the duvet (before 4m-b it also kept the bedspread on the skirt model). `--check-frozen` reports both leaves (`widths` = duvet, `bedspreadWidths`). Receipts carry the same provenance fields as the
  duvet's (`clothMeshSha256`, `clothManifestSha256`, `envelopeSha256`, `drapeVersion` 4, ...). The folded bedspread model (`*.fold.glb`) is unchanged.
- `drape-v1.json` (generated, 120 assets: 48 duvets + 24 bedspreads + 48 sheets) has the bedspread row and its 24 entries (4 colourways x 6 widths, the measured numbers of the frozen mesh); the existing 96 entries are
  byte-identical. `drape_rules.py` is unchanged in logic; `drape-rules.ts` mirrors the row; the guard matrix has 53 rows (was 34: bedspread acceptance of all six widths, rejection of version 3 / 99 / 0, width, depth without
  the head offset, height above rest high / low, side / foot over 0.35, down not below the height, a duvet-shaped drape on the bedspread row and the reverse; `reject-yatak-ortusu-no-rule-until-4m` is gone).
- Fixtures: fit matrix 1 754 rows (53 hosts x 33 families + 5 non-matching rows; was 1 541; additions only), explicit-size table 72 rows (was 48; the bedspread's own colourway, not the duvet's), the SIZE-family e2e
  fixture `bedding-family.sql` gets a fifth family `e2e-bedfam-bedspread` (pike-beyaz, 6 members, default 160, drape version 4 + fold; placeholder prices 1 100-2 400 TL) and `yatak-ortusu` in its guest guard
  (22 products, 18 drape rows, 12 folds). `apps/api/test/run-bedding-family-fixture.cjs` expects those counts.
- Importer: `DRAPE_RULES_BY_VERSION` carries the row, `DRAPE_RULE_LEAVES` now includes `yatak-ortusu` (so `DRAPE_FAIL_CLOSED_LEAVES` equals it); a measured bedspread record passes, a bedspread record of version 3 / unknown
  fails `drape_unknown_version`, a duvet-shaped one `drape_rule_height_above_rest`; the other leaves are judged as before. No importer logic change was needed (the roles / origin rule for the leaf exists since CV2-22).
- **Deviation (open): centring.** D23 / architect F4 allow 0.010 (Mac prototype <= 9.3 mm). The 4.2.3 bake the owner pulled back centres 120 / 160 / 180 (0.0007 / 0.0026 / 0.0099) but not 90 / 100 / 140
  (x offsets 0.0119 / 0.0115 / 0.0291; z <= 0.0001). With 0.010 those three widths (12 of the 24 assets) cannot be generated. The generator's interim limit is `BEDSPREAD_GATES["offCentreM"] = 0.030` (the measured
  maximum plus 1 mm; the duvet's 0.005 is untouched) and a test pins it, so the step could be completed; flipping it to `BEDSPREAD_OFF_CENTRE_SPEC_M` and regenerating makes those widths refuse. **The 90 / 100 / 140 bedspreads
  are NOT accepted under the spec as it stands.** What a relaxed centring would and would not fix: the engine places the bbox centre on the support centre, so the cloth sits off-centre x mm sideways relative to the bed. Re-placing the
  frozen vertices that way, the 90 and 100 pass every frame gate (hem outside the widest frame face 0.073 / 0.080, frame clearance >= 0.053), so they need only the relaxed centring; the **140's hem is 0.0485, below the 0.05 gate
  by 1.5 mm, whatever the centring tolerance** (mattress penetration stays 0, frame clearance 0.034; 120 / 160 / 180 stay >= 0.0605). The 140 therefore needs a re-tune and re-bake (a new manifest version), a dropped width, or a
  relaxed hem gate as well. `BedspreadGatesTest` pins these numbers.
- Not done here: GLBs on the 4.2.3 image (no server access from this step; local Blender 5.2.2 output is the repo-side evidence), the scene-engine mirror and parity test (4k is unowned), any import or live write.

**4.2b.8 Sets and fit re-check (F18)**
- With the duvet starting 0.55 m after the head end and a turn-down band inside it, the pillow zone and the §4.4 set arrangements change.
- 4h/4j acceptance includes the sets' arrangement test on the new geometry: duvet / fitted sheet / pillows / throw pairwise disjoint, with the sheet's
  7 mm skin exempt.
- Owner question 4 (duvet on the pillows) is closed by D14: the duvet no longer reaches the pillows.

**4.2b.9 Flags, visibility, ownership (D16).** Unchanged:
- `bedding-fold-v1` and `bedding-drape-v1` sit behind `BEDDING_DRAPE_ENABLED` (§5a.1b).
- Every B2 product (duvets, bedspreads, fitted sheets) stays **HIDDEN**, and nothing is imported live, until the engine step 4k and the capability-aware web
  are live.
- HIDDEN exclusion (search, AI solver, bundle registry, mobile cache) is asserted only for the old plan, so no live import before 4k.
- The engine/editor work (§5a, 4k) is **unowned** (ClickUp z8tj1j079v).

### 4.2a Draping bedding on real retail sizes (rev 10; owner decisions 2026-11-14) *(geometry SUPERSEDED in rev 14 by §4.2b; sizes, family model, pick, fold and receipt framework still apply)*
**Decisions.** After the B2 prototype renders the owner decided: duvets and bedspreads **drape over the bed sides and foot** like real bedding; throws look **folded**; pillows stay. On 2026-11-14 the owner then answered the rev 9 questions:
1. The drops are accepted as proposed (rev 9: duvet 0.30 m, bedspread 0.42 m). **Rev 10 refines this**: because of answer 2, the drop is no longer a constant. It is derived per product from its real size (§4.2a.3). The result stays inside the accepted envelope except for ONE named duvet: duvet 0.16-0.285 m plus the 220×240 King duvet on the 180 bed at 0.36 m (above the owner's 0.30 maximum, see §4.2a.3), bedspread 0.28-0.38 m (below 0.42 m).
2. Duvets are sellable, so **their size follows the sellable size variants**. The catalogue is redesigned around real standard Turkish retail sizes, and the 3D drape is **derived from the product's real size against the bed it lies on**, not the product size from the bed (`L − 0.58`, `W + 0.025`) as in rev 9.
3. On low beds, where the drop would touch the floor, the duvet and bedspread are **shown folded** (at the foot of the bed) instead of being refused (§4.2a.6).
4. The skirt clipping into walls and nightstands is accepted for v1, with no warning.

This section replaces §4.2a of rev 9 and the tucked geometry of §4.2. The engine and editor side is §5a.

**4.2a.1 Terms and frame**
- **Top cover**: the quilted slab lying on the mattress. **Rest plane**: the underside of the top cover. **Support footprint**: the outline of the top cover at the rest plane (what the engine uses as the guest's footprint for support, §5a.3).
- **Skirt**: the part below the rest plane, hanging on the two sides and the foot. **No skirt at the head**: the head edge ends at the mattress head end `z0` (under the pillows) with the rev 8 rolled, tucked edge.
- **Real size** `Wp × Lp` (metres): the retail size of the product (below). **Reference mattress** `Wm × Lm`: the mattress the 3D model is built for (one of the six B1 sizes). The pick (§4.2a.5) chooses the product whose reference mattress is the bed's.
- **Drape** `{side, foot, down}` (all ≥ 0): `side` and `foot` are how far the outer face of the skirt reaches beyond the support footprint on each side and at the foot (the frame clearance, a constant per leaf); `down` is how far the longest hem hangs below the rest plane.
- **Axes and origin do not change** (§4): X width, +Z foot, Y up, origin bottom-centre of the **outer bbox** (min y = 0 is the lowest hem). The rest plane is the plane y = `down` of the GLB. The engine rests the product `down` below the seat plane (§5a.2), so the rest plane lands on the seat plane. The `OriginRule` enum, the roles rows and the gate stay untouched.
- **Outer bbox**: outer w = support w + 2 × `side`; outer l = support l + `foot`; outer h = top thickness + `down`. The support footprint is centred in x and shifted `−foot/2` along z from the origin.

**4.2a.2 Real retail sizes (research and assumptions)**

Sources (checked 2026-11-14; web search of Turkish retail pages, no private data sent):
- Koçtaş product pages: single cotton duvets 155×215, double 195×215 and 185×220 ([koctas.com.tr](https://www.koctas.com.tr/formeya-tek-kisilik-lux-pudra-welsoft-yorgan-cift-tarafli-155x215/p/5000044509)); IKEA Türkiye: duvet covers single 150×200 and 180×230, standard double 200×220 ([ikea.com.tr](https://www.ikea.com.tr/urun-katalogu/yatak-odalari/yatak-tekstili/nevresim-takimlari.aspx)).
- Akakçe and store texts: single duvet 150×200 or 160×220, 180×220, battal (king) 220×240 or 215×235 ([akakce.com](https://www.akakce.com/yorgan.html)); a buying guide says the duvet should be 20-30 cm longer than the bed.
- Bedspread (pike, yatak örtüsü): single 150×200, 160×240, 180×250; double 200×230, 200×240, 220×240 ([akakce.com](https://www.akakce.com/yatak-ortusu.html), [koctas.com.tr](https://www.koctas.com.tr/formeya-renkli-gofret-desen-cift-kisilik-pike-yatak-ortusu-otel-pike-200x230-cm/p/5002530041)).
- **Assumptions.** Retail sizes vary by brand (several sources are AI summaries and inconsistent). The product sizes below are the standard sizes seen in at least one source, **one distinct size per B1 bed**, picked so every drop is between 5 and 40 cm. The only size not seen verbatim is the 120 bedspread, 180×240 (sources show 180×250, which would hang 48 cm at the foot). Names use the common Turkish classes. The owner or the vendor confirms the list before the freeze.

| Reference bed (mattress) | Duvet set, real size | Sales name | Bedspread, real size | Sales name |
|---|---|---|---|---|
| 90×190 | 155×215 | Tek kişilik | 150×200 | Tek kişilik |
| 100×200 | 160×220 | Tek kişilik geniş | 160×240 | Tek kişilik geniş |
| 120×200 | 180×220 | 1,5 kişilik | 180×240 | 1,5 kişilik |
| 140×190 | 195×215 | Çift kişilik | 200×230 | Çift kişilik |
| 160×200 | 200×220 | Çift kişilik | 200×240 | Çift kişilik |
| 180×200 | 220×240 | King (battal) | 220×240 | King (battal) |

- A duvet set means duvet and cover as one product (as in §4.2). The size is the cover/duvet size listed by shops; the 155×215 and 195×215 entries are duvet sizes, the others cover sizes. This is an assumption.
- Member naming (§4.2): `Ranforce Nevresim + Yorgan, Gri, Çift kişilik 200×220 (160×200 yatak için)`. The family label is `200 × 220 cm`, unique inside its colourway family (§4.2a.4).

**4.2a.3 Drape derived from the real size** *(SUPERSEDED in rev 12 by §4.2a.9: the numbers below are now only the drops the real size would imply, `realDrop`, informational; the model drop is uniform)*
- Per member, from the real size and the reference mattress:
  - side drop `Ds = (Wp − Wm)/2 − c`;
  - foot drop `Df = (Lp − Lm) − c`;
  - `down = max(Ds, Df)`.
  - `c` is the cloth used by the rolled edge and the thickness: **0.04 duvet, 0.02 bedspread** (assumption, checked in the prototype).
- The skirt hangs `Ds` on the sides and `Df` at the foot. The longer one reaches the bbox bottom (y = 0); the shorter one ends higher by the difference. The cloth reaches (`side`, `foot`) stay the frame-clearance constants of the leaf:

| Leaf | Top thickness | `side` = `foot` reach | Skirt panel thickness | Edge radius | `c` | Ripple |
|---|---|---|---|---|---|---|
| duvet | 0.055 | 0.055 | 0.03 | 0.03 | 0.04 | 0.012 |
| bedspread | 0.010 | 0.035 | 0.012 | 0.012 | 0.02 | 0.006 |

- **Why those reaches** (unchanged from rev 9): a B1 frame stands at `hx = W/2 + sideT` (`sideT` 0.02, 0.025 for `dosemeli-cerceve`, validated up to 0.03); the divan base fills `x ≤ hx` from y 0.07 up to the mattress bottom. The skirt's inner face is ≥ W/2 + 0.035 on the sides (duvet 0.0375, bedspread 0.0355) and ≥ `zmax + 0.02` at the foot, and the cloth flares out over the first 0.08 m below the rolled edge (finished above the metal foot posts). It never intersects a B1 frame.
- **Top cover length (changed from rev 9).** The top cover runs from the mattress head end `z0` to the foot: **support l = Lm + 0.008** (1.908 on the 190 beds, 2.008 on the 200 beds; 0.008 is the B1 `footGapM`, so the foot edge is at `bbox.zmax`). Duvet and bedspread are alike. The head edge is at `z0` (±5 mm), under the pillows.
  - **Pillows now lie on the cover**, like on the bedspread already (§5 layering): a pillow over a duvet rests at the seat plane plus 5.5 cm (66-D layer lift), over a bedspread plus 1 cm. This replaces the rev 9 rule that the duvet stops 2 cm below the pillow zone, and the "pillow–duvet gap" of §4.1 no longer applies.
  - Top width is unchanged: **support w = Wm + 0.025** (rolled edge 1.25 cm a side).
- Numbers per member (computed from the rules above; the receipt records them; metres):

| Ref. bed | Duvet `Ds` / `Df` / `down` | Duvet outer w × l × h | Duvet hem on the lowest / highest B1 bed | Bedspread `Ds` / `Df` / `down` | Bedspread outer w × l × h | Bedspread hem on the lowest / highest B1 bed |
|---|---|---|---|---|---|---|
| 90 | 0.285 / 0.210 / 0.285 | 1.035 × 1.963 × 0.340 | 0.195 / 0.235 | 0.280 / 0.080 / 0.280 | 0.995 × 1.943 × 0.290 | 0.200 / 0.240 |
| 100 | 0.260 / 0.160 / 0.260 | 1.135 × 2.063 × 0.315 | 0.220 / 0.260 | 0.280 / 0.380 / 0.380 | 1.095 × 2.043 × 0.390 | 0.100 / 0.140 |
| 120 | 0.260 / 0.160 / 0.260 | 1.335 × 2.063 × 0.315 | 0.220 / 0.260 | 0.280 / 0.380 / 0.380 | 1.295 × 2.043 × 0.390 | 0.100 / 0.140 |
| 140 | 0.235 / 0.210 / 0.235 | 1.535 × 1.963 × 0.290 | 0.245 / 0.285 | 0.280 / 0.380 / 0.380 | 1.495 × 1.943 × 0.390 | 0.100 / 0.140 |
| 160 | 0.160 / 0.160 / 0.160 | 1.735 × 2.063 × 0.215 | 0.320 / 0.360 | 0.180 / 0.380 / 0.380 | 1.695 × 2.043 × 0.390 | 0.100 / 0.140 |
| 180 | 0.160 / 0.360 / 0.360 | 1.935 × 2.063 × 0.415 | 0.120 / 0.160 | 0.180 / 0.380 / 0.380 | 1.895 × 2.043 × 0.390 | 0.100 / 0.140 |

  (Lowest B1 mattress top 0.48 `dosemeli-cerceve`, highest 0.52 `baza-kapitone`; hem = top − `down`; outer l = support l + reach, outer h = thickness + `down`.)
- **No B1 bed touches the floor with any draped member**: the lowest hem is 0.10 m (bedspreads) and 0.12 m (duvet 180). The largest `down` is 0.38 m, so the vertical admission (seat − `down` ≥ 0.02) never fails on B1 and the limit for any member is 0.46 m on the lowest bed.
- **Drop envelope (corrected in step 4b).** The owner-accepted drops (duvet 0.30, bedspread 0.42) are maxima. Every duvet is ≤ 0.285 **except the 220×240 King duvet on the 180 bed, Df = 0.36**, which exceeds 0.30 and is the one **named allowance** (`DROP_ALLOWANCE`; owner question: a 220×230 King would give 0.26); every bedspread is ≤ 0.38. The generator enforces 0.05 ≤ Ds, Df and `down` ≤ 0.40 (bedspread) and ≤ 0.30 (duvet, except the allowance, which must be exactly 0.36), in `drape_numbers`, so `--write-drape`, `--check-params` and a generation refuse a table outside it. The rev 10 sentence "no real size here exceeds 0.38" is true only for the bedspreads and the 0.36 duvet; "duvet 0.16-0.36 m, all below 0.42 m" (answer 1, above) means the same.

**4.2a.9 Uniform idealised drop (rev 12; owner feedback on the 4.2.3 prototype, supersedes the derivation of §4.2a.3)**
- **Owner requirements.** (1) The cover must hide the mattress side ("sponge"): no mattress band between the hem and the frame. (2) The hem hangs at the **same height all around**, sides and foot.
- **Conflict.** With real sizes, Ds = (Wp − Wm)/2 − c and Df = (Lp − Lm) − c differ per side, and several are shorter than the mattress side (160 duvet 0.16, 140 duvet 0.235; bedspread 90 foot 0.08). A real 200×220 duvet on a 160×200 bed does hang only ~0.16 m on the sides. **The real-size premise cannot be kept for the 3D model** (owner question 11).
- **Decision.** The 3D model is idealised. **`down` is one pinned constant per leaf: duvet 0.30 m (the owner-accepted maximum), bedspread 0.38 m (< 0.42)**, the same on the two sides and the foot, so the hem is level (skirt ripple 0, the hem blend of rev 11 is gone). The B1 mattress side is `mattressH` 0.225-0.235 m, so the skirt hangs ≥ 0.065 m (duvet) / 0.145 m (bedspread) below the mattress bottom and covers the sponge on every B1 style (test); the lowest hem is 0.18 m (duvet) / 0.10 m (bedspread) above the floor on the lowest bed (top 0.48) and 0.22 / 0.14 on the highest.
- **Unchanged.** Support footprint (W + 0.025 by L + 0.008), `side` = `foot` reach (0.055 / 0.035), top thickness, outer w and l, the 12 real sizes as separate SIZE-family products (names, labels, descriptions), the folded models (`Wp/2 × Lp/4`, 8 layers, from the REAL size), frame clearance (x clearance of the skirt's inner face, 17.5 / 15.5 mm), the pick, the undersize bound, `DRAPE_UNDERSIZE_MAX`, the one-sided length rule. The A20 scale check holds: the listing size is the model's outer bbox.
- **Changed numbers.** Outer h = thickness + `down`: duvet **0.355** for every member (was 0.215-0.415), bedspread **0.390** for every member (the 90 was 0.290). Vertical admission (seat − `down` ≥ 0.02): duvet needs seat ≥ 0.32, bedspread ≥ 0.40. All B1 beds (seat ≥ 0.48) pass; **at seat 0.279 every member now folds** (it was only the 160 duvet that stayed draped); at seat 0.414 all draped.
- **Receipt.** `drape {side, foot, down}` (uniform), `restPlaneY` = `down`, `realSize`, `refMattress`, `support`, `fold` as before, plus the informational **`realDrop {side, foot}`** (the Ds / Df the real size would give; the engine ignores it).
- **`drape-v1.json` version 2**: same per-id shape `{ref, realSize, drape {side, foot, down}, fold}`, `version` 2 and a top-level `dropModel: "uniform"`. Nothing was ever frozen or imported at version 1 (the 4.2.3 run was a prototype), so no stored scene encodes the old `down`.
- **Generator guards.** `params-24b2.json` pins `dropM` (0.30 / 0.38); the sanity envelope 0.05 ≤ Ds, Df ≤ 0.40 now applies to the *implied* real drops only (the King duvet's 0.36 is inside it, the named allowance is gone).
- **Step 4c (migration, importer).** No schema change: `drape_side` 0.035-0.055, `drape_foot` the same, `drape_down` 0.30 / 0.38 are inside the CHECKs (`0 ≤ side, foot ≤ 0.15`, `0 < down ≤ 0.6`, `down < bounds_height`: 0.30 < 0.355, 0.38 < 0.39); the importer reads `drape-v1.json` version 2 (`drape_version` 2), the consistency rule `|height − down − thickness| ≤ 0.005` is unchanged; only the values and the outer heights differ. The importer may take `realDrop` from the receipt or ignore it.
- **Step 4e / 4f (engine, 66-D).** No code change: the rules take `down` from the asset metadata. Test fixtures change: the parity matrix has 1 329 rows (counts unchanged) with `down` 0.30 / 0.38; expectations on the 0.279 hosts are all `folded`; the explicit-size table (48 rows) is unchanged in outcomes; tests that quote `down` 0.16-0.36, the 0.019 edge of the 100 duvet, or a draped 160 duvet at seat 0.279 must use the new numbers. The vertical edge moves to seat 0.32 (duvet) / 0.40 (bedspread).

**4.2a.10 Fuller skirt: belly, return, lobes, gathered corner (rev 13; research `CV2-24-drape-research.md`, owner feedback 2026-11-14)**
- **Why a larger reach.** The research measured that inside the rev 12 reach (0.055 / 0.035) the skirt had only 5.5-12.5 mm of room before it touched a B1 frame, so no profile change could open an air gap. The reach is raised, the rim and the top are not touched.
- **Pinned numbers (params, validation pins).** Duvet: reach 0.075, panel 0.02, belly at 0.45 × drop (0.135 m), return 0.015, lobes 0.009 (wavelength about 0.28 m), corner gather 0.006. Bedspread: reach 0.055, panel 0.012, belly at 0.45 × drop (0.171 m), return 0.012, lobes 0.005 (wavelength about 0.18 m), corner gather 0.003. Drop (0.30 / 0.38), support, thickness, flat top, folded models: unchanged.
- **Profile P1.** Outer face: rounded shoulder from the rim to the belly peak n = reach at h = 0.45 × drop (smoothstep, vertical tangent at the rim, horizontal at the peak), then a smoothstep return of `returnM` to the hem; the hem is the half circle of radius panel / 2 whose lowest point is h = drop, so **the hem stays level at y = 0** and the drop is exactly 0.30 / 0.38. Inner face = outer − panel × smoothstep² (a knife edge at the rim, `panel` thick from the belly down). 27 vertices per ring (11 + 5 + 11). At the belly the skirt stands off the mattress side by 6.75 cm (duvet) / 5.4 cm (bedspread), against 3.75 / 3.55 cm in rev 12; at the hem the inner face is where it was (clearance).
- **P2.** Seeded one-sided inward lobes below the belly (weight 0 down to the belly, 1 at the hem, horizontal only), and a gathered foot corner (an inward term over the corner arc with two soft pleats). Both only move the skirt toward the mattress by at most `lobeM + cornerGatherM` (15 / 8 mm), so the outer bbox is exactly support + 2 reach (belly peak) and the hem stays level (y untouched).
- **Contracts.** Outer w = Wm + 0.025 + 2 × reach, outer l = Lm + 0.008 + reach, outer h = thickness + down. `drape {side, foot, down}` = `{0.075, 0.075, 0.30}` (duvet) and `{0.055, 0.055, 0.38}` (bedspread), `drape-v1.json` version 3 (version 2 was never frozen). The importer's consistency rule (|width − 2 side − (refW + 0.025)| ≤ 0.005 …) holds. Frame clearance (§4.2a.8): never below the rev 12 minima (17.5 / 15.5 mm, 5 mm less on dosemeli-cerceve); measured minima 20.8 / 17.1 mm and 16.7 / 13.1 mm.
- **Budgets and UV.** Draped ≤ 18.2k triangles (limit 20 000; cornerSegments stays 4 because 8 segments cost UV continuity), UV continuity ≥ 99.1 % of skirt triangles on all 72 members (the corner UV radius is 0.55 × reach).
- **For step 4c and the engine / 66-D.** 4c: no migration change (`drape_side`/`foot` 0.055-0.075 ≤ 0.15, `drape_down` 0.30 / 0.38 > 0, < `bounds_height` 0.355 / 0.39); read `drape-v1.json` version 3 (`drape_version` 3); the widths and lengths of the bounds grow (listing size = the model bbox). Engine / 66-D: no code change (support dims come from the metadata, the skirt is already ignored against hosts, walls, openings); the parity fixtures carry the new outer w / l and `side` / `foot`; support dims, states and picks are identical to rev 12.

**4.2a.4 Catalogue model: sizes are separate products in a family (decision)**
- **What the catalogue supports today** (checked in `schema.prisma` and `productDims.ts`): a `ProductVariant` carries only `name`, `type` (colour or texture), `value`, a price delta and stock. It has no model and no dimensions ("dimensions fixed per product; variants share them"). A `ProductFamily` holds products as `ProductFamilyMember`s with a label unique in the family and an axis (`SIZE`, `COLOUR_SIZE`, …); each member is a full product with its own dims, price, stock and `Asset3D`. The 66-D pick works on family members.
- **Decision: keep the current model.** Each real size is its own product (its own GLB, bounds, price and stock) in a `SIZE` family per leaf × look × colourway, exactly as rev 8; the family label is the real size (`155 × 215 cm`). Product variants cannot carry a different model or size, so sizes cannot be variants. The six bedspread and six duvet products per colourway stay; the product count is unchanged (98, plus the folded models, §4.2a.6).
- **Listing size** (`Product.width/depth/height`) = the **outer bbox** of the model (e.g. 1.735 × 2.063 × 0.215 for the 200×220 duvet), as for every product. Reasons: the A20 scale check compares the listing with the model bounds within 35 % (`admin-assets.controller.ts` `SCALE_TOLERANCE`), and the engine reads bounds. The **real retail size** is in the product name, the family label and the description ("Ürün ölçüsü: 200 × 220 cm"), so the shopper sees the real size.
- **Receipt keys** added: `realSize {w, l}`, `refMattress {w, l}`, `drape {side, foot, down}`, `support {w, l}`, `restPlaneY`, `fold` (§4.2a.6).

**4.2a.5 Pick (still picks the right size for a bed)**
- The pick compares the **support footprint** (§5a.7). Support w = Wm + 0.025 for every member, so **the member whose reference mattress is the host's mattress width is the only fit**: it is the widest member with support w ≤ `host.w` + 0.04.
- Inequalities (B1 hosts: `sideT` 0.02-0.03 gives `host.w` in [W + 0.04, W + 0.06], `host.d ≥ L + 0.04`):
  - the matching member fits, with ≥ 0.055 margin; the next-wider member never fits (support w ≥ W + 0.125 > `host.w` + 0.04, by ≥ 0.025);
  - depth (**one-sided, corrected in step 4b**): a foot-flush guest has its head edge inside the host, so only the foot end can overhang: support l ≤ `host.d` + 0.02 (`host.d` ≥ L + 0.068, support l = L + 0.008, so the member of the same bed fits with ≥ 0.06 to spare). The width axis stays two-sided (support w ≤ `host.w` + 0.04). The same one-sided rule applies to the folded footprint (fold l ≤ `host.d` + 0.02).
- Draped admission (§5a.5): seat − `down` ≥ 0.02; otherwise the product is shown **folded** (§4.2a.6). A refusal remains only when the folded model does not fit either.
- **A size is never matched by its retail label**: the pick matches the **reference mattress** recorded in the receipt. For an explicit or substituted size the outcome is by footprint, in this order (§5a.5): **equal** (the member built for the bed) is draped; **too large** (its draped support does not fit the host) is shown folded if the folded footprint fits, else refused with `fold-fit`; **too small** (the host is more than `DRAPE_UNDERSIZE_MAX` = 0.12 m wider or longer than the support, e.g. the 90 duvet on a 140 bed) is shown folded if it fits, never draped (§5a.5). When the matching member is HIDDEN, out of stock or not in the cached family, the pick never falls to a smaller draped member: it shows the shopper's chosen member folded if that fits, else the member with the largest folded footprint that fits, else refuses.
- **Fit matrix v2** (`fit-matrix-24b2.json`, regenerated; the Python reference stays the parity source for 66-D's `pickFittingMember`):
  - each member keeps `w`, `l` = the **GLB bounds** (outer bbox) and adds `outerH`, `drape {side, foot, down}`, `fold {w, l, h}`, `ref {w, l}`; each host carries `seat` and `softHostGuests` (the leaf) with fraction 0.45;
  - **the fixture is not circular**: the Python side derives `supportW = w − 2·side` and `supportL = l − foot` from the frozen `drape-v1.json` (§4.2a.8), asserted equal to the generator's intent, and the TS parity test builds each member as `{productId, width: w, depth: l, height: outerH, categorySlug: leaf, drape}` with the drape taken from the same JSON and derives support itself with `supportDimsOf`, so the drape is never subtracted twice;
  - rows: 48 beds × 25 families = 1 200, plus **four synthetic low-seat hosts** (w 1.64 × d 2.068 and w 0.94 × d 1.968, each at seat 0.414 and 0.279 by the 0.9 × H low-model rule with H 0.46 and 0.31, kept off the 0.02 boundary and off the 0.3 m band minimum) × 25 families = 100 rows, plus a fifth **depth-edge host** (w 1.64 × d 1.978, seat 0.414, support l − d = 0.030) × 25 = 25 rows and 4 rows with a non-matching `current`, so **1 329 rows** (step 4b; it was 1 300 before the one-sided length rule needed the depth-edge host);
  - expectations on the synthetic hosts (hem = seat − `down`, admitted when ≥ 0.02), **rev 12 (down 0.30 / 0.38)**: at seat 0.414 every draped member is admitted (0.414 − 0.38 = 0.034); at seat 0.279 **every duvet and bedspread member is folded** (0.279 − 0.30 = −0.021); pillows and throws are unaffected; a host too small for the folded footprint refuses (a unit test, not the fixture). *(Rev 11 text: the 160 duvet stayed draped at 0.279; superseded.)*
  - the 66-D parity run is redone once the engine step exists (§5b item 8).

**4.2a.6 Folded state (owner answer 3)**
- **Recommendation: a separate folded GLB per product, generated alongside the draped one, stored beside it on the same `Asset3D` row; the editor selects it with an optional per-item `fold` flag.** The low-bed case sets it **automatically** at placement; the user may switch to folded on any bed (a toggle in the guest sheet, a cheap addition because the flag and the model exist).
- **Why not an editor-only state:** the folded look is a different mesh, so a model is needed anyway. **Why not a separate "folded" product:** it would be a second sellable product with its own price, SKU and stock for the same goods, it would show in the family chips and the cart, and the engine could not know its twin without a link column. **Why not a second glTF scene inside one GLB:** the worker, the bounds measurement and the mobile derivative assume one scene. The cost of the recommendation is additive columns (§5a.1) and one importer/worker addition (a second GLB through the same derivative path); the fallback if the owner prefers zero schema is the twin-product model, with its listed downsides.
- **Folded geometry (derived from the real size).** The cloth folded in half across and in four along its length, lying across the foot zone: footprint **`Wp/2 × Lp/4`**, height **8 layers**: duvet 8 × 0.03 = **0.24 m** (a compressed fold), bedspread 8 × 0.008 = **0.064 m**.

| Ref. bed | Duvet folded w × l × h | Bedspread folded w × l × h |
|---|---|---|
| 90 | 0.775 × 0.5375 × 0.24 | 0.75 × 0.50 × 0.064 |
| 100 | 0.80 × 0.55 × 0.24 | 0.80 × 0.60 × 0.064 |
| 120 | 0.90 × 0.55 × 0.24 | 0.90 × 0.60 × 0.064 |
| 140 | 0.975 × 0.5375 × 0.24 | 1.00 × 0.575 × 0.064 |
| 160 | 1.00 × 0.55 × 0.24 | 1.00 × 0.60 × 0.064 |
| 180 | 1.10 × 0.60 × 0.24 | 1.10 × 0.60 × 0.064 |

  Visible fold layers (staggered edges, one rounded fold side, ripple ≤ 3 mm), no skirt, min y = 0, origin bottom-centre, triangles ≤ 6 000, same material and textures as the draped model. The folded footprint fits **the host of the member's own reference bed** (and every host at least `Wp/2 − 0.04` wide and `Lp/4 − 0.04` deep). It does **not** fit every bed: see the table below.
- **Placement.** Folded state is a layer-0 guest (like the draped one) at the **foot zone**: support foot edge at `bbox.zmax`, centred across, seat plane. A throw (layer 1) lying on it is lifted by its height; pillows are not near it.
- **Where a folded model fits (honest table).** The folded footprint must pass the host overhang rule (`folded width ≤ host.w + 0.04`; B1 hosts are `Wm + 0.04` wide, so the limits are 0.98 on the 90 bed, 1.08 on the 100 bed, 1.28 on the 120 bed and so on). Duvet folded widths `Wp/2` are 0.775, 0.80, 0.90, 0.975, 1.00 and 1.10 (refs 90 to 180); bedspread folded widths 0.75, 0.80, 0.90, 1.00, 1.00 and 1.10.

| Member (folded width) | 90 bed | 100 bed | 120 bed and wider |
|---|---|---|---|
| duvet ref 90 to 140 (0.775 to 0.975) | fits (the 140 by 5 mm) | fits | fits |
| duvet ref 160 / 200×220 (1.00) | **refused** | fits | fits |
| duvet ref 180 / 220×240 (1.10) | **refused** | **refused** (by 1-2 cm) | fits |
| bedspread ref 140, 160 (1.00) | **refused** | fits | fits |
| bedspread ref 180 / 220×240 (1.10) | **refused** | **refused** | fits |

  So a **220×240 duvet on a 90 or 100 bed, a 200×220 duvet on a 90 bed** and the matching bedspread cases are **refused with `fold-fit`**: the owner's answer "a too-large size is shown folded" cannot be honoured for them with the model as specified. **Default: refuse with a clear notice.** The optional exception (owner question 6): allow the folded model in a **second orientation, rotated 90°** (0.60 × 1.10, lying along the bed; its width `Lp/4` ≤ 0.60 and its depth `Wp/2` ≤ 1.10 fit every B1 bed), with an explicit exception in the rotation rule of §5a.5. The model itself does not change.
- **Automatic rule (§5a.5, rev 11).** At placement, pick and replace: draped iff the draped member fits the host (footprint, vertical `seat − down ≥ 0.02` and the undersize bound `DRAPE_UNDERSIZE_MAX`); otherwise folded iff the folded footprint fits the host; otherwise refused with `fold-fit` (notice `editor.bedding.tooLow`). Validation accepts `fold = true` on any host that takes the folded footprint, and a draped guest that should be folded is a `fold-required` BLOCK (a WARNING when saved before).
- Receipt keys: `fold {glb, w, l, h, layers, layerT, sha256}`; the importer measures both GLBs and runs the same budgets on the folded one.

**4.2a.7 Throw (`battaniye`): folded stacks, never draped** (unchanged from rev 9)
- Footprint, `nominalSeat` and the fit-down pick are **unchanged** (large 1.30 × 0.57, small 0.65 × 0.45). Height rises: large **0.06** (3 layers × 2 cm), small **0.08** (4 layers × 2 cm).
- Visible layers: each upper layer inset by 8 mm on the open long side, so the open edge shows `layers − 1` ledges; the folded long side is one rounded roll (radius 1 cm); short ends open; the small throw is quarter-folded; top ripple ≤ 3 mm.
- It has no skirt, min y = 0, rests on the seat plane or on the duvet below (66-D layer lift = the duvet's thickness, §5a.8), and sits at the foot zone as before. Receipt `folds {layers, layerT, stagger}`; tests: height = layers × layerT within 1 mm, `layers − 1` ledges, footprint unchanged, ≤ 6 000 triangles.
- **Pillow** unchanged (0.70 × 0.50 × 12-14 cm, 2'li 1.42 wide).

**4.2a.8 Receipt, `recordCheck`, frozen drape file**
- The receipt of every duvet and bedspread records `realSize`, `refMattress`, `drape`, `support`, `restPlaneY`, the outer `{w, l, h}` measured from the exported GLB, and the `fold` block above.
- Assertions per product:
  - `Ds`, `Df`, `down` equal the formulas of §4.2a.3 within 2 mm; outer w = support w + 2 × `side`, outer l = support l + `foot`, outer h = thickness + `down`, each within 1 mm of the intent and of the GLB bbox;
  - support w in [Wm + 0.02, Wm + 0.03] and support l = Lm + 0.008 ± 5 mm; the head edge at `z0` ± 5 mm (support foot edge at `bbox.zmax`);
  - min y = 0 within 1 mm; bbox centred in x and z (|lo + hi| ≤ 0.002); the top cover's underside at y = `down` ± 1 mm; the hem at y = 0 all around, sides and foot (rev 12: level, ripple 0; rev 11: `down − Ds` / `down − Df`, superseded);
  - the all-48-beds frame clearance: no skirt vertex inside a B1 frame box, ≥ 5 mm clearance (metal foot posts included, head end excluded);
  - UV continuity on the skirt (3D-to-UV area ratio within 2× of the top cover's median for ≥ 99 % of triangles);
  - folded model: footprint = `Wp/2 × Lp/4` and height = 8 layers within 1 mm, ≤ 6 000 triangles, min y 0;
  - 0 glass primitives; draped duvet and bedspread ≤ 20 000 triangles, base colour 2048 (duvet) / 1024, ORM and normal 1024, file ≤ 4 MB (folded ≤ 2 MB).
- **`drape-v1.json`** (frozen, generated by the generator from `bedding-sizes-v1.json`, which holds the table of §4.2a.2): per asset id `{ref, realSize, drape {side, foot, down}, fold {w, l, h}}`, with a `version`. The generator, the importer (which writes the Asset3D columns), the fit-matrix fixture and the engine tests all read this one file. A change to a number needs a new version, an importer re-run and a scene note (§5c risk 11), because stored y values encode `down`.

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
  - duvet `offsetZ = bbox.zmax − 0.66` (foot edge at `bbox.zmax`, half of the 1.32 cover). **Superseded in rev 9 and 10:** the guest origin is the centre of the outer bbox and the **support** foot edge is at `bbox.zmax` (§5a.7), so `offsetZ = bbox.zmax − Lt/2 + foot/2` with `Lt = Lm + 0.008` and `foot` 0.055: **zmax − 0.9765** for the 200 beds (sets 1, 2, 3, 5) and **zmax − 0.9265** for the 190 beds (sets 4 and 6). `offsetY` stays 0: the y comes from `supportGuest`, which sinks by `down` (§5a.2). **Pillows now lie on the duvet:** after `addBundle` places the members, the store calls `reseatSurfaceGuests` for the bed (§5b item 5), so the pillows rest at `seat + 0.055`;
  - `rotationDelta` 0.

**Tests**
- A web unit test runs `addBundle` with these offsets on all six sets in a test room. It asserts all members are placed, every SURFACE member binds to the bed,
  and there is **no `ITEM_OVERLAP` `surface-guests`** issue.
- A pure fit test (the bed × family test) asserts that the depth-contract spots are pairwise disjoint **except the pillow-over-duvet pair, which is exempt by the layer rule (rev 10)**, and fit on both axes. It covers the six sets **and** every B1 bed × every duvet/bedspread and pillow family (the "Üstüne ekle" spots).
- **`addBundle` is untouched by 66-D**: no pick; layering only through the `reseatSurfaceGuests` call after it (rev 10). The set offsets alone must keep the members fitting and disjoint, which is why the bed and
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
     - duvet and bedspread outer width in [W + 0.02, W + 0.03]; the pinned cover length (1.32) or bedspread length (1.90). **Superseded in rev 9 and 10** by the assertions of §4.2a.8: the interval applies to the support footprint (length `Lm + 0.008`), and the outer bbox equals support + drape; the folded GLB is measured with the same budgets;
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
  - every duvet and bedspread member on its own width and on the next-wider width (the pick boundary). *Rev 10: the fit matrix v2 of §4.2a.5 (1 329 rows), plus the frame clearance of all 48 beds (§4.2a.8); the renders show the skirt on the lowest bed `dosemeli-cerceve` and the highest `baza-kapitone`, and the folded model on a low host;*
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

**No flat bedding ships.** The tucked B2 of rev 8 (steps 4a) is not released, not even hidden or as a stopgap; the owner decided on 2026-11-14 to wait for the draping version (steps 4b-4f). Its prototypes and fixture are discarded.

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
- **Bundles:** `addBundle` is untouched (no pick, no layering). Sets rely on disjoint frozen offsets (§4.3). *Rev 10: `addBundle`'s own code stays untouched, but its y comes from `supportGuestDetailed`, which gains the drape sink (§5a.2), and the store re-seats the layers after it; the six sets are tested again (§5a.10 test 13).*
- **Hosts:** bedding is accepted only through a host's soft-host list. A `carriesItems` host such as a desk refuses a duvet.
- **Category spots** (orientation contract, §4): duvet and bedspread foot-aligned, pillow in the head zone, throw at the foot. *Rev 9/10: foot-aligned means the support footprint's foot edge at `bbox.zmax`; a folded duvet or bedspread sits at the foot zone; the drape rule, its call sites and its tests are §5a.*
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

### 5a Drape and fold rule in the engine and the editor (rev 10; architect review of rev 9 applied)
**The rule.** A bedding guest of layer 0 (duvet, bedspread) that carries a **per-asset drape** may exceed its host's top footprint **downward and outward only by its declared drape**. The engine uses the guest's **support footprint** (bbox minus the drape) for support, boundary and guest overlap, rests the guest `down` below the seat plane, and requires the rest plane to **equal** the seat plane. When the draped model would reach the floor, the guest is shown **folded** (a second model, §4.2a.6); it is refused only when even the folded model does not fit. The drape is never counted against the host, the walls, the openings, the structures, the neighbours or sibling guests, and it is counted vertically.

Code references are file:line on `origin/main` as read by the architect (534f7591) unless marked **66-D** (branch `feature/editor-bedding-fit`, 2dafc26e, not on main). Main also holds the soft-host v2 migration `20261112120000` since step 2.

**5a.1 Where the drape is declared: per-asset metadata, one additive migration (F5 option b)**
- **Why not a category table any more.** In rev 9 the drop was a constant per leaf. In rev 10 each real size has its own `down`, so the value belongs to the asset. The metadata also makes the drape explicit, which removes the `drapeOf` heuristic the architect found too loose, and it is the only safe way to let vendors sell their own bedding later (a vendor model has no metadata, so it never drapes).
- **Migration** `20261114120000_catalog_asset_drape` (name chosen at merge time so it sorts after every migration on main; the newest on main is `20261113120000_capture_evidence`). It is **additive: nullable columns on `assets_3d`, no backfill, no rewrite**:
  - `drape_version` smallint, `drape_side`, `drape_foot`, `drape_down`, `drape_ref_w`, `drape_ref_l` (double precision), six drape columns in all;
  - `fold_glb_url`, `fold_mobile_glb_url` (text), `fold_bounds_width`, `fold_bounds_depth`, `fold_bounds_height` (double precision), `fold_triangle_count`, `fold_file_size` (integer).
  - CHECKs: the six drape columns are all null or all non-null; `0 ≤ side, foot ≤ 0.15`, `0 < down ≤ 0.6`, `0.5 ≤ ref ≤ 2.5`; the `fold_*` columns are all null or all non-null and need the drape columns non-null.
  - Further CHECKs (rev 11): `drape_version ≥ 1`; `0 < fold_bounds_* ≤ 2.5`; `fold_triangle_count > 0`; `fold_file_size > 0`; `bounds_height IS NULL OR drape_down < bounds_height`. The range checks also reject NaN and Infinity (in PostgreSQL NaN sorts above every number); the migration reuses the finite-number helper of the recess migration (`genCategoryRecess.ts`) so the reviewers see the same guard.
  - **Rollback file** (main's convention, `apps/api/prisma/rollbacks/20261027190000_catalog_recess_metadata.sql`, `20261113120000_capture_evidence.sql`): a reviewed manual file **outside `migrations/`**, `apps/api/prisma/rollbacks/20261114120000_catalog_asset_drape.sql`, with a "Step 0 export" of the drape and fold columns and a guard that **refuses to drop while any `assets_3d` row has the drape columns set, or any stored scene holds `fold`**, until the owner acknowledges. The `DROP COLUMN`s are the last step. It ships with R-CV224's release or as its own release; both need the owner's go. Nothing else in the schema changes (no new table, no enum); the existing `assets_3d` triggers (`assets_3d_object_parent_*`) and the `repair_*` unique index are untouched by nullable additive columns.
- **Who writes it.** Only the catalogue importer (path B, `object` kind, §4.4) writes these columns from the frozen receipts and `drape-v1.json`. There is **no vendor or admin PATCH field in v1**, unlike `recessDepth` (`recess-metadata.dto.ts`). The importer also uploads the folded GLB through the normal R2 plan, derives its mobile variant (`derive-mobile.ts`) and measures its bounds.
- **Prisma shape**: `drapeVersion Int? @map("drape_version") @db.SmallInt`, the double columns `Float?`, the integer columns `Int?`, with the CHECKs documented in a `///` comment (they are not expressible in `schema.prisma`), as for `recessDepth`.
- **Plumbing** (read side, all additive): the asset selects in `designs.service.ts:993` (`currentValidatedAsset`) and `products.service.ts` (:327, :382, :613), the editor product DTO (`product.response.ts:162`) and `productDimsOf` (`productDims.ts:73`). `ProductDims` gains `drape?: {version, side, foot, down, refW, refL}` and `fold?: {width, depth, height}`.
- **`productDimsOf` sets them only from the strict-current VALIDATED asset** (as `resolvedRecessDepth`/`currentValidatedAsset` do), only when the product's category is `yorgan-nevresim` or `yatak-ortusu` and the asset bounds are present (the drape leaves; a vendor model has no metadata), and only if the drape **describes the bounds in use** (rev 11): with `geometricSize(source)` as `{width, depth, height}`, `|width − 2·side − (refW + 0.025)| ≤ 0.005`, `|depth − foot − (refL + 0.008)| ≤ 0.005` and `|height − down − thickness| ≤ 0.005` (thickness 0.055 for `yorgan-nevresim`, 0.010 for `yatak-ortusu`) *(rev 15: for `drape_version` 4 these formulas are replaced by the rules table of §4.2b.7; an unknown version fails closed)*, **and `source.asset.id === currentValidatedAsset.id`** (the web's displayed asset must be the strict-current one). Otherwise there is no drape and the product behaves as a flat one (fail closed, as for a vendor model). `drape` and `fold` are added to `CurrentValidatedSource` (`productDims.ts:17`) and to `currentValidatedAssetOf` (`recess.ts:47`). The parity test includes a case where the web shows an older version than the server. Server and web read the same source, so `drapeOf` cannot disagree; a parity test checks web and server `drapeOf` and `supportDimsOf` for every B2 product (F5).
- **`drapeOf(dims)`** (new pure module `packages/scene-engine/src/drape.ts`) is **host-independent**: it returns `dims.drape`. The host check of F9 is a refusal, not a silent no-drape (the signatures of `supportFootprintOf` and the choke points carry no host, and an unsunk drape model on a sofa would fail `footprint` anyway): a guest with drape metadata on a host whose category is not `yatak` or `cocuk-karyolasi` is an `ANCHOR_SURFACE` BLOCK `drape-host`, so an admin who adds a drape leaf to a sofa's soft-host list gets a refusal, not a skirt over the sofa front.
- **Listing size** is the outer bbox of the model (§4.2a.4). When a model is missing, `geometricSize` falls back to the listing size, but then no drape metadata is read (it needs the validated asset), so the fallback cannot produce a drape on listing dims.
- **Scene schema**: an optional `fold: z.boolean().optional()` on `PlacedItemSchema` (`scene-schema/src/index.ts:496-527`, next to the optional `params`). Absent means draped. A scene that carries it is guarded by a scene capability (§5a.1b), so an old client can never strip it silently.

**5a.1b Scene capabilities (R10-F1)**
- Main already guards optional scene additions with the capability mechanism: `packages/scene-schema/src/capabilities.ts` (`SCENE_CAPABILITIES`, `SCENE_CAPABILITY_FLAGS`, `FeatureFlagKey`, `requiredSceneCapabilities`), the `X-Scene-Capabilities` request header, `assertSceneCapabilities` (`designs.service.ts:707`, 409 `SCENE_CAPABILITY_REQUIRED` for the stored or the submitted scene), the web `SUPPORTED_SCENE_CAPABILITIES` (`editor.api.ts:263`) and `assertCopyFeatures` (`sharing.service.ts:195`, a `Record<SceneCapability, …>`, so a new key without an entry does not compile). `item-params-v1`, `item-host-v1`, `curtain-layers-v1` and `skirting-v1` use it. Rev 10's "an old client strips `fold` silently" was wrong for this repository.
- Two new keys, one feature flag:
  - **`bedding-fold-v1`**: a scene whose items have `fold !== undefined`. An old client would strip `fold` on save and turn a folded duvet into a draped one (a `base-height` BLOCK or a floating duvet on a low bed). `reseatSurfaceGuests` writes `fold` on load, so this reaches users who never touched the duvet.
  - **`bedding-drape-v1`**: a scene holding a draped duvet or bedspread. A load by an old client would float it (its re-support does not sink). The scene alone cannot know products, so the caller passes the ids of its drape guests, exactly as `recessedCeilingItemIds` does (`designs.service.ts:765`): a new pure `drapedBeddingItemIds(scene, dims)` in scene-engine, called by the server `catalogFor` and the web `productDimsOf` path.
  - **One flag**, `BEDDING_DRAPE_ENABLED` (default false), in `FeatureFlagKey`, `SCENE_CAPABILITY_FLAGS` (both keys map to it; the existing test asserts every key has a flag) and the API `env.schema.ts`; the web reads it the same way as the other flags. With the flag off, the engine treats a drape model as flat and `fold` is ignored and refused.
- Touchpoints in 4e: `capabilities.ts` (keys, flag map, the two clauses in `requiredSceneCapabilities`, the new argument), `designs.service.ts:707` and `:765`, `sharing.service.ts:195` (`assertCopyFeatures` entries), the web `SUPPORTED_SCENE_CAPABILITIES` and the `api-client` header docs, and the capability tests.
- Rollback (§5b item 11) stays: with B2 HIDDEN no stored scene holds either key.

**5a.2 Base height: rename so that every call site must adapt (F8).**
- `surfaceGuestBase(topY, depth = 0)` (`surfacePlacement.ts:11`) is **removed** for guests. Its recess use becomes `recessGuestBase(topY, depth)`. Every guest site calls the new `guestBaseY(topY, guestDims, item)` = `topY − down` for a draped guest, `topY` otherwise. Any call site that still **imports** the old name, including the 66-D branch at merge, **fails to compile**. The rename does not cover code that assigns `support.topY` directly (`layout/candidates.ts:461`, the `validation.ts:1182` comparison), so a **guard test** (in the style of `itemDims.guard.test.ts`) fails if any file other than `guestBaseY` and `restPlaneY` assigns a guest `position.y` from a `.topY` (R10-F7).
- Call sites: `surfacePlacement.ts:95` (`surfaceSpot`), `layout/candidates.ts:461` (it sets `y = support.topY` directly), `ceilingCheck.ts:64` (see 5a.4), `guests.ts:151`, `editor.store.ts:2607` (`supportGuestDetailed`, also used by `addBundle`) and `:3528`; **66-D**: `bedding.ts:67`, `beddingLayers.ts:30` and `:61`, and through them `beddingFit.ts:126`, `editor.store.ts:2294` and `:3161`, `guests.ts:157`, `candidates.ts:439`.
- The origin rule is unchanged (bottom-centre): the model's min y is the lowest hem, the engine places it at `seat − down`, so the rest plane (y = `down` in the GLB) lands on the seat plane.

**5a.3 Footprints: `footprintOf` stays; an explicit `supportFootprintOf` is added (F4).**
- `footprintOf` (`validation.ts:455`) is **unchanged**: the bbox at the item position, `cx/cz` = the position. This keeps the invariant that two existing sites rely on (`clampSurfaceGuest` `surfacePlacement.ts:127` and `layout/scoring.ts:225` override the centre).
- New `supportFootprintOf(item, dims, polygon)`: for a SURFACE item with a drape, support width and depth from `supportDimsOf` (`width − 2·side`, `depth − foot`) and the centre shifted `−foot/2` along the item's +Z (`dx = cz·sin θ`, `dz = cz·cos θ`, the `footprintCorners` convention). In every other case it equals `footprintOf` (a non-drape product, a folded guest, a non-SURFACE item).
- **Folded dims.** `ProductDims` is keyed by product id, so a folded and a draped copy of one product need different dims per item. **`itemDims(item, products)` is the single choke point**: it already feeds `placedEntryOf` (`validation.ts:914-921`), the support checks and the clamp. For an item with `fold = true` it returns the folded bounds `{width, depth, height} = fold` and no drape; for every other item it is unchanged. A folded guest is therefore judged on the folded bbox, and `supportFootprintOf` equals `footprintOf` for it.
- **Fold semantics (R10-F9).** `fold` on a product without fold metadata, or on a layer > 0 item (pillow, throw), is an `ANCHOR_SURFACE` BLOCK `fold-invalid`; `reseatSurfaceGuests` strips it on load, so it never persists invisibly. `itemDims` takes `Pick<PlacedItem, 'productId' | 'config' | 'params' | 'fold'>` (`itemDims.ts:61`); because the key is optional, a caller passing a narrower object would compile and ignore the fold, so `itemDims.guard.test.ts` is extended to fail on such a caller instead of trusting the type. `effectiveProduct` (the renderer's path) swaps the folded URLs (`fold_glb_url`, `fold_mobile_glb_url`) and drops `heightMap`, as the stretch branch does. The folded bounds come from `fold_bounds_*`, never from the listing size.
- **AI solver and mobile.** The AI layout files read `input.products.get(...)` directly, not `itemDims`, so the folded state is invisible to them; that is acceptable because the solver never places a folded guest. It must skip the host check of a placed folded guest. Mobile: the embed host is a WebView on the web bundle (`apps/mobile/src/embed`), so it follows the web capability; native mobile code shows product viewers and AR from `mobileGlbUrl`, `glbUrl` and `usdzUrl` (the draped model; **no folded USDZ in v1**). No native scene writer was found. The importer asserts that the mobile GLB's bounds match the primary within 2 mm, for the draped and the folded model (the editor may load the mobile tier, `modelTier.ts`), so the hem and the rest plane do not move against the engine's numbers.
- The **seven choke points that switch** to it: `placedEntryOf` for SURFACE entries (`validation.ts:914`; feeds `ROOM_BOUNDARY` :663, `OPENING_FRAME_COLLISION` :823-826, `STRUCTURE_COLLISION` :844, the surface-guests overlap :1257 and the clearance :1377), the guest argument of `itemSurfaceSupport` (`surfacePlacement.ts:25,31`), `clampSurfaceGuest` (:127, which clamps the support centre and converts back with `+foot/2` along +Z), `onTopSpot` in `guests.ts` (:125 the occupied list **and** the probe at :142-148, which the rev 9 list missed), **66-D** `beddingLayerItemOf` (`bedding.ts:160`), `beddingOnTopSpot` (`beddingFit.ts:119,121`) and `fitsHost` (through `supportDimsOf`).
- **`outerFootprintOf` is dropped.** The 2D plan (`FloorPlanView.tsx:398-405`), the 3D outline (`PlacedItemMesh.tsx:247`), `MeasurementOverlay.tsx:192`, `lowestCeilingOverItem.ts:28` and `ceilingFit.ts:45`/`verticalFit` already read the outer bbox from `dims`, which is correct (ceiling fit needs the outer height). The 2D plan therefore draws the **outer** bbox, the skirt included; the rev 9 statement that it draws the support footprint was wrong.

**5a.4 Seat-plane equality (F1) and reload (F2)**
- A helper `restPlaneY(item, dims)` = `item.position.y + down` (0 for a folded or non-drape guest), used by the editor and the server alike.
- **Validation** (`validation.ts:1172-1186`): for a layer-0 bedding guest **with drape metadata or `fold`** (draped or folded) the rest plane must equal the seat plane: `|restPlaneY − support.topY| ≤ SURFACE_BASE_TOLERANCE`, otherwise `base-height` BLOCK. A duvet saved at `y = seat` (floating `down` above the bed) is therefore a BLOCK on every B1 bed, which the wide seat range alone did not catch. The wide range `[0.05H, 0.95H]` stays only as the `sameBinding` fallback at :1182-1183, a WARNING, so a fraction edit never makes a saved design unsavable (task 63). The rest plane is used in **both** places that read y on the soft path. Pillows, throws (layers > 0) and flat layer-0 products without metadata keep today's range check, so 4e stays a no-op for them.
- **`resupportGuests`** (`ceilingCheck.ts:41-71`) is made layer-aware and moved into the engine as `reseatSurfaceGuests` (the algorithm of 66-D `reseatBeddingLayers`, `beddingLayers.ts:72`): lowest layer first, **layer 0 included** (so a bed replaced by one with another seat height re-sinks the duvet), each guest at `guestBaseY` and each upper layer at `beddingLayerY` over the lower ones it overlaps, fold-aware. It runs on every editor load (66-D `editor.store.ts:1193`), on `relevelForRoom` (`ceilingCheck.ts:101`) and in the server's `adaptForLoad`, so the server models the same load. Without it every reload would push the duvet back to `seat` and a pillow into it.

**5a.5 Rotation, state, vertical admission and reasons (F3, F7, owner answer 3)**
- **Rotation (F3).** A layer-0 bedding guest with a drape or a fold must share its host's rotation: `|wrap(guest.rotationY − hostRotation)| ≤ 1°`. Otherwise `ANCHOR_SURFACE` BLOCK, reason `drape-rotation`, or a WARNING when `sameBinding` and the product is unchanged. The editor snaps or disables rotation for these guests, and the AI solver skips the `+π/2` probe (`layout/candidates.ts:450`) for them. **Exception (only if the owner allows it, question 6):** a folded model in its rotated orientation (90°) is allowed. Tests: guests rotated 90° and 180° are refused (the rotated fold only when the exception is on); a pillow or throw is unaffected. The 180° limit of rev 9 §5b item 7 is gone.
- **Derived position (R10-F8).** A drape guest has one correct position: the foot flush, centred across (`beddingSpotLocal`). `clampSurfaceGuest` would let the support rectangle overhang the host by 0.02 (±2.75 cm across, ±5 cm along), which moves the side skirt into the frame (`hx = W/2 + 0.02-0.03`) or the foot skirt into the foot box. So the drag **snaps to the spot** (its position is derived), and validation treats an offset above 0.01 m from the spot as `drape-offset` (a BLOCK, a WARNING when `sameBinding`). A test drags a drape guest to the clamp limit and asserts the snap, and that a stored offset of 0.011 m is flagged.
- **State resolution (R10-F2, R10-F3)** `beddingStateOf(host, member)` (pure, used by the pick, the spot, `supportGuestDetailed` and `reseatSurfaceGuests`):
  1. `'draped'` iff **all** hold: the draped support footprint fits the host on both axes (§5a.7), `seat − down ≥ host bottom + 0.02` (`DRAPE_FLOOR_CLEARANCE`), and the **undersize bound** `host.w − supportW ≤ DRAPE_UNDERSIZE_MAX` and `host.d − supportL ≤ DRAPE_UNDERSIZE_MAX` *(rev 15: depth uses `host.d − (supportL + headOffset)`, `headOffset` from the version rules, §4.2b.4)* (a named constant, 0.12 m, exported to 66-D `fitsHost` and to validation; B1 gives 0.015 and 0.06). The bound stops an undersized member (the 90 duvet on a 140 bed, whose skirt would hang inside the mattress) from draping, for the pick, the AI solver and a bed replace alike. `drape_ref_w/l` is the natural source for it and for the consistency test of §5a.1.
  2. else `'folded'` iff the folded footprint fits the host at the foot-zone spot (the same overhang rule on both axes). **This is not true for every bed** (the table of §4.2a.6): a 220×240 duvet folded is 1.10 m wide and is refused on the 90 and 100 beds.
  3. else `null` (reason `fold-fit`).
  - Validation: a draped guest that fails the footprint, the vertical or the undersize test on a host where the folded model fits is a BLOCK with reason **`fold-required`** (a WARNING when `sameBinding`), which the editor resolves by setting `fold` at placement, pick and load, not a bare `footprint`; `drape-undersize` is the reason for the undersize case when the folded model does not fit either.
  - **Pick order** (`match` mode, 66-D `pickFittingMember`): the draped member of the host's width first; if none is draped-eligible (the matching size is HIDDEN, out of stock, not in the cached family, or the host is an ABO bed of another width), the shopper's chosen member shown folded if it fits, else the member with the largest folded footprint that fits, else `null`. It never falls to a smaller **draped** member. The user may force `'folded'` (the `fold` flag).
- **Reasons and the gate.** The internal reason `drape-floor` only selects the fold fallback; the user-visible reasons are **`fold-fit`** (even the folded model does not fit, e.g. the 220×240 duvet on a 90 bed), `fold-required`, `drape-undersize`, `drape-offset`, `drape-rotation`, `drape-host` and `fold-invalid`. They are members of the `SurfaceSupport` reason union (`surfaceSupport.ts:13`) on the soft-seat path only, returned **only when the guest has a drape** (gate: `drapeOf !== null`, so the engine change is a no-op for every other guest at runtime; at type level the union also widens `RecessSupportFailure`, `recessPlacement.ts:88`, and the `recessNotices.ts` `Record<string, string>` falls through to `null` unless mapped). `drape-host` (a BLOCK) covers a drape guest that reaches the `carriesItems` path or sits on a host outside `yatak` and `cocuk-karyolasi` (§5a.1). **`softSeatSupport` signature (R10-F10):** the exported `softSeatSupport` and `softSeatFraction` are also called by 66-D `fitsHost`, so the drape enters as an **optional trailing parameter** (`drape?: {down: number}`), not a new positional argument; 4e adapts that one 66-D call.
- **Notices (en and tr).** The drag preview builds `'editor.surface.' + result.reason` (`editor.store.ts:3529`), and the validation panel shows the BLOCK reasons, so **every reason has an en and a tr key**: `editor.surface.fold-fit` (tr "Bu yatağa uygun katlı boyut yok"), `editor.surface.fold-required` (tr "Bu yorgan bu yatakta katlı gösterilmeli"), `editor.surface.drape-undersize` (tr "Yorgan bu yatak için çok küçük"), `editor.surface.drape-offset` (tr "Yorgan yatağın ayak ucuna oturmalı"), `editor.surface.drape-rotation` (tr "Yorgan yatakla aynı yönde olmalı"), `editor.surface.drape-host` (tr "Bu örtü yalnızca yatakta kullanılır"), `editor.surface.fold-invalid` (tr "Bu ürün katlı gösterilemez"), besides `editor.bedding.tooLow` (no fitting member, tr "Bu yatağa uygun boyut yok"), `editor.bedding.folded` (info toast when the state was set automatically, tr "Yorgan katlı gösterildi") and `editor.bedding.foldToggle` (the guest-sheet toggle, tr "Katlı göster"). The English texts are written by the editor window.
- **Folded duvet over a bedspread (R10-F11).** Both are layer 0, so `beddingLayersDiffer` does not exempt them: a folded duvet at the foot zone lying on a draped bedspread is an `ITEM_OVERLAP` WARNING and both rest at the seat plane (an interpenetration of at most 1 cm). **Accepted as a documented v1 limit**; one test row asserts the WARNING. (The alternative, layer 0.5 for a folded duvet, is not taken.)

**5a.6 How collisions and clearance treat the drape (owner answer 4: clipping accepted, no warning)**

| Against | Treatment | Why |
|---|---|---|
| Its own host (`surfaceSupport` overhang ≤ 0.02, `surfaceSupport.ts:4,126-133`) | **Ignored**: the check runs on the support footprint | the skirt hangs outside by design |
| Room boundary (`ROOM_BOUNDARY`, `validation.ts:663`) and clearance to walls (:1377) | **Ignored** (support footprint) | a bed flush to a wall must stay saveable |
| **`OPENING_FRAME_COLLISION`** (`validation.ts:820-826`) | **Support footprint** from the hem y to the top: the skirt may clip an opening frame like a wall | a BLOCK would make a bed beside a window frame unsaveable |
| **`STRUCTURE_COLLISION`** (`validation.ts:839-852`) | **Support footprint**: the skirt may clip a column or beam | same |
| Neighbours, walkway, nightstands | **Ignored**: floor pairs, the walkway and the neighbour list are FLOOR-only (`validation.ts:1289`, `:1378-1398`) | cloth presses against furniture |
| Sibling guests (surface-guests overlap, :1257) | support footprints; the 66-D layer exemption stays | pillows and throws lie on the cover |
| Floor and ceiling (`VERTICAL_BOUNDARY`) | **Counted**: y is the lowest hem, height the full bbox | a skirt below the floor is a real error |
| The host bed's own bbox | unchanged; bedding never enlarges it | the guest is not a floor item |

The skirt (1.5-5.5 cm outside the bed bbox, plus the support footprint's rolled edge) visually clips into walls, frames, columns and nightstands. This is the documented v1 limit (§5c).

**5a.7 Pick and spots (66-D `bedding.ts`)**
- `beddingSpotLocal` (**66-D** `bedding.ts:36-45`): draped duvet and bedspread `z = host.depth/2 − guest.depth/2 + foot` (the support foot edge at the host bbox `zmax`); folded `z = host.depth/2 − fold.depth/2`; pillow and throw unchanged. With `beddingStateOf` it returns the spot of the state in use.
- `fitsHost` (:74-83): the guest footprint is `supportDimsOf(member)` centred at `spot.z + cz`, plus the state resolution; `pickFittingMember` (:93-116) keeps its algorithm; area and the width tie-break use the support dims. **It still picks by the reference mattress width** (§4.2a.5).
- `beddingSpot` (:52-68): y = `guestBaseY` (§5a.2).

**5a.8 Layer lift (66-D) and pillows on the duvet.** `beddingLayerY` (**66-D** `bedding.ts:137-152`) keeps its arithmetic. `beddingLayerItemOf` (:155-161) passes `y: item.position.y + down` and `height: dims.height − down` so `y + height` is the seat plane plus the cover's thickness also in the `y ?? seatY` branch; when the sibling's y is known `y + outer h` is already correct, so this matters only for the branch without y (F10, do not fix twice). A pillow on a **draped duvet now rests at seat + 0.055** (the cover reaches the mattress head end), on a bedspread at seat + 0.010; a folded duvet is at the foot and lifts only a throw. The pillow–duvet overlap is exempt by the 66-D layer rule (`beddingLayersDiffer`).

**5a.9 Server and deployment.** The server validates with the same engine through `catalogFor` → `productDimsOf`. The migration, the new asset columns in the selects and the engine change deploy **together** (web, API, worker/importer), in this order: `prisma migrate deploy` first (the explicit `select` lists at `designs.service.ts:993` and `products.service.ts:327,382,613` name the new columns, so the migration must run before the API image), then the API and the importer, then the web with the capability support. An API without the engine change would block a draped duvet with `footprint`.

**5a.10 Acceptance tests (engine and editor)**
1. `drape.test.ts`: `drapeOf` returns the metadata only for a validated asset in a drape leaf; `null` for a flat model, a vendor model, a throw, a pillow; inconsistent metadata is ignored; a drape guest on a sofa host is a `drape-host` BLOCK.
2. `footprintOf` is byte-identical for every product; `supportFootprintOf` equals `footprintOf` for every non-drape, folded and non-SURFACE item, and is offset `−foot/2` along +Z at 0, 90, 180 and 270 degrees for a drape guest.
3. Base height: a draped duvet is placed at `seat − down` (the member's own `down`), a folded one at `seat`; recess unchanged; no `surfaceGuestBase` export remains.
4. Validation on all 48 B1 beds × the member of the matching width: no `ANCHOR_SURFACE`, `ROOM_BOUNDARY`, `OPENING_FRAME_COLLISION`, `STRUCTURE_COLLISION` or `VERTICAL_BOUNDARY`; **the same guest saved at `y = seat` is a `base-height` BLOCK on every bed** (F1); at `y = seat − down` it is accepted; the sameBinding fallback is a WARNING.
5. Walls, frames, columns: a bed flush to a wall, a window frame or a column with the skirt crossing it validates; a support footprint outside the polygon is still a BLOCK.
6. State: on seat 0.414 every draped member is admitted; on seat 0.279 the 160 duvet is draped, the 160 bedspread and the 90 members are folded; a host too small for the folded footprint refuses with `fold-fit`; the forced `fold` flag is accepted and a draped guest that does not fit is a `fold-required` BLOCK. **Explicit-size table (separate engine test, not in the 1 329-row matrix):** the 12 sizes (6 per leaf) on the 90, 100, 140 and 180 B1 beds (48 rows) with the expected state (draped, folded or refused): equal is draped; too large is folded where the table of §4.2a.6 says it fits and refused (`fold-fit`) otherwise (200×220 and 220×240 duvets on 90, 220×240 duvet on 100, the matching bedspread cases); too small (the 90 member on 140 and 180) is folded, never draped; with the matching member removed from the family the pick never falls to a smaller draped member.
7. `pickFittingMember` parity with the fixture of §4.2a.5: **1 329 / 1 329** rows, the TS side built from outer dims plus the frozen `drape-v1.json`.
8. `beddingSpotLocal`: the support foot edge is at the host `zmax` for every member on its bed at four host rotations; folded spot at the foot; pillow unchanged.
9. Layers: a pillow over a draped duvet rests at `seat + 0.055` with the duvet's y known and unknown; the stack pillow over throw over duvet still stacks.
10. **Save and reload (F2):** save, reload and `relevelForRoom` leave the duvet at `seat − down`, a pillow over it at `seat + 0.055`, a throw over it at `seat + 0.055`, and a pillow over the throw over the duvet at `seat + 0.055 + throw height`; replacing the bed by one with another seat height re-sinks the duvet; the server's `adaptForLoad` gives the same result.
11. **Rotation (F3):** drape and folded guests rotated 90° and 180° are `drape-rotation` BLOCKs (a WARNING when saved before and unchanged); a pillow and a throw are unaffected; the AI solver proposes no `+π/2` drape guest.
12. `clampSurfaceGuest` with the off-centre rectangle stays within host + 2 cm on both axes and round-trips the position.
13. Web store: `addBundle` of the six sets (§4.3) places every member, binds every SURFACE member to the bed and raises no `ITEM_OVERLAP` `surface-guests` (pillow over duvet is exempt by layer); `supportGuestDetailed`, drag preview and replace give the same y and state.
14. Server parity (`designs-bedding.spec.ts` style): a design with a draped duvet, a bedspread and a folded duvet validates the same on the server; web and server `drapeOf`/`supportDimsOf` agree for every B2 product, **including a case where the web shows an older asset version than the server's strict-current one** (no drape, flat).
15. **Capabilities (R10-F1):** a scene with `fold` requires `bedding-fold-v1` and one holding a draped duvet requires `bedding-drape-v1`; a design write without the header is refused with 409 `SCENE_CAPABILITY_REQUIRED` (stored and submitted scene, product-derived ids as for `recess-ceiling-v1`); `assertCopyFeatures` has both keys; the flag test asserts both keys map to `BEDDING_DRAPE_ENABLED`; the web declares both in `SUPPORTED_SCENE_CAPABILITIES`. **Other:** a scene with `fold` parsed by the schema keeps it; `fold-invalid` on a flat product and on a pillow; the guard test of §5a.2 (no `position.y` from `.topY`); the `drape-offset` snap; folded duvet over a bedspread gives the WARNING; the `drape` consistency rejects a pair built for another bbox and an asset id mismatch; the `itemDims` guard fails on a narrower pick;

### 5b What the editor window (66-D owner) must agree to
1. **Order (F8, owner Q7).** The engine step 4e lands **inside the 66-D PR or after 66-D merges**, never in parallel on main: both edit `validation.ts` around 1132-1183, `softHost.ts` and the `surfacePlacement.ts` imports, and B2 ACTIVE needs both. The compile-time rename (§5a.2) forces adaptation. The editor window owns the rebase.
2. `footprintOf` is unchanged; the seven choke points of §5a.3 switch to `supportFootprintOf`. The editor window audits any other use of a guest's footprint; the drawing paths already use the outer bbox.
3. Every `surfaceGuestBase` site switches to `guestBaseY` (the compiler enforces it), including the AI solver's `y = support.topY` and `addBundle` (through `supportGuestDetailed`).
4. **State, reasons and UI:** `beddingStateOf`, the per-item `fold` flag and its toggle in the guest sheet, the reasons `drape-rotation`, `fold-fit` and `drape-host`, and the en/tr keys of §5a.5 in every path that shows `editor.bedding.noSize`. When a bed replacement makes the draped member not fit, the guest is shown folded automatically and refused only when the folded model does not fit. **Renderer and mobile:** the renderer, the mobile editor and the derivative cache pick the model by the item's `fold` flag (`fold_glb_url` / `fold_mobile_glb_url`), and `itemDims` and the selection box follow it (§5a.3); USDZ/AR has **no folded model in v1** (the draped model is used).
5. **Reload (F2):** `reseatSurfaceGuests` replaces `resupportGuests` and `reseatBeddingLayers` (the algorithm moves into scene-engine); the editor load, `relevelForRoom` and the server's `adaptForLoad` call it; the reload test of §5a.10 is part of 66-D's e2e.
6. **Rotation (F3):** snap or disable rotation for drape and folded guests; the AI solver skips the `+π/2` probe.
7. **The pick** adds the state resolution to `fitsHost`, keeps picking by the reference mattress width and keeps the modes and tie-breaks.
8. **Schema and data:** the optional `fold` on `PlacedItemSchema`, the migration of §5a.1, the new asset columns in the selects and the editor product DTO. The parity run of `pickFittingMember` against the 1 329-row fixture is run by the editor window once the engine step exists, and a vitest loads the fixture and `drape-v1.json`.
9. **66-D spec section 5** gets a rev 3 for all of the above.
10. **Documented limits:** the skirt clips into walls, window frames, columns and nightstands (accepted, no warning); the 2D plan shows the outer bbox; `cocuk-karyolasi` rail beds and ABO beds clip; an ABO bed with another mattress size gets a drape that was built for the reference mattress.
11. **One release and the rollback order (F8).** Web, API and the importer deploy the engine, the columns and the metadata together. **B2 goes ACTIVE only after 66-D and the engine step are live.** To roll back: first re-HIDE the B2 duvets and bedspreads, then roll back the engine; never deploy an engine without `drape.ts` while B2 is ACTIVE (every saved draped duvet would become a `footprint` BLOCK and re-support would float it).
12. **Capabilities (R10-F1):** the keys `bedding-fold-v1` and `bedding-drape-v1`, the flag `BEDDING_DRAPE_ENABLED`, `drapedBeddingItemIds`, `assertCopyFeatures` and the web `SUPPORTED_SCENE_CAPABILITIES` (§5a.1b). The web ships the capability support **before** B2 goes ACTIVE.
13. **State, bound, offset, fold semantics (R10-F2, F3, F8, F9, F10):** `beddingStateOf` with the undersize bound, `fold-required` and the other reasons with en/tr keys, the snapped position and `drape-offset`, `fold-invalid`, the `itemDims` pick and guard, `effectiveProduct`, and the optional trailing `drape` parameter of `softSeatSupport`.

### 5c Risks
| # | Risk | Mitigation |
|---|---|---|
| 1 | A vendor or other model in a drape leaf sinks or drapes wrongly | the drape is per-asset metadata written only by the importer; no metadata means flat; a drape guest on a non-bed host is the `drape-host` BLOCK |
| 2 | The metadata, the receipts and the generator numbers drift | one frozen `drape-v1.json` with a version, read by generator, importer, fixture and engine tests; receipt assertions |
| 3 | Skirt clips into walls, frames, columns, nightstands | accepted for v1 by the owner; no warning; a later `DRAPE_AGAINST_WALL` warning is possible |
| 4 | Real sizes are assumptions (the 120 bedspread 180×240, the edge allowance `c`) | listed in §4.2a.2 for the owner and vendor to confirm before the freeze; the formulas are generator parameters |
| 5 | A bedspread or duvet cannot be shown on a very low host | shown folded; refused only when the folded model does not fit (`fold-fit`) |
| 6 | Floating duvet from a missed code path | the seat-plane equality (F1), the compile-time rename (F8), tests 3 and 4 |
| 7 | Reload undoes the sink or the layer lift | `reseatSurfaceGuests` (F2) and the reload test |
| 8 | Skirt mesh and second GLB grow the import | budgets per asset (20 000 and 6 000 triangles, 4 and 2 MB); the folded GLB is simple; the count of GLBs is 72 draped + 72 folded |
| 9 | Skirt intersects a B1 frame or post; texture stretch | all-48-beds frame test and the UV continuity test |
| 10 | The listing size shows the outer bbox, not the retail size | the retail size is in the name, family label and description |
| 11 | A scene with `fold` or a draped duvet meets an older client, or a drape number changes | the scene capabilities `bedding-fold-v1` and `bedding-drape-v1` make an old client's write a 409 `SCENE_CAPABILITY_REQUIRED` (it can neither strip `fold` nor float a draped duvet); an old **server** can still strip `fold` on re-save, hence the rollback rule of §5b item 11 (HIDE first); a `down` change is a new `drape-v1` version, a re-run and a scene note, because stored y values encode `down` and `base-height` would BLOCK or WARN |
| 12 | Drape assets imported before the engine is live | they stay HIDDEN; ACTIVE is gated on 66-D and the engine step (§8) |
| 13 | A per-item `fold` flag needs a scene-schema field and a capability | optional and additive, guarded by `bedding-fold-v1` and one flag; the cheaper fallback (a twin product, §4.2a.6) costs a second product per size and is not recommended |
| 14 | A size is refused where the folded model does not fit (200×220 and 220×240 duvets on the 90 bed, 220×240 on the 100 bed) | `fold-fit` with a clear notice; the optional rotated fold (owner question 6) removes the refusals |
| 15 | A folded duvet lies on a draped bedspread (both layer 0) | documented v1 limit: an `ITEM_OVERLAP` WARNING, at most 1 cm interpenetration |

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
| 4a | B2 `gen_bedding.py` tucked generator + params + pytest + fit matrix (commits 2940667b, 0c8c8155) | M | **done, never released; geometry superseded by 4b.** Pillow, material, receipt and importer-key parts stay |
| 4b | **B2 generator for real sizes, drape and folded models** (rev 10), see "Generator changes" below | L | §4.2a.3-8: formulas, outer = support + drape within 1 mm, rest plane, hems, frame clearance on 48 beds, UV continuity, budgets, folded models, `bedding-sizes-v1.json` and `drape-v1.json`, **fit matrix v2 (1 329 rows)**, prototype (the 160 and 90 duvet on `baza-kapitone` and `dosemeli-cerceve`, a bedspread, both folded states, both throws, one pillow) → owner look; `gen_textile.py`/`gen_common.py` unchanged |
| 4c | **Migration, importer, worker, mirror and api-client** (rev 11): `20261114120000_catalog_asset_drape` with its rollback file and CHECKs (§5a.1), the asset selects and DTO, the importer writing the drape and fold columns and uploading the folded GLB, see "Step 4c work items" below | L | scratch-DB migration with CHECK tests and a rollback-guard test; importer plan/apply/rollback incl. the folded GLB and its mobile derivative; the mirror copies the new columns; `pnpm --filter @keyif/api-client check` clean; g1a/g1b/g2a/g3a byte-identical; **no B2 product ACTIVE** |
| 4e | **Engine step** (§5a, §5b; editor window; **gates R10-F1 to F4 are in rev 11**): the capabilities of §5a.1b, `drape.ts`, `supportFootprintOf`, `guestBaseY` and the compile-time rename, rest-plane equality, `beddingStateOf`, `reseatSurfaceGuests`, rotation rule, reasons and en/tr keys, the optional `fold` on the scene schema, tests 1-6, 10-12, 14, 15 of §5a.10 | L | **lands inside the 66-D PR or after 66-D merges** (§5b item 1); a no-op for products without drape metadata; the 1 329-row parity after 4b |
| 4f | **66-D adaptation** (editor window): `beddingSpotLocal`, `fitsHost`, `beddingLayerItemOf`, `beddingSpot`, guest-sheet fold toggle, `addBundle` re-seat, tests 7-9 and 13 of §5a.10 | S | with or after 4e; 66-D spec rev 3 |
**Rev 15 steps (slab duvet, fitted sheet, frozen cloth meshes; §4.2b)**

| Step | Content | Size | Live effect | Acceptance |
|---|---|---|---|---|
| 4g | **Freeze the 6 duvet meshes**: produce the 4g receipts on the 4.2.3 image (one cold process per duvet added to the in-process pair), write the byte-canonical `frozen/cloth-drape-v1/*.bin` and `manifest.json` (mesh, envelope, params, sim-source hashes, image digest, licence), the loader and its tests, the manual re-bake gate script and README | S | none (repo only) | manifest committed; the loader reproduces counts; the re-bake gate run once on the image reproduces every hash; receipts committed |
| 4h | **`gen_bedding.py` reads the frozen duvet meshes** (replacing `cover_mesh` + `skirt_mesh` for the duvet), sha check, UV rescale per look, the smooth-cotton duvet looks (params), receipts with the measured drape and the §4.2b.1 gates as asserts and pytest; folded models, pillows, throws unchanged; the §4.2b.8 set-arrangement test | M | none (repo only) | 48 duvet assets pass the gates; byte-identical twice on the image; existing tests green; `gen_textile.py` / `gen_common.py` unchanged |
| 4i0 | **CV2-22 amendment:** a fitted-sheet leaf (name proposal `carsaf`, under the bedding parent next to `yorgan-nevresim`) and the soft-host v2 rules entry on `yatak` and `cocuk-karyolasi` with `slotKind` (§4.2b.6); the CV2-22 owner is informed; a new frozen soft-host file version | S (spec + frozen json) | none until the release | CV2-22 reviewers; fail-closed preflight covers the new leaf |
| 4i | **Fitted-sheet generator and products:** `fitted_sheet` moved into the generator (pure), 6 models per colourway (0.235, top-aligned), own material, receipts, params and ids; the frame-box sink gate (§4.2b.5) | M | none (repo only) | penetration 0 into the mattress, sink only below the mattress bottom on all four styles, ≤ 2 000 triangles, deterministic |
| 4j | **Data follow-up (no migration):** `drape-v1.json` v4 with the rules table (§4.2b.7), the drift check against the manifest, fixtures regenerated (fit matrix, explicit sizes, guard rows), importer accepting version 4 and the sheet rows, **and the `carsaf` overlay in `@keyif/catalog-manifest` (roles row with the `renoda-fixture` bottom-centre origin rule, canonical-leaf entry, public gate list; generated from `catalog-cv224-carsaf-v1.json`, its own sha pins, the CV2-22 overlay files unchanged): required, the importer's `mergedRoles` gate refuses carsaf records without it** | M | none (repo only; importer change ships with the next release but imports nothing HIDDEN-sensitive before 4k) | fixture drift tests; importer plan tests; parity JSON for the engine constant; overlay pin and merge tests, a carsaf record passes the gate |
| R-CV224 | **Release script** `ops/cv224-soft-host-deploy.sh` (§3.3) pins the migration set {`20261112120000_catalog_soft_host_v2`, `20261119120000_catalog_carsaf_leaf`} (plus `CV224_EXTRA_MIGRATIONS`); its post phase expects `yatak` / `cocuk-karyolasi` to hold the carsaf `to` rows and the other four hosts the v2 rows, and `carsaf` to exist HIDDEN; inverse order carsaf, v2, CV2-22 M2 | S | live (data only, no visible effect) | script dry run; read-back of the six host rows and the leaf; second deploy no-op |
| 4k | **Engine / editor (unowned, ClickUp z8tj1j079v):** `DRAPE_RULES_BY_VERSION` + parity test, unknown version fails closed, depth undersize with the head offset, the sheet guest (layer 0, no lift), `slotKind` swaps and the top-slot exclusivity, capabilities as §5a.1b | L | live (behind `BEDDING_DRAPE_ENABLED`) | §5a.10 tests updated; parity with the regenerated fixture |
| 4l | **"Nevresim takımı" set spec** (bundle of existing members, §4.2b.6 defaults) | S (spec) | none | owner approval |
| 4m | **Bedspread slab rebuild** (owner Q12, D23): new tune in the cloth script (duvet output byte-identical), Mac look round, server bake of the 6 bedspreads (two processes per width + a duvet 160 regression check), merge into cloth-drape-v1 with every duvet entry kept (`freeze.py manifest --keep-from`), re-pin `PINNED_MANIFEST_SHA256` and the frozen-set tests | M | none (repo only) | owner look; gates; byte-identical A/B; duvet regression equal |
| 4m-b | **Bedspread generator integration** (done in the repo, see "Step 4m-b as built" and D24; the centring deviation is open) (after the 4m bake): `gen_bedding.py` reads the frozen bedspread (like `frozen_duvet.py`, centring 0.010, height band 0.02-0.06), the pike/kapitone relief × 0.3 in the looks, the `yatak-ortusu` row in `drape-v1.json` v4 rules (head offset 0.55, margin 0.025 / 0.008, side / foot ≤ 0.35) and its assets, the importer / engine mirrors and parity fixtures, the fit matrix with bedspread families | M | none (repo only) | 24 bedspread assets pass; guard matrix parity OK; gates; receipts |

Order: 4g → 4h ∥ (4i0 → 4i) → 4j → (4k, unowned) → import (still HIDDEN) → ACTIVE (owner go). 4l and 4m run in parallel and do not block 4g-4j.

**Order**
- 0 → (1 ∥ 3) → 4b. *Rev 10: 4b and 4c can run in parallel with the 66-D work; 4e goes inside or after the 66-D PR; 4f follows 4e.*
- 2 starts after CV2-22 W0a merges and merges after W0b is live. Its branch stacks on the W0b branch: without M2 the fail-closed preflight (missing guest leaf) stops CI chain S1.
- 5 starts after CV2-22 W0a.
- 6 follows 4b and 5; 7 follows 6; 8 comes last. *Rev 10: step 4 now means 4b + 4c, and the B2 live step needs 4e and 4f as well (§8).*

**Which of 4b/4c and 4e can ship first (rev 10)**
- **Engine (4e) first is safe at runtime**: without drape metadata `drapeOf` is `null`, so every guest behaves as today (no tucked B2 asset exists in any catalogue); the soft-host, recess and 66-D tests stay green. It is not a no-op at type level (the removed `surfaceGuestBase`, the widened reason union), which is why it lands inside or after the 66-D PR and not in parallel on main (architect F8).
- **Assets (4b, 4c) first is safe only while they stay HIDDEN.** On an engine without 4e a drape model is wrong twice: its bbox exceeds the host by more than 2 cm a side (`footprint` refusal) and, if placed, it floats `down` above the bed. Frozen receipts, the migration and a HIDDEN import are harmless; **ACTIVE must wait for 4e + 4f.** The migration is additive, so it may ship before the engine.
- **Coupling is data only**: `drape-v1.json` (read by generator, importer, fixture and engine tests) and the fit-matrix fixture. A change to a number needs a new version of the file.

**Step 4c work items (R10-F5; file paths on `origin/main`)**
1. `packages/catalog-manifest/src/object-import.ts`: the record shape (primary, mobile, images) gets a `fold` record (primary and mobile) with its own object keys and sha256; `objectObjectKey` and the upload plan (`mobileKey` at :519, :547, :567) cover the fold keys; the plan counts and pins change.
2. `apps/worker/src/catalog-import/object.ts`: the measure and verify step (:253-262, which re-derives the mobile GLB from the primary) also measures the folded GLB and asserts its mobile derivative's bounds within 2 mm of the primary; the insert at :1190-1210 is a **named column contract** (`'assets_3d:object-recess'`), so add `'assets_3d:object-drape'` with the drape and fold columns, which keeps the `INSERT_COLUMNS` drift guard (`apps/worker/test/catalog-import.db-check.ts:467-483`, "the contract may only list real columns") valid.
3. `apps/worker/src/catalog-import/rollback.ts`, `report.ts`, and the object key list at `object.ts:998`: delete and verify the fold objects too.
4. **The live mirror:** `live-mirror-sql.ts` `SPECS.assets_3d` (:160-185), `live-mirror-input.ts` (:31), `live-mirror-plan.ts` (:311) and `live-mirror-write.ts` copy an explicit column list; add the drape and fold columns, or a mirrored catalogue silently loses every drape and fold and the B2 products behave flat there. Also `tools/ops/owner-import/snapshot.sql`.
5. Derivatives: `mobile-backfill.ts` keys on `mobile_glb_url IS NULL`; `fold_mobile_glb_url` is produced at import and may not be null (the CHECK of §5a.1 is all-or-none), and no backfill touches it. `usdz-backfill.ts` acts on the primary asset only (no folded USDZ in v1).
6. `packages/api-client`: the DTO change (`BatchAssetResponse`, `product.response.ts:151-165`, `currentValidatedAssetOf` at `recess.ts:47`) changes `openapi.json` and `schema.d.ts`; regenerate and commit both in 4c (`pnpm --filter @keyif/api-client check`: export, generate, `git diff --exit-code`). The change is additive and nullable, so old mobile and web clients ignore it.
7. **Row bumps that create asset rows without the new columns:** `object-promotion.ts` and `vendor-assets.controller.ts` create or promote assets; a new version of a drape product made through them would silently become flat and its placed duvets would turn into `base-height` BLOCKs. **Decision for v1: refuse vendor uploads and promotions into the two drape leaves** (`yorgan-nevresim`, `yatak-ortusu`; admin and importer only). `admin-assets.controller.ts:225` strips raw keys from the response and needs no change.
8. The migration, its rollback file and the CHECK tests (§5a.1), and the Prisma fields.

**Generator changes for step 4b (real sizes and folded models)**
1. `bedding-sizes-v1.json` (new, frozen): the real-size table of §4.2a.2 (per leaf and reference mattress: `Wp`, `Lp`, sales name, the edge allowance `c`), replacing the pinned `lengthM` and `overhangM` of `params-24b2.json`.
2. `gen_bedding.py`: `footprint()` computes support, drape and outer bbox from the table and the B1 bed (`Ds`, `Df`, `down`); the duvet and bedspread mesh gets the skirt profile sweep (top cover from `z0` to `zmax`, rolled edge, flare over 0.08 m, vertical panel, rounded hem, rounded foot corners, seeded ripple, hem at `down − Ds` / `down − Df`), UV continuity by unrolled path length, ≤ 20 000 triangles.
3. A second mesh per duvet and bedspread, the **folded model** (`Wp/2 × Lp/4`, 8 layers, staggered edges), written as `<assetId>.fold.glb` beside the draped GLB with its own bounds and triangle count, same materials; ≤ 6 000 triangles.
4. The throw becomes a folded stack (§4.2a.7); the pillow is unchanged.
5. Receipt: `realSize`, `refMattress`, `drape`, `support`, `restPlaneY`, `fold {glb, w, l, h, layers, layerT, sha256}`, and `drape-v1.json` generated from the table.
6. `fit_fixture` v2 (1 329 rows) derived from `drape-v1.json`, with `member_fits` on the support footprint plus the fold fallback; the pure frame-clearance, rest-plane, hem, UV and fold tests in `test_gen_bedding.py`; the drift pytest.
7. The room and studio renders show the skirt on the lowest and the highest B1 bed, and the folded model on a synthetic low host.
8. The existing B2 prototype outputs and the 1 200-row fixture are discarded.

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
| **Rev 10:** the migration 4c and the engine step 4e plus the 66-D adaptation 4f (§5a, §5b) merged to main and deployed together (web, API, importer) | B2 ACTIVE (duvet and bedspread) |
| 66-A ("Üzerindekiler", replace host check) | user flow; not a gate for import |

## 9. M9 / detector, and out of scope
**M9 / detector**
- No new detector classes. The detector already has `bed` and `cushion`, and the 100-class plan has no bedding.
- `textiles.throw` → `battaniye` comes through CV2-22 §6.2.
- Note for M9 (renoda-m9-23), sent when B1 lands on a branch:
  - a matched `bed` should prefer undressed beds, then offer a SET;
  - bedding is never auto-placed from a scan.

**Out of scope**
- ~~Overhanging drape (round 2)~~: **in v1 since rev 9** (§4.2a, §5a). Still out of scope: ~~cloth simulation~~ (in since rev 14 as a bake-once tool, §4.2b.2), any drape on sofas (throws never drape), a vendor or admin API for the drape metadata, a wall-contact warning for the skirt (owner: clipping accepted), several retail sizes per reference bed.
- Stretch (`ITEM_PARAMS`).
- Crib, bunk-bed and 70×140 kids' bedding.
- ~~Sheets as products~~ (rev 14: the fitted sheet is an asset, §4.2b.5); duvet inserts without a cover.
- Bundle quantities.
- Re-categorising ABO decorative pillows.
- Changing dressed ABO beds.

## 10. Owner questions
The 2026-11-10 answers are in §0a. The 2026-11-14 answers (drops accepted; sizes follow the sellable variants; fold instead of refusing; clipping accepted) are built into rev 10. The exact prices come later (Q5). **Open after rev 10** (each has a default that this spec already uses):
1. **Real sizes (§4.2a.2).** Confirm the six duvet and six bedspread sizes and the edge allowance `c` (0.04 / 0.02). The 120 bedspread, 180×240, is the one size not seen in a source (sources show 180×250). The duvet sizes mix yorgan sizes (155×215, 195×215) and cover sizes (the others). *Answered (owner, 2026-11-15): the size list is OK.*
2. **Folded model storage (§4.2a.6).** The recommendation (a second GLB on the same `Asset3D` row plus an optional per-item `fold` flag) costs additive columns, a scene-schema field and an importer/worker addition. The alternative, a twin product per size, needs no schema change but doubles the products and the SKUs. Which one? *Answered (owner, 2026-11-15): a second GLB on the same `Asset3D` row with the per-item `fold` flag.*
3. **Migration timing (§5a.1).** `20261114120000_catalog_asset_drape` is additive. Ship it with R-CV224's release or as its own release? (Owner go.) *Moot: 4c (#146) is merged to main; the migration ships alone.*
4. ~~**Duvet on the pillows.**~~ *Closed by D14 (rev 15): the duvet starts 0.55 m after the mattress head end and no longer reaches the pillows.*
5. **Order with the editor window (F8).** Recommended: the engine step 4e lands inside the 66-D PR or after it merges. Confirm with the editor window. ***Still open (2026-11-15).***
6. **A size too large for the bed (R10-F2).** The owner's earlier answer, "a too-large size is shown folded", **cannot be honoured for every bed**: the folded model (`Wp/2 × Lp/4`) is up to 1.10 m wide and the host overhang rule allows `host.w + 0.04` (0.98 on the 90 bed, 1.08 on the 100 bed). So the 200×220 duvet on a 90 bed, the 220×240 duvet on a 90 or 100 bed, and the matching bedspread cases (§4.2a.6 table) are **refused with `fold-fit`**; shown folded works elsewhere (e.g. 220×240 on a 140 bed). Which behaviour for the refused cases: (a) **refuse with a clear notice (the default of this spec)**, (b) allow the folded model **rotated 90°** (0.60 × 1.10, lying along the bed; it fits every B1 bed; costs one explicit exception in the rotation rule), or (c) swap silently to the member built for the bed (the current pick without an explicit choice)? Real sizes also mean the pick moves between sellable SKUs with different prices, and 66-D keeps an explicit size choice. *Answered (owner, 2026-11-15): refuse with `fold-fit` where the folded model does not fit (no rotated fold).*
7. **An undersized member (R10-F3).** A smaller size than the bed's (e.g. the 90 duvet on a 140 bed, or the matching size is HIDDEN) is never draped (the skirt would hang inside the mattress): it is shown folded if that fits, else refused. OK? *Answered (owner, 2026-11-15): an undersized member is shown folded (refused only if the folded model does not fit).*
8. **Capabilities (R10-F1).** Folded and draped bedding need the two scene capabilities and one flag, so the web with capability support must ship before B2 goes ACTIVE. OK? *Answered (owner, 2026-11-15): the capability-aware web ships before B2 goes ACTIVE.*
9. **Vendor bedding (R10-F5).** v1 refuses vendor uploads and promotions into the two drape leaves (admin and importer only), because a new asset version would lose the drape metadata. OK? *Answered (owner, 2026-11-15): vendor uploads and promotions into the drape leaves are refused in v1.*
10. **Defaults kept unless you object:**
12. **(rev 14) Bedspread look.** *Answered 2026-11-15:* rebuild the bedspread as a thin slab like the duvet (later round, step 4m).
13. **(rev 14) Fitted sheet heights.** *Answered 2026-11-15 (D17):* 6 per colourway, built to the 0.235 mattress.
14. **(rev 14) Frozen meshes location.** *Answered 2026-11-15:* in the repo with a hash manifest (no LFS).
15. **(rev 14) "Nevresim takımı".** *Answered 2026-11-15 (D18):* bundle of existing members with a matched colourway, price = sum, no set discount, width resolved at placement, a swapped slot leaves the set, 2 pillowcases ≥ 140 / 1 ≤ 120.
16. **(rev 15) Bedspread slab.** *Answered 2026-11-15 (D19):* drop 0.15-0.25 m, no turn-down, head end not under the pillows.
17. **(rev 15) Fitted-sheet leaf and colourways.** *Answered 2026-11-15 (D20):* leaf `carsaf` ("Çarşaf"), all 8 duvet colourways.
18. **(step 4m-b, OPEN) Bedspread centring.** The 4.2.3 bake of the 90 / 100 / 140 bedspreads is 0.0119 / 0.0115 / 0.0291 m off-centre, over D23's 0.010 (D24); they are not accepted under the spec. A relaxed centring (interim 0.030 in the code) would admit the 90 and 100 (they pass every frame gate at the engine placement) but not the 140 (hem 0.0485 < 0.05 there): re-tune and re-bake the 140 (or all three), drop it, or relax the hem gate too? Or ship only 120 / 160 / 180? Owner / architect.
19. **(step 4m-b, OPEN) Bedspread prices and e2e prices.** The e2e fixture's bedspread prices (1 100 / 1 250 / 1 500 / 1 800 / 2 100 / 2 400 TL) are placeholders; the real catalogue prices (and the 4 colourways) are the owner's (§6).
20. **(step 4m-b, OPEN) Bedspread on low hosts.** A bedspread hangs ~0.30 m (corner tips), so on a host with seat < 0.32 (`seat - down < 0.02`, the synthetic 0.279 hosts) it is shown folded, where the duvet (down ~0.097) still drapes. Accepted as the floor rule's consequence? (B1 beds are all >= 0.38, so no real B1 bed is affected.)

11. **(rev 12, owner question 9 in the rev 12 header) Idealised drop.** *(Answered by rev 14 for the duvet: the slab has a short drop and the fitted sheet covers the mattress.)* To hide the mattress and keep the hem level the model hangs 0.30 m (duvet) / 0.38 m (bedspread) on all sides, whatever the real size; a real 200×220 duvet would hang about 0.16 m on the sides of a 160 bed. The size stays in the name and description. Acceptable, or should the real sizes be changed (larger covers) so that reality matches the 3D?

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
| Architect (rev 9 review, F1-F12) and owner (2026-11-14), **rev 10** | **F1** rest plane equals the seat plane (`restPlaneY`), the wide range only as the sameBinding WARNING (§5a.4); **F2** `reseatSurfaceGuests` replaces `resupportGuests`, layer-aware, with the save/reload test (§5a.4, test 10); **F3** drape guests share the host rotation, `drape-rotation`, the AI skips +π/2 (§5a.5, test 11); **F4** `footprintOf` unchanged, explicit `supportFootprintOf` at seven choke points, `outerFootprintOf` dropped, the 2D-plan claim corrected (§5a.3); **F5** per-asset metadata, additive migration, `productDimsOf` from the strict-current asset, web/server parity test (§5a.1); **F6** `OPENING_FRAME_COLLISION` and `STRUCTURE_COLLISION` rows (§5a.6); **F7** the gated `fold-fit` reason on the soft-seat path, en/tr keys, `drape-host` (§5a.5); **F8** compile-time rename of `surfaceGuestBase`, 4e inside or after 66-D, rollback order (§5a.2, §5b); **F9** host category check (§5a.1); **F10** layer-lift note (§5a.8); **F11** versioned `drape-v1.json`, scene note (§4.2a.8, §5c); **F12** non-circular fixture (§4.2a.5). Owner: drops accepted, real retail sizes with the drape derived from the size (§4.2a.2-4), folded state on low hosts (§4.2a.6), clipping accepted, Q5 and Q8 defaults. Supersedes §4.2a and §5a-§5c of rev 9; step split 4b / 4c / 4e / 4f. **Pending review:** architect on §5a (rev 10) and web/editor on §5b | §0a, §4, §4.2a, §4.3, §4.4.4, §4.5, §5, §5a, §5b, §5c, §7, §8, §9, §10 |
| Architect (rev 10 re-review, R10-F1 to F12, APPROVE WITH CHANGES) and owner (2026-11-14), **rev 11** | **R10-F1** scene capabilities `bedding-fold-v1` and `bedding-drape-v1`, one flag, product-derived ids, `assertCopyFeatures`, web `SUPPORTED_SCENE_CAPABILITIES`, risks 11 and 13 and test 15 rewritten (§5a.1b); **F2** state resolution includes the footprint, the honest fold-fit table, default refuse with `fold-fit`, optional rotated fold as an owner question, Q6 rewritten (§4.2a.6, §5a.5, §10); **F3** `DRAPE_UNDERSIZE_MAX` 0.12 and the HIDDEN-match pick order (§5a.5); **F4** `drape` must match the bounds in use and the asset id (§5a.1); **F5** step 4c work items with file paths, vendor uploads refused (§7); **F6** rollback file, CHECKs, Prisma shape, migration order (§5a.1, §5a.9); **F7** guard test for `y = support.topY` (§5a.2); **F8** derived skirt position, `drape-offset` (§5a.5); **F9** fold semantics, `itemDims` and `effectiveProduct`, AI and mobile (§5a.3); **F10** seven en/tr notice keys, optional trailing `softSeatSupport` parameter (§5a.5); **F11** folded duvet over a bedspread accepted as a v1 limit with a test row (§5a.5); **F12** text fixes (§4.1 tops 0.48-0.52, Q6, risks, explicit-size rows). **No flat bedding ships** (§4.6, D8). **Pending review:** architect on the rev 11 changes of §5a, web/editor on §5b | §0a, §4.1, §4.2a.5, §4.2a.6, §4.6, §5a, §5b, §5c, §7, §10 |
| Owner (2026-11-14, feedback on the real 4.2.3 prototype renders: "the duvet shows the mattress sponge and the hem must hang the same all around, otherwise ugly; the rest is good"), **rev 12** | **D9** uniform idealised drop (duvet 0.30, bedspread 0.38), level hem, sponge hidden on every B1 style (§4.2a.9); the 0.36 King exception removed; `drape-v1.json` version 2; vertical edge seat 0.32 / 0.40, all members fold at seat 0.279; no schema or engine-code change; owner question 11 (idealised drop) | §0a D9, §4.2a.9, §10 |
| Owner (2026-11-14, confirmed the idealised drop D9; feedback "the cover is stuck to the base and the mattress, shapes underneath show; keep it close on top but give natural fullness at the sides and foot") + `CV2-24-drape-research.md`, **rev 13** | **D10** reach 0.075 / 0.055, belly-and-return profile, fold lobes, gathered corner, top and rim unchanged, level hem and drops kept, `drape-v1.json` version 3, frame clearance never below rev 12 (§4.2a.10); no 4c schema, engine or 66-D code change; open: reference photos (research Q1), P3 quilted top deferred | §0a D10, §4.2a.10 |
