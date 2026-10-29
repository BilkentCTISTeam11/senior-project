# CV2-03a architect review — shrink the foundation

Date: 2026-10-23. Reviewer: successor Codex Software Architect.
Reviewed draft: `docs/tasks/catalog/CV2-03a-kind-foundation.md`, the revised CV2-03 umbrella and
relevant current schema, serializers, public product, model, CSV and scene consumers.

**Verdict: APPROVE WITH THE REQUIRED SCOPE REDUCTION BELOW.** As written, 03a still spans public
counts/facets/home/recommendations, own/admin mutations, uploads/model requests/admin completion,
worker jobs, stock/variants/CSV, bundle DB invariants and scene validation. That is a substantial
cross-module isolation milestone, not a small schema prerequisite. “Identify exact bypasses before
edits” also leaves too much contract discovery inside the implementation task. It can be reduced
safely without waiting for material assets or the pending area-scope choice.

No source/spec edits, tests, migrations, DB/storage actions or server commands were performed.
This report is the only write. Owner's chosen m² material-only pricing is accepted as supplied by
the orchestrator; no new pricing, procurement or area decision is inferred.

## Recommended executable 03a

**Persist only OBJECT rows until a later reviewed admission migration.** Reserve the enum value
SURFACE now, but reject every persisted SURFACE row at the database boundary. This closes the
compatibility boundary without auditing all ways a deliberately admitted surface draft could flow
through legacy object code.

Exact allowed production changes:

1. Prisma enum `ProductKind { OBJECT SURFACE }`; Product.kind is nonnullable, default OBJECT.
   Existing numeric dimensions, status, prices, DTOs, scene schema and public query semantics remain.
2. Additive migration `20261023080000_product_kind_foundation`: create enum, add kind column with
   default OBJECT, then named CHECK **`products_kind_object_only`: `kind = 'OBJECT'`**.
   Do not use only `SURFACE => status != ACTIVE`: a draft surface can still enter own/admin/model/
   CSV/scene paths, which is why the current draft requires the large audit.
3. Keep the small proposed kind-immutability trigger. It rejects a real UPDATE kind change using
   `IS DISTINCT FROM`, allows a no-op same-kind update and affects no other columns. Prefer a named
   check-style failure/SQLSTATE for clear direct-DB verification. Kind immutability remains useful
   after a future migration replaces the temporary admission check.
4. Generate Prisma artifacts as the repo convention requires. No new ProductKind field is added to
   create/update/query DTOs or public OpenAPI in this part. Existing whitelist/forbid behavior rejects
   client `kind` spoofing; ordinary Product create/seed/CSV continues to use the DB default OBJECT.
5. Test the real migration/admission invariants on the isolated catalogue test database, plus focused
   object API regression/generated-type/build checks. Document the temporary restriction and the
   exact future gate needed to replace it.

**Remove from this part:** SURFACE draft/inactive fixture insertion, public OBJECT filters/count
changes, owned/admin guards, model/worker guards, CSV/stock/variant guards, scene-item kind rejection,
bundle relation trigger and all texture/price/scene/UI work. These are not “skipped tests”: the
corresponding SURFACE database state is impossible in this part. Move the concrete guard audit into
the first spec that deliberately admits persisted SURFACE rows. No need for new abstractions or
service layer. No index on kind is warranted while the only admitted value is OBJECT.

The two originally proposed checks `products_surface_unpublished` and
`products_surface_not_bundle` are redundant with `kind = OBJECT` and should not be added now. The
cross-table bundle invariant is also unnecessary while every product is OBJECT; the immutable kind
trigger prevents an existing member becoming a surface later. When admission eventually opens,
that change must add exact OBJECT-only bundle/member guards before any SURFACE can persist.

## Why this is safe and what it gives up

| Choice | Safety / benefit | Tradeoff |
| --- | --- | --- |
| **Recommended: reject all persisted SURFACE now** | One enforceable DB invariant keeps every old object path safe; tiny reviewable commit, no public schema/nullability change | No surface fixtures or surface CRUD yet; only reserves identity and establishes conversion policy |
| Current draft: allow nonactive SURFACE and guard all old paths | Enables internal surface drafts and tests broader isolation now | Requires a separately scoped cross-module API/security/worker milestone with enumerated bypasses and many behavioral tests |

The reduced part does not implement vendor finishes and must not be described as doing so. It is a
small durable prerequisite. The broad alternative is valid later if the owner wants that larger
milestone, but must not be smuggled into a “small foundation” task.

## One response-shape detail to freeze

Prisma adding a scalar field changes default selected row objects. Public ProductCard/Detail/Batch
responses are manually shaped and can remain unchanged, but some own/admin serializers spread ORM
rows: `vendor-products.controller.ts:547–554` and `admin-products.controller.ts:174–191`. Consequently
“no DTO change” does not prove no extra JSON field.

Choose the intended boundary in the small spec:

- For strict legacy response-shape stability, strip internal `kind` in the existing own/admin spread
  serializers (two minimal named edits), and test those responses; or
