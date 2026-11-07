# AI-07 E10b2 validation: essential trades one tier up

Spec: `AI-07-E10-spec.md` 4.4b (re-review 2 R2-1 in `AI-07-E10-spec-review.md`). Base `feature/ai-assistant` `69a04c92`
(E10e-a); uncommitted at the time of writing. Implementation: Claude sub-agent. No paid call, no `pnpm install`, no stash, no DB
access. Nothing under `apps/api/test/live/eval/out/` was written.

## Changes

1. **`essentialTradeOk(input, first, candidate)`** (`packages/scene-engine/src/layout/solve.ts`) replaces `keepsEssentials` at
   both call sites (`keepWithImportance` and the equal-count guard in `keepReseatFallback`). The rule:
   - An essential **root** (`rootsOf`: a standalone FLOOR request or a group anchor) that `first` places must be placed by
     `candidate`.
   - Any other essential (WALL, CEILING or SURFACE, or a FLOOR group member or dependent) may be given up only when
     `essentialPlaced(candidate) − essentialPlaced(first) ≥ ESSENTIALS_PER_TRADED_ESSENTIAL (2) × lost`. This is a net
     difference, like E9's `gain >= 2 * dropped`, so "2-for-1" means two *more* essentials than before per one given up (c31|1:
     desk, bookcase and lamp for the curtain, net +2).
   - The rest of 3.2 is unchanged: the side-on cap, the essential drift veto (`pinnedDrift(…, true, essential)`), and the E9
     branch. Through `keepWithImportance` the rule also reaches the API's `keepLayoutSolve`.
2. `essentialTradeOk` is exported from `layout/index.ts` (package index), so the replay can classify these trades with the same
   rule.
3. **Replay** (`apps/api/test/live/eval/layout-replay.ts` `tradesOf`): an essential that the baseline places and the candidate
   does not now counts as an **essential trade**, labelled `category(e)`, when `essentialTradeOk(ref, baseline, candidate)`
   holds. It is then left out of `essentialLost` and of the placed-drop count and is listed by cell. Every other lost essential
   still fails `--gate`.

## Tests

- `pnpm --filter @keyif/scene-engine test`: **48 files, 864 passed** (861 before), plus `tsc --noEmit` clean. Dist rebuilt.
  New tests in `noLoss.test.ts`:
  - **c31|1 fixture** `__fixtures__/e9-e10b2-c31.json`: the e9c0 capture `ad801e069e51` with emulated importance (every
    requested category essential, `armMeta` emulated) and the density drop applied. It places **6**: desk, chair, bookcase,
    lamp, sofa and wardrobe, without the curtain. `noLossRetry: relaxed`, validator ok, reachable. Runs through `solveTwice` and
    `reversed`, `{ timeout: 30_000 }`. At HEAD it placed 4.
  - **An essential root is never traded**: box `a` given up for four essential mirrors is rejected by both
    `keepWithImportance` and `keepReseatFallback`.
  - **Trade tiers**: an essential WALL item given up 1-for-1 (net 0) is rejected, and so is net +1. Net +2 is kept, also by the
    reseat keep. With the same item non-essential, a net +1 gain is kept by the E10b essential branch.
  - Every existing test passes unchanged.
- `pnpm --filter @keyif/api exec vitest run src/ai`: **850 passed**; `tsc --noEmit` clean. `eval-layout.spec.ts` gains one
  assertion: the TV unit, a member of the sofa's group, given up for net +2 essentials is `essentialTrades: ['tv-unitesi(e)']`.
  At net +1 it stays `essentialLost`.

## $0 gates

`layout-replay.ts … --out <scratchpad>`; dist rebuilt from the working tree.

| replay | result |
| --- | --- |
| `e9e-* --gate --expect-identical` (4.8) | **495/495 byte-identical**, deterministic 495/495, exit 0 |
| `e9e-* --importance --reversed-check --gate` (raw) | exit 0; reversed 495/495; essentialLost 0; essential trades 2 (b14 perde, unchanged) |
| `e9c0-* --importance --density --reversed-check --gate` (raw) | exit 0; reversed 497/497; essentialLost 0; reviewed residuals 3 (b10) |
| `e9e-* --capacity g1 emulated --capacity-a 0.1 --reversed-check --gate` | **exit 0**; guard rows **0** in every split; reversed 495/495; essentialLost 0 |
| `e9c0-* --capacity g1 emulated --capacity-a 0.1 --density --reversed-check --gate` | **exit 0** (was exit 2 in E10e-a); guard rows **0**; reversed 497/497; essentialLost 0; residuals 3 (b10); essential trades: b16 gardirop, c19\|1 yatak-basligi (a non-essential headboard, see below) |

