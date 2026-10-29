# CV2-03b2 — Legacy catalogue, own bundle and scene boundaries

ClickUp `z8tj1hpghm`. Extracted from approved CV2-03b architect §1/§2/§3/§5/§7.
Status: implemented, independent Code/API-security final approval and scoped checks complete; see CV2-03b2-validation.md. No surface admission.
Read CV2-03b-object-boundaries.md, CV2-03b-legacy-paths.md and the complete architect report.

## Scope/ownership

API only: a small catalog-specific eligibility/geometry helper if useful; products.service.ts,
categories.controller.ts, vendors-public.controller.ts, home.service.ts, favorites.service.ts,
vendor-products.controller.ts (list/owned/bundle paths), rooms/designs.service.ts,
reviews/reviews.service.ts and only direct-product eligibility in messaging/messaging.service.ts.
Own focused unit tests and ordinary catalogue/bundle/room/tenancy API regressions. No schema, DTO,
Surface route, maps, worker, stock/CSV/admin/model lifecycle, UI, m² cost or inquiry snapshot change.
Those ancillary boundaries remain03b3; all SURFACE persistence still fails03a's CHECK.

## Frozen contracts

1. Identity eligibility means explicit OBJECT; never default a missing kind. Counts/ownership/SKU
   metadata do not require geometric validation. Separate structural geometry narrowing immediately
   before numeric serializers/engine: nonnull required dimensions/anchor, no new positive/finite/
   placement business policy, no fabricated0/1 dimensions. Keep the engine's unrelated ProductKind.
2. Add OBJECT to the inventory's public ids/count/facets, card/detail, pre-limit related candidates,
   vendor/map eligibility/count and home selection. For EDITORS_PICK campaign candidates, filter nested
   member OBJECT ids before dedup/slice24; preserve existing rank and visibility handling. One canonical
   tree remains; preserve existing
   status/takedown/approval policy and unfiltered map vendors without products. No unrelated fixes.
   Legacy favorites ids/add/list are object-specific; exact removal remains cleanup across kinds.
3. editorBatch retains inactive/deleted OBJECT history and every validated asset version. Omit an
   unsupported root; omit an entire malformed bundle while retaining other independent valid roots.
   Never reduce members/offsets to present a partial bundle. Public malformed geometric bundle detail
   returns existing NOT_FOUND before product view/interaction writes.
4. Vendor list/count/byStatus are OBJECT-consistent. Common owned lookup first fetches record, then
   uses existing TenantService/audit/404, then checks kind; don't suppress a cross-tenant audit by
   prefiltering the unscoped lookup. New own bundle members must be owned undeleted OBJECTs; wrong
   kind/foreign member uses existing BUNDLE_MEMBER_UNKNOWN. Current own member summary selects only
   id/name/slug/images, not member dimensions: add identity validation without widening that payload.
   Before update/activate/deactivate writes, validate the prospective full old-form response: retained
   malformed member identities reject before writes; explicit valid membership replacement or turning
   the bundle off can repair the association. Validate the candidate, not blindly the old association.
   owned/gallery/removal remain identity-only; no new geometry restrictions on metadata ownership.
5. Preserve all-kind slug/SKU uniqueness, canonical category dependency/delete guards and commercial
   entitlement/metadata aggregates. No mechanical OBJECT filter in these exceptions.
6. DesignsService.catalogFor puts only OBJECTs into numeric dimensions and furniture priced maps,
   retaining its current undeleted/unavailable-history policy. A controlled wrong-kind scene.items id
   gets existing BLOCK UNKNOWN_PRODUCT; check returns its existing dry-run validation response,
   save refuses before scene/version/placement-event/count mutation. Do not invent a new HTTP400 for
   check, material reference or unit-cost interpretation. Recipient-only design attachments unchanged.
7. Direct legacy product inquiry and public product review eligibility require OBJECT under their
   existing ownership/visibility behavior. No new review/moderation/pricing business rules.

## Meaningful verification and limits

- Call real service/controller behavior with controlled repository records for unsupported root,
  wrong-kind bundle member, malformed geometry, owner/other-tenant records and scene references.
  Assert observable omission/404/validation and no forbidden mutation, including detail view counters.
  Existing cross-tenant security audit is an expected allowed effect, not a reason to suppress it.
- Verify preserved inactive/deleted OBJECT hydration and ordinary bundles; metadata routes do not gain
  geometric validation. Do not use query-shape snapshots as the only negative proof.
- Run relevant DB-free API unit/typecheck/lint. Inspect catalog.e2e.ts/rooms.e2e.ts/tenancy.e2e.ts and
  affected messaging regressions before writes; select the relevant OBJECT API integration cases.
  Only keyif_catalog_e2e/Redis6/catalogue bucket and reviewed setup; no reset/seed/migration by default.
- Public OpenAPI/api-client parity must stay unchanged. No browser/mobile/full-workspace suite unless
  an actual changed consumer/failure justifies it. Preserve healthy dev services and M8 listeners.
- These controlled negative tests do not certify persisted surface behavior: full real Surface draft
  matrix and DB association invariants are mandatory in a later reviewed admission change. Never
  disable03a's gate to construct a fixture here. Record intentional safe metadata exceptions.
- Independent code/API-security review → fixes → scoped checks → local commit; no push/PR/deploy.
