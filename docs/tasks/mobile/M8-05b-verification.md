# M8-05b verification

Implemented on `feature/mobile-m8`, with M8-06 (`f332dc0`) in its history. The Architect review in [M8-05b-context-classifier.md](M8-05b-context-classifier.md) overrides the body. Changes are uncommitted.

## Behavior

The shared, pure `classifyCapturedObjects` module is exported by scene-engine. It returns index-aligned `{ key, ruleId, confidence }` results. User-corrected objects and objects missing rawCategory skip refinement. Otherwise each start key comes from rawCategory and the in-memory RoomPlan attributes, allowing deterministic reruns. Neighbours use only these precomputed start keys, so their own refinements cannot affect another result. Section ties use label order; output is independent of object input order apart from index alignment.

The module implements the non-storage context rules and first-match storage rules S1–S15 with the reviewed storage subtype restrictions. Overlap uses Sutherland–Hodgman quad clipping and intersection area divided by the smaller footprint area. Wall contact checks segment distance and either local axis alignment; corner checks use undirected wall angles. Cabinet runs require overlapping vertical ranges. All rule thresholds are exported in CLASSIFY_THRESHOLDS.

Mobile classifies once, after the 150 cap, using exactly the objects sent. Sections are identified labels on the scan's story, transformed through the same project function as object centres. Entrance is the first DOOR after opening sorting/capping. Geometry, rawCategory, order, counts and payload fields are preserved; full classification stays in meta only. Edits never rerun classification. Restore scanned type returns to the RoomPlan base key, not the context result.

Low-confidence, unedited rows display **Check this / Kontrol et**. Their sheet displays **Suggested from the scan; confirm or change it. / Taramadan tahmin edildi; doğrula ya da değiştir.** Confirm / Doğru appears only while the draft category equals the current category. It atomically commits draft visibility, sets userCorrected and objectEdited, and returns `changed` even for an otherwise unchanged draft. Saved/saving guards still apply. Confirm makes no announcement; the badge becomes Edited. Ordinary unchanged Done keeps the state reference and leaves the suggestion unreviewed. Controls retain the 44 pt target and 1.6× font cap.

Summary attributes are preserved when the current key equals either the scanned base key or the original context-classification key. Retypes to other keys omit them. The POST keeps the existing exact object allow-list: category, rawCategory, width, depth, height, position, rotationY, visible, userCorrected, source (plus a previously retained allowed explicit anchor). Classification, ruleId, attributes and all other metadata remain absent. No anchor is derived or written at capture.

The future worker has no RoomPlan attributes. It cannot apply the lounge-chair attribute check or distinguish shelf/cabinet base subtypes for S13/S14. S13 therefore cannot fire without a shelf subtype; S14 can still match its explicitly permitted generic `storage` start key. Stored user corrections remain authoritative.

## Synthetic fixture key tables

These are synthetic examples, not recorded goldens. `roomplan/manifest.json` remains `[]`; captureGolden retains its existing real-recording todo. Its manifest interface now supports optional index-aligned `expectedKeys`, with a count check. Key/rule snapshots cover sampleScanV2 and guidanceScan. Their floor, ceiling, openings, object dimensions, positions, rotations, counts and warnings are checked independently; raw scans are not mutated. Existing hint arrays are identical to the same scans with base keys.

| Fixture | Source object | Before → after | Rule | Confidence |
| --- | --- | --- | --- | --- |
| sampleScanV2 | sofa | seating.sofa → seating.sofa | — | high |
| sampleScanV2 | table | tables.coffee → tables.coffee | — | high |
| guidanceScan | bulkhead-1 | storage.cabinet → storage.cabinet | S15 | high |
| guidanceScan | bulkhead-2 | storage.cabinet → storage.cabinet | S15 | high |
| guidanceScan | cabinet-1 | storage.cabinet → storage.cabinet | S15 | high |
| guidanceScan | cabinet-2 | storage.cabinet → storage.cabinet | S15 | high |
| guidanceScan | step | structure.stairs → structure.step | R-stairs-step | low |
| guidanceScan | stairs | structure.stairs → structure.stairs | — | high |
| sampleScan (v1) | sofa | seating.sofa → seating.sofa | — | high |
| sampleScan (v1) | table | tables → tables.dining | R-table-dining | high |
| guidanceScan kitchen-section variant | cabinet-1 | storage.cabinet → kitchen.wall_cabinet | S7 | high |
| guidanceScan kitchen-section variant | cabinet-2 | storage.cabinet → kitchen.wall_cabinet | S7 | high |

