# PRO-V2-13: Wall unfoldings and sections

ClickUp: v2-13, parent "İç mimar Pro paketi" (z8tj1j61x2).

Status: **spec, waits for review. No product code yet.** Decisions Q1–Q8 (§11) await the owner's sign-off.

| PR | Content | Visible change |
| -- | ------- | -------------- |
| 1 | one wall of one room as DXF and PDF, with module widths, heights, openings and levels; the dialog; `VITE_WALL_UNFOLDING` | only with the flag on |
| 2 | scale 1/20, opening marks of the fronts, sink, hob and tap, runs on interior walls | only with the flag on |
| 3 | several walls side by side, with fold lines and jogs | only with the flag on |
| 4 | the section along a straight line, with a spec of its own first (§8) | only with a flag |

PR 1 alone meets the acceptance. Its first commit is the engine with its goldens, its second the web, so each can be reviewed alone.

## 1. Goal and acceptance (from ClickUp)

Elevations for kitchens, bathrooms and special wall designs: (1) the unfolding of a chosen wall with its openings, products, cabinet modules and
levels; (2) a section along a line, a straight one first; (3) written into `PlanDrawing`, so DXF and PDF come from the present code.

**Acceptance:** in the unfolding of a kitchen wall the module widths and heights are dimensioned (the exact numbers are in §9).

## 2. What exists (checked in the code)

| Subject | Today | For this task |
| ------- | ----- | ------------- |
| Wall view | "Duvar görünümü" is a perspective camera pose (`scene-engine/src/elevation.ts`, `CameraRig.tsx`); chips "Duvar 1…n" choose `elevationWall` (`EditorShell.tsx`) | the place to choose the wall; there is no drawing in it |
| Flat wall picture | `WallStrip.tsx` ("Tasarım duvarları"): length × ceiling height, with openings, wall zones and joinery, for editing | the same frame (§4). It shows no modules, products or sloped ceiling, and is a screen control, so it is not reused |
| Kitchen and storage runs | `runs/layout.ts`: members with their interval on the wall (`alongInterval`), gaps, corners, openings; `runs/parts.ts`: worktop, plinth, cornice as pieces with a height band | the source of the width chain and of the run's pieces |
| Module parts | `carcass/parts.ts` and `storage/parts.ts`: every door, drawer front, panel and shelf as a box, exact to 0.1 mm; `closedStorageFilter` drops what is behind closed doors; `moduleCarcassPlan` (`carcass/plan.ts`) builds the input from the item | real part geometry without any mesh |
| Wall zones | `designOf(room)`: `wallZones` (finish, lining, niche, recesses), `joinery`, `wallOpenings`; `wallTreatments.ts`: panel and recess boxes in the wall frame | zone borders, niches, recesses, joinery |
| Coverings, tiles | a finish per wall or zone (`SceneDocument.walls`, `WallZone.finish`). `surfaceWaste.ts` counts packs. No start point or joint pattern is stored | the border of a zone only (Q7) |
| Openings | width, height, `sillHeight`, offset, kind, swing (`RoomOpeningSchema`); designed ones are merged by `effectiveRoom` | complete |
| Interior walls, columns | `structures.ts`: footprint, hanging walls, `wallAttachmentOf` | complete |
| Ceiling, floor | `ceilingRegions.ts` (heights of the visible ceiling, v2-11); `floorElevationAt` (raised floors) | the upper and lower line of the wall |
| Products | position (`y` is the bottom), size and turn; no 2D symbol for any product in front view | an outline with a number |
| Sockets, switches, water points | **do not exist** in the schema, engine or catalogue | nothing to draw; v2-12 |
| Dimensions | `dimension` in `planShell.ts`, geometry in `planAnnotation.ts`; `roomDimensions` leaves out a text that does not fit | chains and a rule for narrow parts are new (§6) |
| Sheets | `planSheet.ts` at 1/50 and 1/100; `planDrawingToDxf`; the table `SHEETS` in `planExport.ts` | used as they are |
| Reads of the API | `home-plan-rooms@1` has only ceiling items, `GET /home-designs/:id/furniture` only outer boxes | neither has modules, runs or templates (D1) |

