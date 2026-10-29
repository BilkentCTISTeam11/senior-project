# INTEG-M7 independent review

Branch `integrate/mobile-m7` at 33e7d4f (merge 1b52c94 of `origin/main` 7f7b5ed into `feature/mobile-m7` b604a4c, fix 477df15, two docs commits).
Reviewer: independent code reviewer sub-agent, 2026-10-29. Scope: the merge resolutions, secrets/personal data in `ml/` and `tools/ops/`, licences,
migration ordering. The M7 features themselves were not re-reviewed. The branch was not modified (this file is uncommitted).

## Summary

The merge is clean. I compared every one of the 20 conflicted files with both parents (`git show --remerge-diff 1b52c94`, plus `git diff 7f7b5ed HEAD`
for the rest), and found no lost behaviour from either side, no dropped or disabled test, and no dropped main guard. Main's asset-target guard
(`assertObjectAssetTarget` in `handleJob`), the `kind = 'OBJECT'` filter in the mobile backfill, the vendor-upload SURFACE gate, and the sharing rule
(shared rooms exclude `capturedObjects`) are all intact. Fix 477df15 is correct and does not weaken main's openings API. No keys, tokens, training
images, raw scans or video are in the repo, and no GPL/AGPL dependency was added. Three non-blocking findings (one functional gap in the mobile
scan picker, one migration-naming decision, one verification gap for the catalogue importer) and a few nits follow.

Good work worth naming: keeping `planMobileBackfill`'s `p.kind = 'OBJECT'` join and updating its test to assert it; the welded-fallback fix that
re-applies `ensureDefaultScene` on the restarted document (`glb.ts:117-118`); the scoped (not global) eslint override; the validation record is
honest about what was not run.

## What I verified (and how)

| Check | Result |
| --- | --- |
| Conflict markers anywhere in HEAD | none (`git grep`) |
| Test names: every `it/test` title of main's and M7's `pipeline.test.ts`, `db.test.ts`, `glb.test.ts` present in HEAD | none missing (set difference empty); no `.skip/.only/xit` added by the merge |
| i18n (web + mobile, en + tr): no duplicate JSON keys (custom path-tracking parser, since `JSON.parse` hides duplicates), no key of main lost, no key of M7 lost other than three that main itself deleted and nothing references (`app.notASeller`, `editor.decor`, `editor.issues.WALL_OPENING_OVERLAP`) | ok |
| `rooms.service.ts` vs main (`git diff 7f7b5ed HEAD`) | differs only by the capture additions (`createCapture`, two extra params with defaults, `tx` passed to `persistDocument`) |
| `openapi.json` / `schema.d.ts` vs main | additive only, except one summary string (USDZ added) |
| `pnpm --filter @keyif/api-client check` (export, regenerate, `git diff --exit-code`) | clean |
| Worker unit tests (env from `.env.example`) | 29 files passed, 1 skipped; 373 passed, 3 skipped (matches the record) |
| API unit tests | 40 files, 434 passed; `tsc --noEmit` clean |
| Web: `src/editor/chrome`, `DimensionsTab`, `src/embed`, `src/editor/three` | 222 passed |
| `eslint --max-warnings 0` on `tools/ops`, worker, `rooms`, editor chrome/three, `eslint.config.mjs` | clean |
| DTO probe (scratch spec through the production `ValidationPipe`, deleted afterwards) | see finding 0 below |
| Secrets scan of the whole M7 diff and `git ls-files ml tools` (keys, tokens, `BEGIN ... PRIVATE`, AKIA/ghp_/hf_/sk-, emails, IPs, absolute paths); binary/archive/model/image files added anywhere in M7 history; largest blobs | no credentials; no binaries or data files; largest blob is `openapi.json` |
| JS dependency changes | none (`pnpm-lock.yaml` unchanged, only a worker script and a jest ignore pattern in `package.json`) |
| Repo visibility (`gh repo view`) | PRIVATE |

Not re-run by me (rely on the record, or unverified): API e2e (323 tests), migration chain runner, mobile jest/export, Playwright (web `share.spec.ts`
opens the menu, then the "Paylas" button, which is still a button inside the new disclosure, so it should pass), the `*.db-check.ts` and
`apps/api/test/run-*.cjs` harnesses (not in CI), native modules, Blender-backed USDZ paths.

