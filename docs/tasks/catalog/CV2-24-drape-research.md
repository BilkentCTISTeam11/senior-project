# CV2-24 drape research: real spread-out bedding, IKEA Kreativ public evidence, geometry proposals

Status: research note, 2026-11-14. No generator change. Context: owner feedback on the 4.2.3 prototype (rev 12): the draped duvet and bedspread look shrink-wrapped, the mattress corners and base show through.
Evidence labels used below: **[E]** read in a source, **[S]** only seen in a search snippet (page not read), **[I]** inference or general craft knowledge, not backed by a retrieved source.

Limits of this research (read first): the web tools available returned text, not images. Several retailer pages returned 403/429. No source gave a measured cross-section of a draped duvet. The silhouette descriptions in (a) are therefore partly **[I]**; the numbers that are **[E]/[S]** are the drops and sizes. Section (d) asks for 6-8 reference photos to settle the shape.

## Reference table

| # | URL | Shows | Read |
|---|---|---|---|
| R1 | https://www.hunker.com/2204107/designer-coded-bed-size-professional-staging-trick/ | Staging trick: buy one size up so bedding drapes most of the bed side; queen comforter 86-92 in wide vs 60 in mattress (13-16 in per side in theory), loft adds inches; sized-up king 102-110 in | E |
| R2 | https://www.saatva.com/blog/comforter-sizes/ | Comforter overhang 6-12 in, more over a box spring | S |
| R3 | https://hometosight.com/?p=160713 | Comforter 8-12 in per side, stops about at the box spring edge; coverlet stops at mattress edge or just below | S |
| R4 | https://southshorefinelinens.com/blogs/southshoreblog/king-comforter-dimensions | Reported (via a search summary, page not confirmed) as quoting 12-16 in overhang per side | S, weak |
| R5 | https://amerisleep.com/blog/?p=7056 | Duvet at least 12 in longer and 16 in wider than the mattress; thick mattresses need more width | S |
| R6 | https://www.allcottonandlinen.com/blogs/news/what-is-a-bedspread | Bedspread is floor-length, about 20-21 in drop on a standard queen frame; coverlet stops at mattress edge or a few inches below; matelasse = raised pattern, no batting. Recommended spreads: queen 102x118 in, king 120x118 in | E |
| R7 | https://www.wayfair.com/sca/ideas-and-advice/guides/what-is-a-bedspread-how-is-it-different-from-other-bedding-T23345 | Same size logic for bedspreads (mattress length + foot drop + 10-20 in if tucked over pillows) | S |
| R8 | https://southshorefinelinens.com/blogs/southshoreblog/hotel-style-duvet-cover | Qualitative: generous drop reads hotel-like; cover too close to insert size makes fill clump and corners pull; too large sags and loses its line | E |
| R9 | https://www.houzz.in/magazine/13-ways-to-have-a-bed-worthy-of-a-five-star-hotel-stsetivw-vs~74768679 | Hotel-bed styling page. The hotel-style figures (6-10 in, 10-15 in per side; do not drape to the floor) came from a search summary across several guides and are NOT confirmed on this page | S |
| R10 | https://www.crateandbarrel.com/bed-and-bath/duvet-insert-guide/1 and https://www.wayfair.co.uk/sca/ideas-and-advice/guides/duvet-buying-guide-T4208 | Duvet insert construction: baffle box (internal walls let fill loft fully), gusseted edge walls add height; fill power 600-700 typical | S |
| R11 | https://forums.cgarchitect.com/topic/80094-critique-help-photo-real-fabrics | CG critique: photoreal fabric is hard; the large duvet fold near the pillows often renders deflated | S |
| R12 | https://delorean.daz3d.com/blog/back-to-basics-modeling-a-blanket-and-pillow-using-cloth-simulations-in-blender | Blender blanket drape: about 50x50 cuts, a straight drop lies flat, so rotate 45-70 degrees and use short sims; long sims flatten wrinkles | E |
| R13 | https://blenderartists.org/t/best-way-to-model-a-duvet/591201 | Model a duvet as a series of long pillows joined at the edges; cloth sim or shrinkwrap alternatives | E |
| R14 | https://lesterbanks.com/2020/02/how-to-add-cloth-details-with-blenders-cloth-brush/ | Sculpting wrinkles with Blender's cloth brush (offline authoring route) | S |
| K1 | https://www.ingka.com/?p=161472 | Ingka newsroom, Dec 2024: "Dress the Bed" personalises bedding setups; duvet + accent pillow combinations (UK, US, CA); 29 markets | E |
| K2 | https://news.europawire.eu/ikea-kreativ-introduces-new-features-for-personalized-bedroom-design-empowering-better-sleep/eu-press-release/2024/12/11/10/00/43/145459/ | Same press release: users "visualize how different bedding sets will look and feel"; says nothing on variants vs placed objects | E |
| K3 | https://retailtechinnovationhub.com/home/2024/12/10/new-ikea-kreativ-experience-goes-live-with-focus-on-personalised-and-authentic-spaces-that-support-better-sleep | Trade summary of K1; AI rules engine for placement; no bedding model detail | E |
| K4 | https://www.ikea.com/fi/en/customer-service/knowledge/articles/ff043ec6-3527-4de3-96e2-9368671ec281.html | IKEA help: patented AI + computer vision builds a 3D room from phone panoramas, removes furniture, builds models of existing furniture; nothing on textures, rendering or beds | E |
| K5 | https://www.ikea.com/us/en/newsroom/corporate-news/ikea-launches-new-ai-powered-digital-experience-empowering-customers-to-create-lifelike-room-designs-pub58c94890 | 2022 launch release (Geomagical Labs technology) | S |
| K6 | https://news.ycombinator.com/item?id=37385048 | Public thread: IKEA product pages serve glTF previews; a commenter who says they work at IKEA (unverified) says the web models are probably the lowest-quality versions, converted from manufacturing-level models | E |
| K7 | https://digitalproduction.com/2026/02/09/download-ikea-furniture-as-3d-models-minus-the-trolley/ | Describes IKEA web preview models as made to show a piece in a room; poly density, UVs, materials vary by product. Not textiles or beds | E |
| K8 | https://medium.com/onshape-cad-blog/ikea-relies-on-photo-rendering-to-do-its-heavy-lifting-f0a1e39dbd01 | IKEA catalogue imagery is largely rendered from CAD (about 75% in 2016, per a keynote summary seen only in a search summary) | S, weak |
| K9 | https://patents.justia.com/assignee/inter-ikea-systems-b-v?page=3 | Inter IKEA patent list (bounding-volume fitting, layout generation); no textile or bedding simulation patent found | S |

