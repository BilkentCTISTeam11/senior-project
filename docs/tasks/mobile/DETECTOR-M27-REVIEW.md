# M27 annotation review

Completed: 2026-11-07. Status: annotation complete, awaiting owner quality approval.

The owner requested M27 and explicitly confirmed that the dark vertical inserts in the gold wardrobe are **transparent glass**. Initial state was revision 0, 0/60 reviewed. Only M27 labels were changed; other allocations, including active M37, were preserved.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 18 at the final fresh authenticated API read.
- 1,035 accepted positive boxes, 64 localized ignore regions, zero class-ignore boxes and 105 used instance IDs. Baseline teacher proposals: 604 boxes. Five unused provisional inventory entries were pruned.
- All positive boxes have supported classes, positive dimensions within the actual 720×1280 frames, accepted status and class-consistent instance mappings. No physical instance occurs twice in a frame. Pending queues are empty. Historical exhaustive flags remain false with empty scopes.
- Revision-checked API writes, frame-level concurrent-edit guards and fresh comparisons after saves. Final completion additionally required an exact current/local label match. No direct live label-file writes. The final manifest exactly matches the baseline.

## Decisions and difficult regions

Apply the owner-refined YOLOX-S / RoomPlan method: recognizable small, distant, clipped, occluded and unlit physical products remain positive. Use visible bounds including feet, bases and mounts; do not infer invisible extents from adjacent views.

- The Alfa L-shaped corner sofa is one connected assembly, including its chaise/end modules and the fixed twin wood panels with cupholder. The close views resolve the initially provisional serving-tray interpretation: this is integral furniture, not a loose decoration. Five actual loose pillows have separate stable identities: three gold and two patterned. Integral seat/back padding is not an extra cushion.
- Three separate nesting tables retain their physical identities through the camera circuit. In the final views the small higher rear table appears to the left of the large table; screen position alone must not exchange its identity with the lower front table. Include visible gold ribbed bases. Price cards are local exclusions, not decorations.
- The TV floor base includes its wood body, integral dark/marble top and structural gold supports. The mounted horizontal upper module is separate. The real black/gold jar remains positive. Furniture plinths, shadows and vertical wall edges do not create skirting objects.
- **Owner clarification: the gold wardrobe has transparent glass doors, not mirror doors.** Three separately visible glass faces retain their identities across views. Remove provisional face-wide uncertainty; do not apply mirror/reflection masks to the transparent leaves. Integral visible interior shelving remains part of the wardrobe assembly.
- The white upholstered object in the bedroom-A opening is a bed. Cross-view comparison corrected several return-angle armchair proposals to this same bed identity. The small actual wall-mounted light is `wall_sconce`, not table lamp. The separate bedroom-B bed, wardrobe, bedside cabinet and gold jar retain independent identities.
- Distinguish the compact grey sofa and its two loose pillows from the beige armchairs and main corner sofa. Enlarged near-chair views retain the separate pointed loose pillow and the visible upholstered arm beyond the bamboo. The gold swivel armchair has its own matching loose pillow.
- Keep the actual dining table, individually visible chairs, cabinet, real wall mirror, yellow flower planter, two table jars, two cabinet jars and dark sculpture. The small wooden round table with an integral lower shelf is one product. Reflected furniture/jars inside the wall mirror are not extra physical products.
- Three independent metal mesh panels are room dividers, not curtains or glass doors. Recognizable bedroom furniture, plants and other products behind them remain positive. Corrected early broad panel boxes to separate physical panel identities.
- Bamboo arrangements are separate shared-planter products, each including its visible black container. Do not create a plant per stalk. Printed forest wallpaper and cast foliage shadows are not physical plants. The standalone mixed open-shelf/closed-door cabinet is one cabinet; its visible horse sculpture and grey, blue and gold vessels are separate decorations.
- The neighboring Serenity products overlap M28: sofas and loose pillows, armchairs, coffee table/jar, TV base, actual mirror inserts, flower vessels and mesh panels. Bamboo occlusion initially divided one fur pillow into two apparent parts; the enlarged comparison merges those into one physical pillow. **The Bellona TV-shaped display is the same owner-confirmed printed showroom mockup from M28**, locally excluded with no positive television label. Objects printed inside its advertisement are not physical products.
- Each actual rail head is one `track_light`, including unlit heads. Enlarged ceiling comparisons retain their bodies/mounts and separately identifiable unlit recessed spots. Ceiling steps, rails and glare do not become additional lights. Real wall skirting remains positive where visible.
- No frame was dropped. Consent handling follows the owner's existing instructions. No class addition, destructive source-data operation, training or export.

## Visual verification and preservation

Viewed all 60 source frames and all 60 saved overlays in five contact sheets. Enlarged crops covered wardrobe glass (10, 13), background furniture/dining and bedroom details (13, 16, 19, 28, 38–41, 54), bamboo-occluded Serenity furniture/flowers/pillows (23, 45, 47), final nesting tables (55), near-chair detail (56), and ceiling heads/spots (7–10). Corrected overlays were regenerated and viewed in four additional contact sheets. Full-size overlay checks included 10, 23, 54 and 60. Structural assertions and the final fresh API comparison passed. This is annotation QA, not detector accuracy measurement or owner acceptance.

Original revision-0 labels were privately backed up at `/home/ulas/renoda-veri/.tmp/m27-lighting65/pre-review-labels-r0.json`. Only the verified M27 process was replaced using the existing isolated 65-class compatibility package, preserving class order and backup handling. M27 runs on port 8786. Server access used the verified owner's SSH pane; M28/M29/M38/M39/M40 forwarding was preserved. A connection timeout interrupted one save attempt; the local forward was restored and the guarded API save was retried. Other panes/services were not modified. No global taxonomy migration.

Source: `erkanlar-ayvali-kat-2-alfa-kose-takimi.MOV`, SHA-256 `b338c2e1226a834bee0e2aad01783bd3c4a0fe2bc6a98ae64bd3501f3f3acdc1`. Source metadata and split assignments were preserved. Actual overlapping showroom scenes/products, including the Serenity overlap with M28, must be grouped under the owner's rotating five-group 3-train/1-validation/1-test evaluation plan; M codes alone do not prove independence.

Temporary local source frames, crops, overlays and the authentication copy were removed after verification. Server originals and the private baseline backup remain. No training pixels or credentials are committed. No deployment, push or PR. Work and verification by Codex; M27 awaits owner quality approval.
