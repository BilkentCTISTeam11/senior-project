# CV2-03b architect review — object boundaries while admission is closed

Date: 2026-10-23. Reviewer: successor Codex Software Architect.
Reviewed: `CV2-03b-object-boundaries.md`, `CV2-03b-legacy-paths.md`, relevant current API and worker
sources on `feature/catalog-v2`, HEAD `210e884`.

**Verdict: APPROVE THE CLOSED-GATE STAGING DIRECTION; SPLIT IMPLEMENTATION AND FOLD IN THE
CONCRETE CLARIFICATIONS BELOW BEFORE DISPATCH.** There is no new owner product decision in these
changes. The inventory is grounded in the current main-based source and correctly distinguishes
geometric, commercial-identity, historical-read and metadata-only behavior. Do not implement the
whole inventory as one “small” change: it spans about twenty API modules plus a worker lifecycle.

No app/spec/WIP edits, tests, DB/storage queries or mutations, server/process operations, paid calls,
model changes or external research were performed. This requested report is the only write.

## 1. Staging and exact reviewable parts

Keeping `products_kind_admission` closed is appropriate. It allows ordinary OBJECT integration
regressions to prove no behavior damage while controlled unsupported-kind records exercise the new
branch decisions. Those controlled cases do **not** certify persisted surface API/DB behavior; the
later admission change must run the real wrong-kind matrix before replacing the CHECK. No disabled
constraint, fabricated surface dimensions or temporary admission exception is needed.

The following three sequential parts are recommended. Use one task/spec subsection and local commit
per part; keep the closed gate throughout. They require no new architecture review if extracted
without changing the approved contracts below.

### 03b-1 — Worker authoritative identity and promotion

Ownership: `apps/worker/src/db.ts`, `pipeline.ts`, `pipeline.test.ts`, a focused DB-helper test as
needed, and the selection predicates in `mobile-backfill.ts`/`height-map-backfill.ts`. No API/UI/schema
changes. Checks: worker lint/typecheck/unit; the optional real-DB OBJECT tuple-mismatch probe described
below, after script review. Reviewers: code + worker/API-security focus.

This is the most concrete first part because a mismatched `assetId` and `productId` is an observable
wrong-target job today using only real OBJECT rows. It needs no hypothetical persisted surface.

### 03b-2 — Legacy catalogue geometry, shared reads and bundle hydration

Ownership: shared catalogue kind/geometry helper if justified; `products.service.ts`,
`categories.controller.ts`, `vendors-public.controller.ts`, `home.service.ts`, `favorites.service.ts`,
`vendor-products.controller.ts` (own lookup/list + bundle checks/hydration), `rooms/designs.service.ts`,
`reviews.service.ts`, and the direct-product eligibility lookup in `messaging.service.ts` only.
Include corresponding focused unit tests and ordinary catalogue/bundle/design API integration tests.
Keep message snapshot quantities/DTOs and all actual material references out of scope.

Reviewers: code + API/security. If the resulting diff is unwieldy, extract shared public read
predicates/count consistency before the own/bundle/scene section; the important boundary is that
publication/admission remains closed in every intermediate commit. No simultaneous worker/API edits
are necessary; use %46 sequentially.

### 03b-3 — Ancillary legacy mutations and model/admin lifecycle

Ownership: vendor stock/import/campaigns/model requests, vendor assets, admin product/moderation/
placement/model request/assets/cost retry paths, and the two web import-error strings. Preserve the
exact inventory's all-kind uniqueness/dependency/quota exceptions. Include focused controlled
negative tests plus existing ordinary CSV-stock/admin/model-request/asset API integration suites.
No schema, new surface read/authoring route, uploads or worker algorithm changes.

Reviewers: code + API/security. This part is broader than a predicate-only edit because atomic claims,
whole-request stock preflight, CSV row planning and no-storage/no-queue behavior must all be tested.
If it becomes large, split commercial stock/CSV/campaign mutations from 3D/admin model lifecycle.
Do not relax the gate after just one part or call these parts complete surface support.

