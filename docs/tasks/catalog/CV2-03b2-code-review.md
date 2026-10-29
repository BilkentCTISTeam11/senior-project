# CV2-03b2 independent Code Reviewer report

Date: 2026-10-23. Worktree `/Users/ulasctmac/projects/keyif-catalog-v2`; implementation diff relative to HEAD `78c0a80`. This is an initial source pass while implementation/tests remain active. Read AGENTS.md, exact03b2 spec/architect closure, umbrella named boundaries, all nine changed API source files, the new object-product helper and current public catalogue test file. Read-only review; no tests, DB/server/storage/backfill action or repository mutation. Only this requested report was written.

## Initial verdict: NEEDS FIX; final tests/evidence pending

One concrete scope correctness finding was sent to the orchestrator and accepted for minimal repair. No other production must-fix identified in this pass. This report does not approve any uninspected e2e setup/runner or claim runtime success. Snapshot hashes below identify this intermediate pass; source/test changes after them require follow-up inspection.

## Finding 1 — P2: own form can retain unsupported members when isBundle is false

`apps/api/src/catalog/vendor-products.controller.ts`, initial `assertFormProduct` near line446 and `shapeBundleMembers` near line458. The preflight validates nested member identities only behind `p.isBundle && members.some(...)`, but the serializer maps every existing bundleMembers row regardless of isBundle. Thus the exact same full old-form response exposes unsupported member identity when the root's bundle flag is false.

Reproduction from controlled repository data (not persisted SURFACE under the closed gate): return a valid, owned, geometric OBJECT root with isBundle=false and bundleMembers=[{memberProduct:{kind:'SURFACE', id, slug, name, images:[]}, offsets...}]. Own detail returns that member. Metadata update with membership retained enters its transaction and can change variants/product before returning that unsupported member; activate/deactivate can change product status. The root kind/ownership checks do not reject this association.

Why it matters: frozen contract4 requires validation of all retained member identities before full-form mutation, and the current own response actually serializes these retained rows. This is distinct from public detail/editorBatch, which do not emit members when the root is not a bundle.

Minimal fix: remove the isBundle condition from the own full-form members.some identity guard. Keep owned/gallery/removal identity-only, preserve the minimal member select/payload (no dimensions), and preserve prospective repair: update already uses an empty candidate member set when an explicit valid replacement or actual turning-off clears the old association.

Meaningful regression: test this non-bundle retained unsupported association through real detail/update/activate/deactivate. Expect existing NOT_FOUND and no product/variant/member mutation (allowed cross-tenant audit is separately preserved). Retain replacement/turning-off repair cases. This is a defensive controlled fixture test, not a change to current DB admission.

## Reviewed behavior that matches the approved scope

- Explicit helper identity requires kind===OBJECT; missing kind is never defaulted. Geometry narrowing checks only required number fields/string anchor, with no new finite/positive/placement business policy or fabricated0/1 dimensions. Minimal metadata/member-summary boundaries need no anchor/dimensions.
- Shared raw public ids/count/facet condition is OBJECT-specific. Related/vendor/new-arrival candidates apply identity before their existing take/limit. Visibility/status/takedown predicates otherwise remain as before; no unrelated fix was requested.
- EDITORS_PICK nested campaign selection filters OBJECT, and the returned identity is also checked before dedup/slice24. Campaign ranking/order/visibility and BY_ROOM/config behavior are preserved. Configured picks retain order through shared publicCards/cardsByIds. Home source evolved during this pass to defensively inspect identity in publicCards/new-arrival selections; reviewed this added predicate too.
- editorBatch excludes unsupported/malformed root or entire malformed bundle through every-member validation; it never truncates member/offset associations. The query retains inactive/deleted OBJECTs and all validated historical asset versions. toEditorProduct has the same explicit structural boundary.
- Public detail checks root geometry and every emitted member identity/dimensions before querying other cards or starting fire-and-forget view/interaction writes. The minimal public member response does not require anchorType it never selects/serializes.
- Own list/count/status groups use consistent OBJECT identity; metadata list does not impose geometry. Common owned fetch is unscoped by kind, calls real TenantService first (so cross-tenant audit/404 survives), then rejects own unsupported kind. Entitlements, slug/SKU uniqueness, leaf-category/dependency behavior remain all-commercial.
- Own create/update/activate/deactivate preflight is positioned before committing writes. Prospective update filters undefined fields (matching Prisma), validates retained identities when applicable, and separately validates a supplied replacement's own undeleted OBJECT ids before clearing/replacing members. New member mismatch keeps BUNDLE_MEMBER_UNKNOWN; foreign-kind distinction is not exposed. Finding1 is the missing non-bundle branch, not a call to validate the old association before repair.
- DesignsService filters explicit OBJECT and required geometry before both engine ProductDims and furniture priced maps. It retains its original undeleted/unavailable-history policy. Unknown ids therefore reach the existing scene-engine UNKNOWN_PRODUCT BLOCK; dry-run check returns its existing response, while save checks validation before transaction/scene/version/event/place-count writes. No material-cost or engine ProductKind change.
- Direct inquiry/livePublicProduct interaction eligibility uses OBJECT without rewriting recipient-only attachments or review business rules. Exact favorite removal stays kind-agnostic cleanup.

