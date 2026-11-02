# M56 annotation review

Completed: 2026-11-02. Status: annotation complete, awaiting owner approval.

## Verified saved state

- 60/60 keyframes reviewed; `finished=true`, `inventory_done=true`, revision 11.
- Authenticated isolated M56 review service on port 8815 using the existing 65-class taxonomy. Saves used the normal revision-checked API, followed by fresh rereads.
- 891 positive boxes, 172 localized ignore regions, no class-ignore boxes, 152 used physical instance IDs. All 766 baseline teacher proposals were reviewed.
- Every box is accepted, within image bounds and in a valid class. Pending proposals are empty; instance classes are consistent; no physical instance occurs twice in one frame. Unused inventory IDs were pruned.
- Explicit inventory checks cover six main dining chairs, both main sofas, their four loose brown cushions, three separate wall mirrors, the reflective sideboard door, two table holders and the two distinguishable nested gold vessels. Historical exhaustive flags remain false, with empty exhaustive-class scopes.

## Decisions applied

- Follow the established M04–M55 rules: include recognizable distant, small, unlit, clipped and occluded products; use visible bounds and inspect difficult background details at enlarged scale. Do not infer invisible geometry or an expected furniture count.
- The long boucle sofa and the connected sofa containing a black tray are two physical sofas. The tray is integral to the second sofa, not a separate table or sink. White structural back/seat/arm upholstery is not a loose decorative cushion. Each sofa has two separately tracked loose brown cushions. The tan wingback and its loose white cushion are separate products.
- Track the six dining chairs individually through the camera's turn around the table. Reconcile provisional corner-view IDs against later side/end views without adding hidden chairs. Dining chairs are not duplicate armchairs, cushions, toilets or rugs.
- The Nature sideboard is a cabinet, not a table or TV unit. Label its three narrow wall mirrors separately, and label its actual reflective front door as another mirror when recognizable. Reflected furniture, accessories, lights and the consenting operator are local exclusions rather than additional physical products. No frames were dropped.
- Include the flower painting, patterned flat vase, two separate patterned cylindrical cabinet ornaments and two real table holders. The gold footed platter and independently visible nested bowl receive distinct decoration IDs. Their glossy reflections, price cards and unresolved small accessories are local exclusions.
- Preserve the established low TV unit under the gray column as one product. A later enlarged bedroom view distinguishes the nearby bed foot from this TV unit. Wardrobe mirror leaves are real mirror positives; reflected headboards and beds are not duplicated.
- Inspect the navy bedroom, fluted wingbacks, tufted sofa and vanity beyond the opening. Include recognizable loose cushions, actual round mirrors, small gold/white ornaments, bedside cabinet and textile rug. A black tufted headboard belongs to its bed, not a divider or second bed.
- Enlarge the deep showroom and opposite opening to identify real cream/maroon/gray/yellow sofas, individual armchairs and dining chairs, loose cushions, cabinets, stool, paintings and small table ornaments. Keep the white side sofa distinct from the gray sofa. The final close background view resolves a second loose gray-sofa pillow and the actual curtain.
- Label identifiable rail-mounted heads individually, including unlit heads. Do not label an entire black rail as a linear luminaire. Real mesh panels include their supporting posts; posts do not create extra divider instances. Architectural columns, platform steps, shadows and wood floor are not product objects.

## Verification and preservation

All 60 full frames and all 60 overlays were inspected, including five overlay contact sheets. Detail crops covered frames 1, 11, 14, 23, 24, 28, 37, 42, 48, 56, 58 and 60. Full-size overlay checks included 28, 42, 48, 54 and 60. Changed overlays were regenerated; the final corrected sheets and full-size overlays for 48 and 60 were inspected again.

The original revision-0 labels were backed up privately before switching only M56 to its isolated 65-class service. The authenticated wrapper, backup retention, original source frames, existing consent and `train` role were preserved. Final saved labels were freshly reread after completion. M55 annotations and its review tab were left to the owner, who said they would test it and run Finish All Review. This note does not record M55 as owner-approved.

Source: `erkanlar-ayvali-kat-(-2)-çizgi-koltuk-takimi-ve-nature-yemek-odasi-takimi.MOV`, site `erkanlar-ayvali`. The background visibly overlaps the neighboring M54/M55 products and thus the existing M51–M55 connected scene group. Keep M51–M56 together when implementing the owner's rotating evaluation plan; no manifest role or split assignment was changed.

Temporary local frames, detail crops, overlays and the local auth copy are removed after verification. Original server frames and private backups remain intact. No image or credential is included in this note or the repository.

No training, deployment, global taxonomy migration, push or PR was performed. Counts describe annotation work, not detector accuracy. M56 awaits explicit owner approval.