sampleScanV2 already labels its table as coffee via attributes, so it does not enter the unidentified-table context branch. The v1 sample's 0.7 m table does. The original guidance fixture places its storage boxes away from walls, and the two upper cabinets are nearest the livingRoom section; retaining their S15 fallback is required by that geometry. A separate synthetic variant moves only the section context to kitchen and verifies S7 for the field measurements bottom **1.738**, depth **0.5**, height **0.913**, without changing the boxes.

Updated existing assertions:

- captureNormalizer's stripped-v1 comparison now expects `tables.dining` instead of `tables`; its parallel metadata expects classifications for sofa/table. Capped sofas, absent attributes and sanitized-invalid attributes now include the corresponding high/base classification metadata.
- captureGolden compares each future recording to its classification key and, when provided, expectedKeys rather than assuming every result is a base key.
- scanHints' legacy storage-domain test now removes rawCategory to exercise the legacy fallback. Its bulkhead boundary fixtures explicitly use rawCategory storage instead of inheriting sofa. New cases ensure raw storage still triggers hints after kitchen/climate/structure refinement.
- captureFlow's payload exclusion regex also rejects classification and ruleId. New summary/save coverage exercises a wall shelf and a confirmed step, including the exact allow-list.

## Thresholds

Metres unless stated otherwise; inclusive bounds except inequalities explicitly shown. The source of truth is [captureClassify.ts](../../../packages/scene-engine/src/captureClassify.ts) (`CLASSIFY_THRESHOLDS`).

| Test | Values |
| --- | --- |
| Geometry | wall distance ≤0.10; axis alignment ≤15°; corner direction difference ≥60°; nearest section ≤4; ceiling top ≥ceiling−0.10; floor-to-ceiling bottom ≤0.10; floor-standing bottom ≤0.15 (CAPTURED_FLOOR_TOUCH); run distance ≤0.05 plus height-range overlap; numerical epsilon 1e−9 |
| Dimension convention | tables, beds, TVs: w=max(width,depth), d=min(width,depth); storage uses raw width/depth |
| Chair/stool | existing arm and width >0.65; stool box height ≥0.6 |
| Tables, in precedence order | coffee h<0.55/w≥0.6; side w<0.6/h≤0.75; console d<0.45/wall; bar h≥0.95; desk office-chair footprint distance ≤0.6; dining h=0.7–0.8/w≥0.8 |
| Bed/stove | bunk h≥1.3; crib w<0.8 (low); range h=0.8–0.95 and floor-standing |
| Washer/sink/bathtub/stairs | upper washer overlap ≥0.5/gap magnitude ≤0.15; bathroom section or toilet footprint distance ≤2; shower tray h<0.2; step h<0.6 (low) |
| S1 | stacked TV overlap ≥0.5, gap [−0.05,0.15); mounted TV bottom >0.5/d<0.12, same touched wall, centre within storage's along-wall extent, gap [0,1] |
| S2 | ceiling touch, h≤0.6/bottom≥1.6/wall touch |
| S3/S4 | floor-to-ceiling; column w≤0.6/d≤0.6/no run/not corner; duct d≤0.35/w<0.5/in corner (both low) |
| S5 | w=0.35–0.55/d=0.2–0.4/h=0.6–0.85/bottom=1.2–1.8/wall/no run (low) |
| S6 | kitchen section or sink/hob/range/dishwasher footprint distance ≤0.10; h=0.8–0.95/d=0.5–0.7/floor-standing; wall determines base cabinet versus island |
| S7/S8 | kitchen: wall cabinet bottom=1.3–1.9/d=0.3–0.55; tall cabinet h≥1.8 |
| S9 | floor-standing/h≥1.8/d≥0.5; built-in if ceiling touch or both width-end midpoints ≤0.10 from walls |
| S10 | floor-standing/bed footprint distance ≤0.3/h<0.75/w<0.7 |
| S11 | bathroom: under basin overlap ≥0.3/top≤basin.top+0.05; above basin centre distance ≤0.5/bottom≥basin.top−0.05; otherwise tall h≥1.5 |
| S12 | floor-standing/h≤1.2/entrance wall-centre point to footprint ≤1.5 (low) |
| S13 | shelf subtype: wall/h<0.4/bottom>0.5; bookcase floor-standing/h≥1.2 |
| S14 | generic/cabinet floor-standing: bedroom h=0.6–1.0/w>0.8; livingRoom h=0.6–0.95/w≥1.2/d≤0.5 |
| S15 | retain start key, high |

