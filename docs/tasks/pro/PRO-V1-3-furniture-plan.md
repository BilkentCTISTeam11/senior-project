# PRO-V1-3 — Furniture layout plan (placed products on the DXF plan, with a legend)

Status: implemented on `feat/pro-v1-3-furniture-plan` (from `main` 0a45e319), **not reviewed by the team**. ClickUp: epic
"İç mimar Pro paketi" (z8tj1j61x2), subtask v1-3 (z8tj1j61x7). Source: `docs/strategy/02-interior-designer-pro-plan.md`
§5.1 #3 (branch `docs/interior-designer-pro-plan`, not on `main`).

## 1. Goal and acceptance

The first sheet a designer shows a client. Until now the DXF plan (P3-8c) drew rooms, walls, openings and stairs, but no
furniture.

Acceptance (ClickUp): in the test home every placed product is on the plan at the right position and rotation; the DXF opens
in LibreCAD/AutoCAD. Covered by:

- `packages/scene-engine/src/planFurniture.test.ts` — position and rotation of each outline against the item's own footprint
  (`footprintCorners`), through a rotated room and through the home-wide plan rotation; level filtering; numbering; legend.
- the same file writes a DXF of the test home with furniture; `tools/dxf-check/check_furniture_dxf.py` reads it with
  **ezdxf** (`ezdxf.recover` + `doc.audit()`): no audit errors, the `I-FURN--E-` / `I-FURN--T-` layers exist, one closed
  outline per item at the expected coordinates. Run by hand (Python is not in CI); the result is in the PR.
- `apps/api/test/home-designs.e2e.ts` ("furniture: …") — the endpoint against Postgres.

Not verified: opening the file in AutoCAD or LibreCAD by a person (no GUI here). ezdxf's audit is the substitute; the smoke
list in the PR asks the team to open it.

## 2. Decisions (not confirmed by the team; each is cheap to change)

| #   | Decision                                                                                                                                                                                                                                                                         | Why                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| D1  | The outline is the item's **oriented bounding footprint** (width × depth, rotated by its yaw), not a simplified contour. A short tick marks the **front** (+Z of the model, the asset contract). Items whose bottom is at 1 m or higher (wall cabinets, wall shelves) are drawn **dashed**, the plan convention for things above the cut. | Every product has a measured box; contours need mesh data the plan does not have. The tick makes a 180° turn visible.       |
| D2  | Position, yaw and skips are what the home views draw as design-item boxes (`homeItemBoxesOf`): same yaw (`placedItemRotationY`; a WALL item faces into the room), same skips (door/window products, CEILING items, < 10 cm footprints, outside the room). The **size** drawn and listed is the product's **catalogue (listed) size** (`Product.width/depth/height`, from the catalogue load's `fixtures`; e.g. Ege Kanepe 228×98), not the measured GLB bounds the engine uses for placement; per axis it falls back to the 3D size where the listing has none (0 or not finite). A configured module or a stretched item keeps its own size (`itemDims`). No ceiling clamp. | One rule for "where is this product"; the plan cannot disagree with the 3D home view on position. A customer's sheet must show the size the vendor sells (owner, 2026-12-13); the clamp is a view rule, not a product size. |
| D3  | Kitchen run and modular composition members are `scene.items` and are drawn like any item (each module its own outline). **Surface guests** (`parentItemId`, a vase on a table) are left out. Scanned (LiDAR) furniture is not drawn: it is existing furniture, not a product. | The ClickUp task is "yerleştirilmiş ürünler"; a guest on a table would clutter the sheet. |
| D4  | Numbering: one number per **product + variant + size** (cm, unclamped), so two identical chairs share a number and the legend has a quantity column. Numbers run 1…n over the **whole set**, ordered by product name (Turkish collation), then variant name, then size (width, depth, height in cm, numerically), then product and variant id; a level's DXF lists only its own rows. | A number means the same product on every sheet of a home, independent of the ±0,00 choice and of room numbering. |
| D5  | Layers (ISO 13567-2, as the rest of the plan): `I-FURN--E-` (outlines, front ticks) and `I-FURN--T-` (numbers, legend). Added to the layer table only when the drawing has furniture, so a plain survey DXF is byte-for-byte what it was. | Keeps every existing DXF unchanged. |
| D6  | Legend: text table to the right of the plan, columns No, Ürün (name · variant), Satıcı, Ölçü G×D×Y (cm), Adet. The name cell (name · variant) and the vendor are clipped with "…" by their **drawn width** (Arial advance widths, `planTextMetrics`; the DXF style is arial.ttf) so each ends one text height before the next column, in AutoCAD and in a CAD program that substitutes a wider font. A configurable template (no vendor of its own) and a missing vendor show "-"; a variant no longer in the catalogue shows the product name only. | Readable at 1/50 without a block library. |
| D7  | Data: new `GET /home-designs/:id/furniture` (owner only, `@CustomerOnly`, 404 for a foreign set; rooms filtered by owner, live, not template, like `cost()`). Items whose product is not in the catalogue any more are not drawn and are **counted** (`skipped.unknownProduct`); the sheet names the count in a note. Not gated by `proTools` (it reads the owner's own designs, like the cost sheet). Behind a new capability key `home-design-furniture@1`, as `home-design-apply@1`, because web and API deploy separately. | The plan needs the product name and vendor, which the contents boxes do not carry. A Pro gate is a one-line change later. |
| D8  | PDF (v1-4) reads the same `PlanDrawing`; nothing PDF-specific here. | `PlanDrawing` is renderer neutral. |
| D10 | The two counts in the notes (items of rooms not on the plan, items whose product left the catalogue) are for the whole set and repeat on every level's sheet. | A sheet is often sent alone; the reader should know the set is incomplete. |
| D9  | Product name and vendor come from the same catalogue load as the cost sheet (`priced`), so a delisted product or a vendor under review is named as the cost sheet names it. | The sheet and the cost list of one design must agree. |

## 3. Engine (`packages/scene-engine`)

- `planFurniture.ts`: `PlanFurnitureItem` (room frame, metres: `spaceId`, `itemId`, `productId`, `variantId`, `name`,
  `variantName`, `vendorName`, `x`, `y`, `z`, `w`, `d`, `h`, `r`), `furnitureNumbers(items)`, the outline/tick shape and the legend
  entities.
- `homePlanDrawing(input, levelId, { furniture })`: per shown level, for each item of a placed room of that level, the four
  footprint corners → `spaceToHome` → plan frame; closed polyline + front tick on `I-FURN--E-`, number at the centre on
  `I-FURN--T-`. `PlanDrawing.furniture` (number, polygon, centre) and `PlanDrawing.furnitureLegend`. Items of unplaced or
  unknown rooms are counted in `report.furnitureNotDrawn` and named in a note.
- `planDxf.ts`: no change needed (layers come from the drawing).

## 4. API

`GET /home-designs/:id/furniture` → `{ homeDesignId, items: PlanFurnitureItem[] }` for every placed live room of the set's home
that has a member design. Pure part `buildFurniture` (`home-designs.furniture.ts`, unit tested); one catalogue load.

## 5. Web

Home design page (`HomeDesignPage`): "Mobilya planı (DXF)" opens the existing plan export dialog with the set's furniture; the
dialog, file names and acknowledgement are the P3-8c ones (file name ends `-mobilya.dxf` instead of `-rolove-taslak.dxf`). The
button is hidden unless the API publishes `home-design-furniture@1`; the furniture is fetched fresh on each download.
