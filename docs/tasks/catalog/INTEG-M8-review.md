# INTEG-M8 independent review

Reviewed: `integrate/mobile-m8` at 3a8bc24 (worktree `scratchpad/wt-m8`), against `integrate/mobile-m7` (b1a211c), `feature/mobile-m8` (9eab313)
and `origin/main` (7f7b5ed). Date 2026-10-29. Branch not modified (this file is the only change, uncommitted).

## Verdict: CHANGES REQUIRED (one functional defect in the hand-ported editor; everything else holds)

The integration is careful and the evidence in INTEG-M8-validation.md holds up: I re-ran typecheck, lint, all unit suites, the migration
chain runner, `api-client check`, a Swift typecheck of the hand-merged file and a 10-file e2e subset on my own scratch resources, and found
no discrepancy with the record. The one thing that is not right is a leftover M8 rule in `replaceCaptured` that contradicts main's
CV2-07b anchor model (finding 1). It is a small fix and should land before the PR.

## What I ran (all green unless stated)

| Check | Result |
| --- | --- |
| `pnpm typecheck` (all workspaces) | exit 0 |
| `pnpm lint` (`eslint . --max-warnings 0`) | exit 0 |
| `pnpm test` (all unit) | exit 0; counts identical to the record (api-client 13, scene-schema 137, scene-engine 622, catalog-manifest 255, api 462, web 936, worker 397, mobile 1173) |
| `CHAIN_BASE_REF=origin/main test:migration-chain` | S1 42, S3 35, S2 36 to 42, **S6 207 rows identical**, S4 drift clean, S5 36 untouched; S2b retired-skip |
| `pnpm --filter @keyif/api-client check` | clean (`git status` clean afterwards) |
| `swiftc -typecheck` (iphoneos SDK, arm64-apple-ios17) of the 18 Swift files that do not import ExpoModulesCore, incl. `RoomCaptureHost.swift`, Release and `-D DEBUG` | 0 errors. `CapabilitiesModule.swift` (needs Expo) not compiled. XCTest files not run |
| `DetectorReleaseGuardTests.py` | OK |
| e2e subset on `keyif_rev_m8_e2e` (fresh `db:deploy` 42/42, `pnpm seed`, worker on Redis 15): capture, captured-edits, captured-retype, room-edit-guard, rooms, sharing, capture-categories, room-capture-validation, proxy-templates, structure-openings | 10 files, 105 passed, 1 skipped |

Scratch resources used and removed: database `keyif_rev_m8_e2e`, Redis DB 15, bucket `keyif-rev-m8`, the worker process, and the runner's own
`chain_*` databases (dropped by the runner). Nothing of `keyif_mobile*`, `keyif_editor`, `keyif_catalog*`, ports 3000/5173/8081/3100/5273/8082 or
other worktrees was touched.

Not run: web Playwright, mobile Maestro/native build, the other ~35 api e2e files, Python tools, XCTest.

## Findings

### 1. [Should fix before PR, functional] Replacing a scanned item rejects the products the catalogue offers (anchor model mismatch)

