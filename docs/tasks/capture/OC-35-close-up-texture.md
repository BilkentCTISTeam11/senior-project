# OC-35 Upholstery that holds up close

Input: the owner looked at the four local models zoomed in (2026-12-22). Shapes are approved. The textures of the wide sofa, the armchair and the dining chair are only "not bad"
up close, and the velvet does not resemble the real one. Then: **no brushed light and dark patches on the velvet**: one even dark brown, fine crossing threads up close, a soft
sheen that changes with the angle. Offline work, no paid call. Changes `sc-5g` in place (unreleased) behind OC-34's flag (`boards`); `sc-3` to `sc-5f` keep their bytes.

## Causes, measured

| # | Finding |
|---|---|
| C1 | At 40 cm our cloths are other cloths. The sofa's row is a hopsack (pattern strength at the photo's scale 0.20; the photo 0.05 to 0.13), the velvet's shows nothing (0.05; the photo 0.22), the pearl leather is a mottled hide under a part-metal gloss. |
| C2 | The stored photo (2,048 px) already holds the pattern the 12-megapixel original holds: the phone smooths the rest away. No new storage. One pixel is 0.7 to 1.5 mm. |
| C3 | The declared size gives the scale within 10 % of the depth sensor's where the surface faces the camera. A tilted surface is up to 1.7 times too short along the tilt. |
| C4 | Three ways were rendered at 40 cm and whole, in Blender and in the app's viewer, and ranked blind against the photo by a fresh judge (missing brush marks not counted). Closeness close up, 0 to 10: today's armchair 3, sofa 2, chair 3; nearest library material (v2 included) 4, 5, 2.5; pattern from the photo 7, 7, 6.5; the photo's colour with a library relief 7, 7.5, 6.5. The last two are too close to call. The third needs nothing but the product's own photo; the fourth needs unreviewed rows. The third is taken. |

## The rule: the pattern comes from the product's own photo

For a cloth or a leather that a library row was picked for, not a print's swatch. The row still gives roughness, sheen, metal and the fallback, the colour rules (R9, R12, R14) the
colour. Only the pattern is the photo's: the colour map's and the relief's.

**P1 Where.** The boxes the agent's colour was read on, each grown over cells of 32 px that are the same thing: a* and b* over L* + 16 near the box's, L* within 25, threads as strong
as the box's (a wall of the same grey has none), not clipped, on the product's mask where that is trusted, at most the box's longer side away. Of all windows of 128 to 480 px inside, the
one with much surface, one strength, no fold, no change of light, and near the camera. No box, no pattern: the agent is already asked for boxes, and a search of our own could take a rug.
**P2 When not** (`patternOff`): `NO_BOX`; `NO_SCALE` (none measured, or two of one photo over 15 % apart); `COARSE`, a pixel over 1.6 mm; `CLOSE`, under 0.3; `LIMIT`, more than three materials; `NO_WINDOW`; `WEAK`, under 0.035 or what 8 bits make of a dark tone; `DARK`, L* under
15; `BLURRED`; `COLOURED`, two hues of thread, which lightness alone cannot tell; `STROKED`, a pile brushed all over. Then the row stays as it was.
**P3 The pattern.** ln Y less its low-pass (sigma 9 mm; a pile 6.5): light, shade, folds and brushed patches go, threads stay. Evened out over the window, outliers cut. Lightness only: a phone's colour at that size is noise.
**P4 Straight.** Clear streaks (coherence from 0.25) that lean up to 25 degrees are set on the nearer axis: a plane through the local lean, traced back. A steeper lean is a twill and stays. Up in the photo stays up.
**P5 Seamless.** Image quilting (Efros and Freeman 2001, own code) on a torus, 1,024 px at the photo's own scale (0.7 to 1.6 m), from the calmest blocks. Seeded: the same build on the same kind of machine gives the same bytes.
**P6 The maps.** Colour: the pattern as a grey image through the same tint as a row's; of a leather's a fifth, its grain is relief and not dye. Relief: the pattern under 6 mm as height, to a set slope (pile 0.12, leather 0.08,
woven twice its strength). No roughness map, the row's factor. The relief keeps twice the ladder's edge, as its square is two to four times as wide as a row's. The three largest cloths or leathers of a round, each over 3 % of the surface.
**P7 Velvet.** Even. The tone is the middle of the boxes' dark strokes (R9 took the darkest box's, near black from one in a corner). The light tone is in the sheen alone, at most 25 L* over it.
**P8 Leather.** A coloured one whose boxes disagree follows R12; a grey or black one does not, it shows the room. An even one too smooth for its photos gets a drawn fine grain in place of the row's creases.
`leather.pearl` becomes less metal (0.2, was 0.4): the metal made the speckle and took the colour. The row must be ingested and reviewed again.

A revision keeps the pattern as it keeps the row, under a new colour too. The database holds a photo's index, a box, a scale and a strength; the texture is made again from the stored photo. The vendor's model itself
then carries a texture made of small pieces of his photo of the cloth, as with f1 to f3's swatches.

## Not done

A roughness map, anisotropy, brushed strokes (owner), a rectification by depth (the finish has none), a print's repeat (quilting would cut its figures; the bed's cover stays a swatch).
Close-up photos have no scale and give no pattern.
