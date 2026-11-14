# M9-1e: detector class map, Step 0

Owner-approved 2026-11-10. Source: DETECTOR-CLASSES-03-expansion-plan.md sections 2 and 8 (Step 0: map fix, no model change),
M8-18e-pending-classes.md (`skirting_board` -> `structure.skirting`).

## Scope

`apps/mobile/src/capture/detectorClasses.ts` maps classes to **capture keys** (`CAPTURE_REGISTRY`), not to catalogue slugs. The slug
follows through `CAPTURE_CATEGORY_SLUG`. Where the owner's target has no capture key of its own, the closest existing parent key is
used (listed below); adding finer keys (for example `appliances.vacuum`, `utilities.security_detector`, `decor.box`) is a separate
scene-schema change.

## Mapping

| Class | Capture key | First anchor | Catalogue slug reached | Note |
|---|---|---|---|---|
| kitchen_units | kitchen.base_cabinet | FLOOR | none in `CAPTURE_CATEGORY_SLUG` (target mutfak-dolabi) | no `kitchen.*` slug entries exist yet |
| sink | bathroom.basin | WALL | lavabo-dolabi | the map has no room context; a kitchen sink reads "Lavabo" (`kitchen.sink` is SURFACE-first and could not become a mark); M9 match decides by room |
| cushion | textiles.cushion | SURFACE | none (`textiles` has no slug entry) | SURFACE-first: no live mark |
| glass_door | openings.glass_door | WALL | kapi | label-only (guard G1) |
| skirting_board | structure.skirting | WALL | none (editor property) | label-only (guard G1) |
| box | decor | SURFACE | dekorasyon (target kutu-sepet has no key) | no live mark |
| trash_can | decor | SURFACE | dekorasyon (target kutu-sepet) | no live mark |
| vacuum_cleaner, robot_vacuum | appliances | FLOOR | beyaz-esya (target supurge has no key) | |
| security_camera, smoke_detector | electronics | SURFACE | elektronik (target guvenlik-dedektor has no key) | SURFACE-first: no live mark |
| decoration | decor | SURFACE | dekorasyon | owner decision; no live mark, so no flooding |
| tv_upper_module | storage.wall_unit | FLOOR | tv-unitesi | |
| air_cooler | climate | WALL | iklimlendirme | owner decision |
| wall_sconce (61) | lighting.wall_sconce | WALL | duvar-aplik | era 6 |
| linear_light (62), troffer_light (63), ceiling_light (64) | lighting.ceiling | CEILING | plafonyer | flat key; shares the default cap of 6 per key with led_panel |

`ceiling_fan` and `freezer` stay `null` (unchanged). Native only fuses a detection into a cluster when the key's first anchor is not
SURFACE (`RoomDetector.swift`), so the SURFACE-first mappings are labels and replay data until a key with a floor/wall anchor exists.

## Native consumption (indices 61-64)

The class table reaches native as JSON (`detectorClassesJSON`). The model's label list comes from its Core ML
metadata (`labels`, index -> name; `detectorModelLabels`, checked by `class_order_sha256` and a class-count contract). Native resolves
`classes[labels[index]]`: **lookup is by name**, then index only inside the model. Entries the model never outputs (the 4 era-6
classes against the current 61-label model) are never visited, and nothing in JS or Swift assumes 61 entries or an index order. A
65-class model needs no code change.

## Guards

- G1 label-only keys: `structure.skirting` (a 60 cm wall box is not a skirting; it is an editor property, CV2-00 5b-4) and
  `openings.glass_door` (RoomPlan owns openings; `normalizeCapture` already drops detected glass doors). Cluster reason
  `labelOnly` in `DetectorCluster.reason` (`RoomDetectorMath.swift`, `detectorLabelOnlyKeys`), mirrored by `DETECTOR_LABEL_ONLY_KEYS`
  (TS) and `LABEL_ONLY_KEYS` (`tools/m9-replay/replay.py`); `test_replay.py` checks the three lists agree.
