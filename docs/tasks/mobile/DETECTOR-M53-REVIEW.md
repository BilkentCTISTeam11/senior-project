# M53 annotation review

Completed: 2026-11-02. Status: annotation complete, awaiting owner approval.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 18.
- 65 classes in the isolated authenticated M53 review service, port 8812. Normal revision-checked API saves and fresh rereads were used throughout.
- 561 positive boxes, 205 localized ignore regions, no class-ignore boxes, 55 used physical instance IDs. All 500 baseline teacher proposals were reviewed.
- All boxes accepted, valid classes and image bounds; empty pending proposals; consistent instance classes; no duplicate physical instance within a frame.
- Six main dining-chair IDs and five physical divider-panel IDs were checked explicitly. Historical exhaustive flags remain false, with empty exhaustive-class scopes.

## Decisions applied

- Identify products from visible evidence, including recognizable small, distant, unlit, clipped and partially occluded objects. An adjacent frame helps identity tracking but does not justify guessing a category for an anonymous strip.
- Main dining chairs remain `chair`; the two white wingbacks are separate `armchair` instances. Keep both sofas, their loose end cushions and integrated upholstery distinct.
- Label the sideboard as one `cabinet`, including its relief door, fluted drawer fronts and visible legs. Label its real mirror separately. Reflected furniture, lights, decorations and the consenting operator do not become additional physical products; retain every frame and use local exclusions.
- Later close views resolve two entry mesh panels. Earlier union boxes were revisited and split consistently. Three more panels behind the taupe sofa have distinct IDs. Mesh is not curtain or glass door; wall shadows and architectural columns are not products.
- Close views resolve the blue ewer and matching platter as two separate decorations. Earlier visible examples were corrected. Include the floor vase and identifiable background cabinet vases, dishes, plant, chairs and sofas.
- The four visible linear-light examples refer to the white luminaire housing, not the black track rail. Label every identifiable lit/unlit track head independently.
- Final frame-60 background crop resolves the neighboring Florya wardrobe and a real mirror leaf through the mesh. Label only the visible upper portion. The bright head in that mirror remains a reflection. Other views with only anonymous white surfaces do not receive inferred wardrobe labels.
- Clipped white cushions in frames 43–44 became positives after enlargement. The plain dark post in frame 17 remained anonymous after enlargement and was changed to a local exclusion.
- Furniture gold bases/arm insets are not wall skirting. Source teacher labels such as bed, bathtub, toilet, kitchen units and radiator on sofas/sideboards were corrected.

## Verification and preservation

All 60 full frames and all 60 overlays were inspected. Detail-crop frame groups: 1, 5, 9, 12, 17, 28, 29, 34, 41, 43, 44, 50 and 60. Final full-size overlay checks included 9, 29, 32, 41, 43 and 60; changed overlays were regenerated before completion.

The original revision-0 labels were backed up privately before the isolated 65-class service transition. Existing backup retention, source frames, consent and `train` role were preserved. Intermittent SSH tunnel disconnections were recovered; pending batches were retained locally and saved only after reconnecting. Completion and the final saved labels were verified with a fresh API reread.

M53 covers the Sanna/Berlin seating and Salda dining display at `erkanlar-ayvali`, overlapping products visible from M52's Florya display. M51 and M52 already overlap that showroom. Keep M51/M52/M53 in the same connected scene/product group when implementing the owner's rotating evaluation plan. This is a grouping observation; no split role or manifest has been changed.

No training, global taxonomy rollout, deployment, push or PR was performed. Counts describe annotation work, not detector accuracy. M52 was explicitly approved by the owner before M53 started; no explicit M51 approval was found in the available conversation.
