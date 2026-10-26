# CV2-08b implementation validation

Date: 2026-10-26. Implementation base: `b2aa1cfec80855aee50f31e6831f17e8f4137ba3` on
`feature/catalog-v2`. Status: **ready for independent review; browser/server acceptance pending**.
Implemented by Codex under Claude's catalogue orchestration. Review-fix base: `d27c677a50ad3d8e213d6af46abed190ca51d81b`. No commit, push, PR or deployment.

## Implemented scope

Binding source: `CV2-08b-surface-editor.md` §7 E1–E14 (overrides §1–§6), with the shared 08a2 support
contract and 09 recessed boundary retained. No API/schema/dependency/migration change.

- Engine exports the validator's existing `footprintOf` and adds pure `itemSurfaceSupport`,
  `surfaceGuestBase`, `surfaceSpot`, `clampSurfaceGuest`, `surfaceContainsPoint`, `surfaceRayHit` and
  `carryGuests(beforeScene, afterScene, room)`. All editor support dimensions come through `dimsOf` /
  `geometricSize`; the editor does not construct support footprints. Recess base height has one policy
  function for the later CV2-09 override.
- SURFACE adds defer scene mutation until host selection. Candidate spots are computed once on entry:
  centre, then row-major supported cell centres. Hosts are ordered by centre distance from the camera
  target, then ID. The outlined list is exactly the keyboard/touch list. Hover ray selection checks
  cached candidate top planes and calls the support query for only the nearest hovered host, with no
  scene validation/commit per pointer preview. The original model is previewed without a tinted box; the active candidate receives the selected
  outline and host materials are untouched. Candidate membership uses a cached `hostIds` Set; repeated
  identical hover results do not write store state. The live camera target is read only on picker entry.
- Picker handles arrows/Enter/Escape and touch taps, announces status, hides the selection toolbar,
  suppresses dragging and Delete/R, and cancels in walkthrough. Touch decisions occur on pointerup only; orbit/pinch pass through, multi-touch is ignored, and
  empty/non-host taps retain the picker with a tap-highlighted-host instruction. A host tap selects
  its preview; the banner or Enter confirms placement. Banner Enter respects focused buttons/links/radios. Missing
  hosts and support failures have TR/EN notices; SURFACE-only items never fall to the floor.
- Guest drag keeps its pointer-down grab offset, uses cached candidates from drag start, clamps on the current host, keeps world rotation
  on re-parent, and commits only supported positions. Transient frames do not create history; drop
  creates one undo entry. Unsupported rotation is refused with a notice.
- Host move/rotation/wall switch/height/mount/replacement and room relevel carry guest world positions,
  Y and angle in the same operation. Room relevel also transforms past/future scenes. SURFACE height
  handles stay absent. MountSwitch offers the allowed subset of FLOOR/WALL/SURFACE whenever at least
  two options exist. Leaving SURFACE clears parent linkage; floor release steps in front of the host
  and uses the normal raised-floor-aware settle pipeline.
- Replacement and bundle add return discriminated results; Catalogue stays open with a notice on
  refusal. Guest replacement keeps its parent and queries the new top. Host replacement requires
  capability and support for every carried guest. Bundles choose a fellow carrying host containing
  the authored offset point, ignore SURFACE offsetY, inherit host rotation, and refuse the entire
  add if any guest cannot be supported.
- Both toolbar and Delete/Backspace request the same in-app cascade confirmation, with modal labels,
  initial focus, focus trap/restoration, Escape cancel and touch targets. Confirmed delete + undo is
  one operation, retaining the existing fixture-light cleanup.
- Load derives the saved relationship baseline from raw input, then resnaps only unambiguous supported
  guests beyond the shared tolerance. Unsupported geometry stays saved for validation to explain;
  resnap adds no dirty/history entry and does not promote validation baselines. Existing capability
  downgrade warnings remain, with a re-pick action for SURFACE items.
- Catalogue/ProductCard SURFACE hint uses `anchorType === 'SURFACE'`. No AI placement path was found
  in web/API production code; no AI special case or exemption was introduced (E11).

## Checks actually run

