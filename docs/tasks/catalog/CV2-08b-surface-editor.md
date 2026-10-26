# CV2-08b — Editor: placing items on supporting surfaces

Concrete editor part of `CV2-08-surface-placement.md` (plan §2, architect S1–S11 binding) on top of
CV2-08a1 (`8b8ac01`: `carriesItems` capability end to end) and CV2-08a2 (`d54fd25`: shared engine
`surfaceSupport` / `surfaceHostOf` / `previousSurfaceBindingsOf`, strict SURFACE host graph, saved-binding
warning, server/web parity). Base `d54fd25`. Web editor only; recessed items stay CV2-09; one guest level.

## 1. Placing a guest

- Adding a product whose default anchor is SURFACE (or choosing "Yüzeye koy" for products whose
  `allowedAnchors` contain SURFACE) enters a **host-pick** state: valid hosts in the room (placed items
  whose product `carriesItems`, anchor FLOOR or WALL, footprint large enough) are highlighted; the
  pointer over a host previews the guest at the support height from `surfaceSupport` (heightMap, else
  bounds) and colours it by the result (`supported` / `footprint` / `hole` / `uneven`).
- Click/tap on a supported spot places the guest: `anchor: SURFACE`, `parentItemId` = host id, world
  position with `y = topY`, rotation = host rotation by default. Escape / tapping empty floor cancels.
- No valid host in the room → a clear notice ("Bu ürünü koyabileceğiniz bir yüzey yok — önce masa, sehpa
  veya dolap ekleyin") and nothing is placed (SURFACE-only guests never fall to the floor, S7).
- Products that allow FLOOR and SURFACE (e.g. kirlent, floor fan, plants) default to their default
  anchor; the 07b `MountSwitch` gains a third option "Yüzey" shown only when SURFACE is allowed;
  switching to it enters host-pick for that item.

## 2. Moving and rotating

- Dragging a guest moves it **on its host's top** (clamped inside the host footprint with the S3
  overhang); dragging it off the host onto another valid host re-parents it (one undo step); dropping
  where no host supports it reverts to the last valid position.
- Host move / rotate / wall change / mount switch (07b) carry guests: world positions and rotations
  updated together in the same transient drag frame and the same final `commit()` (one undo step, S7);
  rotation turns guests about the host centre by the same delta.
- Height handle hidden for guests (height comes from the host).

## 3. Delete, replace, bundles, load

- Deleting a host asks once ("Üzerindeki 2 eşya da silinecek") and removes host + guests in one undo
  step (S7). Replacing a host keeps guests only if the replacement `carriesItems` and every guest still
  gets `supported` support; otherwise the replace is refused with a message.
- `addBundle`: SURFACE members are bound to a fellow member that carries items (S6); if none fits, the
  bundle add is refused with a message.
- Load: guests whose host asset changed are re-snapped to the new `topY` when still supported; if not,
  they stay as saved and the existing validation issue shows (no silent move, 08a2 A-notes).
- The saved-binding WARNING from 08a2 stays visible; the editor offers "Yüzeye yeniden yerleştir"
  (enters host-pick for that guest).

## 4. Catalogue and AI

- CatalogSheet / product card: SURFACE-only products show a small "Yüzey üstü" hint; no new filter.
- AI proposals (FR-AIX-04) omit SURFACE guests or set `parentItemId` explicitly (S6); verify the current
  AI placement path and add the guard.

## 5. i18n, a11y

tr/en strings; host-pick state announced (`role="status"`); keyboard: arrow keys cycle valid hosts, Enter
places, Escape cancels.

## 6. Tests and evidence

- Store: host-pick place sets anchor/parent/y; move clamps on host and re-parents; host move/rotate
  carries guests exactly (positions/rotations) with one undo; delete cascade + undo; replace refusal;
  bundle binding/refusal; load re-snap vs keep; SURFACE-only guest never placed on the floor.
- Component: MountSwitch third option visibility; host-pick notice; keyboard flow.
- Web e2e on the isolated stack (orchestrator-run): place a table lamp on a nightstand, move the
  nightstand (lamp follows), delete with confirmation, undo; mobile + desktop. Fixture products created
  by the test (lamp SURFACE, nightstand carriesItems), cleaned up.
- Scoped web/engine lint/typecheck/unit; no API change expected (if any, API unit + parity).

Workflow: architect closure → Codex %30 → independent code + web/editor review → fixes → isolated e2e →
local commit.

## 7. Architect closure clarifications (2026-10-26, binding; override §1-§6)

