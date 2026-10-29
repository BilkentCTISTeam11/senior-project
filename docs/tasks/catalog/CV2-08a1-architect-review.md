# CV2-08a1 — Independent architecture review

Date: 2026-10-25. Reviewer: Codex Software Architect sub-agent.
Reviewed base: `99e0291`, plus the proposed `CV2-08a1-support-capability.md`.
Verdict: **APPROVE WITH CLARIFICATIONS**. A1–A7 below are binding implementation and acceptance
conditions. No new owner product decision is required; they implement the already approved CV2-08
S1/S4/S8 and preserve the 08a2/08b boundary.

## Scope and verified evidence

This is a source-grounded architecture review before implementation. I read the current AGENTS,
CV2-08 binding clarifications and proposed slice; independently inspected:

- `apps/api/prisma/schema.prisma`, the original placement CHECK, `genCategoryPlacement.ts`, its
  frozen v1 snapshot usage and `seed/catalog.ts::seedPlacementRules`;
- `packages/catalog-manifest/src/schema.ts` and representative typed role-table tests;
- `packages/scene-engine/src/anchors.ts` and its tests;
- `apps/api/src/catalog/placement.ts`, product DTOs and `ProductsService` card/detail/editor/member
  mapping, `DesignsService.catalogFor`, and web `editor.store.ts::dimsOf`;
- `AdminPlacementController`, production ValidationPipe configuration, existing raw-query Boolean
  transform pattern, `AdminPlacementPage::Rules`, API hooks, AdminWrite and Button.

No implementation, test, database, browser, network or deployment action was performed for this
review. No runtime pass is implied. Only this report was written.

## Decision and trade-offs

| Option | Effect | Assessment |
| --- | --- | --- |
| Persist one category-rule Boolean and expose it through the existing shared placement helper | Admin edits become runtime catalogue facts; seed/import/default migration use the role table; small additive DTO change | **Chosen.** Fits the existing category policy boundary and supports FLOOR/WALL hosts without a new product override |
| Derive host capability from a hard-coded category list at runtime | Avoids a column but duplicates policy in API/editor/import and cannot honour admin disabling | Rejected: conflicts with S1 and creates web/server drift |

Delivering metadata before guest geometry is coherent: no new scene anchor, issue code, UI placement
entry or relaxed validation is introduced. The cost is that the flag is editable before host/guest
placement ships; capability wording must not promise the placement interaction is available.

## Binding clarifications

### A1. Preserve role-table and historical snapshot compatibility

Use an optional strict Boolean at the input schema boundary and resolve absence with `?? false` at
consumers; for example `carriesItems: z.boolean().optional()`. This preserves existing typed legacy
tables and the parsed shape of the old v1 input. The current in-repo table must explicitly specify
true/false for every row. Never rewrite `category-placement-v1.json` or its applied SQL. Re-run the
existing 07a byte-equality test alongside the new generator test.

There are **19** approved host slugs in the spec. Freeze the new snapshot separately and assert the
exact set, not only its count. Explicit false on current non-host rows means the current role-table
hash changes; old inspection/gate reports remain historical. No old report or asset input may be
rewritten to disguise that change.

### A2. Targeted migration assignment, create-only seed thereafter

Add the new column as NOT NULL DEFAULT false. Generate the host assignment from the separate frozen
snapshot, accepting only its object-role rows with `carriesItems === true` and the canonical leaf
lookup. For an existing host rule, update **only** carries_items and updated_at; never anchors,
fixture type or category metadata. Insert missing host rules with frozen anchors/default and NONE.
Skip missing/non-leaf categories with NOTICE. Non-host rows retain the new false default.

The initial targeted true assignment is explicitly authorised by S8, even for an existing rule.
Future seed calls stay create-only and include `role.carriesItems ?? false`; they must not reverse
an admin's later false. Do not rerun this data migration as a recurring seed reconciliation job.
For idempotence evidence, repeat its targeted DML within a rolled-back test; the one-time ADD COLUMN
need not become an `IF NOT EXISTS` operation that could conceal schema drift.

### A3. One resolved product capability on every relevant path

Extend `AnchorRule` with optional readonly carriesItems and let `productPlacement` return:

`product.kind === 'OBJECT' && !product.isBundle && rule?.carriesItems === true`.

