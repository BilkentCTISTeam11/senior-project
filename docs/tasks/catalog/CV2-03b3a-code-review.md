# CV2-03b3a independent Code Reviewer report

Date: 2026-10-23. Worktree `/Users/ulasctmac/projects/keyif-catalog-v2`; diff versus `88253aa`. Read exact03b3a vendor-operations spec/architect closure and all three named vendor modules, their unchanged apply/transaction/ownership/serializer surroundings, shared explicit identity helper and both locale additions. Project AGENTS agreement retained. No tests/DB/server/storage/backfill/paid operation, source edit or unrelated03b3b WIP action performed. Only this requested report was written.

## Initial source verdict

**APPROVE current production-source direction; no must-fix identified in this pass. Final focused-test/static and actual isolated OBJECT API evidence are pending.** This does not approve an unseen integration runner, certify real persisted SURFACE data, or close the remaining ancillary03b3 lifecycle scope. Tests are still being written by the implementation; snapshot hashes below identify this source pass.

## Stock: whole request rejected before operation construction

- List applies explicit OBJECT parent predicate in the authoritative query and a post-lookup identity guard before variant/product row expansion. Metrics, status/query filtering and pagination consume this same identity-qualified set. No geometry or new status policy is added.
- Bulk update retains STOCK_TARGET validation first, then queries direct products and variant parents with existing vendor/deleted policy plus OBJECT. Internal kind metadata is selected and checked, as well as exact unique-id counts. Unsupported/missing/foreign input therefore gets existing whole-request NOT_FOUND before reaching the map that constructs Prisma product/variant mutation promises or the transaction.
- Duplicate request semantics and ordinary restock availability inference remain unchanged. No new tenant-audit behavior, stock unit or concurrency policy was introduced.

## CSV: authoritative all-kind identity resolution retained

- Product and variant SKU reads remain all-kind with existing tenant/deleted constraints. Product.kind and variant.product.kind are added as authoritative internal metadata; unsupported commercial keys are not filtered away and misclassified as CREATE. Existing SKU case normalization and product-match-over-variant precedence are retained by resolving existing ?? variant.product.
- After ordinary SKU required/duplicate and stock integer handling, the resolved unsupported target adds exact `E_PRODUCT_KIND_UNSUPPORTED`, field sku, and returns result(null) with no apply payload. This executes before either UPDATE_VARIANT shortcut or product CREATE/UPDATE planning. A bad kind cannot leak into operations merely because a product and variant share a normalized key.
- Real commit still claims the import record then calls apply, which rebuilds plan; only non-ERROR rows with apply payloads construct product/variant operations. Valid mixed-file rows remain applicable while unsupported ones stay in error counts/report. An entirely invalid plan raises IMPORT_NOTHING and commit restores the import-record state under existing retry handling. Import-record bookkeeping is an allowed effect, distinct from rejected-target product/variant writes.
- No generic transaction/concurrency machinery, geometry check, category/number validation change, entitlement or all-kind slug/SKU uniqueness narrowing was added. Kind immutability is not misrepresented as a mutable race that needs a new mechanism.

## Campaign: retained identity and repair semantics

- Internal WITH_PRODUCTS/CampaignRow now includes product.kind; explicit response serializer does not spread it into a new public payload.
- New create/update selection counts only owned undeleted OBJECT ids before any relationship/status mutation; no new ACTIVE rule at draft membership time. STORE_PROMO still produces an empty set and ignores input productIds. Existing error code CAMPAIGN_PRODUCTS_INVALID covers unsupported/foreign/unknown without revealing kind.
- publish keeps ownership/state/date checks first, then rejects ANY retained non-OBJECT before product-live check/status writes. It checks malformed STORE_PROMO associations too and never deletes/filters a subset as a side effect. Ordinary OBJECT not-live still reaches existing CAMPAIGN_PRODUCT_NOT_LIVE, preserving existing publication/ranking policy.
- owned remains ownership/audit-only, allowing explicit valid replacement or STORE_PROMO clearing in a repair transaction. Cancel/delete retain original state/tenant rules. present keeps all safe id/name metadata, marks unsupported as existing notPublished, and preserves STORE_PROMO100 visibility and metadata-only statistics aggregation intentionally.

## Locale/verification boundaries

Both added messages are at vendorImport.issues.E_PRODUCT_KIND_UNSUPPORTED. TR and EN state only that this CSV flow does not support surface products; neither promises an unimplemented importer/editor. Independently parsed both JSON files and read the exact new values. No mobile/browser change is warranted by this text-only addition. A read-only git diff --check returned exit0.

Required next evidence before final verdict: inspect focused real-handler stock mixed-target zero-write tests, CSV real validate→commit→rebuilt plan mixed/invalid tests (not prebuilt operations), same-SKU resolution and no rejected-target mutation assertions, campaign retained ACTIVE unsupported members including STORE_PROMO zero-write publish, ordinary not-live error and repair/cancel/delete/audit metadata exceptions. Then accept scoped API unit/lint/typecheck/locale/parity and reviewed exact isolated ordinary OBJECT integration results. No DB/test run was performed here; controlled SURFACE records cannot substitute for later persisted admission coverage.

