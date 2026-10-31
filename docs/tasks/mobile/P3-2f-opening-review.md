# P3-2f — Opening review: opening type per opening, add / extend / passage after the scan

Status: spec **rev 4**, 2026-10-31. Rev 1 and rev 2 each had an architect review: APPROVE WITH CHANGES (rev 1:
findings 1–17; rev 2: A–H); the final check of rev 3 approved A–H with two rail-remap blockers, fixed here. Owner
decisions (A) and (B) of 2026-10-31; orchestrator decisions Q1–Q7 in §12. Builds on
[P3-1-results.md](P3-1-results.md) §3b (tape findings) and [P3-2-multi-room-capture.md](P3-2-multi-room-capture.md)
§2.4 (home review). Branch: off `feature/p3-0-home-model`.

> Numbering: renamed from P3-7 (home-wide design keeps P3-7, P3-00 §8). This is a capture-review follow-up to P3-2.

**2f0 implementation notes** (2026-10-31, after the independent review)
- 2f0 implementation: same-type manual+scanned merge keeps manual meta (§3.0); `OPENINGS_MERGED` counts each affected
  opening once; the API-side `/homes/capture/rooms` overlap test is deferred to the 2f1 e2e file (§8.2).

**2f2 implementation notes** (2026-10-31, after the independent review)
- **Release gate:** a 2f2 build sends `captureConfidence` (and `kind`) on every capture save. With
  `forbidNonWhitelisted`, an API without 2f1 answers each save with a 400. 2f1 must be deployed to every API a 2f2
  build talks to first; this goes into the validation note and the PR description.
- **2f4 contract gaps (deferred to 2f4):** `connectedIds` is declared on `OpeningList` / `OpeningEditor` but not
  wired; `onApply` should carry the opening id, not only the index; the entrance notes ("first DOOR = entrance")
  should become an opt-in prop, since the home review has no single-room entrance.
- **Open for 2f4:** should `FOLDING_GLAZING` and `SLIDING_DOOR` (type DOOR) be excluded from the "first DOOR =
  entrance" rule?
- Choices made in 2f2: "checked" means a `kind` allowed for `type`; re-picking the kind in effect changes nothing; the
  sill rule for folding glazing applies only on switching into it (already folding, the position follows the type);
  a 2f0 merge keeps the lower confidence of the two parts; confirming the shown kind marks an opening checked but not
  "edited"; `DOOR`'s label is the generic "Kapı" (§3.1), the other registry-keyed kinds use the registry labels.

**2f3 implementation notes** (2026-10-31, after the independent review)
- **Merge confidence:** a review merge carries **no** `captureConfidence` (§3.2: absent for drawn, added or merged
  openings); its `meta.openings` entry has no confidence either. This differs from the 2f0 normalizer merge, which keeps
  the lower one.
- **Merge meta:** the merged opening keeps `manual: true` (and that part's mark meta) when either part is a manual
  opening, as the 2f0 merge does.
- **Merge rules made exact:** the "wider one" tie goes to the earlier offset (2f0 rule); width and height are rounded
  **down** to millimetres, so the span never grows past a touching neighbour, the wall or the ceiling. Merge buttons are
  offered for every neighbour within 0.30 m, also once the opening is checked. They merge the **stored** openings, so they
  are disabled while the editor's draft differs from the opening ("Önce değişiklikleri kaydet." / "Save your changes
  first.") and hidden in split mode. A merge is still allowed at 20 openings.
- **`connectedIds`:** `mergeReviewOpenings` implements the id rule (keep the linked id; both linked → blocked with the
  §5.3 text); the single-room review passes none. `onApply` still takes an index (2f4 gap unchanged).
- **Add:** a new opening starts as Kapı with swing NONE; heights below the ceiling are rounded to mm. Until a measure is
  edited by hand, a kind change re-applies that type's default size around the same centre; if the default width does
  not fit, the width is kept and only the height and sill defaults apply (window 1.20 m on a 0.90 m sill). In the add
  editor a wall change moves the opening to a free spot on the new wall. "No room" means the default width
  (min(0.90 m, wall)) fits no free span; the width is not shrunk to fit.
- **Whole wall:** the toggle is shown for any opening of kind Kapısız geçiş (also when editing one); off restores the
  previous span; a width, offset or wall edit turns it off. Disabled, it speaks the reason as its hint.
- **Width:** the centre anchor is now the default, replacing the old keep-the-left-edge rule. `base` also resets after
  the whole-wall toggle and the add-flow default sizing.
- **Announcements:** merge uses the §5.3 text. The add text **"Açıklık eklendi: {{kind}}, Duvar {{wall}}" / "Opening
  added: {{kind}}, Wall {{wall}}" is new wording** (not in rev 4), to be confirmed. There is no save announcement in 2f3
  (the capture save leaves the screen); "Açıklıklar kaydedildi" moves to 2f4. "Bu duvarda yeni açıklığa yer yok." is
  announced again for each picked wall without room.

**2f4 implementation notes** (2026-10-31, after the independent review)
- **Linked openings:** an opening in a live (non-stale) `HomeConnection` may keep its own type or become a door type;
  window kinds (Pencere, Sabit cam, Katlanır cam balkon on a parapet) **and Kapısız geçiş** are disabled
  (orchestrator rule, stricter than §5.4). Folding glazing is taken at floor level. The text is "Bu kapı başka bir
  odaya bağlı." for doors and "Bu açıklık başka bir odaya bağlı." for other types (same rule for the hide prompt).
- **`CONNECTED_KIND`:** a merge is also blocked when the linked opening, whose id is kept, would take a window or
  passage type from the wider one (new, not in rev 4).
- **Outside links:** a connection to outside (`spaceBId` null) also counts as linked; stale connections do not.
- **Moving a linked opening:** a wall change or a centre shift of more than 0.30 m (offset, width on a start/end
  anchor, whole wall, split remainder, merge) shows and announces "Bu açıklık başka bir odaya bağlı; yerini
  değiştirirsen bağlantı kopabilir." It does not block (R4, Q5).
- **Sheet:** read-only (rows open a read-only editor, Save disabled, a note) while the layout is sent again or the home
  data or the room's space is not known. It stays open after a save on the new server state ("Açıklıklar kaydedildi" in a
  polite live region). A 409 reloads; a failed reload shows the load error with its retry. Unmapped 400s show
  `common.error`. "Düzenlendi" compares by effective kind, so confirming the shown kind is not an edit (it is still
  saved, as an explicit kind). Leaving with changes uses the native `Alert`.
- **Entrance helper:** `isEntranceOpening` / `entranceOpeningIndex` in `scene-schema`: the first DOOR whose effective kind
  is not FOLDING_GLAZING (FIXED_GLAZING is never allowed on a DOOR). Used by the review editor's opt-in entrance notes
  (`entranceNotes`, off in the home review), the capture classifier's entrance and `walkwayClearance`.
- **Swing:** see §7.

**Rev 4 changelog** (final check: A–H approved, 2 blockers in the rail remap)
- The rail remap runs only on the rectangle resize path: `setRoom(room, { wallSpanRemap })` from DimensionsTab; the
  other six callers and the free-form branch leave rails alone (§5.5 point 4).
- The remap and the re-hang run inside `relevel`, so `scene`, `past` and `future` all get them (undo / redo safe).
- Limits added: an open design not saved after the room PATCH drifts too; remapping other designs on the server is a
  Katalog v2 z8tj1hpghn dependency (Q9). Tests added for both blockers.

**Rev 3 changelog** (re-review A–H)
- 2f5: the PATCH sends all openings with ids whenever any `wallIndex` / `offset` changes (A); the shrink block replaces
  an existing 400; overlaps after the remap block; a `reanchorStructures` test; `toOpeningInput` moves to a shared
  `editor/openingInput.ts` (B).
