# MOD-1a — Contracts: composition scene fields, engine, validation, capability, flag, quota, filter, payload

ClickUp: `z8tj1hu2e3`. Parent spec: [MOD-00](MOD-00-modular-configurator.md) rev 2.3 (§3.2, §4, §8). Status:
**spec rev 2.2, 2026-11-04** (implementation sync: save-only composition refusals, moved group needs a system, lazy
provider call; earlier rev 2.1: (CV3-03/04 sync: `custom-furniture-v2` key, `runOffset`; CV3 still not on main, branch
at 4e708d8b behind origin/main 8af52ce0), docs only; rev 1 had an independent architect review (APPROVE WITH CHANGES, 2 major, 7
minor/nit), all applied (§10). Owner go for MOD-1a spec: 2026-11-02 ("başla").

**Hard dependency:** CV3-01a (`CV3-01a-contracts.md` rev 2.2) and CV3-01b (`CV3-01b-config-tables.md` rev 2.2) merged
to `main`; they ship with CV3-02/03 in PR #66 (open 2026-11-04, flag off). CV3-04 is not needed. Today they live only on `feature/cv3-01a` (worktree `renoda-custom-furniture`, HEAD 686c5ed3, merge-base
with main 5db35a3c). None of `capabilities.ts`, `configPrimitives.ts`, `sceneFilter.ts`, `customFurniture.ts`,
`templateCatalog.ts` exist on main 7ff80a19. **Implementation starts only after that merge.** The branch is cut from the
`main` that contains it, and every line reference below is re-verified then (they are taken from CV3 HEAD 686c5ed3).

## 1. Scope
MOD-1a delivers the shared contracts, with no tables and no UI:
- **Schema:** the revision payload schema, scene fields, and the capability with its flag.
- **Engine:** layout, helpers and validation codes.
- **Saving:** the quota counter, share filtering, the save-path flag rule and the measured payload test.

The API reads modular systems through a **catalogue provider interface**. In 1a it is wired to an empty provider, and
MOD-1b swaps in the DB-backed one. The web only gains the shared counter and keeps compositions intact on round-trip.
It does **not** declare `modular-v1` yet, so a design holding a composition opens read-only on the web through CV3's
`missingSceneCapabilities`. The web declares it in MOD-3.

Out of scope:
- tables, triggers and admin/public API (MOD-1b);
- the configurator and the §4.6 editor rules (MOD-3).

## 2. Schema (`packages/scene-schema`)

### 2.1 New file `src/modular.ts` (re-exported from `index.ts`)
- **Option ids:** `ModularOptionIdSchema = ConfigOptionIdSchema` (configPrimitives.ts:9, `/^[a-z0-9_-]{1,40}$/`).
  - MOD reuses CV3's id type rather than defining a new one.
  - **Correction to MOD-00 rev 2.3:** the bound is 40 chars, not 32. §6 recomputes payload and `?compose=` with 40.
- **`ModularSystemRevPayloadSchema`** follows MOD-00 §3.2 exactly. It uses `.strict()` objects and these limits:
  - modules ≤ 16, connectors ≤ 2 per module, finishes ≤ 48, presets ≤ 16, `rules.maxModules` 1..8;
  - footprint `w`/`d` in (0, 3] m, connector `x`/`z` finite, |x| and |z| ≤ 2 m;
  - `moduleType` enum and `side` enum as in MOD-00, plus `mates?: 'LEFT' | 'RIGHT'`, required on FRONT connectors and
    forbidden on others;
  - `payloadVersion` literal 1.
  - Cross-field rules live in `validateModularRevPayload(payload) → string[]` (§3.4), not in a `superRefine`, so the
    schema stays reusable for stored rows. Those rules are unique keys, connectors on their face within 5 mm, every
    preset resolving and the 32 kB size.
- **`CompositionSchema`** (`.strict()`):
  - `{id, systemId uuid, systemRev int 1..999_999_999, finishKey, anchorItemId, position{x,z}.strict(), rotationY
    finite, modules[1..8]}`;
  - each module is `{itemId 1..64, moduleKey, finishKey?, attach?{toItemId, toConnector, connector}.strict()}`.