## Initial reviewed snapshot
- `apps/api/src/vendor/vendor-stock.controller.ts` — SHA-256 `713f2ea0015ff7df64aa2417a0c1f5d12cb65f45d0c90cc2c2100fe3865cf55f`.
- `apps/api/src/vendor/vendor-imports.service.ts` — SHA-256 `c7055d5c231d3127b60aa6dd464c7ed00df19149e2827bfda4a962c0282d6ca2`.
- `apps/api/src/vendor/vendor-campaigns.controller.ts` — SHA-256 `cc48dc45d4263f71159073a0c253faafac0e1725ae2ff8886e5940ffc8f07c36`.
- `apps/web/src/i18n/locales/en.json` — SHA-256 `da3482a904ee1a30b5aed2a7c83f2d37b46197e20c162781f40723b4219a1440`.
- `apps/web/src/i18n/locales/tr.json` — SHA-256 `923eb09cc210eec358dfb34f8671cedebff8701dad03e6e0526569526b547e39`.


## Focused-test and narrow cleanup-fix follow-up

**APPROVE current source and focused test design. No source/test must-fix remains identified.** Required scoped static checks and an exact reviewed integration runner/actual OBJECT API outcome remain pending, so this is not final runtime closure. No tests/DB/server/storage action was run by this reviewer.

Read all three actual-handler test files in full. `/tmp/cv2-03b3a-focused-unit.log` reports the implementation run **3 files /38 tests passed**, start21:18:01, duration526ms. Five production/locale hashes match the initial approved snapshot; read-only git diff --check returned exit0. These are controlled repository negatives, not real persisted SURFACE admission tests.

- **Stock:** list checks the defensive returned-parent identity before expansion/metrics/query/pagination; it honestly labels that post-lookup check rather than pretending a fake ignored WHERE proves DB filtering. Mixed valid/unsupported direct-product and variant-parent bulk calls reject whole-request NOT_FOUND before any product/variant mutation promise or transaction. Missing kind, unknown/foreign target and STOCK_TARGET-first semantics are observed. Ordinary product/variant restock, explicit availability, null stock and duplicate request semantics remain covered.
- **CSV:** tests invoke real validate→commit→apply→rebuilt plan, never inject a prebuilt operation. Unsupported/missing product and variant-parent identity has null action/no target operations, zero creates/updates, IMPORT_NOTHING and two retries restoring VALIDATED while allowing import bookkeeping. Mixed real planning updates only the valid product/variant/create rows and records exact counts/report/completion. A controlled changed authoritative snapshot at commit rejects a previously planned CREATE while applying the separate valid row; it explicitly does not claim an immutable persisted kind transition. Product-first same-code precedence, no fallback to an OBJECT variant, duplicate SKU ordering and all-kind slug collision remain exercised.
- **Campaign:** new mixed unsupported/missing/foreign input rejects before relationship/status operations using a predicate-aware product-count adapter. Retained otherwise ACTIVE unsupported members reject publication across COLLECTION/EDITORS_PICK/STORE_PROMO with no writes or subset mutation. Missing kind, state/date-first order and ordinary nonlive OBJECT's original error are observed. Ordinary publication statuses/unchanged image-stock policy, minimal repair metadata/notPublished visibility, STORE_PROMO100/stats exceptions, explicit replacement/clearing, cancel/delete and real TenantService cross-tenant audit-before-kind are covered.

### Historical verification gaps addressed before integration

The parent identified that the first CSV adapter returned all-kind rows without honoring a supplied kind filter, so an accidental OBJECT-only lookup could evade the critical not-CREATE regression. The current adapter now honors product.where.kind and variant.where.product.kind. Full-valid unsupported rows therefore become wrongly planned CREATEs if those reads are accidentally narrowed, failing the existing observable ERROR/no-target-write assertions. This meets the exact behavioral requirement without relying only on query-shape snapshots or expanding the scope.

The API-security peer identified an existing partial-setup teardown risk in vendor-account.e2e.ts: undefined categoryId could be omitted by Prisma and turn deleteMany into an unbounded category filter. Reviewed the actual minimal fix: return if the app never exists, execute category deletion only when categoryId is present, and close the app in finally. Product/vendor/email arrays start empty and use in-array filters, so partial setup cannot broaden those deletes. The category UUID comes only from successful test-owned creation. This source fix removes the observed broad-delete hazard; no DB run/cleanup success is inferred from source. Other suite behavior is unchanged and its broader execution is the separately reviewed runner gate.