**Alternative:** a two-commit API/worker split is valid if the API implementation remains compact and
its entire inventory is independently reviewed/tested. The three-part split above is easier to
review and reduces the chance that “filter every Product query” breaks commercial invariants.

## 2. Shared identity vs geometry must stay separate

The proposed common guard should not make every metadata/ownership route depend on numeric geometry.
There are two distinct operations:

- **Legacy object eligibility:** `kind === OBJECT`. Apply as a query predicate or post-ownership
  guard. Counts, SKU planning, campaign membership, requests and ownership do not require coercing or
  checking dimensions/anchors.
- **Geometric narrowing:** an OBJECT row has the nonnull dimension/anchor fields required by the
  specific numeric serializer/engine. Put that narrowing immediately before `toEditorProduct` or
  `geometricSize`, using a structural input compatible with later nullable surface fields.

Do not add new positive/finite dimension or anchor-business validation to arbitrary old metadata
routes in this task. Preserve existing object validation policy. Never use `kind ?? OBJECT`, a
null-to-zero conversion or a 1m fallback to make a future surface look geometric. All real rows now
have a DB-defaulted explicit kind; controlled test fixtures must include it. Avoid mechanically
renaming the scene-engine collision `ProductKind` or object-stacking `AnchorType.SURFACE`.

No generic product service, ORM abstraction or shared framework is justified. A small local type
predicate and a not-found assertion are enough if used by multiple actual consumers. If a query
already selects OBJECT rows, downstream defensive geometric narrowing is useful at nested boundaries
but does not require copying every predicate into a universal helper.

## 3. Tenant audit order is correct; make negative assertions explicit

`TenantService.assertOwned` logs real cross-tenant accesses before returning the same404
(`apps/api/src/tenancy/tenant.service.ts:22–53`). Existing common product/model-request/asset helpers
fetch by id first and then call it.

Required order: fetch the existing record with kind → existing ownership/audit check → OBJECT
eligibility check returning the existing NOT_FOUND shape for an owned unsupported kind. Do not put
kind in those initial unscoped by-id lookup predicates if doing so would turn a cross-tenant record
into null and suppress the audit. Own list queries scoped to vendorId may filter OBJECT directly.
ModelRequest.one must preserve ownership on the **request** before evaluating related product kind.
Admin class-role/area guards stay unchanged; no new public type disclosure is introduced.

Controlled negative tests should show both an owned unsupported record rejects before product writes,
storage, queue and business quota consumption, and another tenant's unsupported record still follows
the existing audit/not-found path. The expected cross-tenant audit write is not a violation of the
“no product/storage/queue side effects” acceptance condition. A no-side-effects assertion must not
incorrectly require suppressing the existing security audit itself.

## 4. Preserve all-kind commercial identity and exact CSV row behavior

The draft correctly leaves slug/SKU uniqueness, category dependency/delete guards, commercial listing
quotas and metadata-only reporting all-commercial. Do not add OBJECT to those queries by mechanical
search-and-replace. `assertSkuFree`/`uniqueSlug` must still see a future surface product.

CSV `plan` currently reads product and variant SKUs for the whole owned catalogue and uses product
matching precedence (`vendor-imports.service.ts:310–333,393–409`). Add parent kind metadata to both
match shapes, preserve that precedence and normal duplicate detection, and produce the existing
row-level ERROR with `PRODUCT_KIND_UNSUPPORTED` before constructing an applicable operation for the
matched unsupported product/variant. Do not treat a filtered-out SKU as a CREATE candidate.

The apply step rebuilds the plan (`:247–261`). Tests must execute validation **and apply** using that
rebuilt controlled repository plan and show no operation targets the rejected row. Preserve existing
partial-import semantics: valid rows may still apply; rejected rows do not. Do not turn a single
unsupported SKU into a whole-file500 or change the existing batches into a new global transaction.
Kind immutability closes OBJECT→SURFACE changes between plan/apply; normal ownership/concurrency
policy remains as before. Do not invent a new SKU uniqueness model or stock-unit policy here.