## Current test source and remaining gate

Read current `catalog/object-boundaries.spec.ts`: controlled records call real helper/service/controller methods for card omission, whole-bundle omission (wrong/missing kind and nullable dimensions/anchor), historical hydration/asset versions, valid offsets, detail no-view-write rejection and minimal public summary, category counts/canonical empty category, empty map vendor, campaign early unsupported ids before24, curated ordering, favorites no-upsert/exact removal. These are meaningful observable cases; the SQL shared-predicate assertion is supplemental. Tests are being written; no test pass or final coverage claim is made here.

Before final verdict: inspect own-form/non-bundle finding repair and resulting tests; inspect scene UNKNOWN_PRODUCT check/save no-write and ordinary unavailable OBJECT behavior, direct inquiry/review no-write tests, identity/tenant-order/metadata exceptions and prospective repair regressions. Runtime e2e setup and scoped validation remain a separate orchestrator-reviewed gate. All wrong-kind examples are controlled repository fixtures; actual SURFACE persistence and broader ancillary03b3 paths stay out of scope. No broad suites requested.

## Initial reviewed snapshot (not final stability)
- `apps/api/src/catalog/categories.controller.ts` — SHA-256 `7f6cd19157ef05d23a94b7e6d92bdeaa91eeaffb405e9f7f31fd8fc4cd1a9584`.
- `apps/api/src/catalog/favorites.service.ts` — SHA-256 `05423890abdb65c6294e4733f59939b3a33b00c5fb2b15826a9c26b5abce4ed8`.
- `apps/api/src/catalog/home.service.ts` — SHA-256 `ca247da590121d12549abfbe96040a178a614864f503d80788eb66e017819301`.
- `apps/api/src/catalog/products.service.ts` — SHA-256 `3309f0e199f8e66e879611eabea2abefcdfd48ac5918cca8a02dea48cd8997ec`.
- `apps/api/src/catalog/vendor-products.controller.ts` — SHA-256 `dc0b95f593334fe47cedd2d7e2b884b026c5fb657dadf75f6b913d39bb10bd5f`.
- `apps/api/src/catalog/vendors-public.controller.ts` — SHA-256 `217cc9d4698b29722dd44bcea85e3520c4d340e27fedecead042916f5312bc51`.
- `apps/api/src/messaging/messaging.service.ts` — SHA-256 `98223e2a245e554678d5026f7029f11ee9d00f7bea07b2f84063d55d0cdc5893`.
- `apps/api/src/reviews/reviews.service.ts` — SHA-256 `cae9edf61bbb2ed921ecba2db8b2b527569bd9812980b0c186c58534f75d3a95`.
- `apps/api/src/rooms/designs.service.ts` — SHA-256 `a826ff07a628ed77b39abd1ac77ca21bb04b6bb5848b78d16c2d990821eb4260`.
- `apps/api/src/catalog/object-product.ts` — SHA-256 `38693b16c978ae47d98d7075b939a71ec74dae56211f4a343fd111aa0053da86`.
- `apps/api/src/catalog/object-boundaries.spec.ts` — SHA-256 `633330acc984589f183223a60a6c7b6751e41deb5052a71d0f22cd49b42c6c7d`.


## Source/test follow-up verdict — R1 resolved, scoped runtime evidence pending

