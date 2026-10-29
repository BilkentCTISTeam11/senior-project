# M8-08 verification — colour sampling and consent v3

Implemented on `feature/mobile-m8` in `~/projects/keyif-mobile-m8`, 2026-10-13. The Architect review and Owner decisions in M8-08 govern the implementation. No commit was made. The initial check table below records the original implementation; the latest review-fix runs are recorded in **Review fixes**.

## Delivered

- Optional lowercase six-digit sRGB hex on captured objects and floor/ceiling/polygon-edge colours. The shared room schema rejects duplicate and out-of-range edge indices and leaves legacy documents unchanged.
- Production `RoomColorSampler` registered before the DEBUG probe in both host initializers, behind `roomColorSamplingEnabled`. It uses RoomPlan's existing frame tap, live-room mailbox and a locked stable-ID mark mailbox. Done freezes the live room; mapping/result access happens after `whenIdle`.
- Wall/opening/skirting grids, inset floor/ceiling grids with footprint and mark exclusions, restricted camera-facing object faces, and seven-point mark disks. Sampling attempts at most 600 points per frame, round-robin over targets; projection uses image-space intrinsics, scaled to the luma plane, incidence/distance gates and analytic live-geometry occlusion. Mark disks bypass object-box occlusion.
- Read-only full-range bi-planar buffer locking with `defer` unlock, padded plane strides, 5×5 luma and 3×3 half-resolution chroma patches. Only cached geometry and bounded numeric colour aggregates survive consumption; reservoirs/cache are cleared after result extraction at the idle barrier and queued for clearing at teardown. Results contain identifiers, aggregate counters and hex. Threshold: 24 accepted samples across at least three frames; 15% luminance trimming on each side. Camera white balance is retained: **no correction in v1**. DEBUG reports temperature median/estimate share, raw and identical uncorrected hex, thermal sample counts, grid rebuilds, frame/point rejection counters and slow samples above 25 ms.
- Pure additive `applyRoomColors`; walls retain identifier matches and otherwise require the fitted live centre to lie within 0.3 m of the matched processed wall rectangle; objects use identifier then same-category nearest centre within 0.3 m after fit. Only frozen live-room targets map. Marks receive their hex by UUID before finite filtering; undo cannot shift another mark's colour.
- Normalizer assigns raw wall colours to simplified polygon edges by parallelism (10°), distance (0.3 m) and overlap. All contributing walls are ranked, including uncoloured walls; an uncoloured largest contributor yields no edge colour. Otherwise largest overlap wins; a conflicting coloured contributor covering at least 25% of the edge with ΔE76 > 10 drops its colour. Invalid hex is ignored. Glass doors get no colour. Attributes remain off the POST.
- Review Colours/Renkler card, localized fourteen-name accessible swatches (including brown/beige), object-row and read-only editor swatches, memory-only default-on switch that follows colour-key presence anywhere in the raw result (even discarded/glass-door marks), and no plan fills (Architect item 21). Retyping/hiding preserves colours.
- Switch-off strips upload fields at send time and atomically strips every `colorHex`/`surfaceColors` key from the protected native raw JSON. Save/share are blocked while stripping; failure keeps uploading off, allows a colour-free save, and shows a specific error with Retry. The raw file may still contain colours until Retry succeeds. Switching back on restores the upload from memory only; the help text explicitly says the raw scan stays stripped.
- Approved TR/EN consent v3 and change bullet, with the review-approved checkbox explicitly naming geometry, item types and colours; the app requires `max(server requirement, 3)` and grants v3. Supported OUTDATED errors return to consent with review data intact; a server requirement above 3 still asks for an app update.
- API's general requirement remains 2. Colour presence requires effective v3 inside the transaction before quota/geometry/create. A higher grant adds a row even without colours, repeat v3 grants do not duplicate it, rename preserves colours, and polygon PATCH drops wall colours while retaining floor/ceiling and object colours. Requests above the published latest consent version 3 fail with VALIDATION_FAILED without writes; a wall-only colour set disappears entirely after polygon PATCH. No migration is needed.

## Automated checks

Scene-schema was built first, before API/mobile consumers. Logs and task-specific temporary artifacts use `/tmp/keyif-m8-08-*`.

