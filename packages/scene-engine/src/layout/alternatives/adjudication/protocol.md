# S4.5 Phase A adjudication protocol (frozen before any witness ran on a real case)

Status: FROZEN. Written and pinned (sha256 in `adjudication-freeze.test.ts`) after the witnesses passed their analytic unit tests (`witnesses.test.ts`, all passing)
and BEFORE `adjudication.test.ts` was run on the real cases. Any later change is a documented amendment (section 11) that shows BOTH result sets.

Independence: the witnesses (`witnesses.ts`) import nothing. They do not use `verify.ts`, the walkway raster, the functional-zoning code or the oracle. Engine and
oracle verdicts are DATA recorded in `fixtures.json`. `s44-original/s44-investigation-46.md` was NOT read; it is only hashed by the freeze test.
Verdicts below come from geometry. The protocol is product-agnostic: it names no catalogue product or slug except through the two role rules of section 2.2.

## 1. Constants (all in `PROTOCOL` of `witnesses.ts`)

| name | value | where it comes from |
|---|---|---|
| eps (geometry tolerance) | 1 mm | The engine's own pose tolerance (`POSE_TOLERANCE.positionM`). It is a tolerance of the STORED geometry (poses are metre floats, dimensions centimetre values). It is not a manufacturing tolerance (real products are nominal to about 1 cm), see limits L6. It is NOT derived from the raster cell. |
| pose noise floor | 1e-6 m | Float and rounding noise of the pose pipeline (the engine's protected-pose tolerance). |
| flat floor covering | height <= 0.02 m | Walked over by a standing or walking person (carpet, rug, mat). Provisional product value, not a safety standard. Mobility-aid routes (wheelchair thresholds of about 13 to 15 mm) are OUT of scope, L7. |
| intrusion sliver area | 1e-4 m2 (1 cm2) | A contact of eps depth along 10 cm of edge. |
| rigid carry band | pass <= 1 mm, fail > 5 mm, uncertain between | 5 mm is the engine's published carried tolerance. |
| door strip | door width x 0.9 m deep, inside the room | The nominal leaf width. Contains the oracle's sample point at 0.7 m. |
| door mouth | door width x 0.02 m deep on the door line | The entry of a walking person. |
| sample point | 0.7 m in from the door centre, disc radius 1 cm | The oracle's single point, kept only for comparison (Q-a). |
| access slack | 0.05 m | A standing position is "at" an item when it lies within r + 0.05 m of its footprint. |
| coarse cell | 1 cm; fine factor 32 (about 0.3 mm) | Resolution of the rigorous raster bounds (section 2.3). Not a tolerance. |

## 2. Q-a and Q-b: reachability at clear width w

### 2.1 Model
A person is a disc of diameter w (the explicitly required clear width) and radius r = w/2. The disc centre moves in the room polygon. Obstacles are the oriented
rectangles `pose x dimensions` of every item with height > 0.02 m (flat floor coverings are not obstacles). Walls are the polygon edges with the DOOR spans removed
(windows stay wall). The clearance of a centre c(p) is the exact Euclidean distance to the nearest obstacle rectangle or wall segment (negative outside the room).
A route exists at width w iff the centres with c >= r contain a connected path from the source to the destination.

### 2.2 Destination set (ASSUMPTION A1, identical for every case)
The fixtures have only a required width, no destinations. The adjudication therefore fixes one destination set for all cases:
* HARD routes: every DOOR mouth to every seat and every bed, where seat = an id in the pool's `seatIds` (author-marked roles, never inferred from slugs) and bed = an item
  of category slug `yatak`. A seat or bed is reached when a standing position within r + 0.05 m of its footprint on ANY side is connected to the door mouth.
* ADVISORY routes (measured, never blocking the hard verdict): door to door, door to desk (`deskIds`), door to the approach of every window, zone to zone, door to the
  FRONT side of every seat (front = +v = (sin rot, cos rot), checked on the three TV seeds: the cosine between the sofa front and the direction to the TV is 1.0).
* The aggregated hard verdict is the worst over (door, destination) pairs: fail > uncertain > pass. A weaker "any door serves a destination" reading is reported too (`hardAnyDoorVerdict`).

### 2.3 Decision rule and uncertainty band
Let the proven maximum passable width of a route lie in [W_lo, W_hi]. The verdict is
* pass: W_lo >= w + eps (clearance >= w + eps is PROVEN),
* fail: W_hi < w - eps (a passage of width w - eps is DISPROVEN),
* uncertain: otherwise (the clearance is within eps of w, or the proof did not close).

The bounds are rigorous because c is 1-Lipschitz: a cell of side h whose centre has c >= r + h/sqrt2 is entirely free at radius r, a cell with c < r - h/sqrt2 contains no
free point. A 1 cm sweep (Kruskal over descending clearance, 8-neighbour) gives W_lo and W_hi with a band of +-sqrt2*h for every route at once. Routes whose band
straddles w +- eps are refined: ONLY the ambiguous cells (|c - r| < h/sqrt2) are subdivided 32 x 32 (about 0.3 mm) and connectivity is recomputed at r = (w + eps)/2 on the
inner side (a connection is a proof) and at r = (w - eps)/2 on the outer side (a disconnection is a proof). The raster therefore decides nothing near the threshold unless it
is rigorous; its discretisation only widens `uncertain`. Exact pinch evidence: for non-pass routes the bottleneck cell is reported with its two nearest features and the exact
polygon-to-polygon distance between them (`pinch.exactGapM`).

Analytic checks (unit tests, no engine): a slit of exactly w is uncertain, w + 2 mm passes, w - 2 mm fails, w + 0.5 mm is uncertain, touching rectangles fail, the same on 45-degree
rotated squares tip to tip and for a board-to-wall gap, a door exactly w wide is uncertain and a door 5 cm narrower than w fails.

### 2.4 Door strip versus single point (Q-a)
For every door and every hard destination three readings are measured:
* `entry` (the TRUTH): the door mouth connects to the destination at w. A door whose mouth cannot be entered is not usable, whatever lies deeper in its strip.
* `stripAny`: ANY valid point of the 0.9 m strip connects to the destination (no entry requirement). `stripAny` pass with `entry` fail means "reachable from inside, not enterable".
* `sample`: only the single oracle sample point (disc radius 1 cm) 0.7 m in from the door centre. It fails whenever a small object stands on that point even if the door is freely usable beside it.

## 3. Q-c: protected-region intrusion and Q-d: contradiction

Item footprint (convex rectangle) versus the protected region polygon (assumed convex, as door strips are): penetration depth by SAT and overlap area by convex clipping.
* penetration <= eps: pass (boundary contact within tolerance).
* penetration > eps and area > 1e-4 m2: fail (positive-area intrusion).
* penetration > eps and area <= 1e-4 m2: uncertain (sliver).
* Flat floor coverings (height <= 0.02 m): not applicable (a person walks over them). Justification: protected regions in this benchmark are door strips (clear walking and swinging space); a rug is neither a barrier nor an obstruction there. A region that must also stay free of coverings has to say so explicitly; none here does.

Q-d. An object that is protected (its pose must not change) and did NOT move (corner shift <= eps) but already intrudes (fail-level) into an explicitly protected region makes the two
requirements contradict the inventory: outcome `contradictory`. It is neither satisfied nor violated. A protected object that MOVED into the region, or an unprotected object, is an ordinary `fail`.
A sliver of an unmoved protected object is `uncertain`. Over the items of a check the worst verdict wins in the order fail > contradictory > uncertain > pass.

## 4. Q-e: carried and support

A child is carried by a host only if (1) a scene link exists (`parentItemId` or `slot.hostItemId`), or (2) a trusted declaration exists (an explicit user or server declaration with provenance), or
(3) the child is geometrically supported: its footprint lies inside the host footprint (eps), its base sits on the host top (|y_child - (y_host + height_host)| <= eps) and it is not floor-anchored.
Nothing else counts. In particular the benchmark's own carried pairs have NO provenance: `corpus.ts` builds them from `ids.includes('rug') && ids.includes('coffee')`, which is id co-occurrence. The rug
is a flat covering and the coffee table is floor-anchored with y = 0 (the rug top is 0.02 m): no link, no trusted declaration, no support, so no carried relation exists and the carried check cannot be violated
(`not_applicable`, treated as pass). Sensitivity is recorded for every case: `sensitivityIfFixturePairWereTrusted` shows the verdict if the fixture pair were a trusted declaration.
When a relation exists the child must follow rigidly: pass <= 1 mm, fail > 5 mm, uncertain between; a declared child may not move alone either.

## 5. HARD versus ADVISORY (every verifier aspect)

HARD = blocks a candidate. ADVISORY = measured and disclosed, never a ground truth for blocking.

| aspect (engine check or finding) | class | basis |
|---|---|---|
| constraints, identity (revision, fingerprint, room), inventory, sceneEnvelope | HARD | identity / integrity |
| scope, protectedPoses | HARD | movement scope and protected poses |
| carried | HARD | support integrity (only where a relation exists, section 4) |
| protectedRegions | HARD | protected regions (sections 3) |
| physicalSafety, openingAccess | HARD | physical safety and the existing hard opening-access policy |
| mandatory, dims | HARD | mandatory requirements; measurability |
| circulation: door to seat or bed at the required width | HARD | explicitly required width to explicitly required destinations (A1) |
| circulation: door to door, to desks, to windows, zone to zone, seat front side, door approach depth and swing clearance beyond the hard policy | ADVISORY | no explicit destination or provisional ergonomics |
| functionalFloors: `zones.separation`, `dining.chairFacing`, `dining.chairTucked` | ADVISORY | provisional ergonomic or aesthetic rules. These three are the only rule ids that occur in the data (the vocabulary was read from the extraction before any witness ran); any other id would be `unclassified` and never forced |

For the engine's circulation findings the rule id is recorded (`route:connection`, `opening:approach`, `window:sill-band`) together with whether a `route:connection` finding involves a seat or bed and a door;
it is context for the reader and never feeds a verdict.

## 6. Witness outputs, disputes and labels

Each witness returns `pass | fail | uncertain | contradictory | not_applicable` with measured values. `not_applicable` means the check cannot be violated and counts as pass.

Unit of adjudication = a DISPUTE `fixture|candidate|check`: the engine outcome of the mapped engine check(s) (fail if any mapped check is not pass; `physicalSafety` is not in play) versus the oracle label of the same
check. Categories hold their members' disputes; a pair that is in several categories is computed once (the verdict is a function of the case only). Families: (i) the 46 pairs / 47 disputes, (ii) 30 baselines
(circulation always adjudicated, also when the oracle agrees with the engine), (iii) 60 of 705 circulation disputes, (iv) 30 + 4 + 32, (v) synthetic.

Per-dispute label (`labelOf`):
* class ADVISORY: `advisory-only` (no hard ground truth). Class unclassified: `uncertain`.
* truth uncertain: `uncertain`; truth contradictory: `contradictory`.
* otherwise truth t (fail, or pass including not_applicable): `engine-correct` if only the engine equals t, `oracle-correct` if only the oracle does, `both-correct` if both (only possible for baselines where they agree), `both-wrong` if neither (impossible for a binary dispute of one check).

Per-case label: ignore `advisory-only` disputes unless all are; then contradictory > uncertain > `both-wrong` (the case contains an engine-correct and an oracle-correct dispute) > the single label.
Two labels are additions to the five requested ones, to avoid forcing a verdict: `advisory-only` and `both-correct`. Counts are always reported with exact denominators per family, both per dispute and per case.

Protected poses (family iv, 4 pairs): corner shift d = max over the footprint corners (and the base height) between baseline and candidate poses. pass: d <= 1e-6 m (noise); fail: d > 1 mm; uncertain between.

For the 30 baselines the report additionally splits them into: fails a HARD destination, only ADVISORY routes fail, uncertain (a hard route within the band), and none failing.

## 7. Reproduction gate
Before adjudicating, the extraction at HEAD must reproduce the S4.4 originals: the 46 equal the round-2 `unsafe` set, the 200 equal `overStrict`, the per-check confusion counts (fn 705, 30, 4, 32; fp 54, 92, 182) equal, and the 88 baseline failed-check lists and eligibility equal `baselineRows`.
It was verified (all equal). `adjudication.test.ts` re-asserts what it can from `fixtures.json` (the 46, the 30 baselines, 30 + 4 + 32, the sample size and the seed).

## 8. Known limitations of the witnesses (do not tune around them)
* L1 Rectangles only: every item is its footprint rectangle at full height above 0.02 m. No under-table passage, no overhang, no non-rectangular products, no door-swing arcs.
* L2 The traveller is a disc: no orientation, no turning radius, no carried load, no mobility aid (section 1, flat covering).
* L3 The protected-region witness assumes a convex region (true for door strips).
* L4 Destinations are a fixed assumption (A1); the oracle's and the engine's own destination sets differ. A route that the engine requires between two activity groups that are not a seat or a bed is advisory here.
* L5 Rigorous bounds are for the clearance function; the 1 cm sweep ignores clearances below 0.15 m, which cannot pass w >= 0.5 m anyway. A fine-grid memory cap (24 M nodes) lowers the fine factor on very large boundaries; a coarser fine grid only widens `uncertain`.
* L6 eps is a geometric tolerance of the stored poses. A reader who wants to allow product dimension tolerance (about 1 cm) must treat any route whose reported `[widthLoM, widthHiM]` lies within 1 cm of w as uncertain; the result file carries the bands for that.
* L7 Flat floor covering = 0.02 m is provisional; a wheelchair-accessible route would use about 0.013 m.
* L8 A tall object next to a region counts through its footprint only; an overhanging upper volume is not modelled.
* L9 `contained` for carried support uses the footprint corners with eps; a child that is bigger than its host is never supported.

## 9. Freeze and amendment rule
Files pinned by sha256 in `adjudication-freeze.test.ts`: this protocol, `fixtures.json`, `witnesses.ts`, `adjudication-results.json`, `s44-original/SHA256SUMS`, and every file it lists.
A change to the protocol, a witness or a fixture after the first real run is an AMENDMENT: it needs a new section here that names the old and the new sha and keeps the old results file next to the new one
(`adjudication-results.<oldsha8>.json`). Amendments are listed in section 10.

## 10. Amendments (after the first real run)
Pre-run shas (recorded in `/tmp/renoda-s4-5/adj-prerun-shas.log` before the first real run): protocol.md `1889eb81056abd070579535c5da67b8778c23db0b4bed38da58628d376f03dde`,
witnesses.ts `f51c4306fb3e1546129e2cecc8f3f82dc5971ab1b7aeb47c7ff055ec8f362972`, fixtures.json `95b112d2abc566287105b9052b3a2c92d0715cfb21a80cec0a3721db72520823`.
* A1 (non-behavioural, orchestrator request): `witnesses.ts` line of `classifyRoutes` typed (`tsc` error TS2322 on the verdict assignment); `adjudicate.ts` reads product sizes through the existing `itemDims`
  accessor instead of indexing by productId (itemDims guard). The results file was produced by the pre-amendment code; a regression run after the amendment reproduced it byte for byte (RENODA_S4_5_WRITE unset), so there is no second result set.
* A2 (wording): section 6 says `both-wrong` is impossible for a binary dispute. It is possible where engine and oracle AGREE (baselines): both fail while the witness passes. It occurs 9 times in family (ii). The label rule itself is unchanged.