S1–S5/S10/S12 accept any storage key. S6–S9/S11/S14 accept only storage or storage.cabinet; S13 accepts only storage.shelf. The requested S2-versus-S9 simultaneous-match test is impossible under the reviewed thresholds: S2 requires h≤0.6/bottom≥1.6, while S9 requires h≥1.8/bottom≤0.15. Precedence tests instead cover simultaneous S1/S2, S6/S14, table ordering, and S3 exclusion allowing S4.

## Obstacle behavior

Context keys change the derived default anchor without storing an anchor. For bottoms **above 0.15 and below 1.0**, changing storage (FLOOR) to storage.wall_shelf (WALL) removes the box from overlap, clearance and walkway obstacles. At bottom≤0.15 it still counts through CAPTURED_FLOOR_TOUCH; at bottom≥1.0 neither counts. New validation cases cover 0.5, 0.15 and 0.15001 and exercise all three consumers. Hidden boxes remain excluded. No validation production logic changed.

## Executed checks

Built scene-schema, then scene-engine, before mobile consumers. Final checks all exited 0.

| Check | Result | Log |
| --- | --- | --- |
| Scene-schema build | Pass | /tmp/keyif-m8-05b-schema-build.log |
| Scene-engine build | Pass | /tmp/keyif-m8-05b-engine-build.log |
| Scene-engine typecheck | Pass | /tmp/keyif-m8-05b-engine-typecheck.log |
| Scene-engine Vitest | 12 files, 151 tests passed | /tmp/keyif-m8-05b-engine-test.log |
| Classifier source/tests ESLint | Pass | /tmp/keyif-m8-05b-engine-lint.log |
| Mobile ESLint, zero warnings | Pass | /tmp/keyif-m8-05b-mobile-lint.log |
| Mobile typecheck | Pass | /tmp/keyif-m8-05b-mobile-typecheck.log |
| Full mobile Jest | 63 suites, 959 tests passed; 1 existing todo; 2 snapshots passed | /tmp/keyif-m8-05b-mobile-test.log |
| Offline Expo export: iOS/Android/web | Pass, all three bundles | /tmp/keyif-m8-05b-export.log |
| git diff --check | Pass | No whitespace errors |
| M8-qa-status.md unchanged | SHA-256 comparison passed | /tmp/keyif-m8-05b-qa-status.sha |

Final commands:

