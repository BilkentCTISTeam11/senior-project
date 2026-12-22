# S2 — New brand mark across web, mobile and e-mail

Supersedes the wordmark in `RENODA-logo.md` (uppercase outlined RENODA with a copper dot). ClickUp z8tj1hwxrg.
Branch `feature/s2-brand`, based on local `origin/main` `0f1eebb4d` (contains `732dccdc`; `git fetch` was not possible
from this session).

## Inputs

`assets/brand/` (repo root) holds the owner's files verbatim (copied from the handoff). A root path, not `docs/`, so
that CI (`.github/scripts/classify-changes.sh`) runs every job when only these files change and the equality tests
catch drift:

- `renoda-wordmark.svg`: lowercase "renoda", one `evenodd` path, viewBox `497 427 840 208`, fill `#3B2A20`.
- `renoda-wordmark-light.svg`: the same path, fill `#F7F4EF`.
- `renoda-icon.svg`: the pictogram (rounded blob with an inner slot), one `evenodd` path, viewBox `111 389 334 323`,
  fill `#2F5D46` (the handoff file was `#47664a`, the app green; the owner switched back to `#2F5D46` in Revision 1
  below; theme tokens stay as they are).

These files are the single truth. Code that embeds the path data is checked against them by tests.

## Decisions

1. **Colour by `currentColor`.** The web component keeps `fill="currentColor"`, so every call site keeps its colour
   (customer header `text-emerald-600`, auth pages `text-ink-950`, admin header white on ink). The light file is the
   same path, so no separate light variant is needed. No new colour token (the brand brown `#3B2A20` has no token;
   raised with the owner, not added).
2. **`size` = full height** (ascender to baseline; the x-height is about 71 % of it). The heights are chosen so the
   new mark has about the visual weight of the old one: `sm 18`, `md 24`, `lg 30`, `xl 40` px. Width =
   height × 840 / 208. Verified by rendering at the real call sites.
3. **`mono`** stays in the API as a documented no-op (the new wordmark has no accent), so callers keep compiling.
   `label` (default `Renoda`) and `className` unchanged. `role="img"` + `aria-label` unchanged.
4. **Path data** is copied by script from the brand files, never retyped. Web and mobile each hold a constant with
   the `d` string, the viewBox and `fillRule="evenodd"` (without it the counters of e, o, d, a fill solid). A unit
   test in each app reads the brand file and asserts equality.
5. **E-mail stays text.** Inline SVG is stripped by Gmail and Outlook, and a hosted PNG is blocked by default in many
   clients and cannot be shown to render "reliably" from here. The mail header `Renoda` text and the snapshots stay
   unchanged.
6. **SEO pages:** `apps/api/src/catalog/seo-pages.ts` shows no Renoda logo (only vendor logos and the `SITE_NAME`
   text in titles/JSON-LD). No change.

## Changes

### Web (`apps/web`)

- `src/components/brand/RenodaLogo.tsx`: rewrite. One `<svg viewBox="497 427 840 208">` with one
  `<path fill="currentColor" fillRule="evenodd" d={WORDMARK_PATH}>`. API: `size`, `mono` (no-op), `className`,
  `label`. Export the path/viewBox constants for the test.
- `src/components/brand/RenodaLogo.test.tsx`: rewrite (role/label, height/width per size, `currentColor`,
  `evenodd`, path equals `assets/brand/renoda-wordmark.svg`, `mono` does not change the output,
  custom label).
- `public/favicon.svg`: the icon centred on a cream (`#f7f4ef`) rounded square, square viewBox, so it reads on light
  and dark browser tabs.
- `public/apple-touch-icon.png`: 180 × 180, opaque cream background, icon about 70 % (rendered from the SVG).
- `index.html`: add `<link rel="apple-touch-icon" href="/apple-touch-icon.png" />`. There is no web manifest; none
  is added. `theme-color` unchanged.
- Call sites unchanged (AppLayout desktop/phone, VendorLayout, AdminLayout, GuestGate, ProfilePage, auth pages,
  partner landing, invite pages).

### Mobile (`apps/mobile`)

- `assets/brand/` (new, PNG, rendered from the brand files):
  - `icon.png` 1024 × 1024, opaque cream background, icon about 62 % (iOS needs no alpha).
  - `adaptive-icon.png` 1024 × 1024, transparent, icon in the centre 52 % (inside the Android 66 % safe zone).
  - `adaptive-icon-monochrome.png` the same, solid black (Android 13 themed icons).
  - `splash-icon.png` 1024 × 1024, transparent, icon filling the canvas.
