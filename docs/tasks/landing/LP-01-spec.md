Status: done locally (LP-01a+b app, LP-01c infra); push, PR and deploy await the owner

# LP-01 — Public landing site, VSL animatics, landing host (implementation spec)

Source: [`LP-01-handoff.md`](LP-01-handoff.md) (owner handoff, 2026-12-08). Decisions D1–D10 there are fixed. This spec says
how the handoff is built; where it deviates from the handoff the reason is given. Branch `feature/s3-landing` from
`origin/main` (`0f1eebb4`). No push, PR or deploy without the owner's go.

## 0. Owner answers (2026-12-08)

| Handoff §6 question                   | Answer                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Host name                             | `www.renoda.app` (`LANDING_HOST`; Caddy default stays `landing.invalid`)                          |
| Early access                          | `mailto:info@renoda.app` (no form, no storage)                                                    |
| Vendor panel at launch                | `PARTNER_URL` default `https://partner.renoda.app`                                                |
| EN copy approval, voice-over delivery | still open: EN copy marked for review; VO optional (silent animatic with captions until it lands) |

## 1. Split (three reviewable parts, one commit each)

| Part   | Scope                                                                                                  | Commit                                  |
| ------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| LP-01a | `apps/landing` static site: six pages, i18n, tokens, fonts, image slots, flags, README, content tests  | `feat(landing): …`                      |
| LP-01b | VSL animatic player, scene JSON ×6, VTT, MP4 swap, `export:animatic` dev script                        | `feat(landing): VSL animatic …`         |
| LP-01c | Docker build, Caddy landing site, compose/env, surface-matrix rows, Cloudflare steps in the deploy doc | `feat(infra): serve the landing host …` |

## 2. LP-01a — the static site

### 2.1 Package

`apps/landing` = `@keyif/landing`, `"type": "module"`, private.

- Runtime deps: `@fontsource-variable/bricolage-grotesque@5.3.0` (already locked), `@fontsource-variable/inter@5.3.0`
  (OFL-1.1, published 2026-07-19, older than pnpm's minimum release age; recorded in `THIRD_PARTY_NOTICES.md`: the web app
  does not self-host Inter, so this is a new third-party asset). These are CSS/woff2 assets bundled at build time, not runtime JS.
- Dev deps (all already in the lockfile at these versions): `vite@8.3.0`, `vitest@5.0.0`, `jsdom@20.0.3`,
  `typescript@5.9.3`, `sharp@0.35.4` (image variants, Apache-2.0), `playwright@1.63.0` (only the export script, §3.5).
