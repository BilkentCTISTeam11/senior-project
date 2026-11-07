# M28 annotation review

Completed: 2026-11-07. Status: annotation complete, awaiting owner quality approval.

The owner requested M28. Verified initial labels were revision 0, with 0/60 reviewed. Only M28 labels were changed.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 18 at the final fresh authenticated API read.
- 1,225 accepted positive boxes, 119 localized ignore regions, zero class-ignore boxes and 159 used instance IDs. The initial teacher proposals contained 711 boxes. Unused provisional inventory entries were pruned.
- All boxes have positive dimensions within the actual 720×1280 source frames, supported classes and consistent inventory class mappings. No instance occurs twice in one frame. Pending queues are empty. Historical exhaustive flags remain false with empty scopes.
- Used revision-checked API writes with frame-level concurrent-edit guards; every save was compared against a fresh server read. No direct live label-file writes. The final manifest exactly matches the baseline.

## Decisions and difficult regions

Apply the owner-refined YOLOX-S / RoomPlan policy: recognizable distant, clipped, partly occluded and unlit physical products remain positive. Include visible furniture feet, bases, plant containers and fixture mounts. Adjacent views may clarify identity but do not justify hidden geometry.

- **Owner clarification: the silver-framed Bellona display on the TV unit is a printed showroom mockup.** It remains locally excluded, with no positive television box. Furniture, mirrors and lamps printed inside the advertisement are not physical products. This decision was confirmed while review continued.
- The main TV composition has one floor base and a separate wall-mounted mirrored shelf module. Keep both module and actual mirror surface positive. Its horizontal rails are integral shelf parts. The base's central insert is a real mirror reflecting the rug/floor. Reflected furniture, lights, plants and operator are not additional physical objects.
- The main sofas each have five loose pillows: two fur pillows, two patterned pillows and one central ribbed white pillow. Each visible pillow has a separate ID. The fifth pillow on sofa1 becomes clear in frontal frames 44–49; enlarged early oblique views confirm it is hidden behind the far fur pillow, so no invisible pillow box was added there. Integral upholstery is part of the sofa, not another cushion.
- Both main armchairs have a separate ribbed loose pillow. Their circular arm-end mirror inserts are actual mirrors, as are the main sofa arm inserts. Added recognizable small arm mirrors in earlier sofa views after the close views established the construction. The camera circuit preserves distinct chair/pillow identities; corrected the clipped sofa2 pillow IDs in frame 6.
- Main bamboo is a real shared planter, not independent plants for every stalk. Real distant plants and flower arrangements remain positive. Printed forest wallpaper and cast plant shadows do not create extra plant objects. Keep the white flowering vase on the TV base, tall gold flower vase beside it and separate gold jar on the coffee table. Their table reflections are not duplicates.
- Close frames 54–56 distinguish a real black horse-head ornament beside the gold jar on the adjacent tall wooden cabinet. Both are decorations. Mirror copies of the horse/jar are not extra objects.
- Metal mesh panels are room dividers. Products behind them remain positive when recognizable: neighboring sofas, loose pillows, chairs, dining tables, cabinet/mirror compositions, wardrobe and bed. The Serenity dining set directly overlaps M29. Its sideboard has a true central mirror and three gold figurines; the foreground miniature has its own ID where visible. The orange pedestal vase behind the dining chair is decoration.
- Keep physically distinguishable nesting tables separate. The ending views expose three marble/gold tables; closer side views expose the individual black nesting tables. Distant overlapping table views retain only distinguishable physical bodies, without inventing unseen counts or legs.
- Track heads are individually `track_light`; distinguish recessed spots from the heads and their glare. Frame 27's ceiling crop supports this separation even with motion blur. Mirror-only ceiling lights remain reflections. Enlarging the neighboring bed corner resolves its lamp as a mounted `wall_sconce`, correcting the provisional table-lamp interpretation.
- Actual visible wall skirting remains positive. Ceiling steps, beams, column edges, cabinet trim and floor seams are not additional products. Price cards and printed mockup receive local exclusions. Recognizable objects in blurred frames remain positive; no frames were dropped. Consenting operator reflections do not trigger deletion.

## Verification and preservation

Viewed all 60 source frames and all 60 saved overlays in five contact sheets. Enlarged crops covered frame 1's complex background, frame 10's bed light, frame 27's ceiling, early sofa1 pillow views (1–5 and 14–17), table details (6, 9, 19, 22) and small figurines (46–49). Corrected overlays for frames 6–13, 18–19, 21–23, 30, 32 and 46–49 were regenerated and viewed in two additional contact sheets. Full-size overlay checks included 27, 47, 55 and 60. Structural checks and the final fresh API reread passed. This is annotation QA, not a detector accuracy measurement or owner quality acceptance.

Original revision-0 labels were privately backed up at `/home/ulas/renoda-veri/.tmp/m28-lighting65/pre-review-labels-r0.json`. Only the verified M28 review process was replaced with the existing isolated 65-class compatibility package on port 8787, retaining class ordering and backup handling. The owner's SSH pane was verified before dispatch. Restored forwarding for M28 and the previous M29/M39/M40 review services; unrelated panes/services were preserved. No global taxonomy migration.

Source: `erkanlar-ayvali-kat-2-serenity-koltuk-takimi.MOV`, SHA-256 `c55ad1b3ab09cad0f5792fdee1349f5cb195a7e5b88ee600d76b5490d2ff8e1f`. Existing metadata and split assignments remain unchanged. Actual scene/product overlaps, including the directly visible M29 dining composition, must be grouped under the owner's rotating five-group 3-train/1-validation/1-test evaluation plan; different M codes do not guarantee independent scenes.

Temporary local frames, crops, overlays and the authentication copy were removed after verification. Server originals and the private baseline backup remain. No source pixels or credentials are committed. No training, export, deployment, push or PR. Work and verification by Codex; explicit owner quality approval remains pending.
