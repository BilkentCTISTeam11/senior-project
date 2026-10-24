# CV2-08 — Placing items on top of supporting surfaces

ClickUp: Katalog v2 (parent z8tj1hpghh); relates to subtask 1 (editor) and CV2-07 (mounting). Status:
architect-reviewed plan (2026-10-24, APPROVE WITH CLARIFICATIONS, §5 binding). Owner rule (2026-10-24): an item that goes on a surface can
**only** be placed on something, and that something must itself be marked as a surface that can carry
items (e.g. a microwave on a worktop or cabinet, a lamp on a nightstand — never on a sofa or a bed).

## 1. Current state (verified at `68bc4c3`)

- Scene items store `anchor` and, for SURFACE, `parentItemId` (`packages/scene-schema/src/index.ts:198`).
- The engine already blocks a SURFACE item without a host or not overlapping its host
  (`packages/scene-engine/src/validation.ts:237-265`, `ANCHOR_SURFACE`), but it accepts **any** placed
  item as host — no check that the host can carry things, no height check.
- The editor never sets `parentItemId` (only read when deleting hosted children,
  `editor.store.ts:743`), so every SURFACE product is currently blocked once placed.
- Assets carry a 16×16 `heightMap` (min/max per cell, `apps/worker/src/glb.ts:177`) already used for
  opening collision (`openingCollision.ts`, `snap.ts`) — usable to find a host's top surface.

## 2. Rules

1. **Guest:** a product whose effective anchors (CV2-07: category rule ∪ default) include SURFACE.
   If SURFACE is its only anchor, it can exist in a scene only on a host. If it also allows FLOOR
   (e.g. `kirlent`, floor fan), the editor offers both, like the CV2-07 mount switch.
2. **Host capability:** a new category-level flag `carriesItems` (on `CategoryPlacementRule`, default
   false), seeded true for leaves with a usable top: worktop/kitchen units (`tezgah`, `mutfak-dolabi`),
   tables (`yemek-masasi`, `sehpa`, `yan-sehpa`, `calisma-masasi`, `toplanti-masasi`,
   `konsol-dresuar`, `makyaj-masasi`, `bar-arabasi`), storage tops (`komodin`, `sifonyer`,
   `tv-unitesi`, `dolap`, `vitrin`, `kitaplik`, `duvar-rafi`, `ayakkabilik-portmanto`,
   `lavabo-dolabi`), and appliances commonly used as tops only if the owner wants (`camasir-makinesi`,
   `kurutma-makinesi` — off by default). Sofas, beds, chairs, rugs, lamps, decor, openings and
   surface-kind products never carry items. Admins edit the flag in the existing placement page.
3. **Valid placement** (engine, shared by web and server): the guest's footprint lies inside the
   host's top footprint (not mere overlap) with a small margin; the guest's base height equals the
   host's top height at that spot (from the host asset's heightMap, falling back to the host's bounds
   height) within a tolerance; the host is a placed item whose product `carriesItems`; total stack depth
   limited (guest of a guest not allowed in the first version); guests are not counted as floor
   collisions with their own host.
4. **Editor:** dragging or adding a SURFACE guest shows valid hosts highlighted; dropping sets
   `parentItemId`, snaps Y to the host top and keeps it inside the top area; moving/rotating the host
   moves its guests (relative transform); deleting the host asks to delete or drop guests (already
   partly there). A guest with no valid host in the room shows a clear message instead of being placed
   on the floor.
5. **Persistence/compat:** existing scenes keep their data; a SURFACE item whose host no longer
   carries items (flag turned off later) is a WARNING, not a BLOCK (same policy as CV2-07 B5).
6. **Catalogue/seed:** the CV2-05a role table's `surface` mount maps to the SURFACE anchor; seed/
   import fill `carriesItems` for the leaves above through the same placement-rule data migration as
   CV2-07 07a.

## 3. Delivery split

- **08a engine/API/data:** `carriesItems` column + data migration, API exposure (product dims/editor
  batch), engine rule (inside-top, height from heightMap, host capability, no nested guests, collision
  exemption), server design validation through the same engine path, unit tests with real heightMaps.
