# DETECTOR-ERA7 — public class-map and related-classes proposal

Status: proposal only. Nothing here was applied. `class-map.json` lives on ai-server under
`meta/results/` (not in the repo). Spec: `DETECTOR-ERA7-TIER-A-SPEC.md` section 4 and amendment 6.

## 0. Procedure on ai-server (owner or reviewed agent, no sudo)

1. Record `sha256sum meta/results/class-map.json` (before).
2. Grep the live map for existing proxies of the new classes before editing, in particular `Window`,
   `Tap`, `Desk`, `Countertop`, `Computer monitor`, `Printer`, `Piano`, `Guitar`, `Drum`, `Vase`.
   A name that is already a proxy of another class (an ignore relation) must be removed there, or the
   same OI label would be both an ignore and a positive for different classes.
3. Add the rows below. Take the exact OI display names from `oi-classes.csv` and the LVIS names from
   `lvis-categories.json`; the LVIS spellings marked (verify) are from the spec and must be checked
   (LVIS keeps typos such as `speaker_(stero_equipment)`).
4. Record `sha256sum` again (after) and keep both hashes in the asset record.
5. Run `renoda-data public prepare <era7 config>`; the export now prints
   `new_class_positives` per class and source, zeros included. Any zero for a mapped class (OI or LVIS)
   means a typo or an empty pool and must be explained before training.

## 1. class-map.json additions (spec section 4)

Row format as the existing rows: `{"OI": [display names], "LVIS": [names or ids]}`. `OI_ids` is only
needed for names missing from `oi-classes.csv`.

| class | OI (Open Images V7) | LVIS |
|---|---|---|
| `window` | `Window` | none |
| `roller_blind` | `Window blind` | none |
| `desk` | `Desk` | `desk` |
| `monitor` | `Computer monitor` | `monitor_(computer_equipment)` |
| `printer` | `Printer` | `printer` |
| `whiteboard` | `Whiteboard` | `blackboard`, `bulletin_board` |
| `filing_cabinet` | `Filing cabinet` | `file_cabinet` |
| `nightstand` | `Nightstand` | none |
| `worktop` | `Countertop` | none |
| `faucet` | `Tap` | `faucet` |
| `socket_switch` | `Light switch`, `Power plugs and sockets` | `wall_socket` |
| `vase` | `Vase` | `vase` |
| `piano` | `Piano` | `piano` |
| `musical_instrument` | `Guitar`, `Drum` | `guitar`, `drum_(musical_instrument)` |
| `speaker` | none | `speaker_(stero_equipment)` |

No mapping (owner data only): `office_chair`, `computer_case`, `side_table`, `sideboard`,
`towel_radiator`. Classes without a mapping get no public negatives and no exhaustive public scope.

## 2. related-classes.json (amendment 6)

The code reads `RELATED_FILE = src/renoda_data/related-classes.json`, the packaged copy (it is in the repo,
not server-only); only the LVIS pass uses it: a related LVIS category on an image becomes an ignore region for the
class and blocks the class's exhaustive scope on that image. The era7 reverse relations are now applied in that
file (existing entries kept), as LVIS names per class:

| class | related LVIS names added |
|---|---|
| `desk`, `side_table`, `nightstand` | `table` (side_table also `coffee_table`; nightstand also `cabinet`) |
| `filing_cabinet`, `sideboard` | `cabinet`, `cupboard` (sideboard also `armoire`, `dresser`) |
| `office_chair` | `chair`, `armchair`; and `chair`/`armchair` gain `swivel_chair` |
| `monitor` | `television_set`; `television` gains `monitor_(computer_equipment)` |
| `towel_radiator` | `radiator`; `radiator` gains `towel_rack` |
| `vase` | `ornament`, `figurine`, `decoration`; `decoration` gains `vase`, `ornament`, `figurine` |
| `roller_blind` | `curtain`, `shower_curtain`; `curtain` gains `blind`, `window_shade` |
| `printer`, `speaker` | `blender`, `toaster`, `kettle`, `coffee_maker`; `small_appliance` gains `printer`, `speaker_(stero_equipment)` |
| `table` / `cabinet` | gain `coffee_table` / `file_cabinet` |

A name that is not in `lvis-categories.json` is silently skipped by `_lvis`, so unverified spellings are harmless
but ineffective: confirm them on ai-server. `tests/test_lvis_era7_related.py` pins the Table/Desk case both ways.

## 3. Open Images hierarchy and ignore interaction (tested with fixture maps)

`_oi` marks every unmapped hierarchy relative (ancestor or descendant) of a mapped label as an ignore
region for that class. Mapping both parent and child changes this, and the tests in
`tests/test_oi_era7_hierarchy.py` pin it for Table/Desk, Curtain/Window blind and Cabinet/Nightstand:

- Before the child is mapped, a child box (for example `Desk`) is an ignore region for the parent
  (`Table`). Once the child is mapped, the child box is a positive for the child and not an ignore for
  the parent; unmapped relatives (`Coffee table`) are still ignore regions for the parent.
- An image labelled with the parent (for example `Table`) is exhaustive for the child only when the child
  label is verified negative (confidence 0). An unverified or positive-without-box child blocks it, so an
  unlabelled desk on a `Table` image never becomes a desk negative.
- The residual hazard that no hierarchy rule can remove: a `Table` box that is really a desk is still a
  `table` positive, which is label noise for the narrower era7 `table`. It is accepted at the public
  caps, and the shared-65 evaluation caveat (amendment 7) covers it.
