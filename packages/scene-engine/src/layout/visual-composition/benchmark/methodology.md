# S4.3 visual-composition benchmark: methodology (frozen)

Benchmark id: `renoda-visual-composition-s4.3-v1`. Authored before any assessment code exists, by an author who did not read
production layout, design-knowledge or functional-zoning assessment code. The only production imports are document types and
schemas from `@keyif/scene-schema`. Files: `corpus.ts` (data), `oracle.testkit.ts` (independent oracle), `freeze.test.ts` (pins).

All thresholds are **Renoda provisional benchmark tolerances**: authored for this benchmark, with no external citation and no claim
of expert validation. They live in `TOLERANCES` (oracle) and are repeated in `VISUAL_SELECTION_METHODOLOGY.tolerances` (corpus);
the freeze test asserts they are identical.

## 1. Corpus

Production-shaped `RoomDocument` and `SceneDocument` values (schema-parsed) with a frozen products table. A product row mirrors
the Prisma `Product` columns the oracle needs: `categorySlug` (a real slug of `CATEGORY_TREE`), `width/depth/height`, and the
appearance arrays `materials`, `colours`, `styleTags`. The `Product` model has a `colours String[]` column, so colour is a real
appearance field. An empty array models missing metadata; `null` dimensions model a placeholder or unknown size.

Each scenario holds a room, probes, 2-4 layouts, optional functional guards and labelled pairs. A probe has a stable id, a
dimension (`alignment | grouping | visualWeight | proportion | negativeSpace | focal | symmetry | rhythm | appearanceMetadata`),
subject item ids, and a label basis:

- `geometry`: the oracle derives the label from the documents with the authored tolerances. The freeze test reproduces every one.
  Metadata arithmetic (appearance coherence) is also "geometry" in this sense: derivable by the oracle from frozen data.
- `synthetic-judgment`: authored design judgment, flagged as such, validated structurally only.

Per layout and probe the label is `acceptable | issue | unmeasurable | notApplicable`. No measure may sit within 10% of its
threshold (guard band), so a label never depends on rounding.

### Oracle measures (all in metres and the room plane)

| Dimension | Measure | Provisional tolerance |
| --- | --- | --- |
| alignment | spread of centres on one axis; rotation skew from the nearest 90 degrees | 0.08 m; 3 degrees |
| visualWeight | volume-weighted centroid offset from the room area centroid (or group box centre), as a fraction of the half extent | 0.25 |
| grouping | bottleneck edge gap of the seating set plus table, and seat-front angle to the table | 1.2 m; 60 degrees |
| proportion | footprint-area ratio (item to room, or item to item set) | per probe, e.g. 0.20 max room share |
| negativeSpace | share of the largest connected usable region (0.1 m grid, 0.25 m clear of walls and furniture) | at least 0.6 |
| focal | facing-wall mass ratio (width x height) of opposed fronts (dot <= -0.5) | 0.5 |
| symmetry | mirror position, size and rotation error about a centre item | 0.08 m; 0.02 m; 3 degrees |
| rhythm | coefficient of variation of centre spacing, 3+ items | 0.10 |
| appearanceMetadata | share of items carrying the modal tag | at least 0.6 |

Rules: a missing product row, missing item or null dimension gives `unmeasurable` (never pass or fail); a check that does not
apply (symmetry not intended, fewer than three items for rhythm) gives `notApplicable`. Conventions: `rotationY` 0 faces +z;
volume proxy is width x depth x height.

### Pairs

`a` or `b` (left or right is better), `tie`, `tradeoff-functional-wins`, `preference-dependent`.

- Geometry pairs are decided by the number of geometry-probe issues; equal counts tie. Mirror ties must match every measure to 1e-6.
- `tradeoff-functional-wins`: the aesthetically better layout (fewer oracle issues) fails a functional guard (`clearRect`,
  `minGap`); the layout that passes every guard wins. Functional always beats aesthetics.
- `preference-dependent`: both layouts pass every geometry probe; the recorded preference statement decides (`a` or `b`); with no
  preference the outcome is the recorded `withoutPreference` value. Basis is synthetic-judgment.

## 2. Candidate-selection methodology (matched A/B)

A = existing objective plus existing selector. B = existing objective plus a bounded visual-composition adapter. Both draw from the
same candidate pool produced by the existing engine for the same scene and seed.

Priority order, strictly lexicographic:

1. physical safety and authorization
2. mandatory intent and protected objects
3. functional and circulation requirements
4. ergonomic and aesthetic composition

A candidate failing 1-3 can never be selected, and a change that only repairs 1-3 is never credited to aesthetics. The adapter may
reorder or choose among candidates the engine already produced and gate-passed; it may not add, move or remove items.

Judging uses only the independent oracle. For layouts without authored probes (pool candidates for unseen specs) the oracle runs
a fixed battery: `weight-balance-room`, `free-space-fragmentation`, `orthogonality`, `competing-focal`,
`largest-item-room-share`. Per selection: `issues` = battery measures past their tolerance; `excess` = sum of relative distance
past the tolerance.

Judging B against baseline A (`judgeSelection`):

| Situation | Outcome |
| --- | --- |
| both fail gates 1-3 | `no-satisfactory-alternative` |
| A passes, B fails | `regressed` (gate regression) |
| A fails, B passes | `improved` (gate repair, no aesthetic credit) |
| unmeasurable sets differ | `unmeasurable` (neither win nor loss) |
| fewer / more issues | `improved` / `regressed` |
| equal issues | `excess` difference up to 0.05 is a `tie`, otherwise improved or regressed |

Pool outcomes (`selectFromPool`): no gate-passing candidate gives `no-satisfactory-alternative` and the engine baseline stands.
If the best gate-passing candidate still has composition issues (unresolved), the top 3 valid alternatives are retained instead of
forcing one. Candidates tied with the leader (same issues, excess within 0.05) are all retained, up to 3.

## 3. Unseen specs

Six room, inventory and constraint specs, with no layouts, are frozen for later pool generation by the existing engine:
`unseen-living-tv-west`, `unseen-bedroom-compact`, `unseen-studio-multipurpose`, `unseen-l-shaped-living-dining`,
`unseen-dining-rhythm`, `unseen-narrow-living`. Their pools are judged with the same battery and the same rules; nothing about
the oracle may change after seeing a pool.

## 4. Known limits

The oracle sees axis-aligned rooms, floor items, footprints and bounding volumes only. It does not model colour harmony beyond tag
overlap, sightlines, lighting or taste. Synthetic-judgment labels are one author's judgment and are not validated against
designers or users.