- `app.config.ts`: `icon`, `android.adaptiveIcon` (`foregroundImage`, `monochromeImage`, `backgroundColor
  '#f7f4ef'`), and the `expo-splash-screen` plugin (`image`, `imageWidth 120`, `resizeMode 'contain'`,
  `backgroundColor '#f7f4ef'`).
- `src/ui/brandPaths.ts` (new): icon and wordmark path/viewBox constants.
- `src/ui/BrandMark.tsx`: render the icon (emerald-600) with `react-native-svg` instead of the "K" tile; still hidden
  from accessibility. Add `RenodaWordmark` (`height`, `color`, `accessibilityLabel`), `accessibilityRole="header"`
  where used as a title.
- `src/app/(tabs)/index.tsx`: header = `BrandMark` + `RenodaWordmark` (ink-950, height 24) in place of the bold
  `Renoda` text. Accessibility sits on a wrapping `View` (`accessible`, `accessibilityRole="header"`,
  `accessibilityLabel={t('app.name')}`); the `Svg` itself is hidden from accessibility, so the title is still announced
  as a heading on iOS and Android. A logo no longer scales with Dynamic Type; acceptable for a logo.
- Asset paths in `app.config.ts` are written `./assets/brand/...` (relative to `apps/mobile`).
- Tests: `src/__tests__/brandMark.test.tsx` (paths equal `assets/brand/*.svg`, evenodd), `tabs.test.tsx`: the
  Discover case is split out and finds the title by role `header` and name `Renoda` (the other tabs keep text).
- `src/app/dev/ui.tsx` renders `BrandMark` too; it picks up the new icon without changes.

### Not changed

- E-mail templates and snapshots (decision 5). SEO pages (decision 6). Bundle ids, slugs, schemes.
- `docs/tasks/branding/RENODA-logo.md` and its screenshots stay as history; a note at its top points here.

## Raster generation

PNG files are rendered with the `sharp` that is already in the lockfile (transitive, not added as a dependency) by a
throwaway script outside the repo. Each output is opened and inspected. Re-render with the same script if the brand
files change (script in the appendix).

## Verification

- `pnpm lint`, `pnpm typecheck`, web `vitest` (RenodaLogo and any test that touches the header), mobile `jest`
  (brand + tabs), api mail tests unchanged and green.
- `grep` for the old wordmark (`strokeMiterlimit`, `copper-500` in the logo, `Distinctive detail`, the old favicon
  paths): none left outside `docs/` history.
- Visual: web dev stack (API 3202, web 5302, `keyif_s2`) screenshots of the customer header (desktop and phone),
  vendor/admin header (light and dark), login page, saved in `docs/tasks/branding/screenshots/s2/`.
- Mobile: `expo prebuild --no-install --clean` for Android and iOS on this Linux host (checks config and icon
  generation; an Xcode build is not possible here), then remove generated `ios/` and `android/` (gitignored) and
  revert any `package.json` change.

## Appendix: render script

Run from the repo root (writes `apps/web/public/favicon.svg`, `apps/web/public/apple-touch-icon.png` and
`apps/mobile/assets/brand/*.png`):

```sh
node render-brand-assets.mjs "$PWD/node_modules/.pnpm/sharp@0.35.4_@types+node@22.20.2/node_modules/sharp" \
  "$PWD/assets/brand" "$PWD/apps/web/public" "$PWD/apps/mobile/assets/brand"
```

```js
// Renders the S2 brand rasters from the owner's SVG files.
// Usage: node render-brand-assets.mjs <sharp-module-dir> <brand-files-dir> <web-public-dir> <mobile-assets-dir>
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [sharpDir, brandDir, webPublic, mobileAssets] = process.argv.slice(2);
const sharp = createRequire(import.meta.url)(sharpDir);

const CREAM = '#f7f4ef';
const GREEN = '#2F5D46';

function readPath(file) {
  const svg = readFileSync(join(brandDir, file), 'utf8');
  const viewBox = svg.match(/viewBox="([^"]+)"/)[1];
  const d = svg.match(/ d="([^"]+)"/)[1];
  return { viewBox, d };
}

const icon = readPath('renoda-icon.svg');
const [, , vbW, vbH] = icon.viewBox.split(' ').map(Number);

/** An SVG of `size` px with the icon centred in a box `ratio` of the canvas; optional background. */
function iconSvg({ size, ratio, fill = GREEN, background, radius = 0 }) {
  const box = size * ratio;
  const scale = box / Math.max(vbW, vbH);
  const w = vbW * scale;
  const h = vbH * scale;
  const x = (size - w) / 2;
  const y = (size - h) / 2;
  const r = (n) => Math.round(n * 1000) / 1000;
  const bg = background ? `<rect width="${size}" height="${size}" rx="${radius}" fill="${background}"/>` : '';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Renoda">` +
    bg +
    `<svg x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" viewBox="${icon.viewBox}">` +
    `<path fill="${fill}" fill-rule="evenodd" d="${icon.d}"/></svg></svg>\n`
  );
}

