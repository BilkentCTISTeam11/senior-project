# M9 N7: kitchen from the scan — spike result and wiring spec (rev 2, 2026-11-22)

Plan: `M9-NEXT-plan-2026-11-21.md` N7 (spike first, then a "Mutfağı modüllerle kur?" row, one tap, one undo, behind
`CUSTOM_FURNITURE_ENABLED`). Owner answer to question 3: (a) one-tap question. No code is changed by this document. Rev 2 applies the architect review (ready with changes: B1, H1–H3,
M1–M7, LOW).

## 1. What exists (verified, branch `feature/m9-2-home-detector`)

- **The engine is built and unwired.** `kitchenFromScan` (`packages/scene-engine/src/kitchenFromScan/index.ts:79`,
  exported `src/index.ts:151`) takes a room document, its captured boxes and the Renoda standard line catalogue, and
  returns `kitchenRuns`, run-member `items` with poses, the merged `capturedEdits` (consumed boxes hidden), a per-box
  report and a `validateScene` result (self-repairing BLOCKs). Spec: M9-1e-A (`git show
  466d8a4f:docs/tasks/mobile/M9-1e-A-kitchen-adapter-spec.md`; not in the working tree). Nothing under `apps/` calls it.
- Class table `kitchenFromScan/scan.ts:246-263`: `storage.cabinet` joins only as a neighbour of a kitchen member;
  hob/microwave have no template; hood is evidence; island/bar counter refused (`ISLAND_NOT_IN_V1`). Appliance hosts
  (`firin-alti`, `bulasik-makinesi-kapagi`, `buzdolabi-boy`) are emitted with `SLOT_PENDING` (no appliance products).
- Matcher: kitchen boxes become `kind='kitchen-config'`, tier KEEP, question `kitchen-modules` yes/no
  (`apps/worker/src/room-match/proposal.ts:217-222`, candidates `core/objects.ts:172-184`). Web drops them from rows
  (`matchPlan.ts:111`) and shows one plain line (`apps/web/src/editor/sheets/MatchSheet.tsx:304`, `data-testid="match-kitchen"`).
- Editor: no UI creates a run; `runs.ts` only guards run members (`RUN_LOCKED` :30, `changesRunContent` :65,
  `removalPlan` :236). `customFurnitureEnabled` comes from `design.features.customFurniture`
  (`EditorPage.tsx:99`; API `designs.service.ts:316`, refuses CV3 content when off :1176).
- Demo (`keyif_m9`): `CUSTOM_FURNITURE_ENABLED=true`; line `renoda-standart` ACTIVE with 17 templates and 17 revisions.

## 2. Spike: the adapter on the owner's kitchen (offline, SELECT only)

Data: the open-plan kitchen scanned twice (Salon 1 / salon 2, 16 Nov; same room) and "Living room 2". Run with the
test catalogue `lineCatalog()` (same 17 seed templates). Script in the scratchpad (one-off).

| room | result | runs (wall:kind:members) | boxes matched+partial / kitchen-relevant |
|---|---|---|---|
| Salon 1 | ok, 0 BLOCK | 0:BASE:5, 0:WALL:2, 7:WALL:4 | 7 / 18 |
| salon 2 | ok, 0 BLOCK | 0:BASE:5, 0:WALL:2, 7:BASE:3, 7:WALL:3 | 8 / 18 |
| Living room 2 | `NO_WALL_IDS` | — | — |

Findings
1. **Sink wall (wall 0) works in both scans:** base run of 5 modules (cabinet, sink base inferred from the sink,
   dishwasher host, cabinet) and 2 wall units; width/position error ≤ 6 cm (`maxAbsErrCm` 7 / 8.6).
2. **Oven wall (wall 7) is fragile.** Salon 1's oven box starts 34 cm above the floor (built-in oven box,
   `y 0.34 h 0.85`) → `BAND_AMBIGUOUS` (`baseBottomMax` 0.15), so its neighbouring `storage.cabinet` boxes have no
   kitchen member to join and drop as `NOT_KITCHEN`. With `baseBottomMax` 0.40 the run appears (7:BASE:2) and Salon 1
   reaches 9/18. Salon 2's oven box starts at 0 and works as is.
