# OC-34 After the repeat smoke: glass, black marble, wood colour, evidence gate

Input: the repeat smoke (`sc-5g`, `f4`, Claude 5.6, 3.74 USD, four products, 2026-12-22). The owner's two decisions stand: balanced
light, and materials picked only from reviewed rows. Offline work; a paid run needs the owner's new go.

**Version.** Everything here changes `sc-5g` in place: it is not released, it is what the next smoke would test, and no prompt byte changes (the
pins `sc-3` to `sc-5g` hold). The material rules are in `f4`'s pick but reach it by a flag only `sc-5g` sets (`boards`): `sc-4h`, `sc-5e` and
`sc-5f` with `f4` pick as before. The repeat smoke's models were made at 576ee5076; that commit is their record.

## Causes, measured

| # | Defect | Cause |
|---|---|---|
| D1 | M60 fluted glass dark grey-green | The library's `glass.fluted` is clear glass. A clear pane shows what is behind it: the inside of a closed box, which is mid grey even with the pane taken out, and the row then tints it green. Flute normals, thickness and roughness are not the cause (each removed alone: still dark). The agent said "fluted **frosted** glass" and the pool has no frosted row, so the word was dropped. In the app's viewer the same pane is nearly invisible from the front and streaked black at an angle. |
| D2 | M49 marble too densely veined | `stone.marble.black-veined` (Marble016) is the only black two-point row, and its asset is a net of veins at every scale. Repeat size and tint do not change that. None of v2's dark marbles so far (Marble002, 006, 009, 013, 017) is sparse. Keeping only Marble016's longest veins leaves short crumbs. |
| D3 | Wood pale or grey | The finished texture's mean equals the measured colour (within 0.1 to 0.5 L*). The measured colour is wrong: an agent boxes a small even patch, and an even patch of a streaked board is one light streak (M19: box L* 62, whole top 50; its dark streaks 41, light ones 58). The box's contrast is that of the calm patch too (M49: 0.14, board 0.65), so the knots are flattened to gamma 0.44. And the glare rule runs only when regions disagree; M49's lamp-lit side is within the agreement limit and was averaged in. |
| D4 | Legs unchecked | See below: not measurable from the masks at hand. |
| D5 | First `finish` always refused | The evidence gate wants a zoom labelled with the part's name in the build. Zooms are made before the build, when those names do not exist (`leg`, `handle_top`, `side_frame`), and some parts (back panel, partitions) can never be zoomed. All four runs were refused once; none changed its model after. |

## Rules

**R1 Frosted glass is a white body, not a clear pane.** Frosted or fluted-frosted glass scatters light, so what a photo shows of it is mostly
its own colour, not what is behind it. New rows `glass.frosted` and `glass.fluted.frosted`: colour from the photo (`takesColour`), 20 % of the
light passes (first tried at 50 and 35 %: the box behind it still greyed the pane, 65 against 70 L* in Blender; the viewer is the same), roughness 0.3, thin-walled (thickness 0) and no tint of its own. The flute
normals are at 0.6: a diffuse body is shaded by their full slope, clear glass only bends light with it. Picked when the agent or the name says
frosted; without the row in the pool: as before.

**R2 Black marble is sparse.** The black marble of furniture tops is Marquina or its decor paper: a few thin veins.
New row `stone.marble.black-fine`, a drawn seamless tile (1,200 mm, seed 11, `blackFineMarble`), `FIXED`: a two-point tint stretches to the 99.5th percentile and
would turn its hairlines white. It takes the place of the dense row where
that was picked for a marble that is black: declared L* up to 25, photographed up to 48 (the room in its polish), C* up to 6. Its colours are drawn,
so a green or brown marble, and a colour the vendor chose or pinned for the whole material, keep the dense row, which takes a colour. If the owner retires the
dense row, the sparse one is the black marble; a chosen colour then has no black row to go to, so the dense row should stay. A product whose black marble really is dense then comes out too calm: the rarer and the less visible mistake.

