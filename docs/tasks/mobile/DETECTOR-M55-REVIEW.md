# M55 annotation review

Completed: 2026-11-02. Status: annotation complete, awaiting owner approval.

## Verified saved state

- 90/90 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 18.
- Isolated authenticated M55 review service on port 8814 with the existing 65-class taxonomy. Normal revision-checked saves and fresh API rereads were used throughout.
- 923 positive boxes, 162 localized ignore regions, no class-ignore boxes, 97 used physical instance IDs. All 614 baseline teacher proposals were reviewed.
- All boxes accepted, classes and image bounds valid, pending proposals empty, instance classes consistent, no duplicate physical instance within a frame. Unused inventory IDs were pruned.
- Explicit inventory checks cover five loose yellow-sofa cushions, two loose gray cylindrical bolsters and four distinct small display tables. No standalone gray ottoman ID remains. Historical exhaustive flags remain false, with empty exhaustive-class scopes.

## Decisions applied

- Inspect the entire frame, including distant, small, unlit, clipped and occluded recognizable products. Use enlarged crops for difficult boundaries and identity tracking; do not infer invisible geometry from adjacent frames.
- Each of the yellow and gray sectional sofas is one physical sofa. Later front views prove the gray extension is a continuous chaise; an intermediate standalone-ottoman interpretation in frames 67 and 70 was removed. Its texture is not a rug, bed or range hood.
- The yellow sofa has three patterned and two plain loose cushions, tracked individually across reverse views. Fixed seat, back and arm upholstery is not an additional decorative cushion.
- Close crops distinguish two loose cylindrical gray bolsters from permanently upholstered outer rolled arms. Earlier recognizable examples were revisited and added. Final overlays tightened their bounds to the visible inner bolster, excluding the fixed outer arm. Structural tufted back/seat pads are not separately labeled as decorative cushions.
- Keep the white and black rectangular coffee tables, black round cage-base table and four separate white/wood display tables distinct. The round table's metal cage is part of the table, not a room divider. Do not merge the four small tables into one box.
- The narrow marble-top two-door storage piece behind the yellow sofa is a `tv_unit`, not a coffee table. The separate white coffee table remains `table`. Include the real small patterned ceramic ornament on each surface when visible.
- Apply this newly resolved category to the same physical product in M54 frames 16 and 48 through its normal revision-checked API. Bounds and all other frame annotations were preserved; M54's separate completion save/fresh reread confirmed revision 78 and `finished=true`. See the M54 review note for the unchanged overall counts.
- The black/white geometric console is one TV unit. Its actual tinted mirrored front panel is a separate mirror positive; the reflected cage table is a local exclusion, not another physical table. Keep its lidded jar, glass bowl and gold goblet separate from their glossy tabletop reflections and wall shadows. The goblet is decoration, not a lamp.
- The white TV composition has a connected lower body, backboard, upper shelf and glazed display cabinet, so label the whole composition as one `tv_unit` under M8-18c's connected-unit rule. Do not invent separate wardrobe, shelf, radiator, kitchen-unit or architectural glass-door objects from its cabinet and fluted drawer fronts. Drawer handles are hardware, not separate decorative rings.
- Include the real long-spouted glass pitcher, red vase with artificial floral stems as one decorative arrangement, two separate white floor vases, white tapered obelisk, long boat-shaped bowl and tall metallic vase. Price cards, stands, stickers and the unclassified remote receive local exclusions. Do not count shadows or surface reflections as extra ornaments.
- Enlarge the bedroom opening to distinguish the empty bed, bedside cabinet, textile rug, wardrobe and actual mirror leaf. Retain recognizable neighboring Point, Vintage and Salda products behind the stair, including small vases, loose cushions, blue ewer and individual dining chairs. Label only visible evidence, not an expected furniture count.
- Label each identifiable rail-mounted head individually, including unlit heads; distinguish the actual white linear luminaire from the black track rail. Spiral stairs, rails, architectural columns, platform steps and patterned wood floor are not product dividers, lamps, skirting or rugs. Actual mesh panels and actual wall baseboards remain products in their own classes.
- Keep all 90 frames. The consenting operator's shadow/reflection does not trigger frame deletion.

## Verification and preservation

All 90 full frames and all 90 overlays were inspected, including eight overlay contact sheets. Detail crops covered frames 7, 15, 16, 22, 26, 32, 39, 64, 69, 77 and 79. Selected full-size overlay checks included 22, 35, 47, 64, 67, 77, 79 and 90. Changed overlays were regenerated; corrected mirror and bolster boundaries were checked again before completion.

The original revision-0 labels were backed up privately before starting the isolated 65-class service. The authenticated wrapper, backup retention, source frames, consent and `train` role were preserved. Final saved labels were freshly reread after completion. Google Chrome's open command completed for the M55 review URL; this does not claim a separate manual UI acceptance check.

Source: `erkanlar-ayvali-kat-(-2)-pera-ve-harran-kose-takimi.MOV`, site `erkanlar-ayvali`. Recognizable physical products overlap M51–M54. Keep M51/M52/M53/M54/M55 in the same connected scene/product group when implementing the owner's rotating evaluation plan. No manifest role or split assignment was changed.

Temporary local frames, crops, overlays and the local auth copy are removed after verification. Source images and private server backups remain intact. No source image or credential is included in this note or the repository.

No training, deployment, global taxonomy migration, push or PR was performed. Counts describe annotation work, not detector accuracy. M55 awaits explicit owner approval; starting it did not implicitly approve M54.