## Finding 0 (verification, no action): `CaptureOpeningInputDto` is right

`room.dto.ts:332`: `OmitType(OpeningInputDto, ['id'])`. Probe through a `ValidationPipe` with the exact settings of `main.ts:29-34`
(`whitelist`, `forbidNonWhitelisted`, `transform`, `enableImplicitConversion`):

- capture opening without id: ok; with `id`: 400 `property id should not exist`; `type: 'NOPE'`: 400 enum; `width: 0.1`: 400 `must not be less than 0.3`;
  unknown field: 400. So all validators except `id` are inherited.
- capture body with `structures` or `ceilingAreas`: still 400 (the capture contract did not widen).
- `CreateRectRoomDto` and `UpdateRoomDto` with `openings[].id`: accepted, so main's "keep an unchanged opening's id" feature is not weakened.

Capture rooms are always new, so server-owned ids are correct. `createCapture` passes `[]`, `[]`, `undefined`, `[]` for raised areas, ceiling areas,
frame and structures, which `buildDocument` already accepts the same way `createRect` does with an omitted `ceilingFrame`.

## Findings

### 1. Mobile Object Capture picker offers SURFACE products; the scan can only fail after the whole scan and upload (severity: suggestion, fix before the mobile release)

- `apps/mobile/src/objectCapture/products.api.ts:6-13` lists every product from `GET /vendor/products`; `model.ts:5` (`ScanProduct`) has no `kind`;
  `ScanScreen.tsx:68` shows them all. Main's list response carries `kind` (`apps/api/src/catalog/vendor-products.controller.ts:121`).
- Main's upload gate answers 400 `SURFACE_SPEC_INVALID` for any non-GET on a SURFACE product (`apps/api/src/assets/vendor-assets.controller.ts:271-272`).
  `upload.ts:18` and `:144-145` only map `ASSET_FORMAT`, so the vendor sees the generic "failed" text.
