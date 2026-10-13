# 38 — The door/window "which wall" chips show only "Wall N"; the length moves to the tooltip

Status: done (local commit on feature/editor, not pushed). ClickUp: "Editör: Kapı & pencere ekleme ekranındaki duvar
seçiminden metre bilgisini kaldır" (`z8tj1hbzpa`). Found in manual test step 4 (2026-09-29).

## Before / change

- Before: the Door & window sheet's "+ Ekle" wall picker (`sheets/StyleSheets.tsx`, OpeningsTab) labelled each chip
  `Duvar N · 4.2 m`.
- Now: the label is just `Duvar N`, and the length is the chip's `title`. This matches the Wall sheet's per-wall chips
  (task 29).
- Chips for walls shorter than 0.3 m stay disabled. Their tooltip now explains why (for example "0.2 m").
- The row already uses the shared `ChipRow`, so wheel and drag scrolling come from there (task 30). No change needed.

## QA (2026-10-06, desktop Chrome, :5173)

All cases pass.

- 4-wall room: the chips read "Duvar 1–4" with titles "5.1 m / 5.0 m".
- Picking Duvar 2 + Pencere + Ekle drops a WINDOW draft on `wallIndex` 1 (correct wall).
- A 10-wall test room, loaded in memory only and never saved:
  - Duvar 4–5 (0.2 m) are disabled, with a "0.2 m" tooltip; clicking one changes nothing.
  - The row overflows (900 > 734 px). The mouse wheel scrolls it (scrollLeft 0 → 166) and a drag scrolls it back to 0.
  - A drag that ends on a chip does not select that chip.
- The Wall sheet chips are unchanged ("Duvar N" + length title).