- 2f5, **Q9 reversed (H):** curtain rails are anchored by `wallIndex` + `offset` in the scene, so the open design's
  rails get the same remap in `setRoom`. Other designs of the room are a recorded limit (§5.5).
- 2f0: an iterative per-wall sweep, comparison by width, the longer outside part kept, the 6 m cap, manual + manual
  merged, placement right before the sort and cut (C); `OPENINGS_MERGED` registered in both warning lists (D).
- Split keeps the original's outer edges (E); confidence wording in merge (F); `resizeAnchored` re-bases after a wall,
  offset or anchor change (G).

**Rev 2 changelog**
- New first part **P3-2f0**: same-wall overlaps from RoomPlan break the save today (an existing P3-2 bug); they are
  resolved in `normalizeCapture`, with one shared tolerance, and overlap becomes blocking in review (§3.0, Q7).
- Q6: `kind` and `captureConfidence` are stripped before the fingerprint comparison in `rooms.service` only (§3.4, R3).
- Strict part order 2f0 → 2f1 → 2f2 → 2f3 → 2f4; 2f5 independent (§9).
- DTO: `kind: null` is dropped (rejected); `@IsEnum(OpeningKindSchema.enum)`; real create paths listed (§3.4).
- Store-independent `OpeningList` / `OpeningEditor` (2f2); pure `resizeAnchored` (2f3); `onWall(index, along)` (2f3).
- Folding glazing gets a floor-level / parapet choice; swing hidden for sliding door and folding glazing (§5.2).
- Split, merge and whole-wall passage rules made exact; connected openings protected in home review (§5.3, §5.4).
- 2f5: openings stay where they are in the room (moving-corner rule chosen); code facts corrected (§5.5).
- "Sürme kapı" (registry word); OpeningKind → registry key map (§3.1). Confidence texts aligned (§5.1).
- R4 corrected: a layout PUT can still run after unlock, through the retry button (§11). Test gaps added (§8).
- Code facts corrected: there is no `POST /rooms`; `onPoint` fires only for open polygons; wall colours are dropped on
  any polygon PATCH; the CW rectangle test is defensive only.

## 1. Goal, non-goals, measured basis
**Goal:** after a scan, the user can correct what RoomPlan gets wrong about openings:
- **(A)** set an opening **type** on any opening: kapı, sürme kapı, pencere, sabit cam, katlanır cam balkon (and
  kapısız geçiş, §3.1). A rule picks the openings the review asks about first;
- **(B)** in the post-scan review (plan view), **add** an opening on a wall, **extend** one (width edit, merge
  neighbours), and turn part of a wall into a **passage**.

The type is stored on the opening in `RoomDocument`, so Katalog v2 (z8tj1hpghn) can bind door, window and curtain
products by type later.

**Non-goals:**
- automatic type suggestions (M9-1b);
- a live tap during the scan to mark an opening (later; the M8 manual marks stay as they are);
- the built-in wardrobe rule (M9 window, rule (b)); only an interface note here (§10);
- rendering by type: the 3D mesh still follows `type` (DOOR / WINDOW / OPENING), `OpeningMesh.tsx:77`;
- product binding by type: Katalog v2 z8tj1hpghn (`OpeningProductPicker.tsx:15` stays keyed by `type`);
- openings in interior walls (`structureOpenings`, `index.ts:182-192`): no type field yet;
- connection matching for openings added in review (P3-3, Q5);
- polygon edits (moving the wall line behind a recess, splitting a merged room): P3-4.

**Measured basis (P3-1 run 1 and tape, P3-1-results.md §3b):**
- storey 1: a 214 cm glazed opening came back as its widest element, 167 cm (−47 cm); wide glazing is split into parts
  and some parts are missed;
- storey 4 balcony: frameless folding panels, fixed panels and a sliding door; RoomPlan gave only doors (213, 156, 153,
  95 cm) and one 141 cm window, so the glazing type is not captured;
- storey 3: the remnant of a demolished wall with an open passage was drawn as one full 2.76 m wall;
- room 12/13: flush built-in wardrobe fronts reported as doors of 298.6 × 252.7 cm and 254.6 × 201.5 cm.