**APPROVE current production source and focused test design. No remaining source/test correctness blocker identified.** Final implementation closure is conditional on the executing implementation resolving the reported test-only isBundle inferred return-type error and obtaining its scoped typecheck/lint/integration/parity evidence. This source verdict does not authorise an unseen DB-writing runner or infer that e2e/parity checks passed. No tests/DB/probes were run by this reviewer.

R1 is fixed in the actual current `assertFormProduct`: member identity validation now runs unconditionally for every member that the own-form serializer emits. The identity-only owned/gallery/removal path is unchanged. The initial finding/reproduction above remains as history. Comparing current production hashes against the initial snapshot found only the expected vendor controller repair; all other production/helper files match. No worker/03b3 source was inspected or altered during this follow-up.

Read all four focused test files in full and inspected `/tmp/cv2-03b2-focused-unit.log`: implementation-run Vitest summary is **4 files /56 tests passed**, start15:54:47, duration718ms. This is existing execution evidence, not a reviewer rerun. Fresh read-only `git diff --check` returned exit0.

The test design closes the meaningful source gates:

- Public19 cases retain observable card/detail omissions, whole malformed-bundle rejection without truncating independent valid roots, inactive/deleted OBJECT history and every validated asset version, valid offsets, pre-counter detail refusal, minimal summary, canonical category/map exceptions and campaign pre24 filtering. Controlled repository negatives deliberately bypass DB query predicates to test the second boundary.
- Own26 cases call real controller methods plus real TenantService. Eight true/false bundle cases reject unsupported retained members through detail/update/activate/deactivate before transaction, product/variant/member mutation and activation entitlement action. Both bundle states can be repaired by explicit valid replacement, and an actual turning-off clears old members. Root prospective geometry repair preserves undefined-field semantics in its repository mock. Wrong/missing root kind, foreign unsupported audit order, minimal member summary without geometry, wrong/foreign incoming members, retained metadata list/quota/SKU/slug exceptions and ordinary create are covered. Removal/reorder remain allowed for identity-valid malformed-form state, as required.
- Scene5 cases invoke real catalogFor/check/save and real scene-engine validation/cost summarization. Controlled unsupported/missing kind and nullable dimensions/anchor produce empty dims/priced maps, existing UNKNOWN_PRODUCT BLOCK and zero-priced lines. Check retains its response; save returns PLACEMENT_BLOCKED with no transaction/design/version/place-event/count mutation. Ordinary unavailable undeleted OBJECT retains geometry/pricing and successful versioned save behavior.
- Interaction6 cases call real ReviewsService/MessagingService handlers. Unsupported/missing kind rejects reviews/questions/direct inquiries before eligibility, mutations, attachment/vender lookup or mail; ordinary OBJECT metadata question need not have geometry, and an ordinary inquiry keeps recipient-only design summary and notification behavior. Actual persistence and all review-success paths remain the pending existing OBJECT integration coverage, not a new policy claim.

The known typecheck failure is a test-only access to inferred result.isBundle, not a production contract change. A narrow test assertion/cast fix is acceptable, but record its resulting hash and passing typecheck/focused rerun before final evidence closure. Current reviewed test hash below predates that potential fix. All SURFACE/nullable examples remain synthetic repository records; the03a CHECK stays closed and no persisted surface admission/global association invariant is certified.

