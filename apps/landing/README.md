# @keyif/landing — Renoda public landing pages

Static site for the public landing host (`www.renoda.app`, Caddy `LANDING_HOST`): one page per audience, TR (default) and EN,
each with a VSL slot that plays a storyboard animatic until the real video exists. Spec: `docs/tasks/landing/LP-01-spec.md`;
owner handoff: `docs/tasks/landing/LP-01-handoff.md`.

| Route                    | Page                          |
| ------------------------ | ----------------------------- |
| `/`, `/en/`              | Homeowners                    |
| `/studio`, `/en/studio`  | Interior designers (Studio)   |
| `/satici`, `/en/vendors` | Vendors (never shows a price) |

```sh
pnpm --filter @keyif/landing dev        # http://localhost:5303 (LANDING_DEV_PORT), re-renders on change
pnpm --filter @keyif/landing build      # dist/
pnpm --filter @keyif/landing preview    # serves dist/ on 5303
pnpm --filter @keyif/landing test
pnpm --filter @keyif/landing export:animatic vendor tr   # dev only: out/animatic-vendor-tr.(webm|mp4)
```

No database, Redis, bucket or API. No runtime JavaScript dependency, no analytics, no third-party request (fonts are
self-hosted). The only script is `src/main.ts` (Day/Night toggle, VSL player loader).

## How it is built

`site/` renders the pages at build time (plain TS template functions, strings from `src/i18n/{tr,en}.json`) into the
generated Vite root `.generated/`; Vite bundles `src/styles/site.css` and `src/main.ts` (referenced as `/_src/…`) and copies
the generated public dir. Pages are flat files (`studio.html`, `en/vendors.html`): `vite dev`/`preview` and Caddy's
`try_files {path} {path}.html` serve them at extensionless URLs.

Everything must work under the landing CSP `default-src 'self'; img-src 'self' data:; media-src 'self'`: no inline
`style=`/`<style>`, no inline script except `type="application/json"` data, nothing inlined as `data:` (`assetsInlineLimit: 0`).

## Build-time flags

Set as environment variables (Docker build args in `infra/docker/web.Dockerfile`; a `.env` in this folder works locally).
Empty means unset.

| Flag                      | Default                                             | Effect                                                                                                                                                                                  |
| ------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LANDING_SHOW_PRICING`    | `false`                                             | renders the pricing blocks (homeowner Plus/Pro, Studio). Off until paid plans open (D8).                                                                                                |
| `LANDING_CTA_MODE`        | `early-access`                                      | `early-access`: every CTA is `mailto:info@renoda.app` with a per-page subject. `app`: homeowner/Studio CTAs open `APP_URL`, vendor CTAs `PARTNER_URL`. Any other value fails the build. |
| `LANDING_INDEXING`        | `false`                                             | `false`: `noindex` meta, `Disallow: /` robots.txt, no sitemap. `true`: indexable, `sitemap.xml`. Caddy reads the same variable for `X-Robots-Tag`.                                      |
| `LANDING_ORIGIN`          | `https://www.renoda.app`                            | canonical, hreflang and Open Graph URLs                                                                                                                                                 |
| `APP_URL` / `PARTNER_URL` | `https://renoda.app` / `https://partner.renoda.app` | CTA targets in `app` mode (must be `https://`). In `infra/.env.production` they are `LANDING_APP_URL` / `LANDING_PARTNER_URL`.                                                          |

`true`, `1` and `on` turn a boolean on. Trade-off: the landing is built inside the web image, so a landing build error
(e.g. a mistyped `LANDING_CTA_MODE`) fails the whole web image build.

## Images (`public/shots/`)

Drop `<ID>.(jpg|jpeg|png|webp|avif)` (IDs H1–H8-6, S1–S6, V1–V5, registry and sizes in `site/shots.ts`). The build writes
AVIF, WebP and JPEG at full and half width (never upscaled) and a `<picture>` with `srcset`; the original is not shipped.
Missing files render a labelled placeholder of the same aspect ratio. `H1` (or `S2`/`S1`, `V2`/`V1` per page) also becomes the
1200×630 Open Graph image. Red-tagged shots must be real Renoda output; record the licence of every file in
`public/shots/README.md`.

## VSL animatics

Scripts: `src/vsl/<homeowner|studio|vendor>.<tr|en>.json` (scenes with `start`/`end`, `visual`, `caption`, `vo`), validated at
build time (no gaps or overlaps, known shot IDs, kinds and moves). Visual kinds: `shot` (an image slot), `screen` (a clip in
`public/vsl/clips/<ref>.(mp4|webm|webp|jpg|png)`, else its fallback `shot`, else a placeholder), `title` (`wordmark`, `tools`,
`end` card with the CTA text), `placeholder` (lifestyle footage not shot yet). Moves: `none`, `push-in`, `pull-out`,
`pan-left`, `pan-right`.

- Captions are burned in and also written to `vsl/<page>.<lang>.vtt`; every slot has a transcript (`<details>`).
- `prefers-reduced-motion`: hard cuts, no Ken Burns.
- Voice-over: put the export at the script's `voiceover` path (e.g. `public/vsl/homeowner.tr.mp3`); it becomes the clock and a
  mute button appears. Without it the animatic runs silent.
- Real video: `public/vsl/<page>.<lang>.mp4` turns the slot into a plain `<video>` with the VTT captions; the animatic and its
  player are no longer loaded.

## Owner decisions (2026-12-08)

- The "90 sn izle" / "60 sn izle" buttons stay as designed, even though the scripts run ~62 s / ~60 s / ~50 s.
- "İçinde dolaş / Müşterin evin içinde gezsin" refers to the shipped walkthrough. The baked-light walkthrough comes in a
  later increment; do not claim it before then (D6).
- Voice-over comes from ElevenLabs or the owner's own voice, depending on the page. Drop the export at the script's
  `voiceover` path.
- Brand colours: icon `#2F5D46` (the handoff value; the Drive file had `#47664a`), wordmark `#3B2A20`.

## Open for the owner

- EN copy is a translation of the TR design copy, not yet reviewed.