**R3 A wood's tint is read on the board, not on the box.** For wood, an accepted box is grown side by side over the same wood, at most by its own size on
each side. "The same wood" is judged on a* and b* over L* + 16, which light and shade leave alone, within 0.6 of the box's own ratio (at most 0.17). A
strip of one eighth is taken when 90 % of it is that wood, at most 2 % is clipped and its median L* is no more than 12 lighter or 22 darker than the
box's (M19's dark streaks are 18 darker). A box with a ratio under 0.12 (grey or bleached wood) is not grown: nothing tells it from a wall. Where the photo has a trusted product mask, a strip must lie on it to 90 %, as the box must.
A floor of the same wood and lightness is told apart by that mask alone. The contrast is read at 256 px, as the library's is (at full size a large board took 20 s of the finish's 30), and box and surroundings at 512 px (24 large boxes took 60 s). The board's mean colour and its contrast, over its own pixels, go to the tint: the tint sets a texture's *mean*, so
it needs a mean and not the median of a patch. The box still decides whether it is believed, and the variant is still picked by the box's
contrast (the signatures' contrasts were set on boxes). Strongly streaked wood is not matched on dark and light parts apart: once the mean and the contrast are the board's, both ends follow (scored below).

**R4 Glare is looked for whether or not regions agree.** A lamp-lit face within ΔE 8 of the clear one is still lamp-lit. The veil test
(lighter, and under 0.75 of the clear region's C* / (L* + 16)) runs on wood always; on other classes only on disagreement, as before: a dyed
surface has no second reading to confirm it. *Changed after the first scoring:* once a veil is off, wood takes the lightest reading also when the
readings agree, and a second reading that agrees but fits no lamp is kept (two photos' white balance). What still sets them apart is shade, and the mean made M26's table jump from L* 62 to 54 for crossing the agreement limit.

**R5 The evidence gate asks only for what the agent can know.** `sc-5g`: refused only for a part none of whose evidence photos was ever enlarged, under
any label. The refusal's text is unchanged. Older versions keep their gate.

**R6 New rows wait for the owner.** They enter as `INGESTED`, not pickable. The finish code is ready for them and falls back without them.

**R7 A leather is no more mottled than its photo.** Both reviewed leathers are mottled hides (contrast 0.15) and their rows keep it whatever the photo shows. A leather's
measured contrast is now a ceiling on the row's own; it never adds pattern. The same holds for a cloth's row louder than 0.2 (chenille 0.61); quieter weaves are left alone, because a photo from afar blurs a weave away.

### Added after four local rounds (chair, armchair, sofa, bed; the owner's home photos, never in git)

**R8 What is named keeps its own kind.** "matt beige chenille woven fabric" says two cloths, two specific words cancelled each other, and a material without a family is painted: the sofa became matt lacquer.
"black powder coat steel" (the smoke's M49) fell the same way. For `sc-5g` a name with several families is one of them, and a clear name beats an unclear answer: a cloth or skin first, then a coat of paint, then what a metal trims
("brass trimmed walnut" is walnut), then the metal, plastic last; `woven` gives way to the other cloth, else the first named. When no reviewed row of its family exists it takes the nearest of its class, and without one the build's own material stays; never paint. Two exceptions stand, both older
decisions: `wood` with no species whose photo shows no grain, and a lacquered wood. A material whose name says nothing at all is asked about by itself when it covers 15 % of the surface (it could only be asked beside another reason before).

**R9 A velvet's colour is its dark tone, its light tone is sheen** (the owner's choice for the armchair). The target is the darkest fifth of the darkest region that is not in the shade (15 L* under the middle one); the lightest fifth is the least its sheen shows.
glTF sheen changes with the angle in the app's viewer too, but no still material shows the brushed strokes. A box with two hard-edged tones is still refused as mixed.

**R10 A pearl is a property of its own.** On the chair a gloss or a clearcoat only adds white glare; a part-metal base (0.4) lights up with the room in the leather's own colour. New rows `leather.even` and `leather.pearl` (ambientCG Leather004, CC0): pearl when the
name or answer says pearl, sedef, metallic or shimmer; even when the photo's contrast is under 0.1.

**R11 A loud weave takes the coarse row.** Every woven cloth got `fabric.woven.fine` (0.08), the bed's tweed (0.51 in the photo) too. From 0.19, halfway in ratio, it is `fabric.woven.coarse` (0.45).

**R12 Where the photos of a cloth disagree, the lightest reading counts.** The middle one was used, so the bed took its backlit front photo (L* 37) and not the even one (55). Cloth is matt: lighter is more light and no mirror image. Left aside: a reading 20 L* over the middle
(direct sun), and one a white window has washed (under 0.75 of the middle C* / (L* + 16)); *the second was added after the sofa's first render came out lilac grey.* Not for gloss materials, whose lighter reading may be a reflection. Wood has R4.

### Second pass (sofa, armchair, bed)

**R13 A weave is matched at the distance it is looked at.** Contrast was matched at the finest scale, but it depends on the scale: across a room (3 to 4 mm a pixel) the library's fine threads average to an even tone, in Blender and in the app alike, while the bed's real threads
are about 7 mm wide and stay. So for a cloth with a measured scale (`mmPerPx` of the round's table) photo and tile are both read at 4 mm a pixel, over a low-pass (sigma 10 mm) that takes out shade and wide folds. The tile grows by the least step that reaches the photo's pattern, at most
twice; contrast gamma, 0.35 to 1.6, makes up the rest. It replaces R7's ceiling where it applies. Not for velvet (its pattern is pile and light), not from a veiled, sunlit or too dark region. No scale: as before.

**R12, changed.** The lightness is halfway between the middle reading and the lightest (a camera also overexposes; the bed read 55 in one photo and about 50 over seven boxes). The hue is the median of a* and b* over (L* + 16), which replaces the washed-window guard: one coloured
bounce, or one white window, no longer sets it. A reading in direct sun counts for neither, also when there are only two.

**R14 The vendor's colour words bound the measured colour.** Only a hex counted in code; "dark brown" reached the agent as text and the measured photo overruled him. A closed list of words (Turkish, English), read in the loop so that no vendor text reaches the finish thread, gives ranges of
lightness, hue and chroma; what lies in range does not move, the rest moves to the edge and no further. "Dark" is the lower half of the lightness, "light" the upper. It is about the largest material of the class named with it, else the largest of the model; when that one is kept, has a chosen colour, is no dyed thing, or is said twice, nothing happens.
**A clause counts only when every word in it is known;** anything else ("siyah ayaklı masa", "black walnut", "kahverengi istemiyorum") is silence, which costs only the hint. A piping, a cushion or a shade is no known kind; a clause
counts only when all before it are understood ("yastıklar, sarı kadife"), one without a kind only when the whole hint is. The words' ranges are our judgement, not measurements.

**R4, added.** When most regions of a wood are veiled against one, the one is the odd one: nothing is taken off. M26's one shaded shelf in a warm bounce had declared both clear views of the table glare.

**R8, corrected.** Only a name that says the species or weave beats an answer that says several things; `sofa_fabric` and `metal_legs` do not.

The rules' first form was written before scoring. *Changed after it:* R12's hue (the sofa still read mauve), R14's brown begins at hue 40 degrees (33 was no brown). *Changed by the third review:* R13's low-pass (`logContrast`'s own reads a three-channel blur as one and lets shade through; it stays for
the pinned versions, whose signatures stand on it), R14's strict clauses and its ranges (a circle around one colour had recoloured correct sage, pale blue and charcoal), R12's sun with two readings.

Limit of R13: wrinkles 40 to 60 mm wide, or a seam in the box, still read as weave (0.10 to 0.15 at 15 % shade) and would raise a plain cloth's contrast; no low-pass separates them from a coarse weave.

## D4: no leg check

On the 72 photos of batch 1: 48 cut the product, 5 show no legs, 19 can be measured. Leg length over product height differs between photos of
one product by 0 to 107 % (seven products, median 39 %): the camera looks down, a far leg hides behind a near one, and rugs and shadows enter the
mask. Leg outlines read −82 to 30 degrees. M60 is whole in no photo. A warning from this would be wrong more often than right, so none is
proposed. What would work: a front photo with the whole product, from low down (an app instruction), or a depth capture.

## D6: notes for the review, nothing built

It missed the thin top (M49) and the long legs (M60), and claimed four equal doors on M60 (glass 417 mm, side 478 mm; the agent was right to
keep them). What would help: give it the build's measured numbers beside the renders (top thickness, leg length and their share of the
height), so it compares a number with a photo and not two pictures; and let it state equality only with the two widths it read.

## Scores

21 products: the four of the repeat smoke with their recorded regions and answers, and 17 batch-1 builds with regions boxed by eye. 60 materials; 35 unchanged.
Before = 576ee5076. L*/C* of the tint's target:

| Material | Before | After | The board in the photo | |
|---|---|---|---|---|
| M19 walnut (smoke) | 62/19 | 55/18 | 50/19 | better; still 5 light: the box is on the light side of the top |
| M49 oak (smoke) | 75/20, gamma 0.44 | 72/23, gamma 0.77 | 68/22 | better, knots back |
| M60 legs (smoke) | 58/36 | 54/35 | 53/35 | better |
| M49 marble (two builds) | dense net | sparse | sparse | better |
| M60 glass (smoke) | clear, green | white body | white | better |
| M54 legs | 57/42 | 52/40 | | darker; not checked by hand |
| **M26 table** | 62/14 | **58/14** | about 77/10 | **worse.** Already wrong before: the older glare rule takes its pale top for a lamp on the darker shelf |
| **M49, batch-1 build** | 67/25, gamma 0.70 | 65/23, gamma 1.1 | | **worse by eye:** the knots are now louder than the photo's |
| M18, M19, M35, M47, M49b, M60 (by eye) | | within 5 L* | | contrast up on the oaks (gamma to 1.1) |

Later rules, L*/C* of the target:

| Material | Before | After | |
|---|---|---|---|
| M49 legs (smoke) | matt lacquer | powder coat | R8 |
| Sofa | matt lacquer | chenille, same colour 64/11 | R8; still pinker than the cream in the front photos: its three readings differ in hue, and nothing in the photo says which is white |
| Bed tweed | fine weave, 37 | coarse weave, 55 | R11, R12; the photos run from 37 to 52, so now a little light; the weave does not show from across the room |
| Chair leather | mottled, matt | even, pearl | R10; needs the new row. Without it: R7, faint patches |
| Armchair velvet | 41/22, declared | 41/17 with a light sheen | R9, with boxes drawn by hand. **Less red, but still not the dark brown the owner sees.** The round itself gave no box |
| M05, M09 (two builds) cloth | 84, 61, 53 | 90, 65, 62 | R12; M05 may now be a little too white |
| M32 velvet | 88 | 82 | R9; nearer to the photo's cream |
| M47 cushions | fine weave | coarse weave | R11 |

Second pass, L*/C* of the target, against the first pass; 49 of 60 materials unchanged:

| Material | First pass | Now | Photo | |
|---|---|---|---|---|
| M26 table | 58/15 | 74/11 | whole top 71 to 77, about 10 | repaired |
| Sofa | 64/11, a* 4.3 | 67/11, a* 3.1 | seats and arms a* 1 to 4 | less pink, weave visible (gamma 0.35 to 0.56) |
| Bed tweed | 55, no pattern | 47/7, threads twice as wide, gamma 1.6 | about 50 | threads visible across the room, in the app too |
| Armchair, photos alone | 41/17 | 41/17 | | R14 needs the vendor's words; the photos themselves say wine red |
| Armchair, hint "kadife koyu kahverengi" | 41/17 | 35/17, hue 40 degrees | | chestnut brown |
| Chair, hint "deri altın ve bej arası" | 55/14 | 56/14 | | the photo agrees with the words, so it hardly moves |
| M05, M09 (two), M54 cloth | 91, 66, 62, 72 | 88, 63, 60, 80 | | R12; M54's cream back read 87 |
| M20, M24 boucle | gamma 1 | 0.62, 0.51 | | R13; flatter, as their photos at this distance |
| M47 canvas | tile x1 | x1.7 | | R13 |

Each constant of R3 moved by a quarter either way moves no wood by more than 5.3 ΔE (the walnut, when the colour limit is tightened to 0.45) and changes one variant
once (at 0.75). The products scored are also those the causes were found on; the neighbours in the unit tests are not. A held-out product is what the next smoke can add.

Evidence gate: replayed on the seven recorded rounds, 0 first finishes refused (before: all four of the repeat smoke). It can fire only for a photo never enlarged.

## Proposed, not built: a check after the finish

The review sees clay renders, so nobody compares the finished materials with the photos. Colour needs no check: a tinted texture's mean is its target. What can differ is the pattern: finished contrast against the photo's, per material. Over the 60 materials a
limit of 2.5 times either way flags 3 before these rules (M47 canvas, M47 teak, M35 shade) and 2 after, and the bed's tweed (6 times): few, and each worth a look, but only one is a known defect, so it belongs in the report and not in a gate. `REGION_SPREAD`, already there, flags 12 and 8: too many for a gate as well.

Recorded only: sets of nine photos reached the round's conversation limits after the review (the chair got no rebuild, the armchair's last build went unreviewed). The bed cover's print repeats like a tile because the agent's box is 430 mm of a 2 m cover; a print needs a larger box, which is a rule for the prompt (by hand, 632 mm of the same photo pass every guard whole: the repeat grows from 344 x 295 to 506 x 407 mm).

Known limits: a cabinet's closed inside renders darker in Blender than in life (Cycles' four diffuse bounces; 24 lift it by about 10 L* at a cost in time). The dark knots of the
oak are greyer than the photo's: at a large hue move the tint keeps no colour of the asset's own.
