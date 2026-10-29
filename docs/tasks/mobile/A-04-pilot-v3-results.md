# A-04 pinned pilot v3 — results (2026-10-25)

Tool `normalize-origin.mjs` v5 (commit bfa98fa, sha256 0da96499…37c4), wrapper 8faeeb79…0906, pinned worker
image sha256:84202a62…, contracts `A-04-pilot-contracts-approved.jsonl` (614fa37d…). Server output:
`~/catalog-assets/a04-20261024/pilot-v3`. The v1 and v2 trees are untouched.

| Item | Anchor | Result | Notes |
|---|---|---|---|
| abo-B0711Q7WK7 pendant | CEILING | staged, translate_parent | — |
| abo-B07255WMBH mirror (MI2glTF) | WALL | staged, translate_parent | 3 texture names dropped and recorded |
| abo-B082JHMPP2 floor lamp | FLOOR | staged, translate_parent | — |
| fridge-mini (Blender) | FLOOR | staged, preserve_bytes | — |
| panel radiator T22 600×600 (Blender) | WALL | staged, translate_parent | clearcoat default recorded |
| abo-B07GFG6JN7 coffee table (MI2glTF) | FLOOR | staged, translate_parent | 3 texture names dropped and recorded |
| fixture-builtin-oven-60 | — | quarantined `UNRESOLVED_OR_EXCLUDED_BINDING` | expected |

- `SUMMARY.json`: `expected_results_match: true`, `all_originals_unchanged: true`,
  `reviewed_tools_unchanged: true`, `import_ready: 0`.
- **Placement check** (`check-a04-pilot-placement.mjs` at bfa98fa, run from a clean detached worktree
  because R7 was being edited in the main worktree): **6/6 `placement_ok`, contact residual 0 m**.
  This is a math-only check with the existing editor placement code; it is not interactive or phone QA.
- **Pilot history:**
  - v1: 3 false quarantines;
  - v2: the same 3 items under new causes;
  - local sweep with R5 and R6: 263/263 staged with synthetic contracts;
  - v3: all expected.
- **Next:** R7 hardening (in progress), then the cohort run. The cohort needs root-approved anchor/front
  contracts per item; the gated final manifest follows.
