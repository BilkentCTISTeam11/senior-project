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
| `door-glazed.glb` | Glazed interior door: a slab with an inset semi-transparent "Glass" panel | CC0 1.0 (generated) |
| `door-paneled.glb` | Panelled door: a slab with two raised rectangular panels | CC0 1.0 (generated) |
| `window-single.glb` | Single-pane PVC window: a frame around one "Glass" pane | CC0 1.0 (generated) |
| `window-double.glb` | Double-pane window: two panes split by a vertical mullion | CC0 1.0 (generated) |
| `window-grid.glb` | Large "vitrin" window: one pane behind a 2×2 mullion grid | CC0 1.0 (generated) |
| `wallpaper-geometric.glb` | Framed wallpaper sample panel with two accent stripes, blue-grey tone | CC0 1.0 (generated) |
| `wallpaper-leaf.glb` | Framed wallpaper sample panel with two accent stripes, green tone | CC0 1.0 (generated) |
| `curtain-blackout.glb` | Pleated curtain panel, six alternating-depth folds, opaque | CC0 1.0 (generated) |
| `curtain-sheer.glb` | Pleated curtain panel, same shape, semi-transparent ("tül") material | CC0 1.0 (generated) |
| `curtain-patterned.glb` | Pleated curtain panel, deeper folds, opaque | CC0 1.0 (generated) |
