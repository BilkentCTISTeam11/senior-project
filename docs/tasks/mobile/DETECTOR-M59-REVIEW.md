# M59 annotation review

Completed: 2026-11-04. Status: annotation complete, awaiting owner approval.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 93 at final verification.
- 920 positive boxes, 136 localized ignore regions, no class-ignore boxes, 115 used physical instance IDs. All 542 baseline teacher proposals reviewed. Unused inventory IDs pruned.
- Existing isolated 65-class review package reused on port 8818. All writes used the normal authenticated revision-checked API, with frame-level concurrent-edit guards and fresh rereads. The owner opened the review during annotation; current timing metadata was preserved rather than overwritten from the local snapshot.
- Every retained box is accepted, has a valid class and lies within the 720×1280 image. Pending proposals empty, instance/class mappings consistent, no physical ID duplicated in a frame. Historical exhaustive flags remain false with empty scopes.
- Explicit inventory checks cover five main sofa rows, their ten separate loose cushions, the yellow wide armchair and its two loose white cushions, two banded white floor vases and the separate red floral vase. Final yellow classification is `armchair`; provisional yellow-sofa IDs are absent from the used inventory.

## Owner decision and labeling rules

The owner inspected the ambiguous yellow curved seat in Chrome and instructed: “geniş berjer.” Apply `armchair` consistently in all 21 frames where it appears (35–37 and 43–60), using one physical ID. Its two separate loose white cushions remain `cushion`. Earlier sofa interpretations are superseded by this explicit decision; approval of the entire M59 set is not inferred.

Apply the established M04–M58 method: recognizable distant, small, unlit, clipped and occluded products remain positive. Inspect difficult regions at enlarged scale, use visible bounds and adjacent views to resolve identity, and do not invent hidden geometry or impose a minimum-size threshold.

- Track the sage, rose, cream, light gray and dark gray main sofas separately through the camera circuit. Each has two separate loose cushions. Follow the physical end of each sofa when the camera reverses screen-left/right. Fixed seat/back upholstery, rolled arms, channels, flip-back hardware, side trim and feet belong to their sofa, not additional pillows, beds, dividers or skirting.
- Keep the separate white Glory plain sofa, white Glory tray sofa and round armchair distinct. The tray sofa's integral center insert and hinged oval arms are part of the sofa. Remove competing sofa/armchair/table proposals on the same physical parts. Loose floral pillows are separate; recognizable pillow backs are retained when viewed from behind.
- A narrow early gray tufted-seat fragment resolves as the same full tufted sofa in later views. Correct the early armchair interpretation rather than leaving a class change across views. A connected cream rear seating/chaise is one sofa; remove provisional separate-armchair boxes on the same connected body.
- The two slender white objects beside the column are decorative floor vases with patterned bands, not table lamps or kitchen units. Label them separately from each other, their shadows and the red vase with flowers on the sideboard. Include their visible long lower bodies; do not stop at the patterned band. Retain only the visible portion when a sofa occludes the base.
- Distinguish actual wall/curved-column skirting from sofa plinths, wooden bottom trim, feet, floor reflections and shadows. The column itself is not bathtub, divider or furniture.
- Include recognizable rear white/tan/gray seating, separate dining chairs and tables, sideboards, wardrobes, mirror leaves, actual gold oval and rectangular mirrors, abstract/floral art, flowering plant, gold vessels, copper/red pitcher and two cups. Use the current `decoration` class for vessels. Do not introduce a new class.
- Separate the navy Padova bed fragment from the different gray wing-headboard bed revealed across the aisle. A covered mattress and its physical headboard/base remain one bed; do not infer hidden extents from the known neighboring scene.
- Mirror images and consenting people are not duplicate physical products. Keep all 60 frames. Localize reflection exclusions inside the glass; preserve real mirrors as positives. Price/menu cards, screens, bag, fabric sample and unresolved ornate/glazed display details receive local exclusions. Trim card exclusions to exposed card pixels beside/below printed cushions rather than masking their foreground fabric.

## Verification and preservation

Inspected all 60 full frames and all 60 overlays, including five overlay contact sheets. Enlarged crops covered frames 1, 9, 12, 13, 14, 16, 20, 34, 36, 37, 54, 58 and 60. Full-size overlay checks included 13, 37, 43, 58, 59 and 60. Corrected overlays were regenerated, with the extended floor-vase bounds, sofa feet and narrowed cushion-adjacent card exclusions checked again. Structural validation and a fresh API read after completion verified the reported state. This is annotation QA, not a detector accuracy measurement or owner acceptance.

Original revision-0 labels were privately backed up before replacing only the verified M59 service with the isolated 65-class wrapper. Original source files, backup retention and authenticated access remain intact. Final manifest exactly matches baseline, including consent and train role. The official access file of the newly started M59 service was copied privately for authorized annotation; no existing-session log was searched for credentials. The token-bearing M59 URL was opened via the Google Chrome open command for the owner's inspection, without printing the token. This does not claim an independent manual browser acceptance test.

The local SSH tunnels disconnected during final verification. Restore the existing 8816/8817/8818 forwards in `renoda:etiketleme-codex %23`; no M57/M58 review service or labels were restarted or modified. The owner's separate SSH pane was reconnected. M59's final save and fresh reread succeeded after restoration. M57 and M58 approval statuses are unchanged.

Source: `erkanlar-ayvali-kat-(-2)-tekil-kanepeler.MOV`, site `erkanlar-ayvali`, SHA-256 `5b367a628c67ac32fc9d6a50f5f825a9c476f6c7bebbf22c9b416cc9612eacd5`.

M59 shares actual sofa rows, Glory seating, bedroom and adjoining showroom products with M58/M57/M56, connecting it to the M51–M58 physical-scene group. Keep that group together when implementing the owner's rotating 3-train/1-validation/1-test evaluation plan. No manifest role or split assignment was changed.

Temporary local source frames, crops, overlays and auth copy are removed after final verification. Original server frames and private backups remain intact. No source pixels or credentials are stored in this note or repository. No training, deployment, global taxonomy migration, push or PR performed. M59 awaits explicit owner approval.