| Check | Result and evidence |
| --- | --- |
| scene-schema build, typecheck, Vitest | PASS; 6 files / 96 tests. `/tmp/keyif-m8-08-schema-{build,typecheck,test}.log` |
| API ESLint (all src/test, zero warnings) | PASS. `/tmp/keyif-m8-08-api-lint.log` |
| API TypeScript | PASS. `/tmp/keyif-m8-08-api-typecheck.log` |
| Full isolated API e2e | PASS; 23 files / 211 tests. `/tmp/keyif-m8-08-api-e2e.log` |
| API-client check | Export/generation PASS; expected exit 1 from the uncommitted OpenAPI/schema diff only. `/tmp/keyif-m8-08-api-client-check.log` |
| API-client repeat generation | PASS, byte-identical. `/tmp/keyif-m8-08-client-repeat-generation.log`, `/tmp/keyif-m8-08-client-generated-check.json` |
| API-client build, typecheck, Vitest | PASS; 13 tests. `/tmp/keyif-m8-08-client-{build,typecheck,test}.log` |
| Mobile ESLint (zero warnings) | PASS. `/tmp/keyif-m8-08-mobile-lint.log` |
| Mobile TypeScript | PASS. `/tmp/keyif-m8-08-mobile-typecheck.log` |
| Full mobile Jest | PASS; 66 suites / 988 passed / 1 existing todo / 3 snapshots. `/tmp/keyif-m8-08-mobile-jest.log` |
| Expo export, all platforms | PASS; iOS/Android/web. `/tmp/keyif-m8-08-export.log`; output `/tmp/keyif-m8-08-export` |
| Standalone Swift tests | PASS, Swift 5 / warnings as errors. Colour, utilities, raw-store and placement harnesses: `/tmp/keyif-m8-08-swift-tests.log`; commands `/tmp/keyif-m8-08-swift-tests.sh` |
| Full Swift typecheck, Debug and Release | PASS; all 16 native Swift files / warnings as errors. `/tmp/keyif-m8-08-review-full-typecheck-{debug,release}.log`, corresponding `.command` files; harness `/tmp/keyif-m8-08-typecheck.py` |
| Existing CocoaPods project refresh | PASS after network escalation; no dependency additions/upgrades. `/tmp/keyif-m8-08-pod-install-retry.log` |
| Simulator pod build, Debug | PASS; arm64 iphonesimulator, signing off, Swift warnings as errors. `/tmp/keyif-m8-08-pod-Debug.log` |
| Simulator pod build, Release | PASS, same settings. `/tmp/keyif-m8-08-pod-Release.log`; commands `/tmp/keyif-m8-08-build.sh` |
| Native archive symbol audit | PASS: sampler present in both configurations; no defined Probe symbols in Release. `/tmp/keyif-m8-08-symbols.log`; harness `/tmp/keyif-m8-08-symbols.py` |
| Repository-wide lint, typecheck, tests (mobile AGENTS.md / M0-01) | PASS; unit suites only, no browser or additional API e2e. `/tmp/keyif-m8-08-root-{lint,typecheck,test}.log` |
| Shared/changed code ESLint | PASS. `/tmp/keyif-m8-08-shared-lint.log` |
| Approved consent copy audit | PASS: TR/EN paragraphs match the approved spec after line-wrap whitespace normalization. `/tmp/keyif-m8-08-consent-copy.log` |
| React graph | React/ReactDOM 19.2.3. `/tmp/keyif-m8-08-react.log` |
| Expo Doctor (additional check) | 20/21; existing patch mismatches for expo, expo-constants, expo-dev-client, expo-linking, expo-router, expo-splash-screen and jest-expo. No upgrade made. `/tmp/keyif-m8-08-expo-doctor-retry.log` |
| Diff whitespace | PASS. `/tmp/keyif-m8-08-diff-check.log` |

Coverage includes lowercase/invalid colour contracts, unique/out-of-range wall indices, overlap/ΔE mapping with curved chords and an L-shaped room, manual marks/glass doors, exact POST and per-object allow-lists plus raw-data denylist with colours on/off, colour preservation through corrections, accessible review swatches, strip-once switch-off, pending/failed strip with colour-free saves/retry, raw-only switch visibility, local v3 requirements, approved change bullet, supported/higher OUTDATED handling and v3 grants. API coverage includes null/v2/no-row colour refusal without writes, unknown-version refusal, v2→v3 with/without colours, repeat-grant deduplication, lowercased GET roundtrip, rename preservation and polygon PATCH wall-colour removal.

