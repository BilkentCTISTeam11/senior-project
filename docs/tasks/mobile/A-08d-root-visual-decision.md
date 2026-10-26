# A-08d — root visual decision on the two-source glass alpha experiment (2026-10-26)

Orchestration returned to the Claude root (`renoda:etiketleme` %0) at the owner's request. Codex
orchestrator %75 had executed A-08d up to the renders and stopped at its quota before the visual
comparison.

**Executed (Codex root, verified by Claude root):** `~/catalog-assets/a08d-20261026`.
- `experiment-v1`: 2 experimental MASK→BLEND staged GLBs; source hashes unchanged.
- `a01-results-v1`: 2/2 numeric_pass; primaries preserved; mobiles built with no warnings.
- `render-v1`: 2/2 evidence verified.
- **Flags:** experimental, `import_ready: 0`.

The root compared the new plus-Z-front and front-right views with the A-07 renders of the same items:

| Item | Result | Decision |
|---|---|---|
| abo-B07B4SC2KW (4-light vanity) | Four frosted glass shades now render as coherent, plausible shades matching the product type. Before, they were invisible. | **Visual pass candidate.** The experimental output may replace the A-07 primary once it is promoted through a reviewed promotion step with lineage. The glass hold is cleared for appearance only. |
| abo-B07B4Z9BS4 (flush mount, glass bowl) | BLEND exposes the low alpha (2/255) noise texture as scattered white speckle patches, not a coherent bowl. | **Hold kept.** Not admissible as is. Options (owner decision): drop the item, or a separate material fix (constant alpha factor), which needs its own spec and review. |

No asset, contract or manifest was changed by this decision.
