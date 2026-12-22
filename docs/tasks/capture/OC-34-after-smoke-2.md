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
dense row, the sparse one is the black marble. A product whose black marble really is dense then comes out too calm: the rarer and the less visible mistake.

**R3 A wood's tint is read on the board, not on the box.** For wood, an accepted box is grown side by side over the same wood, at most by its own size on
each side. "The same wood" is judged on a* and b* over L* + 16, which light and shade leave alone, within 0.6 of the box's own ratio (at most 0.17). A
strip of one eighth is taken when 90 % of it is that wood, at most 2 % is clipped and its median L* is no more than 12 lighter or 22 darker than the
box's (M19's dark streaks are 18 darker). A box with a ratio under 0.12 (grey or bleached wood) is not grown: nothing tells it from a wall. Where the photo has a trusted product mask, a strip must lie on it to 90 %, as the box must.
A floor of the same wood and lightness is told apart by that mask alone. The contrast is read at 256 px, as the library's is (at full size a large board took 20 s of the finish's 30). The board's mean colour and its contrast, over its own pixels, go to the tint: the tint sets a texture's *mean*, so
it needs a mean and not the median of a patch. The box still decides whether it is believed, and the variant is still picked by the box's
contrast (the signatures' contrasts were set on boxes). Strongly streaked wood is not matched on dark and light parts apart: once the mean and the contrast are the board's, both ends follow (scored below).

**R4 Glare is looked for whether or not regions agree.** A lamp-lit face within ΔE 8 of the clear one is still lamp-lit. The veil test
(lighter, and under 0.75 of the clear region's C* / (L* + 16)) runs on wood always; on other classes only on disagreement, as before: a dyed
surface has no second reading to confirm it. *Changed after the first scoring:* once a veil is off, wood takes the lightest reading also when the
readings agree, and a second reading that agrees but fits no lamp is kept (two photos' white balance). What still sets them apart is shade, and the mean made M26's table jump from L* 62 to 54 for crossing the agreement limit.

**R5 The evidence gate asks only for what the agent can know.** `sc-5g`: refused only for a part none of whose evidence photos was ever enlarged, under
any label. The refusal's text is unchanged. Older versions keep their gate.

**R6 New rows wait for the owner.** They enter as `INGESTED`, not pickable. The finish code is ready for them and falls back without them.

**R7 A leather is no more mottled than its photo.** Both reviewed leathers are mottled hides (contrast 0.15) and their rows keep it whatever the photo shows. In a
local round a smooth pearly leather (photo 0.067) came out blotched. A leather's measured contrast is now a ceiling on the row's own; it never adds pattern. No reviewed
leather is smooth, so faint patches stay; v2 has even ones (Leather004, 0.025, beige), for the owner to review. That chair's colour is not at fault: its backrest reads L* 57 C* 12
in the model, 57/14 in the photo. The pearl sheen that lights the photographed seat to L* 70 has no row.

**A velvet armchair of the same rounds, no rule.** It came out a flat saturated red (C* 21; the photo reads 13 to 18 at the same hue). The agent's round ended without its own `finish`, so no region
was ever given and the colour is the one it declared. Nothing in the tint could know better. The light and dark brushed patches have no row either: the velvet's map is even (0.038). Its true colour is asked of the owner; nothing was tuned.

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

21 products: the four of the repeat smoke with their recorded regions and answers, and 17 batch-1 builds with regions boxed by eye. 60 materials; 42 unchanged.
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
| M18, M19, M35, M47, M49b, M49d, M60 (by eye) | | within 5 L* | | contrast up on the oaks (gamma to 1.1) |

Each constant of R3 moved by a quarter either way moves no wood by more than 5.3 ΔE (the walnut, when the colour limit is tightened to 0.45) and changes one variant
once (at 0.75). The products scored are also those the causes were found on; the neighbours in the unit tests are not. A held-out product is what the next smoke can add.

Evidence gate: replayed on the seven recorded rounds, 0 first finishes refused (before: all four of the repeat smoke). It can fire only for a photo never enlarged.

Known limits: a cabinet's closed inside renders darker in Blender than in life (Cycles' four diffuse bounces; 24 lift it by about 10 L* at a cost in time). The dark knots of the
oak are greyer than the photo's: at a large hue move the tint keeps no colour of the asset's own.
