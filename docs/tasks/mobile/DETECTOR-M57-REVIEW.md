# M57 annotation review

Completed: 2026-11-04. Status: annotation complete, awaiting owner approval.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 49.
- Authenticated isolated M57 service on port 8816, using the existing 65-class taxonomy. Every batch used the normal revision-checked API with fresh rereads and frame-level concurrent-edit guards.
- 683 positive boxes, 135 localized ignore regions, no class-ignore boxes and 114 used physical instance IDs. All 639 baseline teacher proposals were reviewed.
- All retained boxes are accepted, use valid classes and stay inside the 720×1280 source bounds. Pending proposals are empty; instance classes are consistent; no physical instance appears twice within a frame. Unused inventory IDs were pruned.
- Explicit checks cover the six main dining chairs, two main sofas, two main wingbacks, their six separate loose cushions, the composed wall mirror, two wardrobe mirror leaves, gold ewer and separate tray. The provisional rear-radiator ID is absent from the final inventory. Historical exhaustive flags remain false, with empty exhaustive-class scopes.

## Decisions applied

- Continue the established M04–M56 rules: include recognizable small, distant, unlit, clipped and occluded products; inspect difficult regions at enlarged scale and use visible bounds without inventing hidden geometry.
- The channel-backed gray sofa and tufted Chesterfield sofa are two physical sofas. Each has two loose square cushions. Each of the two separate gray wingbacks has one loose lumbar cushion. Fixed seat/back padding, upholstered rolled arms and furniture plinths are integral to their products.
- Track six individual main dining chairs through the turn around the table. Remove competing armchair, toilet and cushion proposals on the same chair. Correct the close console-side chair identity against the later side views; do not turn a partly visible chair seat into a separate table.
- The fluted Padova sideboard is a cabinet. Its black reflective top and white fluted doors are not appliances, radiator, wardrobe, divider or separate TV modules. Include its visible legs; do not label its plinth as wall skirting.
- Treat the asymmetrical round mirror composition as one physical mirror. The smaller circle and opposite showroom contents visible inside it are not additional physical products. Wardrobe mirror leaves are actual mirror positives; their reflected bed, sofa and consenting operator are not duplicated. Keep all 60 frames.
- The gold ewer and separate scalloped tray are two real decorations. Frontal views also expose a second ewer image in the wall mirror and an inverted tabletop reflection. Keep the actual vessel bounds below the reflection, and trim local ignore boundaries so they do not cover its real neck or spout. Where only the tray remains physically visible, retain the tray without inventing a positive ewer from its reflected neck.
- Include real rear red pitchers, separate boat-shaped bowls, small table cup and physically separate TV upper modules. Price cards, stands, brand cards and surface reflections receive localized exclusions.
- A later close view disproves an initial radiator interpretation of three narrow white knobbed pieces. The owner explicitly allowed either cabinet labels for both these pieces and the adjacent white/gold piece, or ignore for both. Apply **ignore to both groups**, including earlier and later appearances. Their exact product identity remains unresolved; no radiator positive survives.
- The navy upholstered headboard and covered mattress form one bed. Do not label the duvet as another bed. Keep the bedside cabinet distinct from the separate vanity. An enlarged view resolves the ornate bedside portrait as a physical framed picture; restore its positives consistently while excluding the adjacent brand/price card and reflected image.
- Enlarge the adjacent showroom to distinguish the cream armchair and its loose gray pillow from the separate tray sofa and its brown cushions. Include the floral sofa's two printed cushions, actual coffee bowl, real rugs and recognizable distant sofa backs, cabinet, clock, plant and dining chairs.
- Frame 58 visibly connects this scan to M56: include the adjacent dining table's six chairs, sideboard, clipped flower painting, gold vessels, patterned table/cabinet holders, tan chair and white sofa where recognizable. Do not infer hidden objects from the known neighboring scene.
- Frame 49 contains six individually identifiable distant rail-mounted heads, including the unlit head. Label each head rather than the rail. Reflected heads inside the main mirror remain local exclusions. Columns, wood floor, shadows and platform steps are not product dividers, rugs or lights.

## Verification and preservation

All 60 full frames and all 60 overlays were inspected, including five overlay contact sheets. Enlarged crops covered frames 1, 5, 7, 13, 20, 21, 48, 49 and 50. Full-size overlay checks included 7, 26, 36, 48, 49 and 58. Corrected overlays were regenerated; the final reflection boundaries in 7 and 13 were inspected again.

The original revision-0 labels were backed up privately before changing only M57 to its isolated 65-class wrapper. Existing consent, `train` role, source images, authenticated access and backup retention were preserved. Final labels were freshly reread after completion. The token-bearing M57 URL was opened with Google Chrome's open command; this does not claim independent manual UI acceptance or owner approval.

Source: `erkanlar-ayvali-kat-(-2)-barcelona-koltuk-takimi-ve-padova-yemek-odasi-takimi.MOV`, site `erkanlar-ayvali`, SHA-256 `68d5dba005e749d51e68473e35bb99718e91a6b9bc6506a5b2fa957e84bfe6aa`. Physical background products overlap M56 and the connected M51–M56 scene group. Keep M51–M57 together when implementing the owner's rotating evaluation plan. No manifest role or split assignment was changed, and starting M57 does not imply owner approval of M56.

Temporary local frames, crops, overlays and the local auth copy are removed after final verification. Original server frames and private backups remain intact. No source image or credential is included in this note or the repository.

No training, deployment, global taxonomy migration, push or PR was performed. Counts describe annotation work, not detector accuracy. M57 awaits explicit owner approval.