3. **Base heights are clamped by −33 to −35 cm everywhere.** RoomPlan reports base cabinets 119–121 cm high; the
   template is ~86 cm + worktop. Either RoomPlan includes something above the worktop, or the owner's worktop is high.
   One tape number decides (owner item, §5).
4. **Wall units are lowered to the line's fixed bottom** (`wallUnitBottom` 1.45, `WALL_BOTTOM_FIXED`, −23 to −72 cm).
   The scanned uppers start 1.68–1.75 m (and a short one at 2.17–2.22 m, above the hood). The 72 cm case is a short
   upper over the fridge. The line has one wall-unit bottom; per-run bottom is a later CV3 option.
5. **Fridge dropped by repair** (`REMOVED_BY_REPAIR`) in both scans: it stands at the end of the base run next to the
   corner; the repair removes it instead of shortening the run. To investigate (N7b-2).
6. **Not handled, by design:** the free-standing block 2.6 m from the wall (151–161 × 60 cm base, a 207–223 cm wall
   unit above it at 2.2 m, a tall unit) is an island/peninsula with a ceiling unit, refused in v1; the hob has no
   template (it sits in the worktop); a 216–218 cm `storage.cabinet` raised 33 cm on wall 7 is a living-room unit and is
   correctly left out.
7. **Older rooms without wall ids** cannot run (`NO_WALL_IDS`). Rooms saved since wall ids exist are fine.

Verdict: the engine is good enough to wire for the test account. The sink wall comes out as modules; the oven wall
needs the oven band fix; island and fridge stay boxes for now. Expected owner score gain is on the kitchen only.

## 3. N7a wiring (web + one API read field; build after N1)

0. **Catalogue in the browser (review B1).** `fetchTemplateCatalog` (`editor.api.ts:205-228`) builds only from products
   already in the scene (empty before the first kitchen) and nothing has `seedKey` (`templateCatalog.ts:24-29`;
   palette `GET /config-lines/:slug`, `config-lines.service.ts:163-205`). Change: the palette response gets `seedKey`
   per template (flag-gated read as today; catalogue window owns the file, M9 makes the change with their review).
   N7a loads the `renoda-standart` palette and the products batch for its 17 ids, builds `templates` with
   `templateCatalogOf` at the current revisions, `bySeedKey` from `seedKey` (`assetVersion` = `product.asset.version`),
   and `products` = template dims merged with `dimsOf(editor products)` so the adapter's validation sees the existing
   furniture.
1. **Row.** `MatchSheet` replaces the plain `match-kitchen` line with "Mutfağı modüllerle kur?" when: the matcher result
   has `kitchen-config` entries, `customFurnitureEnabled`, `VITE_ROOM_MATCH`, the room has wall ids and a CCW polygon,
   the catalogue (0) is complete, and `placementLimit` leaves room for the new runs (each run counts as one placement,
   `designs.service.ts:432-434`; review M4). Text from one dry run: "N dolap modüle dönüşür, M kutu kalır". The dry
   run runs once when the sheet opens, memoised on (room, scene items/runs/edits, catalogue) (review M7); its time on
   the phone is recorded in the test notes. "Hayır" records the `kitchen-modules` decision (`ui().decide`).
2. **Input (review M5).** The adapter gets the effective room the editor validates against (`effectiveRoom`, design
   walls, so wall ids match) and the effective boxes: boxes the user moved or hid (`capturedEdits`) are left out, as
   are `userCorrected` boxes and boxes already replaced by an item.