- Scripts: `dev` (vite, port `LANDING_DEV_PORT` default **5303**, `strictPort`), `build` (`vite build`), `preview`
  (5303), `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `export:animatic`.

### 2.2 Build shape: pre-render into a generated Vite root

Vite's multi-page build needs real HTML files. The pages are rendered by plain TS functions (template literals, escaped
interpolation helper `h()`/`attr()`), not by a client framework:

```
apps/landing/
  site/            render code (Node side): pages/*.ts, layout.ts, shots.ts, flags.ts, i18n.ts, render.ts
  src/             browser code + CSS: main.ts (day/night, VSL bootstrap), vsl/*.ts, styles/*.css, i18n/{tr,en}.json,
                   vsl/<page>.<lang>.json, brand/*.svg
  public/          static files copied as-is: shots/ (owner drops files here), vsl/ (mp3, mp4, clips/), favicon
  .generated/      gitignored Vite root, rewritten on every config load
```

`vite.config.ts` calls `renderSite({ flags, outDir: '.generated' })` at config load:

1. Copies `public/` to `.generated/public/` and derives image variants there (§2.5).
2. Writes the six pages + `404.html` + `robots.txt` (+ `sitemap.xml` when indexing) into `.generated/`.
3. Vite: `root: '.generated'`, `publicDir: '.generated/public'`, `build.outDir: '../dist'`,
   `rollupOptions.input` = the seven HTML files, `assetsInlineLimit: 0` (CSP: no `data:` fonts/scripts), `base: '/'`.
   Pages reference `/@src/main.ts` through an alias to `../src` (outside root; `server.fs.allow` widened to the package).

In dev a small plugin re-runs `renderSite` when `site/**`, `src/i18n/**`, `src/vsl/*.json` or `public/**` changes and sends
a full reload. No `tsx`/second process needed: Vite bundles the config with its TS imports.

Output paths (extensionless canonical URLs). If `vite dev`/`vite preview` do not resolve `/studio` to `studio/index.html`
(checked in the first spike), the pages are emitted flat instead (`studio.html`, `en/vendors.html`), which Caddy's
`try_files {path} {path}/index.html {path}.html` also serves; the table then changes accordingly:

| Route         | File                    | hreflang pair |
| ------------- | ----------------------- | ------------- |
| `/`           | `index.html`            | `/en/`        |
| `/studio`     | `studio/index.html`     | `/en/studio`  |
| `/satici`     | `satici/index.html`     | `/en/vendors` |
| `/en/`        | `en/index.html`         | `/`           |
| `/en/studio`  | `en/studio/index.html`  | `/studio`     |
| `/en/vendors` | `en/vendors/index.html` | `/satici`     |

Every page: `<html lang>`, `<link rel=canonical>`, `hreflang` tr/en/x-default (x-default = TR), absolute URLs from
`LANDING_ORIGIN` (default `https://www.renoda.app`). A language switch in the header links to the same page in the other
language (`lang`/`hreflang` attributes on the link). Footer: © 2026 Renoda, links to the other two audience pages,
`info@renoda.app`.

### 2.3 Flags (build-time env, read in `site/flags.ts`, documented in `apps/landing/README.md`)

| Flag                      | Default                                             | Effect                                                                                                                                                         |
| ------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LANDING_SHOW_PRICING`    | `false`                                             | renders the pricing blocks (homeowner Plus/Pro, Studio); vendor page never has one                                                                             |
| `LANDING_CTA_MODE`        | `early-access`                                      | `app`: homeowner/Studio CTAs → `APP_URL`, vendor CTAs → `PARTNER_URL`, labels switch to the app copy                                                           |
| `LANDING_INDEXING`        | `false`                                             | `false`: `<meta name="robots" content="noindex, nofollow">` + `Disallow: /` robots.txt, no sitemap; `true`: no meta, `Allow: /`, `sitemap.xml` of the six URLs |
| `LANDING_ORIGIN`          | `https://www.renoda.app`                            | canonical, hreflang, OG URLs                                                                                                                                   |
| `APP_URL` / `PARTNER_URL` | `https://renoda.app` / `https://partner.renoda.app` | targets in `app` mode                                                                                                                                          |

Only `true`/`1`/`on` turn a boolean on; any other value is off. An unknown `LANDING_CTA_MODE` fails the build (typo guard).
URLs must be `https://` (build fails otherwise).

Early-access CTAs: `mailto:info@renoda.app?subject=<encoded>`; subjects TR `Erken erişim` / `Studio erken erişim` /
`Satıcı görüşmesi`, EN `Early access` / `Studio early access` / `Vendor call`.

### 2.4 Pages and copy

Layout, order, spacing and copy follow `design/{Main,Studio,Satici}.dc.html`; rebuilt as semantic HTML (`header`, `main`,
`section` with `aria-labelledby`, `footer`) and one CSS file per page theme on shared tokens. Tokens copied (not imported)
from `apps/web/src/styles.css`: `ink-*`, `emerald-*`, `copper-*`, `success-600`, plus the design's own warm values
(`#c9a27c` copper light, `#8a4f24` vendor accent, placeholder fills). Body Inter, headings Bricolage Grotesque Variable.

Copy deviations from the design (flag to the owner in the report):

- None. The design copy ships as is (D3). Open question for the owner: the buttons say "90 sn izle" / "60 sn izle" while the
  VSL scripts run ~62 s / ~60 s / ~50 s.
- Nothing says "ücretsiz/free", "satın al/buy", or names a competitor/vendor (test §2.7).

EN copy is a translation of the TR copy (owner review pending, listed in the report and the README).

Studio tools strip: the six words are a `<ul>` with decorative separators (`aria-hidden`). Day/Night toggle (homeowner
hero): two `<button aria-pressed>` in a `role="group"` labelled "Işık"/"Lighting"; the hero has both pictures (H1, H2)
stacked, the inactive one `hidden`; without JS the day image shows and the toggle is hidden (`.js` class on `<html>` set by
main.ts reveals it). The "212 × 92 cm · sığıyor" chip stays.

Pricing block (flag on): Plus 499 TL / Pro 999 TL (`/ay`, 200 / 400 kredi, 20 / 60 oda as in the design), Studio 2.499 TL
(1.500 kredi · 200 oda · tüm modlar), each with "KDV dahil" / "VAT included". EN: "499 TL / mo".

### 2.5 Image slots

Slot registry `site/shots.ts`: `{ id, page, ratio, width, height, label }` for H1–H8 (H8 = `H8-1`…`H8-6`), S1–S6, V1–V5,
taken from `design/Cekim.dc.html` (missing sizes inferred from the slot ratio at 1600 px wide; noted in the registry).

- Owner drops `public/shots/<ID>.(jpg|jpeg|png|webp|avif)`. At render time `sharp` writes into the generated public dir:
  `<ID>-<w>.avif`, `<ID>-<w>.webp`, `<ID>-<w>.jpg` for `w ∈ {width/2, width}` (never upscaled: capped at the source width),
  cached by source mtime+size in `node_modules/.cache/landing-shots` so dev reloads stay fast.
- Markup: `<picture>` with AVIF and WebP `<source srcset="… w/2w, … w" sizes=…>`, JPEG `<img>` fallback with `width`/`height`,
  `loading="lazy"` + `decoding="async"` (hero image: eager, `fetchpriority="high"`).
- Missing file → `<div class="shot shot--placeholder" role="img" aria-label="<label>">` with the ID and label visible; same
  aspect ratio, so the layout does not move when the file lands. Build never fails on a missing shot.
- OG image: when H1 exists, a 1200×630 cover crop `og/H1.jpg`; Studio uses S2→S1, vendor V2→V1 if present, else H1; if none,
  no `og:image` (title, description, `og:locale`, `twitter:card=summary_large_image` only when an image exists).
- Shots that §7 of the handoff bars (H8, S6 catalogue grids with the open-data items) are only the owner's to supply; the
  code never pulls catalogue images.

### 2.6 Browser code (`src/main.ts`)

≤ 3 kB gzip: sets `html.js`, wires the Day/Night toggle, and for each VSL slot dynamically imports the player (§3) only if
the slot is an animatic. No other JS. No analytics (D10), no third-party requests.

### 2.7 Tests (vitest, `apps/landing/test/`)

A separate `vitest.config.ts` rooted at the package (the Vite config's `.generated` root and render side effects must not
apply to tests). Each guard test is proven red once by injecting a forbidden term locally before it is committed green.

- `content.test.ts`: runs `renderSite` into a temp dir for every flag combination (pricing on/off × CTA mode × indexing)
  and greps the **emitted** `.html`, `.vtt`, `robots.txt` files and the six VSL JSON files; asserts no forbidden term (case-insensitive, Turkish-aware, word boundaries):
  `ücretsiz`, `free`, `satın al`, `buy`, `bedava`, plus a brand list (international planners/retailers and Turkish furniture
  retailers, and `ABO` / `Açık Katalog`). Vendor pages never contain `TL`, a digit followed by `TL`, or `₺`.
- `flags.test.ts`: pricing absent by default; with the flag 499/999/2.499 TL + "KDV dahil" appear on homeowner/Studio only;
  CTA mode `app` replaces every `mailto:`; indexing meta/robots/sitemap; invalid mode/URL throw.
- `pages.test.ts`: hreflang/canonical pairs, language switch targets, every slot ID placeholder present when
  `public/shots` is empty, `<picture>` with AVIF/WebP/JPEG + `srcset` when a fixture shot exists (tmp dir), aria-pressed
  toggle markup, no inline `style=` attributes or inline `<script>` without `type="application/json"` (CSP).

## 3. LP-01b — VSL animatics

### 3.1 Data

`src/vsl/<page>.<lang>.json` for homeowner, studio, vendor × tr, en, shape as in handoff §3.1, validated by a hand-written
type guard at render time (build fails on overlaps, gaps, `end <= start`, last `end != durationSec`, unknown `kind`/`move`,
unknown shot ID). Scenes follow the handoff §3.3 tables. Lifestyle scenes without a shot ID are `placeholder` with a short
label (e.g. "Lifestyle: person measuring an empty room"). Screen scenes reference `public/vsl/clips/<name>.(mp4|webm|jpg|png|webp)`
and fall back to a placeholder when missing. `title` scenes render the wordmark (and on the end card the CTA text).
`voiceover` is optional; used only if the file exists in `public/`.

### 3.2 Render-time output

- The slot markup is rendered at build time: 16:9 stage, every scene layer present in the DOM (first scene visible = the
  poster), a large play button, the control bar (`hidden` until JS runs), and the scene data inlined as
  `<script type="application/json">` (not executed, CSP-safe).
- WebVTT `vsl/<page>.<lang>.vtt` from `caption` + times, written to the generated public dir.
- If `public/vsl/<page>.<lang>.mp4` exists the slot is a plain `<video controls preload="none" poster=…>` with
  `<track kind="captions" srclang=… default>`; no JSON, no player import. Poster = the first scene's shot if it exists.

### 3.3 Player (`src/vsl/player.ts`, `src/vsl/timeline.ts`)

- `timeline.ts` (pure, unit-tested): `sceneAt(t)`, crossfade opacities for t (0.5 s overlap at boundaries), Ken Burns
  transform for a move and progress (`push-in` scale 1→1.08, `pull-out` 1.08→1, `pan-left/right` translateX ±4 % at
  scale 1.08), `toVtt(scenes)`, time formatting.
- `player.ts`: a `requestAnimationFrame` loop sets `opacity`/`transform` through CSSOM (allowed by the CSP). Clock = the
  voice-over `<audio>` `currentTime` when a voice-over exists, otherwise `performance.now()` deltas.
  `prefers-reduced-motion: reduce` (and live changes of it) → no transforms, hard cuts.
- Controls: play/pause (`aria-label` swaps), scrubber `<input type="range">` (step 0.1 s, `aria-valuetext` "0:12 / 1:02"),
  mute (only when a voice-over exists), fullscreen (only when the API exists). Space/K toggles play while the stage has
  focus; all controls are native buttons/inputs, ≥ 44 px. Captions burned in (`aria-hidden` – the VTT and the visible
  caption carry the same text; the caption element is `aria-live="off"`).
- Ends on the last frame with a replay state. Pauses when the tab is hidden.
- `?vsl-export=1` on a page URL: the first VSL slot fills the viewport, hides controls, autoplays muted from 0 and sets
  `document.documentElement.dataset.vslDone` at the end (used by the export script only; harmless otherwise).

### 3.4 Tests

`timeline.test.ts` (scene lookup at boundaries, crossfade sums, moves, reduced motion = identity, VTT text), `player.test.ts`
(jsdom: play/pause/scrub/end state, mute hidden without VO, keyboard toggle).

### 3.5 `pnpm --filter @keyif/landing export:animatic <page> <lang>`

`scripts/export-animatic.mjs` (dev only, not in the build): serves `dist/` with a tiny Node static server on a free port,
opens the page with `?vsl-export=1` in Playwright Chromium with `recordVideo` 1920×1080, waits for `vslDone`, saves
`out/animatic-<page>-<lang>.webm` and, when `ffmpeg` is on PATH, converts it to `.mp4` (H.264, yuv420p). Prints a clear
message if the Playwright browser is not installed (`pnpm --filter @keyif/landing exec playwright install chromium`).
`out/` is gitignored.

## 4. LP-01c — serving the landing host

### 4.1 Image

`infra/docker/web.Dockerfile`: copy `apps/landing/package.json`, install with
`--filter @keyif/web... --filter @keyif/landing...`, copy `apps/landing`, build args `LANDING_SHOW_PRICING`,
`LANDING_CTA_MODE`, `LANDING_INDEXING`, `LANDING_ORIGIN`, `APP_URL`, `PARTNER_URL` (empty = defaults), run
`pnpm --filter @keyif/landing build`, and `COPY --from=build /app/apps/landing/dist /srv/landing` in the runtime stage.
`infra/docker-compose.tunnel.yml` passes the build args and `LANDING_HOST` (+ `LANDING_INDEXING` for the header) to `web`.
`infra/.env.production.example` gets the commented block. `docker-compose.prod.yml` and `infra/Caddyfile` unchanged.

### 4.2 Caddy — a separate site block instead of a matcher inside `:80` (deviation)

The handoff asks for a host matcher at the top of the `:80` site. Caddy sorts directives (`map`, `header`, `redir` run
before any `handle`), so a landing `handle` there still gets the legacy `/vendor` → partner `redir` (when
`SURFACE_DEFAULT=consumer`), the site-level `X-Robots-Tag`/`X-Frame-Options` headers and the surface map. Changing those
existing matchers is exactly what the handoff §8 wants to avoid. Instead, `infra/Caddyfile.tunnel` gets its own site block,
placed **before** `:80`:

```caddyfile
http://{$LANDING_HOST:landing.invalid} {
	encode zstd gzip
	root * /srv/landing
	# hashed build output
	@hashed path /assets/*
	header @hashed Cache-Control "public, max-age=31536000, immutable"
	@html not path /assets/*
	header @html Cache-Control "no-cache"
	try_files {path} {path}/index.html {path}.html
	file_server
	handle_errors 404 { rewrite * /404.html; file_server { status 404 } }   # landing 404 page
	header {
		X-Content-Type-Options nosniff
		Referrer-Policy strict-origin-when-cross-origin
		X-Frame-Options DENY
		Content-Security-Policy "default-src 'self'; img-src 'self' data:; media-src 'self'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'; object-src 'none'"
		Permissions-Policy "camera=(), microphone=(), geolocation=()"
	}
	# X-Robots-Tag noindex unless LANDING_INDEXING is on (same value as the build arg)
}
```

The `:80` block is untouched, so every other host behaves byte-for-byte as before; the landing host never reaches the
surface map, the API, `/docs`, the SPA or the SEO routes, and never gets `X-Renoda-Surface`. `/api/*`, `/docs*`, `/admin*`,
`/vendor*`, `/p/*`, `/v/*` answer the landing 404 page because no such files exist under `/srv/landing`; an explicit
`error @blocked 404` for these prefixes (handled by `handle_errors`, so the body is the landing 404 page) is added anyway so
a future file cannot shadow them. Compose passes `${LANDING_HOST:-landing.invalid}` so an empty `LANDING_HOST=` in the env
file never turns the site address into a bare `http://` that would swallow `:80`; the surface test validates that case. Caddy picks the more
specific host site over the `:80` catch-all for the same listener.

### 4.3 Surface test

`infra/test/surface-matrix.sh`: mount a fixture landing dir (`index.html` = `LANDING-PAGE`, `studio/index.html`,
`satici/index.html`, `en/index.html`, `404.html`, `assets/a.js`) as `/srv/landing`; new profile `landing` = the `switch`
settings + `LANDING_HOST=www.renoda.app`: landing `/`, `/studio`, `/satici`, `/en/` → 200 landing with the CSP and
`no-cache`; `/assets/a.js` → immutable; `/api/v1/health`, `/admin`, `/vendor`, `/vendor/products`, `/p/x`, `/docs`,
`/robots.txt`-is-the-landing-one checks, `/nope` → 404 landing page; the stub API never sees a request from the landing host;
and the existing `consumer_host`, `admin_host`, `partner_host`, `mobile_app` rows still pass in that profile. The `unset`
profile keeps its rows (landing host unset = `landing.invalid`, which is just another host → SPA).

### 4.4 Docs

`docs/ops/deploy-ai-server.md` §1b holds the owner's steps (Turkish). The order is the one that matters: (1) server first,
`LANDING_HOST=www.renoda.app` and the normal deploy, verified with a Host-header request against `web` (landing page;
`/api/v1/health` 404); (2) Access: no application covers `www` (a wildcard one gets a `www` Bypass/Everyone app); (3) only
then the tunnel public hostname `www` → `HTTP web:80`, _Protect with Access_ off; (4) Cloudflare injectors off for `www`
(Web Analytics, Zaraz, Email Obfuscation, Rocket Loader), Always Use HTTPS on; (5) checks, including the trailing-dot host.
Rollback in reverse: delete the tunnel hostname first, then empty `LANDING_HOST` and redeploy. `SEO_INDEXING` stays off;
`LANDING_INDEXING` is separate.

## 5. Checks before each commit

`pnpm lint`, `pnpm typecheck`, `pnpm --filter @keyif/landing test`, `pnpm --filter @keyif/landing build` with default and
all-on flags; LP-01c: `infra/test/surface-matrix.sh` (Docker, own containers only). Full `pnpm test` once at the end.
Real-build CSP check: serve the real `dist` from a throwaway `caddy:2` container with `infra/Caddyfile.tunnel` (own
container name, random local port) and load all six pages in Playwright Chromium: no CSP violation, no off-origin request,
the toggle and the animatic work. Lighthouse (mobile) on the same served pages. Chromium is installed with
`playwright install chromium` (no `--with-deps`, no sudo); if it cannot run, Lighthouse/export are reported as unverified.
Dockerfile check: `docker build -t lp01-test …` only (never the `renoda/web:local` tag, never the tunnel compose file).
No dev infra, no database, no Redis, no bucket.

## 6. Follow-ups (not in this task)

App rebrand to the new wordmark; waitlist form with KVKK notice; real shots and VSL footage; apex/`app.` host decision;
turning on `LANDING_INDEXING` at launch.

## 7. Architect review (2026-12-08): APPROVE WITH CHANGES — accepted

1. Rollout/rollback order and Cloudflare features: §4.4 updated.
2. Vite: flat output files (spike confirmed: `/studio` → `studio.html` in dev and preview, a directory index is not
   resolved), `appType: 'mpa'`, absolute `publicDir`, `build.emptyOutDir: true`, alias `/_src/` (not the reserved `/@`
   prefix space). The spike asserts page content, not status.
3. Caddy block as implemented: no one-line `handle_errors`; `handle_errors` with `@404 expression {err.status_code} == 404`
   (portable across Caddy 2.x); `@blocked path /api/* /docs /docs/* /admin /admin/* /vendor /vendor/* /p/* /v/*` (not
   `/vendor*`, which would match `/vendors`); `X-Robots-Tag` set by an expression on `{$LANDING_INDEXING:false}`, compose
   passes `LANDING_INDEXING: ${LANDING_INDEXING:-false}`; test rows prove the headers and CSP on the 404 response too.
4. Content guard: Unicode-aware boundaries (`(?<![\p{L}\p{N}])`, `u` flag) with Turkish suffix prefixes, case folded with
   explicit `toLocaleLowerCase('tr')`/`('en')`; additionally grep the real `dist/` (HTML, JS, VTT) after `vite build`.
5. Surface test: `--dump` diff of origin/main's Caddyfile vs the new one for all five existing profiles (must be identical);
   new `landing`/`landing404` result kinds and a `csp=` check; a `www.renoda.app` row in `unset` expecting the SPA (today's
   behaviour); a static assertion that compose uses `${LANDING_HOST:-landing.invalid}` (only compose protects against an
   empty value; `docker run -e LANDING_HOST=` bypasses it, stated in the Caddyfile comment).
6. Shots: `public/shots/` is committed (with a README; licence of every delivered shot recorded there when it lands);
   `apps/landing/.generated` and `apps/landing/out` added to `.dockerignore`. Empty flag values = unset (tested). The landing
   build runs after the web build in the Dockerfile so flag changes keep the web layer cache. Trade-off stated in the README:
   a landing build failure (e.g. a mistyped `LANDING_CTA_MODE`) now fails the web image build. `playwright` is a dev
   dependency of the build stage only (the npm package downloads no browser); nothing of it reaches the runtime image.
7. Accessibility: a `<details>` transcript under every animatic (from the scene JSON), the keyboard handler ignores events
   from buttons/inputs, skip link and visible `:focus-visible` styles.
8. CSP: brand SVGs checked for `<style>`/`style=` in the pages test; aspect ratios come from classes only.
9. Inter: lockfile entry matches `@fontsource-variable/inter@5.3.0`; recorded in `THIRD_PARTY_NOTICES.md`.
10. eslint/prettier ignore `apps/landing/.generated/**` and `apps/landing/out/**`; `apps/landing/scripts/*.mjs` gets Node
    globals. Root `pnpm dev` now also starts the landing on 5303. `/shots/*` and `/vsl/*` are `no-cache` (ETag revalidation).
11. D6: "İçinde dolaş / Müşterin evin içinde gezsin" refers to the shipped walk mode, not the planned baked-light walkthrough;
    raised with the owner in the report.

## 8. Code review (2026-12-08) — accepted

- Player: a clip shorter than its scene holds its last frame (no restart loop); scrubbing back after the voice-over ended
  restarts it; on the first play the hidden scene layers switch their images to eager loading and clips to `preload=auto`
  (lazy images in `display:none` layers never load). Export mode is muted (Playwright records no audio; mux the VO with
  ffmpeg).
- Pan travel is ±1.75 % at scale 1.08 (not ±4 % as §3.3 said: at 1.08 a larger pan shows the frame edge).
- Keyboard: the native play button, scrubber and buttons are the keyboard path; Space/K also work once the stage has focus
  (a click on the stage focuses it and toggles playback). No extra tab stop (an unlabelled focusable region failed axe).
- Dev server: only `src/vsl/*.json` and `public/**` trigger a re-render (site code and copy are config dependencies, Vite
  restarts on those); renders are serialised.
- Shots: EXIF orientation respected, never upscaled in either direction, cache key includes slot size and encoder settings.
- Validation: null scenes and a `tools` title outside the Studio page fail the build. Export script: 400 on malformed
  URLs, fails fast without an animatic, always closes browser and server.
- Tests added: Day/Night assertion on the shot element, export `vslDone`, visibility pause, eager loading, VO restart and
  clock snap, short clip, reduced motion.

## 9. Security review (2026-12-08) — accepted

No blockers. The landing site also answers its fully qualified name (`www.renoda.app.`), so a trailing-dot Host cannot
fall through to `:80`; surface-matrix rows cover port, case and trailing-dot variants. §1b gained the wildcard/DNS checks,
Zaraz, Always Use HTTPS and the rollback order for the Bypass app. Booleans are documented lowercase (Caddy's check is
case-sensitive and fails safe to noindex). **Pre-existing, out of scope (owner follow-up):** `m.renoda.app.` (trailing dot)
already bypasses the mobile host's sign-up and `/docs` blocks on `origin/main`; the same two-address fix applies to every
host-matched rule in `:80`, a separate change.

## 10. Owner answers (2026-12-08, after implementation)

1. "90 sn izle" / "60 sn izle" stay as designed.
2. The walkthrough copy means the shipped walkthrough. The baked-light walkthrough is the next increment.
3. Voice-over: ElevenLabs or the owner, depending on the context.
4. Icon colour: the handoff's `#2F5D46` is correct; `public/brand/renoda-icon.svg` was changed from the Drive file's `#47664a`.
5. EN copy approved. Lighthouse, push, PR and deploy authorised (2026-12-08).