Stock preflight must reject the whole request before its transaction if any selected product or
variant parent is not owned OBJECT; never filter it out and mutate the remaining valid rows. Existing
all-or-nothing404 semantics remain (`vendor-stock.controller.ts:205–247`).

## 5. Resolve whole-bundle failure semantics before coding

The inventory correctly identifies nested geometry as an independent boundary. `editorBatch` includes
all member products, and `detailBySlug` selects member dimensions directly; root OBJECT alone is
insufficient (`products.service.ts:177–297,335–357,420–435`).

Use these concrete fail-closed behaviors:

- New/updated bundle member input requires owned undeleted OBJECT members. An unsupported or foreign
  member yields the existing `BUNDLE_MEMBER_UNKNOWN` behavior; root parent eligibility is enforced
  by the own-product guard/create default. No surface-specific disclosure is needed.
- `editorBatch`: omit an unsupported root. If an OBJECT bundle contains an unsupported/nonnumeric
  member in a controlled/internal malformed relation, **omit that entire bundle entry**, retaining
  other independent valid requested OBJECT entries. Do not return a reduced member array or change
  member offsets/counts to make it look complete.
- `detailBySlug`: a malformed bundle's geometric detail returns the existing NOT_FOUND shape before
  view-count/interaction side effects. Do not expose a partial nested geometry payload.
- Own legacy bundle-detail hydration similarly fails for an unsupported geometric member rather
  than sending nullable dimensions to the object form. Do not put unrelated cleanup restrictions on
  exact favorite removal or category dependency checks.

An implementation may choose a clear whole-request failure for malformed batch bundles instead,
but must state/test it before dispatch; “reject/omit” should not be left to ad hoc implementation.
The omission policy above best preserves loading the other historical furniture in an existing scene.
Inactive/deleted OBJECT members and all validated historical GLB versions remain supported; status
is not a substitute for type. Add no new ACTIVE requirements to editor hydration.

The future admission change needs a real DB association invariant for bundle members/3D/model
requests and real persisted negative fixtures. Runtime guards here are not that DB proof. Do not add
or relax any association migration in 03b while the gate already makes those states impossible.

## 6. Worker exact authoritative boundary and transactional promotion

Current `handleJob` dispatches directly. `processAsset` first updates status then fetches raw storage;
`generateParametric` first updates status and may fetch a photo (`pipeline.ts:55–75,153–168`). Its
catch branches mark job.assetId FAILED. Current `promoteAsset` clears by supplied productId and
sets current by assetId without proving they belong together (`db.ts:49–55`).

The proposed direction is correct, with these executable details:

1. Add one parameterized DB identity read joining **the stored asset's** productId to Product.kind
   from job.assetId. Require stored productId equals job.productId and kind OBJECT. A query that
   checks `products.id = job.productId` independently of the asset is insufficient.
2. Run this check at the top of handleJob **outside** process/generate try/catch and before status,
   getObject/fetch, putObject, geometry or promotion. Missing asset/product, wrong kind, mismatched
   tuple or failed authoritative lookup rejects the job promise without touching that asset's state.
   Existing BullMQ retry/error reporting can handle rejection; successful AssetJobResult contracts
   do not change. Do not turn boundary failure into REJECTED/FAILED metadata on an unrelated asset.
3. `promoteAsset` must re-read/check tuple and OBJECT **inside its transaction before any flag
   updates**. Lock the checked asset row (and preferably the product row, which also serialises
   competing promotions for one product), then constrain the target update by both ids. A plain
   unlocked select followed by id-only update does not fully protect the checked tuple from an
   internal concurrent reassignment. Roll back on no/mismatched target; never clear another
   product's current flags and then discover the asset belonged elsewhere.
4. Backfill queries must join OBJECT parents and qualify id/product_id columns. They are future
   manual writes, not jobs, so filtering the initial query is the minimal change. Do not run those
   backfills during verification. Current kind immutability keeps the parent kind stable.
