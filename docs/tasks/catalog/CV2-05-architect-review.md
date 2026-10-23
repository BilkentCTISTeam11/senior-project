# CV2-05 architect review — seed gate and catalogue importer staging

Date: 2026-10-24. Reviewer: successor Codex Software Architect.
Reviewed `CV2-05-seed-import.md`, `CV2-05-source-inventory.md`, the main-owned
`CV2-03-assets-handoff.md`, bounded local JSON metadata and a few named seed/CI/scene entry points.

**Verdict: APPROVE THE REVISED STAGING/CONTRACT DIRECTION.** The umbrella is appropriately explicit
about code versus A asset ownership, missing processed-file evidence, edit preservation and the
variant-consumer prerequisites. It is **not** an implementation-ready approval for all five parts.
The first05a requires its own small executable pure contract/file-inspection/report spec before%46.
No asset, seed bundle, processed output, licence sufficiency or live import is certified by this review.

I performed no tests, DB/storage operation, SSH/network access, source/spec/WIP edit, external action,
model change or new delegation. Only this requested report file was written. Main-owned handoff/assets
and parent03b3b WIP remain untouched.

## 1. Evidence independently confirmed and its limits

The four local JSON hashes/counts match the draft/inventory:

- `abo-mapped.json`: 7,515 rows; SHA256 starts `0cfd7fb1154101e6` (full value in spec).
- `abo-families.json`: 4,779 keys containing exactly7,515 members; SHA256 starts `9c937870a06b6b45`.
- `seed-curated-abo.json`: 215 rows; SHA256 starts `7bc36e98c86ae7b8`.
- `sam3d-sources.json`: 33 rows,30ok/3review;19 CC-BY-4.0 and14 CC-BY-2.0 photo-source records;
  SHA256 starts `6cc84520aab100ee`. Generator text names the approved SAM endpoint; that string is
  provenance metadata, not independent proof of output licence terms.

These are mapping/family/representative/source lists. They are **not** processed GLB/photo manifests.
The7,462 success/53 failure report,36 fixtures,30 accepted SAM candidates and22GB total are supplied
handoff claims. Exact processed status, physical files, per-photo dimensions, hashes, final bounds,
PBR/budget/origin/front quality, mobile files and final accepted family count were not inspected here.
A1200px description or integer photos count cannot establish an800px short edge or two accepted
actual image payloads. The SAM handoff describes one studio file plus a source-photo URL, which is
insufficient by itself to pass a two-image file/licence gate.

**281 =215+36+30 is a candidate arithmetic total**, not an admitted seed count or the former~266
coverage target. Join status by exact model id, not family count or source position. Removing53
failed models can leave fewer surviving families than4,779; no accepted family count is inferred.

## 2. Three initial precision issues are now correctly resolved in the live draft

The orchestrator folded these in during review; I re-read the relevant updated sections:

1. Freeze explicit `selectedSeedIds` and source revision. A selected failed/incomplete/unsupported-role
   record blocks the **whole selected bundle**; quarantine cannot silently shrink it to an eligible
   subset. A changed selection requires a reviewed revision. This resolves the tension between
   per-record exclusions and a true pre-write seed gate.
2. Strict first apply creates a new family's complete planned records; an existing bound family with
   unseen children/revisions stages conflicts rather than silently appending. Later append/refresh
   needs an explicit current-pointer/content-version/re-moderation policy. “Preserve versions” cannot
   mean resetting them to imported values or silently exposing new visible variants without review.
3. DB-backed tests use only `keyif_catalog_e2e/public`, Redis6 and catalogue storage resources.
   `keyif_catalog`/Redis3 local application apply is a separate reviewed operation, not an e2e target.

No additional owner question is needed merely to preserve existing scenes/identities/manual edits.
No rejection/exclusion may be hidden as an accepted replacement product to make a target count.

## 3. Stable identity/edit preservation contract is sound

Reuse a dedicated source registry/provenance model, not mutable display slug/name/SKU or the vendor
CSV writer. The family-name grouping file is a candidate grouping, not an enduring external primary
key. Freeze a registry and explicit aliases/revisions; do not re-hash a changed normalised name and
silently move a previously bound model into a different Product.

