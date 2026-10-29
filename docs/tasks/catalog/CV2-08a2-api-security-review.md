# CV2-08a2 — Independent API and execution-safety review

Reviewer: Codex Application Security Engineer sub-agent. Date:2026-10-26.
Base:ca84dde (spec/architecture; application base0303db0).
Status: **H1 CLOSED; current config/fixture execution-safety APPROVE; final API acceptance
conditional on T3 regression quality and final snapshot**. The bounded execution-safety approval
covers only the exact current artifacts pinned below. It does not claim a database/runtime pass
or approve a later changed fixture without review.

## Scope and evidence

Read current AGENTS.md, CV2-08a2-support-geometry.md and binding architect A1–A8. Inspected the
root-owned temporary api-runner.cjs and its referenced07b-env.cjs/07b-preflight.cjs. Searched for the
actual surface-support API test/config: neither exists yet. Only this report is owned/written by
the reviewer. No application, runner, environment, asset or other review file was edited.

Pure check: `node --check /private/tmp/catalog-cv2-08a2/api-runner.cjs` passed. No database, network,
Redis, service, test application, migration, seed, worker, storage, browser or paid endpoint ran.

## Verified isolation properties

- The environment helper validates local catalogue PostgreSQL5432 URLs, rejects connection-query
  overrides and forces keyif_catalog_e2e. It also validates local Redis6379 then forces DB6 and local
  MinIO9000/keyif-catalog. Child environment is allowlisted; PG*/NODE_OPTIONS are not forwarded.
- The runner's before/after fixture queries use explicit BEGIN READ ONLY and verify current_database
  and public schema. They return counts for the designated cv2-08a2 fixture prefixes, not scene
  contents, credentials or personal data. The query contains no mutation.
- Referenced preflight checks each repository migration has a completed matching checksum record,
  the closed OBJECT admission constraint, expected category rules/admin and no runnable Redis6 jobs
  or blocked asset workers. It does not run a migration/seed or mutate queue contents. It is not a
  complete migration-history uniqueness audit; this runner does not deploy migrations.
- The only intended child command is the dedicated surface-support Vitest config. The runner
  itself contains no reset, seed, migration, worker, storage or existing-service kill command.
  Dedicated config must still be reviewed to prove it avoids the ordinary global admin/audit
  maintenance setup and limits test inclusion as designed.
- The child owns a detached process group. TERM/KILL cleanup is bounded and checks the group, not
  merely the leader. Signals prevent a passed result, including the check after postflight. No
  shared daemon PID is targeted. Temporary directory/log/evidence creation uses private modes and
  an execution gate is required before the preflight/child launch.

## H1 — Verify fixture cleanup after owned writers have stopped (closed)

**Execution prerequisite; test-evidence correctness, not a shipped application vulnerability.**
Initial run() awaited the pnpm leader's exit and read after-fixture counts and postflight before
finally calls stop(). A remaining descendant in the same owned group could still write after
those reads; successful group termination alone would not prove the earlier cleanup snapshot is
the final state. A clean leader exit does not establish the whole group's quiescence.

Close the writer boundary first: after the test exits, stop the owned group and verify groupGone,
then read final fixture counts/postflight, then set passed. Alternatively repeat final snapshots
after the existing final cleanup and make success depend on those results. Separate normal cleanup
state from interruption state: current stop() sets stopping=true, so simply moving its call earlier
would trip existing interruption checks. Interrupted execution must remain failed, and cleanup
must remain idempotent. Do not weaken any before/after count assertions to make the runner pass.

**Closure:** current runner16ee71f4… separates normal stop from signal interruption. The signal
handler alone sets stopping=true; normal stop remains idempotent. After leader exit, run() awaits
stop(), which verifies the owned group is gone, then reads final fixture counts/postflight. It
still checks interruption before launch, after child exit/cleanup and before setting passed. Final
cleanup/error handling cannot turn an interrupted or unclosed group into a pass.

