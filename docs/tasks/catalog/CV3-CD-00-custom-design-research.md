# CV3-CD-00 — Custom design beyond kitchens: users, supply, catalogue, order

Status: research, 2026-11-10. Input to the owner decision on the "Özel tasarım" hub. No code. Builds on
[CV3-00](CV3-00-custom-furniture-plan.md) (engine, runs, rate card, quote flow) and the style of
[CV3-05a5-market-options](CV3-05a5-market-options.md).

**Evidence caveat.** Web search found almost no published TL/m² rates for Turkish made-to-measure work: sources are
service marketplaces (Armut, user-submitted request ranges), retail listings (Koçtaş) and brand help pages. Every
TL figure below is labelled **[src]** (read from a page on the stated date) or **[guess]** (our estimate, to be
replaced by vendor interviews or the first rate cards). Fitting-out work in Turkey is quoted privately after a visit;
that itself is a finding.

## 1. Who uses it

| Persona | Why | What they need from us |
|---|---|---|
| End user (renter or owner, 25-50) | Wants a wardrobe/TV wall/vestiyer that fits an awkward niche, matches the room, and a price idea before calling workshops | Design in the scanned room, indicative range, send to 2-3 local makers, compare quote cards |
| Interior architect / designer | Draws these items for every project (boiserie wall, wardrobe wall, TV unit); sends drawings to a workshop; wants quick 3D for the client | Exact dimensions, parts/elevations/cut list (CV3-10), frozen request, `onBehalfOf` hook already reserved |
| Vendor: kitchen/furniture workshop (atölye, "mobilya imalat") | Has CNC/edge-banding, makes kitchen, wardrobe, TV unit, vestiyer, bathroom cabinet in the same shop | Structured request with sizes and finishes instead of a phone photo; quote card |
| Vendor: carpenter / usta (marangoz) | Small jobs: shelving, cladding, box-ups; often no showroom | Simple rate card, region matching |
| Vendor: wall-panel / decoration installer | Boiserie, slat panels, upholstered panels, wallpaper, mouldings; sells per m² and per metre | Surface layout with quantities (m², metres, count) in the request |
| Vendor: door/stair/glass specialists | Custom doors, stair cladding, glass partitions | Later; opening-bound or stair-bound requests |