- Scenario: a vendor with a paint/parquet listing (exists on main since #25) picks it in the iOS scan picker, does a multi-minute Object Capture,
  waits for the upload, and gets a generic error. Nothing is corrupted (the DB trigger and the controller both refuse), it is a wasted scan.
- Suggestion: filter the picker to `kind === 'OBJECT'` (add `kind` to `ScanProduct`, test it in `objectCaptureScreens.test.tsx`), and map
  `SURFACE_SPEC_INVALID` to a specific message as defence in depth. Could be a follow-up commit on this branch or a ClickUp task.

### 2. USDZ migration sorts before already-applied live migrations (severity: suggestion / owner decision)

- `apps/api/prisma/migrations/20261009150000_usdz_source_format` is between `20261006190000_category_name_en` and `20261011173407_design_sharing`; live is at
  main's 36 migrations (latest `20261028160000_catalog_fixture_types`).
- Deploy path is `npx prisma migrate deploy` (`infra/docker-compose.prod.yml:36`), which applies any pending directory regardless of order, and the
  record shows the explicit dump/restore rehearsal (`migrate status` listed exactly this migration as pending, `deploy` applied it) plus chain S1/S2/S4/S5.
  The migration is one statement (`ALTER TYPE ... ADD VALUE 'USDZ'`) with no dependency on anything between. I see no deploy risk.
- Residual cost: `prisma migrate dev` on any developer database that is at main's state will report the out-of-order migration and offer a reset
  (the record notes this). The repo's own `migrationHistoryProblems` does not care about order.
- Decision for the owner: keep (simplest, no rename of something possibly already applied on the M7 phone-test server) or rename to a timestamp after
  `20261028160000` if the migration has not been applied to any shared database. Do not rename it if it has been.

### 3. Catalogue importer's `derive-mobile` now runs through M7's changed derivative path; real-bundle behaviour is unverified (severity: suggestion, before the live seed import)

- `apps/worker/src/catalog-import/derive-mobile.ts:37-38` builds the mobile file with `buildMobileDerivative`, "exactly as `mobile-backfill.ts` builds it".
  M7 changed that function in ways that happen before main's weld fallback decision: `indexTriangles` pre-welds bitwise-identical vertices
  (`glb.ts:92-93`, `:168-192`), a default scene is added, and smooth normals are added after simplification (`:128`). The output bytes, and possibly
  whether the plain simplifier now succeeds without the CV2-05b-3 fallback, can differ from what was reviewed for the three `{derivation:'worker'}` records.
- The merged unit tests cover synthetic soup meshes (`mobile-weld.test.ts:115-216` still reaches `weldedFallback === true` and the no-fallback case) and
  `stage.test.ts:108-155` injects its own builder, so no test runs the real catalogue GLBs through the merged code.
- Scenario: the owner stages the real bundle after this merges and `mobile_dimensions_mismatch`, `build_failed` or a changed `weldedError`/triangle count
  appears, or the staged hashes no longer match what `CV2-05b-3-validation.md` recorded.
- Suggestion: before merging to main, run `derive-mobile` (stage dry run) on the real bundle with merged code and compare triangles, bytes,
  `weldedFallback`, `weldedError` against the CV2-05b-3 evidence. This needs the owner's bundle, so it is not something I could do.

### 4. Personal and infrastructure details in committed docs and tooling (severity: nit, private repo)

No credentials, tokens, SSH keys, training frames, videos or scan data are present. What is there (repo is private, so I rate it a nit, but it should be
scrubbed before the visibility ever changes):

- `tools/ops/owner-import/cli.mts:31` hard-codes the owner's real email (`const ownerEmail = 'ulascete12@hotmail.com'`), used as the SQL parameter at `:105`;
  `core.mts:7` and `README.md:10,18` hard-code `/Users/ulasctmac/...`. The email is also in every commit's author metadata.
- `docs/tasks/mobile/M8-18b-training-box.md:9,12`, `M8-18c-labeller-handoff.md:54-55,261`, `M8-18c-codex-to-claude-handoff-20261017.md:23-24,193-194`,
  `M8-18e-server-helper-handoff.md:9`: ai-server LAN IP `192.168.1.114`, Tailscale IP `100.124.194.94`, usernames `ulas`/`utku`, ufw layout.
- `docs/tasks/mobile/M8-18c-new-store-batch-20261016.md`, `M8-18c-labeller-handoff.md`, `M8-18c-part2-export.md`: business names of the filmed stores
  (Erkanlar, Andora) and the consent scope in prose; file names and hashes of videos are explicitly kept out.
- `ml/detector-data/tools/*.py` and tests contain `/home/ulas/renoda-veri` and `/home/ulas/.renoda-team-access` as constants (path names only).
- `apps/mobile/src/capture/__fixtures__/field/*.json` are two real floor plans of the owner's home (geometry, UUIDs, scan hints; no images, location or
  anchors; I listed all keys). Their README records the owner's explicit consent. Fine, just be aware the plan of a home is in git history.
- Suggestion: take the email from an env var or CLI flag in `owner-import`; leave the rest, or redact the IPs and business names when convenient.

### 5. `usdz-backfill.ts` and `tryBuildUsdzDerivative` lack the guards that main's sibling code uses (severity: nit)

- `apps/worker/src/usdz-backfill.ts:8-10` and `:26-28` select from `assets_3d` without `JOIN products ... kind = 'OBJECT'`, while main's `mobile-backfill.ts`
  and `height-map-backfill.ts:10-11` both join. The record already notes this and that DB trigger `assets_3d_object_parent_*` makes it redundant today.
  Adding the join costs one line each and keeps the three scripts uniform if the trigger is ever relaxed (for example the planned kinds in the catalogue plan).
- `pipeline.ts:60`: `UPDATE assets_3d SET usdz_url = $2 WHERE id = $1` has no status or `glb_object_key` predicate (the backfill has `status = 'VALIDATED'`).
  With `WORKER_CONCURRENCY=1` and BullMQ retries it should not interleave, so this is hypothetical; the mobile-backfill pattern
  (`status = $3 AND glb_object_key = $4`) would remove the question.

### 6. Small consistency nits