5. Update db.ts's “exactly one table” comment to reflect authoritative product identity reads. Keep
   plain pg/SQL; no API Prisma import or new dependency. Avoid changing conversion, normalisation,
   mesh budgets, derivative errors or success result semantics.

This is a target/kind boundary, not validation of every untrusted job field. Do not claim it proves
arbitrary rawObjectKey/photoUrl/declaration input safe; auditing those existing algorithms is outside
this task. Do not expand this part into new URLs, paid endpoints or asset-generation policy.

## 7. Existing scene/cost UNKNOWN_PRODUCT behavior is sufficient

`DesignsService.catalogFor` intentionally handles unavailable historical furniture, adds dimensions
and one-unit pricing from undeleted rows, then `evaluate` calls the engine
(`rooms/designs.service.ts:204–256`). The engine already blocks a missing ProductDims entry as
UNKNOWN_PRODUCT (`scene-engine/validation.ts:171–179`).

Filter/narrow to OBJECT before numeric geometry and priced map creation. A wrong-kind scene.items id
has no ProductDims and therefore triggers that established BLOCK on save/check. No new scene kind,
material reference, unsupported-kind error DTO or generic missing-product fallback is needed.
`check` is dry run and should report the validation block under its current contract; **do not
change it to a new HTTP400 just to match save**, which refuses a blocking result before persistence.
Save must retain no scene/version/placement-event/count write on that block. Existing quota checking
may be a read-only entitlement assertion before evaluate; don't reorder it merely to hide an ordinary
quota error unless a concrete contract requires it.

Messaging's direct legacy product inquiry gets OBJECT eligibility, but designAttachment keeps its
current recipient filtering and uses the furniture-only priced map. It should not produce a one-unit
surface quote. No new material quantity/m² snapshot or other-vendor content is introduced here.

## 8. Meaningful tests and honest evidence with the gate closed

- Controlled repository fixtures are valid for exercising future unsupported-kind branch behavior,
  provided tests call the real controller/service/worker operation and assert observable results and
  no forbidden calls, not just query-shape equality. Do not fabricate a passed real-DB surface test.
- For own by-id methods, a mocked findFirst may return the unsupported row even if a production query
  predicate would filter it; add the intended post-ownership type guard or use an honest adapter
  fixture. Test fixtures should not accidentally certify a database WHERE clause that the fake ignores.
- API real OBJECT regressions must cover ordinary catalogue CRUD/batch/bundles/design checks,
  CSV-stock and model/admin paths touched by that part. Existing same-kind cross-tenant regression
  proves real audit policy; controlled other-kind fixtures supplement it.
- Worker tests call actual handleJob with missing/wrong-kind/mismatched authoritative result and spy
  on status update, storage read/write, fetch, geometry and promote operations. Include both job types.
  A mismatch must not enter the pipeline catch path or call updateAsset(...FAILED).
- A small reviewed real-DB OBJECT mismatch test can construct two ordinary products and an asset
  belonging to one, then call the new guard/promotion with the other's id and verify current flags
  remain unchanged. Gate remains intact. This is stronger than asserting the SQL string contains JOIN.
  Use unique fixtures/transaction rollback in keyif_catalog_e2e only, after exact script review.
- No migrations/reset/seed are needed for the guard-only part. api-client/OpenAPI parity remains
  unchanged. No broad browser/mobile rerun without a concrete changed consumer or failure.
- Code/API-security review each part and the final inventory dispositions. Unchanged all-commercial
  reporting/uniqueness/dependency paths must be recorded as intentional exceptions, not forgotten.

## Dispatch closure

The overarching safety direction is approved. Before dispatch, record the chosen part boundaries,
shared guard's two roles, exact whole-bundle behavior, check-vs-save UNKNOWN_PRODUCT semantics and
transactional worker tuple validation above. Then implementation of those exact parts is approved;
no extra owner decision or model change is required. A materially broader nullable/admission/DTO/
material feature remains outside this approval and requires its own concrete reviewed spec.
