# M40 annotation review

Completed: 2026-11-06. Status: annotation complete, awaiting owner quality approval.

The owner explicitly requested M40 from Dilara's allocation. Fresh metadata showed 0/90 reviewed at revision 0. Only M40 was changed; no other assignment or video labels were modified.

## Verified saved state

- 90/90 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 25 at the final authenticated API reread.
- 1,131 positive boxes, 166 localized ignore regions, zero class-ignore boxes and 195 used instance IDs. The baseline contained 852 teacher proposals. Provisional unused objects were pruned before completion.
- Every retained box is accepted, has valid dimensions within its source frame, belongs to a supported class and has a matching instance/class inventory entry. No physical ID occurs twice in one frame; pending queues are empty. Historical exhaustive flags remain false with empty scopes.
- Revision-checked API writes and frame-level concurrent-edit guards were used throughout. Each successful save was freshly read back and compared with the server response. No direct label-file writes.
- Explicit final inventory checks cover the six dining chair IDs, separate straight and sectional sofas, both headboard wall sconces and both pendants, six bronze wardrobe glass door IDs and two real stored pillows. No provisional wardrobe mirror IDs remain.

## Decisions and difficult regions

Apply the owner-refined annotation method for YOLOX-S / RoomPlan: recognizable distant, small, clipped, occluded and unlit products remain positive. Use visible physical extents, including feet, bases and pendant suspension; do not infer hidden geometry.

- **Owner clarification: the wardrobe has see-through bronze glass doors, not mirror doors.** The owner explicitly selected “İçi görünen bronz cam kapak.” Corrected every earlier wardrobe-door mirror classification to `glass_door`, while keeping the wardrobe positive. The two actual pillows stored behind the glass are positive where distinguishable in frames 45, 47 and 52. Internal fixed shelves belong to the wardrobe. Reflected beds, sofas, operator, lighting and floor boxes do not create additional physical products; local reflection masks avoid the actual stored pillows.
- The independent dressing and dining mirrors remain `mirror`. Their reflected bowls, furniture and people are not additional products. Mirror masks are localized within reflective surfaces; real bowls and furniture outside them remain positive. All 90 frames were retained; no Drop frame operation.
- The dressing cabinet is one connected piece, including the pedestal supporting its right extension. Reject duplicate table/TV-unit/sink proposals and furniture-plinth-as-skirting proposals. Its actual pedestal bowl and small green glass ornament are separate decorations where visible.
- Headboard-mounted gold bar lights are `wall_sconce`, independently from the two suspended teardrop `pendant_light` fixtures. Both are positive, including their visible bodies and mounts/suspensions. Recessed ceiling lights remain `spotlight` when unlit; individual rail heads are `track_light`, not the complete rail. The slender freestanding white-shaded light in the dining corner is `floor_lamp`; its cast shadow is not a second lamp.
- The straight sofa and opposite sectional sofa are separate physical products. Corrected the initial shared identity after the camera exposed the sectional. Loose white and brown pillows are individually positive; integral segmented back and seat padding stays part of the sofa. Added clipped loose pillows and the lounge-chair pillow during overlay QA.
- The main dining table has six distinct chairs. Track them by physical layout through opposite-side views. Keep visible chair feet even when partially occluded by the table; do not duplicate overlapping proposals. Price cards are local exclusions, while actual lidded jars and the two small sideboard bowls remain separate decorations.
- Metal mesh panels are `room_divider`, not glass doors. Recognizable furniture and lighting behind them remain positive. Neighboring showroom furniture includes a separate dining composition, sideboard/mirrors, dresser/stool, TV base and television, sofas, armchairs, bed, wardrobe, loose cushions and bamboo arrangement. These are not suppressed merely because they are distant or behind the mesh. Printed mural foliage is not a real potted plant.
- The neighboring bamboo arrangement is a single plant grouping. Real framed pictures, small photo frames, candelabra, figurines and jars are positive when distinguishable. Product images inside artwork and mirror reflections are not independent products.
- Keep actual wall skirting; exclude sofa trim, cabinet plinths, floor seams, wall/ceiling beams, architectural caps and shadows. No new step or ceiling-level product class was introduced.

## Verification and preservation

Viewed all 90 full source frames and all 90 annotated overlays in eight contact sheets. Enlarged detail crops covered frames 8, 14, 15, 16, 45, 51, 52, 53, 54, 55, 83 and 84, including furniture behind mesh, glass transparency/stored pillows, distant lighting and small decorative objects. Full-size overlay checks included 45, 55, 83 and 90. Following overlay QA, corrected frames 8, 13, 14, 16, 54, 55 and 56 were regenerated and viewed again. Structural assertions and the final fresh API reread passed. This establishes annotation completion, not detector accuracy or owner quality acceptance.

Original revision-0 labels were privately backed up to `/home/ulas/renoda-veri/.tmp/m40-lighting65/pre-review-labels-r0.json` before replacing only the verified M40 review process. The service uses the existing isolated 65-class review package on port 8799, preserving the original class order and existing team-access/backup behavior. No global taxonomy migration. The owner SSH pane was verified before use. One save attempt failed because its SSH tunnel had disconnected; restoring the same tunnel allowed the pending save to succeed. No failed request is counted as saved.

Source: `erkanlar-ayvali-kat-3-soprano-yatak-yemek-odasi-takimi-ve-tetra-koltuk-takimi.MOV`, site `erkanlar-ayvali`, SHA-256 `10a41c8ad3be7190d969b22bd2d0bb281ebf48048d3d8c33746dd56066f3d072`. Final manifest exactly matches baseline. Existing store/train metadata and owner-authorized consent handling were preserved. No split assignment changed. Neighboring showroom products overlap other recordings, so group actual shared scenes/products under the owner's rotating five-group 3-train/1-validation/1-test plan; M numbers alone do not establish independent scenes.

Temporary local source frames, crops, overlays and the authentication copy were removed after verification. Server originals and the private revision-0 backup remain. No pixels or credentials are included in the repository. No training, export, deployment, push or PR. Work and verification by Codex; M40 awaits explicit owner quality approval.
