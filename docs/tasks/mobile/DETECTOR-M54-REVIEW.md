# M54 annotation review

Completed: 2026-11-02. Status: annotation complete, awaiting owner approval.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 78 after the M55 consistency follow-up (initial completion: revision 13).
- Isolated authenticated M54 review service on port 8813, with the existing 65-class taxonomy. Normal revision-checked saves and fresh API rereads were used.
- 663 positive boxes, 177 localized ignore regions, no class-ignore boxes, 98 used physical instance IDs. All 606 baseline teacher proposals were reviewed.
- All boxes accepted, valid classes and image bounds; empty pending proposals; consistent instance classes; no duplicate physical instance within a frame.
- Six main dining-chair IDs and two main cream wingback IDs checked explicitly. Unused inventory IDs were pruned. Historical exhaustive flags remain false, with empty exhaustive-class scopes.

## Decisions applied

- Review the whole frame, including recognizable distant, unlit, clipped and occluded products. Enlarge difficult background areas rather than applying a size or visibility percentage threshold.
- Keep the sage tufted sofa, cream channel-backed sofa, two cream wingbacks, dining chairs and their loose cushions separate. Integrated upholstery is not a loose cushion. Correct teacher sofa/armchair/chair duplicates and track physical instances through camera movement.
- The Vintage sideboard is one `cabinet`, including its visible feet. Its real framed mirror is a separate positive. Reflected sofas, chairs, mesh panels, lamps and decorations are local exclusions, not additional physical products. Keep every frame; no drop/delete operation was used.
- Include all three real sideboard ornaments: tall patterned vase, short gold vase and handled gold urn. The urn's reflection is not another ornament.
- Include the rounded striped vase, gold lidded container and silver patterned ornament on the white coffee table. Treat the gold container and lid as one object. On the dining table, identify two gold dish stacks and one white floral dish stack; do not invent separate boxes for indistinguishable nested plates.
- The blue ewer and its independent matching platter in the neighboring dining display are separate decorations. Include identifiable small vases on the neighboring coffee tables.
- The laptop is outside the current taxonomy. An early `small_appliance` assignment was removed from frames 14–15 and replaced with local exclusions; that category is for countertop kitchen appliances, as defined in M8-18c. Carry bag, price cards and plastic card stands also receive local exclusions, not cushion, room-divider or appliance labels.
- Background Salda/Sanna/Florya products include the six navy dining chairs, taupe sofa and loose cushions, white sofa, two wingbacks, cabinet/mirror, empty bed frame, recognizable wardrobe/mirror portions and separate visible mesh panels. Label only evidence visible in that frame; do not infer unseen panels from neighboring views.
- Architectural spiral stairs, rails, the display platform step and patterned wood flooring are not product dividers, skirting or rugs. Label actual wall skirting separately from furniture gold bases and platform edges.
- In frames 59–60, label each identifiable rail-mounted head individually, including unlit heads and the glare-lit distant head added during final QA. The full black rail is not one luminaire or a ceiling fan. Frame 60 was enlarged to check the distant dining group, decorative cylinder, cabinet, arched mirror, plant divider and white screen.

## Verification and preservation

All 60 full frames and all 60 rendered overlays were inspected, including five 12-frame overlay contact sheets. Detail crops covered frames 3, 14, 15, 16, 17, 46, 47, 49 and 60. Final full-size overlay checks included 14, 32, 43, 46, 55 and 60; the corrected frame-60 overlay was regenerated and inspected before completion.

The original revision-0 labels were backed up privately before starting the isolated 65-class service. The existing authenticated wrapper, backup retention, consent, source frames and `train` role were preserved. No shared service or global taxonomy migration was performed. Final labels were freshly reread after completion, and the completed review URL was opened with Google Chrome. This records a successful Chrome open command, not a separate manual UI acceptance check.

The source video is the Point seating/Vintage dining display at `erkanlar-ayvali`. Neighboring products visibly overlap M51–M53. Keep M51/M52/M53/M54 in the same connected scene/product group when implementing the owner's rotating evaluation plan; no manifest role or split assignment was changed here.

Temporary local frame copies, crops, overlays and the local auth copy are removed after verification. The server's source frames and private backups remain intact. No source images or credentials are included in this note or the repository.

No training, deployment, push or PR was performed. Counts describe annotation work, not detector accuracy. M54 awaits explicit owner approval; starting M54 did not implicitly approve M53.

## M55 consistency follow-up

M55's close views resolve the narrow marble-top storage piece behind the yellow sofa as a two-door TV stand. In M54 frames 16 and 48, change its class from `table` to `tv_unit` and its shared ID from `arka_m54_coffee_long` to `arka_m54_tv_marble`. Bounds and other frame annotations were preserved. This changes the class totals to 64 table boxes and 2 TV-unit boxes; the overall 663 positives, 177 ignore regions and 98 physical IDs remain unchanged. Normal revision-checked API saves, a separate completion save and a fresh reread verified revision 78, `finished=true` and all 60 frames reviewed. This correction adds no owner approval.
