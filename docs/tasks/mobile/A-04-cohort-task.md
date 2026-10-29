# A-04 cohort run — root-prepared contracts and wrapper cohort mode (2026-10-25)

The owner chose option 1 on 2026-10-25: Codex is out of weekly quota, so the root prepares the cohort
contracts and the small wrapper generalisation. Independent review is required before the run.

## Wrapper (`run-a04-pilot.py --cohort`)

- **Pilot mode is unchanged.** It still runs the 7 EXPECTED rows; all existing tests pass.
- **`--cohort` rows** carry their own `anchor`, `pilot_expected_status` and `pilot_expected_action`, with
  these rules:
  - the anchor is one of FLOOR/WALL/CEILING;
  - a staged row is translate or preserve, and must be consistent with its residual (1e-4);
  - a quarantined row has action null and requires a non-ordinary binding;
  - a run has 1–300 rows with unique, valid IDs.
- **Source and evidence roots** are A-01/A-03 plus `EXTRA_TREES = (a05-20261024, a05b-20261024)`, the
  root-approved derivative trees for A-05 and A-05b. All source trees are mounted read-only in each
  container.
- **SUMMARY `expected_results_match`** compares the status counts with the per-row expectations.
- **Tests:** 3 new tests cover cohort expectations, derivative-tree roots (accepted only in cohort mode)
  and the read-only mounts.

## Contracts (`build-a04-cohort-contracts.py`, run read-only on the server)

Source: the 263 main-cohort A-01 rows. The current primaries are overridden where they changed:
- fix3: hob-ceramic-60 and kitchen-base-oak-800 (fix3's third item, fixture-door-flat-oak, is not among the 263 rows);
- A-05: AC and fan;
- A-05b: fridge-combi.

Each item's evidence is the newest A-03 render receipt whose source hash equals the current primary
(A-05/A-05b render-v1, then E3, then fix3/3b, then E2, then cohort, then pilot).

**Root anchor and binding decisions:**

| Group | Anchor | Binding |
|---|---|---|
| avize-sarkit, plafonyer, tavan-vantilatoru | CEILING | ordinary |
| ayna, duvar-aplik, duvar-rafi, duvar-saati, tablo, yazi-tahtasi, klima | WALL | ordinary |
| masa-lambasi, vazo-obje, kutu-sepet, kirlent | FLOOR (rationale records catalogue hint SURFACE; bottom-centre origin is identical) | ordinary |
| all other ABO categories, including yatak-basligi (the models are full beds) | FLOOR | ordinary |
| per-item override: abo-B07K7NYB8K (wall-hung coat panels, visual check 2026-10-25) | WALL | ordinary |
| fixtures: panel/towel radiator, combi boiler, water heater, wall kitchen units, chimney/slim range hoods | WALL | ordinary |
| island range hood | CEILING | ordinary |
| base/tall kitchen units, corner showers | FLOOR | ordinary |
| doors, windows | — | `opening`, quarantined |
| built-in oven, hobs | — | `builtin_unresolved`, quarantined |
| SAM appliances and sanitaryware | FLOOR (microwaves: hint SURFACE) | ordinary |

Front +Z evidence comes from the root's A-03 visual review (2026-10-24), which checked that every
rendered item's front faces the camera. The borderline categories (mirror, board, headboard, AC) were
re-checked visually on 2026-10-25.

**Result:** 263 contracts.

| Status | Anchor | Action | Count |
|---|---|---|---:|
| staged | FLOOR | translate | 104 |
| staged | WALL | translate | 52 |
| staged | CEILING | translate | 12 |
| staged | FLOOR | preserve | 85 |
| quarantined | — | — | 10 |

This matches the local diagnostic sweep. Pending file:
`A-04-cohort-contracts-pending.jsonl`. Approved file: `A-04-cohort-contracts-approved.jsonl`, in which
only `root_approval` differs.

## Independent review (2026-10-25): GO

- **Checks.** Wrapper pilot mode is unchanged in effect; cohort validation is correct; all 263 rows pass
  `validate_rows(cohort=True)`; the approved file differs from the pending file only in `root_approval`;
  the overrides are correct.
- **Visual re-check of the flagged items.**
  - abo-B07HK6B4D7: a wall sconce with a projecting arm, so WALL is correct.
  - fixture-range-hood-slim-steel-600: an under-cabinet slim hood, so WALL is correct.
  - abo-B07Y2C57KD: a window AC unit, deep by design, with its front panel on +Z, so WALL is correct.
  - abo-B07RR3RFHT: a bathroom column cabinet that can stand or hang; kept as FLOOR.
  - abo-B07K7NYB8K: wall-hung coat panels, changed to **WALL**. Contracts were regenerated: pending
    7347e503…, approved 9ae0aa59…
- **Follow-up.** `check-a04-pilot-placement.mjs` hard-codes the 7-row pilot. It needs a cohort mode
  before cohort placement results can be claimed.