### 2.2 `index.ts`
- `PlacedItemSchema` += `compositionId: z.string().min(1).max(64).optional()`, appended after CV3's `slot`.
- `SceneDocumentSchema` += `compositions: z.array(CompositionSchema).max(4).optional()`.
- No `superRefine` (CV3-01a-contracts.md:147). `SCHEMA_VERSION` stays 1. Stored scenes with dangling references must
  still parse. Note that `PlacedItemSchema` is non-strict and strips unknown keys; that is why the capability guard
  (§2.3) is mandatory.

### 2.3 `capabilities.ts`
- `modular-v1` is appended to CV3's array. PR #66 (CV3-01a..03, `feature/cv3-01-03`) ships
  `['custom-furniture-v1']`; CV3-04 adds `custom-furniture-v2` in a later PR. Re-read the array on the `main` MOD-1a
  branches from; MOD only appends.
- `requiredSceneCapabilities(scene: Pick<SceneDocument, 'items' | 'kitchenRuns' | 'compositions'>)` adds
  `modular-v1` when `compositions` is non-empty or any item has `compositionId`. Order is stable, following the array.
- New `SCENE_CAPABILITY_FLAGS: Record<SceneCapability, FeatureFlagKey>`:
  `{'custom-furniture-v1': 'CUSTOM_FURNITURE_ENABLED', 'modular-v1': 'MODULAR_ENABLED'}`, plus
  `'custom-furniture-v2': 'CUSTOM_FURNITURE_ENABLED'` once CV3-04 is on `main`. Every CV3 key maps to CV3's flag,
  and the "every capability has a flag" test catches a missing entry. `FeatureFlagKey` is a
  string-literal union exported from the same file. A test asserts every capability has a flag.

## 3. Engine (`packages/scene-engine`)

### 3.1 New `src/compositions.ts`
Pure functions with no I/O. Angles are in radians and normalised to (−π, π]. The frame and join maths follow
MOD-00 §3.2, and the reference implementation is `tools/modular-survey/joins.py`, which is ported and tested against
the MOD-0 joins summary.

| Export | Contract |
|---|---|
| `ModularCatalog` | `ReadonlyMap<systemId, {status, vendorId, currentRev, revisions: ReadonlyMap<rev, payload>, mapping: ReadonlyMap<\`${moduleKey}\|${finishKey}\`, {productId, variantId: string \| null}>}>` |
| `modularCatalogOf(source)` | Builds the map; each payload is parsed with the schema, and an invalid revision is dropped and reported. |
| `effectiveFinish(comp, module)` | `module.finishKey ?? comp.finishKey` |
| `normaliseComposition(comp)` | Clears overrides equal to the group finish, and promotes the key when every module overrides to the same one (MOD-00 §4.1). It is idempotent. |
| `layoutComposition(comp, rev)` | `{ok: true, transforms: Map<itemId, {x, z, rotationY}>}` or `{ok: false, reasons: string[]}`. Reads only `rev`. |
| `compositionBounds(comp, rev)` | Group rectangle in world x/z plus a per-member oriented box from the frozen footprints. |
| `presetToComposition(rev, presetKey, finishKey, mapping, ids)` | `ids` is a minting callback, so the result is deterministic in tests. |
| `appendModule`, `removeModule`, `swapFinish`, `setModuleFinish`, `diffForReconfigure` | As in MOD-00 §4.2 (rev 2.3 rules: `swapFinish` returns `{comp, skipped}`, null-override refusal, the first mapped finish for an unmapped module). |
| `structuralCompositionIssues(scene)` | The catalogue-free checks (§3.2); also used by `placementCount`. |
| `compositionIssues(scene, catalog, baseline?)` | Every `COMPOSITION_*` code with its new/unchanged severity (§3.2). |
| `modularBaselineOf(stored, catalog \| null)` | Mirrors `customFurnitureBaselineOf`. |
| `changedCompositions(stored, scene) → string[]` | Composition ids whose structural identity changed or that are new. Drives the flag rule. |

**Layout algorithm:**
1. Find the anchor module. `anchorItemId` not among the modules → reason `anchor`.
2. Build the attach graph. Every `toItemId` is a module of this composition. Every `(itemId, connectorKey)` is used
   at most once across all `attach.connector` and `toConnector` values. Exactly one module has no `attach` (the
   head). The undirected graph is connected, acyclic and of degree ≤ 2, so it is a path; a head with two children
   (one per side) is allowed. Otherwise reason `chain`.
