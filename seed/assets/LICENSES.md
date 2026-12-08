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
`apps/api/prisma/dev/panel-demo-data.ts`, table `PANEL_DEMO_PRODUCTS`) reuses the registered model files above; no new
model and no ABO / Açık Katalog item. Names, descriptions and prices are the demo store's own.

Product images: `seed/assets/images` is Renoda's own production (the owner's Blender renders), per the owner's statement
of 2026-12-08. Each demo product uses the image of the seed product that shares its model, where one exists.

| Demo product | Model file | Upstream | Author | Licence | Image (`seed/assets/images`) |
| --- | --- | --- | --- | --- | --- |
| `ornek-lina-uclu-kanepe` | `sofa.glb` | `loungeSofaLong.obj` | Kenney | CC0 1.0 | `mercan-ikili-kanepe-1.jpg` |
| `ornek-defne-kose-kanepe` | `proxy-meshes/corner-sofa.glb` | `loungeSofaCorner.glb` | Kenney | CC0 1.0 | none |
| `ornek-pera-berjer` | `armchair.glb` | `loungeChair.obj` | Kenney | CC0 1.0 | `peri-keten-berjer-1.jpg` |
| `ornek-ada-tekli-koltuk` | `armchair.glb` | `loungeChair.obj` | Kenney | CC0 1.0 | `nisan-kadife-koltuk-1.jpg` |
| `ornek-mira-orta-sehpa` | `coffee-table.glb` | `tableCoffee.obj` | Kenney | CC0 1.0 | `yuvarlak-mese-sehpa-1.jpg` |
| `ornek-cinar-yan-sehpa` | `proxy-meshes/side-table.glb` | `sideTable.glb` | Kenney | CC0 1.0 | none |
| `ornek-nova-salon-halisi` | `rug.glb` | `rugRectangle.obj` | Kenney | CC0 1.0 | `keten-dokulu-salon-halisi-1.jpg` |
| `ornek-sevda-lambader` | `floor-lamp.glb` | `lampRoundFloor.obj` | Kenney | CC0 1.0 | `yel-kavisli-lambader-1.jpg` |
| `ornek-pina-masa-lambasi` | `table-lamp.glb` | `lampRoundTable.obj` | Kenney | CC0 1.0 | `minik-seramik-masa-lambasi-1.jpg` |
| `ornek-asude-yemek-masasi` | `dining-table.glb` | `table.obj` | Kenney | CC0 1.0 | `liman-alti-kisilik-yemek-masasi-1.jpg` |
| `ornek-ela-sandalye` | `dining-chair.glb` | `chairCushion.obj` | Kenney | CC0 1.0 | `doruk-dosemeli-sandalye-1.jpg` |
| `ornek-ruya-cift-kisilik-karyola` | `bed.glb` | `bedDouble.obj` | Kenney | CC0 1.0 | `yalin-cift-kisilik-yatak-1.jpg` |
| `ornek-zeren-komodin` | `nightstand.glb` | `cabinetBedDrawerTable.obj` | Kenney | CC0 1.0 | `ceviz-cekmeceli-komodin-1.jpg` |
| `ornek-kumsal-tv-unitesi` | `proxy-meshes/tv-unit.glb` | `cabinetTelevision.glb` | Kenney | CC0 1.0 | none |
| `ornek-yesil-salon-bitkisi` | `proxy-meshes/plant.glb` | `pottedPlant.glb` | Kenney | CC0 1.0 | none |
