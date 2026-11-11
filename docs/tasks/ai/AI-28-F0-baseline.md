# AI-28 F0 offline placement baseline

Run: `f0-baseline-20261110`. Current branch only, real pipeline + scripted FakeAi; no live calls, DB access or placement changes.

## Flow

| Group | Scenes | Completed | Mandatory pass | Mean placed | Mean path (m) |
|---|---:|---:|---:|---:|---:|
| A | 13 | 11 | 11 | 0.846 | 0.82 |
| B | 12 | 12 | 11 | 0.958 | 0.80 |

## Room type

| Group | Scenes | Completed | Mandatory pass | Mean placed | Mean path (m) |
|---|---:|---:|---:|---:|---:|
| LIVING | 17 | 17 | 17 | 1.000 | 0.89 |
| BEDROOM | 6 | 4 | 3 | 0.583 | 0.55 |
| OFFICE | 2 | 2 | 2 | 1.000 | 0.90 |

## Scenes

| Scene | Flow/type | Complete | Mandatory | Placed | Path m | Cohesion (best seat) | Unplaced reasons |
|---|---|---|---|---:|---:|---:|---|
| a-owner | A/LIVING | yes | PASS | 1.000 | 0.9 | 0.250 | none |
| a-narrow | A/LIVING | yes | PASS | 1.000 | 0.9 | 0.667 | none |
| a-wide | A/LIVING | yes | PASS | 1.000 | 0.9 | 0.750 | none |
| a-bedroom | A/BEDROOM | yes | PASS | 1.000 | 0.9 | 0.667 | none |
| a-small-bedroom | A/BEDROOM | NOTHING_PLACED | FAIL | 0.000 | 0.7 | 0.667 | NO_FIT, DEPENDENCY_UNPLACED |
| a-dining-office | A/OFFICE | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| a-partly-furnished | A/LIVING | yes | PASS | 1.000 | 0.9 | 0.667 | none |
| a-irregular | A/LIVING | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| a-balcony | A/LIVING | yes | PASS | 1.000 | 0.9 | 0.750 | none |
| a-inward-door | A/LIVING | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| a-outward-door | A/LIVING | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| a-cannot-fit | A/BEDROOM | BASELINE_BLOCKED | FAIL | 0.000 | 0.0 | 0.000 | BASELINE_BLOCKED |
| b-owner | B/LIVING | yes | PASS | 1.000 | 0.7 | 0.750 | none |
| b-narrow | B/LIVING | yes | PASS | 1.000 | 0.9 | 0.667 | none |
| b-wide | B/LIVING | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| b-bedroom | B/BEDROOM | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| b-small-bedroom | B/BEDROOM | yes | PASS | 1.000 | 0.8 | 1.000 | none |
| b-dining-office | B/OFFICE | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| b-partly-furnished | B/LIVING | yes | PASS | 1.000 | 0.9 | 0.667 | none |
| b-irregular | B/LIVING | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| b-balcony | B/LIVING | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| b-inward-door | B/LIVING | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| b-outward-door | B/LIVING | yes | PASS | 1.000 | 0.9 | 1.000 | none |
| b-cannot-fit | B/BEDROOM | yes | FAIL | 0.500 | 0.0 | n/a | NO_FIT |
| a-capture-1 | A/LIVING | yes | PASS | 1.000 | 0.9 | 0.250 | none |

## Observed failure classes

- PIPELINE_NOTHING_PLACED: a-small-bedroom
- proposalProduced: a-small-bedroom, a-cannot-fit
- PIPELINE_BASELINE_BLOCKED: a-cannot-fit
- openingAccess: a-cannot-fit, b-cannot-fit

## Comfort failure classes (diagnostic)

- coffeeOutsideComfort (6): a-owner, a-wide, b-owner, b-narrow, b-partly-furnished, a-capture-1
- noGoodFocalSeat (6): a-owner, a-narrow, a-wide, a-partly-furnished, a-balcony, a-capture-1
- nightstandRelation (1): a-bedroom
- useZoneIntrusions (2): b-wide, b-partly-furnished
- pathBelowComfort (3): b-owner, b-small-bedroom, b-cannot-fit

## Interpretation and limits