**Missing in `PlanDrawing` for an elevation:** no new entity is needed for PR 1. A chain is a row of present dimensions, each with its measured points on the line
where the row begins, because the text stands between the measured points and the dimension line; the long extension lines are plain `line`s. A pattern hatch (tiles, wood)
does not exist and is not added.

## 3. Data

- **D1. The sheet is made in the editor, from the open design.** The editor already holds everything: the room, the scene, the product sizes and the
  template catalogue, and `runPartsFor` (`apps/web/src/editor/runs.ts`) already derives the runs. So PR 1 needs **no API change, no migration and no new read**.
  From the home page it would need a new, much larger read with templates; that is worth it only when unfoldings of a whole home are wanted (Q3).
- What is on the screen is drawn, saved or not, like the cost sheet. While an AI proposal is open or a drag is running the button is disabled.
- The engine function is pure: `wallUnfolding(input, wallIndex, options): PlanDrawing`. `input` holds the effective room, the scene, the sizes, the templates,
  the run layout and the run parts. The web passes the room's name and, for a room in a home, the stairs and their ceiling openings (`roomStairView`, already used by the editor).
- **Sizes** as on the furniture plan (`home-designs.furniture.ts`): a module or a stretched product has its own size, every other product its listed size.
- **D2. From known geometry, never from meshes.** Modules from their parts, everything else as its box. No GLB is loaded.

## 4. The frame

- `u` runs along the wall from its start corner, `y` upwards from the room's main finished floor, `d` into the room. Seen from inside, `u` goes from left to right
  (`wallsOf`: counter-clockwise outline, normal into the room), as in `WallStrip`. Nothing is mirrored.
- In the drawing 1 unit is 1 mm, the floor is at 0 and heights go up in the DXF.
- **A slanted wall** (not parallel to the others) is seen straight on, so its length is true.
- **Two rooms with one wall between them** have one face each. The sheet shows the face inside the open room, with the openings of this room's own document. If the
  room behind has an opening that this room does not have, it is not on the sheet; a standing note says that the other side is not checked.
- **Jogs.** Every edge of the outline is a wall of its own. In PR 1 the neighbours of a jog are other sheets; a note names an end at which the wall goes on set back or forward. PR 3
  puts them side by side.

## 5. What is on the sheet

**D3. "At the wall"** means one of these:

