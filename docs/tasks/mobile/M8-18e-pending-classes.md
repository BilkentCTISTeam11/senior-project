# Pending new detector classes (owner list, collecting)

Status: collecting since 2026-10-18. Do not add to the class list until the owner
says the list is complete. Then: add all at once (class-map.json, Turkish search
names, label tool class list, configs, class era with a new `served_from`), as in the
earlier 8-class addition. Existing frames are not re-labelled for new classes.

| # | Proposed key | Turkish name | Owner wording |
|---|---|---|---|
| 1 | trash_can | çöp kovası | "çöp kovası" |
| 2 | box | kutu | "kutu" |
| 3 | vacuum_cleaner | elektrikli süpürge | "elektrikli süpürge" (süpürgelik = skirting_board is a different class) |
| 4 | fan | vantilatör | "vantilatör" (standing/desk fan; ceiling_fan already exists as a separate class) |
| 5 | air_cooler | hava soğutucusu | "hava soğutucusu" (portable evaporative cooler; air_conditioner exists separately) |
| 6 | stool | tabure | "tabure" (backless seat; chair and armchair exist separately) |
| 7 | led_panel | led panel | "led panel" (ceiling-mounted or recessed LED panel light; spotlight and surface_spotlight exist separately) |
| 8 | robot_vacuum | robot süpürge | "robot süpürgesi" (separate from vacuum_cleaner; charging dock boxed together with the robot) |
| 9 | small_appliance | küçük ev aleti | owner asked how to label "mutfak robotu"; countertop plug-in kitchen devices (food processor, blender, toaster, kettle, coffee machine, air fryer); microwave/oven/hob/fridge stay separate |
| 10 | smoke_detector | yangın alarmı | "yangın alarmı" (ceiling smoke/fire alarm detector; security_camera exists separately) |

## Round 2 (collecting since 2026-10-20) — not deployed

The first ten classes above were added on 2026-10-18 (58 classes, class era 3). The classes
below are the next batch: collect only, add all at once when the owner says the list is
complete (a fourth class era; same procedure as M8-18e). Existing frames are not re-labelled.

| # | Proposed key | Turkish name | Owner wording / note |
|---|---|---|---|
| 11 | freezer | dondurucu | "dondurucu" (standalone freezer; `refrigerator` exists — decide how to label a fridge-freezer: one `refrigerator` box) |
| 12 | heater | ısıtıcı | "ısıtıcı" (portable electric/fan/oil heater; `radiator`, `combi_boiler`, `water_heater` exist separately — define the boundary when adding) |
| 13 | coat_rack | askılık | "askılık" (standing or wall-mounted coat/clothes rack; `wardrobe` exists separately) |

## Round 3 (owner approved 2026-10-22, from the two field-test rooms)
Pending. Add them through the usual spec → architect → Codex → restart-all procedure, with a new class era.

**New classes:**
1. ceiling_luminaire — surface fluorescent/LED troffer with a grille (`lighting.ceiling`).
2. whiteboard.
3. pinboard — cork or notice board.
4. monitor — computer monitor (`electronics.computer`).
5. computer_case — desktop PC tower.
6. printer.
7. desk — work or office desk (`office.desk`).
8. office_chair — swivel or mesh office chair (`office.chair`).
9. roller_blind — roller, zebra or venetian blind (`textiles.blind`).
10. filing_cabinet — filing cabinet or locker (`office.filing_cabinet`).
11. wall_shelf (`storage.wall_shelf`).
12. Optional: socket_switch — wall sockets and switches.

**Labelling notes:**
- A mini fridge stays `refrigerator`.
- Wall-mounted coat hooks stay `coat_rack`.
- Radiator, coat_rack, smoke_detector and surface_spotlight already exist. They need targeted labelling, because
  the training set has 2 / 4 / 15 / 31 boxes.

**Mapping fixes (app):** map `skirting_board` → `structure.skirting`. It is still unmapped in `detectorClasses.ts`.

Plan and seed work: ClickUp task z8tj1hpb28.
