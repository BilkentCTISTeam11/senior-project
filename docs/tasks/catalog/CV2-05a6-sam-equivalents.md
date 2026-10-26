# CV2-05a6 — Real-product equivalents for the 13 SAM 3D models

Date: 2026-10-26. Status: research and data only, no code, DB or storage changes.
Machine-readable result: `CV2-05a6-sam-equivalents.json` (same folder).

## Owner decision 2026-10-26

The owner accepted the table below with these three choices, approved:

1. **split-ac-indoor:** the 0.9 m option, Arçelik Mirror Prosmart 12550 indoor unit
   (837 W × 189 D × 302 H mm) → s 1.0658, final 0.895×0.176×0.298 m. Arçelik 12670 stays recorded
   as the alternative.
2. **water-heater-instant-3l:** stays the tankless Stiebel Eltron DHC-E 8/10 reference
   (0.183×0.111×0.338 m).
3. **tv-40-stand:** stays the Sony KDL-40HX850 with stand (0.906×0.298×0.554 m).

All other rows are accepted as listed.

## Original rule (owner, 2026-10-26)

Do not stretch the SAM 3D models and do not reject them by a percentage threshold. For each
model, find a real product of the same type, with published dimensions, and give our SAM object
that product's dimensions.

## Method

1. **Model proportions.** Each model has a single uniform scale, so only its W:D:H proportions are
   meaningful. Axes: width = X, depth = Z (front-back), height = Y. Current model dims are the
   input `modelDims` (metres).
2. **Candidates.**
   - The photo product first. For the 10 ABO photos, the photo file stem was mapped to the ABO
     `image_id` through `images/metadata/images.csv.gz` (for example `26/268381e4.jpg` →
     `61Z2lcnLoWL`). The listing was then found in `abo-listings.tar` by `main_image_id` or
     `other_image_id`. All 10 photos resolved to a listing. The metadata was downloaded to the
     scratchpad, treated as untrusted data and parsed with `python3 -I`.
   - Then 2–6 real web products of the same type per item, from manufacturer spec pages or
     large retailers (Turkish brands such as Arçelik where they fit). Only the standard web search
     was used, with no paid APIs and no fal.ai.
3. **Fit per candidate.** For each candidate: `q_i = model_i / equivalent_i`, then
   `s = 2 / (min q + max q)` (minimax relative error), `final_i = model_i × s` and
   `residual_i = (final_i − equivalent_i) / equivalent_i`.
4. **Choice.** I picked the candidate with the smallest maximum |residual| that is the same
   product type and has a believable size. ABO listing dims were sanity-checked: axis labels
   are often scrambled, so the mapping to W/D/H was chosen by plausibility and stated per item.
   One deviation from the smallest-residual rule: `bin-steel-50l` (simplehuman 7.2 % chosen over
   an AmazonBasics pedal bin at 6.9 % because of source quality, see item 3).
5. **Output.** `finalDims = modelDims × s`, rounded to 1 mm. This is what the model really
   measures in the catalogue. The equivalent's dims are recorded as the reference, together
   with the signed per-axis residual. No residual rejects anything.

**Scale note.** `scale` is relative to the *current* model dims (those already include one
earlier uniform scale). Apply `s` once to the current GLB (or set the bounding box to
`finalDims`). The two are the same because the scale is uniform.

## Summary