### Follow-up reviewed source/test snapshot
- `apps/api/src/catalog/categories.controller.ts` — SHA-256 `7f6cd19157ef05d23a94b7e6d92bdeaa91eeaffb405e9f7f31fd8fc4cd1a9584`.
- `apps/api/src/catalog/favorites.service.ts` — SHA-256 `05423890abdb65c6294e4733f59939b3a33b00c5fb2b15826a9c26b5abce4ed8`.
- `apps/api/src/catalog/home.service.ts` — SHA-256 `ca247da590121d12549abfbe96040a178a614864f503d80788eb66e017819301`.
- `apps/api/src/catalog/products.service.ts` — SHA-256 `3309f0e199f8e66e879611eabea2abefcdfd48ac5918cca8a02dea48cd8997ec`.
- `apps/api/src/catalog/vendor-products.controller.ts` — SHA-256 `22bee39179b1cf0f36eff8924d118760698c2a85e6e4e7e5894549ad72e6b82f`.
- `apps/api/src/catalog/vendors-public.controller.ts` — SHA-256 `217cc9d4698b29722dd44bcea85e3520c4d340e27fedecead042916f5312bc51`.
- `apps/api/src/messaging/messaging.service.ts` — SHA-256 `98223e2a245e554678d5026f7029f11ee9d00f7bea07b2f84063d55d0cdc5893`.
- `apps/api/src/reviews/reviews.service.ts` — SHA-256 `cae9edf61bbb2ed921ecba2db8b2b527569bd9812980b0c186c58534f75d3a95`.
- `apps/api/src/rooms/designs.service.ts` — SHA-256 `a826ff07a628ed77b39abd1ac77ca21bb04b6bb5848b78d16c2d990821eb4260`.
- `apps/api/src/catalog/object-product.ts` — SHA-256 `38693b16c978ae47d98d7075b939a71ec74dae56211f4a343fd111aa0053da86`.
- `apps/api/src/catalog/object-boundaries.spec.ts` — SHA-256 `633330acc984589f183223a60a6c7b6751e41deb5052a71d0f22cd49b42c6c7d`.
- `apps/api/src/catalog/vendor-object-boundaries.spec.ts` — SHA-256 `8a099f892dddafb62c8b4693b0c33c312c1040546c53597199b0c436176b9b61`.
- `apps/api/src/rooms/object-scene-boundaries.spec.ts` — SHA-256 `f56a504115fecd648548e66bc9a27927d49cd877394cb89e9a033c1fc8c3ad68`.
- `apps/api/src/messaging/object-interactions.spec.ts` — SHA-256 `f9eecab5756cd62fd504281810ee9af3de5db964736abe676db88b17553bb952`.


## Static/parity follow-up after quota resume — 2026-10-23

**Source/test approval stands; the known test-only typecheck gate is resolved. Final runtime/e2e acceptance remains pending.** Independently inspected the narrow assertion replacement at vendor-object-boundaries.spec.ts:111: `expect(result).toMatchObject({ isBundle: false })` preserves the same observed behavior without requiring an inferred isBundle property on the result type. The next assertion still checks an empty member list and exact delete/no-create behavior. This does not weaken the repair/no-write contract or change production code.

Compared all14 reviewed source/test snapshot hashes again. All ten production/helper files and the other three focused test files still match; only the expected vendor test changed. Its current SHA256 is `6670d323f3de541869bf316fc71cbc9890695ce5e4df8e204d68500898086e25`.

Read the actual implementation-run artifacts:

- `/tmp/cv2-03b2-unit-final.log`: **11 test files /84 tests passed**, start20:56:30, duration842ms. This includes the four56-case focused files under ordinary API unit discovery; it is not a reviewer rerun. The Vite config-loader future-version warning is present, with no reported test failure.
- `/tmp/cv2-03b2-typecheck-final.log`: no-emit TypeScript invocation without errors; `/tmp/cv2-03b2-lint-final.log` is quiet. The parent reports both actual executions returned exit0. These logs are consistent with that execution report but do not independently encode the exit status themselves.
- `/tmp/cv2-03b2-openapi-client-parity.log`: api-client `check` invokes API openapi:export (Nest build), generation and `git diff --exit-code -- .`; TSC found0 issues, SWC compiled205 files and openapi-typescript regenerated schema.d.ts. Read the package script and independently ran only a read-only git diff over packages/api-client and apps/api/openapi.json: no changes, exit0. This supports unchanged public OpenAPI/client parity; no generated-contract exception was introduced.

Read-only `git diff --check` again returned exit0. No tests, DB, e2e runner, server or storage action was performed by this reviewer. The parent-owned exact API runner has not been run/approved by this source pass; the API-security peer is inspecting its isolation. A small actual OBJECT bundle API integration case is still being added. Its source and actual scoped API outcomes/cleanup remain required before final evidence closure. The historical interrupted-state note in the repository review-fixes document predates this narrow static recovery; this appendix records the new actual evidence without rewriting that history.


## New actual OBJECT bundle API test — pre-execution source review

**APPROVE `apps/api/test/catalog-bundle.e2e.ts` for the orchestrator-controlled isolated API integration run. No test/cleanup must-fix found.** Reviewed the full three-case file, its actual app/auth helpers, existing e2e Vitest config/global setup, corresponding public routes and relevant delete relations. Also read the parent wrapper for context; its full isolation approval remains the API-security peer/orchestrator's separate execution gate. No e2e/test/DB/server/storage action was run by this reviewer.