### Focused-test/cleanup reviewed snapshot
- `apps/api/src/vendor/stock-object-boundaries.spec.ts` — SHA-256 `dfa1e9673a5b971659693f480bc2568ce60095b3d240a88d9bb38a94d223c464`.
- `apps/api/src/vendor/import-object-boundaries.spec.ts` — SHA-256 `e7bb34ef492424dfd6c365fdb5963880c07cbeae08c6f16ffd5a1b5e4105d389`.
- `apps/api/src/vendor/campaign-object-boundaries.spec.ts` — SHA-256 `73476c31da9949bd560921f4e0508412f1d8a43a781a2dca0569b47debeb3d7f`.
- `apps/api/test/vendor-account.e2e.ts` — SHA-256 `9c04bcf49d40413db5db77a90871bef78d8a0b9d06d3f5993a430d4a6175e32b`.


### Subsequent static/unit artifact acceptance

Read `/tmp/cv2-03b3a-unit-final.log`: **14 files /122 tests passed**, start21:18:31, duration636ms, including the38 new focused cases. Read actual typecheck.log (no-emit tsc without errors), lint.log (quiet), locales.log (both locale JSON checks passed), openapi-client-parity.log (API build0 type issues, client generation); parent explicitly reports corresponding static exit0 results. Quiet static logs are not independently presented as encoding process exit status. Read-only api-client diff returned exit0, supporting unchanged public parity. Source/test/static approval stands; actual security-gated integration runtime/cleanup evidence is the remaining closure gate. No test rerun was performed.


## Final independent runtime/evidence closure — recorded 2026-10-24

**APPROVE CV2-03b3a for the orchestrator's final scoped staging review and local commit. No unresolved concrete blocker remains in this extracted vendor stock/CSV/campaign scope.** This appendix accepts the actual2026-10-23 parent-run evidence after resuming the interrupted final review; historical pending statements above are preserved. No reviewer test rerun/DB probe/server/storage operation or repository mutation was performed. Only this report was appended; parent assets/handoff and03b3b WIP were untouched.

Narrowly read the actual `/private/tmp/cv2-03b3a-api-e2e.log`, unique evidence JSON, parent `CV2-03b3a-run-evidence.md`, implementation validation and the API-security peer's actually saved final runtime APPROVED appendix. Parent execution is correctly distinguished from implementation static checks and peer read-only evidence acceptance.

The actual isolated run reports **2 files passed /14 tests passed /11 intentionally skipped**, start21:20:04, duration2.90s. Its command selects vendor-stock-import plus only literal nested campaigns(V17), matching the10 stock/import and4 campaign cases identified in source. The excluded11 plan/team/appeal cases are not missing passes or claimed executed. Ordinary OBJECT stock/restock, SKU/tenant/refusal behavior, staged validation/rebuilt commit/mixed report and existing races, campaign publish/state/admin-review/cancel/repair cases completed with their normal hooks. The existing Vite config and pg deprecation warnings did not fail the run; no unrelated warning/dependency work is required for this closure.

Independently parsed `/private/tmp/cv2-03b3a-api-e2e-evidence-ff9798c1-7762-4e28-98a2-525b96444b51.json` and checked its actual mode0600. It identifies keyif_catalog_e2e/public, Redis6/keyif-catalog, the exact two suites/selection and childExit.code0/signal=null, with preconditionsVerified, dedicatedAdminRemoved and closedGatePreserved all true. This closes the bounded actual isolated OBJECT runtime/admin/gate evidence requirement. It is not an all-table fingerprint/rollback certificate, an absence-of-all-residual-logs claim, forced-crash cleanup proof or zero-storage-bootstrap-effect claim. Parent evidence explicitly retains those limits and normal bucket CORS/bootstrap effects.

Fresh hashes match all latest approved snapshots: three production files, both locales, three focused specs, corrected account e2e, unchanged stock/import e2e and exact wrapper (11 matches). Wrapper remains `b5723c58e9d4e5a12a8764d4f5c38ba54a906e11382955c4c22625b74c140dc1`; account cleanup remains `9c04bcf49d40413db5db77a90871bef78d8a0b9d06d3f5993a430d4a6175e32b`. Thus the safe category-id guard/finally close and predicate-aware all-kind CSV regressions are still the reviewed versions. Fresh read-only git diff --check and api-client diff returned exit0.

Previously accepted38 focused tests,122 full API units, recorded API lint/typecheck exit0, locale JSON/key validation and unchanged OpenAPI/client parity remain valid at this unchanged snapshot. The parent records actual command success; quiet lint/typecheck logs are not misrepresented as independently encoding process exit status. No extra suite replay is justified by new source changes because none occurred.

Final acceptance is only for this03b3a slice. Controlled wrong/missing-kind unit records do not establish persisted SURFACE admission, mutable kind transitions or the later real nullable/association matrix.03a admission remains closed. Deferred admin/asset/model/all-writer boundaries, parent asset manifests/import data, UI/native/live readiness and push/PR/deploy are not included. Stage only agreed03b3a implementation/test/evidence files and retain other WIP separately.
