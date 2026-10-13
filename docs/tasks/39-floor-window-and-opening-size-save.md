# 39 — A window at sill 0 is a floor-to-ceiling window; door/window sizes get an explicit save button

Status: done (local commit on feature/editor, not pushed). ClickUp: "Editör: Pencere eşik yüksekliği 0 olunca pencere
zemine giriyor; kapı/pencere ölçüleri için kaydet butonu yok" (`z8tj1hbzp9`). Found in manual test step 4 (2026-09-29).

## 1) Sill 0 (decision, user 2026-10-06: floor-to-ceiling window, no minimum sill)

- **Before:** `OpeningMesh` always drew the interior sill ledge (3 cm tall, 14 cm deep) just under the opening. At sill 0
  it sank into the floor.
- **New rule:** `windowHasSillLedge(opening)` in `packages/scene-engine/src/geometry.ts`. A window has the ledge only
  when `sillHeight ≥ WINDOW_SILL_HEIGHT` (3 cm), i.e. when it fits under the opening.
- **Where it applies:** both `OpeningMesh` (drawing) and `openingCollisionVolumes` (collision and the wall magnet).
  A floor-level window therefore has no invisible ledge blocking furniture.
- **Not changed:** the 0–300 cm sill range and server validation. No migration was needed.

## 2) Save button

- **Before:** the Door & window card's width/height/sill fields auto-saved on blur, with no visible save and no
  feedback.
- **The form:** each card's fields are now a `<form noValidate>`. Enter submits it, and so does a "Ölçüleri kaydet"
  button (the same label as the Dimensions tab). The button is enabled only while the values differ from what is saved.
  Blur no longer saves.
- **Draft openings:** the button reads "Ölçüleri uygula". It applies the size to the draft; "Onayla" still persists it.
- **Feedback:** the success message and any size error (range / too wide / too tall / overlap / API error) are shown
  inside the card, next to the button. The panel-level alert sits at the top of the list, out of view of a card
  scrolled further down; QA caught this. Typing clears the message.

## QA (2026-10-06, desktop Chrome, :5173, "Yurt Odam")

TC1–TC12 pass.

- **Button state:** disabled with nothing typed. Sill 0 + Tab (blur) does not save, and only that card's button
  enables.
- **Saving:** the button saves and shows "Ölçüler kaydedildi.", then disables again. Enter saves too.
- **3D:**
  - at sill 0 the window starts at the floor with no ledge in the floor;
  - at sill 90 the ledge is drawn.
- **Invalid width (700):** an in-card "Geçerli bir ölçü girin." message, nothing saved. Typing clears it. Going back to
  the saved value disables the button.
- **Draft window:** sill 0 + Enter applies to the draft only, with the applied message. Onayla persists it, and the
  room API accepts sill 0. It is still there after a reload.
- **Restored afterwards:** the test window was removed, and the room is back to door + window (120×120, sill 90).

The collision side (no ledge volume at sill 0 / 2 cm, a ledge at 3 cm) is covered by `validation.test.ts`.

## Known, not changed

`setRoom` marks the design dirty after any room PATCH, so autosave later bumps the design version. This was already the
behaviour before this task.
