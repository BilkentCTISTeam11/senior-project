# CV2-09 — Recessed / built-in items (sinks, hobs, inset basins, taps)

ClickUp: Katalog v2 (parent z8tj1hpghh); extends CV2-08 (surface placement). Status: PLAN for architect
review (2026-10-24). Owner decision (2026-10-24): recessed items must not be excluded; plan them.

## 1. Problem

CV2-08 places a guest with its **base** on the host's top. Recessed items sit differently: a sink or an
inset basin hangs **through** a cut-out in the worktop with only its rim on top; a built-in hob drops
into the worktop with a thin glass top almost flush; a tap stands on the sink deck or the worktop
behind it (a guest of a guest). Front built-ins (built-in oven in a tall unit, integrated dishwasher /
fridge) are a second family planned as 09c.

## 2. Model

1. **Recessed guest** (categories `evye`, `ocak` built-in variants, `lavabo` inset/undermount,
   countertop basins stay CV2-08 normal guests): new placement mode `RECESSED_TOP`. Product field
   `rimHeight` (metres from the model base to the plane that rests on the host top; i.e. how much of
   the product hangs below the worktop). Default per category (rule column `defaultRimHeight`, e.g. sink
   0.20, built-in hob 0.045, inset basin 0.17), product-level override by vendor/admin, and a value
   recorded by import when A's manifest provides it. Never guessed from the image.
2. **Recess-capable host:** category rule flag `acceptsRecessed` (worktop `tezgah`, `mutfak-dolabi`
   base units, `lavabo-dolabi`), independent of CV2-08 `carriesItems`.
3. **Valid recessed placement:** guest footprint inside the host top with an edge margin (≥ 0.03 m to
   the worktop front/back edge); `guest.y = host.y + h − rimHeight` (h = CV2-08 support height); the
   part below the top (`rimHeight`) must fit inside the host volume (`rimHeight ≤ h − 0.02`); no two
   recessed guests overlapping on one host; a CV2-08 normal guest cannot overlap a recessed guest's
   opening. Guest-vs-host collision is exempt by construction.
4. **Tap / fixture on a guest** (`batarya`, also bathtub taps): mode `ON_GUEST` — the only allowed
   second level. Category rule `mountsOn: [evye, lavabo, lavabo-dolabi, kuvet]`; the tap sits on its
   host's deck (host rim top or the worktop strip behind the bowl), footprint inside the host deck
   area with small overhang; it follows its host like any guest.
5. **Rendering the cut-out:** the worktop must not cover the bowl. The host keeps its mesh; each
   recessed guest provides its footprint polygon as a cut-out mask and the renderer hides the host's
   top surface inside it (stencil or clipping in three.js), so the bowl is visible from above and the
   rim covers the cut edge. No geometry is rewritten and nothing is stored as a modified host model.
6. **Editor:** dropping a recessed guest highlights recess-capable hosts, snaps to the rule, keeps the
   edge margin; moving the host moves recessed guests and their taps (one undo step); deleting asks
   once and removes the chain.
7. **Server/compat:** same engine rules on web and server; existing designs unaffected (no recessed
   placements exist today). Cost unaffected.

## 3. Front built-ins (09c, planned now, specified later)

Built-in oven / microwave / integrated dishwasher / integrated fridge occupy a **slot** in a host unit
(tall housing, base unit): host rule `slots` (named openings with size), guest `builtInSlot` type and
size, placement snaps the guest into the slot and hides the host's front panel there. Needs host models
with known slots, so it follows the kitchen-unit modelling work in CV2-05/A.

## 4. Delivery split

- **09a engine/API/data:** placement modes `RECESSED_TOP`/`ON_GUEST` in scene schema + engine,
  `rimHeight` (category default + product override + import), `acceptsRecessed`, `mountsOn`, data
  migration for the listed leaves, server validation; unit tests with real heightMaps.
- **09b editor/render:** cut-out masking, snapping, chains on move/delete, e2e: sink and hob in a
  kitchen worktop, inset basin in a vanity with a tap.
- **09c front built-ins:** separate spec when host slot models exist.
Ships after CV2-08 (reuses host/guest machinery).

## 5. Questions for the architect

Is a placement mode on the scene item (schema change) needed, or can the mode be derived from the
product's category rule? Best cut-out technique in the current three.js/R3F setup (stencil vs clipping
planes vs a precomputed hole in the host top) and its cost on mobile WebView? Where does `rimHeight`
belong (product column vs asset metadata), given per-variant assets in CV2-05c?
