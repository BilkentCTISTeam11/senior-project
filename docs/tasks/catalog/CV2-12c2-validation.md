# CV2-12c-2 validation: the "where and how" placement chooser

Branch `feature/cv2-12c2-chooser`. Spec: `CV2-12-mount-placement-ux.md` section 6 and the 12c-2 line of section 10.

## What was built

- `mountModes` (scene-engine): the modes the chooser may offer.
- Store layer above `addItem`: `requestPlacement`, `placementChoice`, `placementPick`. `addItem` takes an optional `anchor`
  and `wallIndex`. Used by the catalogue panel and the `?place=` link.
- Chooser (bottom sheet on a phone, centred card on a wide screen), wall pick with highlighted walls and a banner, tr/en
  `editor.place.*`.
- A mode without a target stays listed, disabled, with the reason. "On top" without a host also offers "add a piece of
  furniture first"; a product that can only go on top (a TV) then gets this one-option card instead of the host pick.

## Review fixes

- A pending chooser or wall pick ends on `load` (the same design too), on editor unmount, on undo and redo, and (the
  wall pick) in the plan and top-down views. Leaving those views for the pick goes through `setCameraMode`.
- The plan limit is judged again at both commits (chooser and wall); while it is unknown nothing is committed.
- After an arrow selection the pointer no longer changes the wall "Place" uses; leaving a wall drops its reason and
  cursor (the cursor was also reset by every hover before).
- Focus goes to the editor menu when the wall pick ends and nothing else took it. Disabled options carry no
  `aria-checked`; only the prompt, reason and wall name are live regions.
- jsdom tests for the above, a really too short wall and the catalogue's pending path. The type check
  (`tsc -b`, only the known casing errors) and eslint on the changed files were re-run; the browser check was not.

## What ran

Before the review fixes (the browser check has not been repeated since):

- Unit tests: the new `PlacementChooser.test.tsx` and `mountModes.test.ts`, plus 20 existing web files around the
  catalogue, `?place=`, mount, surface pick and shortcuts (21 web files, 442 tests, all passing).
- `pnpm typecheck` in `apps/web` passes with the casing rename below applied (temporarily). Without it, it fails on the
  `windowNightSky.ts` / `WindowNightSky.tsx` clash that is on `main` and is not fixed here.
- Real browser (Playwright Chromium with GPU, 1280x800 and 390x844 touch, API 3201 / web 5374, `keyif_cv3_try`):
  chooser with no host, wall pick and a tap on a wall (saved as `WALL`), arrows, Escape and Cancel (nothing added),
  single-mode table and bed (no chooser), "on top" through the host pick (saved on the host), floor-or-wall product,
  the chooser from a catalogue card (panel closes, Escape returns focus to "Ürün ekle"). No page errors.
- Screenshots: `CV2-12-after/12c2-*.png`.

Two cases were simulated by editing the product batch response in the browser, because this database has no such product:
a TV (a vase relabelled `televizyon`; it goes straight to the host pick) and "no wall long enough" (a 12 m wide klima).

For the browser check only, `windowNightSky.ts` was renamed to `windowNightSkyData.ts` (the editor is otherwise blank on
macOS) and then restored. The rename is not committed.

## Deviations from the spec

- `mountModes(product, categorySlug)` instead of `(product, rule, family)`: the product already carries its effective
  `allowedAnchors`; face mount and families are later slices.
- TV: the data gives TVs `anchor_type FLOOR`, so the effective set is floor, wall, surface and not `{WALL, SURFACE}` as the
  spec assumes. The chooser follows owner decision 2 ("on top" only), so a TV can no longer be added to the floor from the
  catalogue. `MountSwitch` on a placed TV is unchanged and still offers the floor.
- A tap picks a wall. The spec asks for one "valid target" colour; two are used, the host pick's yellow (eligible) and
  red (active), and no new one. Walls seen from behind are not marked, except the active one's outline.
- The tapped height is ignored: `mountOnWall` / `addItem` take only the point on the floor plan, and the item gets its
  category's mounting height.
- `requestPlacement` does not call `placeDecision` (spec: it runs before the chooser): its callers check the 3D model and
  the plan limit first, and the store judges the limit again at the commit.
- The chooser closes the catalogue on every width, so on a phone it is not left collapsed as after a direct add.
- The desktop "popover" is a centred card: the catalogue card it would anchor to closes with the panel.
- The pending-placement tray and the AI-applied list still call `addItem` directly (AI areas were left alone).

## For the owner

- Many products now ask: in the try database all `vazo-obje` products (45 listed) allow floor, wall and surface, cushions
  (`kirlent`) floor and surface, `klima` floor and wall. If a wall vase is not wanted, that is a category rule (12d or a
  data fix), not this screen.
- Beds are floor only, so they are placed without a question.

## Not verified

- A physical phone, the mobile WebView, screen readers (roles and focus are tested in jsdom only).
- Dollhouse, elevation and walkthrough camera modes during a wall pick; rooms with columns, interior walls or sloped
  ceilings.
- The full test suites and the existing Playwright specs.
