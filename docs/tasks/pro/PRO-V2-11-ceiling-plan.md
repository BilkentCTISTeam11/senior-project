# PRO-V2-11: Ceiling plan sheet

ClickUp: v2-11, parent "İç mimar Pro paketi" (z8tj1j61x2).

Status: **spec, reviewed (architect review, §10); all three PRs done, the sheet behind `VITE_CEILING_PLAN`, off.** Decisions Q3–Q6 (§9) await the owner's sign-off.

| PR | Content | Visible change |
| -- | ------- | -------------- |
| 1 `chore/plan-drawing-shared-shell` | this spec, golden hashes of the present plan output, then the move of shared code out of `homePlanDrawing` | none |
| 2 | the read endpoints of §2, their e2e tests and the generated client | none |
| 3 | ceiling regions, the drawing, the DXF line type, the dialog behind `VITE_CEILING_PLAN` | only with the flag on |

## 1. Goal and acceptance (from ClickUp)

Bring the ceiling information that is already in the model out as a sheet: borders of the suspended ceiling, level labels, hidden LED
lines and light fixture symbols, as DXF and PDF through the v1-4 code.

**Acceptance:** the ceiling plan of the test home shows all level differences correctly (the exact numbers are in §8).

## 2. Data

A plan export has no ceiling today: `GET /homes/:id` returns only the flat `ceilingHeight` of a room, and
`GET /home-designs/:id/furniture` leaves ceiling items out by design.

**D1. Two reads with one answer,** modelled on the furniture read:

- `GET /home-designs/:id/plan-rooms?levelId=`: the rooms with the designs of this set.
- `GET /homes/:id/plan-rooms?levelId=`: the rooms as they are, without a scene.

`levelId` is optional; without it the answer holds all levels. The web always calls without it, because an upper
sheet needs the height of a tall room below. The capability is `home-plan-rooms@1`; the web shows the entry only when the server publishes it.

```
{ format: 'home-plan-rooms@1',
  rooms: [{ spaceId, roomId, designId, invalid, document, scene, skipped: { unknownProduct, child } }],
  products: [{ productId, fixtureType, categorySlug }] }
```

| Field of a room | Content |
| --------------- | ------- |
| `spaceId`, `roomId` | ids |
| `designId` | the member design; null on the home route and for a room without one |
| `invalid` | null, `'DOCUMENT'` or `'SCENE'`: which stored part does not parse. That part is null in the answer. `'DOCUMENT'` when neither part parses |
| `document` | passes `RoomDocumentSchema`: outline, ceiling height, `walls`, `openings`, `structures`, `structureOpenings`, `raisedAreas`, `ceilingAreas`, `ceilingFrame` and the captured lighting; every other field at its empty default. Captured lighting is chosen by `toCaptureKey(category, undefined, rawCategory)`, not by the prefix of the stored text. Without the `origin` of areas and frames and the `captureConfidence` of openings, which no drawing reads |
| `scene` | `designZones` without the zone's `name`; the `capturedEdits` of the lights in `document`; `items`: the `CEILING` items without a `parentItemId`, each with its size `w`, `d`, `h` in metres; `itemIds`: the ids of **all** items. Null without a design |
| `skipped` | the numbers of ceiling items that are not in `items`: `unknownProduct` (no longer in the catalogue) and `child` (with a `parentItemId`) |

- **The size belongs to the item,** because two items of one product can differ: the listed size, with a configured or stretched size on top. There is no
  fallback to the size of the 3D file: the database guarantees a listed size (`products_dims_positive_finite`). An off-platform item has the size of
  its product, and the size saved with the item once that product is deleted.
- `products` holds each product of the items once, also the owner's off-platform products (`fixtureType` `NONE`, `categorySlug` null).
- One `REPEATABLE READ` transaction. Only the owner's live, placed rooms that are not templates. An unplaced room is absent, which is no error; the web
  notes it as today. A foreign or unknown home, set or level is a 404.
- No prices, no product, vendor, supplier or room names, no links, no photos.

**In the web and the engine**

- **Every room field used in the drawing comes from this answer**: outline, height, walls, openings and all the rest. The home gives only the
  placement, the levels and the connections, and the name and kind of each room, which the answer does not have.
- The web fetches it on every download, like the furniture. If it fails, nothing is downloaded and the dialog shows the error. If an outline
  differs from the home's, or a placed room of the one is not in the other, the existing "home changed" error is shown and the home is loaded
  again, because the placement belongs to the home as it was.