| Check | Result | Local log |
| --- | --- | --- |
| `pnpm --filter './packages/*' build` | PASS (api-client, jobs, schema, catalog-manifest, engine) | `/private/tmp/cv2-08b-fixes-packages-build.log` |
| `pnpm --filter @keyif/scene-engine typecheck` | PASS | `/private/tmp/cv2-08b-fixes-engine-typecheck.log` |
| `pnpm --filter @keyif/web typecheck` | PASS | `/private/tmp/cv2-08b-fixes-web-typecheck.log` |
| `pnpm --filter @keyif/scene-engine test` | PASS: 21 files, 330 tests | `/private/tmp/cv2-08b-fixes-engine-test.log` |
| `pnpm --filter @keyif/web test` | PASS: 39 files, 318 tests | `/private/tmp/cv2-08b-fixes-web-test.log` |
| `pnpm lint` | PASS, zero warnings | `/private/tmp/cv2-08b-fixes-lint.log` |
| Standalone TypeScript compilation of `e2e/surface-placement.spec.ts` | PASS; no browser/test execution | `/private/tmp/cv2-08b-fixes-e2e-typecheck.log` |
| `node --check` on runner/helper `.cjs` files | PASS; syntax only | Tool command output |
| `node --test /private/tmp/catalog-cv2-08b/runner-unit.test.cjs` | PASS: 6 offline mocked tests | `/private/tmp/cv2-08b-fixes-runner-unit.log` |
| `git diff --check` | PASS | Tool command output |

Standalone E2E compile command (from `@keyif/web`):

```sh
pnpm exec tsc --noEmit --target ES2022 --module ESNext --moduleResolution Bundler \
  --skipLibCheck --esModuleInterop --strict --types node e2e/surface-placement.spec.ts
```

## Test coverage

New engine tests cover all four wall normals, bounds fallback, hole-aware deterministic cell order,
empty maps, rotated clamp/support, rigid carry with height/rotation and immutable inputs, nearest
ray hit, and parallel/backward/outside-ray rejection. Existing support/validation geometry suites
remain green.

New store tests cover deferred placement/parent/Y, no host/sofa rejection/cancel, host ordering and
cycling, invalid hover support, clamping/re-parent and one drag undo with last-valid preservation,
world-rotation-preserving re-parent onto a differently fitting host, transient host carry/rotation,
wall shelf height/wall/mount changes, raised-floor host carry, room relevel including history,
confirmed cascade/undo, host/guest replacement support/refusal, unsupported guest rotation, parent
clearing on floor/wall release, supported load resnap versus unsupported preservation without dirty
or baseline promotion, bundle binding/refusal/offsetY, fallback height and walkthrough refusal.

Component tests cover allowed MountSwitch subsets including WALL+SURFACE and the third option,
carrying-host mount switching, picker announcements/keyboard/cancel, no-host notice, modal focus /
Tab trap / Escape / confirm, and Catalogue remaining open with replacement/bundle refusal notices.
Prior orphan-SURFACE tests now assert saved geometry preservation instead of floor placement; valid
hosted cases are covered separately. No assertions were removed to hide invalid floor fallbacks.

## Prepared acceptance, deliberately not run

`apps/web/e2e/surface-placement.spec.ts` prepares mobile + desktop coverage for the actual catalogue
hint, two valid host candidates (map + bounds), refusing a sofa tap while retaining the picker,
placing a lamp on a nightstand selected by its projected position after stable camera rendering,
real host drag/carry, Delete-key confirmation, cascade/undo, authoritative API save and reload with no
drift/dirty flag, and a screenshot. Original procedural GLTF boxes are intercepted locally; the
heightMap comes from the owned worker-generated engine fixture, scaled to the host dimensions.

