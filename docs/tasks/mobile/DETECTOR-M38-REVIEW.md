# M38 annotation review

Completed: 2026-11-07. Status: annotation complete, awaiting owner quality approval.

The owner explicitly requested M38. Verified initial state was revision 0, 0/60 reviewed. Only M38 labels were changed; active M37 and other allocations were preserved.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 12 at the final fresh authenticated API read.
- 523 accepted positive boxes, 58 localized ignore regions, zero class-ignore boxes and 84 used instance IDs. Baseline teacher proposals: 509 boxes. Unused provisional inventory entries were pruned.
- All boxes have positive dimensions within the actual 720×1280 source frames, supported classes and consistent inventory mappings. No physical instance occurs twice in one frame. Pending queues are empty. Historical exhaustive flags remain false with empty scopes.
- Used revision-checked API writes, frame-level concurrent-edit guards and fresh comparisons after every save. No direct live label-file writes. Final manifest exactly matches the baseline.

## Decisions and difficult regions

Apply the owner-refined YOLOX-S / RoomPlan method: recognizable small, distant, clipped, partly occluded and unlit physical objects remain positive. Include visible feet, bases and fixture mounts/suspensions; do not infer hidden extents from neighboring views.

- The main bed includes its upholstered headboard, mattress/bedding, frame and visible gold feet. Its tree-print blanket is integral bedding; the print does not create plants, and the blanket is not an extra decoration. No separate loose bed pillow is visibly exposed in these views.
- Two bedside cabinets and their actual small abstract dark sculptures have independent IDs. Do not duplicate their wall shadows. The right armchair has one separate loose white pillow; integral seat and arm padding stays within the armchair.
- Both circular bedside fixtures are **ceiling-suspended pendants**, not wall sconces or table lamps. Each `pendant_light` includes the visible canopy, cable and circular bulb/body. The rings cast large wall shadows; those are not additional fixtures. Visible clipped pendant bodies remain positive even when the canopy is outside the frame.
- Each rail head is an independent `track_light`, including the unlit heads. Keep recessed spots separate, including the unlit opening spot. An enlarged ceiling crop in frame 39 distinguishes individual actual heads and recessed lights through the mesh. Aligned the recessed-light IDs across the moving views.
- The two glossy framed white-wing artworks are `painting_frame`, not mirrors. Their visible glare does not imply additional lamps or products.
- The dressing composition is annotated as one cabinet product assembly, including its drawer unit, desktop, support and visible feet. The round actual mirror, fabric stool and small patterned decorative jar are separate objects. Price signage and its stand receive localized exclusions.
- The main wardrobe is one connected furniture unit with its actual feet. Its two central mirror leaves are independent mirror targets. The dressing cabinet, stool, bed, plant, ladder, mesh panels and lights appearing inside these mirrors are reflections, not additional physical objects. The true dressing mirror is similarly separated from its reflected scene. Local reflection masks stay inside the actual mirror target.
- The bamboo beside the door is a real plant with one shared black planter; no separate plant per stalk. Its partly visible earlier occurrences remain positive where recognizable. The black container and furniture plinths are not skirting. Plain door/signage, wall switches, wiring patches, beams and ceiling steps do not become guessed product classes.
- Metal mesh panels are room dividers. Visible actual neighboring dining chairs/table, cabinet/mirror, chandelier, sofas, pillows and distant lighting remain positive. The enlarged opening view in frame 1 distinguishes actual objects behind mesh from those inside the dressing mirror. Later views expose additional dark and white sofas with separate loose pillows.
- Frames 56–57 contain strong motion blur during the exit sweep. Retain distinguishable furniture, cushions, table and actual jar. In frame 56, the distant pink-shaded fixture and small neighboring decorative cluster do not expose a reliable support/type or count; these remain narrow uncertainty regions rather than guessed lamp/decor classes. The ladder and price signage are locally excluded from this product taxonomy. The unresolved clipped white product in frame 58 remains local uncertainty; nearby cabinet, actual dark ornament and wall skirting remain positive.
- No frame was dropped. Consent handling follows the owner's existing instructions. No destructive source-data operation, class addition, training or export.

## Visual verification and preservation

Viewed all 60 source frames and all 60 saved overlays in five contact sheets. Enlarged crops covered frame 1's mesh/background and mirror separation, frame 39's distant ceiling heads, frame 56's distant fixture/decor and frame 57's table/jar. Full-size overlay checks included 15, 39, 55 and 60. Structural assertions and the final fresh API reread passed. Annotation QA does not constitute detector accuracy measurement or explicit owner quality acceptance.

Original revision-0 labels were privately backed up at `/home/ulas/renoda-veri/.tmp/m38-lighting65/pre-review-labels-r0.json`. Only the verified M38 service was replaced with the existing isolated 65-class compatibility package, preserving class order and backup handling. M38 runs on port 8797. The owner's SSH pane was verified before dispatch; M28/M29/M39/M40 forwarding was preserved when adding M38. Other panes/services were not modified. No global taxonomy migration.

Source: `erkanlar-ayvali-kat-2-beste-yatak-odasi-takimi.MOV`, SHA-256 `5819a799a11e42b0f2cf95ed78ed71bd31ec794f452a4d8d211703d9bce3484e`. Existing source metadata and split assignments were preserved. Actual overlapping showroom scenes/products must be grouped under the owner's rotating five-group 3-train/1-validation/1-test evaluation plan; M codes alone do not prove independence.

Temporary local source frames, crops, overlays and the authentication copy were removed after verification. Server originals and the private baseline backup remain. No training pixels or credentials are committed. No deployment, push or PR. Work and verification by Codex; M38 awaits owner quality approval.