## (a) What real spread-out bedding looks like

**Drops (cm, sources R1-R9, converted).** Comforter or duvet overhang beyond the mattress side: 15-30 cm in most guides, up to 30-40 cm for a plush look (R2, R3, R4, R1: a queen comforter gives 33-40 cm in theory, but the loft eats part of it). Hotel styling: 15-25 cm per side, not floor length (aggregated search summary, page not confirmed; weak). Bedspread: floor length, about 50-53 cm on a standard queen frame (R6, R7; 102 in spread on a 60 in mattress = 53 cm per side). Coverlet: reaches the mattress edge or a few inches (0-10 cm) below it (R3, R6). Mattress depth and the frame reduce the visible drop (R1, R2). Our hem levels are measured from the rest plane (mattress top): the duvet hem (0.30 m) is about 6.5-7.5 cm below the underside of a 0.225-0.235 m mattress, in the range of R2-R4; the bedspread hem (0.38 m) is about 14.5-15.5 cm below it, which is above a true floor-length spread (R6) but reads as "stops at the frame". Weak point: those numbers describe the nominal fabric overhang, not the visible silhouette.

**Cross-section at the side [I, supported in part by R1, R8, R10].**
- The cover leaves the mattress top at a rounded shoulder (radius roughly the loft, 4-8 cm for a duvet, 1-2 cm for a spread) and falls. A thick duvet does not stay glued to the mattress side: the loft and the quilted/baffled cells push the fabric out, so the surface bellies outward by about 2-5 cm at mid drop and the hem swings back in, usually leaving an air gap between fabric and mattress or frame.
- The shape is a curve, never a straight parallel offset. A constant offset surface (our vertical panel, 3.8-6.8 cm off the mattress side) is exactly what reads as "skin over the base".
- A thin bedspread or coverlet falls straighter, with smaller belly (0-2 cm), but shows long soft vertical folds and pleats, and sits tighter at the shoulder.