- A room with `invalid` set, or an unknown `format`: the web refuses the sheet, and for a room it names
  it. A sheet with a missing ceiling is never produced.
- `itemIds` is merged with the items before `effectiveCapturedObjects` is called, so a scanned light that an item replaced stays hidden, also
  when that item is not on the ceiling.
- The engine builds each room with `effectiveRoom(document, scene)`, the call the 3D editor makes. **Structures, openings and raised areas also
  come from the effective room**: a designed partition, opening or podium is on the sheet. The walls and openings are therefore equal to the
  floor plan's only in a room whose design adds none.
- A room without a design in the set is drawn from its document, and a note names it.
- v2-12 can use the same read.

## 3. Drawing convention

- **D2. A reflected ceiling plan, not mirrored.** The ceiling is drawn as if projected onto the floor and seen from above, with the same
  rotation and origin as the floor plan, so the two sheets lie on top of each other. This is the common practice for ceiling plans; the
  sheet does not claim a particular standard. It prints: "Tavan planı: yukarıdan bakış, kat planı ile aynı yönde (aynalanmamış)."
- Drawn as on the floor plan: room outlines, cut walls and columns with their fill, window symbols, level marks, notes and title block.
- **Doors** are an opening with two jamb ticks (the present passage symbol): no leaf and no arc. Doors and windows have no size text.
- **Not drawn:** furniture, room areas, open-plan zone names, room dimensions, stair treads and arrows.
- **Stairs.** The opening of a stair that goes up from a room is known (`roomStairView(...).ceilingRings`) and cuts the ceiling in 3D. It is
  drawn as an outline with both diagonals and the word "MERDİVEN BOŞLUĞU"; no label is placed in it. On the upper level the ceiling goes on
  above the stair, so that sheet has only the thin dashed outline of the opening in its floor, with the words "MERDİVEN BOŞLUĞU (döşeme)" on one to three
  lines. They are placed last, inside the opening, and never cross a line, a name, a height or a symbol; where they have no place, as in most
  openings at 1/100, the legend has the row "Merdiven boşluğu (döşeme)" instead.
- **A gallery void** is not an opening in the ceiling below it: the tall room has its normal ceiling at its full height, so the lower sheet shows
  that ceiling with its labels and nothing else. Only the upper sheet has the thin dashed outline, with "BOŞLUK".
- An outdoor space (balcony, terrace, garden) has its outline, name, walls and raised floors, and no ceiling. What hangs there is in a note (D7).

## 4. Levels

- **D3. One source.** A new pure function `ceilingRegions(room)` builds the visible regions from the faces that `extrudeRoom` uses for the 3D
  ceiling, and has no height arithmetic of its own.
  - Where faces overlap, the lower one is visible, as in 3D. `ceilingRecessModelOf` already names the planes and their boundary segments for
    flat rooms; the regions extend it to slopes. Two slopes that cross are split along the line where their planes meet. Polygons are combined
    with `unionMulti`, `differenceMulti` and `intersectMulti` of `offsetRing.ts`, whose operations go through `polygonClip.ts`, the engine's only
    door to the polygon library. An operation that gives no result is an error, which is passed on: the dialog names the room and no sheet is made.
  - Remainders smaller than 0.001 m² (10 cm²) come from rounding and are dropped: no border, no label.
  - Touching faces of the same height (the walls of a frame band) become one region. The main ceiling is the remainder.
  - A hanging wall is drawn while some part of it shows below the visible ceiling, measured on these regions, so on the ceiling that 3D builds.
  - The number of a region is the height of its own faces. This is `ceilingElevationAt` in every room but one kind: when a frame is so wide
    that it has no open centre, 3D draws no frame, while `ceilingElevationAt` lowers the whole room. **The sheet follows 3D**: it draws no
    frame, writes the height of the visible ceiling and adds the note of D7.
- **D4. Format:** `h=2,60`, metres with a comma, as in the present room label: the height above the room's **main finished floor**. It is not
  reduced where the floor is raised. A raised floor keeps its dashed outline and its own mark, relative to ±0,00 as today (`+0,15`). Every
  sheet says both.
