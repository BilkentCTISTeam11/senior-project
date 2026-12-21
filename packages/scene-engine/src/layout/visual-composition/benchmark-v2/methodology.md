# S4.4 held-out benchmark v2: methodology (frozen with the corpus)

Authored independently of any S4.4 implementation. Oracle: `oracle.testkit.ts` (own geometry, imports only `./fixtures`).

## Corpus
11 scenarios of room shapes not used in S4.1-S4.3 (T, U, trapezoid, galley with two doors, rectangle with two doors and a two-window wall, open living-dining-work with zones, compact square, chamfered, L bedroom-study, wide-shallow, narrow). 22 seeds (2 per scenario): each is a gate-passing candidate produced by `optimizeLayout` from a `solveLayout` layout (validation hard issues 0, no unreachable openings, objective floor fields clean). The freeze test re-checks this.
Appearance tags (materials, colours, styleTags) exist only on some fixture products and are FIXTURE METADATA authored here, not catalogue data.

## Oracle measures (continuous, authored provisional bands; no universal standard)
alignment (centre-line near miss), proportion (coffee/sofa, tv/sofa, coffee on rug, footprint share of room), balance (volume-weighted lateral offset about the focal axis, weighted centroid vs room centroid), negative space (own 0.1 m raster: largest free region share, fragments, door openness), focal (seat angle to the author-marked focals, point focals blocked by tall items; focals are marked in the fixture, `single | multiple | ambiguous`), symmetry pairs (author-marked, mirror position and rotation), cohesion (nearest gap in the seating group), rhythm (spacing CV of author-marked sets). Status ok | borderline | issue | n/a; borderline = inside the tie tolerance and contributes no excess. Total excess = sum of per-measure excess beyond the tie tolerance; pairwise tie band 0.05.

## Selection (A/B, neutral)
Gate-passing = engine hard issues 0, no unreachable opening, intent keys 0, floor subjects 0. Acceptable = gate-passing and zero oracle issues. Per pool: category (improvable, a-optimal, no-acceptable, single-candidate, no-gate-passing), strictly-better-than-A set, equivalent set, labelled pairwise preferences inside the near-tie band. Improvement = B picks a gate-passing near-tie candidate strictly preferred to A's pick.

## Personalization: author's own profile representation
`OProfile { id, orientation?, circulation?, purpose?, symmetry?, style?, overridden? }`; every axis value carries `source: 'explicit' | 'inferred'` (explicit weight 1, inferred 0.5).
- orientation: `conversation | tv`; circulation: `open | compact`; purpose: `work | guest`; symmetry: `symmetric | asymmetric` (asymmetric means intentional, balance kept); style: `{ materials[], styleTags[], tags: boolean }` where `tags=false` means no catalogue tags are available (no preference detectable).
- `overridden` records inferred values that lost to an explicit value on the same axis (never scored).
Profiles: unspecified, conversation-open, tv-compact, work-asymmetric, guest-symmetric-oak, style-oak-tags, style-oak-no-tags, conflict-explicit-conversation-inferred-tv.
Utility in [0,1] over applicable axes (null when none applies). Expected set = near-tie gate-passing candidates within 0.05 of the maximum utility; null utility or spread <= 0.05 = no change expected (a change is an error). Must-not-override controls: higher-utility candidates that fail a gate or lie outside the near-tie band.

## Alternatives
Constraint fixture per pool (kinds free, scoped, single, frozen): base revision id, protected object ids, protected polygon regions (door strips), movement scope ids, mandatory ids, required circulation width, carried pairs (coffee carried by rug). Ten independently labelled checks per candidate: inventory, scope, protectedPoses, carried, protectedRegions, physicalSafety, mandatory, functionalFloor, circulation, identity. Near-duplicate: every item within 0.30 m and 15 degrees (single-linkage clusters). Alternatives = eligible candidates strictly preferred to the baseline, one per cluster, at most 3. Outcomes: alternatives (>=2 clusters), one-valid, baseline-retained, no-satisfactory-alternative.
