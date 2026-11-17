# Drape fixtures: source

Read-only copies for the 66-E E7a parity tests (`drapeCatalogue.parity.test.ts`). Never edit; replace by a newer copy.

Source: catalogue branch `feat/cv2-24-b2-gen-bedding`, head `113bd83e` (extracted by the catalogue window, step 4j/4k).

| File | Origin |
| --- | --- |
| `drape-v1.json` | `tools/catalog-cv216/blender/drape-v1.json` (version 4: `rules["4"]` + 96 assets), last changed at `c34f5e93` |
| `drape-guard-matrix-24b2.json` | the drape guard fixture (34 rows: every width accepted + one rejection per rule); expectations from the Python reference `drape_rules.py` / TS mirror `packages/catalog-manifest/src/drape-rules.ts` |
| `explicit-size-matrix-24b2.json` | 48 rows: a member of an explicit (real) size on a bed, expected state draped / folded / none |
| `fit-matrix-24b2.json` | 1541 rows: size pick per bed and family (`expectedPick`, `expectedState`; `expectedWhenCurrentIsSmallest` for the `fitDown` families) |

The fit matrix is stored whole (1.7 MB, comparable to `packages/catalog-manifest/data/seed-v2-metadata.json`).
