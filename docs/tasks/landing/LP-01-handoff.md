# LP-01 — Public landing pages, VSL animatics and the landing host

Handoff for Claude Code (written 2026-12-08). Owner: the project owner (see `AGENTS.md`). Repo: `BilkentCTISTeam11/senior-project`, base `origin/main`
(`732dccdc`, 2026-12-05). Follow `AGENTS.md`: spec → architect review → implement → reviewers → checks → local commit.
**No push, PR or deploy without the owner's explicit go.** Talk to the owner in Turkish; this spec is English per repo
convention.

Everything in this bundle:

| Path                                                                                    | What                                                  |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `LP-01-landing-and-vsl-handoff.md`                                                      | this file                                             |
| `design/Main.dc.html`                                                                   | Homeowner page (TR) — visual reference                |
| `design/Studio.dc.html`                                                                 | Interior designer page (TR) — visual reference        |
| `design/Satici.dc.html`                                                                 | Vendor page (TR) — visual reference                   |
| `design/Cekim.dc.html`                                                                  | Shot list: every image slot, its ID, size and framing |
| `brand/renoda-wordmark.svg`, `brand/renoda-wordmark-light.svg`, `brand/renoda-icon.svg` | Logo files (from the owner's Drive)                   |

The `.dc.html` files are Claude Design artboards. They use a small runtime (`<x-dc>`, `{{holes}}`, `<sc-if>`), so do not
ship them: read them for layout, spacing, copy and tokens, and rebuild the pages as plain static HTML. `/_blob/…`
image URLs in them are the logo files above.

---

## 0. Decisions already taken (do not change)

| #   | Decision                                                                                                                                                                                                           | Source                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| D1  | Three separate landing pages, one per audience: homeowner, interior designer ("Studio"), vendor. Each has its own VSL.                                                                                             | owner, 2026-12-07                               |
| D2  | TR and EN. TR is the default.                                                                                                                                                                                      | owner                                           |
| D3  | Little text, image-led. The design canvas is the reference.                                                                                                                                                        | owner                                           |
| D4  | No competitor or vendor brand names anywhere.                                                                                                                                                                      | owner                                           |
| D5  | In-app purchase is **not** open: never say "satın al / buy". Buyers message vendors.                                                                                                                               | owner                                           |
| D6  | Photoreal render runs on desktop only. Baked-light walkthrough is planned, **not** shipped: do not claim it.                                                                                                       | owner                                           |
| D7  | User prices are fixed TL list prices, VAT included: Plus **499 TL**, Pro **999 TL**, Studio **2.499 TL** per month. Credits: Plus 200, Pro 400, Studio 1.500.                                                      | owner + `gelir-modeli.md`                       |
| D8  | Prices and the word "ücretsiz/free" stay **out** of public content until the company is incorporated and paid plans open (revenue model, "Bot'lar için"). Pricing blocks are built but hidden behind a build flag. | `gelir-modeli.md`                               |
| D9  | Vendor prices are never shown on the site; they are given one-to-one.                                                                                                                                              | `gelir-modeli.md`                               |
| D10 | No analytics until launch; cookieless after (subdomains plan D8).                                                                                                                                                  | `docs/architecture/subdomains-partner-admin.md` |

## 1. The problem with today's domain (read before building)

`renoda.app` is the consumer SPA **behind Cloudflare Access** (invited e-mails only); `m.renoda.app` serves the phone
app; `partner.` and `admin.` are planned and also go behind Access (`docs/ops/deploy-ai-server.md`,
`docs/architecture/subdomains-partner-admin.md`). So:

- A public landing page cannot live on `renoda.app` today without punching holes in Access around the SPA.
- Every "try the app" link to `renoda.app` or `partner.renoda.app` is a dead end for the public.

Therefore:

- **Landing host:** a new public hostname, default **`www.renoda.app`**, configurable as `LANDING_HOST`. Whether the apex
  later becomes the landing and the app moves to `app.renoda.app` is a launch decision for the owner, **out of scope**.
- **CTAs until launch:** "Erken erişim iste / Request early access" → `mailto:info@renoda.app?subject=…` (subject per
  page). Vendor page: "Görüşme ayarla / Book a call" → mailto. One switch, `LANDING_CTA_MODE=early-access|app`, swaps
  every CTA to the app URLs at launch (`APP_URL`, `PARTNER_URL`). No form and no database: a waitlist form needs a
  KVKK notice and storage; propose it as a follow-up if the owner wants it.

## 2. Part A — the static site

### 2.1 Shape

- New workspace package `apps/landing` (`@keyif/landing`). Vite, multi-page build, plain HTML + CSS + a little TS. No
  React, no router, no runtime dependencies beyond the VSL player (Part B).
- Routes: `/` (homeowner), `/studio`, `/satici`; English under `/en/`, `/en/studio`, `/en/vendors`. Each page has
  `hreflang` alternates and a language switch that keeps the page.
- Strings in `apps/landing/src/i18n/{tr,en}.json`, built into each page at build time (no client-side i18n).
  EN copy: translate the TR design copy; mark it for the owner's review in the PR description.
- Fonts self-hosted like the web app (`@fontsource-variable/bricolage-grotesque`, Inter). No Google Fonts request.
- Tokens: reuse the values in `apps/web/src/styles.css` (`ink-*`, `emerald-*`, `copper-*`). Logo files above are the
  brand marks; wordmark colour `#3B2A20`, icon `#2F5D46`.

### 2.2 Pages (structure; exact layout in `design/`)

**Homeowner `/`**: header (wordmark, CTA) → hero (H1 + one line + 2 CTAs) → big hero image with a working **Day/Night
toggle** (swaps H1 ↔ H2) and a "212 × 92 cm · sığıyor" chip → VSL player → 3 steps (H3, H4, H5) → before/after (H6,
H7) → 4 feature tiles → catalog grid (H8 ×6) → [pricing, hidden] → final CTA → footer with links to the other pages.

**Studio `/studio`** (dark): header (light wordmark + "Studio") → split hero (S1) → tools strip → VSL → bento (S2, S3,
S4, S5, S6) → [Studio pricing, hidden] → final CTA.

**Vendor `/satici`**: header → hero (H1 + store → home pair V1/V2) → VSL → 3 steps (V3, V4, V5) → three benefits →
"Kataloğunu konuşalım" CTA. **No pricing block at all.**

### 2.3 Images

- Every slot has an ID from `design/Cekim.dc.html` (H1–H8, S1–S6, V1–V5) with its aspect ratio and pixel size.
- Files go to `apps/landing/public/shots/<ID>.(avif|webp|jpg)`; the build emits `srcset` (½, 1×) and AVIF + WebP.
- **Until a file exists the slot renders a neutral placeholder with its ID** (build must not fail). The owner delivers
  the shots later.
- Red-tagged shots must be real Renoda output (render or screenshot). Do not generate them.

### 2.4 Flags (build-time, documented in `apps/landing/README.md`)

| Flag                   | Default        | Effect                                                                       |
| ---------------------- | -------------- | ---------------------------------------------------------------------------- |
| `LANDING_SHOW_PRICING` | `false`        | renders the pricing blocks (homeowner, Studio)                               |
| `LANDING_CTA_MODE`     | `early-access` | `app` points CTAs at `APP_URL` / `PARTNER_URL`                               |
| `LANDING_INDEXING`     | `false`        | `false` → `<meta name="robots" content="noindex">` + disallow-all robots.txt |

### 2.5 Quality bar

- Works from 360 px to 1920 px; everything stacks on phones; tap targets ≥ 44 px; text contrast ≥ 4.5:1.
- Lighthouse (mobile) ≥ 95 performance / 100 accessibility on all six pages with placeholder images.
- No third-party requests. CSP on the landing host: `default-src 'self'`; `media-src 'self'`; `img-src 'self' data:`.
- OG / Twitter tags per page (title, one-line description, OG image = H1 crop when it exists).

## 3. Part B — VSL animatics ("mock videos") on the pages

Goal: before the real videos are shot, each page plays a **storyboard animatic** of its VSL in the same player slot, so
the owner can judge pacing and copy. When the real MP4 lands, the same slot plays it.

### 3.1 Data

`apps/landing/src/vsl/<page>.<lang>.json`:

```json
{
  "id": "homeowner",
  "durationSec": 62,
  "voiceover": "vsl/homeowner.tr.mp3",
  "scenes": [
    {
      "id": "s1",
      "start": 0,
      "end": 6,
      "visual": { "kind": "shot", "ref": "H3", "move": "push-in" },
      "caption": "Bu kanepe salonuna sığar mı?",
      "vo": "Bu kanepe salonuna sığar mı? Akşam ışığında nasıl görünür?"
    }
  ]
}
```

`visual.kind`: `shot` (an image from §2.3), `screen` (an app screenshot or screen recording clip in
`public/vsl/clips/`), `title` (logo / end card), `placeholder` (labelled box when the asset is missing). `move`:
`none | push-in | pull-out | pan-left | pan-right`.

### 3.2 Player

- One small TS module, no framework, no Remotion (licence terms for companies; ask the owner first if you want it).
- Plays scenes on a timeline with crossfades and Ken Burns moves (CSS transforms, `prefers-reduced-motion` → cuts only).
- Burned-in captions from `caption`; also emits a WebVTT track so the real video can reuse it.
- Optional voice-over file (ElevenLabs export) played in sync; without it the animatic runs silent with captions.
- Controls: play/pause, scrubber, mute, fullscreen; keyboard accessible.
- If `public/vsl/<page>.<lang>.mp4` exists the slot becomes a normal `<video>` (poster = first scene, VTT captions,
  `preload="none"`), and the animatic is no longer loaded.
- Dev-only script `pnpm --filter @keyif/landing export:animatic <page> <lang>` records the animatic to MP4 with
  Playwright (`recordVideo`) for sharing. Not part of the build.

### 3.3 Scripts (TR; EN is a translation for the owner to review)

Every app-UI shot is a real screen recording. AI or stock footage is only for lifestyle shots (people, stores), and is
never presented as app output.

**Homeowner (~60 s)**

| t     | VO                                                                                  | Visual                                            |
| ----- | ----------------------------------------------------------------------------------- | ------------------------------------------------- |
| 0–6   | Bu kanepe salonuna sığar mı? Akşam ışığında nasıl görünür?                          | Person measuring an empty room (lifestyle)        |
| 6–14  | Mağaza mağaza geziyorsun. Ölçüyü tahmin ediyorsun. Sonra eve yanlış ürün geliyor.   | Store aisles; sofa stuck in a doorway (lifestyle) |
| 14–17 | Renoda'yla tahmin bitti.                                                            | Title: wordmark                                   |
| 17–27 | Telefonunla odanı tara. Kat planın ve 3D modelin hazır.                             | Screen: scan → floor plan (H3)                    |
| 27–37 | Farklı satıcıların ürünlerini gerçek ölçüsüyle yerleştir. Sığmazsa söyleriz.        | Screen: drag sofa, size chip, warning (H4)        |
| 37–49 | Ne istediğini anlat, yapay zekâ odanı kursun. Sonra içinde gez; gündüz ve gece gör. | Screen: assistant → walkthrough → H1 → H2         |
| 49–55 | Beğendiğin ürün için satıcıya tasarımınla birlikte yaz.                             | Screen: message with design attached              |
| 55–62 | Renoda. Almadan önce, evinde gör.                                                   | End card + CTA text (early access)                |

**Studio (~60 s)**

| t     | VO                                                                                 | Visual                                                      |
| ----- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 0–6   | Müşterin planı anlamıyor. Render'ı bekliyor.                                       | Designer and client at a table (lifestyle, faces not shown) |
| 6–18  | Evi tara: katlar, dış cephe, bahçe. Tek oda değil, tüm proje.                      | Screen: villa scan → S2                                     |
| 18–30 | Farklı satıcıların ürünlerini ve özel üretim modülleri gerçek ölçüsüyle yerleştir. | Screen: catalog → configurator (S4)                         |
| 30–44 | Gündüz ve gece render al. Müşterin evin içinde gezsin.                             | Render: S3 split → S5 walkthrough                           |
| 44–52 | Plan, 3D, katalog, render ve sunum tek yerde.                                      | Tools strip as a title                                      |
| 52–60 | Bir sonraki sunumunu Renoda'da yap.                                                | End card                                                    |

**Vendor (~50 s, no prices, no plan names)**

| t     | VO                                                                      | Visual                           |
| ----- | ----------------------------------------------------------------------- | -------------------------------- |
| 0–6   | Ürünlerin iyi. Ama onları sadece mağazana gelenler görüyor.             | Vendor in a showroom (lifestyle) |
| 6–16  | Renoda'da ürünün, müşterinin kendi odasında, gerçek ölçüsüyle görünür.  | V1 → V2                          |
| 16–28 | Ürününü ekle, telefonla etrafında dönerek 3B tara.                      | Screen: V3, then V4              |
| 28–40 | Müşteri ürününü odasına yerleştirir ve tasarımıyla birlikte sana yazar. | Screen: V5 inbox                 |
| 40–50 | Kataloğunu konuşalım.                                                   | End card: "Görüşme ayarla"       |

## 4. Part C — serving the landing host

### 4.1 Build and image

- Build `apps/landing` in `infra/docker/web.Dockerfile` next to the web client and copy it to `/srv/landing`
  (`COPY --from=build /app/apps/landing/dist /srv/landing`). One image, one Caddy, no new service.
- Pass the §2.4 flags as build args.

### 4.2 Caddy (`infra/Caddyfile.tunnel`; leave `infra/Caddyfile` alone unless the VPS plan needs it)

- New env `LANDING_HOST` (default `landing.invalid`, so nothing changes until it is set). Add it to
  `infra/docker-compose.tunnel.yml` and `infra/.env.production.example` with a comment.
- At the top of the `:80` site, before every other `handle`: a host matcher for `LANDING_HOST` whose handle serves
  `/srv/landing` only (`try_files {path} {path}/index.html {path}.html`, a landing 404 page, long cache for
  hashed assets, `no-cache` for HTML). On that host `/api/*`, `/docs*`, `/admin*`, `/vendor*`, `/p/*`, `/v/*` and the SPA
  are **not** reachable (404). Security headers as the SPA plus the CSP in §2.5.
- The landing host must not appear in the `renoda_surface` map and must never get `X-Renoda-Surface` (it has no API).
- Extend `infra/test/surface-matrix.sh` (or the existing Caddy test) with the landing host: `/`, `/studio`, `/satici`,
  `/en/` → 200; `/api/v1/health`, `/admin`, `/vendor`, `/p/x` → 404; any other host unchanged.

### 4.3 Cloudflare (the owner does this in the dashboard; write the steps into `docs/ops/deploy-ai-server.md`)

1. Zero Trust → Tunnels → `renoda-demo` → Public hostname: `www.renoda.app` → `http://web:80`.
2. Make sure **no Access application** covers `www.renoda.app` (or add one with a Bypass/Everyone policy).
3. Optional: a redirect rule only if the owner later wants the apex to point at the landing (out of scope now).
4. `SEO_INDEXING` stays off for the app; the landing has its own `LANDING_INDEXING`.

### 4.4 Deploy

Through a PR to `main` and `infra/deploy.sh origin/main` on the ai-server, **only after the owner says go**. No data is
touched, so no backup is needed for this change, but follow the deploy doc.

## 5. Acceptance

- [ ] Six pages build to static files; no runtime fetches to other origins.
- [ ] Missing shots show labelled placeholders; adding a file in `public/shots/` shows it without code changes.
- [ ] Day/Night toggle works with keyboard and screen reader (`aria-pressed`).
- [ ] Pricing hidden by default; with `LANDING_SHOW_PRICING=true` it shows 499 / 999 / 2.499 TL with "KDV dahil".
      Vendor page never shows a price.
- [ ] No "ücretsiz/free", "satın al/buy", competitor or vendor brand names in any page or VSL text
      (add a test that greps the built HTML and the VSL JSON).
- [ ] VSL slot plays the animatic; swaps to MP4 when present; captions and reduced motion respected.
- [ ] Landing host serves only the landing; other hosts behave exactly as before (surface test green).
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` green; Lighthouse numbers in the PR description.

## 6. Open questions for the owner (ask, do not guess)

1. Host name: `www.renoda.app` (default) or another?
2. Early access: mailto (default) or a real waitlist form (needs a KVKK text and storage)?
3. EN copy approval.
4. Who delivers the voice-over files (owner's voice or ElevenLabs) and when.

## 7. Live app check (2026-12-08, renoda.app, owner signed in)

- The catalogue shows 4,611 products, almost all from "Renoda Açık Katalog" (imported open data, English names,
  "Tahmini" prices) and 2 stores. Copy must not claim a vendor count ("onlarca satıcı" was removed). Do not use
  catalogue screenshots with these items as marketing images (shots H8, S6) until real vendor products are in.
- Render is behind the build flag `VITE_RENDER` and is **off** on the live build: the render shots (H1, H2, H5–H7,
  S2, S3, V2) need a build with `VITE_RENDER=true` on a desktop with WebGPU. Do not turn it on in production as part of
  this task; ask the owner.
- The app header still shows the old "RENODA" uppercase green mark; the new brand files are a lowercase brown wordmark
  and a green icon. Screenshots taken before the app is rebranded will not match the landing. Rebranding the app is a
  separate task: list it as a follow-up, do not do it here.
- (Out of date: ABO is CC BY 4.0, and since 2026-12-24 allowed in marketing pictures with a credit. Current rule: `docs/legal/abo-display-only.md`.)
- The "Renoda Açık Katalog" items come from the ABO dataset, released under **CC BY-NC 4.0** (non-commercial). Never
  show them on the landing pages or in the VSLs. The owner keeps them in the app for designer demos until paid plans
  start; the licence question is on the lawyer list (ClickUp: "Açık Katalog (ABO) ürünleri…").

## 8. Coordination with other sessions

- Keep the landing host block self-contained at the top of the `:80` site in `infra/Caddyfile.tunnel` so any later
  change to the partner/admin rules rebases cleanly.
- Logo session (S2) may change the brand files; this site uses the files in `brand/` and does not depend on the app's
  logo component.

## 9. Environment (home server, parallel sessions)

Run on the owner's home server over Tailscale. Start this session in its own worktree:
`claude -w s3` from the main checkout (creates `.claude/worktrees/s3`), then create the branch `feature/s3-landing` from
`origin/main` inside it. Install dependencies in the worktree (`pnpm install`); copy `.env` from the main checkout and
change only the values below.

|                           |                        |
| ------------------------- | ---------------------- |
| Worktree                  | `.claude/worktrees/s3` |
| Branch                    | `feature/s3-landing`   |
| Landing dev port          | `5303`                 |
| Database / Redis / bucket | none (static site)     |

Rules for this machine:

- The **live stack (renoda.app) runs on this server**. Never run, stop, rebuild or `down` anything from
  `infra/docker-compose.prod.yml` / `docker-compose.tunnel.yml`, never touch its containers, volumes or database, and
  never run `infra/deploy.sh`. Dev and e2e only against the names in the table.
- Dev infra (`pnpm infra:up`: Postgres, Valkey, Mailpit, S3) is shared by all sessions and started **once** from the
  main checkout; do not start it from a worktree (a second compose project would fight for the same ports). Create
  your own database, Redis DB and bucket inside it.
- No `sudo`. The owner accepts that the live site may slow down while sessions build and test.