The reviewer independently reversed exactly these three lifecycle edits and reconstructed the
original reviewed29c8506e… SHA byte-for-byte. node --check passes the current runner. No runner,
database or network action was executed to verify this source correction. H1 is source-closed;
missing actual config/fixture review still prevents execution approval.

## Preliminary API trust-boundary review

Inspected the newly arrived surfaceBindings.ts, surfaceSupport.ts, validation.ts integration,
DesignsService get/check/save/evaluate and browser saved-binding plumbing. No must-fix privilege
or trust-boundary issue found in this intermediate source snapshot:

- Server get derives its baseline from the owned persisted scene; check/save keep proposed and
  stored documents separate and evaluate() passes previousSurfaceBindingsOf(stored). No new scene,
  DTO or request field grants a compatibility privilege. Existing design ownership checks remain.
- Raw-scene indexing marks repeated IDs ambiguous, including entries with unresolved products.
  surfaceHostOf requires a unique SURFACE guest, nonempty IDs/products, a distinct unique parent,
  parentless FLOOR/WALL host and current raw object identity. Nested/cyclic/ambiguous graphs cannot
  acquire a saved binding through first/last-wins selection.
- The saved helper uses the same graph gate. The validator matches guest product, parent identity
  and host product, and its enclosing branch requires current anchor SURFACE. Host anchor equality
  is intentionally not pinned by A4; both snapshots still require legitimate FLOOR/WALL hosts.
- Disabled capability produces only a warning for an unchanged trusted pair; geometry and finite
  guest-Y checks still run and can block. MANUAL/AI origin does not alter this policy.
- Support JSON validation is bounded by n≤64/n²≤4096, rejects malformed pairs and nonfinite values,
  treats valid nulls as holes and checks finite computed geometry/top height. Invalid-map bounds
  fallback is the explicit architecture policy, not a bypass of capability or trusted identity.
- Browser load derives the separate map from raw saved input. markSaved without savedScene preserves
  the previous surface map; authoritative savedScene refreshes it. Proposed edits/undo cannot mint
  this new privilege through the wrapper. Server validation remains independent of browser state.

Implementation is still WIP and its dedicated tests/final snapshot must be reviewed before final
API approval. No regression suite was executed by this reviewer.

## Final review still required

The eventual source review must verify trusted saved-scene bindings on server get/check/save,
fail-closed guest/host identity and numeric handling, unchanged authorization/ownership boundaries,
and that compatibility never exempts invalid geometry. A proposed scene must not mint its own
baseline; frontend validation cannot authorize a server save.

Before executing the real API suite, inspect the exact dedicated config, setup/partial-setup and
cleanup code. Fixtures must capture and delete only owned IDs, preserve the referenced existing
vendor, avoid global admin maintenance and close the application even on failure. Asset metadata
with inert URLs must not cause fetch/upload/worker work. Counts alone cannot substitute for this
write/cleanup source review. Record any auth/consent or interaction residuals truthfully rather than
claiming a whole-database rollback.

Runtime outcomes must later be attributed to the root executor and actual evidence; this review
has performed none. Raw auth/network logs remain private temporary files, never committed.

## Reviewed snapshot

| Artifact | SHA-256 |
| --- | --- |
| api-runner.cjs initial snapshot (historical) | `29c8506ee1f1bc733ed1e78d5f5e0ba7b5a9dabeb6b6475ea0bf0c38d83960d7` |
| /private/tmp/catalog-cv2-08a2/api-runner.cjs current H1-fixed | `16ee71f4ab953ce4c1aa1b1a6ebe51bcf0da78c33c74e087de5c8b332f648fa0` |
| Referenced07b-env.cjs | `f68dea1f41ec9f42a58e751def8a29dcaa10a11472f0f715fe522737fb998d78` |
| Referenced07b-preflight.cjs | `f577ee3959080f1e7ef7b19d285c7adcb3a5698c1a6900e67b98f2c4ee5fc801` |

