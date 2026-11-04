# M60 annotation review

Completed: 2026-11-04. Status: annotation complete, awaiting owner approval.

## Verified saved state

60/60 keyframes reviewed, `finished=true`, `inventory_done=true`, revision 13 at final authenticated API reread. There are 605 positive boxes, 124 localized ignore regions, no class-ignore boxes and 61 used physical instance IDs. All 596 baseline teacher proposals were reviewed; unused inventory IDs were pruned. The isolated 65-class package is served on port 8819. All saves used the normal revision-checked API with concurrent-edit checks and fresh rereads.

All boxes are accepted, have valid classes and positive dimensions within the 720×1280 frame. Pending queues are empty, physical instance/class mappings agree and no instance occurs twice in one frame. Historical exhaustive flags remain false with empty scopes. Explicit inventory assertions cover both main sofas and four loose cushions, two white armchairs, six dining chairs, table, decorative platter, sideboard, round mirror, three jars, gold ornament, bamboo planter, wardrobe and its mirror leaves, and the bedroom bed.

## Visual decisions

Apply the established M04–M59 method for YOLOX-S / RoomPlan: recognizable distant, small, unlit, clipped and partly occluded products remain positive. Use tight visible bounds, adjacent views and enlarged crops; do not infer invisible geometry or impose a size threshold.

- The green and white sofas are distinct physical products, each with two loose cushions. Fixed seat/back upholstery, arms, trim and feet belong to their sofa. The two white curved lounge chairs have integral padding, not separate loose cushions. Remove competing sofa/armchair proposals on the same product.
- Track six upholstered wood dining chairs independently around the oval table. Correct teacher armchair interpretations to chair. The table's fluted pedestal is integral; it is neither radiator nor skirting. Its gold-scroll platter is a separate decoration. Price/menu cards receive tight local exclusions, including where they partly occlude the platter.
- The white four-door sideboard is one cabinet, including its wood top, legs, knobs and two fluted central arched door insets. Those insets are not additional chairs, radiators, mirrors, dividers or appliances. Three green-lidded decorative jars and the small gold ornament are individual decorations; jar lids belong to their jar. Do not duplicate shadows as objects.
- Label the actual round wall mirror and the wardrobe's two narrow reflective leaves. Keep reflection exclusions within the glass: reflected sofas, beds, mirrors, lights and people are not additional physical positives. The oval dark mirror visible through the opening beside the wardrobe is a separate actual mirror, not a wardrobe leaf. Narrow the wardrobe bounds to exclude the adjacent structural column.
- The tall opaque white oval panel leaning in front of the wardrobe in frames 1, 2 and 16 is not established as a reflective mirror from these views. Localize that uncertainty rather than invent a mirror positive. Its later image inside the round mirror is a reflection. This remains a specific owner-review item.
- Include the real bamboo planter, scalloped-headboard bed, bedside cabinets and their decorative clocks. A covered mattress/headboard/base remains one bed. Separate recognizable rear sofa rows, armchairs, loose pillows, sideboards, vases and mirrors; enlarge the crowded bedroom/background area to resolve identities. Trim adjacent gray sofa and wingback boxes to their own visible bodies.
- Distinguish wall/column baseboards from cabinet plinths, sofa trim, shadows and floor seams. The spiral staircase is architecture. No actual ceiling fixtures are visible in this camera circuit; lights visible only in mirrors are reflections and receive no duplicate positive boxes.
- Keep all 60 frames; no Drop frame operation. Existing consent and the owner's instruction regarding consenting people remain in effect. Local exclusions cover reflected imagery, cards, fabric samples and unresolved product details without replacing recognizable foreground objects.

## Verification and preservation

Inspected all 60 full source frames and all 60 overlays in five contact sheets. Enlarged detail crops covered frames 1, 17, 18, 21, 22 and 23. Selected full-size overlays included 17, 18, 32, 46, 50, 52 and 60; corrected 18 and 50 were checked again. Final structural validation and a fresh API reread confirmed the saved state. This is annotation QA, not detector accuracy measurement or owner acceptance.

The original revision-0 labels were privately backed up before replacing only the verified M60 service with the isolated 65-class wrapper. Original server source frames and backup retention remain intact. M60 has a separate local SSH forward on port 8819; the M57/M58/M59 forwards and review services were preserved. M59 labels and approval status were not changed while the owner reviewed that set. M60 was not opened over the owner's M59 Chrome tab.

Source: `erkanlar-ayvali-kat-(-2)-alvinis-bohem-luna-koltuk-takimi-ve-yemek-odasi-takimi.MOV`, site `erkanlar-ayvali`, SHA-256 `4be6662fd78f5815c0f183ba939d4d189c5c2d88d0a7342566302a069e619e8e`.

The final manifest exactly matches baseline, including consent and train role. Actual M59 sofa rows appear in the background, connecting M60 to the M51–M59 physical-scene group. Keep M51–M60 together when implementing the owner's rotating five-group 3-train/1-validation/1-test plan. No split assignment was changed.

Temporary local source frames, crops, overlays and auth copy are removed after verification. Server originals and private backups remain. No source pixels or credentials are stored in this note or repository. No training, deployment, global taxonomy migration, push or PR performed. Work and verification were performed by Codex; M60 awaits explicit owner approval.
