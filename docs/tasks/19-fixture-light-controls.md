# 19 — Fixture light controls: on/off, brightness and colour temperature per lamp

Status: done — committed as "feat(web): per-lamp on/off, brightness and colour temperature (task 19)". ClickUp: "Editör: avize ışık versin, ışık ayarlanabilsin" (`z8tj1h8x03`):
"Avize ışık verecek ve avizenin vereceği ışık belirlenebilecek (ayarlanabilir olacak)." Task 18 (committed)
made every placed fixture product (`fixtureType !== 'NONE'`) emit light and cast shadows within a budget, and
added the additive `scene.lighting.fixtures?: { itemId, on, intensity, colorTemp? }[]` (absent = on, 1.0, preset
colour). This task is the **UI + store** part; the light graph, `resolveFixtureLights`, `kelvinToHex` and the
schema already exist — read `docs/tasks/18-lighting-and-shadows.md`, `packages/scene-engine/src/lighting.ts`,
`apps/web/src/editor/three/Lights.tsx` first.

## What to build

1. **Store (`apps/web/src/editor/editor.store.ts`)** — `setFixtureLight(itemId, patch: Partial<Pick<FixtureLight,
   'on' | 'intensity' | 'colorTemp'>> & { colorTemp?: number | null }, opts?: { transient?: boolean })`:
   - merges into `scene.lighting.fixtures` (creates `{ itemId, on: true, intensity: 1 }` first if the fixture has
     no entry; `colorTemp: null` deletes the field = back to the preset colour); ignores an item that is not a
     placed fixture; clamps to the schema (`intensity` 0–3, `colorTemp` 2000–6500).
   - `transient: true` updates the scene **without** an undo entry (live preview while a slider is dragged) but
     still marks the scene dirty and re-runs nothing else; a later call without `transient` (slider release,
     toggle, chip) records **one** undo entry whose "before" is the scene as it was before the drag started. Reuse
     the existing drag mechanics (`dragStartScene` / `setDragging`) or the same pattern — follow the surrounding
     code; say in your report how you kept a drag to a single undo step.
   - `removeItem` also drops the fixture's entry (like it already clears `fixtureItemId`); undo/redo restore it.
   - **Opening a design never writes `fixtures`** (no dirty flag, no autosave) — only user actions do.
2. **Lighting panel (`apps/web/src/editor/sheets/StyleSheets.tsx`, `LightingTab`)** — below the preset grid, a
   "Lamps" / "Lambalar" list with one row per placed fixture item (name = product name, a small type icon if easy):
   - an on/off switch (`role="switch"`, `aria-checked`, accessible name = the lamp's name + "on/off" wording),
   - a **brightness slider** (`<input type="range">`) 0–200 % (maps to `intensity` 0–2; 100 % = the preset default),
     with the percentage shown; keyboard steps of 5 %; updates live via `transient`, commits one undo step on
     release (pointer up / key up / blur),
   - a **colour temperature** group of 4 chips: "Preset" (no override) · "Warm 2700 K" · "Neutral 4000 K" ·
     "Cool 5500 K" (`aria-pressed`), each writing `colorTemp`,
   - keep the existing "Priority shadow source" picker from task 18 above or below the list; an empty state
     ("Add a lamp from the catalog") when the scene has no fixtures.
   - touch targets ≥ 44 px on phones; the panel must not overflow at 390 px; it scrolls inside the Sheet.
3. **Selection toolbar (`three/PlacedItemMesh.tsx`, `SelectionToolbar`)** — for a selected fixture item add a
   lightbulb button (`Lightbulb` / `LightbulbOff` from lucide) that toggles `on`, label "Light on/off" /
   "Işığı aç/kapat", `aria-pressed`. Nothing else in the toolbar changes.
4. **3D**: `Lights.tsx` / `resolveFixtureLights` already read `lighting.fixtures`; verify an `on: false` lamp gets no
   light and no shadow slot and that its meshes are treated as non-emitting (`emitsLight` in `Viewport.tsx`
   already respects `on === false` — confirm; a switched-off lamp casts shadows like any object).
5. i18n: new keys in **both** `en.json` and `tr.json`, same order.

## Tests

- `editor.store.test.ts`: `setFixtureLight` creates and merges entries with defaults, clamps out-of-range values,
  `colorTemp: null` removes the override, ignores non-fixture ids; a transient sequence followed by a commit gives
  exactly one undo entry and undo restores the pre-drag scene; toggling makes one undo entry; `removeItem` drops the
  entry and undo restores it; **loading a design does not create a `fixtures` array and leaves `dirty` false**.
- New Playwright spec `apps/web/e2e/lighting.spec.ts` (small; mirror `raised-floor.spec.ts`'s setup: API-created
  user + room + design, then the browser): open the editor, add the chandelier from the catalog (search "avize",
  the seed product `kubbe-uclu-avize`), open **Özelleştir → Aydınlatma**, switch the lamp off and on, drag/keyboard
  the brightness slider to a known value (e.g. focus it and press `ArrowRight`/`Home`), pick "Sıcak", save, and
  assert via the API (`GET /api/v1/designs/:id`) that `scene.lighting.fixtures` contains the entry with the expected
  `on/intensity/colorTemp`; reload and assert the panel shows the same values. Both `desktop` and `mobile` projects
  must pass in isolation and inside the full suite (mind the 30 s default timeout — set a fitting `test.setTimeout`).

## Out of scope

Free colour picker, per-lamp shadow toggle, spot cones, new presets, API changes, changing the light graph or
budget from task 18, any change outside the files above. The hamburger/menus/zoom chrome is not touched.

## Verify

`pnpm lint && pnpm typecheck && pnpm test` (rebuild `@keyif/scene-schema` / `@keyif/scene-engine` only if you touch
them — you should not need to), `pnpm --filter @keyif/web test:e2e --project=desktop` **and** `--project=mobile`
for the new spec plus `e2e/editor.spec.ts`. Do **not** commit. Report what changed and what I should look at: a
scene with a chandelier + floor lamp (switch each off/on — light and shadow disappear/return), slider at 0 % / 100 %
/ 200 %, the 4 colour chips, undo/redo after a slider drag, and the panel at 390 px.