- Hard: no new validator BLOCK, physical overlap/outside violations (including overlap warnings for measurement), 0.60 m opening and entry access, zero fixed movement, product/count preservation in A, attributed unplaced reasons. A missing item fails preservation even when safely unplaced.
- Comfort only: 0.90 m path, 0.35–0.50 m coffee gap, 30°/1.5–3.5 m seat/focal relation, nightstand 0.15 m gap/0.30 m head alignment, use-zone intrusions >0.05 m². Full per-check details are in results.json and the sketch sheet.
- Cohesion's focal predicate is measured using the best-facing seat; the production metric and solver are unchanged. Legacy quality is retained alongside it. Movement >0.5 m is a displacement proxy, not proof that a move was unnecessary.
- The owner's reference is copied from golden.svg without repairing it. Its hard-check results appear separately; it is not assumed to satisfy today's window/spacing rules.
- Catalogue dimensions/categories are copied from seed/catalog.json and the real golden fixture; no DB query. Golden/captured prices are synthetic because this is a placement benchmark with no budget. B uses one fixed SKU per category/count, matching A4's current contract.
- Scripted answers are plausible diagnostic fixtures, not captured live-model answers. They are recorded per scene in trace.stages; an imported capture may instead carry recorded local relations. No human ratings have been supplied; the sheet exports ratings JSON. F1 is not approved by this baseline alone.
- Free prose and image/credential/contact fields are redacted in traces. Geometric JSON, aliases and ids are retained. No request messages are persisted.
- Local captures are deduplicated by operation hash (flat v1 file and proposal-folder layout are one sample). Recorded relation/repair answers are reused when available for rearrange. Legacy flow is inferred from allowMoveManual; full-flow provenance and missing stages are explicitly labelled synthetic.
- The owner reverted the unmeasured placement patches in bbf9b44f before this task. This baseline measures the current branch directly from source; historical-patch A/B and paid-model baseline remain later work. --live is guarded, plan-only.

## Reproduce

`pnpm --filter @keyif/api bench:placement --run-id f0-baseline-20261110`

Artifacts: `out/placement-bench/f0-baseline-20261110/results.json`, `index.html`, `fixtures.json`. Nothing under out/ is committed.

Metadata:

```json
{
  "runId": "f0-baseline-20261110",
  "capturedAt": "2026-11-10T14:02:17.796Z",
  "mode": "offline-scripted",
  "gitHead": "93207ed715f24df07d3eaf1815f2b19176b00914",
  "engineResolution": "current-source",
  "solverSourceSha256": "5bcc7ed46d927d14b9ef93f58826fcd595e2d9bf6a75f0be4d2d70f7c638d0b7",
  "engineSha256": "2881ce5ae215cf7640144012e539110afd1b78c78b402335a02097faa9fd85f9",
  "fixturesSha256": "06e74c629643f75a2f840e308657263063896482a09a89add52616b661d7897a",
  "captures": {
    "found": 7,
    "imported": 1,
    "skipped": 5,
    "duplicates": 1
  },
  "thresholds": {
    "hard": {
      "newValidatorBlocks": 0,
      "fixedMovementM": 0,
      "requiredAccessM": 0.6,
      "preserveRearrangeProductsAndCounts": true,
      "unplacedNeedsReason": true
    },
    "comfort": {
      "walkwayM": 0.9,
      "coffeeGapM": [
        0.35,
        0.5
      ],
      "focalGapM": [
        1.5,
        3.5
      ],
      "focalAngleDeg": 30,
      "unnecessaryMovementM": 0.5,
      "useZoneIntrusionM2": 0.05
    },
    "caveats": [
      "Existing validator treats windows as hard reachability targets; F0 reports this unchanged.",
      "The 10 cm walkway raster measures entrance-to-interior (1.2 m depth) as well as every opening.",
      "Comfort scores are diagnostic and never reject a proposal."
    ]
  }
}
```

## Owner rating (2026-11-10, `AI-28-F0-ratings-owner.json`)

direct-use 10/25 (40%), small-fix 6, unusable 9. Unusable: a-owner, a-wide, a-capture-1 (real capture), a-balcony,
b-owner, b-wide, b-partly-furnished, a-cannot-fit, b-cannot-fit. Living rooms with a full seating group (sofa + second
seat + armchair + coffee table + TV) dominate; they all pass the mandatory checks, so the automatic checks do not yet
measure what the owner rejects. Note: a-small-bedroom placed nothing but was rated direct-use (result = input).
Target: 85% direct-use.

## Scoring rules decided by the owner (2026-11-12)

1. A scene whose inventory cannot fit counts as SUCCESS when the system says so clearly (unplaced items and reasons visible,
   no misleading layout), and is excluded from the target ratio. Applies to `a-cannot-fit` and `b-cannot-fit` (both were rated
   unusable in the raw ratings; the raw file `AI-28-F0-ratings-owner.json` is kept unchanged). Still to verify: that the
   proposal UI actually explains "does not fit" (a-cannot-fit currently returns BASELINE_BLOCKED, b-cannot-fit places 1 of 2).
2. `a-small-bedroom` (nothing placed, result equals input) is re-rated as FAILURE (raw rating was direct-use).

Adjusted baseline: denominator 23 scenes; direct-use 9/23 = 39%; small-fix 6; unusable 8 (+ a-small-bedroom). Target 85%:
at least 20 of 23 direct-use. Scenes in the denominator that are currently unusable: a-owner, a-wide, a-capture-1, a-balcony,
b-owner, b-wide, b-partly-furnished, a-small-bedroom.
3. (2026-11-12) A partial layout plus a clear 'does not fit' message for the unplaced item counts as SUCCESS (`b-cannot-fit`: 1 of 2
   placed, NO_FIT reason). Conditions as in rule 1: the geometric argument shows the rest truly cannot fit, every unplaced item has a
   reason code and the user sees the message, whatever is placed passes the validators.
