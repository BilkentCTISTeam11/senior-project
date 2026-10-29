# M8 — status, decisions, changes and phone tests

Status as of 2026-10-12. Keep this file up to date, like `M7-qa-status.md`.

**Where the work lives**
- Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`, tmux window `renoda:m8-dev`: an orchestrating
  Claude pane plus the M8 Codex pane.
- Local commits only. No push or PR until the M8 phone tests are done.
- Device tests for M8 wait until the M7 phone tests finish: both dev clients use `com.keyif.app`, so installing one
  replaces the other.

## Decisions since the plan

**2026-10-11 — Arda's PR #18 (`feature/editor`) was closed without merging.**
- Gate G1 will not open soon.
- **Owner decision:** the editor-side M8 items are **deferred**. M8 stays on the capture and review side for now. The
  deferred items are:
  - M8-10 structure in the editor (columns, interior walls);
  - M8-11 level changes;
  - M8-12 selecting captured items and replacing them with products;
  - M8-13 proxy templates.

  They are revisited when the editor team's plan is clear.
- The `structures` / `ceilingAreas` models from PR #18 are not on any branch we build on.
- **ClickUp stays as it is.** Dilara and Arda continue on the editor together. The owner keeps the two tasks
  assigned to Dilara unchanged:
  - [Oda ve tasarım paylaşımı](https://app.clickup.com/t/z8tj1hg5ry);
  - [Katalog + editör: yüzey malzemeleri ve kapı/pencere](https://app.clickup.com/t/z8tj1hg5rz).

## Changes (commits on `feature/mobile-m8`)

| Commit | Change | Spec / evidence |
|---|---|---|
| ec39bea | M8-02: RoomPlan frame tap (polling, single in-flight, thermal-aware; idle when no consumer) and the dev-only phase 0 probe (depth availability, frame rate, live vs processed wall drift) | [spec](M8-02-frame-tap-probe.md), [fixes](M8-02-review-fixes.md), [verification](M8-02-verification.md) |
| 6cb875f | M8-03: capture taxonomy first draft (160 keys); accepted by the owner on 2026-10-11 | [draft](M8-03-taxonomy-draft.md) |
| b377250 | M8-03: taxonomy registry in `@keyif/scene-schema` (178 keys, search with Turkish folding, retype candidates, RoomPlan base mapping) and `captureCategoryName` (not wired yet) | [spec](M8-03-taxonomy-constants.md), [fixes](M8-03-review-fixes.md), [verification](M8-03-verification.md) |
| cefcbeb | M8-04: correct doors and windows on the review screen: type and size, split into door + rest, hide; non-blocking overlap and height warnings | [spec](M8-04-review-opening-corrections.md), [fixes](M8-04-review-fixes.md), [verification](M8-04-verification.md) |
| 2dedb0a | M8-07: capture consent text version and one-time re-consent (legacy rows count as v2), "update the app" check, what's-new line | [spec](M8-07-consent-text-version.md), [fixes](M8-07-review-fixes.md), [verification](M8-07-verification.md) |
| 4c3cc63 | M8-05: captured objects carry taxonomy keys in `category` plus `rawCategory` and `source` (no RoomPlan attributes, no stored anchor); the API accepts any well-formed key when `rawCategory` is present; walkway, overlap and clearance count only floor-anchored or floor-touching boxes under 1 m | [spec](M8-05-captured-object-keys.md), [fixes](M8-05-review-fixes.md), [verification](M8-05-verification.md) |
| f332dc0 | M8-06: review screen lists captured objects with a correction sheet: retype (suggestions, a fixed building-parts list, Turkish-folded search), hide, restore the scanned type; plan highlight; stale RoomPlan attributes dropped from the summary after a retype | [spec](M8-06-review-object-retype.md), [fixes](M8-06-review-fixes.md), [verification](M8-06-verification.md) |
| ed2fe69 | M8-05b: context classifier in `@keyif/scene-engine` (draft §3.2 rules and storage rules S1–S15, thresholds in `CLASSIFY_THRESHOLDS`) run once at capture; low-confidence suggestions get a "Check this" badge and a Confirm button on review; hints keyed on `rawCategory` | [spec](M8-05b-context-classifier.md), [fixes](M8-05b-review-fixes.md), [verification](M8-05b-verification.md) |
| 1c28014 | M8-19 (decision 17, path A): mark items during the scan. An "Add item" panel offers quick keys and Turkish-folded search; a tap or "Mark at centre" casts a ray onto the live CapturedRoom wall, floor or ceiling, with an ARKit raycast as fallback; marks are re-seated onto the processed room and become MANUAL objects (glass door → DOOR opening). The review screen gets size fields and Remove for marks; rugs are not obstacles; the API checks MANUAL/DETECTOR keys and allows a 1 cm height (orchestrator decision, kept by the owner 2026-10-13). Consent unchanged (owner) | [spec](M8-19-scan-mark-items.md), [fixes](M8-19-review-fixes.md), [verification](M8-19-verification.md) |
| dcacebc | M8-08: average colours sampled on the device during the scan (hex only) for walls, floor, ceiling, RoomPlan objects (camera-facing faces; chairs, stairs and fireplaces skipped) and marks; review "Colours" card with a "save colours" switch that also strips the raw scan (fails closed); consent text v3 and checkbox label (owner-approved); colours need a v3 consent, the API still requires 2 so older apps keep scanning; brown/beige colour names (orchestrator decision) | [spec](M8-08-colour-sampling.md), [fixes](M8-08-review-fixes.md), [verification](M8-08-verification.md) |
| 55a4c0c | M8-20: catalogue categories for captured types (owner: white goods, AC, furniture, bathroom incl. bathtub, heating/utilities, other); data migration `20261013150000_capture_categories` (insert-only, product-holding leaves untouched) + seed; 39 create-only placement rules; `CAPTURE_CATEGORY_SLUG` mapping with null stops for non-replaceable small items; moderation and admin pickers use leaves | [spec](M8-20-capture-categories.md), [fixes](M8-20-review-fixes.md), [verification](M8-20-verification.md) |
| 5e09ad0 | M8-12: scanned items selectable in the web editor (WebView on the phone) with per-design `capturedEdits` (hide, colour, world-frame nudge/rotate, replace with a same-anchor catalogue product, reset); structures/openings/surfaces hide and recolour only (owner); 3D drag is M8-12c, editor retype M8-12b; product facing on replace is an open question for the phone test | [spec](M8-12-captured-edits.md), [fixes](M8-12-review-fixes.md), [verification](M8-12-verification.md) |
| eb96325 | M8-13: scanned items drawn with proxy GLBs picked by capture key / category / anchor / size, scaled to the scan, opaque and slightly desaturated (owner); `captureKeys` on templates (migration `20261013200000_proxy_capture_keys`); public template list; 34 Kenney CC0 templates (dishwasher stays a box); import tool `proxy-meshes:import` (owner runs, `--dry-run` first; prod is HeadBucket-only) | [spec](M8-13-proxy-templates.md), [fixes](M8-13-review-fixes.md), [verification](M8-13-verification.md) |
| f0513fc | M8-01b: dev-only on-device detector during RoomPlan (Core ML YOLOX, 61 classes, live overlay, placement + fusion logged in the raw scan, off/ANE/GPU switch); model gitignored, opt-in `KEYIF_DETECTOR=1`, Release guard; §7 (detected → marks) deferred | [spec](M8-01b-on-device-detector.md), [fixes](M8-01b-review-fixes.md), [verification](M8-01b-verification.md) |
| ae12843 | M8-10: scanned columns/interior walls (user-confirmed, retyped or marked) become `structures`, the largest qualifying bulkhead the one `ceilingAreas` entry; review "Building parts" card; capture DTO accepts both (deploy the API first); RoomPlan interior wall segments → M8-10b | [spec](M8-10-scan-structures.md), [fixes](M8-10-review-fixes.md), [verification](M8-10-verification.md) |
| b2b6734 | M8-11: one wall-attached raised floor area from a scanned stairs/podium footprint or a manual default; review "Level change" card; capture DTO accepts `raisedAreas` (deploy the API first); shared `MIN_HEADROOM` + epsilon in scene-engine (team code, see merge notes); second RoomPlan floor, sunken and free-standing platforms → M8-11b | [spec](M8-11-level-change.md), [fixes](M8-11-review-fixes.md), [verification](M8-11-verification.md) |
| b98ff32 | M8-12c: scanned FLOOR items drag in the 3D editor (select first, then drag; owner); drag/nudge/rotate clamped into the room; keyboard and second pointers blocked during any drag (items too) | [spec](M8-12c-captured-drag.md), [fixes](M8-12c-review-fixes.md), [verification](M8-12c-verification.md) |
| e5979ce | M8-12b: retype a scanned item from the editor as a room change (new PATCH endpoint, 409 on a concurrent change; building parts offered, design count in the confirmation; owner); scanned objects keep their effective anchor when the new key allows it (orchestrator decision) | [spec](M8-12b-editor-retype.md), [fixes](M8-12b-review-fixes.md), [verification](M8-12b-verification.md) |
| a4aeb0f | M8-17: room-capture worker validates captured rooms (advisory statuses PENDING/VALIDATED/NEEDS_USER; owner bands for doors and corners); migration `20261017120000_room_capture_validation`; confirm endpoint; deploy order migration → worker → API → mobile; existing rooms unchecked; mobile card → M8-17b (done, `734d321`; then an editor deep-link `?panel=…&focus=…` task and a backfill task); **dev:** migration applied 2026-10-18 (owner request) | [spec](M8-17-room-validation-worker.md), [fixes](M8-17-review-fixes.md), [verification](M8-17-verification.md) |
| 734d321 | M8-17b: "Check your room" card on the scan summary (confirm, fix in editor for ceiling/door/opening/wall thickness, change type for misplaced items, rescan note otherwise; owner) and a list badge | [spec](M8-17b-room-check-card.md), [fixes](M8-17b-review-fixes.md), [verification](M8-17b-verification.md) |
| 93d5350 | M8-21: Escape cancels item/scan drags; editor deep-link `?panel=&focus=` (card "Fix in editor" lands on the tab and the item); `PATCH /rooms/:id` guard with `baseUpdatedAt` (closes the M8-12b gap; renames unguarded); capture-check backfill `room-capture:backfill` (owner runs; dry-run first) | [spec](M8-21-follow-ups.md), [fixes](M8-21-review-fixes.md), [verification](M8-21-verification.md) |

**Dev DB:** the M8-07 migration `20261011120000_consent_text_version` (one nullable column) was **applied** on 2026-10-13
with `pnpm --filter @keyif/api exec prisma migrate deploy`, at the owner's request. All 1099 consent rows are intact
(`text_version` null = v2).

## Queue after M8-08 (owner, via the orchestrator, 2026-10-13; this order)
G1 and G2 are **open**: `feature/editor` merged to main as PR #19 (`788a057`) with `RoomDocument.structures`,
`ceilingAreas`, `raisedAreas`, product replace mode, doors/windows and ceiling spots/curtains.
- a. **Done:** `origin/main` merged (`9f406dd`). Isolated e2e 215/215. **Dev DB (2026-10-13, owner request):** main's
  `add_bundles` and `asset_height_map` applied to `keyif_mobile` with `prisma migrate deploy`, and the missing
  `products_search_vector_idx` (GIN) and `store_locations_geom_idx` (GiST) recreated with `CREATE INDEX IF NOT EXISTS`.
- b. **M8-20: done** (`55a4c0c`). **Dev DB:** migration `20261013150000_capture_categories` applied 2026-10-13 at the owner's request (77 categories, 39 rules, none deeper than 2). Later admin
  task: warn when changing a slug used by `CAPTURE_CATEGORY_SLUG`. M8-12 inputs are in the M8-20 verification doc.
- c. **M8-12: done** (`5e09ad0`). Follow-ups: M8-12b editor retype (done, `e5979ce`; the `PATCH /rooms/:id` guard gap was closed in M8-21 `93d5350`), M8-12c 3D drag of scans (done, `b98ff32`), then a shared Escape-cancels-drag task (`cancelDrag()`, items and scans; owner 2026-10-17).
- d. **M8-13: done** (`eb96325`). **Dev (2026-10-14, owner request):** migration `20261013200000_proxy_capture_keys` applied; `proxy-meshes:import --ensure-bucket` with the seed admin created 34 ACTIVE templates; the dev bucket policy now allows public reads of `products/*` and `proxy-meshes/*` (it held only `products/*` before); a template GLB answers 200 publicly.
- **M8-10 / M8-11 re-checked against main (2026-10-13):**
  - M8-10: main's `RoomDocument.structures` (`COLUMN`/`WALL`, `RECT`/`ROUND`, full height) fits scanned columns and
    interior walls; bulkheads map to `ceilingAreas`. `CaptureRoomDto` accepts neither `structures` nor
    `ceilingAreas` yet, so M8-10 adds them to the capture body, the normalizer and the review screen. Half walls are
    not full height and have no model on main.
  - M8-11: main's `RaisedArea` has no `inverted` flag (positive elevation only). The plan's rule "the lowest level is
    the base, the rest is raised" works without it; a sunken area needs a schema change (team).

## Next (not blocked by the editor)
1. **M8-08: done** (`dcacebc`); phone steps in its verification doc.
2. **M8-01b (research, decision 16, 2026-10-12):** M8-01a (on `feature/mobile-m7`, `ff592ba`; results in
   `M8-01a-results.md`) found no licence-clean candidate good enough (SigLIP2 + Apple proposals 8.7 % AP, 0/35); the
   bottleneck is region proposals. M8-01b stays research: proposal boxes from RoomPlan surfaces + ARKit gravity,
   SigLIP2 classification, on the phone, after the M7 phone tests. **Write its spec after M8-02's device QA.**
   - First release: chandeliers, spots, curtains and glass doors are added by hand as "my items" (owner decision).
   - A clean detector training track (C) is planned separately by the owner; the legal review is deferred.
   - The decision docs arrive here when `feature/mobile-m7` is merged into this branch.
3. **M8-17:** room validation worker (after M8-05).

## Security note for the team (2026-10-13, found in the M8-13 review; not an M8 task)
Prod `ASSET_PUBLIC_URL` points at the R2 bucket's public domain (`docs/ops/deploy.md`), which serves **every** key,
including objects stored with `private, no-store` (vendor documents and appeals, raw model uploads, `backups/`). Their keys are hard to guess,
but they are not access-controlled. Check the R2 public-access setup (public domain only for `products/` and
`proxy-meshes/`, or a separate bucket) before launch.

## Phone tests
Checklist artifact (2026-10-18): https://claude.ai/artifact/Hu7FYDiPvhBiGRzA9RkLys (source `M8-phone-checklist.html`; results in its `checks` collection, readable with ArtifactData). Run after the M7 phone tests, with the M8 API, worker, web and Metro.

## Merge notes
- **Shared scene-engine change (M8-11):** `raisedAreas.ts` and `ceilingAreas.ts` use one `MIN_HEADROOM = 1.8` with a 1e-9 epsilon, so an exact 1.80 m headroom (e.g. 2.8 m ceiling, 1.0 m platform) is accepted; tell the editor team.
- **Release order:** deploy the API before a mobile build with M8-05 (new object fields), M8-07 (`consentVersion`) M8-19 (MANUAL objects, 1 cm height), M8-08 (`colorHex`, `surfaceColors`) M8-10 (`structures`, `ceilingAreas` on capture) or M8-11 (`raisedAreas` on capture) or M8-12b (new captured-object retype endpoint); `forbidNonWhitelisted` rejects unknown keys.
- `announceError` exists on both branches: M8-04 here, and M7-05 on `feature/mobile-m7`. Keep one when merging M7
  into M8.
- `ListRow` gained subtitle support in M8-07.