The suite creates a unique vendor via the existing registration API, approves it with the dedicated global-setup e2e admin, and creates one run-unique leaf category, two ordinary OBJECT members and one bundle via real vendor APIs. A single image row is DB metadata only; it neither uploads/accepts a model nor calls gallery upload/storage/queue/worker processing. Activation's existing image-count requirement is satisfied without an external file. There is no seeded production id, type-admission change or reset/migration.

The three ordered cases meaningfully exercise ordinary behavior: unchanged minimal own member summaries and actual stored OBJECT kinds; activation/public geometric detail/editorBatch preserving the whole member set and offsets, with unavailable DRAFT member history retained; metadata/status changes retaining membership and explicit replacement/turning-off clearing it, including exact DB member counts and batch shape after clear. The tests do not claim real persisted unsupported-kind/nullable coverage; those remain controlled unit fixtures under the closed03a gate. The real scene/inquiry behavior stays in the existing scoped integration suites.

Cleanup discovers partial-created product rows only through the unique fixture vendor email, deletes child membership then only that vendor's discovered product ids, deletes the category by its UUID plus unique slug, and deletes the unique fixture user. Product/gallery and vendor/user-owned rows have appropriate cascades; removal counts are asserted and t.close runs in finally. Public detail is anonymous, so the new suite does not intentionally create persistent VIEW interaction events; its view-count mutation targets only the fixture product. Approval audit rows use the dedicated global-setup admin and are handled by the existing exact-actor global teardown, not a broad new audit cleanup. There is no cross-tenant access attempt in this suite.

Normal hook cleanup is bounded and safe; it is not a proof of successful cleanup or forced-crash recovery before execution. Record actual run results and cleanup/gate evidence before final closure. Existing helper createTestApp boots a real app/ephemeral listener, so this file must be invoked only under the reviewed wrapper environment, not with uncontrolled default credentials.

Reviewed test SHA256: `5e2b499dd9535b1d43e1d068144f010b907afe5b84f587b043d937d85a45824d`.
Context wrapper SHA256 when read: `ec75ba9c7d103028182be81d8a250f253299c90833149ab640cde5b6ec259442`.
Read-only git diff --check returned exit0. Runtime API outcomes, cleanup and final scope/source stability remain pending.


## First actual API attempt failed before cases; narrow test-environment fix reviewed

Read `/private/tmp/cv2-03b2-api-e2e.log` and the actual mode0600 evidence artifact `cv2-03b2-api-e2e-evidence-2b19d7de-9904-46ce-9505-27ae44362702.json`. This attempt is **not a runtime pass**: all5 selected suites failed setup/import, all34 cases were skipped, childExit.code=1/signal=null. The primary error is LOG_LEVEL=silent rejected by the existing env enum (allowed fatal/error/warn/info/debug/trace); pre-existing afterAll t.close-on-undefined errors are secondary setup-failure noise, not additional API case results.

The artifact identifies keyif_catalog_e2e/public, Redis6/keyif-catalog, the five exact selected suites and preconditionsVerified=true. It records dedicatedAdminRemoved=true and closedGatePreserved=true after the failed child. This supports cleanup of the dedicated setup admin and retained closed admission gate for the failed attempt. It does not certify complete suite fixture cleanup or application behavior: the application test bodies did not run.

Reviewed the exact helper diff: only `process.env.LOG_LEVEL = 'silent'` becomes `'error'` in `apps/api/test/helpers/app.ts`. It aligns test configuration with the existing production schema without changing that schema/logger or any product source. The wrapper has the same narrow assignment before child import, so it addresses import-time configuration too. No other test isolation setting changes are needed by this fix. Source approval stands; a new reviewed retry remains necessary, and static checks after this helper edit must be recorded by the implementation.

Current helper SHA256: `9f6f61bcf911923440c6ddf1c079d05ae169826ee62c90f4222a89d1a509ac37`. Context wrapper SHA256 after only logger assignment: `9fb5cadb672434d6a5d4bd42b8c79b2dfa47283d216555375d981e7ae1670a1f`. A read-only git diff --check returned exit0. No tests/DB/runner/source edits were performed by this reviewer.

