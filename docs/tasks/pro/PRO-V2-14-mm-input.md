# PRO-V2-14: Millimetre input and precise wall drawing

ClickUp: v2-14 (z8tj1j61xj), parent "İç mimar Pro paketi" (z8tj1j61x2). Branch of PR 3: `feat/pro-v2-14-editor-forms` (3a).

Status: **reviewed independently (2026-12-25), the findings are worked in. PR 0, the forms that keep untouched millimetres, is on `main` (#339). PR 1 (helper, `wallDraft`) is on `main` (#344); no
screen uses it yet. The plan of PR 2 is in §6 and §6a, reviewed on 2026-12-25 with the findings worked in. PR 2a (numbers) is on `main` (#346). PR 2b (drawing) is on `main` (#354), behind the same flag; what was settled while building it is at the end of §6a. PR 3 (the editor) is planned in §7; E1 to E3 were decided on 2026-12-26 (§11): it comes as 3a (cards and labels) and 3b ("Ölçüler").** Confirmed by the lead: the split into 2a and 2b, refusing spikes instead of warning, and the import change in `Sheet.tsx` without any change of behaviour. The owner decided Q1, Q3 and Q7 on 2026-12-25; Q4 is open and only PR 4 waits for it (§11).

## 1. Goal and acceptance (from ClickUp)

Precision is the first thing a professional looks at. Lengths are typed and shown in millimetres, a wall is drawn with a typed length and
angle, and the drawing catches ends, middles, right angles and intersections. `scene-schema` is frozen (additions only) and stays in metres;
rounding to the millimetre happens on input and on output.

- **A1:** a wall typed as 3850 mm is 3850.0 mm in the DXF, without a float remainder. (For walls that are not along the grid: D4.)
- **A2:** in Pro mode the screen shows mm.
- **A3:** while a wall is drawn, length and angle can be typed; there are snaps for end, middle, perpendicular and intersection, and ortho.
- **A4:** a stored room keeps its measurements when a form is opened and saved without touching a length. (PR 0 does this for the cm fields; the mm fields must keep it.)

## 2. What exists (checked in the code)

**There is a free drawing screen on the web.** "Oda düzenleyici" (`/rooms/new/configurator`, `RoomConfiguratorPage.tsx`) has the tabs "Dikdörtgen
(hızlı)" and "Serbest çizim". The second is a tap-the-corners drawing of a room outline. So v2-14 improves a screen; it does not add one.

| What the drawing has | What it lacks for this task |
| --- | --- |
| corners by tap, 10 cm grid, live length, closing on the first corner, undo of the last corner | typed length and angle while drawing, ortho, any snap but the grid and the first corner |
| the length of a wall can be changed after closing | it moves one corner only, so the next wall becomes slanted; and it removes the doors and windows placed by hand |
| doors and windows by tap on a wall of the plan | a way to add one with the keyboard |
| validation of crossing walls, a draft kept when the quota is full, AI draft | zoom and pan: the sheet is fixed at 12.0 × 9.6 m, although a wall may be 30 m |

**Where rooms and walls are made and changed today**

| Path | Shown | Taken from a person | v2-14 |
| --- | --- | --- | --- |
| Configurator, rectangle and drawing | cm texts as typed; wall lengths in m with 2 decimals, in the length field whole cm | cm, a decimal with a point works (`385.5`) | **changed** (PR 2) |
| Editor, "Ölçüler" (`DimensionsTab.tsx`): width, depth, each wall, ceiling | whole cm | cm, a decimal with a point works, but the field shows whole cm again after the save | **changed** (PR 3) |
| Editor, card of a door or window (`StyleSheets.tsx`) | whole cm | the same | **changed** (PR 3) |
| Editor, columns and interior walls (`StructuresTab.tsx`, `structures.ts`) | whole cm, whole degrees | the same | **changed** (PR 3) |
| Curtain rails (`RailCmField.tsx`) | cm with 1 decimal | the same | stays |
| Dragging areas, design walls and zones | – | whole cm | stays |
| Dragging a column or an interior wall in 3D | – | not rounded | stays |
| Raised floors, ceilings, design walls, wall zones, zones, stairs, kitchen, storage | whole cm, a slab thickness with 1 decimal | cm | stays (Q3) |
| Thickness of a room wall | whole cm | the API stores whole cm | stays |
| Template, scan, AI draft | – | the API's own values; the page rounds an AI rectangle and an AI ceiling height to cm | the page rounds them to mm (PR 2) |
| Phone app: its own configurator (metres) and the scan | – | as the API takes it | stays. The phone's editor is the web editor and follows §4. |

**Where lengths leave**

| Output | Now | v2-14 |
| --- | --- | --- |
| Labels on the drawing, the plan and in 3D (`FloorPlanSvg`, `FloorPlanView`, `MeasurementOverlay`) | m with 2 decimals or whole cm | the unit of §4 |
| DXF geometry | mm, at most 3 decimals (`dxfNumber`) | unchanged; exact already for whole millimetres |
| Dimension, door and window texts on DXF and PDF | whole cm | PR 4 (Q4) |
| Cost, area table | m² with 2 decimals, computed from the stored metres | unchanged, no unit in the calculation |

**What the API does.** `POST /rooms/rect`, `/rooms/polygon` and `PATCH /rooms/:id` accept finite numbers in metres: a rectangle of 1 to 30 m, 3 to 40 corners, a
ceiling of 2 to 6 m, openings of 0.3 to 6 m. The server **rounds every corner to the millimetre**, moves the outline so that its minimum corner is (0, 0),
and refuses crossing walls, walls under 1 mm and a room wider than 1000 m. Ceiling height, openings and columns are stored as sent. **No API
change and no migration are needed.**

When a changed outline has another minimum corner than the stored one, the whole room frame moves. Areas, columns and interior walls are moved along; the furniture of the designs is not, and a room whose designs hold floor or
ceiling zones is refused with 409. So an edit in the editor must never move that corner (D5b).

**What moved silently, until #339.** "Ölçüler" sent the whole outline and the ceiling height on every save, read back from its whole-cm fields. Seen with the real form, nothing typed, "save" pressed: a room of 3855 × 2998 mm with a ceiling of 2753 mm
went out as 3860 × 3000 / 2750 mm, and a free-form wall of 3855 mm became 3860 mm by walking through its field with Tab. The areas of the same form, columns, interior walls and the wall length on the drawing page did the
same. PR 0 (#339) fixed it for everyone, without a flag: a field nobody changed is not sent, or is sent as stored. "Changed" means that the text differs from the text that was shown. The mm fields build on that rule.

## 3. Decisions

| # | Decision | Why |
| --- | --- | --- |
| D1 | **Improve the existing drawing, do not add a second one.** The improved drawing lives in `apps/web/src/rooms/draw/` and takes the place of the old one on the same page. With the flag off `RoomConfiguratorPage.tsx` renders the old component, which stays where it is. | One place to draw a room; v2-9 and v2-10 build on it. |
| D2 | **One helper for lengths,** `packages/scene-engine/src/length.ts` (§5). Every path marked "changed" uses it. | Today each form has its own `cm` and `fromCm`. |
| D3 | **Rounding happens where a person enters a value and where a value is shown.** Never when a room is loaded, and never on a value that was not touched. | A4. |
| D4 | **Corners lie on whole millimetres,** as the server stores them. A wall along the grid is exact. For a slanted wall the corner is chosen among the millimetre points next to the exact end (at most 1 mm away) so that the length fits best. The price is the angle: on a wall of 100 mm it can be off by up to 0.6°, on one of 1 m by 0.06°. | Measured on 400,000 random walls of 0.1 to 10 m: the length is off by 0.14 mm in the middle case and by 0.5 mm at most (0.7 mm with plain rounding), so the label always shows the typed number. A wall at 45° cannot be exactly 3850.0 on this grid. Looking 1.5 mm around instead of 1 mm would not make the length better and would cost up to 0.9° at 100 mm. |
| D5 | **A changed wall length keeps right angles.** The next wall moves along with the corner when the wall after it is parallel to the changed one; otherwise only the corner moves, as today. **Parallel** has a tolerance by distance, because corners are rounded: the directions may differ by at most 2 mm over the length of the shorter of the two walls. Both ends of the next wall move by the same whole-millimetre vector, so a room at 30° keeps its right angles too. **Changed by E1 (2026-12-26, built in PR 3b, editor and drawing):** where the wall after is not parallel, every wall keeps its direction and the next wall meets it on its own line; only the corner moves as a second choice (also when another wall would change by more than twice the typed change), as long as no wall turns by more than 5°; otherwise the length is refused (§7, counted on 906 changes). | Typing 3850 into a rectangular room must give a rectangular room. |
| D5a | **A length that turns a wall around, or leaves a wall it moves under 100 mm, is refused,** also when no walls cross. Refused is every fault the server's check would find and that was not there before: crossing walls, a room without a floor area. A fault that is already there does not block the change that removes it. A next wall that goes **straight on** (the corner at most 2 mm beside the line through both) would run back over a longer wall: that is a turned wall too, also in a turned room. (PR 2) So is a **spike**: a change that leaves less than 5° between two neighbouring walls where there was more. **Every corner whose angle changes is checked,** not only the one at the end of the wall: in a triangle it can be the far one. The first reason that applies is given, in this order: `REVERSES`, `TOO_SHORT`, the faults of the server's check, `SPIKE`. **PR 3b adds three,** for a wall after the next one that is not parallel: `NO_MEETING` (the next wall and the one after it do not meet) before all of these, `NEIGHBOUR` (a wall nobody touched would change by more than twice the typed change) and `TURNS` (the next wall would turn by more than 5°) after them. §7 has the order when two ways were tried, and the texts. | A check for crossings alone misses it: in an L-shaped room whose first wall goes from 4 m to 1.5 m, the inner wall reverses and nothing crosses. A next wall that is slanted by more than the 2 mm can end in a spike the same way: (0, 0) (2, 0) (3, 0.01) (3, 3) (0, 3) with the first wall set to 4 m has 0.6° at (4, 0), and the server takes it. No room has such a corner. |
| D5b | **What stays in place is an option of `setWallLength`.** `keep: 'minCorner'` (editor): the outline comes back with the same minimum corner, as `resizeRectangleKeepingVertices` does, so a wall that runs left or up grows the room to the right or down. `keep: 'walls'` (drawing): the walls that were not changed stay where they are on the sheet, and the outline may grow to the left or up. | In the editor furniture stands in the room's frame: with another minimum corner the server would shift that frame, or refuse the save (§2). On the sheet there is no furniture, but a plan drawing will lie below, and the walls already traced must not slide off it. |
| D5c | **Doors and windows are carried along, never deleted,** on the drawing page as in the editor (`resizeOpenings`). One that runs off a shorter wall is moved back onto it. One that is wider than its wall, or now overlaps another, stays in the list with the editor's message, and saving is off until it is changed, moved or removed. | Today the drawing page keeps only fitting openings of an AI draft and drops the others without a word. |
| D6 | **Angles as in AutoCAD:** 0° to the right, counter-clockwise, 90° up. Stored z points down, so `dir = (cos a, −sin a)`. | DXF Y is −z, so the number is the same there, unless the plan is turned to its main walls. |
| D7 | **mm fields take whole numbers.** "3.850" and "3,850" are refused with a hint, not guessed: in Turkish the point separates thousands. cm fields take one decimal, with a point or a comma. A unit may be written behind the number: `385 cm`, `3,85 m`. | A silent factor of 1000 is the worst error here. |
| D8 | **Fields are text fields with a numeric keypad,** not `type="number"`. | A number field gives an empty value for a comma in some browsers. |
| D8a | **A length is applied once, on Enter or when the field is left,** never per keystroke. | In a room that is not along the grid each change rounds a corner. Walking a wall through 3, 38, 385, 3850 would round it four times, and shrinking and growing it again loses a little of the right angle. |
| D9 | **No product limit changes:** a wall of 100 mm to 30 m, 40 corners. | Out of scope. |
| D10 | **Flag `VITE_MM_INPUT`,** a web build flag, empty by default (§8). | Repo flag rule. |

## 4. Pro mode and the unit

The code has no "Pro mode" switch. It has the entitlement `me.data.entitlements.proTools` (on for the end-user plans Pro and Studio), which already opens projects, samples and off-platform
products. v2-14 uses it:

- With the flag on and `proTools`, lengths are in **mm**. A switch "mm | cm" on the page "Oda düzenleyici" (under the mode tabs, in both modes at the same place) and in the tab "Ölçüler" changes it. Without `proTools` the unit is cm and there is
  no switch (Q1).
- The choice is kept in the browser, with the account in its key (`renoda.lengthUnit.v1.<user id>`), so that two people at one computer keep their own. (The switches of the plan measurements, `keyif.editor.measurements`, have one key for the whole browser; they are not the
  pattern here.) Blocked storage: it holds until the page is reloaded. The account has no field for it, and a new one would need a migration.
- While `/me` loads, the remembered choice counts, otherwise cm. If `/me` fails, an earlier answer goes on counting; cm only when there is none. A form keeps metres and shows text, so a change of the unit re-writes the texts and never the values.
- **A field that is being edited, or whose text is refused, keeps its text, its unit and the unit in its label** until it is left with a good value. This also holds when the switch is pressed or the plan ends in the meantime: the number in the field never changes its meaning.
- A downgraded account sees cm again. Its rooms do not change.
- The unit is only a display. The document, the API and the share page do not know it.

## 5. The helper and existing rooms

`packages/scene-engine/src/length.ts`, pure, without dependencies:

| Function | Contract |
| --- | --- |
| `mmOf(metres)` | whole millimetres, as an integer |
| `roundToMm(metres)` | `mmOf / 1000`: always the same number for the same millimetre, so 3850 mm is stored as `3.85`, never as `3.8499999999999996` |
| `parseLength(text, unit)` | `{ ok: true, metres }` on the mm grid, or `{ ok: false, reason }`: `EMPTY`, `NOT_A_NUMBER`, `SEPARATOR_IN_MM`, `TOO_PRECISE`, `TOO_LARGE` (over 1000 m, the width the API allows a room; narrower limits belong to the form). cm take one decimal and m three; more digits (`385.55` in cm, `3,8505 m`) are `TOO_PRECISE`: refused, not rounded. Behind a written `m` or `cm` the separator is always the decimal one, whatever the unit of the field. `385,` is 385, half typed. No signs, exponents or hex |
| `formatLength(metres, unit, locale)` | `3850` or `385,5`; the unit is added by the label |

`apps/web/src/components/ui/LengthField.tsx` wraps it: stored metres in, metres out.

- **Changed means: the text differs from the text the field showed,** as in the door and window card. There is no tolerance in millimetres: with one, a typed value close to the stored one would be dropped, and a stored 3855.4 would be
  replaced after all.
- **`onDraft(metres | null, reason)` runs on every keystroke** and changes no geometry (D8a). The impact preview, the error lines and the save button of "Ölçüler" work on the text being typed, as they do today.
- **`onCommit(metres)` runs on Enter and when the field is left,** only after a change. Escape restores the shown text.
- **Enter commits first and submits after that,** in the same key press, and the save reads the live values (a ref, not the state of the last render). A form can therefore never save the number before last. The wall fields of a free-form room and
  the bar of the drawing take Enter for themselves and do not submit. "Oda düzenleyici" has no form at all: there Enter only commits, and saving is the button.

**Existing rooms.** Corners are on whole millimetres, but a slanted wall has an irrational length, and scanned openings, columns and ceilings can carry a remainder.

- Loading, renaming, or saving another field changes none of them. The save leaves them out, or sends the stored numbers, never the shown ones.
- A field shows the rounded value. Typing a value replaces that measurement alone, on the mm grid.
- Nothing is "cleaned up" in the background, and there is no data migration.
- `scene-schema` stays as it is: no new field, no stricter check. Old documents with any decimals stay valid.

## 6. The drawing screen (PR 2)

**Engine,** `packages/scene-engine/src/wallDraft.ts`, pure, metres in and out, every corner on a whole millimetre:

- `cornerFrom(start, length, angle)` (D4). The angle is in **degrees**, counted as in D6. Null when a number is not finite, or too large for whole millimetres.
- `headingTo(from, pointer, { ortho, angle })`: the angle in degrees for a wall whose length was typed. A typed angle wins over ortho. Null when the pointer gives no direction.
- `setWallLength(outline, wall, length, { keep })` (D5, D5a) gives `{ ok: true, outline }` or `{ ok: false, reason, wallIndex }`. `REVERSES` and `TOO_SHORT` name the wall; `CROSSES` gives both walls, `wallIndex` and `otherWallIndex`. `TOO_LONG` (over 1000 m), `NO_AREA` and `INVALID` (the wall has no direction, or a corner is not a usable number) name the wall that was asked for. `keep` says what
  stays in place (D5b); it has no default, so each caller has to choose.
- `resolvePoint(outline, pointer, options)` gives the next corner of an open outline, or null when the pointer, a corner or the angle is not a finite number.

| Option | Meaning |
| --- | --- |
| `ortho` | only 0, 90, 180 or 270 degrees. The caller has already turned it around while Shift is held |
| `angle` | a typed angle in degrees, or nothing; it wins over `ortho` |
| `snap` | `false` leaves only the millimetre grid; `ortho` and `angle` go on |
| `radius` | **metres**: the 12 or 24 px of the caller at the present zoom |
| `near(point, radius)` | optional; returns `{ points: { at, kind: 'end' or 'middle' }[], lines: [a, b][] }`. The lines are segments and are not caught past their ends. At most the **32 nearest lines** within the radius are crossed with each other and with the guides; the nearest line itself is caught whatever their number |

| Result | Meaning |
| --- | --- |
| `point` | on the nearest whole millimetre; with a direction and no catch, by D4 |
| `snap` | `end`, `middle`, `perpendicular`, `intersection`, `line` (a line of `near`), `grid` or `none` |
| `guides` | the lines to draw, each `{ kind, through, dir }`: none for a point or the grid, one for a line or for a direction that meets a line, two where two guides cross. The kind `wall` is the extension of an earlier wall |
| `closes` | the first corner was caught, from the third corner on |

With a direction (`ortho`, `angle`) the distance is measured from the place of the pointer on that direction, never behind its start, and the free length moves in steps of 10 cm. A point of `near` up to 1 mm beside the direction is caught on the direction. The first corner under the pointer itself beats ortho, but not a typed angle. Nothing on an earlier wall is caught except the first corner.
The caller still checks the wall: length, crossings, 40 corners.

Extra snap points and lines come in through `options.near(point, radius)`, a function that gives only what lies near the pointer (or near its place on the direction) and is asked once. A plan drawing under the sheet can have tens of thousands of lines, so `resolvePoint` never takes the full list; who has many brings
an index. The screen passes none now.

**Not `snapPoint` of `areaEdit.ts`.** It serves areas inside a finished room: it catches points *on* walls, puts everything else on a 5 cm grid, its callers round to whole centimetres, and it knows no guides, no crossings and no name of the guide that won. A
drawing needs the opposite of the first three. Shared are `nearestOnSegment` and the 12 px radius, which `areaEdit.ts` exports for it; its behaviour does not change.

**Direction and length**

- The bar under the drawing has the fields "Uzunluk" and "Açı", the buttons "Ekle" and "Kapat", and the switches "Dik açı" (ortho) and "Yakala" (snap).
- Typing a digit while the drawing has the focus goes to "Uzunluk". Tab goes to "Açı". Enter places the corner.
- With only a length typed, the wall takes the direction of the pointer: of the guide it is caught on when that guide goes through the last corner (so 90° to a slanted wall is exact), otherwise from the last corner to the caught point. With only an angle, the pointer gives the length. With both, the pointer does not matter.
- **Ortho** allows 0, 90, 180 and 270 degrees. It is on at the start, F8 or its switch turns it off, and Shift reverses it while held. A typed angle wins over ortho.

**Snaps.** An outline may not touch itself, so a corner on an earlier wall is not allowed except on the first corner. End, middle, perpendicular and intersection therefore
work as **guides**: the pointer catches the line through them, and the drawing shows the guide and its name. **Said openly: catching a point on a real wall, as a professional knows it from AutoCAD, does not come with this task.** It needs walls that may end on other
walls, and those are the interior walls of Q7.

Guides run in the directions of the outline: horizontal and vertical, and, when the first wall is slanted, also along the first wall and at 90° to it. A room drawn at 30° thus gets the same help as a straight one.

| Snap | Guide |
| --- | --- |
| Uç (end) | the first corner itself (this closes the room); the guides through every other corner |
| Orta (middle) | the guides through the middle of an earlier wall |
| Dik (perpendicular) | the direction at 90° to the previous wall, also when that wall is slanted; **the line through the first corner at 90° to the first wall** |
| Kesişim (intersection) | where two guides cross, or where the current direction crosses a guide or an earlier wall's extension |

- A point beats a line, and a line beats the grid. Within a kind the nearest wins; ties go in the order of the table. The radius is 12 px with a mouse and 24 px with a finger, at every zoom. The caught point is rounded to the nearest whole millimetre.
- The 10 cm grid stays for the free pointer. "Yakala" off, or Alt held, leaves only the mm grid.
- For the last corner of a rectangle the crossing of the line at 90° through the first corner and the current direction is caught, so a room typed with three lengths closes at right angles, slanted or not.

**View.** The drawing gets zoom (wheel, two fingers, buttons +, −, "Sığdır") and pan (two fingers, middle button, Space with drag). It opens as today at 12 × 9.6 m. A typed corner outside the
view moves the view. After closing, the plan beside the opening cards stays the existing `FloorPlanSvg`.

**Keyboard only:** Tab to the drawing, Enter places the first corner in the middle, an arrow key chooses the direction, digits and Enter add a wall, Backspace removes the last corner, "Kapat" closes. Arrow keys do not scroll
the page while the drawing has the focus; Escape clears the typed text first and then leaves the drawing. Each new wall, each refusal and the closing are said in a polite live region ("2. duvar, 3850 mm, 90 derece").

**Walls by keyboard, after closing:** today a wall length is reached by a tap on its number and a door by a tap on a wall only. `WallTools` (§6a) has a wall list, the length of the chosen wall and "Bu duvara ekle", which adds what is chosen under "Kapı" and "Pencere". A tap on a number in the plan chooses the wall there.
Adding uses the rule of `findFreeOffsetOnWall`: the middle of the wall; if that is taken, the first free gap counted from the wall's start; else the present message that the wall is full.

**390 px.** The drawing has 15 controls (the unit switch stands above the form, because the rectangle needs it too). The bar has two rows, and "Araçlar" opens a second level of two more rows above it. A finger has no hover, so a typed length has no direction until an arrow is pressed: **while a length is being typed, the arrows are in the bar.** "Being typed" means
that "Uzunluk" has the focus or holds text.

| Place | No length being typed | A length being typed |
| --- | --- | --- |
| Bar, row 1 | "Uzunluk", "Açı", "Ekle" | the same |
| Bar, row 2 | "Geri al", "Dik açı", "Kapat", "Araçlar" | ←, ↑, ↓, →, "Dik açı", "Araçlar" (icons with a name for screen readers) |
| Second level, row 1 | "Yakala", +, −, "Sığdır" | "Yakala", +, −, "Sığdır", "Geri al", "Kapat" |
| Second level, row 2 | "Temizle" | the same |

- All are 44 px high and at least 44 px wide. Six in a row with gaps of 8 px take 304 px; the bar offers 334.
- The second level uses icons too, as the bar does, each with a name for screen readers.
- An arrow gives the direction and stays pressed; "Ekle" places the wall. Without an arrow, an angle or a hovering pointer "Ekle" is off, and its hint says that a direction is missing. A press on an arrow leaves the focus in the field, so the on-screen keyboard stays open.
- "Temizle" removes the whole outline, as today. It stands at the end of the second level, away from "Geri al".
- **The second level** opens and closes with "Araçlar". It closes by itself in one case: when the on-screen keyboard opens. "Araçlar" then closes the keyboard and opens the level; the typed text stays.
- **One bar at a time.** The page has a sticky save bar above the bottom navigation (`RoomConfiguratorPage.tsx`, end of the page). While the outline is open the drawing bar stands in that place and the save bar is not shown: an open outline cannot be saved. "Kapat" brings the save bar back and removes the drawing
  bar. "Geri al" (it opens the outline again) and "Temizle" then stand under the plan, as today. With the on-screen keyboard open the drawing bar sits on its upper edge (`visualViewport`).
- One finger places a corner, two fingers move the view (the gestures in detail: end of §6a).
- From 768 px on all controls stand in one bar of two rows under the drawing, nothing changes place while typing, and the save bar stays as it is.

**States**

| State | Text or behaviour |
| --- | --- |
| No corner | "Köşe eklemek için alana dokun ya da uzunluk yaz." |
| Separator in a mm field | "Milimetreyi ayraçsız yaz: 3850." |
| More digits than a millimetre needs (`385,55` in cm) | refused with a sentence of its own, not rounded |
| Length out of range | "Duvar 100 ile 30000 mm arasında olmalı." (in cm: 10 and 3000). Without a thousands separator, because the field refuses one |
| 40 corners | "Bir oda en çok 40 köşe alabilir. Çizimi kapat." |
| A new length turns a wall around or leaves one under 100 mm (D5a) | the length is refused and the outline stays: with the wall named and what to do next (texts in §6a) |
| A changed length leaves a door or window wider than its wall, or on top of another (D5c) | the length is applied, the opening stays, a message names the openings; saving is off until it is put right (§6a, "Doors and windows") |
| Crossing walls | both walls red and a sentence under the drawing; saving is refused, as today |
| The pointer is no place (`resolvePoint` gives null: the sheet has no size yet, or the pointer is outside every number) | no live wall, no guide, a tap does nothing; the last answer is not kept. Without an error: it lasts a moment |
| `cornerFrom` gives null | cannot come from a field, whose range is checked before; if it does, the wall is refused like a length out of range and the text stays |
| A new corner on an existing corner | refused (text in §6a). Only the first corner is taken, from the third corner on, and closes the room. So **no doubled corner enters the drawing**; an old kept draft that is still open loses doubled neighbours when it is loaded, with the flag on only (a closed one is shown as it is, with the walls in red) |
| A wall under 100 mm or over 30 m by pointer | refused with a sentence about the wall, not about a typed value; the live wall is red before the tap |
| A corner nearer than 100 mm to the first one that does not close the room | refused: the last wall could never be drawn. The sentence names the way out, "Kapat", which closes the room from the corner before; when that is not possible, another place |
| A new wall, a closing wall or a new length would leave a spike (D5a) | refused, with both walls named. A room that already has one can be opened and saved |
| Closing with fewer than 3 corners | "Kapat" is off, its hint says why |
| Closing leaves a slanted last wall | allowed; the last wall shows its length and angle before it is placed |
| Quota full, save failed, AI draft running | as today. The kept draft stays readable for the old page: its fields stay cm texts, and a decimal in them is written with a **point** (`385.5`), whatever the language: the old page and the loader read them with `Number` |

**Doors and windows** keep their cards. Their fields become `LengthField`s. When a wall length is really changed, they are carried along (D5c); an untouched field changes nothing (PR 0). `remapWallSpans` measures every place from the minimum corner of the room. That is right for `keep: 'minCorner'`; on the sheet
that corner can move, and a door on a wall nobody touched would slide by the added length. So `remapWallSpans` (PR 1) and `resizeOpenings` (PR 2) get the same choice as an option, `{ anchor: 'minCorner' }` (as today, the default) or `'sheet'` (the coordinates as they are).
"Geri al" on a closed outline opens it again and removes the doors and windows, as today: their wall may no longer exist.

**Fixed in PR 2 (2a):** `remapWallSpans` treats a wall as turned when its direction changes by more than about 1.4 mrad. In a room that is not along the grid, rounding alone can turn a wall of 0.6 to 1 m by more, and a door on it then keeps its distance from the wall's
start instead of its place. This is so on `main` today and older than this task. The new limit is by distance: a wall counts as turned when its direction changes by more than 1.4 mrad **and** by more than 3 mm over the shorter of its two lengths: the distance between the two unit vectors times that length. (The cross product would do for small angles, but it is 0 for a wall that was reversed.) Measured on 36 million walls of turned rectangles after one change of length: rounding alone turned a wall by up to 2.4 mm in this measure, so the 2 mm of D5 would not be enough here. So nothing that is carried along today is left behind, and today's callers, which change only rectangles along the grid, get the same numbers; no flag is needed.

**Where the underlay goes** (v2-10, v2-9). The drawing is one SVG group in metres with one view transform. Its layers, from the bottom: paper, **underlay**, grid, guides, walls, corners. An underlay is a child of that group, so it moves
and zooms with the walls, and its points and lines go into `resolvePoint` as extra snaps. The server moves a saved room to (0, 0), so an underlay that outlives the drawing needs the same shift: **the drawing therefore gives back, with the
outline, where its minimum corner lies on the sheet**. The outline of the page keeps its sheet coordinates until it is saved, so that place is the minimum corner of the outline itself and needs no field of its own. Nothing else of this is built here.

## 6a. Component and state plan of PR 2

What is not marked **2b** belongs to 2a.

### Files

| File | New or changed | What it does |
| --- | --- | --- |
| `scene-engine/src/wallDraft.ts` | changed | `setWallLength` refuses a new spike (`SPIKE`, with both walls); `sharpCorners(outline, { closed })` gives the corners under 5°, for this and for the drawing. **Two tests on `main` change:** the triangle (0, 0) (10, 0) (5, 1) with a first wall of 1 m (2.73° afterwards) and the turned triangle 4 × 3 m with one of 100 mm (1.91°) are `SPIKE` from now on. That a neighbour may turn by more than a right angle, and that 100 mm is allowed on a slanted wall, is then tested on outlines without a spike |
| `scene-engine/src/wallSpans.ts`, `web/src/editor/resizeOpenings.ts` | changed | the limit by distance; `resizeOpenings` passes `anchor` on, and its check "does every opening fit, does none overlap" becomes a function of its own, `openingFaults(openings, walls)`, which it goes on using |
| `web/src/lib/lengthUnit.ts` | new | `mmInputEnabled()` (the only place that reads `VITE_MM_INPUT`) and `useLengthUnit()`: `{ unit, setUnit, canSwitch }` of §4, for this page and for PR 3 |
| `web/src/components/ui/LengthField.tsx` | new | the shared `Field` (label, 48 px input, error or hint below) with the rules of §5. Unit in the label, `inputMode="decimal"`, or `"numeric"` for mm |
| `web/src/components/ui/LengthUnitSwitch.tsx` | new | two `Chip`s in a group named "Uzunluk birimi" |
| `web/src/rooms/draw/WallTools.tsx` | new | after closing: the wall list, its length, "Bu duvara ekle", one below the other: half a column is too narrow for "1. duvar, 3857 mm" |
| `web/src/rooms/draw/limits.ts` | new | the limits of D9 in metres, in one place |
| `web/src/rooms/draw/usePress.ts` | new | for "Kaydet" and "Bu duvara ekle": the press keeps the focus in the field, so nothing moves under the pointer; the click leaves the field, then acts |
| `web/src/rooms/draw/drawState.ts` | **2b**, new | pure rules (`place`, `closeOutline`, `crossingWalls`) and a reducer for what is typed and switched: length, angle, direction, ortho, snap, the refusal to show. Every rule of §6 that is not geometry is here, so it is tested without a browser |
| `web/src/rooms/draw/drawView.ts` | **2b**, new | the view: pixels to metres (null without a size), zoom around a point, pan, fit, "bring this corner into view" |
| `web/src/rooms/draw/WallDrawing.tsx` | **2b**, new | the SVG group in metres with its layers, pointer, wheel, two fingers, keys |
| `web/src/rooms/draw/DrawBar.tsx` | **2b**, new | the bar and its second level |
| `web/src/rooms/draw/useWallDrawing.tsx` | **2b**, new | what sheet, bar and page share: the reducer, the sentence of each refusal and of each step |
| `web/src/rooms/draw/useSay.tsx` | **2b**, new | the one polite live region of the page, for 2a's fields too |
| `web/src/rooms/useNewRoomDesign.tsx` | **2b**, changed | "Kaydet" stays locked until the editor has taken the place of the page |
| `web/src/lib/useKeyboardInset.ts` | **2b**, new | moved unchanged out of `editor/sheets/Sheet.tsx`, which imports it from there |
| `web/src/pages/RoomConfiguratorPage.tsx` | changed | with the flag: `LengthField`s, the switch, `WallTools`; in 2b `WallDrawing` and `DrawBar` in the place of `FreeformGrid`. State, save, kept draft and AI draft stay here. An AI draft fills width, depth and ceiling in whole millimetres instead of whole centimetres |
| `web/src/rooms/FloorPlanSvg.tsx` | changed | two optional props, without them as today: `lengthUnit` for the labels, and `markedWalls` (index and `chosen` or `refused`). `highlightEdges` keeps its meaning: a wall with a fault |
| `web/src/rooms/roomDraft.ts` | **2b**, changed | an open draft loses doubled neighbours when it is loaded. The page asks for it with the flag on only, because `readRoomDraft` serves both worlds |

`Alert`, `Button`, `Chip`, `Select`, `Card`, `SectionLabel`, `PageHeader`, `SaveErrorAlert` and the zoom behaviour of `HomePlanSvg` are used as they are. No new colour, radius or shadow; the live wall stays emerald and dashed, a refused one `danger-600`, guides thin emerald lines with their name.

**With the flag off nothing below changes:** `FreeformGrid`, `snapToGrid`, the number fields and `applyEdgeLength` stay in the page file, untouched, and are chosen by the flag. They are deleted together with the flag, later. With the flag off an AI draft still fills whole centimetres, a kept draft is read as it is, a resize drops the openings it drops today, and the save check is today's. The one exception without a flag is the limit in `wallSpans.ts`, which this page and today's editor cannot reach.

### State

- **The page keeps what it keeps today:** `widthCm`, `depthCm` and `ceilingCm` as cm texts with a point (`385.5`), `points`, `closed` and the openings in metres. So the kept draft and the request have the same form in both worlds. `LengthField` gives metres; the page writes them back as such a text, `String(mmOf(metres) / 10)`.
- **Back to metres only through the helper.** `Number(widthCm) / 100` brings a float remainder back: of the whole millimetres from 1000 to 30,000 it misses 7430 (`385.7` gives 3.8569999999999998). With the flag on width, depth and ceiling are `roundToMm(Number(text) / 100)`, in the plan, in the check and in the request.
- **A refused text never becomes a number.** The field shows its error; the page keeps the **last good value** and notes the field as refused. "Kaydet" then sends nothing, shows the error and moves the focus to the first refused field on the screen. The field then stands clear of the pinned plan and the save bar (scroll margins).
- **Only fields on the screen count.** A field that goes (other mode, removed door, other wall chosen, "Baştan başla") takes its note with it; when it comes back it shows the last good value. **Filling the form** (AI draft, start over, kept draft) resets every field, its text and its note, also when the new value equals the last good one: the page counts the fillings and passes the count to the fields.
- **A refused text is an edit** for the question of the AI card "your changes will be replaced": the page compares the stored values as today, and asks as well when a field is refused.
- **A kept door or window width outside 30 to 600 cm** is shown with its error in the same way.
- **A kept draft of the old page** can hold `""`, `"38"`, `"1e2"` or `"385.55"`. The last good value is what `parseLength(text, 'cm')` accepts within the limits of the field. If it accepts nothing, **there is no last good value**: the field shows the text as it was, with " cm" behind it if it is not empty and the page shows mm (so it is not read as another unit), and its error; saving is blocked; the plan uses its present stand-in of 1 m, or 2.7 m for the ceiling; and the draft keeps the old text until a good value is typed. Otherwise the draft always holds the last good value, never a refused text.
- **When an error shows on this page:** on Enter or when the field is left, not while typing ("Ölçüler" goes on showing it while typing, §5). An error that is already there goes as soon as the text is good.
- **The plan follows on Enter or on leaving,** not on each key, for all fields of this page (D8a). A press on "Kaydet" or "Bu duvara ekle" leaves the field first, so the typed length counts and the press is not lost, even if the page moves by a line. While a save or an AI request runs, "Kaydet" does nothing.
- **Drawing (2b):** `open` (0 to 40 corners) → "Kapat" or a tap on the first corner → `closed`. "Geri al" on a closed outline → `open`, without doors and windows, as today. The outline is turned counter-clockwise when it is closed, as today, so the numbers of the walls can change there and nowhere else.
- **A corner is placed in one step (2b)** from pointer, fields or keys: typed text → point or null → existing corner → too short or too long → beside the first corner → spike → 40 corners → add. The first rule that fails gives the sentence; the outline and the typed text stay.
- **A new length on a closed outline:** `setWallLength(…, { keep: 'walls' })`, then `resizeOpenings(…, { anchor: 'sheet' })`. Refused: sentence at the field, the wall it is about marked in the plan, nothing moves.

**Doors and windows**

- **A changed width or depth of the rectangle carries them along too,** with `resizeOpenings` from the last good rectangle to the new one. A window on the 3rd wall (it runs to the left) stays where it is in the room; today it slides with the corner.
- **One check decides about saving:** `openingFaults` on the walls and openings **as they are now**. It does not matter how a fault came about: a length, a typed width or place, another wall in the card, an AI draft, a kept draft. The message goes when the fault is gone.
- The message names the openings by number, as on the cards and in the plan, and stands above the save button; the card of each has a red frame. A door that was moved back onto a shorter wall is told in a sentence that does not block.

### Layout

**1440 px** (the page is 896 px wide as today, the left column about 557 px, 533 px inside its frame)

| Left, stays in view | Right |
| --- | --- |
| Drawing 533 × 426 px (2b; in 2a today's grid at this size) | "Oda adı" |
| Bar (2b), row 1: "Uzunluk", "Açı", "Ekle", "Kapat" | "Tavan yüksekliği" |
| Bar (2b), row 2: "Dik açı", "Yakala", −, +, "Sığdır", "Geri al", "Temizle" | after closing: `WallTools`, then the cards of doors and windows |
| one line for the hint, the refusal or the name of the guide; it always takes its height, so nothing jumps | |

Above both: the mode tabs on the left, the unit switch on the right of the same row.

**390 px** (358 px of page, 334 px inside a frame): mode tabs; the unit switch on a row of its own, only with Pro; the drawing 334 × 267 px; its line of text; name and ceiling below; in 2b the bar of §6 stuck above the bottom navigation in the place of the save bar. After closing: the plan pinned on top as today, `WallTools` and cards below, the save bar back.
Until the room is closed name and ceiling can be scrolled past; they are not needed for drawing.

**Which wall is meant.** The wall chosen in the list is marked in the plan by a thick emerald line, the wall of a refusal by a dashed red one, until the next change. The list says "3. duvar, 3850 mm".

**Labels in the plan:** wall lengths, always with the unit, because not everybody has the switch: `385 cm` or `385,5 cm`, and `3850 mm`. A decimal comma in Turkish, a point in English. The live length of the drawing (2b) is the same. The area stays in m² with one decimal. With the flag off: `3.85 m`, as today.

**44 px.** `Chip` and the small `Button` are 36 px high, the bin on a door card 32 px. With the flag on a class of this page makes them at least 44 × 44 px: the mode tabs, the unit switch, "Kapı" and "Pencere", "Geri al", "Temizle", "Pencere ekle" / "Pencereyi kaldır", the bins, "Bu duvara ekle", "Baştan başla". The shared components do not change, nor does the page with the flag off; the AI card is a component of its own and stays.

### Keyboard

**2a:** back, AI card, mode tabs, unit switch, today's grid (not reachable by keyboard, as today), then as after closing below. The rest of this section is **2b**, except the wall list.

Order of Tab: back, AI card, mode tabs, unit switch, **drawing, "Uzunluk", "Açı", "Ekle", "Kapat", "Dik açı", "Yakala", −, +, "Sığdır", "Geri al", "Temizle"**, name, ceiling, save. After closing: door or window, "Geri al", "Temizle", name, ceiling, wall list, length, "Bu duvara ekle", cards, save. Off buttons are `aria-disabled` and stay in the order, so their hint can be read. On a phone the order is the one seen.

| Key, with the focus in the drawing | Effect |
| --- | --- |
| Enter | first corner in the middle of the view; then the wall from the typed values, or from the caught point under the pointer |
| ← ↑ ↓ → | direction of the next wall; clears a typed angle |
| 0–9 | into "Uzunluk", with the focus |
| Backspace | removes the last corner |
| F8, Shift held, Alt held | ortho off or on; ortho reversed; without snaps |
| +, −, 0 with Ctrl or Cmd | not taken: the browser's own zoom |
| Escape | clears the typed text, then leaves the drawing for "Uzunluk" |

In "Uzunluk" and "Açı" Enter places the wall and the focus stays, so the next length can be typed at once; ↑ and ↓ give a direction there too, ← and → move the cursor in the text. After closing the focus goes to the wall list. The sentences are said by one polite live region, the refusals of the length fields of 2a included.

### Texts

Keys under `rooms.draw`, `rooms.wallTools` and `lengthField`; `{{unit}}` is "mm" or "cm". Existing keys are used where they fit ("Yakınlaştır", "Uzaklaştır", `editor.resizeOpenings.moved`, `rooms.openings.wallFull`). No em dash, no unit inside a number.

**Every refusal ends with what to do.** The sentence of the reason and the one of the way out are two keys, shown one after the other: "Başka bir uzunluk yaz ya da önce komşu duvarı değiştir." for a length, "Köşeyi başka bir yere koy." for a corner (2b).

| Use | tr | en |
| --- | --- | --- |
| Unit switch | Uzunluk birimi | Length unit |
| Fields | Genişlik ({{unit}}) · Derinlik ({{unit}}) · Tavan yüksekliği ({{unit}}) · Uzunluk ({{unit}}) | Width ({{unit}}) · Depth ({{unit}}) · Ceiling height ({{unit}}) · Length ({{unit}}) |
| Door card | Açıklık genişliği ({{unit}}) · Duvar başlangıcından uzaklık ({{unit}}) | Opening width ({{unit}}) · Distance from wall start ({{unit}}) |
| `EMPTY` | Bir uzunluk yaz. | Type a length. |
| `NOT_A_NUMBER` | Yalnız sayı yaz, örneğin {{example}}. | Type a number only, for example {{example}}. |
| `SEPARATOR_IN_MM` | Milimetreyi ayraçsız yaz: 3850. | Type millimetres without a separator: 3850. |
| `TOO_PRECISE` | En küçük ölçü 1 mm. Daha az basamak yaz. | The smallest step is 1 mm. Type fewer digits. |
| Out of range, `TOO_LARGE`, `TOO_LONG`, the changed wall `TOO_SHORT` | {{min}} ile {{max}} {{unit}} arasında bir değer yaz. | Type a value between {{min}} and {{max}} {{unit}}. |
| `REVERSES` | Bu uzunluk {{wall}}. duvarı ters çevirir. | This length would turn wall {{wall}} around. |
| `TOO_SHORT`, another wall | Bu uzunlukla {{wall}}. duvar {{min}} {{unit}} altında kalır. | With this length wall {{wall}} would be under {{min}} {{unit}}. |
| `CROSSES` | Bu uzunlukla {{a}}. ve {{b}}. duvar kesişir. | With this length walls {{a}} and {{b}} would cross. |
| `SPIKE` | {{a}}. ve {{b}}. duvar neredeyse üst üste gelir. | Walls {{a}} and {{b}} would almost lie on top of each other. |
| `NO_AREA`, `INVALID` | Bu uzunlukla geçerli bir oda oluşmaz. | This length does not give a valid room. |
| Way out, length | Başka bir uzunluk yaz ya da önce komşu duvarı değiştir. | Type another length, or change the neighbouring wall first. |
| Openings that do not fit | Duvara sığmıyor: {{list}}. Daralt, taşı ya da kaldır. | Does not fit the wall: {{list}}. Make it narrower, move it or remove it. |
| Openings that overlap | Üst üste geliyor: {{list}}. Birini taşı ya da daralt. | Overlapping: {{list}}. Move one or make it narrower. |
| Wall tools | Duvar · {{wall}}. duvar, {{length}} {{unit}} · Bu duvara ekle | Wall · Wall {{wall}}, {{length}} {{unit}} · Add to this wall |
| 20 openings | Bir odada en çok 20 kapı ve pencere olabilir. Önce birini kaldır. | A room can have 20 doors and windows at most. Remove one first. |
| Crossing walls | Kırmızı duvarlar kesişiyor. Kaydetmeden önce düzelt. | The red walls cross. Fix this before saving. |

Only **2b**:

| Use | tr | en |
| --- | --- | --- |
| Angle | Açı (°) · 0 ile 360 arasında bir açı yaz. | Angle (°) · Type an angle between 0 and 360. |
| Buttons | Ekle · Kapat · Geri al · Temizle · Sığdır · Araçlar | Add · Close room · Undo · Clear · Fit · Tools |
| Switches | Dik açı · Yakala | Right angles · Snap |
| Directions | Sağa · Yukarı · Sola · Aşağı | Right · Up · Left · Down |
| Guides | Uç · Orta · Dik · Kesişim | End · Middle · Perpendicular · Intersection |
| Empty | Köşe eklemek için alana dokun ya da uzunluk yaz. | Tap the area to add a corner, or type a length. |
| Direction missing | Önce bir yön seç: ok tuşu, açı ya da işaretçi. | Choose a direction first: an arrow, an angle or the pointer. |
| Doubled corner | Burada zaten bir köşe var. | There is already a corner here. |
| Beside the first corner | Bu köşe ilk köşeye çok yakın. Odayı kapatmak için Kapat'a bas. | This corner is too close to the first one. To close the room, press Close room. |
| Too short, too long by pointer | Duvar en az {{min}} {{unit}} olmalı. · Duvar en çok {{max}} {{unit}} olabilir. | A wall has to be at least {{min}} {{unit}} long. · A wall can be {{max}} {{unit}} long at most. |
| Closing wall too long | Odayı kapatan duvar en çok {{max}} {{unit}} olabilir. Önce bir köşe daha ekle. | The wall that closes the room can be {{max}} {{unit}} long at most. Add another corner first. |
| Last wall changed by closing | Son duvar {{length}} {{unit}} oldu. | The last wall is now {{length}} {{unit}}. |
| Said: keys | Yön: {{direction}}. · Dik açı açık. · Dik açı kapalı. · Yazılan silindi. | Direction: {{direction}}. · Right angles on. · Right angles off. · What was typed was cleared. |
| Way out, corner | Köşeyi başka bir yere koy. | Place the corner somewhere else. |
| Way out, closing refused for a corner that stands | Geri al'a bas, sonra son köşeyi başka bir yere koy. | Press Undo, then place the last corner somewhere else. |
| 40 corners | Bir oda en çok 40 köşe alabilir. Çizimi kapat. | A room can have 40 corners at most. Close the drawing. |
| Too few corners | Kapatmak için en az 3 köşe gerekir. Önce köşe ekle. | Closing needs at least 3 corners. Add corners first. |
| Said: corner, wall | İlk köşe kondu. · {{wall}}. duvar, {{length}} {{unit}}, {{angle}} derece. | First corner placed. · Wall {{wall}}, {{length}} {{unit}}, {{angle}} degrees. |
| Said: undo, close, clear | Son köşe silindi. · Oda kapandı, {{count}} duvar. · Çizim silindi. | Last corner removed. · Room closed, {{count}} walls. · Drawing cleared. |

### Tests to write first, in this order

1. **Engine, spike:** the example of D5a is refused with both walls; the same turned in steps of 1°; 5.5° is allowed; a triangle whose far corner gets too sharp; a room that has a spike can still change another wall; the order of the reasons, with one outline that has two at once. `sharpCorners` for open and closed outlines, both windings. The two changed tests of `main`.
2. **Engine, spans:** a door on the wall opposite in rooms of 0.6 to 1 m at any angle stays within 3 mm of its place; a really turned wall and a reversed one keep the distance from the start; along the grid every number is the same as before. `resizeOpenings` with both anchors, `openingFaults` by itself.
3. **Flag off:** the page renders `freeform-grid`, number fields and no switch, also for a Pro account; an AI draft of 3.857 m fills `386`; a kept draft is read as it is; the present suite of the page runs unchanged. With an empty flag, `1` and anything else.
4. **`lengthUnit`:** the cases of §9 "Unit"; `/me` failing with and without an earlier answer.
5. **`LengthField`:** the text is not touched while typing; `onDraft` per key, `onCommit` once on Enter and once on leaving, never twice for Enter followed by leaving; nothing for an untouched field with 3855.4 mm stored; Escape; the unit changed, and the plan ended, while editing, with a refused text and while neither: text, unit and label stay together; each refusal with its sentence, after leaving and not before; a reset with the same value; label, error and hint are linked for a screen reader.
6. **Page, rectangle in mm:** **every whole millimetre from 1000 to 30,000** typed as text comes out as exactly `mm / 1000` in the request (the conversion by itself for all, the page for 3857 and 7 others that fail with `Number(text) / 100`); "3.850" sends nothing and moves the focus to the field; the kept draft holds `385` and `385.5`, and the old page reads it; an AI draft keeps its millimetres. A window on the 3rd wall stays in its place when the width changes, is moved back when it runs off, and blocks when it is too wide.
7. **Page, refused fields:** refused, then the other mode, a removed door card, another wall, an AI draft, start over: saving works again and the field is clean, also when the filled value equals the last good one; the AI card asks before it replaces a refused text; kept drafts with `""`, `"38"`, `"1e2"` and `"385.55"`, each in mm and cm: text kept, error shown, nothing sent, draft unchanged, and a good value repairs it.
8. **Page, openings:** a fault made by each way (length, typed width, typed place, other wall, AI draft, kept draft) blocks the save with the opening named; the message goes when it is put right; with 20 openings "Bu duvara ekle" says why.
9. **Page, wall length:** applied only on Enter or on leaving (D8a): typing 3, 38, 385, 3850 calls the engine once and moves the plan once; each refusal of `setWallLength` as a sentence with its way out, the wall marked, nothing moved; a hand-placed door stays.
10. **Mouse, in the browser:** type a length and press "Bu duvara ekle", and the same with "Kaydet", at once with the mouse: the length counts and the press is not lost, also when an error line appears or goes at that moment. Every control of the list above is at least 44 × 44 px at 390 px.
11. **Real DXF export:** outline → `homePlanDrawing` → `planDrawingToDxf` for every whole millimetre from 100 to 30,000, read from the text of the file; in the browser a rectangle typed as 3857 × 2400 (2a), and the keyboard path of §9 (2b).
12. **Browser pictures** at 1440 × 900 and 390 × 844, tr and en: in 2a rectangle, refused field, closed outline with a marked wall, a refused length, a blocking opening; in 2b as listed in §9.

**2b:**

13. **`drawState`:** place, refuse and undo with each rule in order; null from `resolvePoint` and `cornerFrom` changes nothing; no doubled corner by pointer, key, typed length or a loaded draft; only an angle, only a length, both; ortho with F8 and Shift; an arrow clears the angle; 40 corners; closing with 2, 3, crossing walls and a spike.
14. **`drawView`:** pixels to metres and back at three zooms and two sheet shapes; null without a size; the point under the fingers stays; a corner outside the view comes in.
15. **`WallDrawing` and `DrawBar`:** each guide drawn with its name; radius 12 px for a mouse, 24 px for a finger; two fingers place nothing; the two states of the bar at 390 px; one bar at a time; Tab order; live region.
16. **Refusals are said:** the error of a length field and the refusal of a wall length go to the live region of 2b as well, once each, also when the focus moves on at the same moment; today only the field names its error.

### Settled while building 2b

- **One finger.** A swipe up or down scrolls the page, as beside the sheet. A tap places a corner (radius 24 px). A finger that rests for 220 ms or slides sideways **aims**: the page stands still, a magnifier in the opposite upper corner shows what lies under the finger, the radius is 12 px as with a mouse, and lifting places the corner. Lifting beside the sheet places nothing. A second finger ends the aiming and moves the view. "Geri al" is always one press away, except while a length is typed (then in "Araçlar").
- **The wheel** scrolls the page. It zooms the sheet only with Ctrl or Cmd, or while the sheet has the focus.
- **The view** moves by itself only when a new corner lies outside it, so nothing jumps under the pointer.
- **Closing.** Each slanted wall ends up to 0.71 mm beside its exact place, and that adds up from wall to wall. So a typed last wall closes the room when it ends within 0.75 mm for each slanted wall of the outline, at least 2 and at most 5 mm. In a room whose walls all run along the grid nothing is rounded, and it has to meet the first corner exactly. 5 mm is far below what somebody would type on purpose as a wall of its own: a corner nearer than 100 mm to the first one is refused anyway, because the room could never be closed after it. 400 typed rooms of six and eight walls, turned by 1 to 89 degrees, all close with their last wall.
- **Beside the first corner** "Kapat" closes the room from the corner before. A kept drawing that already ends that near is closed without its last corner. When closing gives the last wall another length than the typed or drawn one, this is said and stands under the plan until the walls change.
- **A sentence about a refusal goes** as soon as the pointer is on a place that would be taken. One about a typed text stays until the text changes.
- **A held key** counts once: on the sheet Enter, Backspace, F8, Escape and the arrows, in the bar Enter, F8, Escape, ↑ and ↓. What belongs to the text of a field goes on as usual.
- **On a tablet,** or with any other touch screen from 768 px on, the arrows stand in a row of their own in the bar.
- **The keys** of the sheet are named in one sentence: read with the sheet, and seen in the place of the hint by those who came to it with the keyboard. What an arrow, F8 or Escape did is said, and so are walls that begin to cross.
- **A kept drawing** with a corner more than 10 km out is not read. This holds with the flag off too.
- **After a wall is placed** the typed length, the angle and the arrow are cleared; ortho and snap stay as they are.
- **On a phone** the refusal also stands in the bar, because the line under the sheet can be behind the keyboard. When the keyboard opens, the sheet is brought up above the bar.
- **A warning wins over the name of a guide** in the line under the sheet.
- **Work per pointer move** stays inside `WallDrawing`: at most one step per frame, and neither the page nor the walls, the grid or the bar are drawn again.
- **"Kaydet"** stays locked from a successful save until the editor is drawn. This holds with the flag off too.

## 7. The editor (PR 3)

Checked against the code of PR 2b. Everything here is behind `VITE_MM_INPUT`: with the flag off the requests, texts, labels and rules of today stay.

### The unit

- **mm only with Pro** (§4), from the store of PR 2a. The switch "mm | cm" stands once in `RoomSheet` (`StyleSheets.tsx`), above the sections "Ölçüler", doors and windows, and columns and interior walls. So it is not three switches, and `EditorShell.tsx` stays as it is. With the flag off, or without Pro, nothing stands there, no label either, and everything is in cm as today. PR 3a shows it above the two sections it changes, PR 3b above "Ölçüler" too.
- In the unit: width, depth, wall lengths and ceiling; width, height, place and sill of a door or window; place, length, thickness, x and z of columns and interior walls (the angle stays in degrees). They become `LengthField`.
- **In cm as today,** each with its unit named: the raised floor and ceiling lists and the frame in "Ölçüler", the baseboard, product sizes (`formatDims`), how far a scanned beam hangs down, the human figure. `measure.ts` keeps its cm functions for them; the labels in the unit get one of their own.
- Labels in the unit: wall lengths, ceiling height, spacing, and the size and sill of a door or window while it is resized, in 3D (`MeasurementOverlay`, `OpeningResizeHandles`) and in the plan. The plan (`FloorPlanView`) shows metres while a measurement group is switched off and cm while it is on: with mm chosen it shows mm in both cases, with cm it stays as it is. In mm the length of a wall is written along the wall: level, the longer text would lie across an upright wall and be cut off at the edge on a phone.

### Wall lengths of rooms that are not rectangles

- Today `withWallLength` moves the end corner only and ignores a length outside 0.1 to 30 m without a word. With the flag the field uses `setWallLength` with `keep: 'minCorner'` (D5, D5a, D5b), and a refusal stands at the field with its reason and the way out, in the texts of `rooms.wallTools`. The field keeps the typed text; the outline stays.
- **The room's design keeps its place:** the minimum corner does not move, so furniture, zones and kitchen runs keep their coordinates. The impact preview and its errors stay as they are.
- **Four places carry doors, windows and rails over, and all four are for rectangles only today.** They change together and take the change of the outline from one function, so that none can be missed:
  1. `draftRoomOf`: the room of the preview;
  2. `resizedOpenings`: what is sent, what blocks the save, the raised-floor hints;
  3. `previewRemap`: the rails in the impact preview and in the check whether the design fits;
  4. the `wallSpanRemap` given to `takeRoom` after the save.
  The store applies the remap with the minimum corner as the fixed point, which is what D5b keeps, so `editor.store.ts`, `replaceRoom.ts` and `refreshRoom.ts` need no change. A 409 with another outline, or with another number of corners, drops the drafts as today.
- What hangs on a wall that was **turned** keeps its distance from the wall's start (`remapWallSpans`); everything else stays where it is in the room. `resizeOpenings` then fits it onto its wall: moved back when it runs off, a blocked save when it is too wide or lies on another.
- A rail that follows a window moves with it in all designs of the room, on the server too. A rail that follows none is carried over in the open design only, as for rectangles today.

### Jogs of scanned rooms, counted

Until now this section said that the 5° rule might refuse too much at the jogs of scanned rooms. Counted on 2026-12-26 with the engine of PR 2b on the outlines of the scan fixtures in this repository: 13 outlines with 83 walls. They come from few scans, and one of the rooms is in there three times, so the numbers show what happens and not how often it happens everywhere.
Each wall was changed by ±10, ±50, ±100 and ±500 mm and to the next round 10, 50 and 100 mm: 906 changes.

| | D5 before E1 | E1 |
| --- | --- | --- |
| accepted | 875 | 863 |
| … of these, a wall turns by more than 5° | 59 (up to 155°) | 0 (at most 4.3°) |
| … the largest change of a wall nobody touched, against the typed change | 1.6 times | 1.95 times (975 mm at 500) |
| refused | 31 | 43 |
| … because of a sharp corner (5° rule) | **0** | 0 |
| … because a wall would be under 100 mm, turned around or crossed | 31 | 31 |
| … because a wall would turn by more than 5° | – | 12 |

- **The 5° rule is not the problem.** It refused nothing. The shortest wall in the fixtures is 109 mm, and beside most of the short jogs the walls are parallel, so the jog moves as a whole. The refusal needed a made-up jog of 30 mm between walls that are 1° off, with 500 mm more.
- **"Only the corner moves" is.** The wall after a jog is often 0.1° to 12° off parallel, more than the 2 mm of D5. Then the right angle at the jog is lost, silently: next to a wall of about 1 m, 500 mm more turn it by about 26°, and 100 mm by about 5°.
- **E1, decided:** *every wall keeps its direction.* The next wall moves along with the corner and meets the wall after it on that wall's own line; so the wall after gets longer or shorter, and the next wall a little too when the two are not parallel. For parallel walls this is exactly D5. Where it cannot be done (the two do not meet, or a wall would be turned around, crossed or under 100 mm), only the corner moves, as in D5, **as long as no wall turns by more than 5°.**
  Otherwise the length is refused.
- **The parallel case of D5 comes first and is final,** also when it refuses: a room with right angles gets exactly the result of today. Everything below is only for a wall after the next one that is not parallel.
- **A neighbour may change by at most twice the typed change.** It moves by the change divided by the sine of the angle between the next wall and the one after it, which can be far more than was asked for: in (0, 0) (4, 0) (4, 3) (x, 6) (0, 6) with 2° between the two walls on the right, 100 mm less on the first wall would shorten the next one from 3000 to about 140 mm. Beyond twice the change the directions are not kept: only the corner moves, if no wall turns by more than 5°, else the length is refused.
  Measured exactly: every wall except the typed one is compared with its own stored length; the typed change is the new length minus the exact stored one, not the shown one; both before corners are rounded to millimetres. Exactly twice is allowed. The limit is for "directions kept" and not for "only the corner": there the next wall can never change by more than the corner moves.
  In that example the corner alone turns a wall by 1.9°, so it is accepted that way. Without this limit 15 of the 906 changes would go over it, up to five times the typed one; with it 14 of them move only the corner and one more is refused.
- Of the 906 changes 552 are the parallel case of D5, 262 more keep all directions, 49 move the corner only (at most 4.3°), 43 are refused.
- The 5° count for each change by itself: several small changes one after the other can turn a wall further.
- **A true reason and a way out.** The refusal names the wall that runs out, not the one that was typed: "With this length wall 5 would be under 100 mm" or "would be turned around", then "Make wall 5 longer first, or type a smaller change". Tried on the 43: in 18 the typed length itself is under 100 mm; in 21 of the other 25 the change is accepted after the named wall was made longer; for the last 4, beside slanted walls, a smaller change is the way out.
- **When both ways fail, the reason and the wall are those of the first,** the one that keeps the directions; "only the corner" is a second choice the user never asked for. One exception, because two walls that do not meet leave nothing to say about a length: then the wall that would turn is named, the next one. That is `TURNS` when only the 5° stand in the way, and `NO_MEETING` when moving the corner fails for another reason.
- **`NEIGHBOUR` has a reason and a way out of its own.** Making the named wall longer does not help there, a smaller change does: in the room with 10 walls of `evimStairHome.json`, wall 5 from 1069 to 1169 mm would change wall 6 by 499 mm and the corner alone would turn it by 6.3°, so it is refused; 1119 mm is accepted.

| Reason | Wall | tr | en |
| --- | --- | --- | --- |
| `NEIGHBOUR` | the one that would change most | Bu uzunluk {{wall}}. duvarı çok değiştirir. Daha küçük bir değişiklik yaz. | This length would change wall {{wall}} a lot. Type a smaller change. |
| `TURNS` | the next one | Bu uzunluk {{wall}}. duvarı 5 dereceden fazla döndürür. Daha küçük bir değişiklik yaz. | This length would turn wall {{wall}} by more than 5 degrees. Type a smaller change. |
| `NO_MEETING` | the next one, and the one after it as `other` | Bu uzunlukla {{wall}}. ve {{other}}. duvar birleşmez. Daha küçük bir değişiklik yaz ya da önce {{wall}}. duvarı uzat. | With this length walls {{wall}} and {{other}} would not meet. Type a smaller change, or make wall {{wall}} longer first. |

  As everywhere in §6a the reason and the way out are two keys. They stand under `rooms.wallTools`, for the editor and the drawing page.
- **The typed length is exact** where the directions are kept, and **what changed without being touched is told:** a neighbour that became longer or shorter is named with its new length, in the editor and on the drawing page.
- Saving is never blocked by a corner or a jog that is already in the room: only a new length is checked.

### Taken along

In the drawing of PR 2b, the length of the wall being placed can lie on the label of the opposite wall in a narrow room at 390 px. The live label moves to the other side of its wall, or further along it, when it would cover another one.

### Settled while building 3a

- **Both cards take every keystroke as a draft,** because their save button is locked until something was changed: a field that waits until it is left would lose the first press on it. Escape gives the number from before the edit back, and so does typing the old text again, with the remainder of a scan (`LengthField`). Columns and interior walls move in the room while typing, as today.
- **A refused text is never saved,** and its field says why, in its own unit. In the card of a door or window the button leads to that field; in the card of a column or interior wall the button is locked meanwhile, as it was for a number that is none. A new column or wall that is being typed stays in the room at its last good size. Dragging in 3D, the slider, another wall and "Geri al" fill the field again, also over a refused text.
- **The fields are new only with the flag;** without it the old ones stand there, and the plan of the account is not asked for.
- The slider of an interior wall goes on in steps of 1 cm; an exact place is typed.

## 8. Flag, delivery, files

`VITE_MM_INPUT`: empty (default) = today's screens; `1` = on. It goes through `.env.example`, `infra/docker/web.Dockerfile`, `infra/docker-compose.tunnel.yml` and `infra/.env.production.example`. Going back is a rebuild without it: the rooms drawn meanwhile are
ordinary rooms. Only PR 0 changes something with the flag off. It stays off by default; with 2b on `main` the owner may turn it on, and the comment in `.env.example` says so.

| PR | Content | Files | After | Size with tests |
| --- | --- | --- | --- | --- |
| 0 | **On `main` as #339. A fix of its own, branch `fix/pro-v2-14-keep-exact-sizes`, no flag. A4 for the cm fields.** "Ölçüler" sends the outline, the wall ids and the ceiling only when they were changed, so a rename is a rename; areas, frames and steps keep the numbers nobody touched; columns and interior walls ask "was a field changed" instead of a tolerance of 5 mm; a selected wall on the drawing page that is left alone changes nothing; areas nobody edited follow a room that was changed on another device; switching an interior wall that stands on a room wall between "Duvardan çıkan" and "Serbest" moves nothing. No helper, no unit store | `editor/sheets/{DimensionsTab.tsx,raisedSideDraft,areaListDraft,frameProfileDraft,ceilingTransitionDraft}`, `editor/structures.ts`, `pages/RoomConfiguratorPage.tsx` | – | about 1050 lines, mostly tests |
| 1 | The helper and `wallDraft` with their tests, the `anchor` of `remapWallSpans`. No screen uses them yet, so no flag | `scene-engine/src/{length,wallDraft,wallSpans,index}.ts`, two exports in `areaEdit.ts` | – | about 700 lines |
| 2a | **Numbers:** the flag, the unit store, `LengthField`, the switch, rectangle and ceiling, doors and windows, the wall list with length and "Bu duvara ekle" after closing, labels in the unit, spike and span limits. The drawing itself is still today's grid. The 3850.0 mm test through the DXF export, with a rectangle | `scene-engine/src/{wallDraft,wallSpans}.ts`, `web/src/lib/lengthUnit.ts`, `web/src/components/ui/{LengthField,LengthUnitSwitch}.tsx`, `web/src/rooms/draw/WallTools.tsx`, `pages/RoomConfiguratorPage.tsx`, `rooms/FloorPlanSvg.tsx`, `editor/resizeOpenings.ts`, the four flag files, locales, Playwright config and spec | 1 | about 750 lines and 1270 of tests |
| 2b | **Drawing:** `WallDrawing`, `DrawBar`, state and view, keyboard, fingers, 390 px. **A3, and A1** drawn with the keyboard only and measured in the DXF | `web/src/rooms/draw/{drawState,drawView}.ts`, `web/src/rooms/draw/{WallDrawing,DrawBar}.tsx`, `web/src/lib/useKeyboardInset.ts` (out of `Sheet.tsx`), the page, `rooms/roomDraft.ts`, locales, Playwright spec | 2a | about 1200 lines and 1200 of tests |
| 3a | **The editor's cards and labels** (E3): the switch, the card of a door or window, columns and interior walls, all labels, the covered label of 2b | `editor/sheets/{StyleSheets,StructuresTab}.tsx`, `editor/{structures,measure}.ts`, `editor/FloorPlanView.tsx`, `editor/three/{MeasurementOverlay,OpeningResizeHandles}.tsx`, `rooms/draw/WallDrawing.tsx`, locales, Playwright spec | 2b | about 450 lines and 450 of tests |
| 3b | **"Ölçüler":** width, depth, wall lengths and ceiling in the unit, E1, the four places that carry doors, windows and rails over. **A2** with 3a | `editor/sheets/DimensionsTab.tsx`, `scene-engine/src/wallDraft.ts`, `rooms/draw/WallTools.tsx` (texts of E1), locales, Playwright spec | 3a, and #343 (E2) | about 400 lines and 600 of tests |
| 4 | mm in the dimension, door and window texts of DXF and PDF (only with Q4) | `scene-engine/src/{planDrawing,planShell}.ts`, `web/src/rooms/{planExport.ts,PlanExportDialog.tsx}`, golden hashes for mm, locales | 3 and **the last PR of v2-11** | about 350 lines |

PR 2 is split in two because it would be about 3500 lines in one; where this text says PR 2, it means both. Between 2a and 2b the flag stayed off for users: the page would have shown mm beside a grid that still catches 10 cm. Each PR can be merged and left alone. PR 4 leaves every cm output the same byte for byte; the hashes of `planDrawing.golden.test.ts` prove it. `planDxf.ts` and `planSheet.ts` need no change.

**Overlaps with open work** (2026-12-25)

| PR | Common files | With |
| --- | --- | --- |
| #328, #332, #333 | `apps/web/src/i18n/locales/{tr,en}.json`, different keys | PR 2, 3, 4 |
| #343 (checked 2026-12-26) | `editor/sheets/DimensionsTab.tsx`: a "changed" mark with undo around every size field, a list of the changes. The same lines as PR 3b | PR 3b (E2) |
| #337 (checked 2026-12-26) | `editor/sheets/StyleSheets.tsx`: curtain rails and loose rails in the openings section, not the size fields | PR 3a, small |
| #324, #326 | none (`PlacedItemMesh.tsx`, `shellFade.ts`, `editor.store.ts` are theirs and are not touched here) | – |
| v2-11, last PR | the flag files (PR 2), locales, and the plan files (PR 4) | PR 2, 4 |

## 9. Tests

- **A1 in the browser** (own config, `--workers=1`): draw a room with the keyboard only, 3850 / 2400 / 3850 mm, close, save; open the home, export the DXF through the dialog, read it with
  `dxf-parser`; the outline on `A-SPACE-E-` has edges of 3850.0 and 2400.0 mm (difference under 0.005 mm). Then rename the room in "Ölçüler" and export again: the same numbers.
- **A1 in the engine** (PR 1 up to the outline; the export with PR 2): `cornerFrom` → outline → `homePlanDrawing` → `planDrawingToDxf`, for every whole millimetre from 100 to 30,000 along the grid; the room also placed at a decimal position and turned by 0.3 rad (the file rounds
  corners to 0.001 mm).
- **D4:** a fixed set of random slanted walls: never more than 0.5 mm off, the label equals the typed number, the end at most 1 mm from the exact point; at 100 mm the angle at most 0.6° off.
- **Helper:** tr and en, comma and point, "3.850" refused, units behind the number, empty, sign, exponent, very long; `parseLength(formatLength(x))` gives `roundToMm(x)`.
- **A4:** the tests of PR 0 stay and run again with mm: rename, Tab through every field, change one field, change the unit back and forth, on the rooms of §2 and a scanned room with long decimals. Only the typed measurement is in the request. Columns and interior walls: the same.
- **`LengthField`:** the preview follows each keystroke; a number typed and Enter pressed at once is the number that is saved; a value 0.3 mm from the stored one is a change; Escape.
- **Drawing:** each snap by itself, a rectangle drawn at 30° that closes at right angles, `near` asked only around the pointer, `origin` of an outline that does not start at (0, 0), priorities and radius at three zooms, ortho with Shift and F8, a typed angle over ortho, clockwise and counter-clockwise outlines, 40 corners, undo after closing, a kept draft from the old page and back.
- **D5, D5b in the editor:** a rectangle and an L: right angles stay; **a wall that runs left and one that runs up: the minimum corner stays, furniture keeps its coordinates, and a room with design zones saves (API e2e);** doors, windows and rails stay where they are in the room.
- **A slanted neighbour, by itself:** only the corner moves; what hangs on the turned wall keeps its distance from the wall's start, all other openings and rails stay where they are in the room; one that no longer fits is moved back, one that is too wide blocks the save. The preview and the save give the same offsets.
- **Preview and save agree (PR 3b):** for some hundred random outlines (rectangles, L and U shapes, jogs, slanted walls, turned rooms) with random doors, windows and rails and a random change of one wall, the room and rails of the preview equal those after the save, through the real functions of the four places. A second test takes the fixtures' scan outlines.
- **E1:** no accepted change turns a wall by more than 5°, and where the directions are kept no other wall changes by more than twice the typed change (the example of §7 with 2° too, and the scan outlines); parallel neighbours give the result of D5; each refusal names a wall that is short or slanted, and the way out in its text works on an example. `NEIGHBOUR`, `TURNS` and `NO_MEETING` each on an example of their own, with the wall that is named; wall 5 of the room with 10 walls (1169 mm refused, 1119 mm accepted); exactly twice the change is accepted; when both ways fail the first one's reason is given; right-angled rooms give the same result as before E1, refusals too.
- **D5b, D5c on the drawing:** a wall that runs left and one that runs up: the unchanged walls keep their coordinates, also below 0; **a door on the changed wall and one on the wall opposite keep their place on the sheet;** a door that runs off is moved back; one that is too wide stays, with the message, and saving is off; none disappears.
- **D5a:** the L-shaped room, first wall 4 m to 1.5 m: refused with the wall named; a change that leaves 99 mm: refused; crossing walls: refused.
- **Unit:** without `proTools`, `/me` failing, blocked storage, two accounts in one browser, downgrade.
- **Flag off:** the present suites of the configurator, "Ölçüler" and `rooms.spec.ts` unchanged; the flag-off page renders the old drawing.
- **Accessibility and 390 px:** the keyboard path above with a door added to a wall by keyboard, the two states of the bar (a wall drawn with fingers only: length, arrow, "Ekle"), the second level with the on-screen keyboard, the save bar (never both bars), "Bu duvara ekle" on a wall whose middle is taken, live texts, focus after closing, 44 px targets; pictures at 1440×900 and 390×844 of empty, drawing, guide, error and closed states, in both languages.
- `pnpm lint`, `typecheck`, `test`, the complete `scene-engine` suite. No API change, so `api-client check` must show no difference.

## 10. Limits and what is not touched

**Not touched:** the API, the database, `scene-schema`, `EditorShell.tsx`, `Viewport.tsx`, `editor.store.ts`, the phone app's own screens, `planDxf.ts`, `planSheet.ts`.

**Known limits**

- The drawing catches guides, not points on real walls (§6); that comes with interior walls (Q7).
- The angle of a very short slanted wall is only as fine as the millimetre grid (D4).
- One room outline per drawing, as today. Several rooms are put together on the home page.
- In the plan, the label of a wall that is shorter than its text lies over its neighbours. To be hidden or moved beside the wall, later.
- A closed room cannot get a new corner in the editor.
- Dragging does not aim at millimetres. An exact place is typed.
- Scanned rooms are shown in mm too, but the scan is accurate to centimetres. The note on the plan stays.
- A wall thickness is stored in whole centimetres by the API.

**Out of scope:** arcs, wall thickness while drawing, drawing over an underlay, copying and mirroring walls, commands typed as in AutoCAD.

## 11. Decisions

**Decided by the owner on 2026-12-25**

| # | Question | Decision |
| --- | --- | --- |
| Q1 | ClickUp says "in Pro mode the screen shows mm". Are typed length and angle, ortho and snaps also for Pro only? | **For everyone.** Only the mm display belongs to Pro (`entitlements.proTools`). |
| Q3 | Which screens show mm? | **The room geometry first** (outline, ceiling height, doors, windows, columns, interior walls and their labels). Stairs, kitchen, ceilings and raised floors, storage and products follow later, as a task of their own with the same helper. |
| Q7 | Should interior walls be drawn with the same snaps in the plan? | **A task of its own.** v2-14 covers the room outline; snapping to points on real walls comes with that task. This task gives the form of the interior walls mm fields. |

**Open, for the owner** (only PR 4 waits for it)

| # | Question | Recommendation |
| --- | --- | --- |
| Q4 | Dimension texts on DXF and PDF: "385" (cm) as today, or "3850"? | **Follow the chosen unit,** with a unit line in the notes; cm stays the default without Pro. Level marks (m) and the furniture list (cm) stay. This is PR 4, and A1 does not need it. Not urgent. |

**Settled in the review** (technical, or easy to change later)

| # | Question | Decision |
| --- | --- | --- |
| Q2 | Remember mm or cm in the browser, or with the account on every device? | In the browser, mm as the Pro default. The account would need a migration and an API field; it can follow. |
| Q5 | A slanted wall can be off by up to 0.5 mm in the DXF, because corners are stored on whole millimetres. Enough? | Yes. Finer corners would need an API change, and older rooms would compare differently. |
| Q6 | Should the opposite wall follow when a wall length is changed in a right-angled room? | Yes (D5). It changes how "Ölçüler" works for rooms that are not rectangles. |

**Decided for PR 3** (by the lead, 2026-12-26)

| # | Question | Decision |
| --- | --- | --- |
| E1 | A new wall length beside a wall that is not quite parallel: D5 moves only the corner, and the next wall turns. Should every wall keep its direction instead (§7, with the numbers)? | **Yes, in the editor and on the drawing page,** in PR 3b. Only the corner as a second choice, up to 5°; otherwise refused with the named wall and the way out. |
| E2 | #343 rewrites the size fields of "Ölçüler" that PR 3b changes. Which goes first? | **#343 first;** PR 3b waits for it. |
| E3 | Two PRs instead of one? | **Yes,** 3a and 3b as in §8. In `StyleSheets.tsx` 3a changes the size fields only, so that #337 merges easily. |
