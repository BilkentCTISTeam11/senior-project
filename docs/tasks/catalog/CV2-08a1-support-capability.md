# CV2-08a1 — Supporting-surface capability data and API

Status: delivered locally in8b8ac01; independent Code/API-security/web acceptance and actual checks
are in CV2-08a1-validation.md. Architect A1–A7 remain binding historical implementation decisions.
Base: 99e0291.
Parent: CV2-08-surface-placement.md, especially binding S1/S4/S8. This is the first reviewable
slice of 08a. 08a2 will implement top-height geometry, guest containment/validation and compatibility;
08b adds host/guest editor interactions. No new guest placement is offered in this slice.

## 1. Verified starting points

- CategoryPlacementRule in apps/api/prisma/schema.prisma has anchors and fixture defaults only.
- PLACEMENT_CATEGORY_SELECT in apps/api/src/catalog/placement.ts is reused by public product cards,
  details, editor batch/bundle members and DesignsService.catalogFor.
- productPlacement in packages/scene-engine/src/anchors.ts derives allowedAnchors and mountable.
- Server catalogFor and web editor.store.ts dimsOf independently map product metadata to ProductDims.
- packages/catalog-manifest/data/category-roles.json is validated by strict CategoryRolesSchema.
  Seed creates placement rules without updating existing rows. The 07a migration uses its own frozen
  v1 snapshot and byte-exact generator; historical SQL/snapshot must not change.
- AdminPlacementController.setRule upserts a full anchor rule and audits in the same transaction;
  AdminPlacementPage has per-category draft state, save/delete, and existing write capability guards.

## 2. Capability and initial defaults

Add CategoryPlacementRule.carriesItems boolean NOT NULL DEFAULT false (SQL carries_items).
Add a role-table carriesItems boolean, accepting older supplied tables as false when omitted.
The in-repo role table explicitly records the flag for every row. True only for these 19 canonical
leaves from CV2-08 §2/S10:

tezgah, mutfak-dolabi, yemek-masasi, sehpa, yan-sehpa, calisma-masasi, toplanti-masasi,
konsol-dresuar, makyaj-masasi, bar-arabasi, komodin, sifonyer, tv-unitesi, dolap, vitrin,
kitaplik, duvar-rafi, ayakkabilik-portmanto, lavabo-dolabi.

The enumerated list is authoritative. No appliances, sofas/beds/chairs, rugs/lamps/decor, openings or
material-role products gain support by default. SURFACE-only hosts remain disallowed by future
08a2 validation even if an admin sets the flag. This flag is category capability, not product kind,
effective anchor or mountability; no new query filter in this slice.

## 3. Migration and seed

- New additive migration after 20261024100000. Freeze the new role-table snapshot separately from
  category-placement-v1.json. Generate deterministic SQL with a pure generator and byte-equality test.
  Use 20261025190000_catalog_support_capability; separate the generated data portion with the exact
  comment `-- CV2-08a1 targeted host backfill` for independently reviewed rollback/repeat probes.
- Add the column once, then update only approved canonical host leaves to true, without changing
  their default/allowed anchors or fixture settings. If a host leaf lacks a rule, create one from the
  frozen role table with defaultFixture NONE, respecting the default-in-allowed CHECK. Missing or
  non-leaf categories are skipped with NOTICE. Existing non-host rules retain false. Do not overwrite
  existing non-host rules or anchor choices. Targeted initial true assignment is explicit in S8.
- Seed creates new rules with the live role-table flag, skipDuplicates true. It never re-enables a
  flag an admin later disabled. Historical seed/migration fixtures keep their old semantics.
- Role-table parse changes affect future gate report hashes; old reports remain historical and must
  be rerun for authoritative admission. No source data/assets, A manifest or selected seed change.

## 4. DTO and runtime propagation

- Extend the shared placement-rule selection and productPlacement helper; return carriesItems false
  for missing rules and for non-OBJECT or bundle products. Public product card/detail and editor
  product DTOs (including bundle members) expose required additive boolean carriesItems; update
  OpenAPI and generated api-client. Keep existing allowedAnchors/mountable semantics unchanged.
- ProductDims gains optional carriesItems. Both web and server map the resolved flag; no new
  validation behavior or issue codes until 08a2. Web EditorProduct accepts the additive flag with a
  missing-field false fallback, allowing older fixture objects/DTOs.
- Admin overview returns carriesItems. RuleDto accepts optional boolean carriesItems: supplied
  true/false is persisted; omitted on update preserves the existing flag, omitted on create uses
  DB false. Reject strings/numbers and explicit null (optional must mean undefined only); test with
  the real implicit-conversion validation pipe so a string cannot be coerced into true. Audit the
  actual assigned fields transactionally. Existing role/catalog-area authorization stays in force.

## 5. Admin interaction

Add a labelled native checkbox in the existing rule editor, with TR/EN text explaining that the
category can support items on its top. Draft follows selected category, defaults to false for a new
rule and submits explicit true/false. Preserve existing anchor/fixture edits. Respect AdminWrite
and pending mutation behavior. No claim that guest placement is enabled yet; user-facing copy is
capability wording only, without internal task numbers or implementation jargon.

## 6. Validation and isolation

- Unit tests: schema backward/default/type validation; exact true host set and false excluded set;
  migration snapshot/regeneration/targeted upsert; seed create-only including false; product helper
  non-object/bundle/absent-rule behavior; card/detail/batch/member propagation; server/web ProductDims
  propagation; admin omitted/false/true/null/invalid input, audit and unchanged mismatch counts.
- UI tests: category switch/draft roundtrip, loaded false/true, saved true/false with full old rule
  fields, write gate and pending behavior. Scoped typecheck/lint/build and OpenAPI parity.
- Review migration and any execution harness before local DB writes. Use only keyif_catalog and
  keyif_catalog_e2e on loopback. A real PostgreSQL rollback test verifies true-set, existing admin
  anchor preservation, omitted hosts, default false and idempotent targeted SQL; no reset or seed.
  Applying the reviewed additive migration to these two catalogue DBs is routine authorised local
  work; preserve existing app/M8 services. No live writes/storage/SSH/paid endpoint/push/PR/deploy.
- Independent code/API-security and web/admin review before local commit; browser evidence for the
  changed admin control using isolated services only. Do not claim assistive technology testing.

## 7. Follow-on boundary

08a2 must specify a trusted saved host/guest identity baseline for a later-disabled host flag to
produce WARNING without permitting new guests on a disabled host. It must cover rotated wall/floor
hosts, valid height-map maxima, fallback validity, 2 cm overhang, 1 cm height tolerance, no nested
guests, same-host overlap warning, preserved structure/opening/ceiling checks and STEP_STRADDLE
exemption. Those behavior changes are deliberately kept together for a separately reviewed spec.