The raw arm is not worse than E10b. Its per-split metrics match the E10b review-fix run exactly:

| | e9e | e9c0 |
| --- | --- | --- |
| essentialPlacedShare, hard | .958 | .949 |
| essentialPlacedShare, all | .975 | .972 |
| evalEssentialCoverage, all | .973 | .961 |
| displaceRetry | duplicate 10 / rejected 20 | duplicate 9 / kept 1 / rejected 22 |

Emulated arm per split (candidate): e9e essentialPlacedShare hard .963 (621), all .974 (2287), evalEssentialCoverage .973; e9c0
hard .946 (645), all .968 (2316), evalEssentialCoverage .961.

### E10b vs E10b2, input by input (how often the new tier trades)

Both solvers were run per input with the same inputs: HEAD `src` copied to the scratchpad for E10b, the working tree for E10b2.

| arm / corpus | inputs that differ | placed E10b → E10b2 | essentials placed |
| --- | --- | --- | --- |
| raw e9e | 0 | 2997 → 2997 | 1753 → 1753 / 1798 |
| raw e9c0 | 0 | 3019 → 3019 | 1757 → 1757 / 1807 |
| emulated e9e | 0 | 2997 → 2997 | 2227 → 2227 / 2287 |
| emulated e9c0 | **1** (hard c31\|1) | 3017 → 3019 | 2241 → 2243 / 2316 |

**How often the 2-for-1 tier trades a curtain or wall essential in ordinary (core) rooms: 0 times**, in both arms and both
corpora. The only trade is c31|1 on the hard suite: −perde (WALL), +calisma-masasi, +kitaplik, +masa-lambasi, all essential.

### Re-review of the `ESSENTIAL_LOST_ALLOWED` residuals

Under raw and emulated importance on `e9c0`, the three listed cells are still exactly the listed loss (`gardirop`):
- `5a2c7b30f7ed` b10|bedroom-small|2
- `caf94fd797ca` b10|home-office|1
- `df182ee181bc` b10|home-office|2

The reason is unchanged: the wardrobe fits only if an essential nightstand drifts 1.8-2.2 m off its `beside` point, and the
essential drift veto rejects that. The wardrobe is a root, so the new tier cannot trade it either. The allow-list stays as it
is, with no new entry.

The E10e-a emulated failure list also named c19|1 (`af5c02f36488`, `yatak-basligi`). On the emulated arm that headboard is the
E9g simulated headboard: 0/false under `--importance` / the fill (Q7), so it is not an essential loss. The report lists it under
essential trades (a non-essential item given up for more essentials) and does not fail the gate. On the raw arm it is not an
essential loss either.

## Deviations and notes

1. **Net reading of "≥ 2 more essentials per one lost".** The spec formula is a net difference, so 3 gained for 1 lost passes
   and 2 gained for 1 lost does not. The tests pin this down.
2. **Drift veto unchanged.** An essential given up whose point relation has a measurable distance (`pointRelationDistance`
   defined, e.g. `beside` or `onSurface`) still vetoes through `pinnedDrift(…, dropped = true, essential)`. The c31 curtain's
   `onWindow` has no measurable point distance, so the trade passes. A lamp `onSurface` a placed desk would still veto if given
   up. This is spec-conform ("the drift veto unchanged"). If the architect wants such SURFACE essentials tradeable as well, the
   veto would have to skip essentials that `essentialTradeOk` accepts. I tried that variant: c31|1 gives the same result either
   way.
3. `essentialTradeOk` is now in the package index, as the replay needs it. The API does not call it directly.

## Files

- Changed:
  - `packages/scene-engine/src/layout/solve.ts`
  - `packages/scene-engine/src/layout/index.ts`
  - `packages/scene-engine/src/layout/noLoss.test.ts`
  - `apps/api/test/live/eval/layout-replay.ts`
  - `apps/api/src/ai/eval/eval-layout.spec.ts`
- New:
  - `packages/scene-engine/src/layout/__fixtures__/e9-e10b2-c31.json` (synthetic eval brief and fixture catalogue only)
  - this file
