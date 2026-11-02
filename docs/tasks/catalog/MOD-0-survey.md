# MOD-0 — Survey of live modular sofas and wardrobes (read-only)

ClickUp `z8tj1hu2e3`. Spec: [MOD-00](MOD-00-modular-configurator.md) §3.3, owner decision D7. Date 2026-11-02.

## Inputs
- **List:** the catalogue window's read-only export of live `main` 055bb664: 125 `moduler-kanepe` and 28 `gardirop`
  products, with dims, price and GLB URLs.
- **Assets:** only the 30 included products' mobile GLBs (1024) were downloaded with curl from the public
  `assets.renoda.app`, into a fresh scratch folder, and treated as untrusted data.
- **Writes:** no write to live, R2 or any DB.

## Method
- **Scripts** (`tools/modular-survey/`, run with local headless Blender 5.2, Workbench renders):
  - `inspect.py`: bounds, centring, and front and top views per GLB.
  - `sheet.py`: a labelled grid, or placed compositions.
  - `joins.py`: a pure-Python solver of the MOD-00 §3.2 connector maths, with the polarity check. It produces the test
    compositions.
- **Inclusion rule (D7):** a product is in only if it is known to be a module of a multi-piece series, from its name
  or source. Complete sectionals and single pieces are excluded without further analysis.
- **Output:** [MOD-0-survey.json](MOD-0-survey.json), with every product, the included/excluded reason, the module
  type from the render, the finish, the bounding box and the mapping check. Renders are in
  [MOD-0-renders/](MOD-0-renders/).

## Results
### Included: 30 products in 2 series
| Series | Pieces | Module types (visual) | Finishes |
|---|---|---|---|
| Stone & Beam **Bagley** "Sectional Component" | 26 | armless chair / loveseat / sofa; corner; wedge (chamfered corner); LAF/RAF sofa; LAF/RAF loveseat; LAF/RAF corner sofa (arm + built-in corner); LAF/RAF "sofa chaise" | Dove (all 13 types), Linen (8), Stone (6) |
| Alkove **Elvas** | 4 | armless single seat (beige, polka-dot), armless chaise (lime), "Alkove Modular Sofa" narrow armless seat (grey, 0.70 m; same tufting and cushion, Elvas membership to confirm) | one colour per module type |

### Excluded: 123 products
- 95 `moduler-kanepe` products are complete sectionals or single pieces: Andover, Edgewest, Emerly, Hoffman, St. Cloud
  settees and others.
- All 28 wardrobes are single fixed units (Mira, Morava and others); wardrobes belong to CV3-09 (D3).

### Geometry facts
- Every GLB is normalised: footprint centred on the origin, floor at 0, and the front along glTF +Z. This confirms the
  MOD-00 frame assumption.
- Backs are a straight line at −d/2, so back-edge connectors align modules of different depth. The Bagley corner is
  11 cm deeper than its sofas, which matches the real product.

### Join tests (MOD-00 §3.2 maths, rendered)
| Test | Result |
|---|---|
| A — Bagley straight: LAF loveseat + armless chair + RAF loveseat | clean |
| B — Bagley L right: LAF sofa + corner + RAF loveseat (leg rotated −90°) | clean |
| C — Bagley L left: the **same corner product rotated**, LAF loveseat + corner + RAF sofa | clean |
| D — Bagley L: LAF corner sofa + RAF loveseat | clean |
| E — Bagley L with wedge | clean |
| F — Bagley Linen straight | clean geometry; see the finish mismatch below |
| G — Elvas: seat + seat + chaise + narrow seat | clean; open ends (no arms) |

No visible gap or overlap above 1 cm was found in any test. The polarity rule (LEFT↔RIGHT; corner FRONT↔LEFT)
produced the correct orientation in every case.

## Findings that change the spec (applied in MOD-00 rev 2.2)
1. **Name ≠ arm side.** "Left-Facing" means arm-left for the Bagley sofa and loveseat. But the "Left-Facing Sofa
   Chaise" has its arm on the **right**: "left-facing" names the open lounge end. The module type must be set from
   the render, per product, at authoring time, never from the name.
2. **Corners need no mirroring.** A corner whose open faces are LEFT and FRONT, with FRONT mating LEFT, serves both
   L hands by rotation (test C). The `mirrorModule` requirement is dropped. Corner sofas (arm + built-in corner) are
   a module type of their own.
3. **The finish footprint check works and rejects 3 products.** Bagley Stone armless chair (8.2 cm), Linen armless
   loveseat (2.7 cm) and Linen armless sofa (13 cm) differ from their Dove nominal and cannot map as finishes. The
   other 23 Bagley mappings are within 1 cm.

## Gate (MOD-00 §3.3: ≥ 2 series with an end unit and a seat on a shared profile, joining cleanly)
- **Bagley passes clearly.**
  - Dove covers all 13 module types: straight, L right, L left, corner sofa, wedge.
  - Linen gives straight and the wedge L.
  - Stone gives the corner-sofa L.
- **Elvas joins cleanly but fails the written criterion:**
  - It has no end (arm) unit.
  - Each colour exists for only one module type, so a single-finish Elvas composition is only a row of identical
    armless seats.
- **Strict result: 1 of 2. No-go by the letter.** This goes to the owner (questions below).

## Other observations for the owner
- **Prices are inconsistent across pieces and finishes.** Examples: the Bagley armless chair Dove costs 49,450 TL
  while the RAF loveseat Dove costs 30,050 TL; the LAF loveseat costs 64,650 TL in Dove and 42,850 TL in Linen. A
  sum-of-modules price (D5) shows this directly; a Bagley L costs about 140–190k TL. This is catalogue data, not MOD
  logic.
- The ABO dataset's licence terms apply to these renders as to the catalogue itself; the renders stay in internal docs.

## Questions for the owner (Türkçe)
1. Kapıda kesin sonuç 1/2: Bagley rahat geçti. Elvas temiz birleşiyor ama kollu uç parçası yok ve her renkte tek modül tipi var. **Bagley tek başına v1 için yeterli mi?** Öneri: evet, v1 Bagley ile ilerlesin. Elvas sonraya kalsın.
2. Elvas istenirse **her modülün kendi rengi** (karışık renkli kanepe) desteklensin mi? Bu, spec'e modül başına renk seçimi eklemek demek. Öneri: şimdilik hayır.
3. Bagley parça fiyatları tutarsız (kolsuz tekli 49.450 TL, kollu ikili 30.050 TL). Toplam fiyat bunu açıkça gösterecek. **Fiyatlar katalog tarafında düzeltilsin mi, yoksa olduğu gibi mi kalsın?**

## Owner answers (2026-11-02)
"1. evet, 2. evet desteklensin, 3. olduğu gibi kalsın": v1 = Bagley only (D8), per-module finish supported (D9),
prices stay as listed (D10). Applied in MOD-00 rev 2.3.