**Foot corners [I, R8 partly].** The fabric does not follow the mattress corner radius. It gathers into a larger plan radius (effective 10-20 cm), with one or two soft vertical pleats and a fold falling from the corner point; a hospital-corner tuck is the neat variant, not typical for a spread-out duvet. R8 confirms the corner "pulls" when cover and insert are too tight, which is the shrink-wrap failure.

**Folds [I].** Vertical "organ pipe" folds along the hem, wavelength about 15-35 cm for a duvet and 10-25 cm for a spread, amplitude about 1-3 cm for a duvet (more at the hem than at the shoulder). The hem line of a bed that is made neatly stays near level; only the horizontal fold lobes vary.

**Top surface [I, R10, R11].** A duvet top is a quilted or baffle-box pillow field: cells about 25-40 cm, ridges where seams hold the fill, slightly domed in the middle, drooping where it rolls over the edge. R11 notes the weak point in renders: the top looks deflated if it is a flat plane.

**Duvet vs coverlet/bedspread vs quilt.** Duvet and comforter: thick (loft; our model 5.5 cm), billow, short-to-mid drop. Bedspread: thin (our 1 cm), long drop, often matelasse or chenille (R6), straight with pleated corners. Coverlet: thin, short (mattress edge). Quilt: thin to mid, stitched pattern, softer fall than a duvet [I]; not shipped as a leaf in this set.

## (b) IKEA Kreativ for beds and bedding

**Evidence [E].** Kreativ has a "Dress the Bed" feature that lets users explore duvet and accent pillow combinations and "visualize how different bedding sets will look" (K1, K2). The room itself is rebuilt as a 3D model from phone photos or a LiDAR scan, and the engine places catalogue items with an AI rules engine (K3, K4). IKEA's web 3D models are reduced versions of manufacturing/CAD models (K6 unverified claim, K7).

**Not stated anywhere I could read [E: absent].** Whether bedding is a separate placed object, a texture on the bed, or a set of pre-made variants; how the duvet is shaped; any cloth simulation or patent for it (K9 found none).

**Inference [I, weak].**
1. Bedding sets are almost certainly pre-authored meshes with a texture swap per product, not simulated at runtime: IKEA's pipeline is CAD plus authored assets (K6-K8), and a pillow/duvet combination picker needs only a small set of meshes with swappable materials. This matches "variants of one shape".
2. A single draped bedding mesh sitting on top of the IKEA bed model (so bedding is a layer over the bed, like ours) is more likely than a texture on the bed, because the picker offers duvets and pillows separately; this is a guess.
3. How they avoid the shrink-wrap look is unknown. The likely mechanism is authored geometry (hand-sculpted or Marvelous-Designer-style simulated drape baked to a mesh, as in R12-R14) plus a sheen material, not anything algorithmic. I could not observe this: I did not use the app, and no public write-up describes the geometry.

**Rules followed.** Only public pages above; no app decompilation, no asset extraction, no copying of IKEA assets. A legitimate next step is for the owner or a team member to screenshot the app's own bed as a visual reference (observable behaviour) and keep the screenshots outside the repo.

## (c) Proposals for our generator

Baseline (measured with the existing pure functions, params-24b2): ring of 19 vertices per profile sample, 149-179 path samples (side step 0.035 m, 4 corner segments), skirt 5.3-6.4k triangles; whole draped asset 9.9k (90) to 15.3k (180 duvet), budget 20k. Headroom: 4.7k at the widest size. Skirt today: flare to reach 0.055, then a vertical panel 0.03 thick with a half-circle hem; rim is a knife edge at the support outline (duvet: inner face standoff from the mattress 0.0125 + 0.025 = 3.75 cm, outer 6.75 cm; bedspread, reach 0.035 and panel 0.012: inner about 3.55 cm, outer 4.75 cm; both constant over the whole drop). The bedspread is therefore the tighter, more shrink-wrapped of the two.