Runner files remain under `/private/tmp/catalog-cv2-08b/`: `README.md`, `env.cjs`, `preflight.cjs`,
`fixtures.cjs`, `stack.cjs`, `bucketCors.cjs`, `guards.cjs`, `runner-unit.test.cjs`.
They adapt the inspected 08a2 API runner and 07b stack with an explicit execution gate, free-port
refusal, private logs/fixture ledgers, aggregate before/after counts, failure cleanup and owned-process
shutdown. Target: `keyif_catalog_e2e`, Redis DB 6, API 3101, web 5274, `keyif-catalog` bucket. No worker,
admin bootstrap, queue/object-storage upload, migration, reset or seed is needed. API boot does mutate
shared bucket CORS: following orchestrator R1, preflight captures GetBucketCors and postflight restores
and verifies byte-equal JSON plus SHA-256 after owned-process shutdown, even if fixture cleanup fails.
Before launch the runner checks IPv4/IPv6 ports and API/package build freshness; after readiness it
checks owned API-child liveness. Fixture DB identity is checked before the first create/delete. Existing vendor is only an
FK reference. Each browser project owns and cleans its normal user/category/rule/product/asset/room/
design rows; runner retries UUID-ledger cleanup after stopping its owned stack.

After independent review, the orchestrator's command is:

```sh
CV2_08B_STACK_REVIEWED=1 node /private/tmp/catalog-cv2-08b/stack.cjs
```

**Not executed:** any DB-backed test, DB query/preflight, Playwright invocation (including list),
browser/native/manual acceptance, server/worker startup/shutdown, SSH, network download or live/R2
operation. Existing API3100/%82, web5273/%71, owner SSH%31 and M8 services were not operated. Untracked
A handoff/assets were preserved. The independent **Code Reviewer** and **web/editor + runner reviewer** supplied the changes-requested
results in `CV2-08b-review-fixes.md`; **Claude is the orchestrator**. Codex applied these fixes. No new
independent approval is claimed: both amended code and runner await re-review by the orchestrator.

Known inherited limit (E10): rendering can use saved `item.assetVersion` while validation/support uses
the current validated asset. This change does not resolve asset-version rendering parity. The amended
browser selectors, stable-render projection, fixture/cleanup, real CORS restoration and actual server parity still require execution by
the orchestrator before runtime acceptance or commit.


## Review-fix closure (F1–F12, P1–P2, R1–R6)

The source of this pass is `CV2-08b-review-fixes.md`, produced from independent Code Reviewer and
web/editor + runner reviewer findings, orchestrated by Claude. Their original verdicts requested
changes; this document records implementation and local verification, not independent approval.
The broader API/worker/mobile results quoted in that source are the orchestrator's earlier evidence,
not runs performed by this implementation turn.

| Finding | Applied fix and evidence |
| --- | --- |
| F1 | Shared `editorKeydown` uses only the modal-dialog guard. Unit mounts a real focused Sheet: Escape, undo and save work; a modal confirmation retains its keys. |
| F2, P1 | Real TR/EN render test checks Sil/Delete and English singular/plural guest deletion; specified surface copy updated and unused mount.carriesItems removed. |
| F3 | PlacementNotice lives in the existing EditorPage Alert stack, always mounted, dismissible, expires at 4s and clears on commit/selection/sheet changes. Lifecycle unit verifies region identity and all exits. |
| F4 | Banner Enter ignores buttons, links and radios; keyboard component test verifies pending placement is retained. |
| F5 | Pointer gesture tests verify pointerup-only touch decisions, pointerId isolation, ignored pinch/drag/cancel, later valid taps and no stale click suppression. Off-host hover/tap keeps picking with explicit guidance; E2E amended. |
| F6 | CameraRig registers a live target reader once, with no per-frame store writes. Picker caches hostIds; store tests verify one read per entry, new camera position on next entry and identical-preview identity. |
| F7 | addItem returns PlacementResult, including noHost refusal; Catalogue does not close on refusal. Store and Catalogue tests cover it. Successful-ID tests now unwrap the discriminated result. |
| F8 | Incompatible anchor replacement uses editor.replaceAnchorRefused, separately tested from surface geometry refusal. |
| F9 | Restored cause-change MountSwitch regression: a noWall notice is not reused after a drag-disabled tap. |
| F10 | Clamp imports SURFACE_OVERHANG; engine support/clamp tests pass. |
| F11 | Surface drag receives and applies the pointer-down offset; unit verifies no initial jump and one drag undo. |
| F12, P2 | Removed tinted box and stale suppressClick flag; pointer state is cleared at end/cancel. Active host gets selected outline; counter includes host name; touch-specific copy, styled banner controls, icon ToolbarButton with 44px repick target and danger Delete Button. |
| R1 | Mocked CORS tests cover original/absent policies, byte equality, recorded before/after files and restoration mismatch refusal. Real storage calls remain unexecuted. |
| R2–R3 | Spec waits for stable rendered frames, taps projected nightstand top then confirms. No cameraTarget/candidate-order assumption. TypeScript compile only. |
| R4 | Fixture client validates actual current_database/current_schema before any create/delete; offline wrong-DB test rejects. |
| R5 | IPv4+IPv6 probes and owned API child liveness are checked; mocked tests cover occupied IPv6 and exited/missing child. |
| R6 | Every API/package dist must be newer than source/config; offline tests cover fresh, stale and missing output. Runner refuses instead of rebuilding/running DB work automatically. |