```sh
pnpm --filter @keyif/scene-schema build
pnpm --filter @keyif/scene-engine build
pnpm --filter @keyif/scene-engine typecheck
TMPDIR=/tmp/keyif-m8-05b-tmp pnpm --filter @keyif/scene-engine test
pnpm --filter @keyif/scene-engine exec eslint src/captureClassify.ts src/captureClassify.test.ts
pnpm --filter @keyif/mobile typecheck
TMPDIR=/tmp/keyif-m8-05b-tmp pnpm --filter @keyif/mobile exec eslint . --max-warnings 0
TMPDIR=/tmp/keyif-m8-05b-tmp pnpm --filter @keyif/mobile test --runInBand \
  --cacheDirectory=/tmp/keyif-m8-05b-jest-cache
CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 \
  LOG_EVENTS=/tmp/keyif-m8-05b-export-events.log \
  __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m8-05b-expo-home \
  TMPDIR=/tmp/keyif-m8-05b-tmp \
  pnpm --filter @keyif/mobile exec expo export --platform all \
  --output-dir /tmp/keyif-m8-05b-export
```

Offline exports are batch compilation; no listening Metro/dev server was started. Export emitted only NO_COLOR/FORCE_COLOR environment warnings. Jest and Vitest were the only test runners used. No browser e2e, API e2e, database access, device/native build or server was run. No dependency, native/API/Prisma/editor, .gitignore or .expo symlink change was made; apps/mobile/.expo remains absent. M8-qa-status.md was not edited. Git status was printed after this report; no commit was created. The task spec was already untracked at task start and is left untouched.

## Owner phone steps — pending

1. Scan a living room with a TV unit and a kitchen. Check the object list for TV unit when the overlapping/on-wall TV relationship fits, kitchen base/island/wall/tall cabinets when their geometry and nearest section fit, and unchanged box counts/order. Try TR and EN; hints must still describe the original scan.
2. Open a low-confidence **Kontrol et / Check this** row (for example a small step, column, duct box, boiler or entrance shoe cabinet). Check the translated explanation and **Doğru / Confirm**. Confirm it, optionally toggling visibility first. The key stays the same, the row becomes edited, the check badge disappears, and no type-change announcement should fire. If the scan has no low-confidence row, record that and use a room containing one of those examples for this check.
3. Open another object, change its type using suggestions/building parts/search, and press Done. Check the corrected key and edited badge; hints must not rerun. On a refined item, Restore scanned type must select the base RoomPlan type in the draft. Cancel must discard both that change and a draft hide.
4. Check the fixed footer, search keyboard, 44 pt targets and large text with VoiceOver/TalkBack. Confirm appears only on an unedited low suggestion with its original current draft key. Save remains disabled while a sheet is open.
5. Save and check the editor opens with corrected keys and hidden flags. Review walkway behavior for an elevated wall shelf versus a floor box using the predicate above, and check the local summary retains useful scanned attributes for context/confirmed keys while using the corrected names. Phone/editor validation remains pending; no such runtime result is claimed here.

## Review fixes

Applied every item in [M8-05b-review-fixes.md](M8-05b-review-fixes.md). Its bathroom/S6 decision overrides the original rule ordering. The results below supersede the initial verification for the affected checks.

- **Vanity versus S6:** S6 now requires `section !== 'bathroom' && !near(['bathroom.toilet'], T.toiletDistance)` in addition to its existing kitchen context, dimensions and floor-standing conditions. This prevents a RoomPlan sink's original kitchen.sink key from turning bathroom storage into a kitchen cabinet. The checks use precomputed start keys, matching the sink rule, without depending on whether the neighbouring sink has already been refined. S7/S8 currently use the kitchen section only; they have no sink-adjacency branch. The exclusion also applies to any such branch if one is added later. No thresholds changed.
- Removed the S11 test's depth-0.4 workaround and comment. It now exercises the ordinary box. A separate regression uses **width 0.8, depth 0.5, height 0.82**, under an overlapping sink and with a nearby toilet in a bathroom section; it returns `{ key: 'bathroom.vanity_unit', ruleId: 'S11', confidence: 'high' }`. Tests independently exercise the bathroom-section and toilet-distance exclusions, kitchen/non-bathroom acceptance, a distant toilet, and reversed input order.
- All synthetic key/rule snapshots now also include **confidence**. Added `classifiedGuidanceScan()`, leaving the original guidanceScan function unchanged. Its two bulkheads touch the south wall (z=depth/2); its cabinets are nearest the kitchen centre (2.25, 2), with the livingRoom centre at (4.5, 3). The third snapshot exercises S2/S7 explicitly. Dimensions, vertical placement and counts retain the field-measurement fixture values. Tests verify its geometry against its raw boxes, that the original fixture is unchanged, and that both variants produce identical hints.
- The exported overlapRatio helper normalizes **both** quad inputs with ensureCounterClockwise before clipping. Three regression cases cover clockwise subject, clockwise clip, and both clockwise, checking the expected 0.5 partial intersection and no input mutation. Existing rotated/partial-overlap tests still pass.
- Replaced filtered neighbour arrays with `prepared.some` and an index exclusion for every neighbour predicate, including the basin branches. Results remain aligned and input-order independent.
- Added the S9 comment documenting that both width ends can touch the same wall, which is harmless for realistic box sizes. Fixed the indentation of captureFlow's payload metadata-exclusion assertion.