E1. One pure engine helper wraps the private `footprintOf` (`validation.ts:145`) + `surfaceSupport` with
    the same dims as `dimsOf` (`editor.store.ts:307-318`); the editor never builds footprints itself.
    Default guest rotation = `placedItemRotationY(host)` (`geometry.ts:24`). The guest base-height rule
    lives in one function (CV2-09 R1/R2 will override it with top − recessDepth).
E2. One pure `carryGuests(before, after, room)` (rigid x/z + rotation about the host centre by the
    `placedItemRotationY` delta; y shifts by the host y delta), called from `moveItem` (:845),
    `rotateItem`/`setRotation` (:928/:937), `setItemHeight` (WALL hosts like duvar-rafi, :912),
    `setItemAnchor` (:896 — remove the :905 refusal and the MountSwitch `carriesItems` cause),
    `replaceItem`, and `setRoom` relevel (:1254-1270). History entries carry guests the same way.
E3. Close the remaining floor paths for SURFACE items: `moveItem` → `settleOnFloor` (:851), `replaceItem`
    floor branch (:815-821), Draggable floor-plane branch (PlacedItemMesh:1033), `addItem` (:657),
    `addBundle` (:741). Replacing a **guest** keeps its parent, sets y to the new top, refuses if
    unsupported.
E4. Refusals reach the user: `replaceItem`/`addBundle` return result types with a reason; CatalogSheet
    stays open with a notice on refusal (CatalogSheet.tsx:98-108). For a SURFACE guest `addItem` commits
    nothing until a host is chosen.
E5. Host-pick state modelled on `wallPick` (store flag :109; Escape handled first, EditorPage:122;
    toolbar hidden, PlacedItemMesh:115); Draggable pointer-down suppressed while picking; touch: tap
    places or explains; hit test = pointer ray vs each candidate's top plane inside its footprint,
    nearest wins; highlight via existing `ItemOutline`/`SelectionRing` (no material changes — CV2-09 R3
    patches cloned materials); candidate list built once on entry, one `surfaceSupport` per pointer
    move for the hovered host only, no `validateScene` per frame; place = one commit; disabled in
    walkthrough; Delete/R blocked while picking.
E6. Deterministic spot: host centre, else the first supported cell centre in a fixed scan order; a host
    is listed only if such a spot exists (highlight list = keyboard list); arrow keys cycle hosts by
    ascending distance from the camera target, ties by item id.
E7. Guest drag commits transient moves only for supported positions (so "revert to last valid" is
    implicit); re-parenting uses the E5 hit test; a re-parented guest keeps its world rotation.
    **Orchestrator decision:** rotating a guest into an unsupported pose is refused with a notice.
E8. MountSwitch: shown when at least two of FLOOR/WALL/SURFACE are allowed, offering only allowed
    options. SURFACE → FLOOR steps out in front of the host then `settleOnFloor`; SURFACE → WALL uses
    `mountOnWall`; both clear `parentItemId`. Choosing "Yüzey" enters host-pick and changes nothing until
    placed. Widen the `setItemAnchor` type.
E9. Delete confirmation for the Delete/Backspace keys (EditorPage:140) and the toolbar button (:268) via
    an in-app confirm (not `window.confirm`, unreliable in the mobile WebView); cascade exists (:944-948).
E10. Load re-snap: after the baseline from the raw saved scene (:503), set y to the top for each
    resolvable, supported guest more than the tolerance away; otherwise leave it. **Orchestrator
    decision:** this does not mark the design dirty (like `pinFixedItems`). Known gap recorded: the
    renderer draws `item.assetVersion` (PlacedItemMesh:52) while validation uses the current asset.
E11. AI: no AI placement path exists (`origin: 'AI'` schema-only; admin-plans.controller.ts:177); §4's
    AI bullet becomes "no code; the engine grants no AI exemption (A6)".
E12. "Yüzey üstü" hint keyed on `anchorType === 'SURFACE'` (no API change).
E13. Bundles: host member = the carrying member whose footprint contains the guest's offset point;
    `offsetY` ignored, rotation follows that host. **Orchestrator decision:** if any SURFACE member cannot
    be placed, the whole bundle add is refused with a reason (no partial bundle).
E14. Tests/e2e additionally: rejection on a sofa (plan §3); save through the server + reload (parity, no
    drift); duvar-rafi host changing walls; host moved onto a raised floor; `setRoom` relevel; Delete-key
    confirmation; re-parenting as one undo step with no history from transient frames. Fixture hosts with
    a real heightMap plus one host without a map (bounds fallback).