- **08b editor:** host highlighting, drop-to-host, Y snap, guest follow on host move/rotate, delete
  flow, messages, undo as one step; e2e: microwave on a kitchen unit, lamp on a nightstand, rejection
  on a sofa.
- Ships after CV2-07a (shares the effective-anchor set and the placement-rule migration).

## 4. Questions for the architect

Is `carriesItems` better as a category-rule column or derived from the role table at seed time only?
Can the heightMap resolution (16×16) give a reliable top height for tables with thin tops and open
shelves, or should hosts declare a top height? Relative transform storage for guests (keep world
position + parent id vs local offset)? Interaction with CV2-03 surface-kind products (excluded) and
CV2-04 openings (excluded).

## 5. Architect clarifications (2026-10-24, binding)

S1. `carriesItems` is a `CategoryPlacementRule` column (admin-editable, server runtime) and also a
    field in `category-roles.json` so seed, import and migration share one source.
S2. Top surfaces only in v1: heightMap `max` is height above the base (models rest on y=0); inner
    shelves are not modelled. Support height h = highest `max` among the host-local grid cells the guest
    footprint covers; every covered cell non-null with `max ≥ h − 0.02 m` (a back rail/backsplash
    rejects). Missing/invalid heightMap → host bounds height over its whole footprint (same validity
    guard as `openingCollision.ts:23`).
S3. Tolerances: guest footprint inside the host footprint with ≤ 0.02 m overhang;
    `|guest.y − (host.y + h)| ≤ 0.01 m`; `host.y` is the item bottom for FLOOR and WALL hosts (a wall
    `duvar-rafi` can carry items). Guests are bottom-centred (surface origin rule, CV2-05a2 A2).
S4. Host anchor FLOOR or WALL, never SURFACE; self-reference, cycle or missing host → BLOCK; host whose
    `carriesItems` was later turned off → WARNING. `ProductDims` gains `carriesItems` and the effective
    anchor set in both callers (`designs.service.ts:224-230`, `editor.store.ts:281-290`).
S5. Collisions already consider FLOOR items only; add guest-vs-guest overlap on the same host as a
    WARNING; skip `STEP_STRADDLE` for guests; keep opening-frame/structure/ceiling checks; guest vs wall
    cabinet above it is out of scope.
S6. Every path that levels SURFACE items to the floor uses the host top: `moveItem` (`:668-670`),
    `setRoom` relevel (`:1040-1050`), `replaceItem` (`:620`; replacing a host must keep `carriesItems`
    and fit its guests), floor-plane drag (`PlacedItemMesh.tsx:1030`), `addBundle` (host = a fellow
    member), AI proposals (set `parentItemId` or omit guests).
S7. Guest transform = world position + `parentItemId` (no schema change). Host move/rotate/wall change
    updates guests in the same transient drag and final commit (one undo step); rotation turns guests
    around the host centre by the same delta; CV2-07 re-anchoring moves guests. Deleting a host asks
    once and removes its guests (no "drop to floor" for SURFACE-only guests); one undo step restores.
S8. Data migration: targeted `DO UPDATE SET carries_items = true` for the listed leaves only; new rule
    rows match the role table and the CHECK; admin moderation "mismatched" counts unchanged; editor
    batch DTO exposes the flag.
S9. Compat: no stored SURFACE item can save today (no parent is ever set), so stricter rules break no
    saved design; the editor re-snaps guest y on load when a host asset changes.
S10. Orchestrator decisions: `televizyon`, `bitki`, `kutu-sepet`, `ses-sistemi` also allow `surface`;
    `dolap`/`vitrin` stay hosts (top only). Recessed/built-in items (`evye`, `ocak`, built-in `lavabo`,
    `batarya` on a sink) — owner (2026-10-24): not excluded; planned in CV2-09 (recessed/built-in items).
S11. e2e: seed has `masa-lambasi` (SURFACE) and hosts `komodin`, `sehpa`, `yemek-masasi`, `kitaplik`;
    the microwave-on-kitchen-unit case needs a fixture.