No DB command, real S3 call, runner, Playwright (including list), server start/stop or commit was run
in this review-fix pass. Offline runner tests inject fake DB/S3/server objects and operate only on
owned temporary files. API dist may need a fresh orchestrator build before the gated runner command.

## E2E host-drag failure after placement (Claude agent, 2026-10-26)

Symptom (orchestrator run `run-c35839e9…`, desktop and mobile): after placing the lamp on the
nightstand and saving, a press-drag on the host top ~0.4 m from the lamp left the host in place
(distance 0), the toolbar still showed the lamp (repick button) and v3 was saved.

Root cause: pre-existing, exposed by SURFACE guests. `SelectionRing`'s invisible parent mesh is a
`ringGeometry(0, 1, 4)`: a 1 m-radius diamond at the item's base + 6 mm, inside the item's
`Draggable` group. three.js raycasts invisible meshes, so R3F treated the whole diamond as the
selected item. For a floor item it lies under every neighbour; for a selected guest it lies 6 mm
above the host's top, nearer the camera than the host. The press therefore reached the lamp's
`Draggable` (stopPropagation, select lamp, `moveSurfaceGuest` drag), so the lamp moved instead of
the host. SurfacePicker, pointer guards, `surfacePick` clearing and `carryGuests` were not involved.

Fix: `PlacedItemMesh.tsx` `SelectionRing` parent mesh gets `raycast={() => null}`. The visible
footprint decal (item footprint + 4 cm) stays pickable as before. Side effect: a press on bare
floor 4 cm–1 m from a selected floor/wall/ceiling item no longer grabs that item (that was the
same unintended diamond); the item's own mesh/touch box and decal still do.

Test: `apps/web/src/editor/three/surfaceGuestPicking.test.tsx` mounts a real R3F root (stub
renderer, `frameloop: 'never'`) with host + selected guest rendered from the store and drives R3F's
own pointer handlers. A press-drag on the host top at (2.4, 0.8, 3.7) → (2.4, 0.8, 4.3) must select
and move the host and carry the guest with the same offset; a press on the guest still selects it.
Without the fix the first test fails (`selectedId` stays `guest`); with it both pass.

Checks: `pnpm --filter './packages/*' build` ok; `pnpm --filter @keyif/web typecheck` ok;
web vitest 41 files / 325 tests passed; scene-engine vitest 21 files / 330 tests passed;
`pnpm lint` exit 0. Playwright/stack runner not run here (orchestrator-only).

## Final isolated E2E (orchestrator, 2026-10-26)

- Runner: `CV2_08B_STACK_REVIEWED=1 node /private/tmp/catalog-cv2-08b/stack.cjs` (reviewed SAFE TO RUN).
- Run `run-bddbcb61-59e6-4dd5-ac38-d1da83f9441d`: `surface-placement.spec.ts` **2 passed** (desktop + mobile, 39.6 s);
  bucket CORS before/after byte-equal; owned fixture rows 0 → 0 (users, categories, products, rooms, designs,
  assets); cleanup failures none.
- Full checks after the SelectionRing fix: packages build 0, typecheck 0, lint 0; tests api-client 13,
  scene-schema 16, catalog-manifest 131, scene-engine 330, api 279, web 325, mobile 473, worker 159 — all passed.