- **D5. On a slope** the label gives both ends, `h=2,30–2,60`, with an arrow that points to the low side. The narrow faces of a chamfer have
  only the arrow, because the flat regions on both sides carry their numbers.
  A sloped frame has one sloped region per wall, all with the same two ends. It gets **one label per frame**, in the region with the largest
  area; when areas are equal within 0.001 m², in the one with the lowest wall index. Every region keeps its own arrow. The same rule holds for
  each sloped step of a profile.
- A hanging wall is dashed as today and labelled with its underside (`structureBottom`), unless the dropped ceiling hides it.
- **D6. Placing the labels.** The room's number and name go into its widest region, together with that region's `h`. Every region gets a
  label at today's plotted size (2.5 mm). The order of attempts is fixed:
  1. the widest free point of the region, clear of symbols, stair openings and earlier labels;
  2. beside the region, at most 1 m away, with a leader that ends in a **dot inside the region**;
  3. a **key letter** in the region, and the same letter in the notes: "Tavan kotu a: 1 Salon h=2,62."

  So a level never loses its place on the plan, and no height is made smaller. Where no region has room for the name and its height together, the
  heights are placed first and the name after them: over a border if need be, or as one small line ("Z-02 Mutfak"), rather than over a wall. In a
  room with a single height the name goes first, and the height beside it on a leader.
- **D7. Nothing that is left out vanishes silently.** The notes name, per room and kind:
  - what the design holds for this sheet but the engine refuses (`designOf(room).conflicts`), on the ceiling and also walls, linings from floor to
    ceiling, doors, windows and raised floors: "Çizilmeyen öğe: 1 Salon, 1 ışık hattı, 1 sarkan duvar."; and an element of a kind that this
    build does not know;
  - what hangs in an open space: "Açık alan, tavanı çizilmedi: 5 Balkon, 2 tavan ürünü.";
  - every room for which `validateCeilingAreas` reports something: "Tavan ölçüleri tutarsız, yerinde kontrol edin: 2 Hol.";
  - ceiling products that are no longer in the catalogue (`skipped.unknownProduct`), and those that belong to another product (`skipped.child`);
  - in a design set, the rooms without a design.

  Only what is missing on **this** sheet is named. `planCeilingConflicts.ts` holds every code of the engine in one of two lists; a new code that is
  in neither does not compile. What is left out without a word stands there too, with its reason. `planCeilingConflicts.test.ts` goes through every
  kind of zone, every code and every skipped reason: each one leads to a drawing, a legend row or a note, or is in a list. Not named besides:
  scanned lamps that hide or that hang on a wall, a hanging wall above a lower ceiling (as in 3D), and openings that a designed wall holds in
  itself (reserved; nothing draws them yet).

## 5. Elements, symbols and layers

| Element | Drawing | Layer |
| ------- | ------- | ----- |
| Dropped area: rectangle, polygon, split, band, with holes | solid border of the visible region | `A-CLNG--E-` |
| Frame, plain or with a profile (a profile starts with `{ run: 0, drop }`) | border between two levels, one line per step | `A-CLNG--E-` |
| Transition (chamfer, full slope) | border and slope arrow | `A-CLNG--E-` |
| Thin slab or cove lip | as its solid twin: the plan shows the underside | `A-CLNG--E-` |
| Ceiling preset of a design | as its areas and frame | `A-CLNG--E-` |
| Ceiling zone (finish only) | thin dashed border; the finish is not named | `A-CLNG--E-` |
| Skylight | rectangle with both diagonals, size in cm (`120/80`) | `A-CLNG--E-` |
| Product on the ceiling that is not a light | plain outline, "Tavan ürünü (aydınlatma değil)" | `A-CLNG--E-` |
| Off-platform product on the ceiling | plain outline with its size in cm, "Tavan ürünü (tür belirsiz)": nothing says whether it is a light | `A-CLNG--E-` |
| Level labels, leaders, key letters, sizes | text | `A-CLNG--T-` |
| Hidden LED: cove, shadow gap at the ceiling | **dash-dot line** along the strip | `E-LITELDE-` |
| Visible LED: slot, wall washer | broad solid line along the strip, 0.70 mm on paper | `E-LITELDE-` |
| Placed ceiling light | symbol at the product's size and yaw, at least 2.5 mm on paper | `E-LITE--E-` |
| Existing (scanned) ceiling light | the same symbol **dashed**, with an "M" beside it on the plan | `E-LITE--E-` |