## 2. Verified code state (2026-10-31, this branch)
| What | Where | Finding |
|---|---|---|
| Opening schema | `packages/scene-schema/src/index.ts:39-40, 68-82` | `type` is `DOOR \| WINDOW \| OPENING`; fields id, wallIndex, width, height, sillHeight, offset, swing. No confidence, no finer type |
| Room document | `index.ts:194-228` | `openings` default `[]`; one `superRefine` (wall colours). Additive optional fields need no `SCHEMA_VERSION` bump (`index.ts:11-12, 16`) |
| Scene finish per opening | `index.ts:367-376` | `OpeningFinish` (style, colour, productId) is keyed by opening `id` in the scene |
| Opening registry | `scene-schema/src/taxonomy/registry.ts:168-175` | `openings.door` "İç kapı", `openings.sliding_door` "Sürme kapı", `openings.window` "Pencere", `openings.opening` "Kapısız geçiş", plus glass, balcony, entrance and roof variants. No key for fixed or folding glazing |
| Prisma | `apps/api/prisma/schema.prisma:1167-1171, 1181-1196` | `room_openings` rows mirror the document "for reporting"; `OpeningType` enum |
| API create paths | `apps/api/src/rooms/rooms.controller.ts:45, 54, 63, 72`; `homes/capture/home-capture.controller.ts:31-35`; `rooms.service.ts:130-228, 471-512` | `POST /rooms/capture`, `/rooms/rect`, `/rooms/polygon`, `/rooms/from-template` and `POST /homes/capture/rooms` (through `createCaptureInTx`). There is **no** `POST /rooms`. All go through `create()` → `buildOpenings` |
| API DTO | `apps/api/src/rooms/dto/room.dto.ts:36-63` | `OpeningInputDto`; width 0.3–6 m; max 20 per room (`:120-129`, `:236-242`, `:441`) |
| Validation pipe | `apps/api/src/main.ts:29-33` | `whitelist` + `forbidNonWhitelisted`: an unknown field is a 400, so a client may send a new field only after the API knows it |
| `buildOpenings` | `rooms.service.ts:744-770` | copies fields **by name** (759-767): new fields must be added here, or they are dropped on every create and PATCH. Template create re-sends the template's openings without ids (`:170-177`) |
| API opening rules | `rooms.service.ts:571-613` | the polygon is made CCW and re-anchored at (0,0) (571-585); each opening must name a wall and fit (587-600); overlap on one wall → 400 `OPENING_OVERLAP` (602-613) through `openingsOverlap` with ε = 1e-6 m (`scene-engine/src/openings.ts:9-11`). No wallIndex remap anywhere |
| API PATCH | `rooms.service.ts:250-255, 340-345` | `openings` in a PATCH is a full replace; a re-sent `id` that exists is kept, otherwise a new UUID. Without `openings` the stored ones are carried over unchanged |
| Wall colours on resize | `rooms.service.ts:308-312` | a PATCH with `floorPolygon` keeps only the floor and ceiling colours; per-wall colours are dropped on any polygon change |
| Capture re-check | `rooms.service.ts:320-324, 349`; `scene-engine/src/captureChecks.ts:62-71` | any document change of a scanned room (whole-document fingerprint) sets `captureStatus = PENDING` and re-queues the capture check. The worker uses the same `captureFingerprint` on reports (`apps/worker/src/room-capture.ts:60`) |
| Home hook | `apps/api/src/homes/homes.service.ts:256-281` | after a room PATCH, a connection whose opening id vanished is marked `stale` and that opening is cleared. Kept ids keep their connections |
| normalizeCapture | `apps/mobile/src/capture/normalizeCapture.ts:294-364` | openings come only from RoomPlan doors / windows / openings (0.3–6 m, matched to a wall within 0.3 m and 10°). v2 confidence goes to `meta.openings[i].confidence` (361-362), **not** into the document. Top 20 by area are kept (448-453). **No overlap check**: two RoomPlan parts on one wall can overlap |
| Manual glass-door mark | `normalizeCapture.ts:395-429`; `markDefaults.ts:3-10` | the M8 mark `openings.glass_door` is not stored as an object. It turns an existing DOOR/OPENING under the mark into a DOOR, or adds a 0.9 m DOOR. It is the one manual opening path. `unknown` is never pickable (`markDefaults.ts:9`) |
| Home upload | `apps/mobile/src/capture/homeUploader.ts:630-633` | `buildCapturePayload` is posted without any opening validation, so a RoomPlan overlap makes `POST /homes/capture/rooms` fail with 400 `OPENING_OVERLAP` (existing P3-2 bug) |
| Single-room review | `apps/mobile/src/app/rooms/capture-review.tsx:43-47, 118-127, 158-160, 223-229` | plan (`FloorPlanCanvas`, `aria-hidden`), list + editor `OpeningCorrections`; blocking issues disable "Kaydet"; `saveCapture` checks the same (`flow.ts:75`) |
| Opening editor | `apps/mobile/src/capture/OpeningCorrections.tsx:24-128` | already edits type (DOOR/WINDOW/OPENING, 79-81), wall, width, height, offset, sill, swing, split and hide. Issues are filtered to its own index (or index + 1 in split mode, 60-62). Low confidence shows a badge (33-34). No add, no merge, no finer type. It reads and writes the capture store directly |
| Edit rules | `apps/mobile/src/capture/openingEdits.ts:9-21, 24-45`; `capture/store.ts:161-222` | a width change keeps the left edge (offset) and clamps against the *previous draft*; split gives remainder + DOOR. `applyOpeningCorrection` validates only the new parts, not against the other openings (`store.ts:207`) |
| Validation (mobile) | `apps/mobile/src/rooms/configurator.ts:69-98` | `OVERLAP` uses its own 1 mm tolerance and is **non-blocking** (91-95); `HEIGHT` is non-blocking (90) |
| Plan canvas | `apps/mobile/src/rooms/FloorPlanCanvas.tsx:31-33, 67-75`; `rooms/configurator.ts:125-135` | for a closed polygon a tap calls `onWall(index)` only (via `wallAtPoint`); `onPoint` fires only while a polygon is being drawn (`!closed`) |
| Hints | `capture/scanHints.ts:39-45`; `hintThresholds.ts:7-8` | `WIDE_WINDOW` above 2.4 m; `LOW_CONFIDENCE_OPENINGS` from 1 low opening |
| Home review | `apps/mobile/src/app/rooms/home-review.tsx:141-161, 410-500` | rooms are already saved; edits unlock after the final layout (`finalLayoutAcknowledged`, `homeUploader.ts:372-379`); per-room edit = name, chip, level, delete. A layout error shows "Tekrar dene", which marks the layout dirty again (146-151) |
| Home data | `apps/api/src/homes/dto/home.response.ts:29-39` | `GET /homes/:id` returns each room's polygon, ceiling and openings, but no `updatedAt` |
| Home doors | `apps/mobile/src/capture/homeDoors.ts:72, 114-117`; `homeUploader.ts:392-436` | candidates are DOOR and OPENING; a pair needs **at least one DOOR** (72). The layout body is rebuilt from the **current server openings** on every PUT |
| Web editor openings | `apps/web/src/editor/sheets/StyleSheets.tsx:385, 419-430, 588-608, 801-960` | add DOOR/WINDOW only (no passage); `toOpeningInput` copies fields by name, so a new field would be dropped on every web save; full-replace PATCH with ids |
| Web store | `apps/web/src/editor/editor.store.ts:420-427, 2924` | `addOpeningDraft` takes `DOOR \| WINDOW`; `setRoom` re-projects wall-anchored items onto the new room |
| Mobile room screen | `apps/mobile/src/editor/bridge.ts:70-76` | the saved-room editor is the web editor in a WebView; it needs a design id |
| Wall extrusion | `packages/scene-engine/src/extrude.ts:329, 420-450` | openings are cut per wall from `offset` to `offset + width` and from `sillHeight` to `sillHeight + height` |
| DimensionsTab bug (ClickUp z8tj1ht05d) | `apps/web/src/editor/sheets/DimensionsTab.tsx:157-171, 223-233` | for an axis-aligned rectangle the polygon is rebuilt from (minX, minZ) and made CCW. When the stored vertex 0 is not the min corner, every wall index changes. Openings are not sent, so the API keeps their old `wallIndex`/`offset` and they jump to another wall |

## 3. Data model and API
### 3.0 Overlap fix (part P3-2f0, ships first)
- **One tolerance:** `OPENING_OVERLAP_EPSILON = 1e-6` m, exported from `scene-engine/src/openings.ts` and used as the
  default of `openingsOverlap` (`:9-11`). Mobile `validateCapturedOpenings` (`configurator.ts:91-95`) uses
  `openingsOverlap` instead of its own 1 mm check.
- **`OVERLAP` becomes blocking** in `validateCapturedOpenings`. Code changes needed besides the flag:
  - `applyOpeningCorrection` (`store.ts:207`) validates the whole candidate list (the other openings plus the new
    parts), not only the parts;
  - `OpeningCorrections.tsx:60-62` already validates the candidate list; its filter must keep `OVERLAP` issues of the
    edited index and of the split's second part, so "Bitti" is disabled with the text.
