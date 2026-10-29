# CV2-03a review fixes and execution gate

Independent successor Codex [code review](CV2-03a-code-review.md) and
[API/security review](CV2-03a-api-security-review.md) approved the production SQL direction but required
three harness fixes before any database execution:

1. R1: preserve genuine first-deployment evidence before fixture checks and permit safe repeated
   constraint verification against the already-applied exact checksum/schema. Never rerun migration
   SQL or label a post-deploy baseline original migration-preservation evidence.
2. R2: sanitize invalid DATABASE_URL parse failures; no raw input or attached native URL cause.
3. R3: null/unique clone SKU so valid existing SKU data cannot mask admission checks with23505.

%46 corrected all three. Independent [code follow-up](CV2-03a-code-followup.md) and
[API/security follow-up](CV2-03a-api-security-followup.md) approved the actual revised source for
orchestrator-controlled isolated execution; neither reviewer performed DB operations or claimed
runtime success. The orchestrator read the complete migration/harness/config and both code versions.

Allowed command after this source review: `CV2_PRODUCT_KIND_DB_REVIEWED=1 pnpm --filter @keyif/api
exec vitest run --config vitest.product-kind.config.ts`. The harness verifies local host, actual
keyif_catalog_e2e/public, no other pending or failed migration, exact SQL checksum/history and metadata.
Only the one additive migration persists; all fixtures rollback. No dev/live migration, reset, seed,
DROP, storage/server write or disabled constraint is approved by this gate. A repeat run is needed
to verify the corrected repeat mode; record its distinct result in CV2-03a-validation.md.

Closed: first/repeat PostgreSQL checks each7/7, seven-table preservation proof, Prisma generation,
API lint/typecheck/unit28/28 and unchanged OpenAPI/client parity. Both linked independent follow-ups
now contain final source/evidence approval; the orchestrator inspected these reports and actual logs.
Separate local dev compatibility maintenance/health evidence is accurately scoped in validation.
Local commit follows; no surface admission or live publication. New03a work is Codex-only.
