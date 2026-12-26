# PRO-V2-12: Lighting and electrical plan

ClickUp: v2-12, parent "İç mimar Pro paketi" (z8tj1j61x2).

Status: **reviewed twice (§13). PR 1 (data, server, request size) is merged (#360). PR 2 (the panel in the editor) is in progress.** Checked against `main` 413ed813e. The recommendations of §12 are the defaults until the owner decides.

| PR | Content | Visible change |
| -- | ------- | -------------- |
| 1 | schema field, kinds and points in the engine, API guard, request size | none |
| 2 | placing and editing points in the editor: panel, plan layer, keyboard, phone | only with the flag on |
| 3 | which lights count, switch-to-light links, the check | only with the flag on |
| 4 | the read and the sheet "Elektrik planı" as DXF and PDF | only with the flag on |
| 5 | the points in the wall unfolding (v2-13) and the comforts of §10 | only with the flag on |

PRs 1 to 4 meet the acceptance. PR 5 can be left out or split.

## 1. Goal and acceptance (from ClickUp)

A plan that can be handed to an electrician: sockets, switches, TV and data points with their heights; a library of symbols as DXF blocks; lines from each switch to its lights; a sheet of its own, the electrical plan.

**Acceptance**

- **A1.** It is checked that every light is linked to a switch. What counts as a light is in §6; the result is in the panel and on the sheet.
- **A2.** In the DXF the symbols are blocks.

Added by this spec:

- **A3.** A point that was placed is on the sheet, or the sheet says that it is missing and why. Nothing disappears silently.
- **A4.** Designs without points give the same documents, requests and drawings as today.

## 2. What exists (checked in the code)

| Subject | Today | For this task |
| ------- | ----- | ------------- |
| Sockets and switches | No data. The strategy (row 17) wants a checker that later reads socket heights | new |
| Links between lights | None: no groups, no scenes, no switches. `lighting` holds settings of single lights (`fixtures[]`), `defaultSpotIds`, and three on/off values for a whole kind | new. The editor's light on/off stays as it is |
| Lights | Products, known by category first and `fixtureType` second (`symbolOfProduct`); designed ones (`LIGHT_LINE`, `STAIR_LIGHT`, LED of wall panels and niches, LED inside cabinets); scanned ones (`symbolOfCaptured`) | all are named by the ids they already have (§6) |
| Ids | `cap:<id>` for a scanned light in `lighting.fixtures`, `dz:<id>` for a designed zone; a product swap keeps the item id; a scanned light that was replaced names its product in `capturedEdits[].replacedByItemId` | the same prefixes |
| Walls | `{ wallId }` or `{ structureId, side }` (`KitchenRunWallRefSchema`, `resolveWall`); wall ids survive edits (`reconcileWallIds`) and are kept in the copy that an invite makes | the same reference |
| Two documents | The room holds what is there. The scene of a design holds what is chosen, with undo, a version check and a capability per feature | §3 |
| Ceiling plan (v2-11) | `home-plan-rooms@1` reads the rooms and designs of a home; ceiling symbols, `Labels`, `Legend`, `visibleParts` | the shell, the light symbols and the label placing are used again |
| Unfolding (v2-13) | Rectangles in `u`, `y` from a list of sources | one more source (§8) |
| Catalogue | The category `priz-anahtar` and the capture class `electrics.socket_switch` exist | not points: a product has no function and no link. A scanned one is shown as today. See §11 |

## 3. Where the points live

**In the scene of the design, as a new optional field `electrical`,** beside `cameras`. Not in the room and not as a design zone.

| | Room document | `designZones` | New field of the scene |
| --- | --- | --- | --- |
| A link names a light | lights belong to a design; another design has others | possible | possible |
| Two alternatives with different sockets | not possible | possible | possible |
| An old client saves without knowing the field | rooms have no capability check | unknown kinds are kept, but shown read-only | 409 `SCENE_CAPABILITY_REQUIRED`, as for every new field |
| Undo | no, a room edit is saved at once | yes | yes |
| Precision | mm | the server rounds the layer to 1 cm, so a typed 1205 mm would be lost | mm |
| Limits | – | shares 160 zones and one byte budget with the walls and ceilings | its own |

The price is that sockets that are really there belong to one design too. A duplicate of a design has them; a new design starts empty. Taking the points of another design of the room over ("Noktaları başka tasarımdan al", without links) comes in PR 5.

**What happens to the points**

| Event | Result |
| --- | --- |
| Duplicate | points and links come along |
| Copy by invite | points and links come along, wall ids are kept. The copy has no scanned objects, so no `cap:` reference may stay, in `controls` and in `notLights`: one whose replacing product is in the scene (`replacedByItemId`) becomes `item:<id>`, only the others are taken out. A switch whose only lights they were controls nothing then, and the panel says so |
| A wall gets longer or shorter | **the point keeps its distance from the wall's start.** Products on a room wall keep their relative place (`wallReproject.ts`), so a socket and the cabinet beside it can drift apart. When the outline is changed and points stand on a changed room wall, the editor says so once: "3 elektrik noktası duvar başına göre yerinde kaldı, ürünler kaydı. Kontrol et." With another number of room walls the products go to the nearest wall and this is not said, nor for an interior wall, which no product follows |
| The point is then past the end, or its wall is gone | it is kept, not drawn, and listed as **"yeri yok"** in the panel with "Duvar seç" and "Sil"; the editor says at once how many have lost their place; the sheet has a note |
| A wall is split, or two are joined | the part with the old start keeps the id (`splitWall`, `deleteVertex`). Points of the other part become "yeri yok"; they are not moved to the new wall by themselves |
| A door is moved over it | kept and drawn, with a warning (§7) |
| A new scan | is a new room today, so there is nothing to carry over |
| Merging homes | `designHasContent` counts the field, so a design that has only points is a design with content |

**Who sees them:** the owner, and whoever gets an editable copy by invite. The public share strips the field, as it strips `cameras`; the copy by invite strips the cameras but keeps the points, because they are part of the design and not the author's view. Vendors get product lines only and client presentations are snapshots without the scene: nothing changes there. The phone app does not save scenes, so it cannot lose the field.

## 4. Data

```ts
electrical?: {
  points: {
    id: string;                 // 1..16 characters, made by the editor
    kind: string;               // 1..32; known ones in §5
    on: { wallId: string } | { structureId: string; side: 'A' | 'B' };  // ids 1..64, as KitchenRunWallRefSchema
    along: number;              // m from the start of resolveWall(room, on).segment to the middle of the plate; finite, 0..1000
    height: number;             // m from the main finished floor of the room to the middle of the plate; finite, 0..20
    existing?: true;            // already in the wall: drawn dashed, with "M"
  }[];
  controls: {
    id: string;                 // 1..16
    switches: string[];         // point ids, 1..16
    outside?: true;             // the switch is in another room (§6)
    lights: string[];           // 'item:<id>' | 'dz:<id>' | 'cap:<id>' | 'pt:<id>' (a WALL_LIGHT point); each 1..72
  }[];
  notLights?: string[];         // the same references: "this is not a light" (§6)
}
```

- **Everything optional and additive; no migration.** When all three lists are empty the field is removed, so the design needs no capability again.
- **The schema checks the shape and nothing else:** types, the lengths above, finite numbers in their range. References are plain strings; one with an unknown prefix is kept and ignored. Numbers of entries, bytes and ids that stand twice are **checks when saving with a code of their own, not limits of the schema,** so a stored design stays readable when a limit changes: `ELECTRICAL_LIMIT` (`details.what`, `count`, `limit`), `ELECTRICAL_TOO_LARGE`, `ELECTRICAL_DUPLICATE_ID`, all 422. A design that is over a number already is refused only when it has more than before, so a lower limit never blocks an ordinary save. Texts that the database cannot store, with NUL or half a surrogate pair, are a wrong shape (400).
- **Which wall.** The room of `resolveWall` is the **effective** room, because a point may stand on a wall that the design adds. A `NEW_WALL` is an interior wall with sides A and B, named by its structure id `dz:<zone>`. **A lining is not a wall:** a `WALL_ZONE` from floor to ceiling also becomes a structure `dz:<zone>` of the kind `WALL` in the effective room, but a point on it always names the room wall behind it (`wallId`). The structure of a `WALL_ZONE` is never offered as a target and never treated as an interior wall, here and in §7. So the point stays when the lining is taken away.
- **`along` always follows `resolveWall(...).segment`,** from its start to its end, also for side B. It is stored, so this never changes. What a person sees as left and right is worked out for somebody who looks at that face: on a room wall and on side A the start is on the left, on side B it is on the right. The card and the unfolding use the same function for that, `facedWall(room, ref)` beside `resolveWall` in `wallIds.ts` (v2-13): it turns the segment for somebody in front of the face, and its `alongOf(along)` is the distance from their left, and back. PR 1 tests the stored direction on side A, side B and a turned interior wall.
- `along` and `height` are whole millimetres where a person enters them; a value that was not touched is never rounded (v2-14 D3).
- `kind` is a plain string in the schema and an enum in the engine. A kind from a newer version is kept, not drawn, and counted in the note. A new kind later needs no new field.
- **`on` is a closed union, and a point drops fields it does not know.** So another way to name a place, or a further field on a point, needs a new capability.
- **Many to many.** A light can be in several groups and a switch too: a double switch is one point in two groups.
- **Names on the sheet** (a, b, c …) are not stored. They follow the order of `controls` and count within their room; the legend says so.
- **The server refuses four things only:** a wrong shape, the limits (ids that stand twice included), a missing capability, the flag. **It says nothing about references or geometry:** `validateScene` gets no new codes and the answer no new warnings. A switch or light that is gone, a group without lights or without a switch, a point past its wall or under a door are findings of engine functions which the panel and the sheet call. So a design can always be saved after something was deleted. A broken entry is ignored in the drawing and named in the panel.

**Limits** per design, checked when saving: 48 points, 24 controls, 64 light references (`notLights` included), 13 kB (13,312 B) of JSON. Measured with the ids the editor writes and everything at its limit (48 points, all on designed interior walls and marked as existing, 24 groups with `outside`, 64 lights): 12,528 B. At the 65th light the panel says "Bir tasarımda en çok 64 armatür bağlanabilir." and leaves the selection as it was; the lights that are left stay in the list of those without a switch. The same message, with "işaretlenebilir", stands at "Armatür değil".

**Request size: `DESIGN_BODY_LIMIT` goes from 192 to 256 KiB.** The new worst case in `payload.test.ts` is the scene with free modules (174,764 B), a design layer filled to its budget (34,816 B), 20 cameras with every field (8,672 B) and 13 kB of points: about 231.6 kB, 88 % of 262,144 B. Only the two design routes use the limit. What depends on the number:

- **The tests must not loosen silently.** Those that compare with the limit or with 90 % of it (`payload.test.ts` lines 104, 123, 158, 168, 204, 241, 263, 281, 290, 317, and `designZones.test.ts` line 168) keep their present numbers as constants of their own (196,608, 176,947 and 163,840 B). The new worst case gets its own test against 90 % of the new limit (235,929 B).
- Line 154 expects that a layer without a budget would not fit. With 256 KiB it would. The test is rewritten to what it is for: such a layer is over its own budget (`payload.test.ts`) and is refused by `designLayerIssues` with `DESIGN_ZONES_TOO_LARGE` (`designZones.8e.test.ts` in the engine).
- `designs.controller.ts` line 79 names 192 kB in the OpenAPI text, so `openapi.json` and the client are regenerated **in PR 1**.
- Comments in `body-parsers.ts`, `main.ts` and `designZones.ts`; names and bounds in `body-parsers.spec.ts` and `custom-furniture-guard.e2e.ts` (a body of exactly 256 KiB is read, one byte more is not).

**Capability and flag.** `electrical-points-v1` in `SCENE_CAPABILITIES`; flag `ELECTRICAL_PLAN_ENABLED` (API, default false), reported to the web as `features.electricalPlan` **from PR 1 on,** with the client regenerated there. As for the other fields:

- a check in `SCENE_FEATURE_CHECKS`: with the flag off only a **subset** of what is stored passes: points that are stored just so, controls with a stored id whose switches and lights are among the stored ones, entries of `notLights` that are stored. `outside` may be taken away and not added. So deleting a lamp with its reference passes, and everything new or changed is 422 `FEATURE_DISABLED`;
- an entry in `assertCopyFeatures`;
- the web declares the capability in `SUPPORTED_SCENE_CAPABILITIES` in PR 1, before anybody can write the field; `requiredSceneCapabilities` and `missingSceneCapabilities` take a `Pick` of the scene, and `electrical` has to be in it;
- `bakeSignature.ts` strips the field, as it strips `cameras`. It keeps every field by default, so without this a new socket would mark a finished light bake as out of date;
- `proposalInputHash` and `sceneDigestOf` take the whole scene and need nothing: without the field they give the same value as today.

## 5. Kinds and default heights

The height is only the start value of a new point and can be changed. It runs from the **main finished floor of the room** to the middle of the plate. In front of a raised floor the panel also says the height above that floor. **Every value is our default, to be changed per point;** it is not taken from a standard or a regulation and says nothing about one.

| Kind | tr | Default |
| --- | --- | --- |
| `SOCKET` | Priz (topraklı) | 40 cm |
| `SOCKET_DOUBLE` | İkili priz | 40 cm |
| `SOCKET_WET` | Islak hacim prizi (kapaklı) | 110 cm |
| `SOCKET_WORKTOP` | Tezgâh üstü priz | 115 cm |
| `SWITCH` | Anahtar | 110 cm |
| `SWITCH_DOUBLE` | İkili anahtar (komütatör) | 110 cm |
| `SWITCH_TWO_WAY` | Vaviyen anahtar | 110 cm |
| `SWITCH_CROSS` | Ara vaviyen anahtar | 110 cm |
| `SWITCH_DIMMER` | Dimer | 110 cm |
| `TV` | TV prizi | 40 cm |
| `DATA` | Data prizi | 40 cm |
| `WALL_LIGHT` | Aplik çıkışı | 190 cm |

- **`SWITCH_CROSS`** is for one light with three or more switches: two two-way switches at the ends and this one between them. It is one row more in the table and needs nothing else.
- **An unearthed socket is not a kind.** Every socket is drawn as earthed. A choice "not earthed" would invite a plan nobody should build. A two-gang worktop socket is two points.
- **`WALL_LIGHT` is an outlet for a lamp that is not chosen yet.** It counts as a light (§6). Where a wall lamp stands already, the lamp is the light and no outlet is needed: a point within 30 cm of one gets a warning, so nothing is counted twice (PR 3, which knows what a lamp is).
- The values are in one table in the engine (`ELECTRICAL_KINDS`: symbol, default height, group, whether it switches), so v2-17 reads the same.
- **No claim of conformity,** not in the interface, the sheet or the texts about the feature. The sentence on the sheet is in §8.

## 6. Links and the check

**Which lights count.** `fixtureType` alone does not say it: off-platform lamps always have `NONE`, a seller's lamp may have it too, a ceiling fan counts as `PENDANT`, and `capturedLightType` leaves out ceiling lights, tracks, LED strips and lights without a kind. So the rule of the ceiling plan is used: `symbolOfProduct` (category first) and `symbolOfCaptured`.

`symbolOfProduct` itself knows five categories today. A chandelier, wall lamp or panel whose `fixtureType` is `NONE` comes out as "not a light". **New rule: every category below `aydinlatma` is a light, whatever its `fixtureType`;** without a symbol of its own it gets "Aydınlatma (tür belirsiz)". The engine only gets the slug, so the categories stand in one table there, with a test against the category tree. Products elsewhere, such as `gizli-aydinlatma` and `led-profil`, are lights by their `fixtureType` as today. This is done in the shared function in PR 3, so the ceiling plan is right too; its golden changes on purpose.

| State | What |
| --- | --- |
| **must be linked** | a product that is a light and hangs on the ceiling or a wall, also as part of another product; light lines and stair lights; LED of wall panels and niches; scanned lights of a known type except floor and table lamps; points of the kind `WALL_LIGHT` |
| **need not be linked** | anything that stands on the floor or on another product, whatever its type: it has a plug (floor lamp, table lamp, an LED strip on a shelf). LED inside cabinets: one note with the number. A ceiling fan: nothing says whether it has a lamp; it can be linked |
| **"tür belirsiz"** | an off-platform product on the ceiling or a wall (`BILINMEYEN`) |
| **does not count** | products that are known not to be lights; hidden scanned lights; replaced ones, because their product counts |

- **Products go by their place** (`anchor`), not by the name of their type. **Scanned lights go by their type,** because a scan is less sure of the place; only a scanned light without a type goes by its place: on the ceiling or a wall it must be linked, elsewhere it need not be. Whether a light is switched on in the editor does not matter.
- **As long as something is "tür belirsiz", nothing says that all is well.** Panel and sheet count it: "Türü belirsiz ürün: 2". The user answers it by linking the product, or with "Armatür değil" (`notLights`). Without that second answer a design with an off-platform wall shelf could never be finished. The answer counts only while the state is "tür belirsiz". A link is stronger than it; swapping the product takes it out (the swap keeps the item id, but it is another product); and in the open design it does not follow `replacedByItemId`. (The copy by invite turns such a reference into the product all the same, §3, because no `cap:` may stay in it. The editor never writes one here: only a product can be "tür belirsiz".)
- **A scanned spot at the place of a default spot is one light,** the default spot. The rule and the distance are those of the lighting (`CAPTURED_SPOT_DEDUPE_XZ`), but without looking at on and off.
- **One function in the engine,** `electricalLights(input)`, gives the list with id, name, position and state. Panel, check, sheet and tests use it. Its inputs are listed in §9, because the sheet has to get all of them from the server.
- All LEDs of one wall panel or niche have one id, so they are switched together. That is a limit of v1 (§11).

**A switch in another room.** The switch of a bathroom is often in the corridor, and a design belongs to one room, so it cannot name a point of another. Such lights get "Anahtarı oda dışında" (`outside`). It counts as one switch of the group. They are not unlinked, and not silently fine either: panel and sheet list them on a line of their own, "Anahtarı oda dışında: 1 (L2)". A light that also has a switch in its room is not on that line and gets no number. A real link across rooms needs a place above the single design and is not part of this task (Q5).

**When something changes**

- *A light is deleted:* the reference is ignored at once and goes with the next change in the panel. Undo brings the light back together with its link.
- *A product is swapped:* the item id stays, so the link stays.
- *A scanned light is replaced:* `cap:<id>` follows `replacedByItemId`.
- *An AI proposal replaces lights by new ones:* the new ones are not linked, and the check says so.
- *A switch is deleted:* it leaves its groups. The panel says at once how many lights have no switch now, with undo.
- *Alternatives of the layout:* a scene that is built anew in the engine must carry the field over. PR 1 has a test that runs each writer with a scene that has points.

**The check** gives a list and never blocks anything: not saving, not the export.

| Finding | Where |
| --- | --- |
| A light has no switch | panel: its name and "Bağla", no L number; a tap selects the light. Sheet: "L1", "L2" … in a solid frame beside the symbol, and "Anahtara bağlı olmayan armatür: 2 (L1, L2)". Only these lights and those whose only switch is `outside` get an L number, and only on the sheet |
| A product is "tür belirsiz" | panel: "Bağla" and "Armatür değil"; sheet: a "?" in a solid frame at the product, and the note with number and rooms: "Türü belirsiz ürün: 2 (Salon, Mutfak)" |
| The kinds do not fit the number of switches of the group: one switch is two-way or cross; two are not both two-way; three or more are not two two-way and the rest cross | panel and sheet note. `outside` counts as one two-way switch: with one two-way switch beside it, or with a two-way and a cross switch, the group is right |
| A switch is in more groups than it has buttons: more than one, a double switch more than two | panel and sheet note |
| A switch controls nothing | panel and sheet note, worded as a question: it may switch a light of another room |

With no finding the panel says "Bütün armatürler bir anahtara bağlı". Lights that are switched from outside and products of unknown kind each have their line there, and with one of the latter the sentence is not shown. Without any lights it says that there are none, not that all is well.

## 7. Placing and editing

**Where.** A new entry "Elektrik" in "Özelleştir" (`ToolRail.tsx`) opens a sheet of its own, `electrical`, for everybody and not only with Pro. It needs the plan, so it switches to it (`FLOOR_PLAN`) and back when it is closed. The points are drawn in the plan while the sheet is open; a viewer without the right to edit and the presentation have no sheet and see none. Whoever turns to the 3D view with the sheet open can still use the list and the card.

**Desktop**

1. Choose a kind, then a place along a wall in the plan. The point follows the pointer and stays on the nearest wall face, and says why when it cannot stand there. One press places it and ends the choice. Escape ends it too, and closes nothing else.
2. Its card opens: kind, wall, distance from the left end, distance from the right end, height, "Zaten var", delete. Changing one distance changes the other.
3. Dragging a point moves it along its wall and round the corner to the next one.
4. **Bağla** (PR 3): choose a switch, press "Armatür seç", tap the lights, press "Bitti". Linked lights are marked and a line is shown. The same works from the list of lights with checkboxes, without the plan.

**At 390 px** the sheet is at its small height while a point is placed; a line over the plan has the kind and "Vazgeç". A tap puts the point on the nearest wall, there is no second step to confirm it, and the sheet comes back with its card. The point can be moved with a finger or by the arrows of the card. Targets are 44 px, also where two symbols are closer: then the tap opens a short list of both. A drag that begins on the chosen point moves that one.

**Keyboard.** Every step works without the pointer. "Duvara ekle" in the panel puts a point in the middle of the longest free stretch of the chosen wall, free at the height of its kind. A point in the plan is a button with a name ("Priz, 2. duvar, 1200 mm, yükseklik 400 mm").

- The arrows move it **in the direction they point to on the screen:** left and right on a wall that lies more across, up and down on one that stands more upright, on both sides of an interior wall. The other two arrows do nothing. So side B needs no thinking.
- One press is 10 mm, with Shift 100 mm, counted from where the point is; it does not jump to a grid. A single millimetre is typed.
- Delete deletes it, with "Geri al" beside the message for as long as nothing else has changed. The point leaves its groups in the same step. Linking is the checkbox list (PR 3). What changed is read out. When a step takes the focused control off the page, the focus goes on: to the heading of the card after adding, choosing and undoing, to the chosen kind after Escape, to the row of the list after "Bitti", to "Geri al" after deleting.

**Lengths** are `LengthField`s in the unit of v2-14: mm with Pro, else cm. Without the flag of v2-14 they are in cm.

**Undo:** each finished step is one step in the editor's history. The place being chosen is not in the scene yet, so its state is entered in `conflict/openWork.ts`, and so is a drag.

**What is in the way**

| Case | Result |
| --- | --- |
| Inside the rectangle of a door, window or opening; past the end of the wall; above the ceiling or below 0 | **the step is refused** with the reason; the point stays where it was |
| On an interior wall that hangs (`drop`), below its lower edge | the step is refused: there is no wall. On the part that is there a point is allowed |
| Where an interior wall or a column meets this wall | the step is refused: the plate would be inside the other wall. If that wall hangs, only when the plate is within its height |
| On a lining or wall panel | allowed; the point sits on the face of the lining. `along` and `height` stay the same, and the drawing takes the depth from the lining |
| A switch behind an open door leaf | warning. Behind is where the leaf can get when it opens further than square, on the same wall or on the next one: within its width of the hinge, on the side away from the opening, below the top of the door. A sliding door has no such place, a door with two leaves has two smaller ones |
| A switch where the leaf of a door without a known opening side could be | "Kapı yönü belirsiz", in the panel only, so nobody reads silence as "checked" |
| Two points on one face that are less than 71 mm apart **both** along the wall and in height | warning. Exactly 71 mm passes: it is the distance in a frame for several plates |
| Something was moved later and now covers the point: a door or window, another wall, a column, a raised floor that is higher, a ceiling that is lower | a warning; nothing is moved by itself |

"Refused" is a rule of a step in the editor, and only for what the step brings: a point that already is in a doorway can be moved in it and out of it, but not into a window or another doorway, and its kind can be changed. A design that is already like that can be opened, changed and saved (§4), and the finding is in the panel. A warning for sockets behind cabinets comes in PR 5: it is often wanted there, for an oven or a fridge.

The panel has the sentence "Islak hacim koruma bölgeleri denetlenmez." as soon as the design has a point.

## 8. The sheet

**"Elektrik planı",** a fourth kind in `SHEETS` (`-elektrik.dxf`, `-elektrik-pafta.pdf`), chosen in the same dialog. It needs a design, so it is offered for a design set and not for the bare home. Scales 1/50 and 1/100, A3 and A4, as today.

**Built on** the shell of the floor plan (`planShell.ts`) with door leaves, because a switch depends on the side a door opens to. Furniture is a thin outline without names or numbers, floor and table lamps too: their own symbols come in PR 5, and in the plan nothing says that they need a switch. The light symbols are those of v2-11 at their true place; the plan is seen from above and nothing is mirrored. Wall lights get a symbol, which v2-11 left to this task, scanned ones too.

**Symbols** are DXF blocks (`ELEKTRIK_PRIZ`, `ELEKTRIK_PRIZ_IKILI`, `ELEKTRIK_ANAHTAR` …), one per kind, inserted at the wall and turned with it. They are our own drawings in the usual form of electrical plans, on paper 4 to 5 mm at 1/50. At 1/100 they keep their size on paper.

**Points closer than a symbol.** Six sockets in one frame are 355 mm long: 7 mm on paper at 1/50, less than two symbols. One rule for every such group, side by side or above each other:

- points of one wall face whose symbols would touch are a group; each keeps a **tick on the wall at its true place;**
- the symbols stand in rows of three in front of the wall, in the order of the wall and then of the height, and a thin leader joins each to its tick. The distance between two symbols is not fixed: it is the width of the symbol and of its texts (height, group letters), so there is room for them; at least 5.5 mm on paper. The next row starts above the texts of the one before;
- a row that would run past a corner is moved along the wall;
- **when a group does not fit** into its wall and its room, the ticks stay and one K key stands beside them. The notes list its points in order: "K1: 4 priz h=0,40, 2 anahtar h=1,10 (a, b)". These points are not blocks in the drawing; the legend counts them in the same row, "9 + 3 (K1)", so nothing is missing (A3).

Tested with six in a row, three above each other and twelve points in a small room, at 1/50 and 1/100.

**Layers** in the present naming: `E-POWR--E-` sockets, `E-SWCH--E-` switches, `E-DATA--E-` TV and data, `E-LINK--E-` links, `E-LITE--E-` lights, `E-POWRLDE-` texts. An electrician can switch the links off.

**Texts**

- beside each symbol its height in metres, as on the ceiling plan: `h=0,40`. A height that equals the default of its kind is left out when the legend gives it ("h=0,40 yazılmadıysa"), else a kitchen is full of the same number;
- the letters start again in every room, and the legend says so;
- beside a switch the letter of each of its groups, beside each light the same letter, for a linked floor lamp beside its outline. **The letter is the binding statement,** the line helps the eye;
- places come from `LabelField` and `Labels`: beside the symbol, with a leader, or a key with the text in the notes. In this order, never left out. The keys of `Labels` are a, b, c on the other sheets, and so are the groups here. So on this sheet the keys are **K1, K2** …, groups are **a, b, c** …, lights without a switch in their room are **L1, L2** …, counted through the whole sheet.

**Link lines** are thin dashed straight lines from the switch to its nearest light and from there to the next nearest, not a star, so a row of eight spots gives one line. They are drawn after the texts are placed and are cut where they would run through one. `visibleParts` in `planCeiling.ts` cuts a line inside a ring at one box; here it has to become a function for a line and any number of boxes, without a ring. They show what belongs together and **not where a cable runs;** the legend says so.

**Legend:** each symbol used, with its name, default height and number. The numbers equal the inserted blocks of the drawing, plus those listed under a K key (test). Existing points are counted by themselves ("mevcut").

**Notes,** only those that apply: lights without a switch, products of unknown kind, switches that do not fit their group, lights switched from outside, points without a place, kinds this version does not know, LED inside cabinets, a room that has no design in this set. And always:

> Yükseklikler bitmiş döşemeden plaka ortasına ölçülür. Yerler iç mimari öneridir; elektrik projesi değildir. Devreler, kesitler ve koruma bu çizimde yoktur; yetkili kişi belirler. Islak hacim koruma bölgeleri denetlenmez.

**Distances along the wall are not in the plan;** at 1/100 there is no room for them. They are in the unfolding: PR 5 adds a source `electricalRects(room, scene, wall)` that gives each point as a rectangle in `u`, `y` with its symbol and dimensions. The point has exactly what that needs: wall, distance, height. The tables `UNFOLDING_ZONES`, `UNFOLDING_LEFT_OUT` and `UNFOLDING_CONFLICTS` get the new entries, or their tests fail. Until PR 5 the note says that the distances can be read in the editor.

## 9. API

- **Saving:** `PUT` of the design as today (and its check route); only the capability, the flag and the limits of §4. No new endpoint.
- **Reading for the sheet:** `GET /home-designs/:id/plan-rooms` has no field for the points and lacks some inputs of `electricalLights()`. The complete list:

| Input | In the answer today | PR 4 |
| --- | --- | --- |
| scanned lights with category, place and `visible`; the edits that belong to them; `itemIds` | yes, wherever they hang or stand | – |
| `designZones`: light lines, stair lights, panels and niches with LED | yes | – |
| items that hang from the ceiling itself | yes, `items` | unchanged, so the ceiling plan is too |
| ceiling items that belong to another product | only their number (`skipped.child`) | `electricalItems` |
| items on walls, floors and other products that are lights or of unknown kind | no | `electricalItems`: id, product, anchor, place, wall, size |
| cabinets with LED (`config.interior.led`) | no | their number, `cabinetLeds` |
| `lighting.defaultSpotIds` | no | `defaultSpotIds` |
| product facts: `fixtureType`, category | for the products in `items` | for those of `electricalItems` too |
| points, controls, `notLights` | no | `electrical` |

  All additive. The SQL lists the scene fields one by one, so each has to be added there. Which items are lights is only known after the products were read, so the service filters then; what is no light and not of unknown kind does not leave the server.
- **Test:** for one design with every kind of light the list of the panel (from the open editor) and the list of the sheet (from this answer) are the same: the same ids with the same place and state. Names are not compared: the read has none, and only the panel shows them.
- The answer also says `electricalPlan: true | false`, the flag of the server; the sheet is offered only with `true`.
- The server publishes `home-plan-electrical@1`. The web offers the sheet only with it, so web and API can be deployed in any order. `format` stays `home-plan-rooms@1`.
- As now the read answers for the owner only (404 otherwise) and has no names, prices or vendors.
- OpenAPI and `api-client` are regenerated in PR 1 (the size in the text of 413, `features.electricalPlan`) and in PR 4 (the fields above).
- **Migration: none. Personal data: none.** Points, heights and ids; no free text, on purpose.

## 10. Delivery, files, tests

**Pro:** no gate, like the other sheets (v1-4 D12). If sheets become a Pro feature, that is decided for all together (v2-13 Q6).

**Flags:** `ELECTRICAL_PLAN_ENABLED` alone, no web build flag. The panel follows `features.electricalPlan` of the open design. The dialog on the home page has no design open, so the read of §9 says it too. In `.env.example` and the production example, default false, not to be turned on before PR 4.

| PR | Files | Tests |
| --- | --- | --- |
| 1 | `scene-schema`: `electrical.ts`, `index.ts` (field, body limit), `capabilities.ts`, `payload.test.ts`, a comment in `designZones.ts`. `scene-engine`: `electrical/kinds.ts`, `points.ts` (place, move, what is wrong with the place of a point; the warnings of §7 about doors and covered points come with PR 2), `save.ts` (limits, what counts as a change with the flag off, the copy by invite), `bakeSignature.ts`. API: `designs.service.ts`, `designs.controller.ts`, `sharing.service.ts`, `merge.rules.ts`, `body-parsers.ts`, `main.ts`, env schema, `api-client`. Web: the declared capability | old scenes byte for byte the same; old client 409; flag off: new and changed 422, any subset passes; **a design with dangling links, a point without a wall and an empty group saves;** 1205 mm survives a save; the share has no field; the invite copy keeps points and links, turns a replaced `cap:` into `item:` and has no other `cap:`, in `controls` and `notLights`, and has no cameras; a merge keeps a design that has only points; the bake signature does not change; limits at and over each number; every scene writer keeps the field; wall shortened, turned, split, joined, deleted; sides A and B of a turned interior wall; a point on a full-height lining names the room wall and survives the lining; a point on a `NEW_WALL`; an unknown kind and an unknown prefix survive a save; each code of the checks |
| 2 | `scene-engine`: `electrical/warnings.ts` (doors and covered points), the free stretch of a wall in `electrical/points.ts`. Web: `editor/electrical/` (store, actions, panel, card with the distances from `facedWall`, `ElectricalPlanLayer`), `ToolRail.tsx`, `FloorPlanView.tsx` (two lines), `EditorShell.tsx` (the sheet, one line), `editor.store.ts` and `EditorPage.tsx` (the name of the sheet, `features.electricalPlan`), `replaceRoom.ts` (the message after a changed outline), `openWork.ts`, locales with the three codes of §4 | each row of §7; undo by step; keyboard only, on a wall across, an upright one and side B; read-only and presentation show nothing; `openWork` guard; the message after a changed outline; browser at 1440×900 and 390×844: place, type, drag round a corner, two symbols close together |
| 3 | `scene-engine`: `electrical/lights.ts`, `check.ts`, `planCeilingSymbols.ts` (categories of lamps) with the golden of the ceiling plan. Web: `editor/electrical/` (links, check) | each row of §6: deleted, undone, swapped, replaced, AI; many to many; the table of kinds against one, two, three switches, with and without `outside`; unknown kind, linked, "Armatür değil", swapped after it; a scanned spot on a default spot; every category below `aydinlatma` with `NONE`, zone kind and capture key, so a new one has to be entered; the 65th light; keyboard only |
| 4 | `scene-engine`: `planElectrical.ts`, `planElectricalSymbols.ts`, shared pieces out of `planCeiling.ts` (labels with another set of keys, the line cutting). API: `homes.service.ts`, `homes.plan-rooms.ts`, capabilities, `api-client`. Web: `planExport.ts`, `PlanExportDialog.tsx`, locales | panel and sheet have the same list of lights (§9); A1 and A2 through the real dialog, the DXF read with `dxf-parser` and with `tools/dxf-check`: each symbol an `INSERT`, legend numbers equal the inserts; no link line through a text box, on a crowded kitchen and a room with 30 spots, at both scales; the close points of §8 at both scales; each note; goldens of the other sheets unchanged (that of the ceiling as PR 3 left it); a foreign home 404 |
| 5 | `planUnfolding*.ts` with its golden; "Noktaları başka tasarımdan al"; "Yan yana diz" (71 mm); "Vaviyen yap"; the warning for tall cabinets; symbols for floor and table lamps; the 3D plates (Q4) | a point on a room wall, on both sides of an interior wall, behind a cabinet; each comfort by itself |

**Order.** PR 1 can start at any time. PR 2 touches `FloorPlanView.tsx`, `EditorShell.tsx` and `editor.store.ts` with a few lines each; to be checked against open PRs before it starts. PR 4 touches the drawing code and must not run beside v2-15 or v2-26. PR 5 comes after the open PRs of v2-13.

**Not touched:** the room document, Prisma schema and migrations, `designZones`, the editor's light on/off and `lighting`, `planDxf.ts`, `planSheet.ts`, the phone app, client presentations, the catalogue.

## 11. Decisions and what is out

| # | Decision | Why |
| --- | --- | --- |
| D1 | Points in the scene, a field of their own (§3) | links name the lights of one design; mm; capability; undo |
| D2 | Two ways of saying a link: a letter that counts, a line that helps | lines alone are unreadable with many spots |
| D3 | The check informs and never blocks | an unfinished plan has to be printable; the sheet says what is open |
| D4 | In the editor a step is refused only when it cannot be built (§7) | sockets behind appliances are normal |
| D5 | Lamps with a plug need no switch | else every table lamp is a finding |
| D6 | Points are not products and cost nothing | a plate from the catalogue can be placed as today; joining both is a later task |
| D7 | No free text on a point | it would be the only text of a user on this sheet, and nobody asked for it |
| D8 | `DESIGN_BODY_LIMIT` 192 to 256 KiB (§4) | the largest scene, the layer, the cameras and 48 points fit together, with 12 % to spare; the present limit has no room for them |
| D9 | The server refuses only shape, limits, capability and flag, and says nothing about references and geometry; those findings come from the engine in panel and sheet | a design must always be saveable after something was deleted |
| D10 | What is a light is decided as on the ceiling plan, with a third state for what nobody knows | a check that is silent about unknown lamps would be wrong exactly for off-platform products |

**Out:** circuits, fuse box, cable lengths and routes, loads, protection zones in bathrooms, floor boxes, ceiling outlets without a light, thermostats, intercom, alarm, smart home, switching the lights of the 3D view by these switches, prices, the checker (v2-17).

**Known limits:** links stay inside one room (§6). LEDs of one panel or niche cannot be switched apart. A point is on a wall, so an island gets none until floor boxes exist. A scanned socket is not recognised as a point. In a room with a raised floor the heights count from the main floor.

## 12. Questions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | Default heights: sockets 40 cm and switches 110 cm, or lower, for example 30 and 105 cm? | **40 and 110.** They are our start values and can be changed for every point. |
| Q2 | Is the sentence on the sheet (§8) right: a proposal of the interior designer, not an electrical project, without circuits and without a check of the zones in wet rooms? | **Yes.** It keeps us from promising conformity. A lawyer or an electrical engineer should read it once before the flag goes on. |
| Q5 | The switch of a bathroom is often in the corridor. Is it enough to mark the light "Anahtarı oda dışında", or must the line go through the wall? | **The mark first.** A link across rooms needs data at the level of the home design; it can follow as a task of its own. |

**Asked before PR 5,** not now: Q4, should sockets and switches be visible in the 3D view? Recommendation: yes, as plain white plates, in the editor only; not in rendered pictures and not in shared links.

## 13. Review

First review on 2026-12-26: the place of the data, the capability, the links by existing ids and a check that never blocks stay. Changed: the request size (D8), what counts as a light and the third state (D10), no refusals for references and geometry on the server (D9), the inputs of the sheet's read (§9), points closer than a symbol (§8), the direction of `along` and both sides of an interior wall (§4), and what belongs to which PR (§10). "For everyone, as the other sheets" is settled and no question any more.

Second look on 2026-12-26: no new design round. Settled in the text: linings and the effective room, the exact shape and the codes (§4), the copy by invite (§3), lamps by category (§6, also for the ceiling plan), how long "Armatür değil" holds (§6), and what happens when close points do not fit (§8).
