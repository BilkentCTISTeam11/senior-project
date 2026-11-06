# M29 annotation review

Completed: 2026-11-06. Status: annotation complete, awaiting owner quality approval.

The owner requested M29. Fresh initial metadata showed 0/60 reviewed at revision 0. Only M29 labels were changed.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 14, verified by a fresh authenticated API read.
- 515 accepted positive boxes, 85 localized ignore regions, no class-ignore boxes, 42 used physical instance IDs. Initial teacher proposals: 666 boxes. Unused provisional inventory entries were pruned.
- All boxes have positive dimensions within the 720×1280 frame, supported classes and consistent inventory mappings. No instance occurs twice in one frame. Pending queues are empty. Historical exhaustive flags remain false with empty scopes.
- Revision-checked API writes and per-frame concurrent-edit guards were used. Each save was compared against a fresh server read; no direct live label-file edits. Final manifest exactly matches the baseline.

## Decisions

Apply the owner-refined YOLOX-S / RoomPlan policy: recognizable distant, clipped, partially occluded and unlit objects stay positive. Bound visible physical parts, including furniture feet and table bases. Adjacent views establish identity without inventing hidden geometry.

- One main dining table and six distinct chair IDs tracked through the camera circuit. Include chrome loop feet, both visible table pedestals and their bases. The black/gold shallow plate assembly is one decoration. Price cards and their display stands receive localized exclusions.
- The connected cream sideboard is one cabinet, including its feet and integral ribbed handles. The independent circular decorative wall mirror is one mirror. The central sideboard insert is also a true mirror: close views 44–50 show reflected exterior floor and the operator's feet. This is different from the owner-confirmed transparent bronze glass in M39/M40. Both actual mirror units remain positive; reflected furniture, lights, plants and people do not become extra physical objects.
- Two silver/gold jars on the sideboard are separate decorations. Enlarging frame 48 resolves **three** independent gold figurines: two taller globe-bearing figures and a smaller foreground figure. Added the miniature retrospectively in frames 9–16 and used separate IDs in close frames 47–51. Shadows are excluded from product bounds.
- The orange object behind the far dining chair is a pedestal vase, clear in frames 37–40. It is decoration, including its visible pedestal. Earlier clipped occurrences were reconciled after the unobscured views; no imaginary hidden body.
- Metal mesh panels are room dividers. Recognizable neighboring dining chairs, table, sofa, loose pillows, wardrobe and bed remain positive through openings/mesh. Printed forest wallpaper is not a real plant. The narrow background in frame 21 was enlarged to separate the actual chair, sofa and loose pillow.
- Each actual rail head uses `track_light`; recessed downlights use `spotlight`, including unlit disks. The black rail head in frames 18–20 and the nearby recessed downlight are distinct fixtures. Glare streaks, ceiling beams and ceiling steps are not extra products. Enlarged right-divider crops confirm another recessed light in frames 12–14; all three occurrences were added and rechecked.
- Actual wall skirting stays positive. Cabinet trim/plinths, floor seams and cast shadows are not additional skirting products. Consenting people/reflections do not trigger frame deletion. No frames were dropped.

## Visual QA and preservation

Viewed all 60 source frames and all 60 saved overlays in five contact sheets. Detail crops covered frame 1's distant background, frame 21's narrow opening, frame 48's figurines, the figurines in frames 9–16 and right-divider lighting in frames 11–14. Full-size final overlays included 13, 48 and 60. The corrected right-divider overlays were regenerated; frame 13 was rechecked at full size. Structural assertions and the final API reread passed. This is annotation verification, not model accuracy evaluation or owner acceptance.

Original labels were privately backed up at `/home/ulas/renoda-veri/.tmp/m29-lighting65/pre-review-labels-r0.json`. Only the verified M29 review service was replaced with the existing isolated 65-class compatibility package, retaining class order and historical backup handling. M29 is served on port 8788. Access used the owner's verified SSH pane; M39/M40 forwards were preserved. No other pane/service or video's allocation was modified.

Source: `erkanlar-ayvali-kat-2-serenity-yemek-odasi-takimi.MOV`, site `erkanlar-ayvali`, SHA-256 `b89019e6c09a85c682976d8cf5e91616bd380df44bd2d1222e8ffa79ba79f677`. Existing store/train metadata was preserved. No split assignments changed; actual overlapping scenes/products must remain grouped under the owner's rotating five-group 3-train/1-validation/1-test plan.

Temporary local frames, crops, overlays and the authentication copy were removed after verification. Server originals and the private baseline backup remain. No source images or credentials are committed. No training, export, deployment, push or PR. Work and verification by Codex; explicit owner quality approval remains pending.