- **Symbols** are chosen by category first, then by fixture type: spot (`spot`), track spot (`ray-spot`), flush light (`plafonyer`), ceiling
  fan (`tavan-vantilatoru`), LED strip (`led-serit`); then chandelier, pendant, panel and linear by type. A light that matches none gets the
  symbol "Aydınlatma (tür belirsiz)".
- Existing lights come from `effectiveCapturedObjects`, so one that the design hides or replaces is not drawn and one that it moves is drawn
  at its new place.
- LED lines use the strips of `designOf(room).lightLines`. A shadow gap lies in the wall line itself, so it is drawn 1 mm (on paper) inside the room. Whether a light is switched on does not matter.
- **Dash-dot (D8):** on paper 4, 1, 0.5, 1 mm; in the DXF a line type `DASHDOT` with 200, −50, 25, −50 at `$LTSCALE` 1, on polylines with flag
  128, so that the pattern runs through the corners. A line shorter than one pattern (6.5 mm on paper) is drawn solid between two short end
  ticks, so it is not mistaken for a border.
- **Existing lights in the DXF** are dashed at a quarter of the scale of `DASHED`, with flag 128 on their polylines: the sides of a circle are
  shorter than a dash, so without the flag the lamp would look solid. Both are written in these blocks and their legend rows only.
- **Line weights:** cut walls 0.50 mm as today, ceiling borders and hidden LED 0.25 mm, visible LED 0.70 mm (in the DXF a polyline width), so
  that it is no border on a black print, fixtures 0.18 mm, text 0.13 mm.
- **Legend.** "TAVAN LEJANDI" lists only what is on the sheet: each symbol or line type, its name and the number of pieces, or metres for LED;
  existing lights have their own rows. On the PDF it takes the place of the furniture legend; in the DXF it stands right of the plan,
  with its symbols as plain lines, so that counting the inserted blocks gives the numbers of the legend. On an A4 the legend and the notes share the
  column right of the plan. Product
  names are not listed (v2-12).
- **Notes that this sheet keeps:** the export notice, the tolerance note, the outer wall note, unplaced and overlapping rooms, unmatched doors
  and the relative level note. It leaves out the unknown door swing, furniture and opening size notes, and adds D2, D4 and D7.

**Not drawn, and why**

- Shadow gap at the floor, LED in wall panels, niches, joinery and stairs, sconces, floor and table lamps: they are not on the ceiling.
  They belong to the lighting plan (v2-12).
- Joinery that reaches the ceiling is not drawn: the ceiling is shown as if it went on above it.
- Curtain rails: Q5.
- Beams: the model has no beam field yet; a hanging wall stands for one. The same holds for sloped roofs, which the schema only reserves.

The new layers, blocks and line type are written **only** for a ceiling plan. Every present DXF, SVG and sheet stays the same byte for byte,
which the hashes of PR 1 prove.

## 6. Files and extension points

- **PR 1**, engine: `planDrawing.golden.test.ts` with its hashes, from unchanged code, in a commit of its own. Then the parts of
  `homePlanDrawing` that a second drawing needs move into small functions, **called in the same order as today**. One "draw the shell" call is
  not possible: outlines are interleaved with labels, raised areas and zones; the door step also writes to the report; and DXF handles follow
  the order of the entities.
- **PR 2**, API: the two reads and the capability; e2e; the generated client.
- **PR 3**, engine: `ceilingRegions.ts`, `planCeiling.ts` (`homeCeilingDrawing(input, planRooms, levelId, options)`), `planDxf.ts` and
  `planSheet.ts` (line type, symbol legend). Web: the dialog, `planExport.ts`, the two pages, locales, the flag. `polygon-clipping` (MIT) is
  in `THIRD_PARTY_NOTICES.md` since #342.

What later work can use, and nothing beyond it:

1. the shared functions of PR 1 and the read of PR 2, for v2-12 (lighting plan) and v2-26 (demolition plan);
2. `linetype?: 'dashed' | 'dashdot'` next to the present `dashed`;
3. `symbolLegend` rows (symbol, text, quantity) in `PlanDrawing`;
4. one table of sheet kinds in `planExport.ts` (label, file suffix, data it needs). v2-13 adds rows.

v2-15 needs nothing here: the revision field exists.

## 7. The dialog

- **Flag `VITE_CEILING_PLAN`**, a web build flag like `VITE_CAMERA_LENS`: empty (default) is today's dialog exactly, `1` turns the sheet on.
  It passes through `.env.example`, `infra/docker/web.Dockerfile`, `infra/docker-compose.tunnel.yml` and `infra/.env.production.example`.