3. Place the anchor at `{position, rotationY}`.
4. Walk the chain both ways using the join maths. Join parent and child in the declared direction, and use the inverse transform when walking towards the head.
5. A same-side join, a profile mismatch or an unmatched `mates` is reason `polarity`. An unknown key is reason `key`.

### 3.2 Validation codes (`IssueCode` += …)
The codes, conditions and severities are those in MOD-00 §4.3 (rev 2.3), with an unknown finish key under
`COMPOSITION_INVALID`.

They split into two groups:
- **Catalogue-free** (`structuralCompositionIssues`): `COMPOSITION_UNKNOWN`, `COMPOSITION_DUPLICATE_ID`,
  `COMPOSITION_MEMBER_MISMATCH`, `COMPOSITION_MEMBER_INVALID`, the shape part of `COMPOSITION_INVALID` (reasons
  `anchor` and `chain`, §3.1 steps 1–2), and the count limits (> 4 compositions is impossible by schema; > `maxModules` needs the catalogue).
- **Catalogue-dependent:**
  - `COMPOSITION_SYSTEM_UNKNOWN` / `UNAVAILABLE`, `REVISION_STALE` / `RETIRED`;
  - key and polarity reasons, `FINISH_MISMATCH`, `MEMBER_MISSING`;
  - `LAYOUT_MISMATCH` (1 mm, 0.001 rad), `SELF_OVERLAP` (> 1 cm, on oriented boxes, touching faces excluded),
    `OPEN_END`, `UNEVEN_FLOOR`.

`COMPOSITION_MEMBER_INVALID` refuses members that carry any CV3 field (`config`, `runId`, `slot`, `runOffset` as of
CV3-03; the CV3 predicate is the source of truth). CV3's `isCustomFurnitureItem`
(today in `apps/web/src/editor/editor.store.ts:773`) moves to `packages/scene-engine/src/customFurniture.ts`, is
exported, and the web re-imports it. Members also may not have `parentItemId` or an anchor other than FLOOR.