- `apps/web/src/i18n/locales/{en,tr}.json` `ASSET_FORMAT` now says USDZ is accepted, but the web upload inputs still list only `.glb,.gltf,.obj,.fbx`
  (`VendorModelPage.tsx:25,181`, `VendorProductEditPage.tsx:117,1323`). The API accepts USDZ from any client, so the text is true, but the web page
  would reject a `.usdz` before sending. Either intended (mobile-only source) and the message should say so, or add `.usdz`.
- Root `AGENTS.md` is main's catalogue agreement now, and several M7 task docs still say "AGENTS.md scope rule" (for example
  `docs/tasks/mobile/M7-06d-room-name-in-editor.md:5`). A one-line pointer to `docs/tasks/mobile/M7-WORKING-AGREEMENT.md` (identical to M7's old file;
  I diffed it) in those docs or in `docs/tasks/mobile/README` would avoid confusion. The M8 branch will conflict on the same file, as the record says.
- `git diff-tree --check` reports "new blank line at EOF" on three files that came from main (`credits.ts`, `editor.api.test.ts`, `fixtureGlow.test.tsx`);
  not from the merge.

## Per-file result of the 20 conflicts

| File | Result |
| --- | --- |
| `.prettierignore`, `apps/mobile/.env.example`, `apps/worker/package.json` | both sides kept; correct |
| `apps/api/src/rooms/dto/room.dto.ts` | both imports kept; `CaptureOpeningInputDto` correct (finding 0) |
| `apps/api/src/rooms/rooms.service.ts` | main's signature extended; `persistDocument(tx, ...)`; `copyDocument` unchanged from main; update path unchanged; correct |
| `apps/mobile/src/i18n/locales/{en,tr}.json`, `apps/web/src/i18n/locales/{en,tr}.json` | both sets present, no duplicates, no losses |
| `EditorMenu.tsx` | name field and Share both rendered; Escape/disclosure logic is M7's, `EmbedHost.tsx` host-back updated to match (`[data-editor-menu-open]`); Share stays a button named by `editor.share`, which `e2e/share.spec.ts` expects |
| `Viewport.tsx` | main's `shellRoom` and `!readOnly` lighting kept; `CapturedObjectsMesh` added; shared views get `capturedObjects: []` (sharing DTO excludes them, `sharing.dto.ts:80`) |
| `glb.ts` | welded fallback, repairs and report fields all present; the added `ensureDefaultScene(welded)` is right; reported `indexedPrimitives` counts the first (discarded) document when the fallback wins (cosmetic) |
| `pipeline.ts` | `assertObjectAssetTarget` runs before the switch for both job types; M7 keys/USDZ steps layered after; `heightMap` retained |
| `mobile-backfill.ts` (+ test) | `p.kind = 'OBJECT'` join present and asserted |
| `db.test.ts`, `glb.test.ts`, `pipeline.test.ts` | no test lost, none duplicated; the `beforeEach` that disables Blender makes main's call-count assertions valid and does not hide M7's (those enable the mock explicitly) |
| `openapi.json`, `schema.d.ts` | regenerated, check clean, additive |
| `AGENTS.md` | root equals main's; M7 text preserved byte-identical at `docs/tasks/mobile/M7-WORKING-AGREEMENT.md` |
| `eslint.config.mjs` | override limited to `tools/ops/**/*.mts` and one rule |

## Licences

No JS/TS dependency added by M7 (lockfile identical to main's). Native module `KeyifCapabilities` depends only on Apple frameworks (RoomPlan, Object
Capture, ARKit/Quick Look). `ml/` is Python tooling outside the shipped app and outside the pnpm workspaces; its declared dependencies are
torch/torchvision/transformers/timm/opencv-headless/pillow/scipy/numpy, pycocotools, thop, loguru, tabulate, psutil, nvidia-ml-py, PyAV; no
ultralytics/YOLO package, no (A)GPL string in `ml/`, `tools/ops`, or the worker/mobile manifests. (PyAV wheels bundle FFmpeg builds; irrelevant to the
shipped app, worth a licence line in the ML README only if `ml/` is ever distributed.)

## Verdict

APPROVE. No blocker: no lost behaviour, no dropped guard, no weakened API, no secrets or training data, no copyleft dependency, and the migration is
deploy-safe. Conditions I recommend tracking, none blocking the PR: finding 1 before the mobile app ships, finding 2 as an owner decision before the PR,
finding 3 before the live seed import.