Subsequently read `/private/tmp/cv2-03b2-helper-loglevel-typecheck.log` (no-emit tsc invocation, no errors) and `cv2-03b2-helper-loglevel-lint.log` (quiet). These are the implementation's post-helper-edit static artifacts; quiet logs alone do not encode exit status. No source concern blocks the separately authorised retry.


## Final independent evidence closure — 2026-10-23

**APPROVE CV2-03b2 for the orchestrator's final scoped diff/staging review and local commit. No remaining blocker was identified in this extracted API boundary scope.** R1 is resolved and tested; required source/unit/static/parity and bounded actual OBJECT API evidence gates are satisfied. This verdict is read-only acceptance of parent/implementation execution artifacts, not a peer test rerun or DB inspection. Earlier pending/failure statements remain accurate history and are superseded only by the explicit results below.

Recomputed hashes for all14 approved production/helper/focused-test files, the separate shared app test helper, bundle e2e test and corrected wrapper (17 checks): all match the last approved snapshots, including the narrow toMatchObject assertion and LOG_LEVEL=error correction. No new production drift. Read-only git diff --check and api-client diff both returned exit0. No repository/test/DB/service/storage mutation was performed by this reviewer; this report was the only write. Other WIP remains untouched.

Read the actual separate retry log `/private/tmp/cv2-03b2-api-e2e-retry.log`: **5 files /34 tests passed**, start21:08:25, duration6.47s. Exact suites are catalogue, catalogue-bundle, rooms, tenancy and messaging. The corrected wrapper evidence `cv2-03b2-api-e2e-evidence-5893c777-5c4c-40dd-ad28-64aa6e844234.json` independently parses as childExit.code0/signal=null, keyif_catalog_e2e/public, Redis6/keyif-catalog, preconditionsVerified=true, dedicatedAdminRemoved=true and closedGatePreserved=true. Independently verified its actual mode0600. Thus the scoped actual OBJECT behavior, including the three new bundle API cases and their afterAll assertions, passed in the reviewed isolated execution.

Rechecked the unchanged bundle teardown's exact-vendor product discovery, child/product/category/user deletes and product/category/user absence assertions. A hook assertion failure would fail this run, so the successful suite supports its specific owned fixture cleanup. The wrapper supports dedicated-admin removal and closed-gate preservation. It does **not** compute all-table baseline fingerprints or certify complete rollback of the four legacy suites' residual e2e account/room/inquiry rows/JPEGs. The validation document explicitly records those limits and real storage app-bootstrap/CORS effects. No blanket no-write/full-preservation claim is made.

Retained failed-first artifact `2b19d7de-9904-46ce-9505-27ae44362702` separately: mode0600, childExit1, same isolated target, setup admin removed/gate preserved; its5 failed setup imports and34 skipped tests remain a failed attempt. The retry does not rewrite that history or turn the first failure into a pass. The environment correction changed only shared test-helper/wrapper LOG_LEVEL to existing error; no production enum/logger change.

Prior static evidence was reread/confirmed: `/tmp/cv2-03b2-unit-final.log`11files/84passed (including focused56); api-client parity log0 Nest type issues/205compiled files/schema generation and unchanged client diff; scoped lint and typecheck, plus post-helper lint/typecheck exit0 recorded in the validation/parent execution record. Quiet lint/typecheck logs are not independently treated as exit-code encodings. Their executing-agent attribution is explicit. Unit/parity evidence predates the test-helper-only logger correction; that narrow edit has its own scoped static results and successful actual API execution, so an unrelated replay is unnecessary.

Read current validation and review-fixes appendices. Their chronology/attribution/limits match the actual logs and artifacts; older NOT EXECUTED handoff sections are historical and followed by actual execution sections. Current Vite future-loader and pg concurrent-query deprecation warnings are visible but did not fail this bounded run; no scope/dependency change is requested for them here.

Acceptance remains limited to explicit OBJECT legacy catalogue/own-bundle/scene/interaction boundaries and preserved existing contracts. No persisted SURFACE/nullable-draft admission, cross-writer admin locking, deferred03b3 lifecycle, worker algorithm, full UI/native/live validation or push/PR/deploy is included.03a admission stays closed. Final commit should stage only the agreed03b2 implementation/tests/evidence, retaining parent-owned03b3a preparation separately.
