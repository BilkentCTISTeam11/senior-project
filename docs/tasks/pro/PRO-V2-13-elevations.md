# PRO-V2-13: Wall unfoldings and sections

ClickUp: v2-13, parent "İç mimar Pro paketi" (z8tj1j61x2).

Status: **PR 1 is merged (#356), behind `VITE_WALL_UNFOLDING`. PR 2 (§13) is merged in two parts, 2a (#359) and 2b (#361). PR 3 (§14) is merged (#363). PR 4, the section, is specified in §15 and reviewed (§15.13); its first part, 4-0, moves code only.** The recommendations of §11 are the defaults; the owner signs them off later, Q1 together with v2-14 Q4.

| PR | Content | Visible change |
| -- | ------- | -------------- |
| 1 | one wall of one room as DXF and PDF, with module widths, heights, openings and levels; the dialog; `VITE_WALL_UNFOLDING` | only with the flag on |
| 2a | scale 1/20 and the choice of the scale, opening marks of the fronts (§13.1, §13.2) | only with the flag on |
| 2b | sink, hob and tap, the faces of interior walls (§13.3, §13.4); a new branch after 2a | only with the flag on |
| 3 | several walls beside each other, on one page or several (§14) | only with the flag on |
| 4-0 | the pieces that unfolding and section share get files of their own (§15.10) | none |
| 4a | the section, engine: what a straight line cuts and what is seen behind it (§15) | none |
| 4b | the section, engine: its drawing with dimensions, levels, notes and key plan (§15) | none |
| 4c | the section, web: the dialog and `VITE_ROOM_SECTION` (§15) | only with the flag on |
| 4d, 4e | later, each after a decision: stairs and fine parts; a line that is stored and marked on the floor plan (§15.8, §15.12) | only with a flag |

PR 1 alone meets the acceptance. Its first commit is the engine with its goldens, its second the web, so each can be reviewed alone.

## 1. Goal and acceptance (from ClickUp)

Elevations for kitchens, bathrooms and special wall designs: (1) the unfolding of a chosen wall with its openings, products, cabinet modules and
levels; (2) a section along a line, a straight one first; (3) written into `PlanDrawing`, so DXF and PDF come from the present code.

**Acceptance:** in the unfolding of a kitchen wall the module widths and heights are dimensioned (the exact numbers are in §9).

## 2. What exists (checked in the code)

| Subject | Today | For this task |
| ------- | ----- | ------------- |
| Wall view | "Duvar görünümü" is a perspective camera pose (`scene-engine/src/elevation.ts`, `CameraRig.tsx`); chips "Duvar 1…n" choose `elevationWall` (`EditorShell.tsx`) | gives the dialog its first wall; there is no drawing in it |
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
- **What is on the screen is drawn,** saved or not, like the cost sheet; with unsaved changes (`dirty`) the dialog says so. The entry is disabled, with its reason, while a proposal is shown (`aiPhase`, `aiPreview`), a drag is running,
  or something is begun and not finished. A new door is in the room before it is confirmed, and a column being edited is still in the room at its old place, so the room alone does not tell. The states come from one place, `conflict/openWork.ts`, which the
  check for a newer version already uses. Its test goes through every editor store: a new state that sounds like a draft must be listed there as blocking, or with the reason why it need not block.
- **Two rules for `runPartsFor`.** Its answer is memoised by the runs and their members, so its `scene` can hold free products at an earlier place: only `layout` and `result` are taken from it, the items always from the store's scene. And
  `moduleCarcassPlan` always answers `inRun: false`: for a member of a run on this wall the flag is set from `result.inRun`, as `ConfiguredItemMesh.tsx` does, or plinth and worktop would be drawn by the module and by the run. Every other module keeps `false` (D8).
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
- **Jogs.** Every edge of the outline is a wall of its own. In PR 1 the neighbours of a jog are other sheets; a note names an end at which the wall goes on set back, forward or, where a straight wall is in two pieces, in line. PR 3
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
| Corner that is not a right angle | the outline of the parts as seen from this wall, without front lines, and a note that it has its seen width |
| Turned product | its seen width; the legend has its own size and a note says that it stands turned |
| Wall-hung | its box at its height |
| Off-platform product, or a module whose template or parts cannot be built | the box of its size, with number and legend row, for a module also its width, height and a note |
| Scanned furniture (`effectiveCapturedObjects`, without what is hidden or replaced) | dashed box with "M", as existing things on the ceiling plan (Q5) |
| Product built into an open niche (oven) | its box in the module |
| Product behind a full front (dishwasher, fridge) | the front; the product has a legend row that begins with "Ankastre" (built in), put before the name is clipped to its column, and is not in the note of hidden products |
| Column, interior wall that meets this wall | outline of the part at the wall |
| Hanging wall that meets this wall | outline below the ceiling |
| Wall zone, lining, niche, recess with its shelves, joinery | outline |

**D8. Worktop, plinth and cornice.** They belong to a run, and a run belongs to one wall, so a corner has to be closed from both sides:

- a run on this wall: its members without their own plinth and worktop where `result.inRun` has them, and the pieces of the run;
- a module that is not a member of a run on this wall (the other leg of a corner module, a module seen from the side): drawn with `inRun: false`, so it brings its own plinth and worktop;
- a module never draws a cornice: the piece of the neighbouring run's cornice over such a module is drawn, where no cornice of a run on this wall lies already;
- over a wall corner unit the cornice turns inside the corner, so on both sheets it runs through to the wall, like the plinth of an L module;
- every other piece of the neighbouring run is not of this sheet.

**D4. What covers what.** Every part is a rectangle in (`u`, `y`) with a depth range. A part hides whatever lies behind it: the one that reaches further into the room is in front, and ties go by
id. Only visible pieces of outlines are drawn, computed by cutting rectangles; there are no white areas over hidden lines, because CAD users would find the lines beneath them.
Dimensions and levels are written also for a module that is partly hidden.

**The outline of the wall.** Below: the floor, with the steps of raised floors. Above: the visible ceiling at the wall from `ceilingRegions`, so a slope is a slanted line and a dropped ceiling
or frame lowers it. The outline is 0.50 mm on paper. No wall, floor or ceiling thickness is shown.

**Openings.** Outline and one text: kind, width / height / sill in cm (`Pencere 80/100/105`), as on the plan. Sill and lintel also have level marks. A window behind a module or a wardrobe
is drawn as far as it is seen.

**D5. Nothing is left out without a word.** As in v2-11, a table in the code sorts every kind of zone, every conflict code, every kind of structure and every reason for skipping a product into "drawn", "in a note" or "not of this sheet, because…";
a new kind that is in none of them does not compile, and a test goes through every list.

In a note of PR 1:

- products on other walls, and products free in the room, counted apart: "Başka duvarda, çizilmedi: 4 ürün." and "Odada duvardan uzak, çizilmedi: 7 ürün.";
- things on a worktop, shelf or table (`parentItemId`), sink, hob and tap among them until PR 2: "Ürün üstünde duran, çizilmeyen: 4 ürün.";
- products completely hidden, by name; an opening completely hidden, by kind and size; scanned furniture completely hidden, and scanned furniture away from the wall, each by number;
- zones, niches, recesses, joinery, columns and interior walls at the wall that are completely hidden, by kind;
- columns and interior walls away from the wall, by number; the openings of an interior wall in front of this wall, by kind (seen end on, they are not seen from here);
- ceiling lamps within 10 cm of the wall, by number: "Tavan armatürü çizilmedi: 2.";
- curtains, blinds and rails, which would hide the window: "Perde ve korniş çizilmedi: 2.";
- a stair along this wall: "Bu duvarın önünde merdiven var, çizilmedi.";
- the relief of wall panels (slats and grooves are under 1 mm on paper; only the border is drawn), skirting, and hidden light: light lines on this wall, LED in linings, recesses and storage modules;
- elements that the engine refuses (`designOf(room).conflicts`), and products that are no longer in the catalogue;
- standing notes: finishes and tile joints are not named; levels are from the finished floor of this room; legend sizes are whole centimetres; the export notice and the scan tolerance note.

Not of this sheet, with the reason in the table and without a note: ceiling lamps further away and ceiling zones (the ceiling plan has them), floor finishes, the pieces of the neighbouring wall's run that D8 does not draw, scanned furniture that the design hides or replaces.

## 6. Dimensions and levels

- **Below the wall,** row 1: base and tall modules and the gaps; row 2: the length of the wall. **Above the wall,** row 1: wall units, tall modules and the gaps; row 2: the edges of the openings. Rows without content are left out.
- **D6. How a row is made.** All intervals of the row on [0, wall length] are collected: the members of **every** run on this wall (`alongInterval`), single modules without a run, a corner module on its other wall from its footprint, and the sides of modules of
  the neighbouring wall. Sorted by `u`; what remains between them and up to both ends of the wall are the gaps. `RunLayout.gaps` is **not** used: it starts at the run's own zero, has no gap after the last member and leaves out the first one at a linked corner.
  If two intervals overlap, the second goes into one more row, so no width is cut. The first row adds up to the wall; a further row has only its widths and no gaps.
- **Left:** the heights of base and wall units: plinth, front, worktop, space, wall unit, rest up to the ceiling. **Right:** the same for tall modules. Modules of other heights get one more column for each different set of heights, so **every module height is a
  dimension**, never only a level mark. On a raised floor the height of the platform is the first part of the chain.
- Free products have no dimension; their size is in the legend.
- **Text:** `length.ts` in cm, with one decimal only where the size has one (`1,8` for an end panel); v2-14 decides about mm for all sheets (Q1). In mm at 1/100 a trial had crossing leaders and lines through texts, because the numbers are longer: **mm needs its own round** on the rows and the labels, not only another unit. The parts of a row may differ from the total by rounding, at most 0.05 cm per part; the total is measured, not added.
- **D7. A width is never left out.** A text stays between the ends if its width and one text height fit there, a little more than in `roomDimensions`, so that two sizes side by side do not read like one number. "60" needs more than 60 cm at 1/100 and half of that at 1/50, so at 1/100 even a module of 60 cm does not fit. Such a text goes outside the row on a leader,
  moved apart with one text height between them, and no two leaders cross. This dimension is written as lines and one text, not as a `dimension` with an empty text, which would put an empty TEXT into the DXF.
- **Levels:** `±0,00` is the room's finished floor, and the sheet says so: "Kotlar odanın bitmiş zemininden." Marks at the worktop, the underside and top of wall units, the top of a cornice, sill, lintel and the ceiling, with both ends
  where it is sloped. A raised floor has its own mark. Level marks are whole centimetres (`formatKot`); the exact number is in the chain.
- **Numbers and legend:** products and modules are numbered by `furnitureNumbers` over this sheet and listed in the present furniture legend. It rounds sizes to whole centimetres, so an end panel is `2×…` there and `1,8` in the chain; a note says so. The numbers can differ from the furniture plan; a note says that too.
  A number stands in its object. Without room there it stands beside it on the free wall, never on another object, and without room there in a row above everything else, on a leader. If the texts over the wall reach past its end, the level marks move further out.
- **Layers,** written only for this sheet: `A-ELEV--E-` (wall, openings, zones), `A-ELEVCASE-` (modules and run pieces), `A-ELEV--T-` (text); products on `I-FURN--E-` / `I-FURN--T-`, dimensions on
  `A-DIMS--T-`, levels on `A-LEVL--T-`. Every present DXF, SVG and sheet stays the same byte for byte (the goldens of v2-11 prove it).

## 7. Where the wall is chosen

- **In the editor, in the "Kamera" menu** (`chrome/CameraMenu.tsx`), which already holds "Duvar görünümü": the entry **"Duvar açınımını indir"**, placed like `LensItem`; disabled with its reason as in `PresentationItems` (`disabled`, `describedBy`), which `LensItem` does not have. `EditorShell.tsx` is not touched. The menu keeps the open state itself and shows the dialog through
  `createPortal` to the body, so it does not go when the menu closes.
- The dialog opens with the wall of "Duvar görünümü" (`elevationWall`) and its select changes the wall, with the names of the chips ("Duvar 2"). If a run stands on an interior wall, the dialog says that its unfolding is not available yet.
- It has: wall, DXF or PDF, and for the PDF paper (**A3** first), scale and the title block (project, client, drawn by, revision), with the acknowledgement and the "does not fit" answer of `PlanExportDialog.tsx`. The title block fields and the focus handling
  move out of that dialog into parts that both use; its behaviour does not change.
- **1440×900:** the dialog is centred, as on the home page. **390 px:** the entry is a row of the menu, at least 44 px high, and the menu scrolls as today; the dialog fills the width and scrolls.
- Only in the owner's editor: not in a shared view, not in the walkthrough.
- **Flag `VITE_WALL_UNFOLDING`**, empty by default, in the same four places as `VITE_CEILING_PLAN`. Empty is today's editor exactly: the dialog is a chunk of its own, loaded when the entry is chosen, and a build without the flag has neither the dialog nor the drawing.
  With the flag on, the drawing (about 11 kB gzipped) is in the engine's chunk, which the first load already has: the engine is one package with one entry, and splitting it is not part of this task.
  If the dialog cannot be loaded, a small one says so and offers a second try, at another address, because Chromium remembers a failed `import()`. The focus goes into the dialog also when it arrives late.
- **No Pro gate**, like the other sheets (v1-4 D12): the sheet holds only the owner's own data and is made in the browser, so there is no request that a server could refuse (Q6).
- Files: `<room>-duvar-2-acinim.dxf` and `<room>-duvar-2-acinim-pafta.pdf`. Sheet name: "Duvar açınımı – Mutfak, Duvar 2". Text on the drawing is Turkish, as today.

| Key (`editor.unfolding.*`) | tr | en |
| -------------------------- | -- | -- |
| `open` | Duvar açınımını indir | Download wall elevation |
| `title` | Duvar açınımını dışa aktar | Export the wall elevation |
| `hint` | Seçilen duvar; kapı ve pencereler, dolap modülleri, ölçüler ve kotlar. | The chosen wall with its doors and windows, cabinet modules, dimensions and levels. |
| `wall` | Duvar | Wall |
| `unsaved` | Ekrandaki tasarım çizilir; kaydedilmemiş değişiklikler de paftadadır. | The design on the screen is drawn; unsaved changes are on the sheet too. |
| `aiOpen` | Önce açık öneriyi kabul et ya da kapat. | Accept or close the open proposal first. |
| `draftOpen` | Bitmemiş bir düzenleme var. Kaydet ya da vazgeç, sonra tekrar dene. | There is an unfinished change. Save or cancel it, then try again. |
| `interiorRun` | İç duvardaki dolapların açınımı henüz alınamıyor. | Elevations of cabinets on interior walls are not available yet. |
| `formatDxf` | DXF (CAD çizimi) | DXF (CAD drawing) |
| `formatPdf` | PDF pafta (ölçekli) | PDF sheet (to scale) |
| `doesNotFit` | {{wall}} bu kâğıda bu ölçekte sığmıyor ({{needW}} × {{needH}} mm gerekli, {{haveW}} × {{haveH}} mm var). | {{wall}} does not fit this paper at this scale ({{needW}} × {{needH}} mm needed, {{haveW}} × {{haveH}} mm available). |
| `doesNotFitBlocks` | {{wall}} sığıyor ama lejant ve notlar bu kâğıda sığmıyor. | {{wall}} fits, but the legend and the notes do not fit on this paper. |
| `loadFailed` | Bu ekran açılamadı. Bağlantını denetleyip tekrar dene; olmazsa tasarımı kaydet ve sayfayı yenile. | The dialog could not be opened. Check your connection and try again; if that does not help, save the design and reload the page. |
| `writerFailed` | Dosyayı hazırlayan bölüm yüklenemedi. Bağlantını denetleyip tekrar dene; olmazsa tasarımı kaydet ve sayfayı yenile. | The part that makes the file could not be loaded. Check your connection and try again; if that does not help, save the design and reload the page. |
| `failed` | Bu duvar çizilemedi. Hiçbir dosya indirilmedi. | This wall could not be drawn. Nothing was downloaded. |

`homes.export.*` texts that speak of floors or a plan are not used here. Shared are the acknowledgement, paper, scale, title block fields, print hint, what to try when a sheet does not fit (on A4 this dialog always names A3: 1/100 seldom helps there), and the two download buttons.

**Personal data:** nothing beyond the other sheets: the title block fields, prefilled as there and editable, and the room's name. Names, sellers and sizes of products are in the legend. No price, link, photo, e-mail, address or id. Nothing is sent or stored.

## 8. The section (PR 4)

A straight line on the plan with a direction of view, in one room first. This is the first outline; **§15 is the spec** and holds where the two differ.

- **Cut:** walls and interior walls with their thickness (`wallThickness.ts`), openings they hold, raised floors, the ceiling profile from `ceilingRegions` along the line, columns, modules and products as boxes, and stairs.
- **Seen behind the cut:** the same rectangles, order and dimensions as in the unfolding (§5, §6); the wall frame becomes the frame of the line. Therefore PR 1 keeps "rectangles with depth" apart from "which wall". What stands at an angle is a box as seen from the front.
- **Unknown to the model:** the thickness of floor and ceiling slabs (0.10 m in `extrude.ts` belongs to the 3D picture). The section shows the finished surfaces and no slab (Q8).
- **Cost:** a line tool on the plan, a place to store the line (it should last, like a saved camera, so a schema addition and an API capability), the cut of stairs. This is more work than PR 1; it gets its own spec.

**Is `three-mesh-bvh` needed?** No, neither for the unfolding nor for the section. An edge projection from 3D would only add the real contour of furniture (a sofa instead of its box).

| Package | Licence | Size (gzip) | State |
| ------- | ------- | ----------- | ----- |
| `three-mesh-bvh` 0.9.17 | MIT | 63 KB, whole module | used by the render only (`renderTracer.ts`) |
| `three-edge-projection` 0.0.11, a commit on GitHub | MIT | not measured | in `apps/web/package.json`, **imported nowhere** |
| `clipper2-js` 0.9.0, which it needs | BSL-1.0 by its source headers; `package.json` has no licence field and the package no licence file | 33 KB | comes with Angular 15 as peer packages |

Using it would need every GLB of the room loaded, work in a worker, and a result that depends on each model's quality. It could not run in the engine's tests as they are. For contours a drawn front symbol per category is
the cheaper way. Removing `three-edge-projection` is a chore of its own; `three-mesh-bvh` and `clipper2-ts` are in use and stay.

## 9. Tests

**Test kitchen,** `__fixtures__/unfoldingKitchen.ts`: an L kitchen, ceiling 2.60 m, standard line. Wall 1 is 3.60 m long. The numbers are written by hand, not taken from the code. `carcassLayout` builds all these sizes without an issue;
base modules of the standard line are 0.86 m high with the worktop.

| Row | Content of wall 1, from the left | Expected |
| --- | -------------------------------- | -------- |
| below | corner, dishwasher, sink, oven, filler, tall fridge unit | `90` `60` `80` `60` `10` `60`; total `360` |
| above | wall corner, wall unit, window gap, wall unit, gap, tall unit | `60` `90` `80` `60` `10` `60` |
| openings | window 80 × 100, sill 105, over the sink | `150` `80` `130`; `Pencere 80/100/105`; levels `+1,05` `+2,05` |
| left | plinth, front, worktop, space, wall unit, rest | `10` `72` `4` `59` `72` `43`; total `260` |
| right | plinth, tall unit, rest | `10` `207` `43`; total `260` |

- **Second wall of the same kitchen,** 3.00 m long: the corner module appears with its other leg, and worktop and plinth run through to the corner without a gap (from 210 to 300 cm they come from the module). On the first wall nothing is drawn twice at the
  corner. The same for a module of the neighbouring run seen from the side, and for a cornice over a wall corner module.
- **Small rooms, one property each:** a slanted wall with hand-written end points; a sloped and a dropped ceiling; a jog; a raised floor under half a run; a column at the wall and one 1 m away; an interior wall that meets the wall; a wall between two rooms; a sofa at 9 and at 11 cm; a turned chair;
  an off-platform product; scanned furniture, hidden and replaced; a wardrobe in front of a window; a run with fixed end `END`; a run that starts 40 cm from the corner and ends 25 cm before the other;
  two runs on one wall; a linked corner with a gap; a run closed by an end panel (`1,8`); a filler of 3 cm; wall units of two heights; a module of 59.7 cm, which the line's 1 cm step refuses: the case "parts cannot be built".
- **Drawn once:** plinth and worktop of a run appear once; a free product moved after the runs were derived stands at its new place.
- **Built in:** dishwasher and fridge have their legend row and are not in the note of hidden products; the oven's box is visible.
- **Orientation:** one wall without symmetry, with coordinates written by hand in the drawing and in the DXF, so that a mirrored result cannot pass.
- **Properties:** the first row adds up to the wall in every fixture; every module has a width and a height text; no text covers another at 1/50 and 1/100, also with six narrow modules side by side; the DXF has no empty TEXT; a hidden rectangle leaves no line.
- **D5:** a test over all kinds, codes and reasons, and one case for every line of the three lists.
- **Goldens:** hashes of drawing, DXF and SVG for both kitchen walls and the small rooms; the present goldens are unchanged.
- **DXF read back** with `dxf-parser` in `apps/web`, and once with `tools/dxf-check`. **Web:** flag off and on, both languages, the line for unsaved changes, the entry disabled with its reason in a draft and an AI proposal, a refused drawing downloads nothing, the refusal on A4 with what to try, title block parts in both dialogs, axe.
- **Pictures:** both kitchen walls at A3 1/50, one at 1/100 on A3 (with its legend and notes a kitchen wall does not fit on A4), menu and dialog at 1440×900 and 390 px.

## 10. Files, limits and later work

**Engine:** `wallUnfolding.ts` (frame, choice, rectangles, covering), `planUnfoldingChains.ts` (rows of dimensions), `planUnfolding.ts` (drawing, labels, levels, notes), `planUnfoldingLeftOut.ts` (D5). `planSheet.ts` and `planDxf.ts` are unchanged in PR 1.
**Web:** `UnfoldingDialog.tsx`, `UnfoldingEntry.tsx` (the entry, and what loads the dialog), `unfoldingGate.ts` (why it is disabled, without the drawing), `importAgain.ts` (a second try of a file that did not load), the shared title block parts, one row in `SHEETS`, `CameraMenu.tsx` (the entry and the dialog), locales, the flag.
**Not touched:** schema, API, `EditorShell.tsx`, `Viewport.tsx`, `WallStrip.tsx`, `CameraRig.tsx`, the presentation snapshot.

**Limits of PR 1:** one wall on a sheet; no wall faces of interior walls (the dialog says so if a run stands on one); no opening marks on fronts; no finish names; boxes instead of contours; covering of turned products follows their box; at 1/50 the 3 mm gap between two doors is one line.
At 1/100 a kitchen is crowded: 1/50 is the present scale for it.

**What later tasks can use, without building anything for them now:**

- **v2-12 (electrical plan):** a socket needs a wall id, a distance along the wall and a height, which is exactly (`u`, `y`). The rectangles come as a list from several sources, so sockets are one more source; the symbol legend exists since v2-11.
- **v2-15 (revisions):** the title block has the field. A revision table needs a stable name of a sheet: kind and wall id, not the wall's number, which can change when the outline is edited. PR 1 names files by number and stores nothing.
- **v2-26 (demolition):** a rectangle carries `new` or `existing`, because scanned furniture needs it; "demolished" would be a third value with its own line.

## 11. Open questions for the owner

| #  | Question | Recommendation |
| -- | -------- | -------------- |
| Q1 | Dimensions in cm or mm? Joiners work in mm. | Together with v2-14 Q4, the same for all sheets. Until then cm, with one decimal where needed. mm is its own round of work here (§6). |
| Q2 | A scale of 1/20 for unfoldings? | Yes, as PR 2: a 3.60 m wall is 18 cm wide on paper and fronts are readable. Only for this sheet. |
| Q3 | Only from the editor, or also from the home page for all rooms? | Only the editor now. |
| Q4 | "At the wall" up to 10 cm? | Yes; it covers sofas and beds that do not touch the wall. |
| Q5 | Show scanned furniture that stays? | Yes, dashed with "M". |
| Q6 | A Pro gate? | No, like the other sheets. If unfoldings should be a Pro feature, all sheets should be decided together. |
| Q7 | Tile joints and names of finishes? | Not now: no start point of a tile pattern is stored. Names of finishes could follow as a small task. |
| Q8 | Slab thickness in a section? | Leave slabs out, or let the user type one, as with the outer wall. PR 4 leaves them out (§15.11, S2). |
| Q9 | Opening mark: do the two dashed lines meet at the hinge side or at the handle side? Both are in use, and they mean the opposite. | **Decided for now:** at the hinge side, with a small key on the sheet (§13.2). The direction is one constant. |
| Q10 | Opening marks at 1/50 too? | **Decided for now:** no, only at 1/20 and in the DXF. Kitchen walls longer than about 3.9 m do not fit A3 at 1/20 and so have no marks in their PDF; the dialog says so. |
| Q11 | The default scale of this sheet? | **Decided for now:** "Sığan en büyük", the largest that fits (§13.1). |
| Q12 | Two doors have a hinge side that nobody can choose: the upper door of the tall oven unit (`firin-boy`), and the door of a wardrobe's top box over a bay without any other door. Add a choice for them? | A later task, not PR 2. Until then such a door has a "?" on the sheet. |

## 12. Review

Architect review of the first version: the design is sound; the L corner module was probed and is exact on both walls. Changed after it: the heights of the test kitchen and the case of a module that cannot be built (§9); rows from intervals instead of the
run's gaps (D6); the two rules for `runPartsFor`, unsaved changes and drafts (§3); built-in appliances behind full fronts (§5); the entry in the "Kamera" menu (§7); the fit rule and leaders (D7); every module height as a dimension (§6); complete lists of what is left out (D5);
texts of its own (§7); the licence of `clipper2-js` (§8). Second look: worktop, plinth and cornice at a corner (D8).

## 13. PR 2: scale 1/20, opening marks, sink, hob and tap, interior walls

Read in the code of `994e6d851`. The paper sizes below were measured with a copy of the engine outside the repository in which only the scale was changed.
Texts stay in centimetres; there is no switch for the unit (Q1).

### 13.1 Scale 1/20 and the choice of the scale

- `PlanSheetOptions.scale` becomes `20 | 50 | 100` and `annotationScale` `0.4 | 1 | 2`, so texts, level marks and distances keep their size on paper. The scale bar has two parts of 1 m at 1/20 (100 mm, as at the other scales; five would be 250 mm). The way of a leader
  (`REACH`) shrinks with 1/20 and stays as it is at 1/50 and 1/100.
- **The scale is chosen by the caller,** not by `wallUnfolding`, because the walls of one page (PR 3) will need one scale for all of them. The view (`unfoldingView`) is computed once and drawn once for each scale that is tried; a scale at which the wall alone is longer than the frame is not tried.
- Only this sheet offers 1/20: `SheetFields` gets the list of scales, and the dialog of the plans keeps 1/50 and 1/100.
- **What fits,** with the margin of 5 mm around the drawing:

| Wall | 1/50 | 1/20 | A3 at 1/20 | A4 at 1/20 |
| ---- | ---- | ---- | ---------- | ---------- |
| test kitchen, wall 1: 3.60 × 2.60 m, 12 rows in the legend | 151 × 95 mm | 259 × 173 mm | fits | no (150 × 121 mm free) |
| test kitchen, wall 2: 3.00 m, 7 rows | 129 × 84 mm | 219 × 162 mm | fits | no |
| 4.00 m with a door, a window and one product | 155 × 80 mm | 275 × 156 mm | fits | no |

  At 1/20 the dimensions and levels take 75 to 80 mm beside the wall. On A3 a drawing up to 193 mm high (a ceiling of about 3.0 m) may be 273 mm wide with 12 rows in the legend, a wall of about **3.9 m**, and 390 mm with one row, about **6.3 m**. On A4 only 83 mm of width remain beside the
  legend and the notes, so in practice no wall fits.
- **The empty A3 sheet.** At 1/50 the drawing of the test kitchen covers 13 % of the frame, at 1/20 41 %. So the larger scale is the cure, not centring: a centred drawing would be as small as before, and moving it in `planSheet` would change every plan sheet.
  The scale select gets a first entry, **"Sığan en büyük"**, which is the default of this sheet: on download 1/20, 1/50 and 1/100 are tried in this order on the chosen paper, and the first that fits is written. The scale is in the title block, on the scale bar and, after the download, in the dialog, which also says when that scale has no opening marks. A scale chosen by hand is never changed (Q11).
- **When it does not fit,** nothing is downloaded and the dialog says `doesNotFit` with the needed and the free size, or `doesNotFitBlocks`, as today. What to try: on A4 always "A3 seçin."; on A3 at 1/20 "1/50 seçin.", at 1/50 "1/100 seçin."; on A3 at 1/100 or with the automatic choice "DXF kullanın.". The sizes said for the automatic choice are those of 1/100.
- The DXF has no paper scale; it stays at `annotationScale` 1.

### 13.2 Opening marks

A new pure function (`moduleFronts.ts`) answers for each front of a built module how it opens. It reads the resolved configuration and the parts; it does **not** read the handle, and it adds nothing to the parts, whose goldens must stay. Its table goes over all
kinds of modules, so that a new one does not compile without an answer.

| Front | What decides | Mark |
| ----- | ------------ | ---- |
| Two doors side by side (kitchen) | the generator: the left one hinges left, the right one right | side hinge |
| Single door of a base, sink, blind corner, wall, tall or fridge unit | the option `hinge`: the stored choice, or the default that the pinned revision of the template declares and the module panel shows. All fronts of one tall or fridge unit share it | side hinge |
| Single door where the revision does not declare `hinge`: today the upper door of the tall oven unit | nothing; the generator only falls back to left | **"?"** |
| Leaves of an L corner (kitchen, base and wall): a bi-fold pair | the generator: the leaf with the handle folds at the inner corner, the other one hangs at its outer end | side hinge, each on the sheet of its leg |
| Every door of a wardrobe, bookcase or corner wardrobe | `motion.side` of the part. For a single door this is the choice "Menteşe tarafı" of the bay (`StorageZonePanel.tsx`); while nothing is stored the panel shows "Sol", and the engine and the 3D view use the same | side hinge |
| Single door of a top box over a bay that has no other door and no stored side (also over sliding panels) | nothing: the panel offers the choice only for a bay with a door | **"?"** |
| Front of the dishwasher | the kind of the module: it opens downwards. Its generator passes a hinge side only to place the handle | hinge below |
| Sliding panel | `motion`: where the track lets it go, `min` and `max`; less than 1 cm is a remainder of the division and no way to open | an arrow in each possible direction |
| Drawer front, fixed front, blind panel, filler, end panel, open shelf | role | none |
| **Lift-up or flap** | **does not exist** in the schema or in any generator | nothing to draw; a later kind has to be added to the table |
| Appliance, ready-made product, module drawn only as its outline | not known | none; the note says so |

- **Drawing.** Side hinge: two dashed lines from the corners of the opening edge to the middle of the hinge edge. Hinge below: from the upper corners to the middle of the lower edge. Arrow: a short line in the lower quarter of the panel. "?": in the middle of the door, or well under or over a number that stands there. Glass doors count as one front with
  their frame. Left and right are those of someone who stands in front of the module, which is also the direction of `u`.
- Only fronts that face the viewer have a mark. It is cut to the part of the front that is seen, so no line crosses a module in front of it.
- **The numbers do not move for the marks:** the same drawing without the layer of the marks is the drawing without marks. A number stands in the free middle of a door or, elsewhere, on a dashed line.
- **Key.** Both conventions are in use, so the sheet shows its own: a small door with its mark and the word "menteşe" at its right edge, beside the levels over the scale bar, and in the DXF under the drawing.
- **Where:** at 1/20 and in the DXF, on a layer of its own, `A-ELEVDOOR-`, which can be switched off; a drawing without a mark does not have the layer. At 1/50 and 1/100 the sheets stay without marks and keep their note.
- **Notes** where marks are drawn: "Kulplar gösterilmedi." and "Kesikli çizgiler modül kapağının menteşeli kenarında birleşir; ? : menteşe yönü belli değil. İşaretsiz modül yüzü çekmecedir ya da sabittir. Cihazların, hazır ürünlerin ve yalnız dış hattıyla çizilen modüllerin açılışı gösterilmedi."; with a sliding panel also
  "Ok: sürgülü panelin açıldığı yön." Only what is drawn is explained: without a dashed line there is no key and no first sentence, with only a "?" the note begins with "? : menteşe yönü belli değil." Scanned furniture has a dashed outline too, so there its note reads "M: taramadaki mevcut eşya; kesikli dış hattı kapak işareti değildir."

### 13.3 Sink, hob and tap

- **How they are known:** by the category of the product, `evye`, `ocak` and `batarya` (`ProductDims.categorySlug`), on a host (`parentItemId`) that is on this sheet. The slot kinds `SINK` and `HOB` exist in the schema, but no template of the standard line has such a slot; a product in one goes into the note. There is no slot and no symbol for a tap.
- **What is known:** the box, its place, and for a built-in product its depth in the worktop (`resolvedRecessDepth`). The stored height of the item is already that of its underside, so nothing is computed anew. There is no bowl, burner or spout to draw, and none is invented.

| Case | Drawing |
| ---- | ------- |
| Tap | its box above the worktop, number, row in the legend |
| Sink or hob let into the worktop, 5 mm or more above it | the part above the worktop, its number under that of the module, row in the legend |
| Sink or hob let into the worktop, nearly flush | nothing to see from the front. Like the dishwasher behind its front: its number under that of the module, and a legend row that begins with "Ankastre" |
| Any other sink or hob | not drawn: as a box it would stand on the worktop with its whole height. Note, true whether or not recesses are switched on: "Tezgâha ne kadar gömüldüğü belli olmayan evye ve ocak, çizilmedi: 2." |
| Host not on this sheet, or any other thing on a product | as today, in the note "Ürün üstünde duran, çizilmeyen" |

- **Let into the worktop** means that `recessPlacement` supports the item on its host and that the item stands at its `baseY` (compared in tenths of a millimetre). `baseY` is measured from the surface under the item, which can be lower than the host's full height, so nothing is computed a second time here.
  Everything else goes into the note: a host that may not take a sink, one placed before recesses were switched on, which still stands on the worktop, and a product in a slot, for which `recessPlacement` has no answer.
- **With `RECESS_ENABLED=false`, the documented default, no product has a depth.** Then every sink and hob is in the note and only taps are drawn. The migration of the recess data sets no default depth for `evye` either, so each sink needs its own.
- On a product from the shop whose box is higher than its surface (a counter with a raised edge), the edge of the box hides a sink that is let in: it then counts as built in too. The check uses the listed sizes of this sheet; where they differ from the model by more than its tenth of a millimetre, the sink goes into the note.
- Basins (`lavabo`) stay in the note: whether one stands on the counter or is let into it is not stored apart from the depth.

### 13.4 The faces of interior walls

- **Which:** both faces of every interior wall that stands on the floor, whether or not a run stands there. A face of a hanging wall is listed only when a run stands on it. The linings that the engine turns into walls are not listed.
- **How a side is chosen:** in the same select, after the walls of the room, named as in the wall picker of the kitchen (`editor.kitchen.pick.face`): "Bölme 1, A yüzü". This name is used everywhere: in the dialog, on the sheet and in the file name. The tab "Kolon & duvar" calls the same wall "İç duvar 1"; that tab stays as it is. The number is the place among **all** interior walls of the room, as in that picker and in the tab "Kolon & duvar": with a hanging wall first, the standing one after it is "Bölme 2". Walls added by the design follow.
  A face with cabinets has "(dolap var)" behind its name, because A and B alone say little. The dialog still opens with the wall of "Duvar görünümü", which knows only the walls of the room. If the chosen wall is deleted meanwhile, the select goes back to the first wall.
- **In the engine:** the wall is given as a number (a wall of the room, as today) or as `{ structureId, side }`, the reference that runs already use.
- **Left and right of a face come from one function,** `facedWall(room, ref)`, new beside `resolveWall` in `wallIds.ts` and exported. It takes the segment of `resolveWall`, whose direction on both faces is that of the axis: left to right for someone in front of A, but **right to left in front of B**.
  Where the direction runs right to left for the viewer, it exchanges start and end. It returns the turned segment and `alongOf`, which turns a stored distance into one from the viewer's left: the distance itself on a wall of the room and on A, length − distance on B; an opening on B is then at length − offset − width. Without it the sheet of B would be mirrored.
- **What is stored does not change:** offsets of openings, places in runs and the points of the electrical plan (v2-12) stay measured along `resolveWall(room, ref).segment`. A drawing turns them with `facedWall`, never with a rule of its own, so v2-12 can show its points on this sheet later.
- **What is the same:** the frame, "at the wall" (D3), covering, run pieces (D8), rows, levels, floor and ceiling along the face.
- **What differs:** a run belongs to the face by structure **and** side (`run.wall.side`; the frame of the run has only the structure), where today it is only "not a wall of the room"; the faces count in "Başka duvarda" and "Odada duvardan uzak"; the wall itself is not drawn as a column in front of itself, and its own doors and windows (`structureOpenings`) are drawn and measured; there are no jogs, wall zones, light lines or curtains,
  since they are stored only for the walls of the room; the note on the room behind the wall is left out, because it is the same room; the first note reads "Bölmenin A yüzünün görünüşü. …". The length is that of the face, also where another wall stands against its end.
- **A hanging wall** has its lower edge as a line where no cabinet hides it, the level "+1,70 bölme altı", and the note "Bölme tavandan sarkar; alt kenarının altı açıktır.", because the outline of the sheet still runs from the floor to the ceiling.
- **What is not in front of the face** is not called "away from the wall", because another interior wall can join it and a chair can stand at its narrow end: "Bu yüzün önünde olmayan kolon ve iç duvar, çizilmedi: 1.", and the same for other products, scanned furniture and fixed joinery. The sheets of the walls of the room keep their words.
- **"Dolap var"** means a run with at least one module, on a wall of the room as on a face.
- **Names:** sheet "Duvar açınımı – Mutfak, Bölme 1, A yüzü"; files `mutfak-bolme-1-a-yuzu-acinim.dxf` and `…-acinim-pafta.pdf`.

### 13.5 Texts

| Key (`editor.unfolding.*`) | tr | en |
| -------------------------- | -- | -- |
| `scaleAuto` | Sığan en büyük | Largest that fits |
| `scaleUsed` | Pafta 1/{{scale}} ölçekle hazırlandı. | The sheet was made at 1/{{scale}}. |
| `scaleUsedNoMarks` | Pafta 1/{{scale}} ölçekle hazırlandı; bu ölçekte kapak açılışları gösterilmez. | The sheet was made at 1/{{scale}}; door openings are not shown at this scale. |
| `scaleNoMarks` | Bu ölçekte kapak açılışları gösterilmez. | Door openings are not shown at this scale. |
| `fitTry50` | 1/50 seçin. | Choose 1/50. |
| `withCabinets` | {{wall}} (dolap var) | {{wall}} (has cabinets) |

The first five come with 2a, `withCabinets` with 2b, which removes `interiorRun`. `scaleUsed` and `scaleUsedNoMarks` are announced (`role="status"`); `scaleNoMarks` stands under a scale chosen by hand. Both sentences about openings are said only when the design has modules. `title`, `wall` and the refusals stay; `{{wall}}` is then also the name of a face.

### 13.6 Goldens

| Golden | PR 2 |
| ------ | ---- |
| floor plan, furniture plan, ceiling plan (`planDrawing`, `planDrawing.villa`, `planCeiling`), DXF and sheets | **byte for byte the same** |
| kitchen and storage parts, runs | **the same**: no part gets a new field |
| unfoldings, SVG at 1/50 and 1/100, small rooms | **the same** |
| unfoldings, SVG at 1/50 and 1/100, both walls of the test kitchen | change only where a sink, a hob or a tap was in the note "Ürün üstünde duran" |
| unfoldings, DXF | change where a module has a door or a sliding panel, and in the note wherever there is a module. Drawn without marks, every DXF still has its hash of PR 1, and a test takes the layer of the marks out and compares the rest |
| new | A3 at 1/20 for all present cases; faces A and B of an interior wall |

### 13.7 Tests

- **Marks:** each row of the table in §13.2, with hinge sides written by hand; across all modules of the standard line the mark is opposite an upright handle, wherever a door has one; a revision without `hinge` has no mark and a note; a wardrobe bay with "Sağ", with "Sol" and with nothing stored; a top box over drawers; a sliding wardrobe, whose arrows never point into its side; both legs of an L corner; glass doors; a door half behind a
  tall unit; a module seen from the side has none.
- **Worktop:** a tap, a hob with 5 mm above the worktop, a flush sink, both without a depth, a host that may not take a sink, a host with a surface lower than its height, a host on another wall, a tap in front of a window.
- **Interior wall:** both faces of one wall without symmetry, with a door and a run on each, all numbers by hand, so that a mirrored B cannot pass; `facedWall` for a wall of the room, A, B and a turned wall, with a point stored along `resolveWall`; a turned wall; another wall against its end; a face without anything; the run on B has members turned to B; a run on A is not on the sheet of B.
- **Scale:** the sizes of §13.1; the automatic choice gives 1/20, 1/50, 1/100 and the refusal, one case each; the properties of §9 (no text on another, rows that add up) at 1/20 too; the scale bar; the plan dialog does not offer 1/20.
- **Web:** select with faces, the names of sheet and files, a face that disappears while the dialog is open, `scaleUsed`, what to try for each paper and scale, both languages, axe.
- **Pictures:** both kitchen walls and one interior face at A3 1/20, the DXF opened once with `tools/dxf-check`, the dialog at 1440×900 and 390 px.

### 13.8 Files, delivery and limits

**Engine:** `moduleFronts.ts` (new), `wallUnfolding.ts`, `planUnfolding.ts`, `planUnfoldingLeftOut.ts`, `planSheet.ts` (scale and scale bar only), `planDrawing.ts` (the type), `wallIds.ts` (`facedWall`). **Web:** `unfolding.ts`, `UnfoldingDialog.tsx`, `planSheetForm.tsx` (list of scales), `planExport.ts` (type), locales.
**Not touched:** schema, API, templates, the carcass and storage generators, `runs/`, `CameraMenu.tsx`, `EditorShell.tsx`.

Two PRs, one after the other: **2a** scale and marks, **2b** interior walls, sink, hob and tap, on a new branch after 2a is merged. 2b has separate commits: this spec, then the interior walls, then sink, hob and tap. Its sizes stay in centimetres like those of the other sheets (Q1). The engine grows, and with it the first load when the flag is on; the PR text gives the number, the package is not split here.

**Limits:** no handles; no contour of a sink, hob or tap; the place of a flush sink along the wall is not drawn; at 1/20 the 3 mm gap between two doors is 0.15 mm wide and still prints as one line;
a cabinet against the narrow end of an interior wall is on no sheet of that wall, because the end is not a face; what is seen through an open passage of an interior wall, or stands behind a hanging wall and is seen under it, is not drawn.

### 13.9 Review

Changed after the review of the first version: the side of a wardrobe door is a choice that exists, so only the door of a top box is unknown (§13.2); the "?" on the door instead of a note with numbers, and a sentence that is true for appliances and outlines too; the smallest way of a sliding panel; the key; the numbers stay where they are; when a sink counts as let in (§13.3);
hanging walls with a run, the count of the faces, the side of a run (§13.4); the scale is chosen by the caller (§13.1); two PRs.

## 14. PR 3: several walls beside each other

Read in the code of 2b. The paper sizes were measured with a prototype outside the repository that moves the present drawings of single walls beside each other and gives them to `planSheet`.

### 14.1 What it is

One file with several walls of a room: beside each other on one floor line, on one page when the scale allows it, with one legend, one set of notes and one title block. A file of one wall stays as it is, byte for byte.

**The walls stand apart; they are not joined at a fold line.** Joined walls would have no room for the heights and levels between them. What it would save does not change a page either:

| Room | Each wall with its dimensions, 1/20 | A3 at 1/20 | 1/50 | A3 at 1/50 |
| ---- | ----------------------------------- | ---------- | ---- | ---------- |
| L kitchen of the tests, 3.00 + 3.60 m, 16 rows in the legend | 209 × 152, 249 × 163 mm | 2 pages | 119 × 74, 141 × 85 mm | 1 page |
| U kitchen, 3.00 + 3.60 + 3.00 m, 3 rows | 197 × 145, 227 × 152, 197 × 145 mm | 3 pages | 107 × 67, 119 × 74, 107 × 67 mm | 1 page, one row |
| 4 × 3 m, all four walls | 187 to 265 mm wide | 4 pages | 97 to 145 mm wide | 1 page, two rows |
| both faces of an interior wall of 3 m, 5 rows | 201 × 153 mm, twice | 2 pages | 111 × 76 mm, twice | 1 page |

The L kitchen joined would still be 330 mm of wall at 1/20 and about 70 mm of dimensions beside it, more than the 390 mm of the frame. On A4 none of these fits at any scale, because of the legend and the notes.
So the choice is one page for everything at 1/50, without opening marks, or a page for each wall at 1/20, with them.

### 14.2 Which walls, and their order

- **The choice** is in the present select, above the single walls:
  - "Dolaplı duvarlar (2)": every wall and face with "(dolap var)". Only when there are two or more.
  - "Bütün duvarlar (6)": every entry of the list, both faces of interior walls included. Only when there are two or more.
- The dialog still opens with one wall. Any other selection of walls is not offered (§14.10).
- **Order: as someone sees them who turns to the right in the room.** The right end of wall `i` is the left end of wall `i + 1` (`wallsOf`), so rising numbers go to the right.
  The row begins after the longest run of walls that are not chosen, of two equal ones where the smaller number begins, and goes round the room once. In the test kitchen the L is walls 4 and 1, so the page shows **Duvar 4, Duvar 1**, with the corner between them. With all walls chosen it begins with wall 1. The faces of interior walls follow, in the order of the select.
- **A corner** of an L kitchen is seen twice, as on the two sheets of today: the corner module from its front on one wall and with its other leg on the other. Nothing is cut at the corner, and the worktop runs to it on both.

### 14.3 One drawing of several walls

- A new pure function takes the views of some walls and gives one `PlanDrawing`: it draws each wall as today and moves its entities. `planSheet`, the PDF writer and the DXF writer do not change.
- **Row:** the floors (±0,00) of the walls of a row are on one line. The gap between the outermost lines or texts of two walls is 10 mm on paper (`500 × annotationScale` in the drawing). Rows are 10 mm apart.
- **Name:** under the lowest dimension of the row, at one height for the row and at the left end of each wall, its name in the size of a room name (3.5 mm). Beside it, in 2.5 mm, the neighbours at its corners when they are in the file: "← Duvar 4" and "Duvar 2 →". They are left out where the wall is too narrow for them; the name never is.
  They also hold across a page, and a note says what they mean. Both arrows are in the font. A wall that goes on in line or set back (a jog) has the same arrows, and its note stays.
- **Levels and heights** stay at each wall, since the ceiling and the cabinets can differ.
- **DXF:** all walls in one row, in the same order, on one floor line, the gap as at 1/50; the header above, the legend at the right, the notes once.

### 14.4 Scale and pages

- **One scale for the file.** The caller chooses it, as today (§13.1). Each view is computed once and each wall drawn once for each scale that is tried; only the packing is repeated.
- **Packing** keeps the order. First everything on one page, without the note on several pages. If that does not fit, each wall is tried alone, then the pages are filled with that note on each of them: a page takes the longest run of the next walls that `planSheet` accepts. Rows are broken at the width of the frame, then at the width left of the title block's column. A page never splits a wall.
- **"Sığan en büyük" for several walls:** 1/20 on one page, else 1/50 on one page, else 1/50 on several, else 1/100 on several. 1/100 is never taken only to save a page, because a kitchen is crowded at it.
- **A scale chosen by hand** is kept, on as many pages as it needs. 1/20 is how to get opening marks for a whole kitchen.
- **When one wall alone does not fit,** nothing is downloaded. The engine returns that wall and not its name, so that the dialog names it in its own language, with today's advice.
  A page of a group has the names and more notes, so a wall can be refused there and still fit in a file of its own. The dialog tries that and adds `mayFitAlone` only when it does.
- "Pafta no" is `1/2`, `2/2`. The number of pages is known only after packing, so the title blocks are made last; their size does not depend on it.

### 14.5 Numbers, legend and notes

- **Numbers are the same in the whole file.** They are given once over all chosen walls; the legend of a page has the rows of that page, so its numbers can have gaps.
- **An item is counted once on a page,** also when two walls show it. When it is drawn on one wall and built in on another, it is in the row without "Ankastre"; that is decided for the whole file, as the numbers are. Across pages the corner module is counted on each page that shows it; with more than one page a note says so: "Numaralar bütün sayfalarda aynıdır; birden çok sayfada görünen ürün her birinde sayılır." The numbers belong "bu dosyaya", not "bu paftaya".
- **What is left out is said for the page.** `leave` gets an id with its kind (item, structure, structure opening, joinery, scan, rail, zone) besides the name. For each id of a page:
  1. nothing is said when it is drawn or built in on a wall of the page, or is a structure or an opening of one whose face is on the page;
  2. "away from here" (`OTHER_WALL`, `FREE`, `ON_PRODUCT`, `SCANNED_FAR`, `STRUCTURE_FAR`, `JOINERY_FAR`) counts only when no other wall of the page gives another reason. Otherwise a sink of wall 4 with an unknown depth, a hidden vase or a curtain would be "Başka duvarda" as well;
  3. of several reasons that are left the first in the order of the table counts.
- **Notes about one wall** name it: a turned product, a module in a corner that is not square, a wall that goes on, an opening or a thing that is completely hidden, a stair or the opening of an interior wall in front of it, an interior wall that hangs. "O parça ayrı paftadadır" is left out where it is on the same page.
- **Notes about the page:** "Duvardan uzak" becomes "Çizilen duvarlardan uzak", and "Çizilen duvarların önünde olmayan" when a face is on the page. In a file of several pages it is "Bu sayfadaki duvarlardan uzak", with one wall on the page "Bu duvardan uzak", and "çizilmedi" becomes "bu sayfada çizilmedi", since another page may show the thing.
- **Standing notes** are there once. The first reads "Duvarların karşıdan görünüşü. …"; the one on the rooms behind stays when a wall of the room is on the page. With the arrows of the names on the page, the note on sliding panels says "Kapaktaki ok".
- `refusedOnWall` takes the ids of all walls of the page, so that a refused zone without a wall is not counted for each of them.

### 14.6 Names

| | One wall | Several |
| - | -------- | ------- |
| Sheet, the same on every page | "Duvar açınımı – Mutfak, Duvar 1" | "Duvar açınımı – Mutfak, dolaplı duvarlar", "… – Mutfak, bütün duvarlar" |
| Files | `mutfak-duvar-1-acinim.dxf` | `mutfak-dolapli-duvarlar-acinim.dxf`, `mutfak-butun-duvarlar-acinim-pafta.pdf` |

A name that does not fit its cell is clipped as today; the names under the walls are never clipped.

### 14.7 The dialog, also at 390 px

- No new control: two more lines in the select, which is as wide as the dialog. Checkboxes for each wall would add up to a dozen rows of 44 px above the paper and the scale.
- After the download: `pagesUsed`. When the design has modules and the scale is not 1/20, `severalNoMarks` follows; with a scale chosen by hand it stands under the scale instead.
- `hint` and `failed` speak of one wall; a group has its own (`hintSeveral`, `failedSeveral`).
- "Hazırlanıyor" and the guard for another choice meanwhile stay. Several walls take several times as long as one; the time for ten walls with many modules is measured in the PR.
- If a chosen group shrinks to fewer than two walls while the dialog is open, the select goes back to the first wall, as for a deleted wall.

| Key (`editor.unfolding.*`) | tr | en |
| -------------------------- | -- | -- |
| `cabinetWalls` | Dolaplı duvarlar ({{n}}) | Walls with cabinets ({{n}}) |
| `everyWall` | Bütün duvarlar ({{n}}) | All walls ({{n}}) |
| `pagesUsed` | {{count}} sayfa, 1/{{scale}} ölçekle hazırlandı. | {{count}} pages were made at 1/{{scale}}. (one: 1 page was made at 1/{{scale}}.) |
| `severalNoMarks` | Bu ölçekte kapak açılışları gösterilmez. 1/20 seçersen duvarlar ayrı sayfalara bölünebilir; bir duvar kendi sayfasına sığmazsa dosya hazırlanmaz. | Door openings are not shown at this scale. At 1/20 the walls may be split over several pages; if one wall does not fit on a page of its own, no file is made. |
| `hintSeveral` | Seçilen duvarlar aynı ölçekte yan yana; kapı ve pencereler, dolap modülleri, ölçüler ve kotlar. | The chosen walls beside each other at one scale, with their doors and windows, cabinet modules, dimensions and levels. |
| `mayFitAlone` | Bu duvarı tek başına seçersen sığabilir. | This wall may fit if you choose it alone. |
| `failedSeveral` | Bu duvarlar çizilemedi. Hiçbir dosya indirilmedi. | These walls could not be drawn. Nothing was downloaded. |

### 14.8 Goldens and tests

- **Unchanged, byte for byte:** every golden of today. A file of one wall goes the same way as before.
- **New goldens:** the L kitchen on one page at 1/50 and on two at 1/20, its DXF, a room with all walls in two rows, faces A and B.
- **Order, by hand:** {4, 1} gives 4, 1; {1, 2} gives 1, 2; {1, 3} gives 1, 3; all begin with 1; five walls with two gaps; faces last.
- **Place:** one floor line in a row, also with a raised floor; no text of one wall on another; the arrows name the wall at that corner, on a clockwise room as well.
- **Counts:** the corner module once on one page and once on each of two; every item of the scene is drawn, has a row, or is in exactly one reason of the page (the test of today, over the walls of a page); a lamp in the corner is counted once.
- **Pages:** no wall is lost, doubled or split; the order holds; the automatic choice gives 1/20, 1/50 on one page, 1/50 on several and 1/100 in one case each; one wall that is too long refuses the file and is named.
- **Web:** the two lines appear and disappear with the walls, names of files, `pagesUsed` in both languages, a group that shrinks, the last page has its number, axe.
- **Pictures:** the L kitchen on one page and on two, all walls, the dialog at 1440×900 and 390 px.

### 14.9 Files, delivery and limits

**Engine:** `planUnfoldingPages.ts` (new: order, rows, pages), `planUnfolding.ts` (one wall as a part, numbers and notes for several), `wallUnfolding.ts` and `planUnfoldingLeftOut.ts` (ids). **Web:** `unfolding.ts`, `UnfoldingDialog.tsx`, `planExport.ts` (names), locales.
**Not touched:** `planSheet.ts`, `planDxf.ts`, `planPdf.ts` (it takes several sheets already), schema, API, `runs/`.

One PR behind `VITE_WALL_UNFOLDING`, in three commits: ids and notes for several walls, with no visible change; rows, pages and order; the dialog.

**Limits:** no fold lines and no joined worktop at a corner; no free selection of walls; one room in a file; a legend or notes that alone do not fit refuse the file, as today.

### 14.10 Decided

Reviewed against the code of 2b; the text above has the corrections. Decided as recommended: two groups in the select and no list of checkboxes; walls apart with arrows and no fold line; one page at 1/50 before several at 1/20, and the dialog says how to get the opening marks; "Bütün duvarlar" includes the faces of interior walls.

## 15. PR 4: the section

Read in the code after PR 3; nothing is built yet. The numbers of the test kitchen in §15.9 are worked out by hand from its measures; the cabinet parts were checked with a trial cut through the present part lists.

### 15.1 Goal, and the smallest version that is useful

An unfolding shows a wall from the front. It cannot show how deep things are: how far the worktop and the wall units reach into the room, how much space is left to pass, where the ceiling drops, how high a window sits over the worktop. That is what the section is for.

**First version (4a to 4c): one room, one straight line parallel to a wall, chosen as "which wall do I look at" and "how far from it".** It is made in the editor from the design on the screen, as DXF or PDF.

| Choice | Why |
| ------ | --- |
| Parallel to a wall, not any two points | A line parallel to one wall of a room with right angles runs straight through the cabinets of the walls beside it, which is the section a kitchen needs. A slanted wall gives a slanted line. Two free points would mostly give slanted cuts, with widths that are not true |
| Wall and distance, not a tool on the plan | Two fields work with a keyboard and at 390 px, and the distance is exact. A line dragged on the plan is a new mode of the plan view and touches the editor's store |
| **Nothing is stored** | The line is two values. They are in the sheet's name and on its key plan, so the same sheet can be made again. So there is **no schema, no API, no capability and no migration** in 4a to 4c |

Storing is needed as soon as the line has to be marked on the floor plan or a design has several named sections ("A–A", "B–B"). Both need a read of the lines outside the editor. That is 4e; its data shape is in §15.8, so that the first version does not get in its way.

### 15.2 What the designer sees and does

1. "Kamera" menu, below "Duvar açınımını indir": **"Kesit indir"**. It is disabled with the same reasons (`unfoldingBlockReason`).
2. The dialog has, from the top: "Bakılan duvar" (the room walls of `unfoldingWalls`, not the faces of interior walls), "Duvardan uzaklık" (a `LengthField`), a small plan with the line, its two arrows and the chosen wall, one line that says what is cut ("Kesilen: 2 duvar, 5 ürün."; modules count as products, as in the notes), then format, paper, scale, title block and acknowledgement as in the unfolding.
3. It opens with the wall of "Duvar görünümü" and with the line at half of the depth of point 4. Another wall sets the distance to its own half. If the room changes so that the distance is no longer possible, it goes back to the half.
4. The distance may be from 5 cm to 5 cm less than the depth of the room. The depth is the largest free distance from the wall straight into the room up to the first wall of the outline, over the length of the wall. So the line always runs through the room in front of the wall, and never only through a far arm of a C or U room behind another wall. A wall with less than 10 cm in front of it cannot be chosen: the dialog says why, and the button is off. `LengthField` says the limits. Its unit is that of `useLengthUnit`; the texts on the sheet stay in cm until v2-14 decides (Q1).
5. Download. After it the scale is named, as today.

- **1440×900:** the same centred dialog, `max-w-md`; the plan is as wide as the fields and at most 180 px high.
- **390 px:** the dialog fills the width and scrolls. The plan keeps its height, so wall, distance and plan are in sight together. All controls are at least 44 px high. Nothing has to be dragged.
- **Without sight of the plan:** the picture is hidden from screen readers; the line with the counts is a polite live region, spoken after a change of wall or distance, not for each key.
- **Not in** a shared view or the walkthrough.

| Key (`editor.section.*`) | tr | en |
| ------------------------ | -- | -- |
| `open` | Kesit indir | Download section |
| `title` | Kesiti dışa aktar | Export the section |
| `hint` | Kesit çizgisi seçilen duvara paraleldir; çizgiden o duvara doğru bakılır. | The section line is parallel to the chosen wall; you look from the line towards that wall. |
| `wall` | Bakılan duvar | Wall you look at |
| `distance` | Duvardan uzaklık ({{unit}}) | Distance from the wall ({{unit}}) |
| `cuts` | Kesilen: {{list}}. | Cut: {{list}}. |
| `tooShallow` | Bu duvarın önünde kesit için yer yok. | There is no room for a section in front of this wall. |
| `cutsNothing` | Çizgi yalnız odanın duvarlarını kesiyor. | The line cuts only the walls of the room. |
| `stair` | Bu kesitte merdiven var; paftada çizilmez. | There is a stair in this section; it is not drawn on the sheet. |
| `failed` | Bu kesit çizilemedi. Hiçbir dosya indirilmedi. | This section could not be drawn. Nothing was downloaded. |

The words of the list ("2 duvar", "5 ürün", "1 kolon") have a singular and a plural in English. Texts of the unfolding that do not speak of an unfolding (open proposal, draft, unsaved changes, loading, scale) are used again.

### 15.3 The frame

The frame is that of the chosen wall, as in §4: `u` along the wall, `y` up from the finished floor, `d` from the wall into the room. The line is `d = D`; the viewer stands at `D` and looks towards `d = 0`. So left and right are the same as on the unfolding of that wall, and a section of a wall and its unfolding can be laid side by side.

- **What is drawn along the line** is where it runs inside the room. The room can be wider than the wall, so `u` can begin before 0 and end after the wall. In a room with a recess the line can leave the room and come back: then there are several pieces with the walls between them, all in one drawing at their true distance.
- **Four groups.** A thing with points on both sides of the line, within a piece of it, is **cut**. What lies on the side of the seen wall is **behind**, clipped to the `u` range of the piece it is seen through. What lies wholly on the viewer's side is **in front**. What is behind the line but in the range of no piece is **beside the line**, for example in the other arm of an L room. The room can also go back further than the seen wall, so `d` can be negative.
- **A line exactly on a face** (a distance equal to the depth of a worktop) is taken 1 mm further from the seen wall. The worktop then lies behind the line and is seen, not cut by a hair.
- **The line in a board or between two doors.** Joints of modules stand at round distances, so a line often falls into a side panel, which would make the whole cabinet one solid block, or into the gap between two doors, so that the cut has no door. A real section is moved a little there, and so is this one, **for that module only**:
  - *not allowed* is a place inside a visible board whose thickness runs along `d` (both ends included), a place in a gap of at most 1 cm between two fronts of the module that overlap in height, and one in a strip of at most 1 cm between the end of the module and its first or last front;
  - the module is cut at the first allowed place at or after the line, away from the seen wall, 1 mm behind the edge of what was in the way, and **at most 2 cm** from the typed distance;
  - if that place lies past the module, or there is none within 2 cm, no board of it is cut: its boards on the seen side of the line are drawn as seen, without fill. It still counts as cut in the rows, the heights and the counts, because the line meets it;
  - its own boards between the line and the moved place are behind, and seen as usual;
  - **what is built in moves with its module.** An appliance in a slot is cut at the place of its module and counts as cut whenever the module is, because a slot is made for its appliance. If the place still misses it (a fridge that begins 3 cm from the side of its unit), its outline is drawn in the niche with the line of things that are seen, although strictly it begins a little nearer to the viewer; an empty niche would be the greater error. A sink, a hob or a tap is also taken at the place of its module, but it is cut, behind or in front by that place like any other thing: a cut through a sink unit 10 cm beside the sink shows no sink;
  - everything else (walls, openings, ceiling, runs' worktop and plinth, other products) is cut at the line itself.
  - The sheet keeps the typed distance and says: "Levhaya ya da kapak aralığına denk gelen dolap en çok 2 cm öteden kesildi."
- **A line lengthways inside an interior wall** cuts it over its whole length and hides everything behind it. That is correct and seldom wanted; the small plan and the counts show it before the download.

### 15.4 What is cut

The cut edges of walls, columns, floor and ceiling are 0.50 mm on paper, and wall bodies are filled grey like the cut walls of the plans. Cut boards are filled too, with the thinnest line of the sheets: two lines of 0.50 mm would close a board of 18 mm, which is 0.9 mm wide at 1/20. The outlines of cut products and joinery are 0.35 mm.

| Thing | In the section |
| ----- | -------------- |
| Wall of the room | its body from the finished floor to the main ceiling, with the corners of `wallOuterPolygon`; where it is met at an angle the cut is wider than the wall is thick, as it should be. Only at the ends of a piece: a line that runs lengthways through the body of a wall (L and U rooms) does not fill the sheet with it, the body ends at its thickness |
| Outline whose bodies cannot be joined | edges without a length are dropped first. If `wallOuterPolygon` still refuses (a narrow pier does that also with walls of the default thickness, which `wallShellFallsBack` does not report), every wall has a square body of 10 cm, dashed, without a dimension, with the note. Bodies that overlap between two pieces are one body |
| Its thickness | **Typed** means: `walls[i].thickness` is stored and in range and the bodies could be joined; `wallThicknessOf` alone cannot tell, it answers 10 cm for a missing, an invalid and a typed 10. **Typed:** outer face solid, thickness dimensioned. **Not typed:** the 10 cm of the model with a dashed outer face, no dimension and a note (S3) |
| Door, window, passage in a cut wall | a gap in the body from sill to lintel, both faces as thin lines; a door leaf or a frame profile is not drawn |
| Interior wall, column | its body, with the openings the line meets; a hanging wall from its lower edge up |
| Floor | the finished floor with the steps of raised floors; no slab (S2) |
| Ceiling | the lowest visible surface from `ceilingRegions` along the line: steps, frames, slopes; no slab. Where a stair or a designed opening cuts it, the line is interrupted and a note names the opening |
| Module of the kitchen or storage system | **board by board** from `carcassLayout`: sides, bottom, rails, back, shelves, fronts, plinth, worktop. The filter is that of the unfolding, `visible && kind === 'PANEL'`, not `closedStorageFilter`: a cut cabinet shows its inside. The run brings worktop, plinth and cornice for its members, so nothing is there twice (D8) |
| Module whose parts cannot be built, or that stands at an angle to the line | its outline where the line meets it, and the note of today |
| Sink and hob | the rule of §13.3: only where `recessPlacement` knows how deep they are let in and the stored height agrees, then the whole box in front of the boards; otherwise the present note (`WORKTOP_DEPTH`) |
| Built-in appliance | its box in the module, at the place of the module (§15.3), with "Ankastre" in the legend |
| Any other product, joinery | the box of its size, where the line meets it, without fill. A note says that the inside of products is not known |
| Scanned furniture that stays | the same, dashed, with "M" |
| Lamp on the ceiling | the box of its size at its height, with its number. In a section a pendant over a table is worth seeing, other than on an unfolding. One that is let into the ceiling is only counted in a note |

### 15.5 What is seen behind

The rectangles, the order and the covering of the unfolding (D2, D4) with two changes: everything **between** the line and the seen walls is drawn, not only what stands within 10 cm of the wall; and a thing that is cut is seen behind the line only with the part that lies there.

- **Walls:** the first wall behind the line at each place. Where the depth changes (a jog, a recess) there is a vertical line. **Each seen wall ends at its own upper line,** which the unfolding already computes (`lineIn`, `closeEdges`), and so do its openings; what is between that line and the cut ceiling is the ceiling seen from below. So a ceiling that falls towards the seen wall shows the wall as low as it is. Doors and windows of walls parallel to the line have the text of the unfolding.
- **A slanted seen wall:** its openings, linings, niches and joinery have their seen width, without a text, and a note says so.
- **On the seen walls:** linings, niches, recesses and their shelves, joinery, columns, interior walls and hanging walls.
- **Ceiling and raised floors:** a flat lowered ceiling or a platform behind the line is a rectangle, where it is lower or higher than at the line. Folds of a sloped ceiling between the line and the wall are not drawn; a note says so where there are any.
- **Lamps** on the ceiling behind the line are boxes like the cut ones.
- **Free products** stand in front of the cabinets behind them and hide them. Nothing is made transparent: the distance decides what is in front of the line (S5).

### 15.6 What is left out, and how the sheet says so

The rule is D5: a table for sections beside that of the unfoldings, in which every reason has a note or the ground why the sheet is silent, and a new kind of zone, conflict or structure that is in none of them does not compile. The note names no more than the number where a name would not help.

| Left out | Note on the sheet |
| -------- | ----------------- |
| Everything in front of the line | "Bakış yönünün gerisinde kalan, çizilmedi: 6 ürün, 1 kolon." Counted by kind: ürün, kolon, iç duvar, sabit mobilya, mevcut eşya |
| Beside the line (§15.3) | "Kesit çizgisinin yanında kalan, çizilmedi: 3 ürün, 1 kolon." with the same kinds |
| Completely hidden things | only counted: behind a cut run stand all its other cabinets, and their names would fill the sheet |
| Walls and openings on the viewer's side | silent: no section shows them, and the key plan shows where the viewer stands |
| Stairs, cut or behind | "Kesitte görünen merdiven çizilmedi." The dialog says it too, before the download |
| Niches, recesses and linings **of a cut wall** | "Kesilen duvardaki niş ve kaplama gösterilmedi: 2." until 4d |
| The hollow over a cove lip or a thin ceiling slab | "Asma tavanın üstündeki boşluk gösterilmedi." where the line meets one, until 4d |
| Inside of cut modules | "Çekmece kutuları, raylar, askı boruları ve kulplar gösterilmedi." when a module is cut. Kitchen modules have no drawer boxes in their part list, storage modules have them as not visible, and rails and tracks are hardware |
| Curtains, rails, skirting, hidden light, relief of wall panels | the notes of the unfolding |
| Small things on furniture | counted, as on the unfolding; taps are drawn, sinks and hobs as in §15.4 |
| Floor and ceiling slabs, what lies above and below | standing note: "Döşeme ve tavan kalınlıkları bilinmiyor; bitmiş yüzeyler çizildi." |
| The rooms behind the walls | standing note of the unfolding |
| Finishes of floor, wall and ceiling | silent: they are on other sheets |

**One reason for each thing,** in this order: in front, beside the line, then the others. So a hob on the viewer's side is not also a hob of unknown depth.

The first standing note says what the sheet is: "Duvar 4 yönüne bakış; kesit bu duvara paralel, uzaklığı 270 cm. Ölçüler cm, kotlar metre; kotlar bu odanın bitmiş zemininden." The export notice and the note on scan tolerance come before it as on every sheet.

### 15.7 Dimensions, levels, key plan, name

- **Below:** row 1 is what the line cuts on the floor, with the free widths between, each with the depth it really has there (for a base unit up to the edge of the worktop, not of the carcass); row 2 the clear width from wall to wall. Each piece of the line has its own. A typed wall thickness is dimensioned in row 2, outside the clear width.
- **Above:** the cut wall units, tall units and hanging walls, with the free widths; no clock, picture or lamp. Without such a thing the row is left out.
- **Left and right:** the heights of the cut modules, those that stand in the left half on the left and the others on the right, with the rest up to the ceiling. A side without a cut module has the clear height at that end.
- **Not dimensioned** is what is seen behind: the unfolding of that wall has it, and two sets of numbers on one sheet are read as one.
- **Levels:** finished floor, raised floors, worktop, underside and top of cut wall units, sill and lintel of cut openings, underside of hanging walls, every flat ceiling height along the line and both ends of a slope.
- `rowsOf`, `columnOf`, `drawChains`, `spread` and the label placement of PR 1 are used; none of them needs to know what a wall is.
- **Key plan:** the outline of the room, the line, two arrows in the direction of view, the number of the seen wall; turned like the plan view of the editor, at most 30 × 20 mm. On the PDF it stands under the level mark, in the DXF beside the header. Without it nobody could tell where the section is, because the floor plan does not show it before 4e. The picture in the dialog is made from the same entities.
- **Opening marks of doors** (§13.2) are not in a section.
- **Scales:** 1/20, 1/50, 1/100 and "Sığan en büyük", as in §13.1. Estimate for A3 at 1/20: a clear width of up to about 3.7 m with walls of 10 cm, 3.4 m with 25 cm; the section of A1 is about 230 mm wide. A4 is too small for it. 4b measures it and corrects this line.
- **Layers:** `A-SECT--E-` for the cut edges of walls, columns, floor and ceiling (0.50 mm) and of products and joinery (0.35 mm), `A-SECTCASE-` for the outlines of cut boards (thinnest line), `A-SECTPATT-` for their fill, `A-SECT--T-` for the key plan, `A-WALL--H-` and `A-COLS--H-` for the fill of walls and columns, those of the unfolding for what is behind. The new layers are written only for this sheet.
- **Names:** sheet "Kesit – Mutfak, Duvar 4 yönüne, 270 cm"; files `mutfak-kesit-duvar-4-270cm.dxf` and `mutfak-kesit-duvar-4-270cm-pafta.pdf`. A distance that is no whole centimetre is written in millimetres in the file name (`…-2704mm`), so that 270 and 270,4 cm are two files, and as "270,4 cm" on the sheet.

### 15.8 Data, rights, old clients, flag

**4a to 4c store and send nothing.**

| Question | Answer |
| -------- | ------ |
| Schema, API, OpenAPI, capability, migration | untouched |
| Who can make a section | whoever has the design open in the editor for editing, with what the editor has already loaded. There is no request that a server could refuse, and no Pro gate, like the other sheets (Q6) |
| Older clients, scenes without the line | nothing changes for them, because there is no field |
| Personal data | as in §7: the title block, prefilled and editable, and the room's name. Products with name, seller and size in the legend. No price, link, photo, address or id |
| Limits | one line for each file; the distance as in §15.2. The size of the drawing is bound by the scene, which has its own limits |
| **Flag `VITE_ROOM_SECTION`** | empty by default, in the same four places as `VITE_WALL_UNFOLDING`; only `1` turns it on. It is separate, so that unfoldings can be turned on while the section is still being tried. Without it there is no entry, no dialog and no drawing in the build |

**4e, the stored line, only as a direction:** this shape is for its own spec, which has to be reviewed before anything of it is built.

- An optional list in the scene of the design, after the pattern of `cameras` and `electrical`: `sections?: { id, label, wallId, distance }[]`. `id` up to 16 characters, `label` 1 to 3 letters or digits ("A" is shown as "A–A"), `wallId` up to 64, `distance` in metres, finite, 0 to 1000. At most 10 lines and labels that differ, both checked when it is saved, so that a stored design stays readable. Absent means none.
- By wall and distance, not by two points: the line follows when the room is moved or its wall is shifted, since wall ids survive edits. A line whose wall is gone, or whose distance no longer lies in the room, stays in the list with that remark and is not drawn.
- **Rights:** read and written with the design through its present routes, by whoever may read and write the design; no new route. The public share does not get the field, as with `cameras` and `electrical`. The copy by invite keeps it, since it is part of the design like the electrical points and the wall ids are kept there.
- **Older clients** would strip the key when they save. So a capability `section-lines-v1` is required as soon as the list is not empty, and a save without it is refused, as today. A server flag `SECTION_LINES_ENABLED`, off by default, refuses new and changed lines; stored ones can still be saved and removed.
- No migration: the scene is one JSON document. Marking the line on the floor plan needs the lines in the answer of the plan export, which changes the OpenAPI document and the client.

### 15.9 Acceptance and tests

**A1.** In the test kitchen of §9 (4 walls, 3.60 × 3.00 m, ceiling 2.60 m) the section towards wall 4 at 270 cm, through the oven unit, has these numbers, written by hand:

| Row | Expected |
| --- | -------- |
| below | `238` `62`; total `300` |
| above | `265` `35` |
| right | plinth, front, worktop, space, wall unit, rest: `10` `72` `4` `59` `72` `43`; total `260` |
| left | clear height `260` |
| behind | the dining table, and the cabinets of wall 4 where the table does not hide them |
| in front | the wall clock, the filler, the fridge unit and the fridge in it: 4 products in the note |
| sink and hob | not drawn: neither has a known depth in this fixture; "Tezgâha ne kadar gömüldüğü belli olmayan evye ve ocak, çizilmedi: 2." |

**A2.** The same kitchen at 190 cm, through the sink unit and the window over it: below `60` `80` `98` `62`, total `300`, because the line meets the table; the body of wall 1 has a gap from `+1,05` to `+2,05`. In front are 9 products (oven unit, oven, hob, wall unit, filler, fridge unit, fridge, clock, and the vase on the table, which stands from 195 to 205); the note on the depth counts only the sink.
**A2a.** The sink that hangs in the worktop is tested with the fixture `worktop()`, whose products have a depth: its box goes from its underside to its top edge and lies in front of the worktop.
**A2b. The rule for boards and gaps,** by hand from the part lists of the same kitchen, looking at wall 4. All distances in cm:

| Line | What is in the way | Cut at | Cut there |
| ---- | ------------------ | ------ | --------- |
| 90 | strip between the end of the dishwasher unit and its door, 90.0 to 90.15; the unit has no side panel (the corner unit ends at 90.0 and is behind) | dishwasher unit at **90.25** | `door-1`, and the dishwasher, which begins at 90.1 |
| 150 | side of the sink unit, 150.0 to 151.8 (the dishwasher module ends at 150.0 and is behind) | sink unit at **151.9** | bottom, both rails, `door-1`; no side panel |
| 190 | gap between the doors of the sink unit, 189.91 to 190.07 | sink unit at **190.17** | bottom, both rails, `door-2` |
| 230 | sides of the oven unit and of the wall unit over it, 230.0 to 231.8 (the sink unit is behind) | both at **231.9** | oven unit: bottom, back, rail, shelf, `drawer-1`, and the oven, which begins at 230.25; wall unit: bottom, top, back, `shelf-1`, `door-1` |
| 300 | side of the fridge unit, 300.0 to 301.8 (the filler ends at 300.0 and is behind) | fridge unit at **301.9** | bottom, top, divider, back, `door-1` to `door-3`; the fridge begins at 303.0, so only its outline is in the niche, and it counts as cut |
| 229 | right side of the sink unit, 228.2 to 230.0; the next place, 230.1, lies past the unit | no board | its left parts as seen, without fill; the unit still counts as cut |

In all rows but the last no side panel is cut, so no module is one filled rectangle; at 150, 230 and 300 the left side lies behind the cut and is seen as usual. Worktop and plinth belong to the run and are cut at the line itself. The worktop is 62 deep in all rows but 300, where it ends and lies behind. At 150 the window over the sink begins, at 230 it ends: by the 1 mm rule the first has the gap in wall 1 and the second has not.
**A3.** DXF and PDF come from one `PlanDrawing`; the DXF opens without an error, 1 unit is 1 mm, the floor is at 0.
**A4.** Every item, structure, opening, joinery and scanned object of a fixture is drawn, or is in exactly one reason of the table of §15.6, "beside the line" among them. What the line meets or has behind it is never among the silent ones, finishes and what the design hides or replaces excepted.
**A5.** With the flag off the build is the one of today, and every DXF, SVG and sheet of today is the same byte for byte, with the flag on as well.

**Tests**

- **Frame and line:** each of the four walls; a clockwise outline; a slanted wall; an L, a U and a T room, where the line has one or two pieces; a room wider than the wall; a line on a face; the smallest and the largest distance, a wall with less than 10 cm before it, a thing beside the line; a C room, (0, 0) (3, 0) (3, 0.2) (4, 0.2) (4, 3) (0, 3) (0, 2) (3, 2) (3, 1) (0, 1) in metres, where the first wall has a depth of 1 m and not 3 m.
- **Orientation:** one room without symmetry with coordinates by hand in the drawing and in the DXF, so that a mirrored or turned result cannot pass.
- **Boards and gaps:** the table of A2b; a sink that the line passes at 10 cm in its own unit; a line lengthways through the doors and through the back of a run on the seen wall; a place that is free only after more than 2 cm.
- **Walls:** a missing, an invalid and a typed thickness of 10 cm; two different ones that meet at a corner; a room where `wallShellFallsBack`; a pier of 15 × 40 cm and one of 20 × 5 cm with default walls; an outline with an edge of no length; a line through the body of a wall lengthways; a wall met at 45°; a door, a window and a passage in a cut wall, a line beside an opening and one exactly on its edge.
- **Interior walls and columns:** across, lengthways, with an opening, hanging, a round column.
- **Ceiling and floor:** a frame, a dropped area met and behind, a slope along the line, one that falls towards the seen wall (the room of `slopedCeiling`: wall 2 ends at 2.10 m under a ceiling of 2.70 m) and one that rises to it, a platform met and behind, an opening over a stair.
- **Cabinets:** base, tall, wall and corner units, a storage module with open and closed bays, a run and a single module, an end panel; board thicknesses to 0.1 mm; worktop and plinth once; a module at 30° to the line; a part list that cannot be built.
- **Property tests:** for random rooms and lines, row 1 adds up to the clear width of its piece, every cut thing lies inside the walls unless it stands outside in the room as well, and moving the line by less than the distance to the next edge changes no cut width of things with right angles.
- **Left out:** the test over all kinds, codes and reasons, with one case for each note.
- **Goldens:** drawing, DXF and SVG of A1, A2, the L room and the slope; all goldens of today unchanged.
- **Web:** flag off and on; the wall resets the distance; limits and refusals of the distance in both units and languages; the room changes under the dialog; the counts are spoken once; the stair line; what a refused sheet says; an entry disabled with its reason; axe.
- **By hand:** the dialog at 1440×900 and 390 px; the PDF at 1/20 and 1/50; the DXF with the present check tool; the time for a room with many modules with the processor slowed down as in PR 3; the size of the build with the flag off and on.

### 15.10 Parts, files, order

| PR | Content | Files | Estimate |
| -- | ------- | ----- | -------- |
| 4-0 | Only a move: what unfolding and section share (the frame, the edges, the covering, the parts of a module as boxes) goes out of `wallUnfolding.ts` into files of its own. No new behaviour, every golden the same | `scene-engine/src`: `wallUnfolding.ts` and the new files | mostly moved lines |
| 4a | The section as data: line, pieces, the four groups, boards and gaps, walls | new `roomSection.ts`; the shared files where the section needs another frame | about 450 lines and 600 of tests |
| 4b | The drawing: rows, columns, levels, labels, notes, key plan, names of layers | new `planSection.ts`, `planSectionLeftOut.ts`; `planSheet.ts` (place for a key plan), small exports in `planUnfolding.ts` and `planUnfoldingChains.ts` | about 400 and 500 |
| 4c | Entry, dialog, small plan, files, flag | `apps/web/src/editor`: new `section.ts`, `chrome/SectionDialog.tsx`, `chrome/SectionEntry.tsx`; `chrome/CameraMenu.tsx`; one row in `rooms/planExport.ts`; locales; the four flag files | about 300 and 400 |
| 4d | Stairs cut and behind (`stairLayout` gives steps, flights and landings), niches and linings of cut walls, cove lips | engine, `editor/section.ts` | after 4c, own spec section |
| 4e | The stored line, several lines, the mark on the floor plan (§15.8) | schema, API, api-client, editor, plan export | after a decision (S1), own spec |

Each part can be merged and left alone. 4-0, 4a and 4b show nothing to anybody. Each begins after the one before is merged.

**Overlaps**

| With | Where | Rule |
| ---- | ----- | ---- |
| v2-12 PR 2 (schema, API, editor panel) | nothing in 4a to 4c | can run beside them. 4e waits for it |
| v2-12 PR 5 (points on the unfolding) | `wallUnfolding.ts`, `planUnfolding.ts` | after 4-0, whose files are where the points become one more source. It need not wait for 4a |
| v2-12 PR 4 (the electrical sheet) | `planExport.ts`, `PlanExportDialog.tsx`, locales; it also moves shared pieces out of `planCeiling.ts` | meets only 4c, in `planExport.ts` and the locales: whichever is second rebases |
| v1-24 3a (`editor.store.ts`, locales) | locales in 4c | 4c after it. The store is not changed: wall and distance live in the dialog |
| v2-14 PR 4 (unit on the sheets) | `planExport.ts` (4c has one row there); `PlanExportDialog.tsx` is not touched | whichever is second rebases. The drawing takes the unit as an option from the start, as the unfolding does |
| v2-15, v2-26 | no spec yet; probably the drawing code and `planSheet.ts` | to be checked when they have one; not beside 4b |

**Not touched in 4a to 4c:** `scene-schema`, `apps/api`, `api-client`, `editor.store.ts`, `EditorShell.tsx`, `FloorPlanView.tsx`, `PlanExportDialog.tsx`, `planDrawing.ts`, `planShell.ts`, `planDxf.ts`.

**Limits of the first version:** one room; one straight line parallel to a wall; one section in a file; products are boxes; no slabs; no stairs; no line on the floor plan; the faces of interior walls are not offered as the seen wall. A section through several rooms or storeys needs a read that loads the designs of all of them at once and is not planned here.

### 15.11 Questions

Going on as recommended. S1, S2 and S8 are the owner's to change.

| # | Question | Recommendation |
| - | -------- | -------------- |
| S1 | Is a line by wall and distance, not stored, enough for the first version? | **Yes.** It gives the usual kitchen and bathroom sections without a change of the data. Decide about 4e when somebody has used it |
| S2 | Slabs (Q8) | **Leave them out** and say so. A typed thickness could come with 4e; an assumed one would look like a measured one |
| S3 | A wall without a typed thickness: 10 cm with a dashed outer face and a note, only the inner face, or ask for a number in the dialog? | **10 cm, dashed, with a note.** Only the inner face would not read as a section; a question in the dialog would ask for something that belongs to the wall and has a field there |
| S4 | A flag of its own, or that of the unfolding? | **Its own,** `VITE_ROOM_SECTION` |
| S5 | Free furniture behind the line hides cabinets. Draw it? | **Yes,** as in every section. Who wants the cabinets free sets the line between them and the furniture |
| S6 | Cut cabinets board by board, or as plain boxes? | **Board by board.** The parts are known to 0.1 mm, and this is what a joiner looks for. At 1/50 a board of 18 mm is 0.36 mm wide and reads as one line; at 1/20 and in the DXF it is a board |
| S7 | Stairs in the first version? | **No,** with the note on the sheet and in the dialog. They come first in 4d |
| S8 | A Pro gate? | **No,** together with all sheets (Q6) |

### 15.12 Later

4d and 4e as in §15.10. Several sections on one page, as the walls of §14, would be a small addition once lines are stored. Real contours of furniture instead of boxes stay out (§8).

### 15.13 Review

Reviewed against the code on 2026-12-26. Corrected in the text above: boards and gaps in the way of the line, sink and hob of the test kitchen, the upper line of the seen walls, wall bodies that cannot be joined, what "typed" means, things beside the line, the depth of the room, and the order of the parts.
