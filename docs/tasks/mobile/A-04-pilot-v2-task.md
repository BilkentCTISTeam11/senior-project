# A-04 pilot v2 — rerun the same 7 contracts with the R4 tool (Codex task, no execution)

`tools/catalog-assets/run-a04-pilot.py` (commit d543475) hardcodes `~/catalog-assets/a04-20261024/`
and `{tools-reviewed-r3,pilot-inputs-v1,pilot-v1}`. Those directories exist from pilot v1 and must stay
immutable.

## Required change

1. **Run label.** Add a required `--run-label` argument matching `^v[0-9]{1,3}$`. Directories become
   `~/catalog-assets/a04-20261024/{tools-reviewed-<label>,pilot-inputs-<label>,pilot-<label>}`, still
   created with `exist_ok=False`. Refuse `v1`, so v1 can never be reused or overwritten.
2. **R4 receipt fields.** Result validation must:
   - accept `recipe_version == 'a04-editor-origin-v3'`, matching the tool's `VERSION`;
   - check `dropped_texture_names`:
     - non-empty only on `translate_parent` rows whose `source_asset_generator` is `MI2glTF`;
     - `[]` everywhere else;
     - each entry with the shape A4 requires;
   - check `accessor_mapping`, if the receipt carries it, as a bijection over the source accessors.
3. **Expectations.** Unchanged: the same 7 rows (6 staged with the same actions, 1 quarantined). Keep the
   approved contracts file and its hash (`614fa37d…`), because only the tool changed.
4. **Tests.** Update `test_a04_pilot.py` for the label and the new receipt checks, run both suites (the
   Python suite with the detector venv), and update the README run command with literal hashes.

Do not change the tool (`normalize-origin.mjs`), the contracts or the placement checker.
No server writes, no docker, no commit. Report in Turkish with the exact run command.