Swift host tests cover BT.601 reference black/white/grey/red/green/blue (±2), padded Y/UV rows and half-resolution chroma, patch bounds/dark/highlight rejection, thresholds/reservoir/trimming, image-ray projection roundtrip and scaled intrinsics, incidence/range, object-box occlusion and own-face/mark exceptions, wall opening/skirting/mark exclusion, disks/restricted object faces, identifier/nearest/unmatched mapping, stable IDs after undo, JSON serializer/privacy reflection, and atomic recursive raw stripping with all non-colour content byte-identical after a sorted JSON roundtrip. Strip fixtures and well-formed absent IDs use only a temporary directory, never Application Support. Review tests also cover cache reuse/invalidation, corridor matching, pure undo pruning/result mapping, skinny grids and the 600-point scheduling budget/fairness. White-balance-correction tests from the initial design are superseded by Architect item 5.

## Isolation, retries and limits

`/tmp/keyif-m8-08-api-e2e.cjs` privately reads the existing local environment, rewrites/guards `DATABASE_URL` to **keyif_mobile_e2e**, sets **redis://localhost:6379/5**, verifies the existing isolated schema/seed, then runs the whole suite with `/tmp/keyif-m8-08-vitest.e2e.config.mts`. **No reset, seed or migration ran, and no e2e touched keyif_mobile.** Its temporary worker log is `/tmp/keyif-m8-08-worker.log`; the harness terminates its process group in `finally` and waits for the worker's exit before printing “Temporary worker stopped; isolated run finished”.

Local DB access initially required sandbox escalation. CocoaPods and Expo Doctor required network retries. Xcode needed escalation for module-session initialization and an explicit `/tmp/keyif-m8-08-clang-cache/Session.modulevalidation` file. Imported Clang diagnostics use `-Xcc -w`; Swift warnings remain errors. Existing upstream pod script-phase warnings remain. Earlier failing assertions were corrected before the final green runs (float-reference rounding, locale-dependent labels and a missing toast spy).

No persistent Metro or application development server was started, and no browser e2e was run. API e2e uses its in-process test app and temporary isolated worker. Expo export's “Starting Metro Bundler” message is its file-bundling path, not a persistent development server. No dependencies, `.expo` symlink, `.gitignore` changes, M8-qa-status changes, or commit. The native pod project is generated local build state; tracked podspec/dependency versions are unchanged. Existing dependencies were already installed, so no install or workspace configuration change was needed.

**Not verified here:** physical RoomPlan frame format/availability, live camera-to-surface alignment, real-room colour accuracy (especially object boxes), actual light-estimate availability, daylight/warm-lamp results, thermal throttling on device, iPhone 12 Pro-class sampler latency under 25 ms, and scan smoothness. Simulator compilation and host maths tests cannot establish these. Physical build/install, VoiceOver/Dynamic Type and protected-file behaviour on a locked phone remain owner QA. The one existing Jest todo and Expo Doctor's pinned patch-version check remain unresolved.

The probe's `maxProcessingMs` now includes sampler work; it is **not comparable with M8-02's probe-only timings**.

## Owner phone steps — pending

Deploy the API **before** the M8-08 mobile build: the old API's whitelist rejects the new colour fields. No DB migration is required for this task. The owner builds/installs the LiDAR iPhone client and starts any device-development infrastructure.

