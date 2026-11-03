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

### 1.3 Screen recalibration evidence (rev 4)
First derive run with the rev 3 screens (66 fetched items): 21 derived, 41 `not_tileable`, 20 normal maps over 1.5 MB, 11 roughness maps
over 600 KB, 2 repeats over 5 m (officeceiling005 13 m, officeceiling006 10 m). Seam metric at the wrap seam vs the same metric at interior
cuts (w/3, w/2, 2w/3) of the same map (`seam-check.txt`, excerpt):

| Item | seam | interior cuts |
|---|---|---|
| tiles071 (hex mosaic) | 0.1731 | 0.1626, 0.1603, 0.1592 |
| tiles074 (marble checker) | 0.2368 | 0.2262, 0.2370, 0.2196 |
| tiles109 (terrazzo tile) | 0.0995 | 0.1395, 0.1110, 0.1329 |
| concrete045 (formwork) | 0.0772 | 0.0721, 0.0788, 0.0857 |
| carpet016 | 0.0531 | 0.0540, 0.0519, 0.0549 |
| woodfloor051 | 0.0602 | 0.0651, 0.0453, 0.0620 |
| tiles107 (grout split across the edge) | 0.0120 | 0.0022, 0.0126, 0.0020 |
| tiles106 | 0.0057 | 0.0006, 0.0069, 0.0005 |

Encoded sizes with lossless normals over the 66 items: normal min/median/max 184/861/2580 KB, roughness 137/438/744 KB.
The relative + step test without the percentile terms still flagged 14 items; their 2 × 2 tilings (seam in the centre) show no visible
seam, because ambientCG aligns plank ends and tile joints with the map edge. The percentile terms (95th over every cut/boundary of the same
axis) were added for that; the per-item numbers are logged in the prepare report (`tileability`).

### 1.4 Rev 4.1: band-mean test (after code review)
The rev 4 relative test was blind to a lighting seam on a grout grid: on gridded maps its 95th-percentile term rose to grout contrast
(reviewer probe, 1024 px, 64 px tiles, 20-level ramp: relative 0.377 vs 1.5 × 0.281 → no seam, step 0.465 vs 0.058 → seam; both-agree →
pass). The rev 4.1 tileability replaces it with a band-mean test (spec §3.2): |mean of 32 columns before − 32 after the seam| over the 95th
percentile of the same over every cut not overlapping the seam (floor 0.002, about 2/3 of one 8-bit level at mid grey), ratio > 2, AND the
step test; both axes; maps under 2 px fail closed. Caps are binary (normal 2.75 MiB = 2816 KiB, roughness 800 KiB, colour 400 KiB).

| Probe (1024 px) | band ratio x | result |
|---|---|---|
| grout 64 px + ramp 20 / 40 / 60 levels | 3.33 / 4.96 / 6.17 | seam |
| planks 128 px + ramp 20 / 40 / 60 levels | 6.21 / 10.70 / 13.77 | seam |
| seamless hash noise | — | no seam |

All 97 fetched maps, both axes (`~/catalog-scratch/cv216-w1b/work/tile-band.txt`): no seam. The 14 joint-on-edge ambientCG maps that the
rev 4 percentile terms were added for: band ratio x / y — woodfloor032 0.091/0.04, 045 0.208/0.186, 046 1.228/0.007, 047 0.161/0.218,
048 0.125/0.072, 049 0.379/0.461, 052 1.041/0.701, 053 0.54/0.659, 057 1.239/0.837; tiles074 0.773/0.293, tiles075 0.753/0.025, tiles143
0.257/0.42, tiles128a 0.028/0.012; concrete045 0.204/0.58. Largest ratio on any passing axis: 2.909 (granite-tile y, step test clear,
seamless in a 2 × 2 tiling) and 2.821 (tatami-mat x, likewise); largest where the step test also says seam: 1.752 (granite-tile x).
Changes against rev 4: woodfloor052 and tiles074 (rev 4 false positives, already replaced in the selection) now pass; no item that passed
rev 4 fails.
Known limit (spec §3.2): a pattern misaligned at the edge with even brightness passes (reviewer probes: misaligned brick courses step
0.207 vs ~0.043, band ratio 0.004; diagonal stripes step 0.159 vs ~0.011, band ratio 0.03); mitigated by seamless sources, resize-only
derive and the owner's visual check on the sample sheet; a step-only override was rejected because joint-on-edge maps also have large
step ratios.

### 1.5 Rev 4.2: owner keeps both compare candidates; colour step-down
Owner sign-off 2026-11-03 keeps both candidates of the four compare groups (records in `cv2-16g/compare-surface-*.json`, `outcome`).
terrazzo-tiles (Poly Haven) failed `bytes_over_cap:color` at q85; with the step-down (q85 → q80 → q75 → q70 floor, cap 400 KiB unchanged) its
colour map fits at q80: 351,478 bytes, sha256 `10bdec8f…39dd`; its `gri` colourway fits at q85. Re-derive of the 83-product selection: 0
dropped, 0 near-duplicates; the colour, colourway and thumbnail shas of all 82 previously derived items are byte-identical to the rev 4.1
run, so the step-down changed nothing that already fit.

## 2. Owner signature and the frozen W1b set (2026-11-03)

### 2.1 Owner signature
The owner reviewed the sample sheet (names, tiers, prices, colourways), the compare sheets and the flagged items, and signed off on
2026-11-03. Verbatim (relayed by the orchestrator):

> "alternatifler de olsun, gördüklerimin hepsi çok güzel. terozza için image 400kb aşmış diyor o yüzden göremedim. yani hem alternatifler hem de diğeri olsun. üç konuyu da onaylıyorum. hepsi uygun"

Meaning: all 20 flagged items approved (judged scales, fabric scans used as looks, approximate buckets); names, tiers, prices and
colourways approved; both candidates of each compare group kept (rev 4.2; `cv2-16g/compare-surface-*.json` `outcome`). Signed selection:
`data/surface-selection-w1b.json` sha256 `ab7778352dcb6972f563699ec09f938d8a5d5f9014cc853c18f59cbbf81ad875` (94 entries, 83 accepted
products, 87 colourways, 11 rejected with reasons).

### 2.2 Generate, verify, render (Mac, offline)
- `generate --kind surface --set w1b --input ~/catalog-scratch/cv216-w1b/derive --scratch ~/catalog-scratch/cv216-w1b/set --repo <worktree>`:
  83 records, 506 objects, 168,659,494 bytes; set `data/surface-set-cv216-w1b.json` sha256
  `80de7dcb7901a51473699144588de84624e86ee686423837f032937d19d4c393`, verify-report sha256
  `4eda892160c2fb7016924046f1688f0a0bc8e82fbdd150438e4c1aac90482531` (`SURFACE_SET_PINS.w1b`); integrity gaps none; AO skipped on 23
  items (their zips carry no AO map).
- `verify --kind surface --set w1b --scratch ~/catalog-scratch/cv216-w1b/set`: ok, same set and verify-report shas, 83 records, 506 objects,
  168,659,494 bytes (every object re-hashed).
- `render --kind surface --set w1b`: 170 thumbnails (83 products + 87 colourways) re-rendered from the encoded maps, 170 matched, 0
  written.
- Upload plan (offline, `surfaceUploadPlanSha256`): sha256 `3394fa5f18343d8754c1906ebf09e9db69bf70b2c2ad4e0593eb2cea0488fa4f`, 506 objects;
  the server's `upload --upload-plan-sha256` must match it.
- No upload, no plan against any database (`plan` reads a DB snapshot; it runs on the server in §10 step 4).
