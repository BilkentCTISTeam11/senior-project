# CV2-05a2 — Owner decisions applied to taxonomy, selection, SAM sizes and public names

ClickUp z8tj1hpghp. Follows CV2-05a (`2951d89`, `d8b5523`). Owner decisions 2026-10-24:
(1) run the inspector on the ai-server (separate runbook part), (2) add a `kirlent` leaf,
(3) drop the 3 curated `perde` from the seed selection (they belong to CV2-04 openings),
(4) SAM nominal sizes = typical market averages per product type, (5) Turkish names are not required,
(6) mountable products get their own plan (CV2-07). No DB run, R2, network or SSH in this part.

## 1. `kirlent` leaf (cushions)

- New canonical leaf `kirlent` under `dekorasyon` (Tekstil ve Dekor): tr "Kirlent ve Minder", en
  "Cushions", room types LIVING, BEDROOM, KIDS, OUTDOOR, sort after `hali`.
- Small additive migration: insert by slug `ON CONFLICT (slug) DO NOTHING` under `dekorasyon` (skipped
  when the parent is missing), `room_types` set, depth from parent; no other row touched. The frozen
  `catalog-v2-tree.json` / generated `20261022101000` migration stay unchanged (frozen inputs).
- `seed/catalog.json` gains the row; seed validation and catalog-seed tests updated; api-client parity
  unaffected (no contract change). `category-roles.json` adds `kirlent` (object, floor/surface,
  default surface).
- `eviye` in A's lists maps to existing `evye` through an explicit, tested slug alias table in the
  ABO/SAM adapters (A's files stay untouched).

## 2. Selection revision

`selection.json` revision 2 = revision 1 minus the 3 curated `perde` ABO ids (selected count 245 → 242:
212 ABO + 30 SAM; fixtures added when their manifest arrives). Recorded with reason "owner 2026-10-24:
openings (CV2-04)". The gate keeps all-or-nothing semantics over the revised selection.

## 3. SAM approved nominal dimensions (evidence input kind `approved_nominal`)

New evidence file `packages/catalog-manifest/data/sam3d-nominal-dimensions.json`, provenance
"owner decision 2026-10-24: typical market average per product type", one row per SAM `ok` item,
metres, width × depth × height (glTF x × z × y):

| SAM item | W | D | H |
| --- | --- | --- | --- |
| washer-front-white | 0.60 | 0.58 | 0.85 |
| washer-top-load | 0.40 | 0.60 | 0.88 |
| toilet-close-coupled | 0.37 | 0.66 | 0.80 |
| toilet-modern | 0.36 | 0.58 | 0.42 |
| basin-countertop-rect | 0.50 | 0.38 | 0.14 |
| basin-pedestal | 0.55 | 0.45 | 0.85 |
| fridge-combi | 0.60 | 0.65 | 1.86 |
| fridge-single-door | 0.60 | 0.65 | 1.45 |
| fridge-top-freezer | 0.70 | 0.70 | 1.80 |
| fridge-french-door | 0.84 | 0.72 | 1.82 |
| fridge-side-by-side | 0.91 | 0.72 | 1.79 |
| fridge-mini | 0.48 | 0.45 | 0.84 |
| dishwasher-60 | 0.60 | 0.60 | 0.85 |
| microwave-solo-20l | 0.44 | 0.34 | 0.26 |
| microwave-grill-25l | 0.48 | 0.38 | 0.28 |
| split-ac-indoor | 0.80 | 0.20 | 0.29 |
| tv-40-stand | 0.90 | 0.18 | 0.56 |
| toaster-oven | 0.45 | 0.35 | 0.28 |
| coffee-maker-drip | 0.25 | 0.22 | 0.35 |
| coffee-machine-espresso | 0.24 | 0.42 | 0.36 |
| hob-induction-portable | 0.30 | 0.38 | 0.06 |
| hob-ceramic-77 | 0.77 | 0.52 | 0.05 |
| cooker-freestanding-white | 0.60 | 0.60 | 0.85 |
| water-heater-instant-3l | 0.27 | 0.22 | 0.32 |
| fan-tower | 0.30 | 0.30 | 1.05 |
| faucet-basin | 0.05 | 0.14 | 0.16 |
| roller-blind | 1.00 | 0.06 | 1.60 |
| bin-steel-50l | 0.40 | 0.32 | 0.70 |
| bathtub-corner-jet | 1.50 | 1.50 | 0.62 |
| bathtub-corner | 1.40 | 1.40 | 0.58 |

The gate compares the inspected final bounds with these values per axis (5 % / 5 mm). A model whose
proportions do not fit its nominal size is **reported** (`scale_mismatch`) for A to rescale or
regenerate; the importer never rescales geometry. Mount mismatches in A's SAM list (e.g. microwave,
toaster oven, coffee machines, faucet, portable hob listed as `floor`; roller blind `wall`) are
reported against the category role table, not edited in A's file.