1. With an account whose active CAPTURE consent is v2 (also test legacy null), open Capture in English and Turkish. Confirm the changed-text banner, exactly one approved v3 bullet, full approved text and unchecked consent. Accept once, save a scan and revisit Capture: there should be no re-consent loop. Check the active row is v3; old rows remain. The checkbox must explicitly name geometry, item types and colours in both locales. A requirement above app v3 must show the update-app notice.
2. In daylight, scan a room with a clearly coloured wall, rug and sofa. Mark one item using M8-19; also undo a mark and add another to check colours never shift to the replacement. Finish, process and Use scan. Confirm wall/floor/ceiling and object swatches appear when the sample thresholds are met. Rate object colours separately: chairs/stairs/fireplaces are intentionally skipped; sofa tops are excluded; table/bed tops may be sampled.
3. Review the same room under warm lamps. Compare swatches to the room in both lighting conditions; wood/beige references should announce Brown/Beige or Kahverengi/Bej. Turn **Save colours / Renkleri kaydet** off once and save: the POST/GET must contain neither `surfaceColors` nor object `colorHex`; inspect/share the on-device raw JSON locally to confirm all colour keys are removed while geometry/marks remain. If stripping fails (for example while a protected file is unavailable), verify the switch stays off, the specific error and Retry appear, and Save remains available without colours; Retry must remove raw colours when access returns. Also check a scan with only a coloured glass-door/discarded mark: the switch remains available below “No colours to show for this scan.” In another scan, turn off then on: upload colours return, but the raw file stays stripped. Scan again and save with colours on; check GET colours, rename preservation and wall-colour removal after a polygon change.
4. Read DEBUG `RoomColorSampler` logs: targets, accepted samples, distinct frames, matched/dropped targets, raw vs identical uncorrected hex, temperature median and estimate-frame share, `slow` messages above 25 ms sampled thermal counts, grid rebuilds and rejection counts (pixel format, plane count, tracking, peek nil, margin, range, angle, occluded, dark/bright). Check nominal/fair throttling and serious/critical suspension using the frame-tap/probe thermal records. No per-point pixels or images should appear. Compare timing within this build; M8-02 timings are not comparable.
5. Check the scan feels smooth, with no visible sampling stutter, and measure sampler work on an iPhone 12 Pro-class device. Test Done, Cancel and background cleanup. Use VoiceOver and larger text to check localized colour names, reachable ≥44-pt switch rows and read-only object swatches. Verify raw stripping/sharing with protected files and the phone locked/unlocked. Repeat a scan in Release: the sampler must work and probe controls/symbols must be absent.

Record device/iOS, locale, lighting, sample/target counts, light-estimate availability, latency/slow events, thermal state, and object accuracy separately. Numeric logs, hex and local geometry JSON suffice; do not collect home camera images or depth data.

## Editor merge note

The room document now carries captured colours, but editor rendering/materials are separate work. Shared `FloorPlanCanvas` has no colour fills in v1, as required by the Architect review.


## Review fixes

Applied all 16 items from `M8-08-review-fixes.md` on 2026-10-13 to the existing uncommitted work.

1. Raw-strip rejection keeps `saveColors: false`, shows the exact localized strip error and Retry, and permits saving without any colour fields. Save/share remain gated only during an in-flight strip. Jest verifies failure, colour-free saving, and an explicit retry.
2. `rawHasColors` is computed from colour-key presence anywhere in the raw result. The switch remains visible for raw-only/discarded/mark colours; the localized “No colours to show for this scan” state is covered by a glass-door-mark test.
3. `CAPTURE_CONSENT_LATEST_VERSION = 3`; higher requested versions fail with VALIDATION_FAILED and no CAPTURE or room writes, including requests not granting consent.
4. The exact owner-approved TR/EN checkbox labels name geometry, item types and colours, remaining part of v3. Both labels are tested.
5. A polygon PATCH of a wall-only colour set omits `surfaceColors` entirely; GET confirms the stored result.
6. Fresh users granting v2 with colours receive OUTDATED/requiredVersion 3 with no CAPTURE/room writes, alongside the existing null/v2-row cases.
7. **Concurrent duplicate v3 grants remain accepted**, as requested; the existing check-then-create first-grant race is unchanged. Sequential repeat grants still do not add a row. No migration, unique constraint or concurrency serialization was introduced.
8. Identifier wall matches remain; non-identifier matches require the fitted live centre to be within 0.3 m of the processed rectangle. Standalone tests reject opposite-wall colour transfer across a 1.8 m corridor and retain legitimate identifier/nearby/rigid-fit matches.
9. Wall/floor/ceiling grids, permitted object faces and occlusion geometry are cached by identifiers, dimensions, transforms, floor polygon and mark list. Confidence/camera movement does not rebuild them; camera-facing incidence gates still run every frame. Object boxes/wall rectangles are precomputed; occlusion uses early-exit loops and inline floor/ceiling tests without per-point arrays. Cache tests assert reuse/invalidation without timing assertions.
10. DEBUG logs all frame and point rejection counters, including zero values, plus grid rebuild count. Existing slow-sample timing remains.
11. Result extraction clears colour reservoirs, cursors, geometry cache and diagnostics; teardown queues clearing behind any in-flight consumer. Comments now describe the surviving numeric aggregates/geometry accurately.
12. Grid thinning strides rows and columns independently from `ceil(sqrt(count/limit))`, adjusting the longer dimension for skinny grids to retain the bound. Both skinny orientations are tested; the misleading centre-out comment was removed.
13. Edge ranking includes uncoloured contributors; the 0.4 m coloured stub cannot supply the colour of a 4 m uncoloured wall. Regression test passes.
14. Brown/Kahverengi and Beige/Bej are in the fourteen-name table; `#8b5a2b` and `#d8c8a8` references pass.
15. Each surface swatch has one grouped accessible label; its visible text is not a second accessibility element. Empty text uses the font cap, and the read-only editor swatch says “Colour: X” / “Renk: X”. Jest covers these labels/grouping.
16. Production mark pruning and result mapping use shared pure ID helpers, tested through undo plus re-add. Raw-strip tests exercise a well-formed absent ID under `/tmp/keyif-m8-08-store-tests-*`, never real Application Support. The production scheduler is tested for the 600-attempt cap, fairness, exhausted/empty targets and rotating coverage.