H1 is closed. Review of the final implementation/tests/config/fixture remains open. No execution
approval is implied by the isolation properties above.

## Actual dedicated config and fixture review

The actual config and test are now on disk and were read in full:
apps/api/vitest.surface-support.config.ts and test/surface-support.e2e.ts. Earlier absence/pending
statements above describe their historical snapshot. No DB/network/test was executed to review them.

Current config includes exactly the dedicated surface-support test, uses SWC/Nest metadata,
single-file execution and bounded test/hook timeouts. It imports no standard config/global setup,
so no dedicated admin upsert, audit maintenance or unrelated suite is introduced. The normal
createTestApp helper starts the actual module at an ephemeral loopback port, with production-like
validation. Its dotenv calls do not override the runner's already-forced catalogue environment.

Current fixture mutation scope is appropriate:

- It creates a uniquely named own END_USER directly, logs in through the real API and uses that
  user's token. No admin role or global account is modified. The existing APPROVED vendor is read
  only as a foreign-key reference and is never updated/deleted.
- Category/rule/product, room/design and current VALIDATED Asset3D metadata are owned captured-ID
  fixtures. Product/category slugs, room/design names and email use the agreed cv2-08a2 prefix.
  Metadata URLs are not fetched by these design validation paths; no storage/worker endpoint runs.
- The capability downgrade updates only the captured own host category rule. Later map updates
  target the captured own asset ID. Existing category rules/assets remain untouched.
- Finally attempts every owned cleanup step even when an earlier cleanup fails and always closes
  the application. Predicates use captured IDs/user identity, not broad prefixes or the referenced
  existing vendor. Interactions are explicitly removed before user/product deletion; assets,
  designs/room, products and category rules/categories then user follow FK-safe ownership bounds.
  Refresh tokens/subscriptions/consents have user-delete cascade semantics; Asset3D has product
  cascade. The fixture directly creates the user rather than registration/consent content.
- A setup or cleanup failure cannot be a passed test; AggregateError preserves cleanup failure.
  Prefix count equality after owned group closure is an additional runner check, not a substitute
  for this exact cleanup inspection. No whole-database rollback is claimed.

The real fixture proves valid check/save/get and stored version increment; disabling an own host
keeps an unchanged relationship warning-only; invalid current geometry remains blocked/readable.
The server unit design already includes an otherwise-valid replacement-table input, so the core
identity comparison has meaningful source-level regression coverage.

### T3 API follow-up — avoid masked host-product identity rejection

The real API fixture's changed-host-product case currently substitutes the SURFACE-only guest
product. That can fail due to independent host anchor/base-height errors even if host-product
identity matching were broken. Before final behavioral acceptance, use another own FLOOR/WALL host
product with the same valid geometry/top but disabled capability; assert ANCHOR_SURFACE with
reason host-disabled and absence of SURFACE_HOST_NO_LONGER_ALLOWED on check/save. This strengthens
the intended identity proof without relaxing existing graph/geometry assertions.

This is a regression-test quality requirement, not a newly identified exploitable source bug.
Any added owned product/asset must remain captured in the existing cleanup arrays. Root will send
the final fixture delta/hash for review before its final execution/delivery gate.

### Current bounded execution-safety snapshot

| Artifact | SHA-256 |
| --- | --- |
| Root API runner | `16ee71f4ab953ce4c1aa1b1a6ebe51bcf0da78c33c74e087de5c8b332f648fa0` |
| Dedicated Vitest config | `8d8b0980b9853987a8a5f62edadc428b66b70c613ff77ff0427b8dcaf96388f8` |
| Current API fixture, before T3 strengthening | `881a65ba0556f1b52c0aa22f3b84f0b7fde5ffcd356249266638eeb9ec1c015c` |

No execution-safety blocker remains in this exact snapshot. Final Code/web acceptance and final
fixture review are still root's prerequisites; runtime evidence is separate and unperformed here.
