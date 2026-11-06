# M30 annotation review

Completed: 2026-11-06. Status: annotation complete, awaiting owner approval. The owner explicitly assigned M30 to this session despite its earlier inclusion in Kağan's M21–M30 batch. No other assignment or video was changed.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 13 at final authenticated API reread.
- 595 positive boxes, 155 localized ignore regions, zero class-ignore boxes and 95 used physical IDs. All 551 baseline teacher proposals reviewed; unused provisional inventory IDs pruned.
- Normal authenticated revision-checked API saves only, with frame-level concurrent-edit guards and fresh rereads. Current timing metadata preserved. No direct label-file edits.
- All boxes accepted, valid classes and dimensions within the 720×1280 source frame; pending queues empty. Instance/class mappings agree, no physical ID duplicated in a frame. Historical exhaustive flags remain false with empty scopes.
- Explicit inventory assertions cover the bed, wardrobe, connected vanity, round mirror, two wardrobe mirror leaves, two nightstands and their separate jars, vanity vase, two bed pillows, two mounted sconces, lounge armchair, rear dining table and six chair IDs, four narrow headboard mirror strips, and rear chandelier. False sink/hob/appliance/fan/bath/toilet/fridge classes are absent from used inventory.

## Decisions and difficult regions

Follow the owner-refined M04–M60 method for YOLOX-S / RoomPlan: recognizable distant, small, unlit, clipped and occluded products remain positive. Inspect enlarged crops and adjacent views; do not invent hidden extents or impose a minimum-size threshold.

- The Serenity bed is one physical bed, including its upholstered base, curved padded headboard and integral mirrored side wings. Its two separate loose patterned pillows are cushions. Ordinary bedding/coverlet is not a separate decoration or rug. Bed plinths are not wall skirting.
- Both headboard-mounted glass sconces are `wall_sconce`, not table lamps. Include the visible glass, mounting body and backplate. Four actual narrow mirror strips on the side wings receive separate consistent mirror IDs, including oblique clipped views. Reflected copies of bedside jars, bed, wardrobe and people are not additional products.
- Keep the two real bedside cabinets and their two gold jars separate from one another and from jar reflections. The larger gold vase on the vanity is another decoration. Recognizable small gold fragments were added back into early/occluded views after cross-view checking.
- The connected white vanity, including its two drawer cabinets and raised transparent display bridge, is one cabinet. The bridge is not sink, hob or separate table; round metallic door ornaments are integral hardware, not washing-machine doors or additional mirrors. Remove competing sink, kitchen-unit, TV-unit and appliance proposals. Its actual round wall mirror is a positive.
- The wardrobe includes both opaque doors and two central mirror leaves. Close views in 41–42 and 54–55 show primarily reflected furniture. In 54–55 the round vanity mirror, vase and cabinet themselves are inside the wardrobe reflection: do not create duplicate physical products or second-order reflection labels. Local reflection exclusions were narrowed to interior glass rectangles, especially along oblique edges; avoid white door faces and mirror frames.
- Mesh panels are room dividers, not glass doors. Split the two separate headboard-side panels around the structural column. The main foreground metal-framed lounge seat is an armchair. More complete dining views resolve the smaller seat behind the other divider as a dining chair; this correction was applied back to early frames rather than retaining a class change.
- Include distinguishable rear dining chairs/table/platter, turquoise vase, plants, gray sofa and armchairs, white seating group and loose pillows, side tables, framed art, wardrobe and real mirror leaf. Fixed cylindrical arms/back padding are integral seating. Fabric samples, cards, display rack and unresolved tiny product fragments receive narrow local exclusions.
- In the final enlarged rear view, annotate individual actual rail heads and recessed spots through mesh, plus the chandelier. Lamps visible only in mirrors are reflections. Gray ceiling patches lack reliable fixture structure and are left as localized uncertainty rather than guessed spots. Ceiling steps, columns and cast shadows are architecture, not room dividers or new product classes. True visible wall baseboards remain positive.
- The wired white/silver device at the beam corner, most clearly visible in frames 27–29, remains unresolved. A specific owner question was sent; no answer was received before completion. Its provisional track-light labels were removed and replaced with localized ignore regions in frames 6–11 and 27–29 (and the clipped frame-28 view). Do not infer a camera or light class without identification. This is a specific owner-review item, not a whole-frame exclusion.
- All 60 frames retained; no Drop frame operation. Existing consent and the owner's consenting-person instruction preserved.

## Verification and preservation

Viewed all 60 full source frames and all 60 overlays in five contact sheets. Enlarged crops covered frames 1, 7, 8, 9, 27, 33, 35, 48, 57, 59 and 60. Full-size overlay checks covered 8, 18, 35, 54 and 60; final corrected 54, 55 and 60 were regenerated and viewed again. Structural validation and the final fresh API read confirmed the reported state. These checks are annotation QA, not detector accuracy measurement or owner acceptance.

Original revision-0 labels were privately backed up before stopping only the verified original M30 service and starting its isolated 65-class package on port 8789. Existing backup-retention and team-access launcher behavior retained; original server frames and all other review services preserved. No global taxonomy migration. Local SSH forwards for M30 8789 and M44 8803 are maintained through the owner's existing SSH pane. M44 labels were not changed. M30 was not opened over an existing user review tab.

Source: `erkanlar-ayvali-kat-2-serenity-yatak-odasi-takimi.MOV`, site `erkanlar-ayvali`, SHA-256 `dfe5bd6552896da0f0f7bff63eaf61bca20a580dc918a7b19d7b64d42a95420b`. Existing store/train metadata and consent date 2026-10-13 preserved; the final frame manifest exactly matches baseline. No train/validation/test assignment was changed. Group overlapping actual showroom products together under the owner's rotating five-group 3-train/1-validation/1-test evaluation plan; this review does not establish a new cross-video grouping solely from code numbers.

Temporary local source frames, crops, overlays and auth copy removed after verification. Server originals and private revision-0 backup remain. No pixels or credentials stored in this note/repository. No training, deployment, push or PR. Work and verification by Codex; owner acceptance remains pending.