3. **Apply ("Evet"), one history step.** A named store action reuses `commit`'s internals through an extracted helper
   and skips only `changesRunContent` (review M1); `deriveRunPoses`, `pruneCurtainLayers`, validation and the history
   push are unchanged. It asserts the diff is only new runs, their members and `capturedEdits`. It adds
   `result.kitchenRuns` and `result.items` and replaces `capturedEdits` with `result.capturedEdits`, where each box
   the action newly hides carries `hiddenByItemId = <first body module id of its run>`; a box already hidden by the
   user is never marked (review H1, H2). Before committing, `validateEditorScene` runs on the new scene; any new BLOCK
   touching the new ids refuses the apply ("Mutfak şimdilik kurulamadı", nothing changes; adapter `reason` and the
   BLOCK codes to the console in dev only; review H3). `result.ok === false` refuses the same way.
4. **Undo.** (a) The editor's undo/redo reverts or replays the step (the guard is not re-checked on undo/redo,
   `editor.store.ts:6841-6870`). (b) The persistent row action "Geri al", shown whenever the scene has runs with the
   `scan-kit-` id prefix (derived from the scene, not from the decision; review M3): removes every member of those
   runs through the existing deletion path (`removalPlan` per member, then `withoutItemsReseating`, pattern at
   `editor.store.ts:6080-6081`), which un-hides exactly the boxes marked `hiddenByItemId` (`withoutItems` :2467). No
   schema change (`KitchenRunSchema` stays strict and unchanged). (c) "Tümünü geri al": `revertMatch` gets a kitchen
   step in the same commit and counts it in its summary; modules stay `origin: 'MANUAL'` (relabelling them `MATCH`
   would fail `assertMatchBacking`, `designs.service.ts:984-1010`; review M2).
5. **Never over user work.** Not offered when the scene already has any `kitchenRuns` entry.
6. **Save errors (review M4).** A 422 on save (`CONFIG_REVISION_STALE`, quota) restores the pre-apply scene once and
   shows the "kurulamadı" row; autosave does not retry the same body.
7. **Tests.** scene-engine: owner-like fixture (two walls, oven box at 0.34, fridge at the run end) → expected runs;
   `hiddenByItemId` set only on newly hidden boxes. web: row per gate (incl. quota, missing `seedKey`); apply → one
   undo step restores the scene exactly; BLOCK refusal leaves the scene unchanged; "Geri al" after a reload with one
   user-hidden kitchen box (stays hidden) and one MATCH item next to the run (stays); "Tümünü geri al" removes the
   kitchen too. API: palette carries `seedKey`. Playwright: one flow on the demo room.
8. **Owner test note.** The modules are locked (`RUN_LOCKED`; only deletion until CV3-05a), so "boyut değişmiyor" is
   expected, not a bug.

## 4. N7b adapter fixes (scene-engine; small, before N7a)

1. Oven band (review M6): a new option `applianceBottomMax: 0.40` (echoed in `report.options`) for `oven` and
   `dishwasher` only; `bandOf` (`scan.ts:137`) is kind-blind today, so the kind is passed in; `baseBottomMax` stays
   0.15 for cabinets. Regression tests: the raised 216–218 cm `storage.cabinet` on wall 7 stays out; a tall-housing oven
   (bottom ≥ 0.8) is unaffected.
2. Fridge at a run end: investigate the repair; prefer trimming the last cabinet module or a filler over dropping the
   fridge.
3. Report a per-run "kept as box" list for the row text.
Each with a regression test on the owner-like fixture. Re-measure with the narrow rule on the two scans (target: both
≥ 10/18, 0 BLOCK).

## 5. Owner items (go to `M9-SAHIP-NOTLARI.md`)

- One tape measure: worktop height from the floor (cm). Decides finding 3 (clamp right, or RoomPlan offset to correct).
- Nothing else blocks. Island/peninsula stays a box in v1 (later CV3 work).

## 6. Out of scope

Islands and peninsulas, appliance products in slots, hob/sink/hood as products, per-run wall-unit bottom, home rooms
(N5), live flag (`CUSTOM_FURNITURE_ENABLED` stays off on live).
