# Codex task — fix: Open Images labels are never matched (names vs MIDs)

Worktree `/Users/ulasctmac/projects/keyif-mobile`, scope `ml/detector-data/` only. Do not commit.

## Symptom (server pilot export, counts only)
Classes whose only public source is Open Images got **0** public boxes in both train and val:
`potted_plant` (OI `Houseplant`), `shelf` (OI `Shelf`), `ceiling_fan` (OI `Ceiling fan`), `wardrobe` (OI
`Wardrobe`); `washing_machine` got 16 (LVIS only). Yet `oi-validation-boxes.csv` alone has Houseplant 520, Shelf 491,
Washing machine 40, Ceiling fan 11, Wardrobe 10 boxes. Every public box in the export came from LVIS.

## Cause
`public_meta._mapping` returns OI **display names** from `class-map.json` (`"OI": ["Houseplant"]`), but
`oi-*-boxes.csv`, the human image-level CSVs and `bbox_labels_600_hierarchy.json` use **MIDs** (`/m/03fp41`).
`_oi()` keys `inverse`/`ignores`/`verified` by display name, so no box row, verified row or hierarchy link ever
matches. OI images were selected (manifest `classes` use display names) but carry no positives and no exhaustive
classes.

## Fix
- Resolve OI display names to MIDs once, using `class-map.json["OI_ids"]` (name → MID; present on the server) and
  falling back to `meta/downloads/oi-classes.csv` (`LabelName,DisplayName`, no header in the official file — handle
  both). Unknown name → `PublicMetadataError('UnknownOIMapping')`.
- Use MIDs for `inverse`, `ignores` (proxies too), `verified` and hierarchy lookups. Keep display names only for
  manifest eligibility (or translate the manifest side consistently).
- Make the synthetic tests realistic: class-map with display names + `OI_ids`, box/verified CSVs and hierarchy with
  MIDs. Add a regression test that fails on the old code (OI positives must appear for a class with only an OI
  mapping, and exhaustiveness must come from MID-keyed verified rows).
- Add an export-time sanity assertion: if any config class has an OI mapping and the selected OI images yield zero OI
  boxes across all splits while the manifest lists that class, fail with `PublicMappingSuspect` (counts-only).

## Verify
`uv sync --frozen`, `uv run pytest -q`, `uv run ruff check src/renoda_data` in `ml/detector-data`. Report files and
results.