async function png(svg, out, { flatten } = {}) {
  const size = Number(svg.match(/width="(\d+)"/)[1]);
  // Rasterise at 4x and downsample for clean edges.
  let img = sharp(Buffer.from(svg), { density: 288 }).resize(size, size);
  if (flatten) img = img.flatten({ background: CREAM }).removeAlpha();
  await img.png({ compressionLevel: 9 }).toFile(out);
  const meta = await sharp(out).metadata();
  console.log(out, `${meta.width}x${meta.height}`, `channels=${meta.channels}`, `alpha=${meta.hasAlpha}`);
}

mkdirSync(mobileAssets, { recursive: true });

// Web: vector favicon on a cream tile (reads on light and dark tabs), opaque apple touch icon.
writeFileSync(join(webPublic, 'favicon.svg'), iconSvg({ size: 32, ratio: 0.78, background: CREAM, radius: 7 }));
await png(iconSvg({ size: 180, ratio: 0.7, background: CREAM }), join(webPublic, 'apple-touch-icon.png'), { flatten: true });

// Mobile.
await png(iconSvg({ size: 1024, ratio: 0.62, background: CREAM }), join(mobileAssets, 'icon.png'), { flatten: true });
await png(iconSvg({ size: 1024, ratio: 0.52 }), join(mobileAssets, 'adaptive-icon.png'));
await png(iconSvg({ size: 1024, ratio: 0.52, fill: '#000000' }), join(mobileAssets, 'adaptive-icon-monochrome.png'));
await png(iconSvg({ size: 1024, ratio: 0.96 }), join(mobileAssets, 'splash-icon.png'));
```

## Revision 1 (2026-12-08, owner)

- **Icon colour `#2F5D46`** (the icon's original colour) instead of `#47664a`. `assets/brand/renoda-icon.svg` is
  recoloured; favicon, apple touch icon and mobile icon/splash PNGs re-rendered (script `GREEN = '#2F5D46'`). The
  colour is a brand constant (`ICON_COLOR` in web `RenodaLogo.tsx` and mobile `BrandMark.tsx`), not a theme token;
  tests check it equals the brand file. The wordmark keeps following the text colour (`#47664a` in the customer
  header).
- **Icon in the web headers.** New `RenodaIcon` (same size scale, `aria-hidden`, `tone="current"` for dark headers)
  before the wordmark in the customer header (desktop `lg`, phone `md`), vendor header and admin header (white on
  ink). Auth pages keep the wordmark alone.

## Revision 2 (2026-12-08, owner)

- Both greens `#2F5D46`: the customer header (desktop and phone) draws the wordmark in `ICON_COLOR` (inline
  `style`, no new token) instead of `text-emerald-600`, so icon and wordmark match. Other headers unchanged.

## Results (2026-12-08)

- `pnpm lint` and `pnpm typecheck`: clean.
- Web vitest: 7559 passed; 2 perf tripwires (`src/buildings/buildingPerf*.test.ts*`) failed under a load average of
  ~27 from parallel sessions and passed when re-run alone (36/36). Mobile jest: 3511 passed; `homeStairs.test.tsx`
  timed out under the same load and passed alone (38/38). API mail tests 17/17, snapshots unchanged.
- Screenshots (`screenshots/s2/`, seeded `keyif_s2`, API 3202, web 5302, 2x): customer header desktop/phone, vendor
  header (light), admin header (dark), login, favicon + apple touch icon on light and dark tab backgrounds.
- `expo prebuild --no-install --clean` (Linux): finished; generated the iOS 1024 app icon, Android launcher/round/
  foreground/monochrome mipmaps and splash resources (`#f7f4ef`); `package.json` unchanged; `ios/`, `android/` removed.
  No Xcode or Gradle build was run on this host. The in-app Discover header was checked by unit tests only, not by a
  device screenshot.
- Independent architect review (4 blocking points, all applied) and code review (no blocking, nits 1–3 applied).