| id | equivalent | equivalent W×D×H (mm) | s | final W×D×H (m) | residual W/D/H | max |
|---|---|---|---|---|---|---|
| basin-countertop-rect | Ideal Standard Conca 60 vessel basin | 600×400×120 | 0.9512 | 0.571×0.420×0.115 | −4.9/+4.9/−4.1 % | 4.9 % |
| basin-pedestal | RAK Origin 650 basin + full pedestal | 650×535×835 | 0.9259 | 0.630×0.566×0.787 | −3.1/+5.7/−5.7 % | 5.7 % |
| bin-steel-50l | simplehuman 45 L rectangular step bin | 405×338×655 | 1.0267 | 0.376×0.362×0.667 | −7.2/+7.2/+1.9 % | 7.2 % |
| coffee-machine-espresso | De'Longhi ECP35.31 | 185×240×305 | 0.9250 | 0.181×0.254×0.287 | −2.0/+6.0/−6.0 % | 6.0 % |
| coffee-maker-drip | AmazonBasics MA-D03A (photo product, ABO) | 190.0×199.9×265.9 | 0.8158 | 0.188×0.197×0.269 | −0.8/−1.2/+1.2 % | 1.2 % |
| fan-tower | Alera FAN363 36" tower fan | 301.8×301.8×917.7 | 0.8962 | 0.323×0.324×0.851 | +6.9/+7.2/−7.2 % | 7.2 % |
| faucet-basin | Pfister Venturi LF048 4" centerset | 161.1×102.4×135.7 | 0.7061 | 0.155×0.100×0.141 | −4.0/−2.1/+4.0 % | 4.0 % |
| hob-ceramic-77 | htech HTK65760 77 cm ceramic hob | 770×520×41 | 0.9896 | 0.762×0.563×0.038 | −1.0/+8.3/−8.3 % | 8.3 % |
| hob-induction-portable | AmazonBasics C18-RK18W01B (photo product, ABO) | 290.1×329.9×65.0 | 0.9919 | 0.278×0.303×0.070 | −4.2/−8.3/+8.3 % | 8.3 % |
| split-ac-indoor | Arçelik Mirror Prosmart 12550 indoor unit (owner choice) | 837×189×302 | 1.0658 | 0.895×0.176×0.298 | +7.0/−7.0/−1.2 % | 7.0 % |
| toaster-oven | Arçelik MF 30 QBB AF 30 L mini oven | 505×402×322 | 1.1599 | 0.539×0.375×0.336 | +6.8/−6.8/+4.5 % | 6.8 % |
| tv-40-stand | Sony KDL-40HX850 with stand | 944×268×623 | 0.9891 | 0.906×0.298×0.554 | −4.0/+11.1/−11.1 % | 11.1 % |
| water-heater-instant-3l | Stiebel Eltron DHC-E 8/10 (tankless) | 181.0×104.8×360.4 | 0.8899 | 0.183×0.111×0.338 | +1.3/+6.2/−6.2 % | 6.2 % |

Unit conversions: 1 in = 25.4 mm (exact). All values in the JSON are metres.

## Per item

### 1. basin-countertop-rect (lavabo-dolabı / countertop basin; sits on a counter)
- Model 0.600×0.441×0.121 (D/W 0.735, H/W 0.202).
- **Chosen:** Ideal Standard Conca 60 cm vessel washbasin, SKU T3698. NBS Source, a
  manufacturer-verified listing:
  https://source.thenbs.com/product/conca-60-cm-vessel-washbasin/gMxmbZCjxLc8AJVg6Baz9A —
  600 W × 400 D × 120 H mm. The page's general info says H 110 mm. The fit is identical with
  110 because width and depth bind the scale.
- Other candidates (max |residual|): Ideal Standard Extra 60 600×400×125 (6.5 %); VitrA Equal
  600×450×165 (15.4 %); VitrA Geo 600×430×170 (18.1 %); VitrA Integra 600×465×190 (22.2 %).
  Most 60 cm countertop basins are 16–19 cm tall. The model is low, which only the thin-rim
  vessel types match.
- s = 0.9512 → **0.571×0.420×0.115 m**, residual −4.9/+4.9/−4.1 %.
- Photo: Open Images (CC-BY-2.0). The exact product cannot be identified.

### 2. basin-pedestal (lavabo, floor)
- Model 0.680×0.611×0.850 (D/W 0.90, H/W 1.25). The model is unusually deep for a pedestal basin.
- **Chosen:** RAK Ceramics Origin 650 mm basin and full pedestal (retailer Sanctuary Bathrooms,
  fetched): https://www.sanctuary-bathrooms.co.uk/rak-origin-650mm-basin-full-pedestal —
  650 W × 535 D × 835 H mm.
