# CV2-03b2 independent API/security source review

Date: 2026-10-23. Reviewer: successor Codex Application Security Engineer.
Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`, diff against HEAD `78c0a80`.
Read: the exact CV2-03b2 spec, architect closure and relevant legacy-path inventory; the nine changed API source files, new `catalog/object-product.ts`, existing DTO/TenantService/scene engine behavior, and the current controlled catalogue/vendor unit-test source.

**Current verdict: source direction APPROVED after the retained-member fix below; final implementation/evidence acceptance remains pending stable tests and the reviewed integration runner.** No additional blocking source/security issue was identified in the current inspected application code. This does not claim executed tests or persisted Surface behavior.

This was source/file inspection only. No DB query, test, server/process/storage operation or app/spec edit was performed. This report is the only write. Other WIP, including the parent's 03b3a documents, was left intact.

## Finding R1 — P2, fixed in the current source; test execution pending

The first inspected `VendorProductsController.assertFormProduct` guarded retained member identity only when `p.isBundle` was true, while `shapeBundleMembers` serializes retained association summaries regardless of that flag. An OBJECT with isBundle=false and a retained unsupported association could therefore expose the unsupported member through the old form response; metadata/variant/status writes could proceed instead of rejecting the prospective response. The separate Code Reviewer found the same condition and the orchestrator sent the minimal correction to %46.

The current helper now rejects any emitted retained member whose identity is not explicit OBJECT, independently of isBundle. `vendor-object-boundaries.spec.ts` contains detail/update/activate/deactivate no-write cases for both flag values, valid replacement repair, and true→false bundle clearing. Source inspection confirms those tests exercise real controller methods and assert no transaction/product/variant/member/entitlement writes on rejection. They have not been executed by this reviewer.

The fix preserves prospective-state semantics: update validates the post-update candidate; valid explicit membership replacement or turning an existing bundle off can clear a malformed old association. It does not blindly validate old members when the existing sync logic replaces them. No new empty-array/flag-clearing business rule is introduced.

## Security/contract boundaries reviewed

### Identity, geometry and public responses

`object-product.ts` accepts only kind===OBJECT; missing kind has no default. Structural geometry checks require the numeric fields/anchor needed by that boundary without invented dimensions, positive/finite policy or reusing/renaming the scene engine's separate kind concept. Minimal own member summaries require identity only; public detail member summaries require only their projected dimensions; full editor roots/members require the richer geometry.

Public list ids/count/facets share the OBJECT SQL condition. Cards/detail/related candidates, canonical-tree product counts, vendor/profile/map counts and home selections add the same domain eligibility without changing existing approval/status/takedown policy. EDITORS_PICK filters nested campaign member identities before dedup/slice24; configured ids retain order through shared object-only hydration. NEW_ARRIVALS filters before take. A map query without category does not acquire a products.some restriction, preserving approved vendors with no products.

`editorBatch` preserves unavailable/deleted OBJECT history and all validated asset versions. Unsupported roots are omitted; an unsupported/malformed member removes its whole bundle rather than truncating membership/offsets. Other valid independent requested roots remain. Public detail checks root and projected member eligibility before viewCount/interaction writes, returning the existing NOT_FOUND for a rejected response.

### Tenant ordering and mutation side effects

The common own lookup still fetches by id/deletedAt without a kind predicate, then calls the real TenantService.assertOwned/audit/404, then rejects an own unsupported kind. A foreign unsupported row therefore still produces the expected cross-tenant audit and generic ownership 404; it is not silently prefiltered to suppress the audit. Root ownership/gallery/reorder/exact removal stay identity-only and acquire no new geometry restriction.

Full old-form GET/mutations validate the required root shape and emitted member identities. Create uses the known default OBJECT identity and normal required DTO geometry. Update preflights the prospective root, ignoring undefined fields consistently with Prisma and using the retained or replacement member set as appropriate, before its transaction/variant/member/product writes. Activation/deactivation preflight precedes status mutation, including an already-active return. Incoming foreign/wrong-kind members retain BUNDLE_MEMBER_UNKNOWN rather than revealing type-specific ownership information. Existing nested/self/duplicate bundle rules remain.

Slug/SKU uniqueness remains all-commercial-kind metadata: these checks must not be filtered to OBJECT. The existing all-kind quota/entitlement aggregates and canonical category dependency/delete policy were not mechanically narrowed. Exact favorite removal remains user/product-scoped cleanup, while ids/list/add are object-specific.

### Direct interactions and furniture scenes

Direct product inquiry and live product review/question eligibility check explicit OBJECT under the existing visibility rules before thread/message/review/interaction writes. Vendor-only contact and unrelated recipient-only attachment filtering are unchanged. This is the named livePublicProduct boundary, not an unrelated rewrite of existing public review-list or commercial aggregate semantics.

DesignsService.catalogFor excludes unsupported rows from both ProductDims and furniture-priced maps before geometricSize/engine use; no fabricated geometric fallback is added. The existing engine treats a missing catalogue entry as BLOCK UNKNOWN_PRODUCT. Dry-run check retains its existing validation response, while save rejects before design/scene/version/placement-event/placeCount writes. This introduces no material reference, m² cost or new check-route HTTP400 contract.

## Test/source status and required closure

Current controlled tests call real service/controller behavior with repository fixtures, including wrong/missing kind, whole malformed bundles, preserved unavailable history, public-detail zero counters, campaign pre-limit filtering, metadata count/map exceptions, favorites cleanup, actual TenantService audit ordering, prospective no-write rejection and explicit association repairs. These fixtures do not prove real persisted Surface rows: 03a admission stays closed and must never be disabled to construct a fixture.

The direct inquiry/review and scene-check/save negative matrix, complete scoped unit results, relevant actual OBJECT API integration cases, strict runner environment/setup review and public OpenAPI/client parity still require final stable-source/evidence inspection. No test pass, database run, cleanup or final implementation approval is inferred from source tests or %46's future report. No broad browser/mobile/full-workspace suite is requested solely for this API slice.

Ancillary stock/CSV/admin/model lifecycle, worker changes, nullable fields/Surface admission, material rendering/pricing and 03b3a implementation remain outside this review. No new paid endpoint/dependency, live deployment or cross-worktree operation is certified.

## Reviewed source snapshot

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

## Controlled-handler test/source follow-up

The orchestrator then supplied the stable four focused specs and `/tmp/cv2-03b2-focused-unit.log`. I inspected their complete source and that log without executing a test or database action.

The log shows **4 files / 56 tests passed** at 15:54:47 (718 ms): catalogue/object boundaries, vendor-object boundaries, rooms/object-scene boundaries and messaging/object-interactions. These tests call the actual service/controller handlers with controlled repositories; they are not merely predicate-string snapshots. The R1 member check is unconditional in the current production helper and its cases cover both isBundle flag values.

Additional meaningful security evidence in the new source:

- Real TenantService checks a foreign unsupported root and writes the expected ownership audit before the generic404; own unsupported roots reject without product/variant/member/storage writes.
- Full-response detail/update/activate/deactivate reject retained unsupported members before a transaction or mutation for both flags. Explicit valid replacement can repair either case, and true bundle→off clears its association. Root repair uses prospective values while undefined fields do not erase old values. Identity-only removal/reorder and minimal member summaries preserve the metadata exceptions.
- Real DesignsService plus the existing scene engine produces BLOCK UNKNOWN_PRODUCT for unsupported/missing-kind/null-geometry fixtures, keeps dry-run check as a validation response, and refuses save before design/version/placement-event/product-counter writes. An undeleted unavailable OBJECT retains its geometry/price and normal save result.
- Reviews/questions reject unsupported/missing identity before engagement lookup/event/create/counter writes. Direct inquiry rejects before vendor lookup, attachment, transaction or notification. An ordinary OBJECT inquiry's snapshot retains only the recipient vendor's line/subtotal while reporting another-vendor count; metadata interactions do not acquire geometry checks.
- Catalogue/public tests observe whole-bundle omission, retained inactive/deleted history/all asset versions, rejected-detail zero counters, valid minimal detail/member projection, pre-limit campaign filtering, canonical empty categories, unfiltered-map empty vendors and exact kind-agnostic favorite cleanup.

**Source and controlled-handler-test verdict: APPROVED; no new blocker found.** This does not close the remaining scoped static/typecheck, actual OBJECT API integration runner/execution or public OpenAPI/client parity gates. The orchestrator reports a test-result TypeScript inference adjustment in progress; it must pass its normal static gate and not alter production semantics. The runner source will be reviewed separately before any write. These controlled wrong-kind records remain unit fixtures, not proof of persisted Surface behavior while admission is closed.

Review activity remained source/log inspection only. No DB/test/server/storage execution or repository mutation was performed by this follow-up.

## Static evidence and exact integration-runner source gate (before execution)

The orchestrator supplied final scoped static logs and the exact temporary runner, then the new ordinary OBJECT bundle integration source. I inspected the final unit/typecheck/lint/parity log files, the runner, API package script, e2e Vitest configuration, global setup, both app/admin helpers and all five named suites' writes/cleanup. No DB query, test process, server or storage operation was executed by this reviewer. The new runner has not yet been executed; the verdict below is a source/safety gate only.

### Static evidence and unchanged application snapshot

`/tmp/cv2-03b2-unit-final.log` shows **11 files / 84 tests passed**, starting at 20:56:30, duration842ms. `/tmp/cv2-03b2-typecheck-final.log` contains the expected `tsc --noEmit -p tsconfig.json` command without diagnostics; the lint log is empty. The orchestrator separately recorded exit0 for those commands, so the empty log is not being treated as proof of a process exit by itself. `/tmp/cv2-03b2-openapi-client-parity.log` records API export/build with0 type issues,205 compiled files and client generation; the orchestrator recorded successful `git diff --exit-code -- .` parity. These are inspected supplied results, not reviewer-executed checks. They do not substitute for execution of the subsequently added bundle e2e file.

All nine production files and the shared helper still match the source hashes recorded above. The vendor controlled-handler spec now has SHA-256 `6670d323f3de541869bf316fc71cbc9890695ce5e4df8e204d68500898086e25`: the reported assertion adjustment uses `toMatchObject({isBundle:false})` while retaining the empty-member/deletion assertions; it does not change production behavior or weaken R1's rejection matrix. The two later focused specs are `rooms/object-scene-boundaries.spec.ts` SHA-256 `f56a504115fecd648548e66bc9a27927d49cd877394cb89e9a033c1fc8c3ad68` and `messaging/object-interactions.spec.ts` SHA-256 `f9eecab5756cd62fd504281810ee9af3de5db964736abe676db88b17553bb952`.

### Runner binding and execution boundary

`/private/tmp/cv2-03b2-api-e2e.cjs` requires the explicit `CV2_API_E2E_REVIEWED=1` gate before connecting. It reads existing private env configuration without printing it, accepts only a localhost/loopback PostgreSQL URL, forces its pathname to `keyif_catalog_e2e`, and clears query/hash parameters. It requires local HTTP storage, forces Redis database6 and bucket `keyif-catalog`, sets test/noop-mail/silent logging, and binds its child process to API3101/web5274 public origins. It retains existing CORS origins and explicitly includes both localhost5273 and5274; no env file or running dev service is edited.

Before spawning any test process it checks the actual database and current schema are exactly `keyif_catalog_e2e/public`, the validated `products_kind_admission` definition is exactly the closed OBJECT CHECK, and there are zero non-OBJECT product rows. It also rejects any pre-existing dedicated `e2e-admin@test.local` account, rather than allowing the existing global-setup upsert to overwrite an account. The fixed root and fixed argument array invoke only `catalog.e2e.ts`, `catalog-bundle.e2e.ts`, `rooms.e2e.ts`, `tenancy.e2e.ts` and `messaging.e2e.ts` through the existing API `test:e2e` script; no shell interpolation, migration, reset or seed command is present.

The same database/schema/admission/row checks run after child completion. Child exit code or signal propagates failure, and the dedicated admin must have been removed. The wrapper creates a unique0600/wx evidence JSON containing target labels, suite list, precondition/postcondition flags and child exit status; it never includes the connection URL or credentials. URL parse failures are generic. Wrapper errors request inspection before retry rather than silently retrying a partial run. This artifact is a gate/admin lifecycle record, not a whole-database fingerprint or total rollback guarantee.

The configuration disables file parallelism. The existing helper boots the real Nest AppModule and listens on an ephemeral `127.0.0.1` port0 for each suite; it does not take over the existing dev3100/web5273 listeners or actually reserve3101. The parent remains responsible for the separately authorized execution and operational lifecycle.

### Actual write/cleanup scope of the five suites

The existing global setup creates a dedicated privileged test account/admin membership. Its teardown uses a transaction and transaction-local audit maintenance switch to remove only audit rows whose actor is that dedicated account, then deletes only that account. It does not clear the audit table or affect seed/unrelated admins. The wrapper's absent-account precondition is essential and present. Runtime startup failure or an interrupted teardown can still leave that dedicated account; the wrapper records/checks cleanup and fails instead of claiming success.

- `catalog.e2e.ts` creates unique fixture vendor/customer accounts, a unique category tree and one-listing plan, ordinary products/variants and genuine generated JPEG uploads. Cleanup is limited to its tracked account emails, their products, exact unique category slugs and exact plan code; temporary sibling/category and legacy-parent product fixtures have exact finally cleanup. JPEG objects written to the local `keyif-catalog` bucket are not removed by Prisma row cascades, so storage is not unchanged.
- `catalog-bundle.e2e.ts` creates one unique vendor, one UUID/unique-slug leaf, two ordinary API-created members and one ordinary API-created bundle. It verifies all3 stored kinds are OBJECT; tests own minimal member summaries, activation/public detail/editor batch with complete offsets, metadata/status retention and explicit replacement/turn-off clearing. Its gallery row is metadata pointing at `example.invalid`, with no upload, remote fetch, model worker or accepted asset. Cleanup discovers only products under the unique fixture vendor, explicitly removes their bundle children before exact id+vendor product deletion, then exact category id+slug and vendor email; it asserts absence and closes the app in finally. Partial setup remains scoped to that vendor. It does not fabricate a persisted wrong-kind row.
- `rooms.e2e.ts` registers unique users, copies templates/creates and edits their rooms/designs, and saves real OBJECT placements using the existing seeded catalogue. It may increment placement interactions/counters on those E2E catalogue products. Its afterAll only closes its own app; accounts/rooms/designs/interactions persist. It does not mutate room templates, seed products' identity/geometry or any other database.
- `tenancy.e2e.ts` registers unique vendors/end user, approves/rejects only those vendors, edits their own locations, creates then deletes a fixture branch location, and deliberately generates tenant-denial audit records against its fixture locations. Its afterAll closes the app without deleting all fixture accounts/locations/tenant logs. Admin actor audit removal is handled only by the dedicated global teardown.
- `messaging.e2e.ts` creates unique vendor/customer/staff accounts, a unique category, ordinary products and test users' rooms/designs, threads/messages/snapshots/reports and interaction records. Suspension/reinstatement and direct thread/design updates target only fixture ids. Recipient snapshot assertions check no other vendor/product identifiers survive in persisted summaries; vendor-only inquiries remain covered. The staff membership and staff user have exact successful-case removal; overall afterAll closes the app without deleting the suite's remaining fixture graph. No file upload, paid endpoint, arbitrary delete/reset or shared storage cleanup appears in this suite.

These normal integration fixtures/residuals are explicitly accepted by the parent and are confined to the dedicated E2E DB and catalogue bucket. This runner must not be described as restoring every row/counter/object, as read-only, or as providing database-wide data-preservation evidence. A failure may leave additional partial fixtures; inspect the named log/artifact and exact fixtures before any retry.

### Runner snapshot and verdict

- Runner — SHA-256 `ec75ba9c7d103028182be81d8a250f253299c90833149ab640cde5b6ec259442`.
- `apps/api/vitest.e2e.config.ts` — `9dedfe8ff1953766d917d26a7f795645d87441a04d3f527af00700068d31971c`.
- `apps/api/test/global-setup.ts` — `59edf32697826fcab69106208a082953da5a5a6c18b7b01c5fa9c26c44bb3c14`.
- `apps/api/test/helpers/app.ts` — `54761a047d5b32a63569935f14a66dd94593987ebcaa05d2433a600371f1dc42`.
- `apps/api/test/helpers/e2e-admin.ts` — `f45540a2c8418f4424e1cb67f0f13350e7e26ac7019bca57ff283adf960eafc0`.
- `apps/api/test/catalog.e2e.ts` — `80d9bbd9e1ac4bab73ea995974bd84044d063606271846bc3aa431de2ed239b0`.
- `apps/api/test/catalog-bundle.e2e.ts` — `5e2b499dd9535b1d43e1d068144f010b907afe5b84f587b043d937d85a45824d`.
- `apps/api/test/rooms.e2e.ts` — `ad0d7c2dbe3a30e6d65c33d94a4a9c20c23cbf135a28a1215c09aff41aa5f1dd`.
- `apps/api/test/tenancy.e2e.ts` — `df885e0f5a3b7be994d447da75d5266f9cde01b9f11960c7cc94bad9193078c2`.
- `apps/api/test/messaging.e2e.ts` — `55a15c09088aa9cb70ee3a4ba1cd144ad5fdf3afb50fe184bba982b241b62e3c`.

**Exact runner/setup/five-suite safety verdict: APPROVED for the parent-controlled isolated run, with the documented fixture persistence limits; no concrete blocking source issue found.** This is not operational permission or an E2E pass. The static/source/controlled-negative evidence is accepted; actual E2E execution/result/postconditions still require supplied evidence before final implementation closure. SURFACE admission remains closed, and the intended negative-kind runtime claims remain limited to controlled real-handler fixtures. No source/spec/repo mutation was made by this review.

## First-run failure and narrow LOG_LEVEL rerun gate

The first execution is a **failed run**, not integration evidence: `/tmp/cv2-03b2-api-e2e.log` shows5 failed suites,34 skipped tests and5 import errors at21:06:10. `AppConfigModule` validates environment during AppModule import; the existing schema permits fatal/error/warn/info/debug/trace and rejects `silent`. Both the reviewed wrapper and existing test helper set the invalid value. I missed that startup compatibility check in the initial source gate; the earlier safety approval was not evidence that the AppModule would initialize. The secondary undefined `t.close()` errors in existing afterAll hooks follow from initialization never completing and do not represent an executed test case.

I inspected the first run's exact0600 artifact, `/private/tmp/cv2-03b2-api-e2e-evidence-2b19d7de-9904-46ce-9505-27ae44362702.json`. It records the same five suites, `keyif_catalog_e2e/public`, Redis6, catalogue bucket, verified preconditions, child exit1/no signal, `dedicatedAdminRemoved=true` and `closedGatePreserved=true`. This supports cleanup of the dedicated global-setup account and retention of the OBJECT-only admission gate despite failure. Global setup did perform its dedicated account/membership lifecycle; the skipped tests do not mean the run was wholly read-only. No ordinary app test fixture initialized before the import failure, and no successful test/whole-database rollback is inferred.

The exact correction changes `silent` to the already schema-supported `error` in only two places: the temporary parent wrapper and `apps/api/test/helpers/app.ts`. The current wrapper SHA-256 is `9fb5cadb672434d6a5d4bd42b8c79b2dfa47283d216555375d981e7ae1670a1f`; helper SHA-256 is `9f6f61bcf911923440c6ddf1c079d05ae169826ee62c90f4222a89d1a509ac37`. For each file I calculated the hash after reversing only that one literal in memory; it equals its exact previously reviewed hash (`ec75ba9c…` wrapper, `54761a04…` helper). Thus the runner target/preflight/admin/teardown/exit/evidence behavior and helper startup/close implementation are otherwise unchanged. The wrapper now supplies a valid value before the child imports AppModule; the helper agrees when its body executes. No production logger/schema change or validation bypass is needed or present.

The parent reports wrapper syntax check exit0. I also inspected `/tmp/cv2-03b2-helper-loglevel-typecheck.log` (expected tsc command, no diagnostics) and `/tmp/cv2-03b2-helper-loglevel-lint.log` (empty). As before, the parent must retain the command exit statuses; an empty file alone is not proof of completion.

**Narrow rerun source/safety verdict: APPROVED, no remaining source blocker found in this correction.** The previously recorded fixture persistence limits still apply. This approval does not turn the first failed attempt into a pass, authorize extra cleanup/refactors, or certify a successful retry. Actual rerun results and the new per-run gate/admin evidence are still required for final closure. This follow-up used source/log/artifact reads and report writing only; I executed no DB query/test/server/storage action and made no repository edit.

## Final supplied execution-evidence closure

I inspected the separate successful retry log `/private/tmp/cv2-03b2-api-e2e-retry.log`, its exact evidence JSON `/private/tmp/cv2-03b2-api-e2e-evidence-5893c777-5c4c-40dd-ad28-64aa6e844234.json`, and the parent's appended execution/role/fixture limits in `docs/tasks/catalog/CV2-03b2-validation.md`. This was evidence/source-hash inspection, not a reviewer rerun or DB verification command.

The retry log reports **5 files /34 tests passed**, start21:08:25, duration6.47s, for the exact reviewed catalog/catalog-bundle/rooms/tenancy/messaging selection. Its per-run artifact records child exit0/no signal, target `keyif_catalog_e2e/public`, Redis6 and `keyif-catalog`, `preconditionsVerified=true`, `dedicatedAdminRemoved=true`, and `closedGatePreserved=true`. I checked this new artifact and the failed-first artifact both remain mode0600 and the first failure log remains present. The original5 failed/34 skipped run stays a recorded failure; the successful retry is distinct and does not replace that history.

The actual bundle suite's three tests and its afterAll absence assertions are included in the34 passing cases. Combined with the already reviewed source, this supports real ordinary OBJECT creation/membership/minimal summaries, activation/public detail/editor batch, retained metadata/status membership, explicit replacement/clear and its exact fixture product/category/user cleanup. The ordinary catalogue, tenancy, room/scene/cost and inquiry snapshot regressions also passed. This evidence does not claim that any persisted SURFACE was constructed or admitted; unsupported/missing-kind and malformed geometry rejection remains the56 controlled real-handler unit cases while admission is closed.

Fresh SHA-256 inspection confirms the corrected wrapper remains `9fb5cadb672434d6a5d4bd42b8c79b2dfa47283d216555375d981e7ae1670a1f`, corrected app helper remains `9f6f61bcf911923440c6ddf1c079d05ae169826ee62c90f4222a89d1a509ac37`, and the new bundle suite remains `5e2b499dd9535b1d43e1d068144f010b907afe5b84f587b043d937d85a45824d`. All nine production files/shared helper, existing four suites, e2e config/global setup/admin helper still match their recorded reviewed snapshots. No unreviewed production change is inferred from the log-level correction.

The validation now explicitly records both execution roles, first-failure cause/fix, focused helper lint/typecheck exit0, real retry outcome and normal suite residuals. Existing application bootstrap can HeadBucket/CreateBucket/apply bucket CORS even without a bundle upload; the wrapper preserves existing origins plus5273/5274. I did not independently query bucket state or running services. The accepted account/room/design/inquiry/interaction/counter/JPEG residual limits remain; the evidence is not a seven-table fingerprint, total fixture rollback or zero-storage-write claim. Vite configuration and pg concurrent-query deprecation warnings appear in the successful log without test failure; no dependency upgrade or extra audit scope is justified by this closure.

**Final CV2-03b2 API/security verdict: APPROVED for this reviewed slice; no unresolved concrete blocker.** The source/controlled-handler/static/parity evidence and parent-run actual OBJECT integration evidence close this review's pending gates. This approval is bounded to03b2's object-only legacy boundaries and does not grant Surface admission,03b3a implementation, production deployment or broad concurrency correctness. No DB/test/server/storage operation, repository change, commit/push/PR/deploy was performed by this reviewer; only this report was appended, preserving prior findings and failure history.