### 1.1 Turkish supply, as observed
- **Marketplace-driven.** Armut lists hundreds of local providers under "özel ölçü dolap", "gardırop yapımı",
  "TV ünitesi yapımı", "banyo dolabı", "duvar çıtalama", "lambri", "mobilya imalat" by district, e.g.
  [özel ölçü dolap](https://armut.com/hizmetveren/bomoproject-istanbul-basaksehir-ozel-olcu-dolap_83990484),
  [TV ünitesi yapımı](https://armut.com/ankara-tv-unitesi-yapimi), [banyo dolabı](https://armut.com/banyo-dolabi).
  Providers say they take the job from "keşif ve tasarım" through installation (Armut pages, read 2026-11-10).
- **Firm kinds:** (a) small ustas/marangoz; (b) mid workshops with 3D design software that show the design,
  materials and handle choices (one Nilüfer/Bursa maker states this on Armut); (c) kitchen/furniture companies with
  showrooms (also take wardrobe/vestiyer jobs; one Balıkesir workshop lists kitchen, gardırop, vestiyer, TV unit,
  bathroom cabinet as one custom offering); (d) retail brands whose listing pages say "özel ölçü için satıcıyla
  iletişime geçin" (Koçtaş marketplace sellers).
- **Process:** request -> keşif (site measurement) -> design/3D -> quote -> written contract (a Muğla provider states
  contracts in two copies) -> production -> montaj. Armut offers up to five quotes per request (page, 2026-11).
- **Lead times [src, thin]:** a Koçtaş seller states custom production of a sliding wardrobe about 40 days; another
  seller states a custom-made TV unit delivered within 15 days; an Armut review mentions install within 10 days
  (provincial, small job). **[guess]** 2-4 weeks for simple MDF carcass pieces, 4-8 weeks for kitchens and
  veneer/lacquer work.
- **Quoting units [guess, consistent with Armut pages]:** wardrobes and cabinets per m² of front or per running metre
  of width; kitchens per metre plus worktop; wall panels per m² (and per metre for mouldings); one-offs as a lump sum
  after the visit. Customers describe jobs by W x H x D and door type (Armut "Fiyat Hesapla" form asks exactly
  width, height, depth, door type).
- **Site survey:** normal for anything built-in; most quotes are "keşif sonrası kesinleşir". Our `siteSurveyRequired`
  flag fits; a scan-based sketch cannot replace the visit.
- **Price signals [src, user-submitted request ranges on Armut, latest data 2026-11-03, not verified quotes]:**
  Istanbul wardrobe jobs shown 5.500 TL (30x210x57 cm) to 125.000 TL (346x257 built-in); page average
  10.000-120.000 TL; 180x240x65 hinged 33.500 TL; 180x250x55 sliding 45.000 TL
  ([page](https://armut.com/fiyatlari/istanbul-gardrop-yapimi_673_34)). Istanbul wall cladding (çıtalama) page
  average 5.000-20.000 TL per job (requests 7.500-30.000 TL). A Koçtaş seller quoted 137.500 TL for a custom sliding
  wardrobe (size not stated). Treat as order-of-magnitude only: ranges are wide (10x), so a rate card with a +-
  spread of 25-30 % will be honest only after vendor calibration.
- **Retail contrast:** ready wardrobes 135x209 cm about 26.450 TL, ready TV units 150 cm about 3.500-4.300 TL,
  bathroom cabinet 65 cm about 10.700 TL (Koçtaş, 2026). Custom is priced against these.

### 1.2 International configurators: what they configure (not branding)
- **Tylko** ([FAQ](https://tylko.com/faq/articles/popular/how-much-customisation-is-possible)): width 30-450 cm in
  1 cm steps, height from 23 to 403 cm in 10 cm steps, 3 row heights, 4 depths (27/36/45/60 cm on the wardrobe), open/closed/semi-closed
  segments, split doors, drawers, overhead/low storage, rods, dividers, cable management. Price updates live.
  Lesson: **free width + discrete everything else + generated geometry**, exactly our template-range model.
- **IKEA PAX / planners:** fixed frame sizes (50/75/100 wide, 201/236 high, 35/58 deep), one door per 50 cm,
  interior fittings (KOMPLEMENT) per frame, corner units, planner pairs doors to frames. Lesson: **module grid +
  interior catalogue**; PAX is not custom-built, which is the gap made-to-measure fills (fill the awkward last 8-40 cm).
- **Reform** ([custom sizes](https://help.reformcph.com/en/knowledge/production-of-custom-sizes)): fronts and tops
  only; custom size limited to a single front or cover panel; cabinets not custom. Lesson: **surface/front-only
  customisation sells well**; pairs with the wall-surface generator below.
- **Kvik, Plusform, Cubbit, Mycs, Hem, Nordic-Knots-style:** searches returned no usable configurator pages in this
  run; not covered. Do not infer from names. Mycs/Tylko-class tools are known to be shelf/wardrobe parametric
  generators; confirm before citing.

## 2. Catalogue of custom-design types

Engine classes (from CV3-00): **A** = kitchen engine as-is (carcass modules on a wall run: `ConfigLine kind STORAGE`,
`moduleType` BOOKCASE/TV_UNIT/WARDROBE, interior grid CV3-09). **B** = new wall-surface generator ("surface layout":
a wall face with a rectangular grid of panels/mouldings/slats, openings and sockets cut out; parts list in the same
`Part` format). **C** = new freestanding parametric generator (single piece, own parameter set). Complexity S/M/L is
for the extra work after CV3-09 exists. Demand column is a **[guess]** from marketplace presence and trend
content unless a source is cited.

### 2.1 Storage and joinery

| Type | Key parameters / options | Price model, TL | TR demand | Fit | Size |
|---|---|---|---|---|---|
| Wardrobe, built-in (gardırop, dolap) | W, H (to ceiling), D 35-65; hinged vs sliding (sürgülü); door count by width; interior: rods, shelves, drawers, mirror; front/handle finish; ceiling-height top box | per m² of front or per metre; [src] 5.500-125.000 TL jobs; ~137.500 sliding quote; [guess] 8.000-15.000 TL/m of width | Very high: most common custom job | A (tall run on one wall, interior grid; sliding doors are a new front type) | M |
| Walk-in closet (giyinme odası) | 1-3 walls, L/U, open shelving, hanging, drawers/islands, lighting, glass doors | per metre of run + drawers | High in new builds | A with U-run; corners reuse kitchen corner logic | M |
| TV / media wall | Lower credenza (floating or floor), tall side units, open niches, back panel, cable holes, TV size, fireplace opt., LED | per metre + back panel m² | Very high (living room) | A (base+wall+tall run) plus B for the back-panel wall | M |
| Bookcase / shelving wall | W, H, D, shelf count/heights, back panel, doors on lower part, ladder rail | per m² of carcass | Medium-high | A (interior grid is the point of CV3-09) | S |
| Entryway / vestiyer / shoe cabinet | Bench, coat hooks, shoe tilt-out, mirror, tall units | per metre | High (small flats) | A (shallow D 30-40; hooks/bench = new parts) | S |
| Under-stair cabinet (merdiven altı) | Sloped side/top following stair rise, drawers, pull-outs | per job; sloped parts costlier | Medium (duplex, villas) | A + new `sloped top` panel type; needs stair geometry (LV track) | L |
| Window seat / built-in bench | W, D, H, lid or drawers, cushion, flanking tall units | per metre | Medium (bay/balcony, baza) | A (base module with seat top) | S |
| Home office / study wall | Desk run + wall shelves + tall units, cable grommets | per metre | Medium-high (remote work) | A (desk = base run, worktop finish) | S |
| Kids' room | Bunk/loft bed, desk, wardrobe, wall shelves | per piece | Medium | A for storage; bed = C | M-L |
| Bathroom vanity (banyo dolabı) | W, D 35-50, floating vs floor, drawers, basin cutout (own or vendor basin), mirror cabinet, humidity-resistant board | per metre; [src] ready 65 cm about 10.700 TL | High (renovations); water resistance needs vendor note | A (base run + CV2-09 recess for basin; wall unit = mirror cabinet) | S-M |
| Laundry / utility | Washer/dryer niche (slot), tall units, folding counter, hanging rail | per metre | Medium | A (appliance slots from CV3-06) | S |
| Open shelves / floating shelf set | Plank length, depth, bracket (hidden), count | per piece/metre | Medium | C (trivial) or A | S |

### 2.2 Wall treatments (surface layout generator, class B)

| Type | Key parameters / options | Price model, TL | TR demand | Fit | Size |
|---|---|---|---|---|---|
| Boiserie / moulding frames (boyalı çıta çerçeve) | Wall face, panel grid (frame count or W x H frame size), moulding profile/width, offset from ceiling/floor/openings, paint colour inside/outside, optional wallpaper/fabric inside | per m² of wall incl. paint, or per metre of moulding; [guess] 900-2.500 TL/m² installed; [src] Istanbul "duvar çıtalama" jobs 5.000-20.000 TL | High; strong trend (living rooms, entry, bedrooms) | B (no carcass; parts = frames) | M |
| Wainscoting / half-height panel (lambri) | Height (80-120 cm), flat/raised panel, rail + dado, top rail profile, material MDF/solid, paint | per m² or per metre of wall length | Medium-high | B (same generator, `heightFraction`) | S on top of boiserie |
| Slatted wood panels (ahşap çıta panel) | Slat width/gap/thickness, direction vertical/horizontal, wood veneer/PVC/MDF, backing felt (acoustic), full wall vs band, TV wall, ceiling extension | per m² of panel face; [src] retail products 640-1.750 TL/m² material only (Koçtaş, 2026-11, own arithmetic from list prices); installed [guess] 2.000-5.000 TL/m² | Very high: the dominant TV-wall/accent-wall look | B (a row of thin boxes; **instanced** for perf) | M |
| Upholstered / 3D panels (kapitone, 3D wall panels) | Panel size, tufting pattern, fabric/leather, headboard-wall use, gypsum/PU 3D tiles | per m² | Medium (bedrooms, shops) | B (tile grid, texture/relief by normal map) | M |
| Feature / accent wall | Combination: slat + paint block + wallpaper + niche + LED strip, a composition of regions on one wall | sum of regions | High | B (regions); CV2-02 surfaces already do finishes | M-L |
| Built-in niche (duvar nişi, TV nişi) | Recess W/H/D (drywall frame), shelves, lighting, finish | per niche | Medium | B + opening-style subtraction; structural check for non-partition walls | M |
| Ceiling mouldings / cornice (tavan çıtası, asma tavan band) | Profile, step, LED slot | per metre | Medium | exists in part (CV3-04 cornice for runs); standalone = B on ceiling | S-M |

### 2.3 Other

| Type | Key parameters / options | Price model | TR demand | Fit | Size |
|---|---|---|---|---|---|
| Headboard wall / bed backdrop (başlık, yatak fonu) | Width, height, upholstered/slat/panel, side tables, wall lights | per piece or per m² | High (bedroom) | B (upholstered/slat) + A for floating side tables | M |
| Room divider / screen (bölme, paravan) | Frame, slats, glass, height to ceiling | per m² | Medium | C (reuses slat part generator) | M |
| Radiator cover (kalorifer petek kapağı) | Width of radiator, depth, perforated/slat front, shelf top | per piece | Medium (every TR flat has radiators) | C or A (a shallow base module; reuse stretch from z8tj1hpgxy) | S |
| Custom door (ölçü kapı, gizli kapı, sürgülü kapı) | Opening size, panel/flat/glass, hidden door in wall panel, sliding barn | per piece | Medium; hidden door in panelled wall is trending | opening-bound (CV2-04 openings) + B for hidden door | M-L |
| Stair cladding (merdiven kaplama) | Tread/riser material, nosing, balustrade | per step | Low-medium | needs stair geometry (LV); out of scope for now | L |
| Curtain boxes / pelmet (perde kutusu, korniş) | Length, depth, LED | per metre | Medium | C or run part | S |
| Fireplace surround / mantel | Dimensions, material | per piece | Low | C | S-M |
| Kitchen-adjacent: island/peninsula | - | - | - | already CV3-10 | - |

## 3. Recommended order after the kitchen

Reasoning: reuse (class A first, because CV3-09 already builds the interior grid), demand, and vendor availability
(the same workshop that quotes the kitchen quotes a wardrobe; a panel installer is a different, smaller supplier set).

1. **Wardrobe + TV/media unit + vestiyer as one "Dolap sistemleri" family on CV3-09** (class A). Highest demand,
   same vendors as kitchens, same rate card shape (per metre + per m² front + drawers). Wardrobe first, TV unit second;
   vestiyer/bookcase/study are template variations (S each). Sliding doors are the one new front type.
2. **Slatted wood panel / feature wall** (class B, first slice). The most visible, cheapest-to-quote trend, and it also
   solves the TV wall composition (slat back panel behind the TV unit). Parts count is small; needs instancing for
   performance and openings cut-outs (reuse `findFreeOffsetOnWall`/opening data).
3. **Boiserie / wainscoting** (class B, same generator, different part set). Cheapest to build once (2) exists
   (frames + paint regions); high Turkish demand; vendors = painters/decor installers, different from workshops, so
   the capability needs a second tag (see Q3).
4. **Bathroom vanity** (class A + CV2-09 recess). Small, frequent, uses the kitchen base module and sink recess;
   requires a water-resistance option and a basin product link.
5. **Headboard / bed backdrop, radiator cover, room divider** (class B/C small pieces) as a bundle of simple
   generators; upholstered panels fit with (3).
Later: under-stair and stair cladding (need LV stair geometry), kids' rooms with beds, custom doors.

**Hub design ("Özel tasarım").** One entry in the editor rail (replacing a separate Mutfak tool). It opens a hub
sheet/page: cards grouped **Mutfak / Dolap ve depolama / Duvar tasarımı / Diğer**, each card = image, one-line promise,
price hint ("tahmini aralık"), and "yakında" for unreleased types, driven by a server list
(`CustomDesignType` registry: key, group, tool id, capability tag, feature flag). Tapping a card opens that type's own
tool (kitchen tool today; "Gardırop" tool; "Duvar paneli" tool) with the same shell: wall selection, configure sheet,
cost panel range, "Teklif iste". One request path (QuoteRequest.subjectKind gets WALL_SURFACE and CONFIGURED_ITEM).
At phone width the hub is a vertical list of cards with 44 px targets. Existing designs show their custom items
under the same hub ("Tasarımımdaki özel işler"). Everything stays behind `CUSTOM_FURNITURE_ENABLED` plus one flag per
type.

**How each is implemented in the app (summary).**
- Class A types: new `ConfigLine` + templates (admin seed), a tool preset that picks the wall, tall/base/wall module
  palette, interior grid (CV3-09), rate-card keys. No new schema beyond `moduleType` values.
- Class B: new scene collection `surfaceLayouts?: Array<{id, wall edgeRef, region {u0,u1,v0,v1}, kind
  SLAT|BOISERIE|WAINSCOT|UPHOLSTERED|NICHE, params, finish ids}>` (additive, capability `custom-furniture-v3`), a pure
  `surfaceParts(layout, wallFrame, openings)` -> `Part[]` (reusing the CV3-00 Part format and `mergeMeshData`), a
  `SurfaceLayoutMesh` using instancing for slats, validation `SURFACE_OPENING_CONFLICT`, `SURFACE_OUT_OF_WALL`,
  and a quantity takeoff (m², metres, piece count) feeding both the estimate and the vendor request. Wall identity,
  reprojection and the capability guard already exist from CV3-01a/03.
- Class C: a small generator per piece with its own template (stored as `moduleType` FREESTANDING or a `kind`).

## 4. Open questions for the owner

| # | Question | Recommendation |
|---|---|---|
| Q1 | Is the order above right: wardrobe/TV/vestiyer -> slat panels -> boiserie -> vanity -> small pieces? | Yes; ask 3-5 Turkish workshops and 2 panel installers which jobs they actually get most before locking (a one-evening interview list). |
| Q2 | Merge CV3-09 "storage" and "Dolap sistemleri" scope, and put sliding doors in it? | Yes; sliding doors are the main wardrobe differentiator in Turkey. |
| Q3 | Capability model: one CUSTOM_PRODUCTION capability or tags per family (kitchen, storage, wall treatment)? | Add `capabilityKinds[]` tags under the same capability (kitchen, storage, wall-surface, door), so panel installers can be approved without being kitchen makers. Matching filters on the tag. |
| Q4 | Wall treatments priced per m² vs per piece? | Rate card gets `perM2Surface`, `perMetreMoulding`, `perPiece` keys; request shows takeoff quantities. Keep the "tahmini" rule. |
| Q5 | Who supplies materials (paint, panels) and do we model finishes as catalogue SURFACE products (CV2-02) or as line options? | Line options for the kit (consistent with the kitchen), but allow "boya rengi" to use the existing paint product palette for colour only. Revisit if vendors want their own SKUs. |
| Q6 | Include architects now (drawings: elevation per wall, takeoff)? | Keep as CV3-10; the surface takeoff and elevations are the cheapest deliverable and make wall treatments useful to architects first. Ask 2 architects whether an elevation PDF would be enough to send a workshop. |
| Q7 | Structural/regulatory: niches in load-bearing walls, wet-area cabinets, fire/humidity | Niche type only on walls flagged non-structural or with a vendor "keşif gerekli" warning; vanity templates carry a moisture-resistant board option; state "ölçü ve uygulama keşifte doğrulanır" on every request. |
| Q8 | Performance of slat/boiserie walls on phones (hundreds of boxes) | Instancing for repeated slats, merge static layout per wall (budget 4 draws/wall); measure on the reference iPhone in the same gate as CV3-02. |
| Q9 | Price transparency | Do not publish TL ranges for new types until >= 3 vendor cards exist; before that show a range from admin reference rates labelled "Renoda tahmini" and mark every rate [guess] internally. Collect real rates in vendor onboarding interviews. |
| Q10 | Notify M9 (curtains/doors)? | Per the existing rule: notify renoda-m9-23 when custom doors/curtain boxes ship. |

## 5. Source list
- Armut wardrobe pricing, Istanbul: https://armut.com/fiyatlari/istanbul-gardrop-yapimi_673_34 (read 2026-11-10)
- Armut wall cladding (çıtalama) Istanbul: https://armut.com/fiyatlari/istanbul-duvar-citalama_43916_34 (search snippet)
- Armut provider pages (özel ölçü dolap, TV ünitesi, banyo dolabı, lambri): see links in §1.1
- Koçtaş marketplace listings (custom lead times 15 and 40 days, ready prices): koctas.com.tr product pages, 2026
- Tylko FAQ: https://tylko.com/faq/articles/popular/how-much-customisation-is-possible
- IKEA PAX planning pages (Singapore/Netherlands/Philippines help articles, read via search 2026-11-10)
- Reform custom sizes: https://help.reformcph.com/en/knowledge/production-of-custom-sizes
- Not found: Plusform, Kvik, Cubbit, Mycs, Hem, Nordic Knots configurator details; TL/m² workshop rates.

## 6. Owner decisions (2026-11-10)
- **Q1 order:** accepted — after the kitchen: wardrobe + TV unit + vestiyer ("Dolap sistemleri", class A, with sliding
  doors; folds into CV3-09) → slatted wood panel (class B) → boiserie / wainscoting → bathroom vanity → small pieces.
- **Q3 capability:** one CUSTOM_PRODUCTION capability with type tags (`capabilityKinds[]`: kitchen, storage,
  wall-surface, door); quote requests match on the tag.
- **Q9 price:** show a "Renoda tahmini, bağlayıcı değildir" range from Renoda reference rates for new types (rates
  proposed by the orchestrator, approved by the owner, as for the kitchen); switch to vendor rate cards once 2–3 cover
  the region.
- **Q6 architect drawings:** stay in CV3-10, after the quote flow (CV3-07/08).
- Q2 (sliding doors in CV3-09) follows from Q1. Q4, Q5, Q7, Q8, Q10 recommendations stand until a spec revisits them.