- Others: Ideal Standard Concept Cube 600 basin + pedestal 600×460×850 (14.1 %); Aquari Milan II
  550×435×870 (18.0 %).
- s = 0.9259 → **0.630×0.566×0.787 m**, residual −3.1/+5.7/−5.7 %. The height comes out at 0.787 m
  because the model's depth is large. The usual basin rim height is 0.80–0.85 m.
- Photo: Open Images (CC-BY-2.0). The exact product cannot be identified.

### 3. bin-steel-50l (kutu-sepet, floor)
- Model 0.366×0.353×0.650 (near-square footprint, H/W 1.78).
- **Photo product (ABO):** AmazonBasics automatic stainless steel bin 50 L, AB-50-29, item
  B07MJ9NSC2 (amazon.de). Listing: L 15.12 × W 12.16 × H 27.17 in = 384×309×690 mm. These are
  plausible product dims (a rectangular bin). Fit: max 9.6 % (12.6 % with W/D swapped).
- **Chosen:** simplehuman 45 L rectangular step (pedal) bin, stainless steel. The Vepa Bins
  listing https://www.vepabins.nl/en/choicer/201/5750325 gives 405 W × 338 D × 655 H mm, and
  Very (UK) lists 40.39×33.78×65.53 cm.
- Others: AmazonBasics 50 L pedal bin GF43050L, 16.7×14.7×25.9 in = 424×373×657 mm (6.9 %, retailer
  aggregator only). Brabantia Touch Bin 40 L, 435×302×727 (16.3 %). GF43050L scores marginally
  better (6.9 % vs 7.2 %). simplehuman was preferred because two independent retailer listings
  agree on its dims.
- s = 1.0267 → **0.376×0.362×0.667 m**, residual −7.2/+7.2/+1.9 %.

### 4. coffee-machine-espresso (küçük ev aleti, counter)
- Model 0.196×0.275×0.310 (D/W 1.40, H/W 1.58).
- **Photo product (ABO):** AmazonBasics Espresso Coffee Maker CM4677E-GS-BS, item B07T97G6TP
  (amazon.com.au). Listing: H 10 × L 7.52 × W 11.2 in. Read as W 191 × D 284.5 × H 254 mm.
  Fit: max 11.6 %. The SAM model is taller than the listing.
- **Chosen:** De'Longhi ECP35.31 manual espresso maker. Manufacturer page (fetched)
  https://delonghi.com/en/ecp35-31-ec-series-manual-espresso-maker/p/ECP35.31 gives "185x240x305".
  The De'Longhi Egypt page labels this as w x d x h (mm), and a Hong Kong retailer gives the same.
- Others: Sage Bambino 195×320×310 (7.8 %); De'Longhi Dedica EC685 149×330×303 (22.4 %);
  Dolce Gusto Piccolo XS 140×270×280 (15.8 %).
- s = 0.9250 → **0.181×0.254×0.287 m**, residual −2.0/+6.0/−6.0 %.