- With the flag on, the select "Pafta" gets the entry **"Tavan planı"** and is shown on the home page and in a design, for both formats
  (today only for the PDF of a design). The defaults stay: survey on the home page, furniture in a design.
  The title and the hint of the dialog follow the chosen sheet; with the flag off they stay as they are.
- Level choice, ±0,00, paper, scale, title block, acknowledgement and "does not fit" work as they do today: one DXF per level, one PDF page
  per level, A3 or A4, 1/50 or 1/100. All levels share one origin. There is no choice of a single room (Q4).
- Files: `<home>-<level>-tavan.dxf` and `<home>-tavan-pafta.pdf`. Sheet name: "Tavan planı – Zemin".
- Text on the drawing is Turkish, as today; both writers already handle Turkish letters. New dialog texts, tr and en:

| Key (`homes.export.*`) | tr | en |
| ---------------------- | -- | -- |
| `sheetCeiling` | Tavan planı | Ceiling plan |
| `ceilingTitle` | Tavan planını dışa aktar | Export the ceiling plan |
| `ceilingHint` | Tavan kotları, asma tavan sınırları, gizli LED ve tavan armatürleri. | Ceiling heights, suspended ceiling borders, hidden LED and ceiling fixtures. |
| `ceilingLoadFailed` | Odaların tavan bilgisi alınamadı. Hiçbir dosya indirilmedi; yeniden dene. | The ceiling data of the rooms could not be loaded. Nothing was downloaded; try again. |
| `ceilingRoomInvalid` | "{{room}}" odasının kayıtlı bilgisi okunamadı. Hiçbir dosya indirilmedi. | The stored data of the room "{{room}}" could not be read. Nothing was downloaded. |
| `ceilingDrawFailed` | "{{room}}" odasının tavan sınırları hesaplanamadı. Hiçbir dosya indirilmedi. | The ceiling borders of the room "{{room}}" could not be computed. Nothing was downloaded. |

- No Pro gate, like the present plan export (v1-4 D12). The published plans of a client presentation stay furniture plans only.

## 8. Tests

**Test home.** No home fixture in the repository has a lowered ceiling (`evimStairHome.json` and the home corpus are flat), so PR 3 adds one,
`__fixtures__/ceilingHome.ts`: two levels joined by a stair, every room turned in its own frame. The heights below were read from the engine on
main. `validateCeilingAreas` reports nothing for these rooms, except for Giriş, which is there for that reason.

| Room (m), height | Ceiling and design | Expected |
| ---------------- | ------------------ | -------- |
| Salon 6.0 × 4.0, 2.80 | frame profile: ledge 0.30 and lip 0.15 at drop 0.20, cove LED; a designed partition; a designed hanging wall, drop 0.35; a slot that crosses it | `h=2,80` `h=2,60`; one dash-dot line on each wall; both designed walls, `h=2,45` on the hanging one; the slot only in the note |
| Yatak odası 4.0 × 3.5, 2.70 | split, drop 0.15; raised floor split 0.15 | `h=2,70` `h=2,55` `+3,15` (from ±0,00 on the ground floor) |
| Hol 4.0 × 2.4, 2.60 | flat; the stair starts here, along a long wall | `h=2,60` beside the stair opening, "MERDİVEN BOŞLUĞU" in it |
| Koridor 4.0 × 2.0, 2.60 | full slope over 3.0 m, drop 0.30 | `h=2,60` `h=2,30–2,60` and its arrow |
| Mutfak 3.5 × 3.0, 2.70 | chamfered area, drop 0.20; two overlapping areas, drops 0.10 and 0.25; scanned hanging wall, drop 0.30 | `h=2,70` `h=2,50` `h=2,60` `h=2,45`; wall `h=2,40` |
| Banyo 2.0 × 1.5, 2.40 | the whole room dropped 0.10 | `h=2,30` only |
| Giriş 2.0 × 1.5, 2.60 | frame 0.80 wide, drop 0.20: no open centre | `h=2,60`, no frame line, and the note |
| Çatı odası 5.0 × 4.0, 2.90 | profile with two steps, 0.30 and 0.15; skylight 1.20 × 0.80; slot; spots; an off-platform ceiling light | `h=2,90` `h=2,75` `h=2,60` `120/80` |
| Ebeveyn 4.0 × 3.6, 2.80 | sloped frame 0.50 wide, drop 0.25 | `h=2,80`; `h=2,55–2,80` once, and four arrows |
| Yemek 4.0 × 3.4, 2.75 | area with a hole, drop 0.18 | `h=2,75` twice (inside and outside the ring), `h=2,57` |
| Çalışma, L-shaped (5.0 × 2.0 and 2.2 × 4.5), 2.70 | off-centre area 1.2 × 0.9, drop 0.12; one spot, one slot, one skylight | `h=2,70` `h=2,58`; positions by hand, see below |

