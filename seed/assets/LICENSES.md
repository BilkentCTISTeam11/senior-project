# Seed model asset register

All models below are derived from Kenney's [Furniture Kit](https://kenney.nl/assets/furniture-kit), authored by Kenney and released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The original OBJ coordinates are Y-up. During conversion each model was centered on X/Z, placed on y=0, and scaled per axis to metres; the recorded factor order is `(x, y, z)`.

| Seed file | Source model | Source URL | Author | Licence | Applied scale factor (x, y, z) |
| --- | --- | --- | --- | --- | --- |
| `armchair.glb` | `loungeChair.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.167347, 0.191304, 0.214634)` |
| `bed.glb` | `bedDouble.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.182008, 0.288000, 0.192000)` |
| `bookcase.glb` | `bookcaseOpen.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.287500, 0.213636, 0.136000)` |
| `chandelier.glb` | `lampSquareCeiling.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.633333, 0.282609, 0.350000)` |
| `coffee-table.glb` | `tableCoffee.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.151287, 0.182609, 0.162500)` |
| `dining-chair.glb` | `chairCushion.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.240000, 0.182609, 0.260000)` |
| `dining-table.glb` | `table.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.219849, 0.232605, 0.205645)` |
| `floor-lamp.glb` | `lampRoundFloor.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.342017, 0.200000, 0.296195)` |
| `mirror.glb` | `bathroomMirror.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.238933, 0.391142, 0.034626)` |
| `nightstand.glb` | `cabinetBedDrawerTable.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.180451, 0.208967, 0.184077)` |
| `pendant.glb` | `lampSquareCeiling.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.316667, 0.313043, 0.316667)` |
| `rug.glb` | `rugRectangle.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.127389, 0.150000, 0.326087)` |
| `sofa.glb` | `loungeSofaLong.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.193878, 0.195652, 0.104878)` |
| `table-lamp.glb` | `lampRoundTable.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.184163, 0.146380, 0.159490)` |
| `wall-sconce.glb` | `lampSquareCeiling.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.150000, 0.182609, 0.200000)` |
| `wardrobe.glb` | `bookcaseClosedWide.obj` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.275000, 0.275949, 0.248000)` |

## Procedurally generated models (task 11)

The four models below are not derived from any third-party source: they are plain geometric primitives
(cylinders/boxes) built directly in code by `apps/api/prisma/seed/generateFixtureModels.ts` (uses only
`@gltf-transform/core`, already a project dependency) and released CC0 — same terms as the rest of this
register, but with no upstream attribution because there is no upstream. Regenerate with
`pnpm --filter @keyif/api generate:fixture-models`.

| Seed file | Description | Licence |
| --- | --- | --- |
| `spot-recessed.glb` | Recessed ceiling spot: a small cylindrical housing with a downward-facing "Glow" disk | CC0 1.0 (generated) |
| `spot-track.glb` | Track spot: a taller cylindrical housing with a downward-facing "Glow" disk | CC0 1.0 (generated) |
| `led-strip-ceiling.glb` | Ceiling coving LED strip: a slim housing box with an underside "Glow" strip | CC0 1.0 (generated) |
| `led-strip-wall.glb` | Wall-mounted LED strip (e.g. behind a TV): same shape, shorter | CC0 1.0 (generated) |

## Procedurally generated models (task 18)

The eleven models below are likewise plain geometric primitives (boxes), built by
`apps/api/prisma/seed/generateBuildingElementModels.ts` (same `@gltf-transform/core` dependency,
no new one added) and released CC0. Regenerate with `pnpm --filter @keyif/api generate:building-elements`.

| Seed file | Description | Licence |
| --- | --- | --- |
| `door-flat.glb` | Flat lacquered interior door: a single slab | CC0 1.0 (generated) |
| `door-glazed.glb` | Glazed interior door: a leaf with a cut-out (rails and stiles) holding a semi-transparent "Glass" panel | CC0 1.0 (generated) |
| `door-paneled.glb` | Panelled door: a slab with two raised rectangular panels | CC0 1.0 (generated) |
| `window-single.glb` | Single-sash PVC window: a hollow frame ring and sash ring around one "Glass" pane | CC0 1.0 (generated) |
| `window-double.glb` | Double-sash window: a hollow frame ring split by a vertical mullion, a sash and "Glass" pane per side | CC0 1.0 (generated) |
| `window-grid.glb` | Large "vitrin" window: a hollow frame ring around one "Glass" pane divided 3×2 by glazing bars | CC0 1.0 (generated) |
| `wallpaper-geometric.glb` | Framed wallpaper sample panel with two accent stripes, blue-grey tone | CC0 1.0 (generated) |
| `wallpaper-leaf.glb` | Framed wallpaper sample panel with two accent stripes, green tone | CC0 1.0 (generated) |
| `curtain-blackout.glb` | Pleated curtain panel, six alternating-depth folds, opaque | CC0 1.0 (generated) |
| `curtain-sheer.glb` | Pleated curtain panel, same shape, semi-transparent ("tül") material | CC0 1.0 (generated) |
| `curtain-patterned.glb` | Pleated curtain panel, deeper folds, opaque | CC0 1.0 (generated) |

## Captured proxy models (M8-13)

Reused seed files: `sofa.glb`, `armchair.glb`, `dining-chair.glb`, `dining-table.glb`, `coffee-table.glb`, `bed.glb`, `nightstand.glb`, `wardrobe.glb`, `bookcase.glb`, `floor-lamp.glb`, `table-lamp.glb`, `rug.glb`, `chandelier.glb`, `pendant.glb`, `wall-sconce.glb`, `mirror.glb`.

The existing seed models are reused with their recorded conversions above. New models below bake source node transforms and per-axis scaling into vertices, with bottom-centre origins and the source +Z front. Materials use plain colours (no textures); fabric is named `Tint`.

| Seed file | Source model | Source URL | Author | Licence | Applied scale factor (x, y, z) |
| --- | --- | --- | --- | --- | --- |
| `proxy-meshes/corner-sofa.glb` | `loungeSofaCorner.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(2.551021, 1.956522, 1.683674)` |
| `proxy-meshes/stool.glb` | `stoolBar.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.506932, 1.494253, 1.740055)` |
| `proxy-meshes/side-table.glb` | `sideTable.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.935497, 1.300703, 2.272727)` |
| `proxy-meshes/cabinet.glb` | `bookcaseClosed.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(2.000000, 1.411765, 1.600000)` |
| `proxy-meshes/shelf.glb` | `bookcaseOpenLow.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(2.750000, 2.250000, 1.360000)` |
| `proxy-meshes/tv-unit.glb` | `cabinetTelevision.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.875000, 1.774194, 1.600000)` |
| `proxy-meshes/desk.glb` | `desk.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.633819, 1.951054, 1.529442)` |
| `proxy-meshes/office-chair.glb` | `chairDesk.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.791312, 1.810402, 1.909010)` |
| `proxy-meshes/fridge.glb` | `kitchenFridge.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.511628, 1.956522, 2.226531)` |
| `proxy-meshes/oven.glb` | `kitchenStoveElectric.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.395349, 1.888889, 1.333333)` |
| `proxy-meshes/cooker.glb` | `kitchenStoveElectric.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.395349, 2.000000, 1.333333)` |
| `proxy-meshes/washer.glb` | `washer.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.538461, 1.808511, 1.538462)` |
| `proxy-meshes/toilet.glb` | `toilet.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.279795, 1.773974, 1.466962)` |
| `proxy-meshes/basin.glb` | `bathroomSink.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.764706, 1.517857, 1.724138)` |
| `proxy-meshes/vanity.glb` | `bathroomCabinet.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(3.478261, 2.179487, 3.846154)` |
| `proxy-meshes/bathtub.glb` | `bathtub.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(0.672269, 1.428571, 3.035714)` |
| `proxy-meshes/shower.glb` | `shower.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(1.602016, 1.919503, 1.546945)` |
| `proxy-meshes/plant.glb` | `pottedPlant.glb` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | `(2.593614, 1.834815, 2.277792)` |

The Furniture Kit has no dishwasher model; that kind keeps the box fallback until the team adds one.

## Panel demo store products (S4-01)

The development-only panel demo store `renoda-ornek-magaza` (`apps/api/prisma/dev/seed-panel-demo-vendor.ts`, data in
`apps/api/prisma/dev/panel-demo-data.ts`, table `PANEL_DEMO_PRODUCTS`) reuses the registered model files above: Kenney
Furniture Kit models (CC0 1.0) and models generated in code by `apps/api/prisma/seed/generateBuildingElementModels.ts`
(CC0 1.0, no upstream). The store uses no ABO / Açık Katalog items. Names, descriptions and prices are the demo store's own.

The nine Kenney furniture files in `seed/assets/panel-demo-models` derive from the matching file in
`seed/assets/models` with the `-forward` suffix removed. Each keeps the original mesh data and adds a glTF root
rotated 180° around Y so its front faces +Z in the editor, panel preview and studio renders. The derivatives retain
Kenney's CC0 1.0 licence. The original source files are listed in the register above.

`seed/assets/images` holds flat placeholder fills (gradients and plain colours from the repository's start, e.g. the
placeholders `generateBuildingElementModels.ts` writes), not product photos; the demo store does not use them.

### Rendered product images (`seed/assets/panel-demo-images`)

Each demo product has one image, `seed/assets/panel-demo-images/<slug>.jpg` (1200 × 900 JPEG), rendered from the
product's own model file by `apps/api/prisma/dev/render-panel-demo-images.ts`
(`pnpm --filter @keyif/api render:panel-demo-images`): three.js in Playwright's headless Chromium, a plain studio
background, an environment light and one key light, no other input. An image is a derived render of its model, so it
carries the model's licence (CC0 1.0); its source model is listed below.

| Demo product | Model file | Upstream | Author | Licence | Image (`seed/assets/panel-demo-images`) |
| --- | --- | --- | --- | --- | --- |
| `ornek-lina-uclu-kanepe` | `panel-demo-models/sofa-forward.glb` | `loungeSofaLong.obj` | Kenney | CC0 1.0 | `ornek-lina-uclu-kanepe.jpg` |
| `ornek-pera-berjer` | `panel-demo-models/armchair-forward.glb` | `loungeChair.obj` | Kenney | CC0 1.0 | `ornek-pera-berjer.jpg` |
| `ornek-mira-orta-sehpa` | `panel-demo-models/coffee-table-forward.glb` | `tableCoffee.obj` | Kenney | CC0 1.0 | `ornek-mira-orta-sehpa.jpg` |
| `ornek-nova-salon-halisi` | `panel-demo-models/rug-forward.glb` | `rugRectangle.obj` | Kenney | CC0 1.0 | `ornek-nova-salon-halisi.jpg` |
| `ornek-sevda-lambader` | `panel-demo-models/floor-lamp-forward.glb` | `lampRoundFloor.obj` | Kenney | CC0 1.0 | `ornek-sevda-lambader.jpg` |
| `ornek-asude-yemek-masasi` | `panel-demo-models/dining-table-forward.glb` | `table.obj` | Kenney | CC0 1.0 | `ornek-asude-yemek-masasi.jpg` |
| `ornek-ela-sandalye` | `panel-demo-models/dining-chair-forward.glb` | `chairCushion.obj` | Kenney | CC0 1.0 | `ornek-ela-sandalye.jpg` |
| `ornek-ruya-cift-kisilik-karyola` | `panel-demo-models/bed-forward.glb` | `bedDouble.obj` | Kenney | CC0 1.0 | `ornek-ruya-cift-kisilik-karyola.jpg` |
| `ornek-zeren-komodin` | `panel-demo-models/nightstand-forward.glb` | `cabinetBedDrawerTable.obj` | Kenney | CC0 1.0 | `ornek-zeren-komodin.jpg` |
| `ornek-yesil-salon-bitkisi` | `proxy-meshes/plant.glb` | `pottedPlant.glb` | Kenney | CC0 1.0 | `ornek-yesil-salon-bitkisi.jpg` |
| `ornek-gece-karartma-perde` | `curtain-blackout.glb` | none (generated) | Renoda | CC0 1.0 (generated) | `ornek-gece-karartma-perde.jpg` |
| `ornek-sabah-tul-perde` | `curtain-sheer.glb` | none (generated) | Renoda | CC0 1.0 (generated) | `ornek-sabah-tul-perde.jpg` |
| `ornek-bahar-fon-perde` | `curtain-patterned.glb` | none (generated) | Renoda | CC0 1.0 (generated) | `ornek-bahar-fon-perde.jpg` |
| `ornek-tek-kanat-pencere` | `window-single.glb` | none (generated) | Renoda | CC0 1.0 (generated) | `ornek-tek-kanat-pencere.jpg` |
| `ornek-cift-kanat-pencere` | `window-double.glb` | none (generated) | Renoda | CC0 1.0 (generated) | `ornek-cift-kanat-pencere.jpg` |
| `ornek-sade-lake-ic-kapi` | `door-flat.glb` | none (generated) | Renoda | CC0 1.0 (generated) | `ornek-sade-lake-ic-kapi.jpg` |
| `ornek-isik-camli-ic-kapi` | `door-glazed.glb` | none (generated) | Renoda | CC0 1.0 (generated) | `ornek-isik-camli-ic-kapi.jpg` |
| `ornek-klasik-panel-kapi` | `door-paneled.glb` | none (generated) | Renoda | CC0 1.0 (generated) | `ornek-klasik-panel-kapi.jpg` |