The required identity tuples are correct: namespace+family registry key→Product UUID,
namespace+model/variant id→stable child/asset identity, and source image/revision→stable image.
Keep upstream item_id distinct from the3D id. Initial creation must use unique constraints and
transactional plan/claim semantics; an existing unbound row sharing a display slug or company name
is a collision, not automatic permission to adopt/overwrite it. Demo vendor provisioning/binding
must likewise be explicit and must not reset credentials or presentation of an existing account.

For the strict initial policy, an identical re-run is a no-op; changed content/revision, deleted or
withdrawn existing state is reported without resurrection/replacement/deletion. A source absence
never implies deletion. Metadata ownership must be recorded rather than inferred from current
field equality. Future selective refresh/append needs its own last-import baseline and race/version
contract; the umbrella does not authorise it.

Content/revision-addressed keys and SHA validation fix the old same-length-file hazard. Upload intent
and DB apply must remain separate: no pretend atomic transaction spans R2 and Postgres. A retry reports
already-uploaded immutable objects/partial external state and performs idempotent DB work; it does
not overwrite/delete history as rollback. No bucket policy/CORS/account/room mutation belongs here.

## 4. Seed gate must be before the complete entrypoint's first write

A direct source spot-check confirms `prisma/seed.ts` calls seedPlans and seedAdmin **before**
seedCatalog. The old catalogue writer can create/change bucket policy, reset demo vendor credentials,
replace variant/image UUIDs and overwrite version1/current. It cannot become the live importer by
wrapping one validator around seedProducts.

05a may prove a pure versioned parser/normalizer and a read-only local file gate, but that does not
mean ordinary `pnpm seed` is v2-safe.05d must place strict selected-bundle preflight before **any**
plan/admin/catalogue/bucket write for the v2 entrypoint/profile. Instantiate no write-capable
Prisma/storage service as a hidden import-time action in05a. File inspection and manifest planning
should use explicit read-only I/O boundaries, no downloads/conversion/paid “repair”.

CI currently runs ordinary pnpm seed before integration tests. Preserve an explicitly labelled legacy
profile until v2 payload/roles/size/fixtures are ready; do not claim its45 one-photo products pass v2.
The eventual default/CI transition must be deliberate. Do not ship a catalogue-worktree-specific
DB/Redis allowlist that breaks the existing CI target, repeating the earlier02a failure. Local test
wrappers enforce catalogue isolation; a shared CLI later needs an explicit reviewed local/CI/live
execution-profile contract instead of silently trusting inherited credentials.

## 5. Physical acceptance needs separate measurement and approval evidence

The proposed real-file hash/parse/image/budget/licence checks and role-specific primary/mobile
contracts are appropriate. Keep these distinctions in the05a concrete schema:

- A normalized dimension tuple declares its axis mapping. Raw `ext` cannot simply be assumed to be
  width/depth/height. Preserve measured primary/mobile bounds and placement conventions separately.
- A GLB bbox matching dims_m **copied from that same bbox** proves representation consistency,
  not independently real-world scale. Record A's approved scale basis/target-size evidence where
  applicable, particularly for SAM. Do not infer metric dimensions from an uncalibrated photo or
  call a new model/API to fill missing evidence. Later file acceptance remains pending if evidence
  is absent; the parser can still be designed now.
- Semantic orientation/front/realistic appearance and licence sufficiency need declared reviewed
  evidence; byte parsing alone does not establish them. Preserve exactly which checks were measured
  and which were A-approved attestations. Do not label all manifest fields independently verified.
- Accepted image roles must be explicit: source photo, permitted studio render, room render, etc.
  “Genuine photos” means actual distinct accepted artifacts under the agreed policy, not a ban on
  the approved fixture renders, nor permission for duplicate placeholders or missing source payloads.
  Source+studio for SAM passes only when both files, metrics and correct provenance are supplied.
- Keep per-model/per-photo actual licence identity/author/source/change/attribution, including CC BY2
  inputs and generator/model terms evidence. Fixtures' CC0 does not relabel SAM or ABO content.
  Required product/app notices must exist before publication. This review introduces no new licence
  conclusion or acceptance of a licence record not present in the inspected data.