- **Position and orientation:** the L-shaped room has no symmetry. Its area, spot, slot and skylight are compared with coordinates **written by
  hand**, in the drawing and in the DXF, on each level, so a mirrored or turned result cannot pass.
- **Engine:** the exact label set of each room and no other `h=` text; on a grid of points the region's height equals the `extrudeRoom` mesh, and
  `ceilingElevationAt` except in Giriş; the end points and the length of every LED line; the notes of D7; no label overlaps another, a symbol or
  a stair opening at 1/50 and 1/100; a very narrow band ends as a leader with its dot, or as a key letter with its note; a gallery void leaves the lower sheet's ceiling as it is
  and is only on the upper sheet; a failure of the polygon library gives the error and no drawing.
- **Unchanged output:** the hashes of PR 1.
- **API (e2e):** both reads, with and without `levelId`; a foreign owner, a deleted room, a room without a design in the set, an unknown level; a
  stored document and a stored scene that do not parse; `itemIds` of items on the floor; sizes equal to the furniture read's; a deleted
  off-platform and an unknown product; no price or name in the body.
- **DXF read back** in `apps/web`, where `dxf-parser` is a dependency: layers, the `DASHDOT` line type and flag 128, label texts at a point inside
  their region, symbol counts equal to the legend, Turkish letters after decoding `\U+XXXX`. `dxf-parser` does not read fills or line weights;
  for those, the manual `ezdxf` check in `tools/dxf-check` is run once.
- **Web:** the dialog with the flag off (as today) and on; a failed read and an invalid room download nothing, and the room is named; a scanned
  light replaced by a floor item is not drawn; both languages.
- **Pictures** for PR 3: the test home's two pages at A3 1/50 and one at A4 1/100 (rendered from the PDF), and the dialog at 1440×900 and 390 px.

## 9. Limits and open decisions

**Not touched:** `EditorShell.tsx`, `Viewport.tsx`, the schema, the presentation snapshot.

**Known limits**

- No setting-out dimensions (Q3), product list, finish names, switches or circuits.
- Two sloped areas that cross each other are refused on save. In a stored room that still has such a pair, the border between them is exact, and the
  room is in the note of D7.
- A room with some fifty ceiling areas takes a few seconds to draw; the levels of the test home take a fraction of a second.
- At 1/100 a small room with many levels is crowded: names cross borders and heights stand outside on leaders. 1/50 is the scale for such rooms.
- Ceiling heights from a scan carry the scan's tolerance; the present note about it is on the sheet.

| #  | Decision | Answer |
| -- | -------- | ------ |
| Q1 | Where the data comes from | Decided in review: a new read (§2). |
| Q2 | A flag | Decided in review: `VITE_CEILING_PLAN`, off by default (§7). |
| Q3 | Dimensions of the suspended ceiling (band widths, distance from the walls)? | Not in this work. ClickUp does not ask for them, but a contractor will; propose them as the next small task. |
| Q4 | A sheet for a single room? | Not here. It would concern all sheet kinds, not only the ceiling. |
| Q5 | Curtain rails mounted on the ceiling? | Leave them out until the owner asks. |
| Q6 | Heights as `h=2,60` from the room's floor, or as a level mark from ±0,00 (`+2,60`)? | `h=`, as on the present plan. |

## 10. Review

Architect review of the first version: the height approach is sound; changes were asked for and are in the text above: a read of its own and a
flag; the effective room for walls too (§2); notes for everything left out (D7); the frame without an open centre (D3); golden hashes before the
move (PR 1); stair openings (§3); symbols by category and distinct existing lights (§5); a defined dash-dot line (D8); labels that keep their
place (D6); an asymmetric room with hand-written coordinates (§8).

Second round, with the review of PR 1: the answer of the two reads in full (§2); the gallery void (§3); the polygon library, its failure and the
dropped remainders (D3); one label per sloped frame (D5); the stair in a room of its own (§8).