| Review check | Result and log |
| --- | --- |
| scene-schema build before consumers (source untouched by review fixes) | PASS; `/tmp/keyif-m8-08-review-schema-build.log`; its tests also run in the repository unit suite |
| API lint / TypeScript | PASS; `/tmp/keyif-m8-08-review-api-{lint,typecheck}.log` |
| Whole isolated API e2e | PASS; 23 files / 214 tests; `/tmp/keyif-m8-08-review-api-e2e.log` |
| API-client check | Export/generation PASS; expected exit 1 solely for the existing authorized uncommitted OpenAPI/schema diff; `/tmp/keyif-m8-08-review-api-client-check.log` |
| Mobile ESLint / TypeScript | PASS; `/tmp/keyif-m8-08-review-mobile-{lint,typecheck}.log` |
| Full mobile Jest | PASS; 66 suites / 995 passed / 1 existing todo / 3 snapshots; `/tmp/keyif-m8-08-review-mobile-jest.log` |
| Expo export, all platforms | PASS; `/tmp/keyif-m8-08-review-export.log`; artifacts `/tmp/keyif-m8-08-export` |
| Standalone Swift, warnings as errors | PASS; `/tmp/keyif-m8-08-review-swift-tests.log`; commands `/tmp/keyif-m8-08-swift-tests.sh` |
| Full Swift typecheck, Debug / Release | PASS; all 16 files; `/tmp/keyif-m8-08-review-full-typecheck-{debug,release}.log`, matching `.command` files; `/tmp/keyif-m8-08-review-typecheck-summary.log` |
| Simulator pod builds, signing off, Debug / Release | PASS; `/tmp/keyif-m8-08-review-pod-{Debug,Release}.log`; commands `/tmp/keyif-m8-08-review-build.sh` |
| Native archive / Release symbol audit | PASS; sampler present in both configurations, zero defined Probe symbols in Release; `/tmp/keyif-m8-08-review-symbols.log` |
| Repository-wide lint / typecheck / unit tests (mobile AGENTS.md) | PASS; `/tmp/keyif-m8-08-review-root-{lint,typecheck,test}.log` |
| Diff / restricted-path audit | PASS; `/tmp/keyif-m8-08-review-diff-check.log`, `/tmp/keyif-m8-08-review-rules.log` |

The isolated suite reused **`/tmp/keyif-m8-08-api-e2e.cjs` unchanged**, guarded to **keyif_mobile_e2e + Redis db 5**, with no reset/seed/migrations. It stopped and awaited its temporary worker after both runs (`/tmp/keyif-m8-08-worker.log`; completion recorded in the e2e log). The first run's single failure was a test counting the unrelated registration privacy row; it was corrected to count CAPTURE rows. Initial evidence: `/tmp/keyif-m8-08-review-api-e2e-first.log`. Xcode required the same module-session sandbox escalation as the initial implementation; final builds passed with signing off and Swift warnings as errors. No new dependencies, server/browser e2e, `.expo` symlink, `.gitignore` edits or commit. This agent did not edit M8-qa-status.md; it acquired a concurrent owner/orchestrator queue update during the checks, which was left untouched.

Physical colour accuracy, real-frame alignment, thermal behaviour, protected-file/VoiceOver behaviour and the iPhone 12 Pro-class 25 ms budget remain owner phone QA. Cache tests establish reuse, not device performance. The original Expo Doctor pinned-patch warning and existing Jest todo remain unchanged.