- Resolve safe paths under explicit roots and reject traversal/symlink escape/unapproved object-key
  references. A metadata-only remote reference is not equivalent to locally verified file bytes.
  Missing files produce a pending/failing gate report, not implicit server acceptance.

Use immutable source/selection hashes in the validated plan, and revalidate actual bytes/checksums
at the later upload/apply boundary so files replaced after an earlier dry-run cannot bypass the gate.
The exact plan/apply digest contract belongs in the executable part specs, not an unverified promise
of this umbrella.

## 6. Variant geometry/history and writer prerequisites are correctly mandatory

Per-variant GLB/mobile/photos/bounds are required, not a new tint or arbitrary scale value. Existing
variants share Product dimensions, current assets and version allocation; scene fields already store
productId/variantId/assetVersion but setVariant only changes the id, mesh lookup is product/version
and geometry maps are product-id keyed. A URL-only field addition is therefore insufficient.

05c needs a separately frozen exact association/default/version contract. Product-global version
allocation is the least disruptive option for existing integer pins, **if** uniqueness/duplicates
are audited and all writers use it consistently. Variant-local versions require tuple resolution
at every reader and migration boundary. Either choice must protect historical scenes; never
renumber ambiguous pinned history automatically. Decide old null-variant/metadata-only behavior
explicitly, and do not use a sibling's asset as fallback for a missing imported variant model.

Two different-sized variants of one family in the same scene must resolve their own selected
variant/version bounds/heightMap in server and web validation. Preserve historical unavailable
rendering, mobile URL selection and model-error reset on asset change. Authoritative same-parent
asset/image/variant associations, `setVariant` pin changes and sibling/default current pointers are
part of that work.03b3c's all-writer lock/allocation alignment is a prerequisite, not complete merely
because worker-only03b1 exists.

**05b staging limit:** its isolated apply can prove identity/conflict/no-op behavior with bounded
synthetic records in the test DB. It must not become an early real-A family importer that admits
per-variant records through old product-wide consumers. Keep actual A seed/family publication/apply
behind the05c consumer/version prerequisites and05d/05e gates. Freeze this limit in05b's concrete
spec; no need to implement05c inside the pure05a parser task.

Opening-bound fixtures must wait for the approvedCV2-04 role semantics; material products must not
be turned into ordinary OBJECT meshes or admitted by bypassing03a's Surface gate. An unsupported
selected opening record blocks that selected seed bundle until the correct role contract/selection
revision exists. These dependencies are explicit and do not imply A should regenerate assets.

## 7. Next concrete part and operation boundary

Proceed to a standalone05a spec: exact normalized manifest schema/version/field bounds, deterministic
fixture-fix override and duplicate rules, stable registry plan input/output, explicit selection,
read-only local file-inspector interface, bounded synthetic fixture cases and zero-write report.
No DB/storage/seed-entrypoint modification, upload, SSH or extra paid call belongs in that part.

Each later schema/apply/variant/seed/importer part remains independently specified and reviewed.
Measure the curated payload's actual aggregate size before packaging; never bring the22GB full
collection into ordinary seed/git. Full import eligibility is the joined validated successful set,
not hardcoded7,515/4,779 or a count-only success report.

R2 uploads and live DB writes remain explicitly owner-approved final operations. Complete reviewable
code, exact target/command/plan/affected counts and backup/restore/resume evidence before that final
request. A's asset-ready handoff is input authority, not permission to perform those operations.
No push/PR/deploy, live migration/content import or acceptance of uninspected server files is granted.

## Final umbrella closure

The orchestrator also incorporated the last two evidence/staging precisions into the live umbrella:
independent scale-basis/approved-target evidence rather than treating same-bounds dims_m as physical
scale proof, and synthetic/identity-only05b apply with no real A family/variant apply before05c
consumer/version closure. Together with the selected-bundle/create-only/e2e precisions above,
**the current revised CV2-05 umbrella is architect-approved as a staging and constraint record with
no remaining umbrella must-fix**. The first05a still needs its separate exact executable pure spec;
this approval does not certify files or authorise any operation.
