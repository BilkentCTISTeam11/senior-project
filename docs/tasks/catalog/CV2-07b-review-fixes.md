# CV2-07b — review fixes (2026-10-25)

Independent Code Reviewer: approve with small fixes (scene-engine 266, web editor+pages 224). Independent
web/editor reviewer: ship after U1/U2. Orchestrator full run: build/typecheck/lint pass; web 254,
scene-engine 266 (a worker test failure was an unrelated earlier regex follow-up, fixed in `fce92a0`).

## UI (web/editor review)
U1. `MountSwitch.tsx:111`: stop propagation only for arrow keys (Ctrl/Cmd+Z, Ctrl+S, Escape, Delete, R
    must keep working after a click).
U2. Tapping the disabled wall option shows the reason in a small `role="status"` line (or the editor's
    notice); `aria-describedby` on the disabled radio; no `title` on enabled options.
U3. Phone layout: visible labels "Zemin" / "Duvar" (en "Floor" / "Wall") with the full phrase in
    `aria-label`; segments `h-full min-w-8`, group `p-0`; place the switch at the end before
    Replace/Delete so it doesn't jump when rotate hides.
U4. `CatalogSheet.tsx:43`: reset `mountableOnly` together with navigation on a rail branch change.
U5. Badge position top-right under the 3D badge in both CatalogSheet and ProductCard.
U6. DiscoverPage: chip right after "Tümü" with a divider.
U7. Copy: en `catalog.mountable` "Wall-mountable"; tr `editor.mount.carriesItems` "Üzerinde başka eşya
    varken yerleşimi değiştirilemez."
U8. Disable the switch while dragging (subscribe to `dragging`).

## Code (code review)
C1. `PlacedItemMesh.tsx` ~1008-1027 (`wallUnderRay`): if the wall under the pointer is shorter than the
    item, keep the current wall or fall through to `nearestMountWall`.
C2. Fallback ~1052-1058: run the inward-side test on the pointer point clamped into the floor polygon
    (not the item's current position); engine test for the L-room hop case.
C3. Store test pinning the new `moveItem` order (clamp, then floor height at the clamped point near a
    raised area).
C4. e2e: wait for the PUT response (or `expect.poll` the saved design) after save, in both saves.
C5. e2e: create its own floor-only product instead of relying on "Rota Açık Kitaplık".
C6. e2e cleanup also removes the design (ignore cleanup response errors explicitly).
C7. Use the corner-min ceiling helper in `replaceItem` maxY and `addItem` wall height too.
C8. `catalog.api.ts` `fromSearchParams` reads `mountable`/`allowsAnchor`.

## Second-takeover source review — 2026-10-25

Fresh independent Code and web/editor reviews approve the inherited source/test design; original
C1–C8/U1–U8 fixes are accepted at source level. No runtime/visual pass is implied. Full reports:
CV2-07b-takeover-code-review.md and CV2-07b-takeover-web-review.md.

Two concrete P3 UI corrections will be implemented before actual browser verification:
- T1: MountSwitch's tapped disabled-status string survives a replacement/undo that restores a
  fitting product on the same item id, leaving a stale no-wall reason next to an enabled switch.
  Display only the currently relevant disabled cause for the current item/option; preserve U1/U2
  focus, key propagation and touch explanation behavior. Do not retain a translated stale string.
- T2: Discover keeps previous query data while the new mountable filter loads, so floor-only cards
  can remain visible under the active chip. Hide incompatible placeholder results/show loading for
  this new filter transition until actual filtered data arrives, without broadening Search/category
  pagination behavior. A delayed/placeholder-response regression must prove the observable UI.

Failure-path fixture registry and additional opening/structure switch tests were nonblocking code
review suggestions; no new product behavior or architecture change is authorised by those notes.

Final closure: both T1/T2 accepted by independent web follow-up; full current source/runtime accepted
by Code Reviewer. Mobile/desktop e2e2/2 and seven actual frames accepted with stated limits.
No mandatory finding remains; source/runner/runtime history is in the takeover reports/validation.
