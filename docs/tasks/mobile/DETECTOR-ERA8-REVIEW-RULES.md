# Era8 review rules (draft)

Status: draft, 2026-11-12. Mirrors `DETECTOR-ERA7-REVIEW-RULES.md`; applies once Tier B data exists
(`DETECTOR-ERA8-TIER-B-SPEC.md`). Class names and prompts: `era8-classes-v3-draft.json`.

## Class definitions and edge cases

- `counter`: a service counter where staff serve people: reception, bar, checkout, pharmacy, salon. A kitchen
  `worktop` and a home kitchen island stay `worktop`. A bare table is `table`.
- `display_shelving`: retail gondola, wall rail, pegboard or open display shelves carrying goods. A home
  bookshelf stays `shelf`. Warehouse racking is `pallet_racking`.
- `pallet_racking`: heavy steel racking with beams for pallets. Light steel shelving in a store room stays `shelf`.
- `display_case`: a glass showcase or vitrine for goods. Glass-door chillers stay `refrigerator`
  (`display_fridge` was dropped). A home cabinet with a glass door stays `cabinet`.
- `coffee_machine`: espresso and drink machines. A kettle or toaster stays `small_appliance`.
- `banquette`: fixed or wall-fixed bench or booth seating. A freestanding sofa stays `sofa`; a loose bench is `chair` or `stool`.
- `mannequin`: full or torso mannequins. A statue stays `decoration`.
- `locker`: a bank of lockable cabinets for gym, school or staff. A wardrobe or office cabinet keeps its class.
- `glass_partition`: a glazed office partition or phone pod. A door in it stays `glass_door`; a screen or
  panel divider stays `room_divider`.
- `roller_shutter`: roll-up shutter or garage door. A `roller_blind` is a window blind; keep that class.
- `high_bay_light`: industrial high-bay fixtures hung high in gyms and warehouses. Residential pendants stay
  `pendant_light`; flush fixtures stay `ceiling_light`.
- `cardio_machine`: treadmill, exercise bike, elliptical, rower. Free weights are not machines.
- `strength_machine`: stack machines, racks and benches. Loose dumbbells and plates are not `strength_machine`
  (no class yet; leave unlabelled and record the count so Tier C can decide).
- `treatment_chair`: dental, salon, barber or exam chairs. A normal `armchair` or `chair` keeps its class.
- `treatment_bed`: exam couches, massage and beauty beds, hospital beds. A domestic `bed` keeps its class.

## Method (same as era7)

1. Pre-label with the 85-class model plus OWLv2 / Grounding DINO prompts for the 15 classes.
2. Pass 1: per-object split review for the parents above; unsure means keep the parent.
3. Pass 2: every frame viewed (`assertAllViewed`), flags for unresolved doubts, `pass2_doubts` sidecar.
4. Audit with counts only; finish with the two-save certification; export with `strict_scope`.
5. Reviewer rules are unchanged: frames only in the review tool, no pixels to disk, counts only in reports.

## Code that must change before era8 (not done)

- `classes.json`: append the 15 names and prompts (digest changes; a new era entry in the registry with prefix
  sha256 and prior_count 85, class_count 100).
- Export `SPLIT_PARENTS` and the toolkit `ALLOWED` table for the splits above.
- Public `class-map.json` rows: `coffee_machine` (OI Coffeemaker, LVIS coffee_maker), `cardio_machine`
  (OI Treadmill, Stationary bicycle), `strength_machine` (OI Training bench; Dumbbell only as an ignore relation).
- Core ML export check and class-count change in the app (M9 class map).
