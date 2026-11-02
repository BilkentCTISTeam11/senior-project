# M52 annotation review

Completed: 2026-11-02. Status: owner approved in the annotation conversation on 2026-11-02.

## Verified saved state

- M52: 60/60 keyframes reviewed; `finished=true`, `inventory_done=true` at revision 14.
- 65-class isolated review service on port 8811, using the existing authenticated, revision-checked labels API.
- 454 positive boxes, 173 localized ignore regions, no class-ignore boxes, 73 used physical instance IDs. The 480 original teacher proposals were reviewed rather than accepted wholesale.
- Fresh API reread matched the saved labels. All boxes were accepted, within image bounds and assigned a valid class. Instance classes were consistent and no physical instance appeared twice within a frame. Pending proposals were empty.
- Historical exhaustive flags remain false with empty exhaustive-class scopes. Completion does not claim exhaustive negative coverage for the expanded taxonomy.

## Decisions applied

- Review recognizable unlit, distant, clipped and partially occluded products without a fixed minimum visible-area threshold. Use close crops where needed.
- Treat the physical wardrobe as one wardrobe and its paired mirrored leaves as one mirror assembly. Exclude reflected furniture, rail lights and the consenting camera operator with local ignore regions; retain every frame.
- Keep the main bed, its two bedside cabinets and the vanity/dresser as distinct physical products. The dresser is `cabinet`; its integrated knee space does not create a second table. Furniture plinths are not wall skirting.
- Separate the three mesh room dividers, preserving gaps between them. Do not label cast wall shadows as curtains. The separate visible folded black drape is a curtain.
- Include recognizable background dining chairs/tables, armchairs, loose cushions, vases and rail heads. In the blurred transition frame 48, enlarged inspection resolved additional table/chair silhouettes, two nesting tables and decorative objects. Anonymous fragments remain localized ignores.
- Treat the yellow sectional sofa as one physical sofa. Its loose cushions are separate instances. The architectural spiral staircase is not a room divider.
- Do not fabricate examples of the new linear, troffer or flush-ceiling categories when the fixture cannot be identified from visible evidence.

## Visual verification and preservation

All 60 full frames and all 60 box overlays were inspected. Detail crops covered frames 6, 10, 12, 27–31, 46–50, 54–55, 58 and 60; final full-size overlay checks included 12, 27, 48, 49, 54 and 60. The last nesting-table addition in frame 48 was validated by an API reread.

Original source frames, existing consent and split role were preserved. The original revision-0 labels were backed up privately before the isolated service transition. Existing server backup retention remains enabled. No training, deployment, global taxonomy rollout or dataset-role change was performed.

M51 and M52 visibly overlap the same Florya bedroom/showroom products at `erkanlar-ayvali`. Keep them in the same connected scene/product group when implementing the owner's rotating five-group evaluation plan; their different M codes do not establish independent scenes. Group membership has not been changed by this review.

Counts describe annotation work, not detector accuracy or a trained 65-class model. The owner explicitly approved M52 before requesting M53. No explicit M51 approval was found in the available conversation; its annotation completion remains separate from owner approval.