- **`normalizeCapture` resolves same-wall overlaps** in a new pure `resolveOpeningOverlaps(pairs, walls)`, called
  **after the marks loop** (which can add glass-door openings) and **immediately before the sort and top-20 cut**
  (`normalizeCapture.ts:446-453`).
  - **Sweep:** per wall, spans in offset order; each adjacent overlapping pair is resolved by the rules below; the sweep
    repeats until a full pass changes nothing (a merge can create a new overlap with the next span, e.g. a chain of
    three).
  - **"Larger" means wider** (by `width`, not area); ties go to the earlier offset.
  - **Same `type`** → merge into one: offset = min, end = max, sill = min, top = max(sill + height), meta of the wider
    one (its confidence). If the merged width would exceed 6 m (the DTO maximum, `room.dto.ts:47-48`), the pair is
    **trimmed** instead (rule below).
  - **Different types, or a merge over 6 m** → the narrower one keeps only its part outside the wider one. If it
    sticks out on **both** sides, the **longer** outside part is kept. A kept part narrower than 0.30 m is dropped.
  - **Manual openings:** a manual glass-door opening (`meta.manual`) is never trimmed by a scanned one; the scanned one
    gives way. Two overlapping manual openings are merged (same rules, manual meta kept).
  - A manual opening and an overlapping scanned one of the **same type** are merged and keep the manual meta (one door
    over both RoomPlan parts); over 6 m the scanned one is trimmed instead. Different types: the scanned one is trimmed.
  - Resolved edges are set exactly equal (touching), never left within ε.
  - The count goes into a new warning `OPENINGS_MERGED { count }` (TR "{{count}} üst üste gelen açıklık
    birleştirildi veya kısaltıldı." / EN "{{count}} overlapping openings were merged or shortened."); dropped ones
    count into the existing `OPENINGS_DROPPED`.
  - **Registration:** `OPENINGS_MERGED` is added to the `CaptureWarning` union (`capture/types.ts:150-158`) and to the
    persisted summary schema (`capture/summaryStorage.ts:20-29`), otherwise a saved summary with it fails to parse;
    TR/EN strings under `capture.warnings`.
- The home uploader needs no own check: its payload comes from `normalizeCapture` (`homeUploader.ts:631-633`).

### 3.1 `OpeningKind` (part P3-2f1)
New in `packages/scene-schema/src/index.ts`, next to `OpeningTypeSchema`:
```ts
export const OpeningKindSchema = z.enum([
  'DOOR', 'SLIDING_DOOR', 'WINDOW', 'FIXED_GLAZING', 'FOLDING_GLAZING', 'PASSAGE',
]);
```
| kind | TR | EN | allowed `type` | registry key |
|---|---|---|---|---|
| `DOOR` | Kapı | Door | DOOR | `openings.door` |
| `SLIDING_DOOR` | Sürme kapı | Sliding door | DOOR | `openings.sliding_door` |
| `WINDOW` | Pencere | Window | WINDOW | `openings.window` |
| `FIXED_GLAZING` | Sabit cam | Fixed glazing | WINDOW | none |
| `FOLDING_GLAZING` | Katlanır cam balkon | Folding balcony glazing | DOOR (floor level) or WINDOW (on a parapet) | none |
| `PASSAGE` | Kapısız geçiş | Open passage | OPENING | `openings.opening` |

- `OPENING_KIND_REGISTRY_KEY: Record<OpeningKind, string | null>` in `scene-schema` holds the last column. Labels come
  from the registry where a key exists ("Sürme kapı", "Pencere", "Kapısız geçiş"); `DOOR` uses the generic "Kapı"
  (`configurator.DOOR`), not "İç kapı", because entrance doors are DOOR too. No registry keys are added for the two
  glazing kinds in this phase (the catalogue task decides; adding keys touches the taxonomy and catalogue tests).
- `PASSAGE` is the sixth kind (Q2), so RoomPlan's `OPENING` can be confirmed like the others.
- `type` stays the geometry and rendering class. `kind` refines it and never contradicts it.
- There is no `UNKNOWN` kind, in line with `pickableCaptureKey` rejecting `unknown`: absent means "not checked".

### 3.2 `RoomOpening` fields (both optional, additive)
```ts
kind: OpeningKindSchema.optional(),
/** RoomPlan's confidence for a scanned opening; absent for drawn, added or merged ones. */
captureConfidence: z.enum(['high', 'medium', 'low']).optional(),
```
- **Effective kind** (pure helper `effectiveOpeningKind(o)` and `kindAllowed(kind, type)` in `scene-schema`): `o.kind`
  when it is allowed for `o.type`, else `DOOR` for DOOR, `WINDOW` for WINDOW, `PASSAGE` for OPENING. Readers use it; a
  kind that does not fit its type is ignored at read time (lenient parse, so an old or foreign reader never breaks).
- `captureConfidence` is needed because home-capture rooms are saved before any review (P3-2 §2.4), and `meta` is lost
  after upload. M9-1b can use it as well.

### 3.3 Back-compat and migration
- **Documents:** no migration and no backfill. Old documents parse unchanged. `SCHEMA_VERSION` stays 1.
- **Prisma:** no change (Q3). `room_openings` keeps type only; the document is the source of truth.
- **Old clients** that rebuild openings without `kind` (installed phone builds, the web editor before 2f1): handled by
  the API keep rule (§3.4), so a save from an old client never erases a user's choice.

### 3.4 API (`room.dto.ts`, `rooms.service.ts`)
- **DTO** (`OpeningInputDto`, `room.dto.ts:36-63`):
  - `kind?: OpeningKind` with `@ValidateIf((_o, v) => v !== undefined) @IsEnum(OpeningKindSchema.enum)` (the zod enum's
    object form). **`null` is rejected** (400): no client needs to clear a kind, because every picker choice is a
    kind (§5.2). Decision of rev 2: drop `kind: null`, test it (§8.2).
  - `captureConfidence?` with `@IsOptional() @IsIn(['high','medium','low'])`.
  - Swagger enum `OpeningKind`; regenerate `packages/api-client`.
- **`buildOpenings`** (`rooms.service.ts:744-770`) copies both new fields (it copies by name today, 759-767).
- **Create** (all paths in §2):
  - `kind` is stored as sent on every path, including the template's own openings;
  - `captureConfidence` is stored only on the capture paths (`/rooms/capture`, `/homes/capture/rooms`) and ignored on
    rect, polygon and template.
- **PATCH `openings`**, for an opening whose `id` matches a stored one:
  - `kind` absent → keep the stored kind if it is allowed for the new `type`, else drop it;
  - `kind` given → store it;
  - `captureConfidence` → always the stored value (input ignored on PATCH);
  - an opening with a new id gets `kind` as sent and no `captureConfidence`.
- **Validation** in `buildDocument` (after 587-613): a sent `kind` not allowed for `type` → 400
  `OPENING_KIND_INVALID` with `details: [{ index, kind, type }]`.
- **Copy and share** (`copyDocument`, `rooms.service.ts:515-529`) spread the opening, so both fields are copied.
- **Capture re-check (Q6):** at `rooms.service.ts:320-324`, the comparison strips `kind` and `captureConfidence`
  from the openings of **both** documents before `captureFingerprint`. A kind-only PATCH keeps `captureStatus`;
  geometry edits still re-queue. The shared `captureFingerprint` is unchanged (the worker uses it,
  `room-capture.ts:60`).
- **Web pass-through (defensive)** in `toOpeningInput` (today `StyleSheets.tsx:419-430`; moved to the shared
  `editor/openingInput.ts` by whichever of 2f1 / 2f5 lands first, §5.5 point 3):
  - it sends `kind` only when it is set **and** `kindAllowed(kind, type)`; otherwise it leaves the field out, so the
    API keep rule decides and an in-editor type change can never cause `OPENING_KIND_INVALID`;
  - it never sends `captureConfidence`.
- **Web label:** the opening card title (`StyleSheets.tsx:828`) shows the effective kind label when `kind` is set
  (`editor.openingKinds.*`). No web picker in this phase (Q4).

## 4. Review rule (pure, `apps/mobile/src/capture/openingReview.ts`, 2f2)
`openingReviewReasons(openings, confidences?): Reason[][]`, one list per opening:
- `WIDE`: `width ≥ 1.50 m` (`hintThresholds.wideOpeningReviewMinWidth = 1.5`);
- `CONFIDENCE`: `medium` or `low`, from `captureConfidence`, or in the single-room review before save from
  `meta.openings[i].confidence`;
- `ADJACENT`: another opening on the same wall with an edge gap ≤ 0.30 m (`adjacentOpeningMaxGap = 0.3`). After 2f0
  there are no overlaps left;
- an opening with an explicit `kind` gets no reasons: it is "checked".

"Bitti" in the editor always writes the shown kind explicitly (§5.2), so opening an opening and confirming it counts as
checking it. Order of the "to check" list: low confidence first, then widest first. The rule never blocks saving.
The existing hints stay: `WIDE_WINDOW` (2.4 m) keeps its "Böl" shortcut, `LOW_CONFIDENCE_OPENINGS` stays as the
banner. The per-row low-confidence badge (`OpeningCorrections.tsx:33-34`) is replaced by the reason texts (§5.1).

## 5. UX
All strings are TR / EN, in the app's informal TR voice. New keys go under `capture.openings.*` unless noted.

### 5.1 Openings card (2f2)
- At the top of the "Kapılar ve pencereler" card, when any opening has reasons:
  - header "Kontrol edilecek açıklıklar ({{count}})" / "Openings to check ({{count}})";
  - one line "RoomPlan bu açıklıkların türünü ayırt edemiyor. Her birine dokunup türünü seç." / "RoomPlan can't tell
    what type these openings are. Tap each one and choose its type.";
  - one row button per flagged opening (`testID="capture-opening-check-{i}"`) with its reasons:
    - `WIDE`: "Geniş açıklık ({{width}} m)" / "Wide opening ({{width}} m)";
    - `CONFIDENCE` low: the existing text "Düşük güven — bu açıklığı kontrol et" / "Low confidence — check this
      opening" (`capture.openings.lowConfidence`, kept); medium: "Orta güven — bu açıklığı kontrol et" / "Medium
      confidence — check this opening";
    - `ADJACENT`: "Aynı duvarda yan yana açıklıklar; tek açıklık olabilir" / "Openings side by side on one wall; they
      may be one opening".
- Then the full list, every opening tappable. Row label: "{{kind}} · Duvar {{wall}} · {{width}} m". A checked opening
  shows "Kontrol edildi" / "Checked".
- Selecting a row highlights it in the plan (existing `highlightOpeningId`).
- **Components:** 2f2 splits `OpeningCorrections` into store-independent `OpeningList` and `OpeningEditor`:
  - props: `polygon`, `ceilingHeight`, `openings` (each with an optional `id`), `confidences`, `connectedIds?`,
    `disabled`;
  - callbacks: `onApply(index, parts)`, `onRemove(index)`, `onMerge(a, b)`, `onAdd(opening)`;
  - the single-room review binds them to the capture store; the home review (2f4) to a local draft.

### 5.2 Opening editor (2f2)
- **"Tür"** is the first field, a `Choice` (`testID="capture-opening-kind"`) with six options in this order: Kapı,
  Sürme kapı, Pencere, Sabit cam, Katlanır cam balkon, Kapısız geçiş. It replaces the three-way type choice
  (`OpeningCorrections.tsx:79-81`). Help line: "Tür, kapı ve pencere ürünlerini eşleştirmek için kullanılır." / "The
  type is used to match door and window products."
- Choosing a kind sets `type` through `editedOpening` (sill and swing reset as today):
  - Kapı / Sürme kapı → DOOR; Pencere / Sabit cam → WINDOW; Kapısız geçiş → OPENING;
  - Katlanır cam balkon shows a second choice "Yerleşim" / "Position" (`testID="capture-opening-folding-position"`):
    "Zemin seviyesinde" / "At floor level" → DOOR, sill 0; "Parapet üstünde" / "On a parapet" → WINDOW, sill 0.90 m
    (editable). The initial choice follows the current sill (≥ 0.30 m → parapet).
- **Swing** is shown only for Kapı. Sürme kapı and Katlanır cam balkon force swing NONE (they slide or fold).
- Width, height, offset and sill stay; "Böl" stays for WINDOW and OPENING types.
- **Split** ("Kapı + kalan bölüm olarak böl"): the door part gets kind `DOOR`; the remainder gets the original's
  effective kind; both count as checked.
  - **Edges (fix in `splitCapturedOpening`, `openingEdits.ts:24-45`):** the two parts keep the original's outer edges
    exactly; only the inner edge is new. The part at the original's end ends at `original.offset + original.width`, and
    its width is derived from that end, not added up. Today the remainder is `max(0.3, width − doorWidth)` (`:31`), so
    for 1.2 − 0.9 the door on the end side can end past the original and touch-overlap a neighbour.
- **"Bitti"** writes `kind` explicitly, also when unchanged.

### 5.3 Add, extend, merge, passage (2f3)
- **Extend (width edit):** a choice under the width field, "Genişlerken sabit kalan" / "Keep fixed when resizing":
  "Sol kenar (duvarın başı)" / "Left edge (wall start)", "Orta" / "Centre" (default), "Sağ kenar (duvarın sonu)" /
  "Right edge (wall end)".
  - Pure `resizeAnchored(base, newWidth, anchor, wallLength)` in `openingEdits.ts`. It always starts from `base`, never
    from the previous keystroke, so "1,67" → "" → "2,14" gives the same result as typing 2,14 at once.
  - `base` is the opening as it was when the editor opened, and it is **reset to the current draft** after a wall
    change, an offset edit or an anchor change (otherwise a width edit after a wall change would jump back to the old
    wall's offset).
  - The new offset is clamped to [0, wallLength − width]; a width above the wall length is a `FIT` error.
  - It replaces the width branch of `editedOpening` (`openingEdits.ts:17-18`) for the review editor.
- **Merge:** in the editor of an opening with an `ADJACENT` neighbour, "Yanındakiyle birleştir" / "Merge with the
  one next to it" (one button per neighbour, labelled with its kind and width). The result:
  - span from the smaller offset to the larger end;
  - sill = min(sill); height = max(sill + height) − min(sill), capped at the ceiling;
  - kind and type of the wider one; swing NONE; the kind is set explicitly (checked);
  - confidence: none in the single-room review; in the home review the kept id keeps its stored `captureConfidence`
    (the API keeps it by id, §3.4), which has no effect because the kind is explicit;
  - it takes the **lower list index** of the two, and that opening's id. In the home review: if only the other one is
    in a `HomeConnection`, its id is kept instead; if **both** are, merge is blocked: "İki açıklık da başka odalara
    bağlı; birleştirilemez." / "Both openings are linked to other rooms; they can't be merged.";
  - blocked when the result overlaps a third opening or does not fit: "Birleşen açıklık duvara sığmıyor ya da başka
    bir açıklıkla çakışıyor." / "The merged opening doesn't fit the wall or overlaps another opening.";
  - announced: "Açıklıklar birleştirildi: {{width}} m" / "Openings merged: {{width}} m".
- **Add:** a button "Açıklık ekle" / "Add opening" (`testID="capture-opening-add"`) under the list.
  1. Step "Duvarı seç" / "Choose the wall": "Plandaki bir duvara dokun ya da listeden seç." / "Tap a wall on the plan
     or choose one from the list." `FloorPlanCanvas` changes `onWall(index)` to `onWall(index, along)`: the tap point
     is projected onto the wall found by `wallAtPoint` (`configurator.ts:125-135`), clamped to [0, length]. Existing
     callers ignore the second argument. List rows read "Duvar {{number}} · {{length}} m" / "Wall {{number}} ·
     {{length}} m"; a list pick has no `along`.
  2. The editor opens on the new opening: kind Kapı, width `min(0.90, wall)` (1.20 for window kinds), height
     `min(2.10, ceiling − 0.05)` (window 1.20, sill 0.90). It is centred on `along`, moved to the nearest free spot on
     that wall if it would overlap, else placed in the largest free span; if nothing fits: "Bu duvarda yeni açıklığa
     yer yok." / "There is no room for a new opening on this wall."
  3. Disabled at 20 openings, with the existing `COUNT` text.
- **Passage:** a second button "Duvarın bir kısmını geçişe çevir" / "Turn part of a wall into a passage". It runs the
  add flow with kind Kapısız geçiş and height `ceiling − 0.05` (editable).
  - A toggle "Duvarın tamamı" / "Whole wall" sets offset 0 and width = wall length (≤ 6 m, else `RANGE`). It is
    disabled when the wall has other openings: "Bu duvarda başka açıklıklar var; önce onları kaldır ya da geçişi
    daralt." / "This wall has other openings; remove them first or make the passage narrower."
  - Help: "Geçiş duvarı açar. Arkadaki alan taranmadıysa planda orası boş görünür." / "A passage opens the wall. If the
    space behind it was not scanned, the plan shows a gap there."
- New and merged openings are marked edited and count as checked. The store rebuilds `meta.openings`,
  `openingEdited` and the selection in the same update (R7).

### 5.4 Home review (2f4)
- Each saved room card (`home-review.tsx:410-500`), when unlocked, gets a button "Açıklıklar ({{count}})" / "Openings
  ({{count}})" (`testID="home-review-openings-{index}"`) and, when any are flagged, "{{count}} açıklık kontrol
  bekliyor" / "{{count}} openings to check" (`_one` / `_other`).
- It opens a full-screen sheet for that room:
  - it loads `GET /rooms/:id` (document + `updatedAt`) and takes `connectedIds` from the home's connections
    (`GET /homes/:id`);
  - it shows the room's plan and the shared `OpeningList` / `OpeningEditor` on a local draft;
  - "Açıklıkları kaydet" / "Save openings" sends `PATCH /rooms/:id {openings (all, with ids), baseUpdatedAt}`;
  - success: "Açıklıklar kaydedildi" / "Openings saved", and the home data is refetched;
  - 409: "Oda başka bir yerde değişti. Yeniden yüklendi; değişikliğini tekrar yap." / "The room changed elsewhere. It
    has been reloaded; make your change again.";
  - 400 (`OPENING_*`): the matching `capture.openings.reasons` text, else `apiErrors`.
- **Connected openings:** for an opening in a `HomeConnection`, the window-type kinds (Pencere, Sabit cam, Katlanır
  cam balkon on a parapet) are disabled in the picker, with "Bu kapı başka bir odaya bağlı." / "This door is linked to
  another room." Hiding it asks first: "Bu kapı başka bir odaya bağlı. Gizlersen bağlantı kopar." / "This door is
  linked to another room. Hiding it breaks the link."
- Leaving with unsaved changes asks "Değişiklikler kaydedilmedi. Çıkılsın mı?" / "Your changes are not saved. Leave?".

### 5.5 Rectangle resize keeps walls (2f5, ClickUp z8tj1ht05d, independent)
1. **Vertex by vertex** (`DimensionsTab.tsx:157-171`): each vertex keeps its index; `x' = x0` when `x = minX`
   (±1 mm), else `x0 + w`; z likewise. Order and winding stay, so every `wallIndex` (openings, wall finishes, curtain
   rails, wall items) still names the same side.
2. **Openings stay where they are in the room** (the moving-corner rule, chosen on purpose): on a wall whose start
   vertex sits on the max side (so it moves with the resize), `offset' = offset + (newLength − oldLength)`; on a wall
   whose start vertex is fixed, the offset is unchanged. So a door keeps its distance from the corner that does not
   move. This differs from `withWallLength` (`:103-112`), which keeps the distance from the start corner; the
   free-form branch is unchanged. One pure helper, `remapWallSpans(oldPolygon, newPolygon, spans)` in `scene-engine`,
   applies the rule to anything stored as `wallIndex` + `offset` (openings here, curtain rails in point 4).
3. **Sending the openings:** the PATCH sends **all** openings with their ids (`openings` + `baseUpdatedAt`) whenever
   any `wallIndex` or `offset` differs from the stored value. Without `openings` the API carries the stored offsets
   over unchanged (`rooms.service.ts:252-255`), so the remap would be lost. The mapping goes through a shared
   `apps/web/src/editor/openingInput.ts` (`toOpeningInput`, moved from `StyleSheets.tsx:419-430`, defensive as in
   §3.4), used by both `StyleSheets` and `DimensionsTab`, so `kind` survives a resize.
4. **Curtain rails (Q9 reversed).** Rails are scene data anchored by `wallIndex` + `offset` + `length`
   (`CurtainRailSchema`, `scene-schema/src/index.ts:287-293`; curtains are re-hung from them by `hangCurtains`,
   `editor.store.ts:468-500`). After point 2, a rail on a wall with a moving start corner would drift away from its
   window. So the open design's `curtainRails` are remapped, with these rules:
   - **Only on the rectangle resize path.** `setRoom` (`editor.store.ts:419, 2917-2960`) has seven callers:
     `DimensionsTab.tsx:236`, `StructuresTab.tsx:145`, `useStructureMovePersister.ts:29`, `StyleSheets.tsx:611`,
     `refreshRoom.ts:51`, `editor.api.ts:208` and `editor.store.ts:3091`. Its signature becomes
     `setRoom(room, options?: { wallSpanRemap?: WallSpanRemap })`. Only DimensionsTab's rectangle branch passes the
     remap it used for the openings (point 2). Every other caller, and DimensionsTab's free-form branch, passes none, and
     then the rails are not touched.
   - **Inside `relevel`.** The rail remap and the curtain re-hang run inside `relevel` (`editor.store.ts:2921-2943`),
     which is applied to `scene`, `past` and `future` (`:2944, 2956-2957`). Undo and redo therefore never bring back a
     rail at its old offset; a room edit itself has no undo entry (`:418`).
   - `setRoom` already marks the design dirty (`:2958`), so the remapped scene reaches the server with the design's
     normal save. A rail that no longer fits is clamped onto the wall, else left for validation.
5. **Shorter wall and conflicts:**
   - today a shrink that leaves an opening hanging off its wall already fails with 400 `OPENING_TOO_WIDE`
     (`rooms.service.ts:587-600`); the client checks below replace that error with a clear message;
   - an opening that would leave the wall but still fits is moved back onto it: "{{count}} açıklık yeni duvara sığsın
     diye kaydırıldı." / "{{count}} openings were moved to fit the new wall.";
   - an opening wider than the new wall blocks the save: "Yeni ölçüde {{count}} açıklık duvara sığmıyor. Önce onları
     daralt." / "At the new size {{count}} openings don't fit their wall. Make them narrower first.";
   - a moved-back or kept opening that now overlaps a neighbour blocks the save: "Yeni ölçüde {{count}} açıklık başka
     bir açıklıkla çakışıyor. Önce birini taşı ya da daralt." / "At the new size {{count}} openings overlap another
     opening. Move or narrow one first." (all keys under `editor.*`).
6. **Known limits:**
   - per-wall colours are dropped by the API on any polygon PATCH (`rooms.service.ts:308-312`), unchanged;
   - only the **open design** gets the rail remap. Other designs of the same room keep their stored rail offsets and
     may drift from their windows on a wall with a moving start corner; this is recorded for Katalog v2 (§10);
   - if the open design is never saved after the room PATCH (the app closes before the design save), its rails drift
     the same way as the other designs';
   - interior walls are re-anchored by the API (`reanchorStructures`, `rooms.service.ts:281-286`,
     `scene-engine/src/structures.ts:225-250`), which matches by wall index; vertex-preserving indices are what make
     that match right;
   - wall items other than curtains (mirror, TV, shelf, and floor items against a wall) still keep their **relative**
     place along the wall (`reprojectWallItems`, `scene-engine/src/wallReproject.ts:208-215`, CV2-12b), while openings
     and rails now keep their place in the room. On a wall whose start corner moves, such an item can shift relative to
     a door or window next to it; unchanged by 2f5;
   - a resize can still be refused by the API with `STRUCTURE_INVALID` (a column or interior wall left outside the
     room or over a door); DimensionsTab shows it as today (`editor.structures.blocksResize`), it is not pre-checked.
7. **Tests:** the stored polygon is always CCW (`rooms.service.ts:571-573`), so a CW rectangle test is defensive only;
   the real cases are vertex 0 at each of the four corners (§8.4).

The same component serves the mobile room screen (WebView), so the fix covers both.

## 6. Accessibility
- The plan stays `aria-hidden` (`capture-review.tsx:118`). Every plan action has a list path: wall choice by list,
  opening choice by row.
- Row `accessibilityLabel`: kind, wall, width, then the reasons or "Kontrol edildi", joined with " · ".
- `Choice` options get `accessibilityRole="radio"` and `accessibilityState={{ selected, disabled }}`
  (`OpeningEditors.tsx:19-31` has neither); a disabled option keeps its reason as `accessibilityHint`. The anchor,
  folding position and "Duvarın tamamı" controls expose their state.
- Merge, add and save results are announced (`announceError` for errors, a polite live region for success). Blocking
  errors use `accessibilityRole="alert"` as today.
- Flags never rely on colour alone: every reason is text.
- `maxFontSizeMultiplier={MAX_FONT_SCALE}` on new text; touch targets ≥ 44 pt; modals keep `accessibilityViewIsModal`.
- Web (2f1 label, 2f5 messages): `Alert` components, as the rest of DimensionsTab.

## 7. Edge cases
| Case | Behaviour |
|---|---|
| Two RoomPlan doors overlap on one wall | 2f0 merges them; the room saves (single-room and home upload) |
| A RoomPlan window overlaps a door | the smaller is trimmed, or dropped below 0.30 m |
| Old document without `kind` | parses; effective kind from type; flagged only by the rule |
| Old client re-sends openings without `kind` | API keeps the stored kind (if still allowed for the type) |
| Type changed DOOR → WINDOW by an old client, stored kind SLIDING_DOOR | the kept kind is dropped, no error |
| `kind` not allowed for `type`, or `kind: null` | 400 `OPENING_KIND_INVALID` / 400 validation |
| Kind-only PATCH on a scanned room | `captureStatus` unchanged, no re-check |
| Merge where both openings are connected | blocked with a message |
| Connected door → window kind in home review | blocked with "Bu kapı başka bir odaya bağlı." |
| Opening wider than 6 m after extend / merge / whole-wall passage | `RANGE` blocks; a longer wall needs two openings |
| Whole-wall passage on a wall with other openings | toggle disabled with a message |
| Sliding door / folding glazing chosen on a door with a swing | swing is reset to NONE; this is a geometry change, so on a scanned room it re-queues the capture check (Q6 strips only `kind` / `captureConfidence`). No API change |
| Passage height above the ceiling | `HEIGHT` warning, non-blocking as today |
| 20 openings | add disabled; merge still allowed |
| Wardrobe "door" 298.6 cm | flagged `WIDE`; the M9 rule (b) will reclassify it before review (§10) |
| Rectangle resize with a door near the shrinking end | moved back onto the wall, with the message |
| Rectangle resize, the moved-back door now overlaps a window | the save is blocked with the overlap message |
| Rectangle resize with a curtain rail on a wall whose start corner moves | the open design's rail moves with its window; other designs of the room keep the old offset (limit) |
| Three RoomPlan parts overlapping in a chain on one wall | the sweep repeats until one or two clean openings remain |

## 8. Tests
1. **Unit (scene-engine / scene-schema, Vitest):**
   - `openingsOverlap` with the shared ε: touching passes, 2e-6 m overlap fails;
   - an old document parses; `kind` / `captureConfidence` optional; unknown values rejected;
   - `effectiveOpeningKind` and `kindAllowed` for every type; `OPENING_KIND_REGISTRY_KEY` names live registry keys;
   - `extrudeRoom` with a whole-wall passage (offset 0, width = wall, height = ceiling − 0.05) leaves only the lintel
     strip on that wall and the other walls intact.
2. **API e2e (`apps/api/test/rooms-opening-kind.e2e.ts`):**
   - each create path (rect, polygon, template, `/rooms/capture`, `/homes/capture/rooms`) stores `kind`;
     `captureConfidence` only on the capture paths;
   - PATCH keep rule: absent keeps; a type change drops an incompatible kept kind; a new id has none;
     `captureConfidence` in a PATCH is ignored;
   - `kind: null` → 400; `OPENING_KIND_INVALID` (PASSAGE on DOOR, FIXED_GLAZING on DOOR);
   - an old-shape body works; an unknown field is still a 400;
   - **a kind-only PATCH keeps `captureStatus`** and enqueues no check; a width change still sets PENDING;
   - copy / share keeps `kind`; `room_openings` rows unchanged;
   - two overlapping openings in a `/homes/capture/rooms` body → 400 `OPENING_OVERLAP` (documents the API side of
     2f0); deferred from 2f0 to this 2f1 e2e file (2f0 covers the tolerance with a `rooms.service` unit test).
3. **Jest (mobile):**
   - 2f0: `normalizeCapture` with two overlapping RoomPlan doors on one wall → one door, `OPENINGS_MERGED`; door over
     window → trimmed; sliver below 0.30 m → dropped; glass-door mark wins; the cut to 20 happens after; **the home
     upload path** (`homeUploader` with a fixture of overlapping doors) posts a body without overlaps;
   - 2f0 `resolveOpeningOverlaps`: a chain of three overlapping openings resolves in repeated passes to a clean set; the
     wider (not the larger-area) one wins; a narrower one sticking out on both sides keeps its longer outside part, or
     is dropped when that part is under 0.30 m; two same-type parts whose merge would exceed 6 m are trimmed instead;
     two overlapping manual openings are merged; a glass-door opening added by the marks loop is included;
   - 2f0: a capture summary holding `OPENINGS_MERGED` round-trips through `summaryStorage` (write, read, parse);
   - 2f0: `OVERLAP` blocks in `validateCapturedOpenings`, `applyOpeningCorrection` refuses an overlap with another
     opening, the editor disables "Bitti";
   - `openingReviewReasons`: 1.49 vs 1.50 m; medium / low / high; gap 0.30 vs 0.31 m; other wall not adjacent; an
     explicit kind clears the reasons;
   - kind → type mapping; folding position sets type and sill; swing hidden and forced NONE for SLIDING_DOOR and
     FOLDING_GLAZING; Bitti writes the kind;
   - split: the door part is `DOOR`, the remainder keeps the original effective kind, both checked;
   - split edges: a 1.20 m window split with a 0.90 m door on each side, with a neighbour touching the original's end
     → both parts lie exactly inside the original span and no `OVERLAP` with the neighbour;
   - `resizeAnchored`: "1,67" → "" → "2,14" for each anchor equals a direct 2,14; clamped at both wall ends; change
     the wall, then the width → centred on the new wall, not the old wall's offset; an offset edit or an anchor change
     re-bases the same way;
   - merge: span, sill, height = max(top) − min(sill) capped at the ceiling, swing NONE, lower index and its id,
     connected id kept, both connected → blocked, overlap with a third → blocked;
   - `FloorPlanCanvas` `onWall(index, along)`: projection and clamping;
   - add: centred on `along`, nudged off an overlap, largest free span without `along`, no space, at 20;
   - passage: whole wall; toggle disabled with other openings; height default;
   - `buildCapturePayload` carries `kind` and `captureConfidence` from meta (single-room and home uploader);
   - `OpeningList` / `OpeningEditor` without the store (callbacks only);
   - home-review sheet: PATCH body with all ids and `baseUpdatedAt`; 409 reload; connected door cannot become a
     window kind; hide confirmation; unsaved-changes prompt; hidden before unlock;
   - accessibility: options expose `selected` / `disabled`.
4. **Web (Vitest):**
   - `openingInput.ts` `toOpeningInput`: sends an allowed `kind`, omits an incompatible or missing one, never sends
     `captureConfidence`; used by both StyleSheets and DimensionsTab; the card shows the label;
   - `DimensionsTab.test.tsx`:
     - vertex 0 at each of the four corners keeps every wall index;
     - **grow the width:** a door on the top wall (start corner on the max side) keeps its room position after the
       PATCH round-trip, and the PATCH body carries all openings with ids and their `kind`;
     - no opening offset changes → the PATCH carries no `openings`;
     - a door moved back onto a shorter wall; a too wide door blocks the save; a moved-back door overlapping a window
       blocks the save with the overlap message; a resize the API refuses with `STRUCTURE_INVALID` still shows
       `editor.structures.blocksResize` (existing behaviour, not pre-checked on the client);
     - the unconfirmed draft opening is left out of the PATCH and carried over (remapped, kept if it fits, else
       cancelled with `editor.draftOpeningCancelled`);
     - a CW input (defensive);
   - `remapWallSpans` (scene-engine) and `setRoom`: a curtain rail on the top wall moves with its window when the width
     grows; its curtain is re-hung; a rail on a fixed-start wall is unchanged; the design is marked dirty;
   - `setRoom` without `wallSpanRemap`: a free-form wall-length edit in DimensionsTab leaves every rail offset
     unchanged; `refreshRoom` with the same polygon is a no-op for the scene's rails;
   - undo / redo: resize (rail remapped), undo, then redo → the rail stays over its window in every state, because
     `past` and `future` were remapped too;
   - `reanchorStructures` (`scene-engine/src/structures.ts:225-250`): an interior wall attached to wall 2 stays on wall
     2 after a vertex-preserving resize of a rectangle whose vertex 0 is not the min corner.
5. **Web e2e (Playwright):** resize a scanned rectangular room with a door on wall 3 → the door stays on wall 3, at the
   same place.
6. **Owner phone protocol** (dev client; results in `P3-2f-validation.md`; no geometry committed):
   1. A room where RoomPlan produced overlapping openings (or the fixture build) saves, single-room and in a home scan.
   2. Storey 1, the 214 cm glazed opening: listed under "Kontrol edilecek"; extend it from the centre to 2.14 m (or
      merge the parts); save; the editor shows one opening of 214 cm.
   3. Storey 4 balcony: set Katlanır cam balkon (parapet and floor level), Sabit cam and Sürme kapı; reopen the room in
      the editor → the labels are shown; the room's capture check status did not change.
   4. Storey 3 bedroom: turn the middle of the 2.76 m remnant into a passage; check the plan and 3D.
   5. Whole-wall passage on a short wall without openings → only the lintel remains in 3D; on a wall with a door → the
      toggle is disabled with the message.
   6. Home scan: set a kind and add an opening from the home review; door links unchanged; a linked door cannot become
      a window.
   7. VoiceOver: the whole flow of steps 2 and 4 without the plan.
   8. Resize a rectangular room with a door on its third wall in the editor → the door stays on its wall and in place;
      with a curtain on a rail over a window on the top wall, grow the width → the rail and curtain stay over the
      window; open a second design of the same room → its rail may sit off the window (known limit, §5.5 point 6).

## 9. Parts (each: spec slice → architect → implement → reviewers → commit)
Strict order **2f0 → 2f1 → 2f2 → 2f3 → 2f4**; **2f5 is independent** and can ship at any time.

| Part | Work | Depends on | Reviewers |
|---|---|---|---|
| **P3-2f0** overlap fix | §3.0: shared ε, `resolveOpeningOverlaps` sweep before the sort and cut, blocking `OVERLAP` (store + editor), `OPENINGS_MERGED` in `types.ts` and `summaryStorage.ts`, tests | — | code, iOS/capture |
| **P3-2f1** schema + API | §3.1–3.4: schema fields and helpers, registry map, DTO, `buildOpenings`, keep rule, `OPENING_KIND_INVALID`, fingerprint strip, api-client regen, defensive `toOpeningInput` + label, tests §8.1, §8.2, §8.4 | 2f0 | API, security, web |
| **P3-2f2** type picker + rule | §4, §5.1, §5.2 in the single-room review; `OpeningList` / `OpeningEditor` split; payload sends `kind` and `captureConfidence` | 2f1 **deployed** (`forbidNonWhitelisted`) | code, mobile UX, accessibility |
| **P3-2f3** add / extend / merge / passage | §5.3; `resizeAnchored`; `onWall(index, along)` | 2f2 | code, mobile UX, accessibility |
| **P3-2f4** home review | §5.4; shared components on a server draft; connected-opening rules | 2f3 | code, mobile UX, API |
| **P3-2f5** rectangle resize (z8tj1ht05d) | §5.5: vertex-preserving resize, `remapWallSpans`, openings in the PATCH, rail remap in `setRoom`, shared `openingInput.ts`, conflict messages, tests | — | web/editor, code |

Each part is small: 2f0, 2f1 and 2f5 about one day; 2f2–2f4 about one to two days each.

## 10. Interface notes
- **Katalog v2 z8tj1hpghn:** binds door, window and curtain products by `effectiveOpeningKind`, not by `type`.
  Suggested categories (catalogue decision): DOOR, SLIDING_DOOR → `kapi`; WINDOW, FIXED_GLAZING → `pencere`;
  FOLDING_GLAZING → a new `cam-balkon` category; PASSAGE → none. `OPENING_KIND_REGISTRY_KEY` is the bridge to the
  capture registry; the catalogue task may add registry keys for the two glazing kinds. Today's `OpeningProductPicker`
  (`:15`) maps by type and is left alone here. Curtains bind to rails (`CurtainRailSchema`, `index.ts:287-293`),
  which are per design and anchored by `wallIndex` + `offset`. 2f5 remaps them only in the open design on a rectangle
  resize; a rail in another design of the same room can drift from its window. Curtain binding by opening should fix
  that, for example by anchoring a rail to an opening id.
- **M9 wardrobe rule (b):** it runs on the normalized input **after** 2f0 and **before** the review rule. When it
  reclassifies a wide "door" as a built-in wardrobe, it removes that opening from `openings` (and adds the storage
  object). The review takes its list fresh after that step; no kind for wardrobes is added here.
- **M9-1b suggestions:** may pre-fill a *suggested* kind for display only. A suggestion is not an explicit `kind`, so
  the opening stays in "Kontrol edilecek" until the user confirms it.

## 11. Risks
- **R1, kind erased by old clients.** Installed builds and the web editor rebuild openings field by field. Mitigated by
  the API keep rule (§3.4) and the defensive web pass-through.
- **R2, deploy order.** A phone build that sends `kind` to an API without it gets a 400 on save (`main.ts:29-33`). 2f1
  must be live on `main` before a 2f2 build is handed out.
- **R3, capture re-check.** Resolved by Q6: kind and confidence changes do not re-queue; any geometry edit in review
  (width, merge, add, passage) still does, which is intended.
- **R4, connections and review edits.** Connections are made only by the capture layout PUT, from the current server
  openings (`homeUploader.ts:401-436`), and a pair needs at least one DOOR (`homeDoors.ts:72`). After unlock the
  uploader normally sends no PUT (`finalLayoutAcknowledged`, `homeUploader.ts:372-379`), but the "Tekrar dene" retry
  on a layout error (`home-review.tsx:146-151`) still sends one. That PUT sees review edits: an added door or passage
  can gain a capture connection, and a connected door changed to a window kind would lose its pair, which is why §5.4
  blocks that change. Without a retry, review edits never change connections (Q5).
  **Limit (2f4):** moving a linked opening (another wall, or its centre more than 0.30 m away) is allowed with a warning
  only; a later retry PUT may then not match it again and the link is lost.
- **R5, a passage onto unscanned space** shows a hole to nothing. The help text says so; the right fix is P3-4.
- **R6, 2f0 changes scanned geometry.** Merging or trimming overlaps alters RoomPlan output. It is limited to true
  overlaps (> ε) on one wall, reported by `OPENINGS_MERGED`, and covered by fixtures.
- **R7, index-based store.** The capture store edits openings by index (`store.ts:161-222`); merge and add shift
  indices, so `meta.openings`, `openingEdited` and the selection are rebuilt in the same update.

## 12. Open questions
Decided by the orchestrator (2026-10-31):
- **Q1 Numbering:** renamed to P3-2f; P3-7 stays home-wide design.
- **Q2 `PASSAGE`:** yes, "Kapısız geçiş" is the sixth kind.
- **Q3 Prisma column:** no, the kind lives in the document only for now.
- **Q4 Web picker:** phone review only in this phase. The web editor shows the label and passes `kind` through; the
  picker comes with Katalog v2 z8tj1hpghn.
- **Q5 Connections after review:** an added door or passage stays as it is; connection matching belongs to P3-3 (see
  R4 for the retry case). A moved linked opening is only warned about in 2f4 (R4 limit).
- **Q6 Fingerprint:** `kind` and `captureConfidence` are stripped before the comparison in `rooms.service` only.
- **Q7 Overlap:** an existing bug; fixed first in P3-2f0, and `OVERLAP` is blocking in review.

Still open:
- **Q8 Thresholds.** 1.50 m and 0.30 m are first guesses from P3-1; run 2 may adjust them.
- **Q9 Curtain rails on resize — decided in rev 3 (architect, reversed):** remapped in 2f5 for the open design
  (§5.5 point 4). The rest, remapping other designs of the same room on the server, is **not** in P3-2f. It is a
  dependency of Katalog v2 z8tj1hpghn (opening-bound curtains, §10).
