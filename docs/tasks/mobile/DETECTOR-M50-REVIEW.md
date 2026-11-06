# M50 annotation review

Completed: 2026-11-06. Status: annotation complete, awaiting owner approval.

The owner requested one untouched video from the end of Arda's M41–M50 allocation. A fresh server metadata read found M41–M48 finished, M49 at 0/180 revision 0, and M50 at 0/60 revision 0. M50 was selected under that explicit instruction. No other video's labels or assignment were changed; completion flags on Arda's videos do not establish owner quality acceptance.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 12 at final authenticated API reread.
- 561 positive boxes, 115 localized ignore regions, zero class-ignore boxes and 52 used physical IDs. All 597 baseline teacher proposals reviewed; unused provisional IDs pruned.
- Normal authenticated revision-checked API saves, with frame-level concurrent-edit guards, preserved fresh timing metadata and fresh rereads. No direct label-file writes.
- All retained boxes accepted, valid classes and positive dimensions within the 720×1280 source. Pending queues empty; instance/class mappings agree and no physical instance appears twice in one frame. Historical exhaustive flags remain false with empty scopes.
- Explicit inventory assertions cover the sideboard and two mirror faces, its two bowls, separate TV base/upper cabinet/upper shelf, TV bowl and red pot, table candle holder, main table and six chair IDs, main gray sofa and two actual channel sofas beyond the opening, two tall gray armchairs, boucle lounge chair and rear white dining chair. False sink/hob/appliance/AC/radiator/boiler/bath/toilet/hood/rug classes absent from used inventory.

## Decisions and difficult regions

Apply the owner-refined M04–M60 method for YOLOX-S / RoomPlan: recognizable distant, small, unlit, clipped and occluded products remain positive. Use tight visible bounds, enlarged crops and adjacent views; do not impose a size threshold or infer invisible geometry.

- The white Mistral sideboard is one cabinet, including its integrated raised ribbed top, open cubby, glass shelves, handles and visible legs. It is not a TV unit, kitchen composition, radiator, hob or a collection of sinks. Its two actual mirror faces, separated by the fluted vertical frame, have separate physical mirror IDs.
- Two real red/black bowls on the sideboard remain separate decorations. Their mirror images are not additional bowls. The red pot and another red/black bowl seen in the mirror early on are actual products on the different TV base later in the camera circuit; label them as physical positives only when seen directly.
- The wider wall view establishes a TV composition: one low connected TV base, a separate wall cabinet and a separate long wall shelf. Correct the earlier provisional generic-cabinet interpretations consistently. The long shelf is not an air conditioner or hood. A detached door resting on the unit is not a hob; adjacent black floor hardware is locally excluded, not included as guessed cabinet geometry. Actual body and visible feet remain inside the product box.
- The main table has six distinct dining chairs. Track their physical positions as the camera reverses sides, rather than swapping IDs by screen-left/right. Reject overlapping chair/armchair alternatives for the same seat. Integral seat upholstery is not a separate cushion. The three-hole red/black candle holder is one decoration; yellow price cards and the tag beneath the red pot receive tight local exclusions.
- Mirror reflections of tables, chairs, sofas, dividers, people, cards and decorations do not create new physical products. Local reflection exclusions are inside the glass; actual mirrors stay positive. Include real clipped furniture outside the mirror. Keep all 60 frames; no Drop frame operation and no inferred change to consent.
- The actual gray sofa back behind the main table is positive, including visible gold bottom trim. Its trim is not wall skirting. The small loose gray pillow visible above the back in the last views is a separate cushion; fixed rolled arms/back padding on the other lounge seat are integral.
- Enlarged later views distinguish two separate tall gray armchairs, the different boucle lounge seat and a white seat associated with a round dining table. The white seat is a chair; its earlier armchair interpretation was corrected. The small cabinet beside the boucle seat is a cabinet, not table or floor lamp.
- Include distinguishable actual rear channel sofas, dining table/chairs, wardrobe and real mirror leaves, oval mirror and cabinet, track head and chandelier. The wardrobe's reflected furniture and operator remain excluded within its glass. Floor light patches/shadows are not rugs or objects.
- The opaque long white panel leaning near the opening is not established as a mirror. The freestanding white panel/display apparatus beside the channel sofa also lacks reliable product identification. Keep these local uncertainties, remove provisional cabinet/shelf IDs for that apparatus, and do not invent a class from its outline. These are specific owner-review items. They do not suppress recognizable neighboring seating or whole frames.
- Retain actual wall/column skirting where visible. Ceiling/wall marks, structural corners and cast cabinet/person shadows are not additional room dividers or product classes.

## Verification and preservation

Viewed all 60 full source frames and all 60 overlays in five contact sheets. Enlarged crops covered frames 1, 3, 16, 46, 53, 54, 55 and 57. Full-size overlay checks included 1, 7, 36, 55 and 60. Corrected 1, 16, 19 and 55 were regenerated and viewed again after narrowing chair-foot bounds, removing detached floor hardware from TV cabinet bounds and localizing uncertain display panels. Structural validation and a final fresh API read confirmed the saved result. This is annotation QA, not detector accuracy measurement or owner acceptance.

Original revision-0 labels were privately backed up before replacing only the verified M50 service with the existing isolated 65-class review package on port 8809. Backup retention and team-access launcher behavior retained; original server frames, historical backups and all other review services preserved. No global taxonomy migration. The official service access file was copied privately through the owner's SSH pane; no credential log search.

One local command approval review timed out before execution; its absent script and unchanged local revision were verified before the permitted retry. The subsequent API request revealed that the local SSH tunnel had disconnected. Restored the same M50 8809 / M30 8789 / M44 8803 forwards through the owner's existing SSH pane, without restarting server review services; pending saves and final verification then succeeded. No label result is claimed from the failed command.

Source: `erkanlar-ayvali-kat-(-2)-mistral-yemek-odasi-takimi.MOV`, site `erkanlar-ayvali`, SHA-256 `44d9b448153d4447f9a885f3bddc29a6fb4eac5e8b4892adb91a0a74b5c3c837`. Existing store/train metadata and consent preserved; final frame manifest exactly matches baseline. No split assignment changed. Actual adjoining showroom seating/wardrobe views require grouping by overlapping physical products under the owner's rotating five-group 3-train/1-validation/1-test evaluation plan; M codes alone do not define independent scenes. This annotation does not by itself establish a new definitive cross-video grouping.

Temporary local source frames, crops, overlays and auth copy removed after verification. Server originals and private revision-0 backup remain. No source pixels or credentials stored in this note/repository. No training, deployment, push or PR. Work and verification by Codex; M50 awaits explicit owner approval.