**New vs unchanged:**
- **Identity:** `compositionIdentityOf(comp, scene)` is a stable JSON of `{id, systemId, systemRev, finishKey,
  anchorItemId, modules[{itemId, moduleKey, effectiveFinish, attach}]}` plus each member's `{id, productId,
  variantId, compositionId}`. It is computed after `normaliseComposition`. Transforms are excluded.
- An issue whose `(code, compositionId)` pair is already in the baseline for an unchanged composition gets the
  "Unchanged" severity. Otherwise it gets "New / changed".
- The baseline stores the **new-severity code**. Severity is chosen first, then the code (so `REVISION_STALE` in the
  baseline yields `REVISION_RETIRED` when unchanged).
- Structural BLOCKs stay BLOCK in both cases (MOD-00 table).
- **Layout codes are transform-aware** (refinement of MOD-00 §4.3). `LAYOUT_MISMATCH` and `SELF_OVERLAP` get the
  New/changed severity (BLOCK) when the composition is new, or when the group `position`/`rotationY` or any member's
  x/z/rotationY differs from the stored scene. Otherwise a moved-apart group would save with warnings and still
  count 1. The flag rule (`changedCompositions`) still ignores transforms, so a moved group stays saveable with the
  flag off as long as it lays out correctly.

**Wiring in `validateScene`:**
- `ValidationOptions` += `modular?: ModularCatalog` and `previousModular?: ModularBaseline`. It falls back to
  `previousModular.catalog`, as CV3 does with templates.
- The structural checks always run. The catalogue checks run when a catalogue is present.
- The call goes next to CV3's `customFurnitureIssues` / `templateIssues` call (validation.ts:799 on CV3 HEAD).
- With no catalogue (the 1a API provider is empty), a composition gets `COMPOSITION_SYSTEM_UNKNOWN`: BLOCK when new or
  changed, WARNING when unchanged. That is correct for 1a, because no system exists yet.

**Item rules:**
- `ITEM_OVERLAP` is skipped between two members of the same composition **only when that composition was laid out
  on this validation without `LAYOUT_MISMATCH`**. `COMPOSITION_SELF_OVERLAP` covers that case. Without a catalogue
  (1a, or the revision not loaded), members are checked pairwise as ordinary items.
- Room boundary, walls, openings, walkway and overlap with non-members still run per member.

### 3.3 Group exclusions
Composition members are skipped by `reprojectWallItems`, `repairDetachedWallItems`, `pinFixedItems` and
`settleOnFloor`'s per-item clamp. Each gets a one-line `compositionId` check and a test. The group operations replace
them in MOD-3. Until then the web never produces members.

### 3.4 `validateModularRevPayload(payload) → string[]`
- **Keys and size:** keys are unique per array, every chain/preset key resolves, and the serialised payload is ≤ 32 kB.
- **Connectors:**
  - they sit on their declared face within 5 mm (LEFT x = −w/2, RIGHT x = +w/2, FRONT on z = +d/2 at x = ±w/2);
  - FRONT has `mates`;
  - OTTOMAN has no connectors and `free: true`.
- **Presets:** every preset lays out with `layoutComposition` without reasons and without self-overlap.

This is used by MOD-1b's revision insert and by the fixtures.

## 4. Counting, filtering, payload

### 4.1 `placementCount` (customFurniture.ts:341 on CV3 4e708d8b; MOD extends it in place)
- A composition with **no structural issue** (§3.2, catalogue-free) counts as **1**, and its members are free.
  Members are exactly the items listed in `modules[].itemId` whose `compositionId` equals the record id. An item
  with a `compositionId` but no listing counts 1.
- Otherwise each member counts 1.
- **Change from MOD-00 §4.5 wording ("no BLOCK on that save"):**
  - The counter must stay catalogue-free, because the web counters call it.
  - The catalogue-dependent BLOCKs still refuse a new or changed composition at save, so a fake system cannot be
    saved quota-free.
  - A stored composition whose system was later hidden still counts 1, which is intended.
- The 400-item cap (`MAX_SCENE_ITEMS`, raw `items.length`) is unchanged; 4 × 8 members fit inside it.

### 4.2 `filterSceneItems` (sceneFilter.ts:9)
- **Input type:** widened to `Pick<SceneDocument, 'items' | 'kitchenRuns' | 'compositions'>`.
- **When any member is removed:** the composition record is dropped and `compositionId` is stripped from the
  survivors.
- **When no member is removed:** the record is kept, also when it has issues.
- **Ordering:** this runs after CV3's slot cascade, so a member removed by that cascade also triggers the drop.
- **Share view:** `toPublicDesign` and the public web view ignore `compositions` until MOD-3; members render as plain
  items. A test asserts that a filtered share scene still parses with `SceneDocumentSchema`.

### 4.3 Payload test (`packages/scene-schema/src/payload.test.ts`)
All numbers in bytes; target = `0.9 × DESIGN_BODY_LIMIT` = 0.9 × 196,608 = **176,947 B**.
- **Fixture:** start from the CV3 worst-case fixture (149,759 B, 200 placements). Replace 4 of its ordinary
  placements with 4 compositions × 8 members, so the scene still has 200 placements and +28 net items (MOD-00 §4.5).
  - Ids as the editor writes them (uuid, as in CV3's fixture); members carry `compositionId` and a non-null uuid
    `variantId`.
  - Records use 40-char keys; every module has an override and an `attach`.
- **Assertion:** `JSON.stringify` length ≤ 176,947 B.
- **If it fails:** lower the caps first (MOD-00 §4.5). The measured number is recorded in the validation doc.
- **Estimate** (review measurement): one record with uuid ids ≈ 2,990 B, so 4 records ≈ 12.0 kB; net +28 items;
  total ≈ 171.5 kB, about **5 kB headroom**.

## 5. API (`apps/api`)
- **Env:** `MODULAR_ENABLED: bool.default(false)` in `config/env.schema.ts`, beside `CUSTOM_FURNITURE_ENABLED`.
- **Catalogue provider:**
  - `ModularCatalogProvider` is an injectable interface with
    `forScene(scene, stored?, productFilter?) → Promise<ModularCatalog>`. `productFilter` is the same filter
    `catalogFor` already takes (sharing passes its published ids), so the mapping can be limited to products the
    reader may see (MOD-00 §4.3, §7) without changing the interface in 1b.
  - It reads only the pinned `(systemId, rev)` pairs of the stored and submitted scenes. Revisions load whatever
    the system status is (status is a separate field), so an unchanged composition on a HIDDEN system still lays out.
  - 1a binds `EmptyModularCatalogProvider`; MOD-1b replaces the binding.
  - `SceneCatalogue` (designs.service.ts:70) += `modular`, and `catalogFor` fills it.
- **Feature flags, per feature:** `assertCustomFurniture` (:444) becomes `assertFeatures(stored, scene)`.
  - It has one explicit check per capability. A test asserts that every key in `SCENE_CAPABILITIES` has a check.
  - CV3 keeps its existing changed-detection (`changedCustomFurniture`) and its `CONFIG_REQUIRED` refusal; MOD uses
    `changedCompositions`.
  - A changed feature whose flag is off → 422 `FEATURE_DISABLED {feature}`.
  - Unchanged content, including transform-only moves, passes the flag rule with the flag off. A moved group still
    needs its system revision to lay out: with no system loaded (the 1a empty provider) it is refused 422
    `COMPOSITION_SYSTEM_UNKNOWN` (part 1 review M1); an unmoved one saves with a WARNING.
  - **Composition refusals (implementation decision):** on **save**, every BLOCK `COMPOSITION_*` issue becomes 422
    with that code (fixed order, details `{compositionIds, itemIds ≤ 10}`), like CV3's `CONFIG_*`. **Check** never
    throws on them: it returns the full validation so the configurator can list every issue.
  - The provider is called only when the submitted or stored scene has compositions or a `compositionId`; otherwise
    `modular` is an empty Map (still passed).
- **`evaluate`** (:642) passes `modular` and `previousModular: modularBaselineOf(stored, modular)` to `validateScene`.
- **Features object:** `DesignDetail.features` += `modular: boolean`, and the share payload's `features` gets the same
  field.
- **Copy-invite refusal** (sharing.service.ts:241): per feature. The `requiredSceneCapabilities(scene).length > 0`
  test becomes per-capability checks; CV3's template-product query stays. A scene needing `modular-v1` with the flag
  off → 422 `FEATURE_DISABLED`.
- **Sharing:** sharing.service.ts:130 already calls `filterSceneItems`. It gets the widened behaviour (§4.2), and a
  test covers it.
- **OpenAPI:** the 422 descriptions list the `COMPOSITION_*` codes and `FEATURE_DISABLED {feature}`. The generated
  client is regenerated.
- **Order inside `save`:** unchanged, with MOD's work slotted into existing steps. Capabilities → features →
  `assertItemCount` → catalogue → quota (`placementCount`) → `evaluate` → compare-and-set.

## 6. Web (`apps/web`), minimal
- **Counters:** already on `placementCount` after CV3 (usePlaceProduct.ts:41, CatalogSheet.tsx:98/:122,
  editor.store.ts:798). There is no new call site; a test asserts a composition counts 1.
- **Capability:** `SUPPORTED_SCENE_CAPABILITIES` does **not** gain `modular-v1` in 1a, so a design with compositions
  opens read-only. `missingSceneCapabilities` (editor.api.ts:229) widens its input to include `compositions`, so a
  scene whose only modular content is the record is detected. A test asserts both.
- **`?compose=` budget recomputed** for MOD-00 §5.3 at 40-char keys:
  - 8 × (40 + 40 + ~8) + ~120 ≈ 0.82 kB of JSON;
  - ≈ 1.1 kB as base64url, under 1.5 kB;
  - the codec itself ships in MOD-3.

## 7. Tests (each with file)
- **scene-schema** (`modular.test.ts`, `capabilities.test.ts`, `payload.test.ts`):
  - limits, `.strict()`, the 40-char id;
  - FRONT requires `mates`;
  - stored scenes with dangling `compositionId` parse;
  - the capability set for each scene shape, and every capability has a flag;
  - the measured payload.
- **scene-engine** (`compositions.test.ts`):
  - **Layout:** port the 7 MOD-0 join tests (A–G) as fixtures from `MOD-0-survey.json` footprints. Positions must
    match `joins.py` output within 1 mm.
  - **Polarity:** RIGHT↔RIGHT and LEFT↔LEFT are refused; FRONT with a wrong `mates` is refused.
  - **Chain shape:** connector reuse refused; a head with two children accepted; `toItemId` outside the composition
    and a missing anchor refused (structural).
  - **Anchor:** walking both ways from a mid-chain anchor gives the same transforms as from the head.
  - **Normalisation:** idempotent; promotion.
  - **Finish helpers:** `swapFinish` partial coverage and `skipped`; `setModuleFinish` null refusal; append/remove;
    `diffForReconfigure` keeps ids and finishes.
  - **Generator:** random valid chains (≤ 8) over the Bagley fixture revision give no self-overlap > 1 cm.
- **scene-engine** (`validation.test.ts`):
  - every `COMPOSITION_*` code in both severities;
  - a redundant override is not a change;
  - a transform-only move is unchanged for the flag rule, but a member moved out of layout gives BLOCK
    `LAYOUT_MISMATCH`, and a whole-group move that keeps the layout gives no issue;
  - `REVISION_STALE` baseline → `REVISION_RETIRED` when unchanged;
  - `ITEM_OVERLAP` is exempt only within one composition laid out without mismatch, and not without a catalogue;
  - no catalogue → `SYSTEM_UNKNOWN` severities.
- **scene-engine** (`customFurniture.test.ts` / `sceneFilter.test.ts`): `placementCount` (valid = 1, structurally
  invalid = per member, mixed with a CV3 run and slot guests); filter drop/strip incl. the slot cascade.
- **API** (designs/sharing e2e or service tests):
  - **Flags:** each flag on and off, for save, check and copy invite.
  - **Saveable without the flag:** an unchanged composition and (with a fixture provider) a transform-only move, with
    the flag off; with the empty provider a moved group is refused `COMPOSITION_SYSTEM_UNKNOWN`.
  - **Refused:** a new composition with the empty provider gives 422 with `COMPOSITION_SYSTEM_UNKNOWN`.
  - **Capability:** a missing header gives 409 `SCENE_CAPABILITY_REQUIRED`.
  - **Responses:** `features.modular` in GET and share; the share filter strips members.
- **Web:** the counter treats a composition as 1, and a design with `modular-v1` opens read-only.

## 8. Delivery
- **Branch:** `feature/mod-1a` from the `main` that contains CV3-01a + 01b.
- **Implementation:** by Codex or a Claude implementation agent, per AGENTS.md.
- **Reviews:** code, API and security reviewers, then an architect check of the final diff against this spec.
- **Validation doc:** `MOD-1a-validation.md` with the commands run and the measured payload.
- **Commits:** local only; no push or PR without the owner's go.
- **Checks:** `pnpm -r typecheck`, scene-schema/engine unit tests, the API designs/sharing suites on the e2e DB
  (`keyif_catalog_e2e`, Redis DB 6), and the web unit tests. No live, R2 or production DB access.

## 9. Risks
| Risk | Mitigation |
|---|---|
| CV3 line refs drift before merge | Re-verify on the merged `main`; this spec names functions, not only lines. |
| Payload headroom ~5 kB (176,947 B target) | Measured gate; lower caps (4 → 3 compositions) before anything else. |
| `ITEM_OVERLAP` exemption hides real overlaps | Exemption only within one composition; `SELF_OVERLAP` on oriented boxes; generator test. |
| Old web drops `compositions` (non-strict item schema) | Capability guard 409 on save; web read-only until MOD-3 declares the capability. |
| Structural-only counter undercounts | Catalogue BLOCKs refuse new/changed compositions at save; caps 4 × 8. |

## 10. Review disposition (rev 1 → rev 2)
| Finding | Change |
|---|---|
| 1 MAJOR moved-apart members stay quota-free with warnings | §3.2 transform-aware layout codes (BLOCK when transforms changed); `ITEM_OVERLAP` exemption only after a clean layout; MOD-00 §4.3 refined |
| 2 MAJOR payload numbers | §4.3 byte units against 176,947 B; fixture replaces 4 placements; uuid ids; ≈ 171.5 kB |
| 3 `isCustomFurnitureItem` in web | §3.2 moved to scene-engine |
| 4 chain rule | §3.1 step 2 path rule, connector reuse; tests |
| 5 structural anchor/toItemId | §3.2 structural group |
| 6 baseline code | §3.2 new-severity code stored |
| 7 provider filter | §5 `productFilter`; revisions load regardless of status |
| 8 member definition | §4.1 |
| 9 share view | §4.2 ignores `compositions` until MOD-3; parse test |
| 10 `assertFeatures` | §5 explicit per-capability checks; copy-invite keeps template query |
| 11 `missingSceneCapabilities` | §6 widened |