- G3 depth shadow: `detectorDepthCandidateAllowed` skips label-only and SURFACE-first keys, so they are not logged as eligible there.
- G4 key limits (`DETECTOR_KEY_LIMITS`): `appliances` 2, `kitchen.base_cabinet` 3, `bathroom.basin` 2, because several classes now share these keys.
  The C4 and replay tables do not mirror `DETECTOR_KEY_LIMITS` (replay reads the scan's own `settings.keyLimits`).
- G2 stairs: no class may map to `structure.stairs` or `structure.step` (P3-6l reads RoomPlan objects only); asserted in the jest test.
- Checked and unchanged: capture key registry and `pickableCaptureKey` (all new keys pass), C4 keys (`DetectorC4.keys` has none of
  the new keys), `DETECTOR_KEY_LIMITS` (default 6; the 3 `lighting.ceiling` classes share it, review after the 65-class model),
  `FLAT_KEYS` (`lighting.ceiling` already flat), colour/crop code (keyed by category string, no allow-list), tools/m9-match (uses
  registry keys independently of `detectorClasses`).

## Tests

- `detectorClasses.test.ts`: first 61 names plus the 4 era-6 names in order; one `it.each` row per newly mapped class (key exists,
  pickable, anchors from the registry); only `ceiling_fan` and `freezer` remain null; no class maps to stairs/step; label-only list;
  indices 61-64 unused-safe (name lookup against a 61-label model).
- Class-count assertions 61 -> 65 in `detectorModel`, `captureNative`, `detectorReleaseLoad` tests.
- Swift `RoomDetectorTests.swift`: label-only keys give `labelOnly` at score 0.95 with n=5, take no slot in a limit-1 plan, and are skipped by the depth shadow.
- `test_replay.py`: label-only replay reason and TS/Swift/Python parity.

## Accepted for now

- `tv_upper_module` -> `storage.wall_unit` has a FLOOR-first anchor; from a steep view the mark can land low. Accepted until a wall-first key exists.
- Old saved scans replay `glass_door`, `skirting_board` and the other former-null classes as `unmapped` (their logs have no key); only new scans carry the keys.
- The overlay still draws boxes (score 0.7 or more) for label-only and SURFACE-first classes; they just never become suggestions.

## Follow-ups (2026-11-10)

- **Owner decision on SURFACE-first classes (cushion, decor, electronics, small tabletop items):** both, in order.
  - **B2 first:** unplaced "find similar" suggestions for SURFACE-first detections (listed in review, no position; the
    user places them).
  - **B1 later:** ray-cast onto carrier top faces (RoomPlan table/storage/bed/sofa and clusters), anchor SURFACE with
    `parentItemId`; soft hosts use seat fractions (kanepe 0.5, berjer 0.44, yatak 0.45) per catalog-v2 CV2-22.
- **Keys from catalog-v2 CV2-22 (not merged on this branch yet):** box → decor.box, trash_can → decor.waste_bin,
  vacuum_cleaner → appliances.vacuum, robot_vacuum → appliances.robot_vacuum, security_camera → security.camera,
  smoke_detector → security.smoke_detector, kitchen_units → kitchen.base_cabinet (never mutfak-modulu, hidden for CV3).
  Remap after CV2-22 lands; until then the closest parent keys above stay. Kitchen sinks → evye needs a room-context
  rule. Categories with 0 products in the import manifest (supurge, guvenlik-dedektor, mutfak-dolabi, lavabo, evye, …)
  abstain until content arrives.
- **Ceiling type (C1):** vocabulary from CV2-23 (scene.ceilingSystem FLAT | GRID | SLAT | COFFERED | EXPOSED; the scan
  only proposes, the user confirms). Blocked on data; no M9 work until keyif-41 sends the output contract.
- **catalog-v2 (2026-11-10, owner decision relayed):** kitchen.* and small decor (sculpture, candle) get slugs for M9
  suggestions only; editor replace stays off for them. kitchen.bar_counter → tezgah for matching. CV2-22 ships in two
  waves (W0a room types + code, W0b categories); remap after W0b.
- **CV2-22 W0b is live on main (355f69a7ea4c, 2026-11-11):** 28 categories, 20 placement rules; bedding leaves under
  dekorasyon (yastik, yorgan-nevresim, yatak-ortusu, battaniye), bilgisayar-yazici +FLOOR, lavabo +WALL. The class map
  remap to the CV2-22 keys (decor.box, decor.waste_bin, appliances.vacuum, appliances.robot_vacuum, security.camera,
  security.smoke_detector, kitchen.base_cabinet) needs main merged into the M9 branch first (`merge/m9-main` plan);
  planned after the scan round. Decided 2026-11-14 (catalog-v2): `cushion` targets `kirlent` on every host, never `yastik`
  (the bed sleeping-pillow leaf); box/trash -> `kutu-sepet`, vacuum/robot -> `supurge`, camera/smoke -> `guvenlik-dedektor`,
  kitchen_units -> `mutfak-dolabi` (interim class override `DETECTOR_CLASS_CATEGORY_OVERRIDE` until registry keys exist).