**Measured inward room (existing test `ClearanceTest.test_frame_clearance_is_at_least_five_mm_on_all_48_beds`, run today, OK).** The current minimum skirt-to-frame distance over the 48 B1 beds is **17.5 mm (duvet) and 15.5 mm (bedspread); 12.5 mm and 10.5 mm on the `dosemeli-cerceve` style**. Against the 5 mm rule the skirt can move inward by only 7.5-12.5 mm (duvet) and 5.5-10.5 mm (bedspread). The frame is already almost touching the skirt: the owner's "hugging the base" is real, not just a visual impression.

**Consequence: inside the pinned reach (0.055 / 0.035) no profile change can open an air gap.** Any inward-only change (P1 return, P2 lobes) only reshapes the wall within a 1 cm band. A visible gap needs more standoff, i.e. a larger reach (and rim) or a stepped-out belly, which changes the outer bbox, `drape-v1.json` and the fit matrix.

### P1. Belly-and-return skirt profile (needs a larger reach to open a gap)
Replace "flare, vertical panel" by a curve: rounded shoulder (radius 4-6 cm duvet, 1.5 cm spread), a belly peaking at 40-55% of the drop, then a return toward the hem. Precondition: the belly peak is at a raised reach (duvet 0.075 m, bedspread 0.050 m, proposed); the hem return stays within the measured 7.5 mm (duvet) / 5.5 mm (bedspread, worst style) inward room, so the hem itself is almost where it is today and the gap opens above it. Vertical profile points 7+5+7 become about 10+5+10; the cap stays a half circle.
- Effect: the surface leaves a visible, curved air gap that opens downward; no parallel offset. Removes most of the shrink-wrap read from the side.
- Triangles: ring 19 -> 25, skirt +30% = about +1.7k to +2.0k.
- Contracts: footprint W+0.025 unchanged (rim unchanged); the outer width grows by 2 x (new reach - old reach) (duvet +4 cm, bedspread +3 cm), so the outer bbox, outer h/w checks, `drape-v1.json`, the fit matrix and 66-D's overhang rule must be re-pinned (owner question 2); with the reach unchanged the P1 effect is only cosmetic; hem level exactly kept (hem y unchanged); UV v = profile arc length, continuous, no new seam; fold models untouched; determinism pure. Frame clearance >= 5 mm: the return is capped by the measured clearance above (the existing test must keep passing); a larger reach moves the skirt outward, away from the frame, so the clearance improves. Risk: medium (contract re-pin), low if the reach stays and the gain is only cosmetic.