| Added classifier fixture | Before → after | Rule | Confidence |
| --- | --- | --- | --- |
| classifiedGuidanceScan bulkhead-1 | storage.cabinet → structure.bulkhead | S2 | high |
| classifiedGuidanceScan bulkhead-2 | storage.cabinet → structure.bulkhead | S2 | high |
| classifiedGuidanceScan cabinet-1 | storage.cabinet → kitchen.wall_cabinet | S7 | high |
| classifiedGuidanceScan cabinet-2 | storage.cabinet → kitchen.wall_cabinet | S7 | high |
| classifiedGuidanceScan step | structure.stairs → structure.step | R-stairs-step | low |
| classifiedGuidanceScan stairs | structure.stairs → structure.stairs | — | high |

| Review verification | Final result | Log |
| --- | --- | --- |
| Scene-schema build, then scene-engine build before mobile consumers | Pass | /tmp/keyif-m8-05b-review-schema-build.log; /tmp/keyif-m8-05b-review-engine-build.log |
| Scene-engine Vitest | 12 files, 155 tests passed | /tmp/keyif-m8-05b-review-engine-test.log |
| Scene-engine typecheck | Pass | /tmp/keyif-m8-05b-review-engine-typecheck.log |
| Classifier source/tests ESLint | Pass | /tmp/keyif-m8-05b-review-engine-lint.log |
| Mobile ESLint, zero warnings | Pass | /tmp/keyif-m8-05b-review-mobile-lint.log |
| Mobile typecheck | Pass | /tmp/keyif-m8-05b-review-mobile-typecheck.log |
| Full mobile Jest | 63 suites, 961 tests passed; 1 existing todo; 3 snapshots passed | /tmp/keyif-m8-05b-review-mobile-test.log |
| Offline Expo export: iOS/Android/web | Pass; bundles in /tmp/keyif-m8-05b-review-export | /tmp/keyif-m8-05b-review-export.log |
| git diff --check | Pass | No whitespace errors |
| M8-qa-status.md unchanged | SHA-256 comparison passed | /tmp/keyif-m8-05b-review-qa-status.sha |

Used the same commands above, with review logs, `/tmp/keyif-m8-05b-review-jest-cache`, `/tmp/keyif-m8-05b-review-export-events.log` and `/tmp/keyif-m8-05b-review-export`. Snapshot regeneration was a focused Jest run with `--updateSnapshot`, followed by the full suite without that flag. Schema/engine builds preceded mobile consumers. Exports stayed offline and emitted only the NO_COLOR/FORCE_COLOR environment warnings. No listening Metro/server, browser/API e2e, database access, native build, dependency/API/Prisma/editor, .gitignore or .expo symlink change was introduced. apps/mobile/.expo remains absent. No commit was created; M8-qa-status.md was not edited. Git status was printed after updating this report. Phone steps above remain pending; additionally scan a bathroom vanity under a sink near a toilet and check it is suggested as a vanity rather than a kitchen cabinet.