1. a module or product that is mounted on this wall: `itemWallSegment` answers this wall, also for members of a run;
2. anything whose footprint comes within **10 cm** of the visible wall face (the lining's face where there is one) and lies at least 1 cm in front of the wall's length (Q4).

| Case | Drawing |
| ---- | ------- |
| Deep product, back to the wall | its box, whatever its depth |
| Product or run of the neighbouring wall that ends in this corner | rule 2: its side is seen, at its true depth from the corner; the chain counts it, so it adds up to the wall |
| Corner module on two walls | on each of the two sheets with the fronts of that leg; dimensioned with that leg's length |
| Corner that is not a right angle | the outline of the parts as seen from this wall, without front lines, and a note |
| Turned product | its seen width; the legend has its own size and a note says that it stands turned |
| Wall-hung | its box at its height |
| Off-platform product, or one whose template or parts cannot be built | the box of its size, with number and legend row; for a module also a note |
| Scanned furniture (`effectiveCapturedObjects`, without what is hidden or replaced) | dashed box with "M", as existing things on the ceiling plan (Q5) |
| Product built into a module (oven, dishwasher) | its box in the module |
| Column, interior wall that meets this wall | outline of the part at the wall |
| Hanging wall that meets this wall | outline below the ceiling |
| Wall zone, lining, niche, recess with its shelves, joinery | outline |

**D4. What covers what.** Every part is a rectangle in (`u`, `y`) with a depth range. A part hides whatever lies behind it: the one that reaches further into the room is in front, and ties go by
id. Only visible pieces of outlines are drawn, computed by cutting rectangles; there are no white areas over hidden lines, because CAD users would find the lines beneath them.
Dimensions and levels are written also for a module that is partly hidden.

**The outline of the wall.** Below: the floor, with the steps of raised floors. Above: the visible ceiling at the wall from `ceilingRegions`, so a slope is a slanted line and a dropped ceiling
or frame lowers it. The outline is 0.50 mm on paper. No wall, floor or ceiling thickness is shown.

**Openings.** Outline and one text: kind, width / height / sill in cm (`Pencere 80/100/105`), as on the plan. Sill and lintel also have level marks. A window behind a module or a wardrobe
is drawn as far as it is seen.

**D5. Nothing is left out without a word.** As in v2-11, a table in the code sorts every kind of zone, every conflict code, every kind of structure and every reason for skipping a product into "drawn", "in a note" or "not of this sheet, because…";
a new kind that is in none of them does not compile, and a test goes through all of them. The notes of PR 1:

- products further away than 10 cm: "Duvara uzak olduğu için çizilmeyen: 7 ürün.";
- things on a worktop, shelf or table (`parentItemId`), sink, hob and tap among them until PR 2: "Ürün üstünde duran, çizilmeyen: 4 ürün.";
- products completely hidden, by name; an opening completely hidden, by kind and size;
- curtains, blinds and rails, which would hide the window: "Perde ve korniş çizilmedi: 2.";
- a stair along this wall: "Bu duvarın önünde merdiven var, çizilmedi.";
- the relief of wall panels (slats and grooves are under 1 mm on paper; only the border is drawn), hidden LED, skirting;
- elements that the engine refuses (`designOf(room).conflicts`), and products that are no longer in the catalogue;
- standing notes: finishes and tile joints are not named; levels are from the finished floor of this room; the export notice and the scan tolerance note of the other sheets.

## 6. Dimensions and levels

- **Below the wall,** row 1: every module and gap from the floor to the worktop and every tall module; row 2: the length of the wall.
- **Above the wall,** row 1: every wall unit, tall module and gap; row 2: the edges of the openings. Rows without content are left out.
- **Left:** the heights of base and wall units: plinth, front, worktop, space, wall unit, rest up to the ceiling. **Right:** the same for tall modules. If modules of a row have
  different heights, the chain has those of the widest group; every other module gets a level mark at its top and its bottom. So each module's height is on the sheet.
- A module without a run counts like a member. Free products have no dimension; their size is in the legend.
- **Text:** `length.ts` in cm, with one decimal only where the size has one (`59,7`); v2-14 decides about mm for all sheets (Q1). The sum of a row may differ from the total by rounding, at most
  0.05 cm per part; the total is measured, not added.
- **A width is never left out.** Where the text does not fit between the ticks (a filler of 5 cm at 1/50), it goes outside the row on a short leader, alternating between two heights.
- **Levels:** `±0,00` is the room's finished floor, and the sheet says so: "Kotlar odanın bitmiş zemininden." Marks at the worktop, the underside and top of wall units, sill, lintel and the ceiling, with both ends
  where it is sloped. A raised floor has its own mark.
- **Numbers and legend:** products and modules are numbered by `furnitureNumbers` over this sheet and listed in the present furniture legend. The numbers can differ from the furniture plan; a note says so.
- **Layers,** written only for this sheet: `A-ELEV--E-` (wall, openings, zones), `A-ELEVCASE-` (modules and run pieces), `A-ELEV--T-` (text); products on `I-FURN--E-` / `I-FURN--T-`, dimensions on
  `A-DIMS--T-`, levels on `A-LEVL--T-`. Every present DXF, SVG and sheet stays the same byte for byte (the goldens of v2-11 prove it).

## 7. Where the wall is chosen

- **In the editor, in "Duvar görünümü".** Beside the chips "Duvar 1…n" stands the button **"Açınımı indir"**. It opens a dialog for the chosen wall; the wall can be changed there too. So the user sees in 3D which wall it is.
- The dialog has: wall, DXF or PDF, and for the PDF paper, scale and the title block (project, client, drawn by, revision), with the acknowledgement and the "does not fit" answer of `PlanExportDialog.tsx`. The title block fields and the focus handling
  move out of that dialog into parts that both use; its behaviour does not change.
- **1440×900:** the button stands in the row of the chips; the dialog is centred, as on the home page. **390 px:** the chips wrap as today and the button takes a line of its own, at least 44 px high; the dialog fills the width
  and scrolls. With twelve walls the row must stay clear of the tool rail; this is a picture in the PR.
- Only in the owner's editor: not in a shared view, not in the walkthrough.
- **Flag `VITE_WALL_UNFOLDING`**, empty by default, in the same four places as `VITE_CEILING_PLAN`. Empty is today's editor exactly.
- **No Pro gate**, like the other sheets (v1-4 D12): the sheet holds only the owner's own data and is made in the browser, so there is no request that a server could refuse (Q6).
- Files: `<room>-duvar-2-acinim.dxf` and `<room>-duvar-2-acinim-pafta.pdf`. Sheet name: "Duvar açınımı – Mutfak, Duvar 2". Text on the drawing is Turkish, as today.

| Key (`editor.unfolding.*`) | tr | en |
| -------------------------- | -- | -- |
| `open` | Açınımı indir | Download elevation |
| `title` | Duvar açınımını dışa aktar | Export the wall elevation |
| `hint` | Seçilen duvar; doğramalar, dolap modülleri, ölçüler ve kotlar. | The chosen wall with its openings, cabinet modules, dimensions and levels. |
| `wall` | Duvar | Wall |
| `loading` | Ürün bilgileri yükleniyor. | Product data is loading. |
| `failed` | Bu duvar çizilemedi. Hiçbir dosya indirilmedi. | This wall could not be drawn. Nothing was downloaded. |

The other texts are those of `homes.export.*`.

**Personal data:** nothing beyond the other sheets: the title block fields, prefilled as there and editable, and the room's name. Names, sellers and sizes of products are in the legend. No price, link, photo, e-mail, address or id. Nothing is sent or stored.

## 8. The section (PR 4)

A straight line on the plan with a direction of view, in one room first.

- **Cut:** walls and interior walls with their thickness (`wallThickness.ts`), openings they hold, raised floors, the ceiling profile from `ceilingRegions` along the line, columns, modules and products as boxes, and stairs.
- **Seen behind the cut:** the same rectangles, order and dimensions as in the unfolding (§5, §6); the wall frame becomes the frame of the line. Therefore PR 1 keeps "rectangles with depth" apart from "which wall". What stands at an angle is a box as seen from the front.
- **Unknown to the model:** the thickness of floor and ceiling slabs (0.10 m in `extrude.ts` belongs to the 3D picture). The section shows the finished surfaces and no slab (Q8).
- **Cost:** a line tool on the plan, a place to store the line (it should last, like a saved camera, so a schema addition and an API capability), the cut of stairs. This is more work than PR 1; it gets its own spec.

**Is `three-mesh-bvh` needed?** No, neither for the unfolding nor for the section. An edge projection from 3D would only add the real contour of furniture (a sofa instead of its box).

| Package | Licence | Size (gzip) | State |
| ------- | ------- | ----------- | ----- |
| `three-mesh-bvh` 0.9.17 | MIT | 63 KB, whole module | used by the render only (`renderTracer.ts`) |
| `three-edge-projection` 0.0.11, a commit on GitHub | MIT | not measured | in `apps/web/package.json`, **imported nowhere** |
| `clipper2-js` 0.9.0, which it needs | **the package states none** | 33 KB | comes with Angular 15 as peer packages |

Using it would need every GLB of the room loaded, work in a worker, a result that depends on each model's quality, and a clear licence of `clipper2-js` first. It could not run in the engine's tests as they are. For contours a drawn front symbol per category is
the cheaper way. The unused package could be removed in a chore of its own.

## 9. Tests

**Test kitchen,** `__fixtures__/unfoldingKitchen.ts`: an L kitchen, ceiling 2.60 m, standard line. Wall 1 is 3.60 m long. The numbers are written by hand, not taken from the code; if the engine refuses a module size, the fixture and this
table change together.

| Row | Content of wall 1, from the left | Expected |
| --- | -------------------------------- | -------- |
| below | corner, dishwasher, sink, oven, filler, tall fridge unit | `90` `60` `80` `60` `10` `60`; total `360` |
| above | wall corner, wall unit, window gap, wall unit, gap, tall unit | `60` `90` `80` `60` `10` `60` |
| openings | window 80 × 100, sill 105, over the sink | `150` `80` `130`; `Pencere 80/100/105`; levels `+1,05` `+2,05` |
| left | plinth, front, worktop, space, wall unit, rest | `10` `76` `4` `55` `72` `43` |
| right | plinth, tall unit, rest | `10` `207` `43` |

- **Second wall of the same kitchen:** the corner module appears with its other leg, and the first wall's run is not drawn twice.
- **Small rooms, one property each:** a slanted wall with hand-written end points; a sloped and a dropped ceiling; a jog; a raised floor under half a run; a column at the wall and one 1 m away; an interior wall that meets the wall; a wall between two rooms; a sofa at 9 and at 11 cm; a turned chair;
  an off-platform product; scanned furniture, hidden and replaced; a wardrobe in front of a window; a run with fixed end `END`; a module of 59.7 cm; a filler of 3 cm.
- **Orientation:** one wall without symmetry, with coordinates written by hand in the drawing and in the DXF, so that a mirrored result cannot pass.
- **Properties:** the row adds up to the wall in every fixture; every module has a width and a height text; no text covers another at 1/50 and 1/100; a hidden rectangle leaves no line.
- **D5:** the test over all kinds, codes and reasons.
- **Goldens:** hashes of drawing, DXF and SVG for both kitchen walls and the small rooms; the present goldens are unchanged.
- **DXF read back** with `dxf-parser` in `apps/web`, and once with `tools/dxf-check`. **Web:** flag off and on, both languages, a refused drawing downloads nothing, title block parts in both dialogs, axe.
- **Pictures:** both kitchen walls at A3 1/50, one at A4 1/100, editor and dialog at 1440×900 and 390 px.

## 10. Files, limits and later work

**Engine:** `wallUnfolding.ts` (frame, choice, rectangles, covering), `planUnfolding.ts` (drawing, rows, levels, notes), `planUnfoldingLeftOut.ts` (D5). `planSheet.ts` and `planDxf.ts` are unchanged in PR 1.
**Web:** `UnfoldingDialog.tsx`, the shared title block parts, one row in `SHEETS`, `EditorShell.tsx` (the button and the dialog only), locales, the flag.
**Not touched:** schema, API, `Viewport.tsx`, `WallStrip.tsx`, `CameraRig.tsx`, the presentation snapshot.

**Limits of PR 1:** one wall on a sheet; no wall faces of interior walls (the dialog says so if a run stands on one); no opening marks on fronts; no finish names; boxes instead of contours; covering of turned products follows their box; at 1/50 the 3 mm gap between two doors is one line.
At 1/100 a kitchen is crowded: 1/50 is the present scale for it.

**What later tasks can use, without building anything for them now:**

- **v2-12 (electrical plan):** a socket needs a wall id, a distance along the wall and a height, which is exactly (`u`, `y`). The rectangles come as a list from several sources, so sockets are one more source; the symbol legend exists since v2-11.
- **v2-15 (revisions):** the title block has the field. A revision table needs a stable name of a sheet: kind and wall id, not the wall's number, which can change when the outline is edited. PR 1 names files by number and stores nothing.
- **v2-26 (demolition):** a rectangle carries `new` or `existing`, because scanned furniture needs it; "demolished" would be a third value with its own line.

## 11. Open questions for the owner

| #  | Question | Recommendation |
| -- | -------- | -------------- |
| Q1 | Dimensions in cm or mm? Joiners work in mm. | Together with v2-14 Q4, the same for all sheets. Until then cm, with one decimal where needed. |
| Q2 | A scale of 1/20 for unfoldings? | Yes, as PR 2: a 3.60 m wall is 18 cm wide on paper and fronts are readable. Only for this sheet. |
| Q3 | Only from the editor, or also from the home page for all rooms? | Only the editor now. |
| Q4 | "At the wall" up to 10 cm? | Yes; it covers sofas and beds that do not touch the wall. |
| Q5 | Show scanned furniture that stays? | Yes, dashed with "M". |
| Q6 | A Pro gate? | No, like the other sheets. If unfoldings should be a Pro feature, all sheets should be decided together. |
| Q7 | Tile joints and names of finishes? | Not now: no start point of a tile pattern is stored. Names of finishes could follow as a small task. |
| Q8 | Slab thickness in a section? | Leave slabs out, or let the user type one, as with the outer wall. Needed only for PR 4. |

For information: the word on the sheet is "Duvar açınımı", so that it is not confused with the editor's "Duvar görünümü".