### P2. Fold lobes along the hem plus corner gather
Displace the skirt vertex along the outward normal by an amplitude envelope A(s) * w(h): w grows 0 -> 1 from the shoulder to the hem (w ~ h^1.5), A(s) = a few seeded low-frequency harmonics (wavelength 20-35 cm duvet, 12-20 cm spread; amplitude 1.5-2.5 cm duvet, 0.8-1.5 cm spread). Keep it one-sided (only pulls inward from the max reach) so the outer bbox and the 1 mm check are unchanged; the inward room is only 5.5-12.5 mm (see above), so amplitudes are limited to about 5-10 mm until the reach grows, then 1.5-2.5 cm are possible. At the foot corners replace the exact-corner cone fan by a larger plan radius (8-12 cm), with two pleats, so the skirt no longer follows the mattress corner (the owner's "corners show through").
- Effect: soft fold rhythm, no uniform wall; the corner reads as gathered fabric rather than a cone around the mattress corner.
- Triangles: about +0.2-0.5k (path step 0.035 m already gives 6+ samples per 20 cm wave; corner segments 4 -> 8).
- Contracts: hem y stays level because displacement is horizontal only (the existing `skirtRippleM` is already 0 and only raises the hem, keep it 0); support footprint unaffected (the rim is not displaced); UV length along the path is recomputed from the displaced path (small stretch, bounded by amplitude); determinism by the seeded waves (positions rounded to 1e-7 as now, `PYTHONHASHSEED=0`); clearance is the binding constraint (see the measured room); amplitudes above the room need the larger reach. Risk: medium (clearance and the corner radius change the shape of the corner area, and the corner radius touches the 90 bed with its 3.75 cm inner gap).

### P3. Pillow-top quilted field and shoulder droop (duvet only; spread gets a light version)
Top surface: seams pressed DOWN from h0 (cells stay at h0, seams 1.0-1.5 cm lower, rounded), cells 25-35 cm square/diamond, plus a 1-2 cm droop of the top over the last 8-10 cm toward the rim (rounded shoulder), the underside kept flat at the rest plane. The existing `slab_waves`/`axis_grid` machinery already handles a grid; cell relief needs a grid about 4-5 cm.
- Effect: removes the flat-plank top and the hard rim line that makes the base appear underneath; the duvet looks filled.
- Triangles: +2k to +3k at 160-180 if the underside stays coarse; with P1 the widest sizes go over 20k, so P3 needs an adaptive grid (denser only near the rim and near the pillow zone) or fewer rim rows.
- Contracts: rest plane y = down, the support footprint and the 5.5 cm thickness stay (the maximum height stays h0, so the outer h 1 mm check and the pillow seat height do not move); frame clearance unaffected (top surface, away from the frame); pillows rest on the top (seat height unchanged because cells keep h0); UV continuity kept (same planar tile map); determinism pure; fold models separate. Risk: low-medium (triangle budget only).

### Cheap add-ons (not counted as proposals)
- Normal-map wrinkles baked from procedural noise: the normal map is one shared tileable map for top and skirt, so vertical fold noise would also appear on the top; only worth it with a separate skirt UV set or material, which is a larger contract change. Low priority.
- Darker underside/AO hint under the skirt hem: vertex colour (COLOR_0) multiplier near the inner face; depends on whether the web renderer enables vertex colours (unknown, open question 3). Zero triangles.

### Recommendation
Be explicit: **inside the pinned reach, P1 and P2 improve the rhythm and the corners but cannot create an air gap (measured inward room 5.5-12.5 mm).** So the recommendation has a precondition: raise the reach (duvet 0.055 -> about 0.075, bedspread 0.035 -> about 0.050) and re-pin the contracts, then do P1 + P2 (belly peak at the new reach, hem near today's position, fold lobes of 1.5-2.5 cm duvet / 0.8-1.5 cm spread). Do not halve the bedspread effect: it is the tighter one today (4.75 cm outer, 3.55 cm inner), so it needs the gap at least as much; it just stays thinner and straighter (small belly, long folds, gathered corners). Keep the top plane and rim exactly as now ("close to the mattress top"), as the owner asked. P3 (seams pressed down, no height growth) second, as a duvet-only follow-up once the triangle budget with P1 is checked. Before any code: pick 6-8 reference photos (open question 1) and write the target section as numbers (belly depth, return, fold wavelength) so the review can compare a render with the photo.

## (d) Open questions for the owner

1. Please choose or send 6-8 reference photos (made bed, side and foot corner views, duvet and thin spread) so the belly, fold and corner values are tuned to something real; I could not look at photos.
2. **Decisive.** May the reach grow (duvet 0.055 -> about 0.075 m, bedspread 0.035 -> about 0.050 m; outer width +4 cm / +3 cm, `drape-v1.json`, fit matrix, bbox checks, 66-D overhang rule re-pinned)? Without it no air gap is possible (measured inward room 5.5-12.5 mm).
3. Does the web editor render vertex colours (for the AO hint)? If not, accept a baked darker band in the texture or skip it.
4. Is a separate skirt material/UV set acceptable (needed for normal-map wrinkles)?
5. Should the bedspread stay straighter and thinner than the duvet (recommended), or look equally full?
6. Would you screenshot IKEA Kreativ's own bed and bedding for reference (kept outside the repo)? It would settle the "separate object vs variant" guess in (b).