## 4. Public names without Turkish copy

`nameTr`/`descriptionTr` become optional (M12 relaxed by the owner). The gate requires a **public
name** = `nameTr` when present, otherwise the debranded source name: brand tokens from the denylist
removed (case-insensitive, whole words, including "Amazon Brand –" prefixes), whitespace/punctuation
tidied; SAM/fixture slugs humanised (`fridge-combi` → "Fridge Combi"). The result must be non-empty
and pass the denylist; otherwise `public_name_unusable` blocks. Description optional (empty allowed).
Deterministic, unit-tested on real samples from `abo-mapped.json` (read-only).

## Architect clarifications (2026-10-24, binding; override the sections above)

A1. The SAM `roller-blind` (`stor`, opening role) is dropped from the selection for the same CV2-04
    reason as `perde`: revision 2 = 241 selected (212 ABO + 29 SAM); its nominal row is removed.
A2. Surface-role items: `surface` origin rule = bottom-centre (same as floor) for all sources in
    `category-roles.json`. When a source mount is not allowed by the role but the role's
    `defaultMount` is, the adapter uses the default and records an informational `mount_overridden`
    fact (A's file unchanged). Applies to the 8 SAM items (microwave ×2, toaster oven, coffee ×2, both
    hobs, faucet). Editor surface hosting is a separate, existing gap (not solved here).
A3. `kirlent` role mounts `floor, surface`, **default `floor`** (bottom-centre) until surface hosting
    exists in the editor.
A4. `kirlent` sortOrder 9 (appended) in both seed and migration.
A5. Migration timestamp after `20261023080000`; fails closed (RAISE) if `dekorasyon` is missing or an
    existing `kirlent` has another parent; idempotent otherwise. Add a CV2-02 §9.1 M8-merge line.
    `catalog-seed.spec.ts` expected count 113 → 114.
A6. `ScaleEvidenceInputSchema` gains an optional `provenance` string (backward compatible, evidence
    schemaVersion unchanged). Per-axis 5 % comparison stays; A should scale uniformly and regenerate
    rather than stretch when proportions differ by more than 10 % (A's process, stated in the report).
A7. Names: a present `nameTr` that contains a brand token blocks (never stripped). One whole-word,
    case-insensitive brand matcher is used for both blocking and stripping (fixes "riveted"); leftover
    separators ("– ", "-", ",") are tidied. Sample source names are copied into committed test
    fixtures (A's `assets/` stays untracked).

## Tests and checks

Migration: unit/parse test of the SQL plus the seed tests; no DB execution here (the e2e migrate run is
reviewed separately with the next DB-backed part). Package/worker: adapters alias, selection revision,
nominal evidence parsing and comparison (fit / misfit), public-name derivation and denylist, role table
with `kirlent`. Scoped build/lint/typecheck/unit; API seed/catalog unit tests. Dry-run over the real
lists still blocks everything (no processed facts) and now shows 242 selected and no `kirlent`/`eviye`
taxonomy blockers.
