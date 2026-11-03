# CV2-16b1b validation

Evidence for `CV2-16b1b-surfaces-texture.md` (rev 3). Sections are added as the slice proceeds.

## 1. Step 0 (2026-11-03, Mac)

### 1.1 Upstream fields (one ambientCG and one Poly Haven item through `fetch.mjs`)
- Items: ambientCG `WoodFloor051` (key `woodfloor051`), Poly Haven `herringbone_parquet` (key `herringbone-parquet`). Terms pages recorded once
  (`--terms-only`): ambientCG `https://docs.ambientcg.com/license/` sha256 `86d690c1…b11b`, Poly Haven `https://polyhaven.com/license` sha256 `6f4f617c…bba`.
- ambientCG `api/v2/full_json?id=…&include=downloadData,dimensionsData,tagData`: `foundAssets[0].assetId`,
  `downloadFolders.default.downloadFiletypeCategories.zip.downloads[]` with `attribute` (`2K-PNG`, `2K-JPG`, …) and
  `downloadLink`/`fullDownloadPath` (`https://ambientcg.com/get?file=<id>_2K-PNG.zip`) — as the fetcher assumes.
- ambientCG size evidence: `dimensionX`/`dimensionY` in cm on the asset (WoodFloor051: 180 × 180 → 1.8 m, `evidence: stated`). `0` means not
  stated (many procedural assets: Marble, Granite, Onyx, most Tiles/Concrete/Carpet, Wallpaper) and is read as null.
- Poly Haven `api.polyhaven.com/info/<id>`: `type` 1, `dimensions` [x, y] in mm (3400.0000953… → 3.4 m), `authors` object
  (`{"Jenelle van Heerden": "Processing", "Sergej Majboroda": "Photography"}`). The asset JSON has **no licence field**; the licence comes from
  `sources-cv216.json` and the recorded terms page. `files/<id>`: `Diffuse`, `nor_gl`, `Rough`, `AO` → `2k` → `png`/`jpg` → `url`, `md5`; all
  four md5s verified (`md5Unverified: []`).
- Tooling fixes (commit `c1c82947`): the ambientCG zip link answers 302 to its own download CDN `acg-download.struffelproductions.com`
  (refused before: `redirect_host_refused`); only the zip request may follow that exact host. The live 2K-PNG zips also carry `.usdc`, `.blend`
  and `.tres` (refused before: `zip_disallowed_extension`); they are skipped and never written.

### 1.2 Encoding measurement (§3.3), 10 samples, 2 per group
Method: each sample derived like `surface-derive.ts` (1024 px Lanczos3, AO baked); colour SSIM against the 1024 source; lit renders
`colour × (0.2 + 0.8·max(0, n·l))` under two fixed lights, SSIM (8 × 8 windows, stride 4, luminance) of the lossy-normal render against the
lossless-normal render, minimum of the two lights. Script: `~/catalog-scratch/cv216-w1b/scripts/encoding-measure.mts` (scratch, not shipped).

| Sample | colour bytes WebP q85 / JPEG q90 | colour SSIM WebP / JPEG | normal bytes WebP lossless / PNG | normal WebP q95 smartSubsample · lit SSIM | normal WebP nearLossless q95 · lit SSIM | roughness bytes WebP lossless / PNG | roughness decodes R=G=B, G = source |
|---|---|---|---|---|---|---|---|
| `ambientcg/woodfloor051` | 103,678 / 207,036 | 0.97141 / 0.98248 | 464,102 / 660,009 | 102,588 · 0.97902 | 301,930 · 0.99756 | 382,272 / 588,777 | yes |
| `polyhaven/herringbone-parquet` | 200,800 / 291,443 | 0.95301 / 0.94795 | 713,428 / 957,787 | 85,154 · 0.98823 | 613,272 · 0.99906 | 474,208 / 697,875 | yes |
| `ambientcg/tiles032` | 17,156 / 94,126 | 0.9921 / 0.99544 | 546,418 / 704,989 | 55,286 · 0.99007 | 396,672 · 0.99956 | 219,366 / 389,105 | yes |
| `ambientcg/tiles107` | 13,932 / 69,788 | 0.99751 / 0.99773 | 277,214 / 453,096 | 78,060 · 0.90407 | 236,584 · 0.99987 | 143,970 / 230,203 | yes |
| `ambientcg/travertine001` | 156,562 / 248,781 | 0.95834 / 0.96802 | 242,292 / 334,287 | 7,766 · 0.9941 | 242,290 · 1 | 326,224 / 528,178 | yes |
| `ambientcg/terrazzo019l` | 195,530 / 291,770 | 0.96225 / 0.96524 | 479,686 / 639,731 | 24,068 · 0.99201 | 366,844 · 0.99833 | 507,352 / 757,991 | yes |
| `ambientcg/carpet016` | 230,806 / 308,952 | 0.96898 / 0.97176 | 2,210,030 / 2,749,714 | 700,864 · 0.78162 | 1,797,520 · 0.99957 | 634,852 / 884,504 | yes |
| `ambientcg/carpet015` | 307,714 / 376,970 | 0.97488 / 0.9703 | 2,163,640 / 2,712,410 | 695,758 · 0.81054 | 1,742,566 · 0.99938 | 612,486 / 863,078 | yes |
| `ambientcg/concrete046` | 165,546 / 257,615 | 0.93956 / 0.94502 | 1,152,144 / 1,447,233 | 174,630 · 0.92522 | 794,298 · 0.99322 | 640,090 / 917,498 | yes |
| `ambientcg/bricks059` | 204,198 / 308,727 | 0.96365 / 0.96164 | 1,758,754 / 2,248,857 | 424,774 · 0.8849 | 1,304,734 · 0.99823 | 604,160 / 1,038,195 | yes |
| **Total** | 1,595,922 / 2,455,208 | | 10,007,708 / 12,908,113 | 2,348,948 · min 0.78162 | 7,796,710 · min 0.99322 | 4,544,980 / 6,895,404 | all yes |

**Decision (rule pinned in advance).** Neither q95 variant reaches SSIM ≥ 0.995 on every sample (smartSubsample min 0.78162 on
`carpet016`; nearLossless min 0.99322 on `concrete046`), so **normals stay WebP lossless**. Colour stays WebP q85 (35 % fewer bytes than JPEG
q90 at a comparable SSIM), roughness stays 1-channel WebP lossless (34 % fewer bytes than PNG; decoded as RGB every pixel has R = G = B equal to
the source grey, so three.js's `.g` read is exact). Written into `SURFACE_ENCODING.normal.decision`
(`packages/catalog-manifest/src/surface-textured.ts`) and its test.