- `apps/web/src/editor/editor.store.ts:1531` (`replaceCaptured`): `product.anchorType !== effectiveAnchor(object)` returns `null`.
- `apps/web/src/editor/buildPlacedItem.ts:25`: the new item's anchor and placement come from `product.anchorType`.
- `apps/web/src/editor/sheets/CatalogSheet.tsx:66` sends `allowsAnchor` (main's CV2-07b D8) and `:127` turns the `null` into the generic `common.error` text.

Main's catalogue lists every product whose **category rule allows** the anchor (`allowsAnchorSql`, `apps/api/src/catalog/placement.ts:20`), and main's own
`replaceItem` accepts it with `allowedAnchorsOf(product).includes(item.anchor)` and keeps the item's anchor. M8's `replaceCaptured` still uses M8's old
exact-match rule (M8 filtered with `anchorType`), and the merge replaced the filter but not the store rule.

Failure scenario: a wall-mounted TV is scanned (`electronics.television`, effective anchor WALL). Replace opens at `televizyon` with `allowsAnchor=WALL`.
Category `televizyon` is `default SURFACE, allowed [WALL, SURFACE]` (v2; the new alignment migration even sets this on fresh databases), so most TVs
have `anchorType = SURFACE`. The user picks one that the list showed; `replaceCaptured` returns `null` and the sheet shows a generic error. The same
happens for any category with several allowed anchors whose product default differs from the scanned anchor. The existing unit test for the `anchor`
case (`capturedEdits.ui.test.tsx`, "success / anchor / quota / gone") only covers a product whose allowed set excludes the scanned anchor, so it cannot see this.

Fix (small): in `replaceCaptured` use `allowedAnchorsOf(product).includes(effectiveAnchor(object))` and build the item with the scanned anchor
(`buildPlacedItem(room, scene, { ...product, anchorType: effectiveAnchor(object) }, pose)`), so the item gets the anchor of the place where the scan stood.
Add a test with a product `anchorType: 'SURFACE', allowedAnchors: ['WALL','SURFACE']` replacing a WALL scan. Also give the three failure causes
(anchor, quota, object gone) distinct notices instead of `common.error` (`CatalogSheet.tsx:127,137`); `editor.replaceAnchorRefused` already exists.

### 2. [Suggestion] Replacement bypasses main's wall-mount refusal (acknowledged in the record, section 6)

`replaceCaptured` -> `buildPlacedItem` clamps the item along the nearest wall and never calls `wallMountRefusal` (`editor.store.ts:1781`, `:2172` are the paths
that do). With the finding 1 fix a WALL product wider than every wall can now be placed. Scene validation will flag the overlap, but the user gets no
`editor.mount.noWall` reason. Cheap guard: call `wallMountRefusal(product, product.categorySlug, size, room.ceilingHeight, { walls })` first when the
effective anchor is WALL. Not blocking.

### 3. [Suggestion, pre-deploy step] Verify M8-20 against real live data, not only against a migrations-only base

`apps/api/prisma/migrations/20261013150000_capture_categories/migration.sql` sorts before the already-applied catalogue v2 migrations. On live it will run
out of order and is "no-op" only if live categories/rules look like the S2 base. The chain proves this for a migrations-only database. Two live-data cases
the runner cannot see:

- Lines 71/119/137: it inserts `calisma-odasi` (and children) under `mobilya` when `mobilya` still exists and holds no products. v2 (`20261022101000_catalog_v2_tree`,
  lines 515-518) deletes `mobilya`/`masa-sandalye`/`calisma-odasi` only if nothing references them (`category_fields`, placement rules, products); otherwise it sets
  them HIDDEN. A HIDDEN-but-kept `mobilya` without products would let M8-20 add an ACTIVE `calisma-odasi` back into the live tree.
- Placement rules are created for any listed category that has no rule row. If an admin deleted a rule on live, M8-20 resurrects the M8 value (and the
  alignment migration then moves 8 of them).

Suggested check (read-only, on the manual backup that precedes the deploy): restore it to a scratch database, run `migrate deploy`, and diff `categories`
and `category_placement_rules` before/after; expect zero changed rows. The record already restored a database at M7 state; doing the same with the real backup
closes this.

### 4. [Nit] `copyDocument` of a CAPTURE room leaves `source = CAPTURE`, `captureStatus = null`, no scanned objects

`apps/api/src/rooms/rooms.service.ts:462` (called by design-share accept, `sharing.service.ts:232`) and `:278`
(`changed = existing.source === RoomSource.CAPTURE && fingerprint differs`). The recipient's first geometry edit of the copied room queues the worker's capture
checks on a room that has no scanned objects, so the mobile list can show the "check" badge (`NEEDS_USER`) for a room they never scanned. Handled gracefully
(no crash path found), and the record lists the stale `capturedEdits` in the same area as untested. Consider skipping the `changed` branch when
`document.capturedObjects.length === 0`. Not blocking.

### 5. [Nit] Formatting slip in the rewritten e2e

`apps/api/test/capture.e2e.ts:421`: `).toBe('VALIDATION_FAILED');    // Since PR #19 ...` the comment starts on the previous statement's line. Run prettier on that file.

### 6. [Info] Licence and data scan

- GLBs: 34 files in `seed/proxy-meshes`, all in `sources.json`, all covered in `seed/assets/LICENSES.md` (16 reused seed files + 18 new Kenney Furniture Kit, CC0 1.0,
  scale factors recorded). Embedded `asset` block has only the glTF-Transform generator, no copyright strings, no images/textures. Good.
- New dependencies: none. Only `@keyif/scene-engine` as a workspace dependency of the worker. Python tools pin NumPy (BSD), OpenCV (Apache-2.0), Pillow (MIT-CMU), server-side, not shipped.
- The A-track manifests reference ABO (CC BY 4.0 in `run-a05c.py`) and "LicenseRef-Meta-SAM" (Meta SAM 3D licence, custom, not GPL/AGPL) for SAM output; the
  assets themselves are not in the repo. Worth the owner's licence decision before any SAM-derived asset ships (already a tracked item).
- M8 history (106 non-merge commits not in main/M7): no image/video/model-weight/archive/key blobs (checked by extension over every blob reachable only from M8), no secrets matched
  (API key, token, private key, AWS, GitHub patterns), no emails besides `owner@example.com`/`test@test.local` fixtures, no phone numbers or addresses.
- PII/infra paths (low): the A-04/A-08 manifests (`docs/tasks/mobile/A-04-*.jsonl`, `A-08a-evidence-reconciliation.json`, 1.9 MB) and some tool docs contain absolute paths
  such as `/home/ulas/catalog-assets/...`, `/Users/ulasctmac/projects/...`, and the `ssh ulas@ai-server` alias. They name the owner's account and the server alias but no
  data, host address or credential. No path into `~/renoda-veri` content, no frame/video names. Acceptable in a private repo; strip them if the repo is ever made public.
- The two real floor plans in `apps/mobile/src/capture/__fixtures__/field` are M7's (owner consent recorded in their README), unchanged by M8.

## Verified, no finding

### Editor port (nothing from main lost)
I compared every changed editor file against `integrate/mobile-m7` and read all removed lines.

- `PlacedItemMesh.tsx` (217 deleted lines): the inline toolbar moved into M8's `FloatingSelectionToolbar`; main's buttons (rotate, angle, height, variant, light with the
  three bulb states, spot angle/recess, `MountSwitch`, surface re-pick, replace, delete) are all present and ordered as before. Drag-handle and `toolbarPosition` store
  state are intact. `Draggable`: only pointer-ownership lines were added; main's per-anchor drag math, wall snap on drop and `moveItem` stay.
- `editor.store.ts`: `addItem` is main's again (wall-mount refusal, `defaultWallMountHeight`, SURFACE pick). `removeItem` keeps main's guest cascade and now also unlinks
  `replacedByItemId`. `setDragging`/`cancelDrag` keep main's drag spots and notice. Read-only is deny-by-default (`VIEWER_ACTIONS` allowlist, `editor.store.ts` ~line 1152):
  every new captured action is guarded automatically.
- `CatalogSheet.tsx`, `EditorShell.tsx`, `editorShortcuts.ts` (main's read-only/picker/delete guards run before `handleCapturedKey`), `EditorPage.tsx`, `EditorMenu.tsx`,
  `StyleSheets.tsx`, `StructuresTab.tsx`, `FloorPlanView.tsx`, `Viewport.tsx`, `RoomShell.tsx`: only additive M8 hunks over main. `usePlaceProduct` still handles `place`; the
  deep link only runs when `place` is absent, and both consumers strip `panel`/`focus`.
- Mobile editor links: `place` is kept; `panel`/`focus` are validated (`isValidEditorPanel`, UUID) before reaching the URL; the login `returnTo` string is built correctly.
- Tests adapted to main's behaviour (`Draggable.ui.test.tsx` ceiling case, `CatalogSheet.test.tsx`, `capturedEdits.ui.test.tsx`, `RoomGeometryGuards.test.tsx`,
  `editor.store.test.ts`) assert the same things on the new API; none was weakened. The old M7 assertion that capture rejects an opening `id` was replaced by two
  stronger tests (see below).

### Mobile
M7-05 accessibility and M8 capture v2 both survive: `ListRow` (subtitle + meta + label-in-name), rooms tab (`openNamed` label, 44 pt targets, `maxFontSizeMultiplier`, the
new check badge), `capture.tsx` live-region error plus M8 consent versions, `scan-summary` hidden plan wrapper. All 1173 jest tests pass. i18n: no key lost in web or mobile
(en/tr), only the intended consent-text changes; the `_one/_other` plural keys in en are expected.

### RoomCaptureHost.swift
The only difference to M8 is the added line 394 (`UIAccessibility.post(.announcement, statusLabel.text)` after the processing text); M7's second announcement (line 545) and
M8's DEBUG detector branch, `frozenLiveRoom` and `placementWalls` are intact; no conflict markers anywhere in the tree. It typechecks against the iOS SDK in Release and DEBUG.

### Main's guards
`apps/api/src/{sharing,designs,products,catalog,admin}` moderation, publicShare (`takenDown`), surface/opening spec integrity migrations and the worker `pipeline.ts`
(`assertObjectAssetTarget`, `fullGlbObjectKey`) are byte-identical to the M7 integration, except M8's proxy-mesh controller/import additions. The public share payload still omits
`capturedObjects` (sharing e2e passes). `admin-product-moderation.service.ts` keeps main's SURFACE-aware readiness; the leaf rule is contained in it.

### Capture API and opening ids
`POST /rooms/capture` calls `create` -> `buildOpenings(polygon, input)` with the default empty `existingIds`, so every opening gets `randomUUID()`
(`rooms.service.ts:689-715`, `:443`). A client id can never name another room's or user's opening: on capture the set is empty; on `PATCH /rooms/:id` the set is built only
from the caller's own room document (`:217`, after an owner-scoped `findFirst`), and `usedIds` blocks duplicates. Structure openings use the same pattern. Captured
objects, raised areas, ceiling areas and structures also get server ids (`captureIds`, `:783`), and capture objects still reject client ids (e2e). New e2e checks that
`room_openings` rows and the document never keep `client` and that a second capture sending the first room's opening id gets a new id while the first room keeps its row.
Other server paths (CAS update on `updatedAt`, retype, confirm-check row lock) are owner-scoped by `userId` in the query. e2e: pass.

### Alignment migration `20261029100000_capture_rules_align_v2` and S6
- The statement only UPDATEs `default_anchor`/`allowed_anchors`/`updated_at`; every row is matched by slug and by the full M8-20 value (`default_fixture = 'NONE'`, anchor, and the
  allowed set in stored order), so edited rows and rows already at v2 are untouched. No DELETE/DROP. The casts (`text` to `"AnchorType"`, `text[]` to `"AnchorType"[]`) work (deploy of 42/42).
- Live is at main state and gets M7 then M8: M8-20 inserts nothing there (see finding 3 for the data caveat) and the guarded UPDATE matches 0 rows. On an empty database the 8 rows end identical to the upgraded path.
- Runner S6: compares `categories` and `category_placement_rules` between the S1 (empty to head) and S2 (base to head) databases by slug over all columns except ids/timestamps, both
  directions, and exercises the guard in a rolled-back transaction (exact M8 value moves, edited value stays). It passed here with base `origin/main` (207 rows). Limits: it is skipped
  when S1 or S2 does not run (no base ref), and it covers only these two tables.
- Immutability (S5) shows no existing migration was edited; S4 drift clean.

### Capture-to-catalogue mapping
`CAPTURE_CATEGORY_SLUG` (`packages/scene-schema/src/taxonomy/catalog.ts`): `tables` -> `masalar`, `office` -> `ofis`, desks -> `calisma-masasi` (child of `masalar`), office chair ->
`calisma-koltugu` (child of `sandalyeler`). All mapped hyphenated slugs exist in `seed/catalog.json` (the spec checks all of them plus parent order); `ofis` and `masalar` are v2 top-level
branches, so the replace sheet opens on a real branch. The retired `masa-sandalye`/`calisma-odasi` are no longer referenced anywhere in the mapping. Unmapped keys map to `null`
(no branch), not to a wrong one.

### Other
- `ensureBucket` is now shared and R2-tolerant (501/`NotImplemented` logged); the policy adds `proxy-meshes/*` to `products/*` only. `importProxyMeshes` is dry-run capable, takes `--admin`, requires `--yes` in production and validates before any upload.
- `packages/api-client` regenerated output equals the merged API.
- Eslint override is scoped to `tools/catalog-assets/**/*.mjs`.
- Small behaviour change worth knowing: `raisedAreas.ts`/`ceilingAreas.ts` now compare headroom with `1.8 - 1e-9` instead of `1.8` (float tolerance for decimal cm). Harmless, but it touches main's rules.

## Required before approval
1. Fix finding 1 (anchor rule in `replaceCaptured`, with the SURFACE-default TV test and distinct failure notices).

## Recommended
2. Finding 3: dry-run the migrations on a restored live backup before the deploy.
3. Findings 2 and 4 as follow-ups or in the same fix commit; finding 5 is a prettier run.

CHANGES REQUIRED

## Verification of the fixes (0a42671; fix commit c71953d)

Date 2026-10-29. Same worktree, same scratch-resource rules (database `keyif_rev_m8_e2e`, Redis 15, bucket `keyif-rev-m8`, my worker; all removed afterwards).

| Finding | Status | Evidence |
| --- | --- | --- |
| 1 anchor model in `replaceCaptured` | Fixed | `capturedReplaceRefusal` (`editor.store.ts`) now requires `allowedAnchorsOf(product).includes(effectiveAnchor(object))`; the item is built with the scanned anchor (`{ ...product, anchorType: anchor }`). `CatalogSheet` shows the specific key (`editor.replaceAnchorRefused`, `editor.placementLimit`, `editor.no3dModel`, `editor.surface.bundleRefused`, `editor.mount.*`), falling back to `common.error` only when the object is gone. New store tests: SURFACE-default TV with `allowedAnchors [WALL, SURFACE]` replaces a WALL scan; floor-only product refused; quota, bundle, no model, unknown id. The old `anchor` UI test now expects `editor.replaceAnchorRefused` instead of `common.error`. |
| 2 wall-mount refusal | Fixed | For a WALL scan the helper calls `wallMountRefusal` with the local ceiling at the scan; tests cover `noWall`, `tooDeep`, `needsVariant`. Same function and no `hasWallVariant`, exactly as main's `addItem`. |
| 4 share copy checks | Fixed | `rooms.service.ts` `scannedByUser = captureStatus !== null \|\| capturedObjects.length > 0`; unit tests: a copy (no status, no objects) queues nothing and does not set `PENDING`; a pre-M8 scan with objects is still checked. The e2e still passes. |
| 5 formatting | Fixed for the cited lines | The comment now sits on its own line and the call is wrapped. `prettier --check` still warns for the whole file (M7's version was clean; the other M8 additions in it are not). Not in CI, cosmetic. |
| 3 live rehearsal | Coordinator's | Not part of this verification. |

Checks run: `vitest src/editor` (66 files, 771 passed), `vitest src/rooms` in the api (4 files, 32 passed), web and api typecheck clean, eslint over the touched web/api paths clean, api e2e `capture`, `rooms`, `room-edit-guard`, `captured-edits`, `sharing`, `room-capture-validation` on a fresh seeded scratch database (all pass; `room-edit-guard` needs the worker running, as in CI).

### Is `needsVariant` for a SURFACE-default television replacing a WALL scan right? Yes
`WALL_VARIANT_CATEGORIES = {televizyon, monitor}` in `packages/scene-engine/src/wallMount.ts` records owner decision 2 of CV2-12: "the TV with its stand visible is never hung on a wall". The refusal applies to products whose own `anchorType` is not WALL, and a product that is itself a WALL product (a stand-less variant) is never refused. Replacing a scanned wall TV must not be a way around that rule, and `addItem` refuses the same product with the same key and message ("no wall-mountable (stand-less) version yet; for now you can only put it on top of a unit"). The scan being on a wall does not change what the product is. So the behaviour is consistent with main, the message is specific, and a stand-less TV with `anchorType: WALL` replaces fine.
Residual (not blocking, product polish): the sheet still lists the stand TVs for a wall TV scan (the server filter is `allowsAnchor=WALL`), so the user can pick one and be told no. Passing `mountable` or hiding the `needsVariant` category in replace mode would avoid the dead end; it can wait for the MOUNT product family (CV2-12g).
Note: main's `replaceItem` of an already placed wall TV does not run `wallMountRefusal`, so replacing a placed wall TV by a stand TV is allowed while replacing a scan is not. That asymmetry is in main, not introduced here.

No new issues found in the fix commit. The residual items (live-data rehearsal, picker dead end) do not block.

APPROVE