- Explicitly allow a benign additive constant `kind: OBJECT` on those already untyped raw own/admin
  responses, while preserving all documented DTOs/numeric fields. Do not claim byte-identical bodies.

Recommended for this nonpublic foundation: **strip the new internal kind in those named serializers**
so the legacy contract remains unchanged and a future surface-aware response can introduce it
intentionally. This is a small contract-preservation exception to the “schema only” scope, not
permission for a broad serializer/auth rewrite. Verify any other direct Product row-spread response
found in focused source search before claiming complete JSON-shape stability; do not widen into a
universal product audit. Existing selected/manual response mappings need no change.

## Verification required by the reduced part

1. Migration test records representative existing Product fields/ids/status/dimensions/contentVersion,
   applies the actual SQL, then proves all values are unchanged except default kind OBJECT. Because
   this is ALTER TABLE/default, no update/backfill should fire the content-version trigger.
2. A create that omits kind defaults OBJECT. A direct SURFACE INSERT fails under the named CHECK;
   OBJECT→SURFACE UPDATE fails transactionally; same-kind OBJECT UPDATE succeeds and does not itself
   alter contentVersion. Null and unknown enum values fail as expected. Do not disable admission
   checks merely to construct a surface fixture, even inside an app test.
3. Focused existing ordinary vendor create/read/update/activate, public card/detail/batch and bundle
   flow remain valid with unchanged dimensions/response shape. Client kind spoof is still rejected.
   No need to duplicate all model/worker/CSV tests with an impossible surface row.
4. Prisma generate/API build/typecheck and relevant lint/unit checks. OpenAPI/client parity remains
   stable. No full web/mobile/e2e rerun is required for an otherwise source-limited schema/serializer
   change unless a failure or additional change justifies it; use meaningful isolated API/DB checks.
5. Read all setup/reset scripts before use; only keyif_catalog_e2e/Redis6/catalogue bucket. This spec
   does not authorise resetting dev, applying a live migration, publishing content or claiming A's
   material manifest is ready. Preserve existing WIP and servers.

Migration isolation can use a reviewed scratch schema/transaction inside the permitted e2e DB or a
reviewed existing migration harness; it need not reset the whole test schema merely to prove a
column/check/trigger. Record the exact command and current_database evidence before writes.

## Future admission gate — must remain explicit

A later reviewed part may replace `products_kind_object_only` only when its concrete implementation
contains the legacy public/own/admin read and mutation isolation, API capability/DTO contract,
object-only model/worker/CSV/bundle/scene handling, and related real API/DB tests. The downstream
surface-aware version/map/authoring contract may remain nonpublic until scene/cost/UI consumers
are ready, but “nonactive” alone is not isolation. No feature flag, hidden UI or application convention
is allowed to bypass this DB admission check in the interim.

## Before dispatch

Rewrite 03a with the recommended scope and chosen serializer policy, then it is **architect-approved
for implementation of that exact reduced part**. No further owner product question is required for
this reversible nonpublic foundation. If the implementation instead retains internally persisted
SURFACE drafts and the broad guard audit, this approval does not apply; return a concrete enumerated
larger spec for review.

## Final closure after second specification revision

The orchestrator then rewrote 03a as **Closed product-kind schema foundation** and requested final
closure. I read that complete revised file. It now uses the final check name
`products_kind_admission` (rather than the illustrative name above), forbids every persisted SURFACE
row, removes the broad guard audit, keeps numeric dimensions/DTOs, and requires real isolated
PostgreSQL default/preservation/rejection/no-op checks without reset. It explicitly defers all
admission guards to the same later change that relaxes that check. The failure/savepoint and
migration-collision handling are appropriately concrete. Owner's m² and plan-estimate decisions
remain downstream; no extra product decision is needed for 03a.

**Final verdict: APPROVED for the reduced schema/migration/test part, with one minor contract wording
clarification before dispatch.** No additional architecture review cycle is required for that wording.

The revised file says no route/serializer implementation is in scope, which is a reasonable minimum.
For that choice, explicitly state that documented ProductCard/Detail/Batch/OpenAPI DTOs remain
unchanged, while existing untyped own/admin serializers that spread default Prisma rows can expose
an additive constant `kind: OBJECT` after Prisma regeneration. Existing numeric fields/behavior
remain unchanged. Do not promise byte-identical own/admin JSON; and do not add a broad serializer
refactor to keep that phrase. If strict raw-response shape stability is instead required, the two
small serializer omissions described earlier are the alternate implementation, but that would be a
conscious scope addition. The least-change policy here is to document the benign additive field.

All other required scope reductions are satisfied by the final reviewed specification. Implement
only its allowed schema/migration/generated artifacts/focused verification/documentation. Code and
API-security reviewers still review the actual implementation and DB evidence before local commit.
This approval does not cover internal SURFACE fixture admission, public type selection, broad guard
work, nullable dimensions, map uploads, area computation or live migration/deploy.