### 5. coffee-maker-drip (küçük ev aleti, counter)
- Model 0.231×0.242×0.330.
- **Chosen: the photo product (ABO).** AmazonBasics 5 Cup Coffee Maker with Glass Carafe,
  MA-D03A, item B071JM378P (amazon.in; https://www.amazon.in/dp/B071JM378P). Image `81BwWF7hi+L`
  = `9e/9e4f38bc.jpg`. Listing: L 7.87 × W 7.48 × H 10.47 in. Mapped to W 7.48 in (190.0 mm),
  D 7.87 in (199.9 mm) and H 10.47 in (265.9 mm), which are plausible product dims. The swapped
  reading fits at 4.9 %.
- No web alternative was needed: the photo product fits within 1.2 %.
- s = 0.8158 → **0.188×0.197×0.269 m**, residual −0.8/−1.2/+1.2 %.

### 6. fan-tower (vantilatör, floor)
- Model 0.360×0.361×0.950 (H/W 2.64; the SAM base is wide).
- **Photo product (ABO):** AmazonBasics 3-speed oscillating tower fan 45 W, FZ10-17KB, item
  B07SSCD71B (amazon.com.au): 9.45×9.45×30.12 in = 240×240×765 mm. Fit: max 9.6 %, which would make
  the fan 0.262×0.263×0.692.
- **Chosen:** Alera FAN363 36" 3-speed oscillating tower fan:
  https://www.living.fit/products/alera-36-3-speed-oscillating-tower-fan-with-remote — footprint
  11.88×11.88 in and max height 36.13 in (dealer sheets say W/D 11.88 in and H 36 in). That is
  301.8×301.8×917.7 mm.
- Others: Fakir TVL 120 S 400×400×900 (8.0 %, MediaMarkt TR; round numbers, possibly the box);
  Fakir TVL90BS 400×350×850 (10.8 %); Arçelik 16380 HKV 350×380×700 (17.6 %).
- s = 0.8962 → **0.323×0.324×0.851 m**, residual +6.9/+7.2/−7.2 %.

### 7. faucet-basin (batarya, mounted on a basin)
- Model 0.219×0.142×0.200 (W/H 1.10, D/H 0.71).
- **Photo product (ABO):** AmazonBasics AB-BF608-PC basin faucet, 4" centerset two-handle goose
  spout, item B07F2C56GV (amazon.ca). Listing: L 9.29 × W 4.25 × H 8.07 in. Read as
  236×108×205 mm. Fit: max 17.2 %. The values look like box or handle-span values and are suspect.
- **Chosen:** Pfister Venturi LF048 2-handle 4 in centerset bathroom faucet (retailer
  RelyOnPDI, fetched): https://www.relyonpdi.com/products/pfister-lf048vnbg — overall width
  6-11/32 in (161.1 mm), overall depth 4-1/32 in (102.4 mm), overall height 5-11/32 in (135.7 mm).
- Others: Pfister Pfirst LG48 144.5×122.2×131.8 (13.3 %); Delta Classic 2522LF (38.9 %); Cornerstone
  low-arc (45.1 %).
- s = 0.7061 → **0.155×0.100×0.141 m**, residual −4.0/−2.1/+4.0 %.
- Note: the photo shows a gooseneck spout but the chosen reference is a low-arc faucet. The
  proportions are what matter here, and a 14 cm high 4" centerset faucet is a believable size.

### 8. hob-ceramic-77 (ocak, counter, SURFACE item)
- Model 0.770×0.569×0.038 (D/W 0.74, H/W 0.049). This is deeper than any 77–80 cm hob found
  (those are about 0.65–0.68 D/W), and the thin height axis weighs heavily in the minimax fit.
- **Chosen:** htech HTK65760 (EG8360) self-contained glass-ceramic hob. Appliance 77.0×52.0 cm
  (W×D), confirmed by kueche24 and Kaufland. Height 4.1 cm is from kueche24 only. The page returned
  403 to a direct fetch, so the value comes from the search extract.
  https://www.kueche24.com/Htech-Htk65760-Eg8360-Glass-Ceramic-Hob-Self-Sufficient-78-Cm-4-Cooking-Zones-Touch-Control
- Others: Bosch PKN811BA2E, 802×522×45 mm, Bosch manufacturer data (12.7 %), a fallback if a
  manufacturer source is required. Beko HIC85402T 770×510×46 (14.9 %); CDA HC7621FR 780×522×48
  (15.9 %); Titus 70 cm 700×520×50 (18.3 %).
- s = 0.9896 → **0.762×0.563×0.038 m**, residual −1.0/+8.3/−8.3 %.
- Photo: Open Images (CC-BY-2.0). The hob is a counter SURFACE item: it sits in the worktop and
  the visible height above the worktop is only the glass.

### 9. hob-induction-portable (ocak, counter)
- Model 0.280×0.305×0.071.
- **Chosen: the photo product (ABO).** AmazonBasics 1800 W Portable Induction Cooktop Burner,
  C18-RK18W01B, item B07S2628R9 (amazon.com; https://www.amazon.com/dp/B07S2628R9). Image
  `915zCWZci+L` = `1b/1bd5d638.jpg`. The listing axis labels are scrambled (height 11.42, length
  12.99, width 2.56 in). The plausible reading is W 11.42 in (290.1 mm), D 12.99 in (329.9 mm) and
  H 2.56 in (65.0 mm), a normal portable induction plate.
- s = 0.9919 → **0.278×0.303×0.070 m**, residual −4.2/−8.3/+8.3 %.

### 10. split-ac-indoor (klima, wall)
- Model 0.840×0.165×0.280 (D/W 0.196, H/W 0.333; a slim unit).
- **Photo product (ABO):** AmazonBasics 1.5 ton 5-star inverter split AC, PBAC18K3INV101, item
  B07L44RRJY (amazon.in). Listing: L 988, W 315, H 235 mm, read as W 988 × H 315 × D 235 mm.
  Fit: max 11.7 %.
- **Chosen (owner decision 2026-10-26, the 0.9 m option):** Arçelik Mirror Prosmart 12550 wall
  split 12000 BTU, indoor unit. Source: Epey, a Turkish product and price comparison site, fetched
  2026-10-26: https://www.epey.com/klima/arcelik-mirror-prosmart-12550.html. Its İç Ünite fields
  are labelled explicitly: Genişlik 837 mm, Yükseklik 302 mm, Derinlik 189 mm. So the order is
  W 837 × H 302 × D 189, recorded as W 837 / D 189 / H 302. I did not find an official
  arcelik.com.tr spec page. Sibling models on the same chassis (12555, 09550) list the same dims
  on Epey.
- s = 1.0658 → **0.895×0.176×0.298 m**, residual +7.0/−7.0/−1.2 %.
- **Alternative kept:** Arçelik 12670 inverter split 12000 BTU, indoor unit. MediaMarkt TR
  (fetched) gives "İç Ünite (GxYxD) mm 998 x 345 x 212", that is W 998 × H 345 × D 212.
  https://www.mediamarkt.com.tr/tr/product/_arcelik-12670-12000-btu-inverter-split-a-enerji-sinifi-klima-beyaz-174346023.html
  → s 1.2346, final 1.037×0.204×0.346 m, residual +3.9/−3.9/+0.2 %. This is the closest
  proportion, but the owner preferred the 0.9 m size.
- Others: Arçelik 12470 HP 837×192×308 (7.7 %); Bosch multi-split wall unit 805×194×285 (10.2 %);
  TCL 9k 778×192×272 (11.4 %); Fujitsu ASYG09KGTE 834×215×270 (14.9 %).

### 11. toaster-oven (küçük ev aleti, counter)
- Model 0.465×0.323×0.290 (D/W 0.69).
- **Photo product (ABO):** AmazonBasics 6-slice convection toaster oven, AC25CEW, item B0846BX9NG
  (amazon.com). Listing 18.98×15.59×10.79 in, read as 482×396×274 mm. Fit: max 13.0 %.
- **Chosen:** Arçelik MF 30 QBB AF 30 L mini oven. Koçtaş lists H 32.2, W 50.5, D 40.2 cm:
  https://www.koctas.com.tr/arcelik-mf-30-qbb-af-mini-firin/p/5000467163. The arcelik.com.tr oven
  category page lists the same 30 L dims. Both were seen via search extract only, because Koçtaş
  returned 403 to a direct fetch.
- Others: Breville BOV800 470×369×282 (8.0 %); KitchenAid KCO124 432×406×287 (15.1 %); Arçelik SUF
  4000 MEB 600×478×290 (19.4 %).
- s = 1.1599 → **0.539×0.375×0.336 m**, residual +6.8/−6.8/+4.5 %.

### 12. tv-40-stand (televizyon, floor/furniture)
- Model 0.916×0.301×0.560. The SAM depth of 0.30 m is very deep for a 40" TV on a stand.
- **Photo product (ABO):** Eono (AmazonBasics) 40" FHD Smart TV, 40E20, item B082J7BJR9
  (amazon.de). Listing L 88.9 × W 55.4 × H 20.8 cm, read as W 889 × H 554 × D 208 mm. Fit: max
  17.7 %. It would shrink the TV to 0.745 m wide, which fails the 40" sanity check (about 0.90 m).
- **Chosen:** Sony Bravia KDL-40HX850. Sony Japan spec, with stand: 94.4 × 62.3 × 26.8 cm
  (W×H×D). https://www.sony.jp/bravia/products/KDL-40HX850/spec.html. Retailers agree. This is a 2012
  model with one of the deepest 40" stands found.
- Others: Panasonic TH-40D400A 902×238×569 (12.5 %); Panasonic TH-40H400H 909×226×573 (15.4 %);
  Samsung 40" 908×196×578 (22.6 %).
- s = 0.9891 → **0.906×0.298×0.554 m**, residual −4.0/+11.1/−11.1 %. This is the largest residual
  in the set. No current 40" TV has a stand about 30 cm deep, so the depth axis of the model is
  the outlier.

### 13. water-heater-instant-3l (termosifon, wall)
- Model 0.206×0.125×0.380 (D/W 0.61, H/W 1.84; a flat, tall unit).
- **Photo product (ABO):** Amazon Brand Solimo 3 L instant water heater, SOLWHI2019001, item
  B07VTC4TG9 (amazon.in). Listing 230 × 420 × 230 mm (H/L/W labels scrambled). Read as
  230×230×420. Fit: max 24.9 %. The square footprint may be the box.
- 3 L tank instant geysers are all about as deep as they are wide. Bajaj Shield Aerono 3L
  (150905) is 221×173×373 per Croma (17.0 %) but 202×220.5×373 per Bajaj's own shop (28.5 %).
  Crompton Hydrajet 3L 190×185×375 (23.2 %); Racold Altro i Plus 220×215×377 (26.8 %).
- **Chosen:** Stiebel Eltron DHC-E 8/10 point-of-use electric tankless (instant) water heater.
  Retailer PexUniverse (fetched):
  https://pexuniverse.com/stiebel-eltron-dhc-e-8-10-electric-tankless-water-heater — H 14-3/16 ×
  W 7-1/8 × D 4-1/8 in, that is 181.0 W × 104.8 D × 360.4 H mm. This is a discontinued model, used
  as a size reference only. The DHC-E Trend (202×109×360 mm, from the Stiebel submittal sheet,
  search extract only) fits about the same (5.9 %).
- s = 0.8899 → **0.183×0.111×0.338 m**, residual +1.3/+6.2/−6.2 %.
- **Subtype caveat:** the reference is a tankless instant heater, not a 3 L mini-tank. Only that
  form matches the flat SAM shape. If the owner wants the 3 L tank identity kept, use Bajaj Shield
  Aerono 3L (Croma dims). That gives 0.237×0.144×0.436 at 17 %.

## Uncertainties and notes for review

- **Thin axes dominate the minimax fit.** For hobs (height 38 mm) and TVs (stand depth), a small
  absolute error on the thin axis becomes a large relative one. The rule was applied as given.
  The TV result still passes the size sanity check (0.906 m wide).
- **Unverified heights or labels:** htech hob height (kueche24 search extract only); the Arçelik MF
  30 dims (Koçtaş and arcelik.com.tr via search extract); the De'Longhi w×d×h order (label from the
  Egypt site); simplehuman (retailer listings, model code not confirmed).
- **Photo product not chosen** for 8 of the 10 ABO items, because its listing proportions are further
  from the SAM model than another real product's. The photo product's dims and residual are given
  for each, so the owner can pick it instead. That would follow the "same product" principle at a
  larger residual.
- Size changes relative to the old fixed targets: basin-pedestal is now 0.630 wide (was 0.55);
  split-ac-indoor is 0.895 wide (was 0.80); water-heater is 0.183×0.111×0.338 (was
  0.25×0.20×0.38); faucet is 0.155×0.100×0.141 (was 0.16×0.15×0.20).
- Sources were only read. No paid endpoint, model API, DB, Redis, MinIO or ai-server was used.
  The ABO metadata lives only in the session scratchpad.