Use that resolution for product cards/detail/batch and each member, and for server ProductDims.
Do not set the server field directly from the raw category rule and accidentally give a bundle a
different value from its editor DTO. Update `toEditorProduct`'s explicit rule input type and shared
selection. On the web, map the fetched field with an absent-field false fallback. ProductDims remains
framework-free, with optional Boolean for old callers. Its field alone changes no validation rules.
No new mountability/filter SQL, surface admission or category-role semantics belongs in this slice.

### A4. Validate raw JSON Booleans before coercion can change their meaning

Production has `enableImplicitConversion: true`. A plain Boolean property with `@IsBoolean()` can
accept `"false"` as true after conversion. Restore/validate the original input value using the raw
`obj[key]` (the repository already uses this pattern for filters), or an equivalently narrow
mechanism. For this JSON body, accept only literal true/false; unlike query filters do not accept
`"true"`, `"false"`, `"0"`, `"1"`, numbers, arrays or objects. Explicit null must fail; omit only
undefined, e.g. `@ValidateIf((_object, value) => value !== undefined)`, not `@IsOptional()`.
Swagger must still state optional `type: Boolean`. Test the actual production-equivalent pipe.

Build upsert data with a conditional spread when the field is supplied. Omission must leave the
update branch untouched and let the create branch use the database default. Literal false must be
written. Keep the upsert and audit in one transaction; audit metadata must include the resolved
stored capability, including when it was preserved/defaulted, rather than implying omission meant
false. Existing ADMIN/catalog-area checks and mismatch-count SQL remain unchanged.

### A5. Protect the new admin control and request identity

The new native checkbox must have an associated visible label and sit inside AdminWrite (or use
the same read-only fieldset semantics), not merely rely on the save button's gate. Its draft must
initialise from the selected rule and default false for a new rule. It submits an explicit Boolean
with the existing anchors/default/fixture payload, not a capability-only replacement of the rule.

Disable the new control and both rule save/delete mutations while either mutation is pending, so
the current rule cannot be concurrently deleted and overwritten. Keep submitted categoryId/value
bound to the request; switching category must not display or apply the previous category's flag.
No broad unrelated admin-page rewrite is needed. Tests should cover read-only, both pending states,
category switching and true/false roundtrips with old rule fields preserved.

### A6. Real database and browser verification stay isolated

Review the generated SQL and execution harness before writes. The rollback test must verify actual
PostgreSQL outcomes: default false, exact true set, unchanged admin anchor/default/fixture fields,
missing rule insertion, missing/non-leaf skipping and repeated targeted DML. No reset/seed is needed.
Before applying locally, verify only the reviewed migration is pending on both allowed catalogue
DBs; inspect database identity explicitly, preserve current rows, and record pre/post evidence.
Apply before starting new code that selects carries_items, avoiding an avoidable missing-column
failure in the running catalogue API. No M8/shared-service interruption is authorised.

Use isolated API3101/web5274 for browser acceptance of the changed admin control. Inspect any setup
or fixture cleanup script before execution. Browser evidence need only prove this metadata editor,
not future host/guest placement. State any persistence/audit residuals truthfully.

The proposed browser test may create a uniquely named, owned leaf through the existing admin API,
test only its own rule (false → true → reload → false, preserving anchors/fixture), and remove the
rule/category in finally using the API's supported semantics. Verify leaf creation/deletion
constraints before execution and distinguish a retained archived category/audit from hard deletion.
It must never edit existing catalogue category/rule rows. No worker, model or storage fixture is
needed. Root must review the setup/cleanup and isolated API/Vite runner before execution; separate
API/security review remains an execution prerequisite.

### A7. Preserve the next-slice behavioral boundary

08a2 still owns host-local height-map sampling/containment, host identity compatibility, nested
guest rejection, guest overlap and step handling. 08b still owns host highlighting, snap/follow,
one-undo movement/deletion and every SURFACE-to-floor call path. Do not implement a partial relaxed
host check in 08a1. Existing scene behaviour and current effective-anchor truth tables must pass
unchanged, apart from the additive metadata assertions.

## Acceptance

Implementation may proceed with A1–A7 incorporated into the spec/task. Independent code/API-security
and web/admin reviews, actual required tests and reviewed isolated local verification remain required
before local commit. This architecture approval is not final delivery or migration-execution approval.
