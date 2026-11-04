# M58 annotation review

Completed: 2026-11-04. Status: annotation complete, awaiting owner approval.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 13.
- Normal authenticated revision-checked review API on isolated port 8817, with fresh rereads and frame-level concurrent-edit guards. Existing 65-class taxonomy reused without a global taxonomy change.
- 501 positive boxes, 103 localized ignore regions, no class-ignore boxes, 107 used physical instance IDs. All 540 baseline teacher proposals reviewed; unused inventory IDs pruned.
- All retained boxes accepted, classes valid, bounds inside 720×1280, pending proposals empty. Instance classes consistent; no physical ID repeated in a frame. Historical `exhaustive=false` and empty exhaustive-class scopes preserved.
- Explicit inventory checks cover the bed, wardrobe and its two real mirror leaves, two bedside cabinets, actual framed portrait and leaf sculpture, vanity and composed mirror, two main white sofas and their four loose floral cushions, round armchair, coffee table, separate bowl, salon rug and actual linear light.

## Decisions applied

- Apply the established owner rules: recognizable distant, small, unlit, clipped and occluded products remain positive. Use visible bounds, enlarged inspection and adjacent views to resolve identity; do not invent hidden geometry or impose a minimum visible-area threshold.
- Treat the navy tufted headboard, base and covered mattress as one bed. The duvet is not another bed; headboard is not a divider. Keep the two bedside cabinets separate. The ornate portrait is a physical `painting_frame`, and the white leaf/feather sculpture is `decoration`, not a table lamp.
- Label the full six-door fluted wardrobe as one product and its two central mirror leaves as actual mirrors. Exclude reflected bedroom products and consenting operator locally inside the glass. Keep every frame. A narrow second mirror leaf at the right edge remains positive where its physical seam and surface are visible.
- The white fluted, black-topped vanity is one cabinet including legs. Its composed asymmetrical round mirror is one physical mirror; circular/reflected forms inside it are not additional mirror instances. Cabinet fluting, feet and plinth are not radiator, divider or wall skirting.
- Track each actual black rail head individually, including unlit heads. Label the physically elongated white fixture `linear_light`; do not label the black rail as a linear light. Hanging bare bulb/socket/cord assemblies are `pendant_light`. Mirror images of fixtures are not duplicate positives. Unresolved distant fixture clusters receive localized exclusions rather than guessed head counts.
- Distinguish the two main curved white sofas: one plain sofa and one sofa with an integrated central tray. Hinged oval upholstered arms, sliding back supports, fixed seat/back pads and the integrated tray belong to the sofa. Remove competing armchair, bed and table proposals on those same parts. Each sofa has two separate loose floral cushions; keep clipped identifiable cushions positive.
- The round white tub armchair is separate from both sofas. Remove duplicate dining-chair and toilet proposals. The marble coffee table includes its legs/feet; its actual metallic bowl is a separate decoration. Patterned salon rug and circular bedroom rug are distinct; wood floor and shadows are not rugs or skirting.
- Include recognizable neighboring seating rows, gray/tan wingbacks, dining chairs and tables, actual wardrobe, bed fragments, cabinets, cushions, gold bowls/goblet, vessels, mirror and bamboo plant. Enlarged rear-row inspection restored an additional pale loose lumbar cushion consistently in frames 40, 41 and 55. Price/menu/brand cards and unresolved display inserts receive local exclusions.
- Use the existing `decoration` class for vases and bowls; no new vase class was added. Correct actual wall baseboards separately from furniture plinths. Architectural columns, floor/ceiling steps and trim are not invented product instances.

## Verification and preservation

Inspected all 60 full frames and all 60 overlays, including five overlay contact sheets. Enlarged crops covered frames 20, 30, 33, 35, 38, 40, 41, 50, 55, 59 and 60. Full-size overlay checks included 20, 30, 35, 40, 41, 50, 55 and 60; corrected overlays were regenerated and inspected again. Structural validation and a fresh read after the final save verified the reported state. This is annotation QA, not a detector accuracy claim or owner acceptance.

Original revision-0 labels were backed up privately before replacing only M58's wrapper with its isolated 65-class service. Source files, backup retention and authenticated access remain intact. The final manifest exactly matches the baseline, including existing consent and train role. M57 labels, service, tunnel and the owner's Chrome review were left untouched; no M57 approval is inferred. M58 was not brought to the foreground in Chrome during that review.

Source: `erkanlar-ayvali-kat-(-2)-glory-koltuk-takimi-ve-padova-yatak-odasi-takimi.MOV`, site `erkanlar-ayvali`, SHA-256 `dfc07f175a218802901e7c41b772dbbd23e74cb855f28835219ad193f5348111`.

M58 shows the Padova bedroom and adjacent products already visible in M57/M56, connecting it to the M51–M57 scene group. Keep this physical-scene group together when implementing the owner's rotating 3-train/1-validation/1-test evaluation plan. No manifest role or split assignment changed. A possible cross-set identity question remains for owner review: M58's wider white-sofa views may clarify the M57 rear white seat provisionally called an armchair and its gray pad. This note does not establish a correction to M57 or modify it during concurrent owner review.

Temporary local frames, crops, overlays and auth copy are removed after verification. Original server images and private backups remain. No source pixels or credentials enter this note or the repository. No training, deployment, global taxonomy migration, push or PR was performed. M58 awaits explicit owner approval.
