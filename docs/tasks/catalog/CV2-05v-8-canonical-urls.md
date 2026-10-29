# CV2-05v-8 — Canonical URLs, sitemap and SEO meta for family members (follow-up)

ClickUp z8tj1hpghp. Date 2026-10-29. Status: **short spec, follow-up to CV2-05v wave 2** (owner answer Q10, 2026-10-29: canonical URLs are
a later task, not part of wave 2). Spec only; nothing here is implemented. Base: `origin/main` f014441 plus the wave-2 parts.

## 1. Situation today (read in the tree)

- The web client is a Vite SPA (`apps/web`, routes in `apps/web/src/router.tsx`, product page `path: 'p/:slug'`). There is **no server-side
  rendering, no `react-helmet`/head manager, no `sitemap.xml`, no `robots.txt`, no canonical tag**. `apps/web/index.html` carries one static
  `<title>Renoda</title>`; the product page does not set a title or description. Caddy (`infra/Caddyfile`) serves `/srv/web` with an `index.html`
  fallback and proxies `/api/*` and `/docs*` to the API.
- After wave 2 every family member is its own public page `/p/<member slug>` (rev 2 decision D1, accepted trade-off R10). A family of six colours is
  six near-identical pages. Listings already show one card per family (05v-2b), so users meet the default member first, but search engines can
  find all of them through direct links, shares and the member picker's navigation.

## 2. Goals and non-goals

Goals: one canonical URL per family (the default visible member), correct titles/descriptions/Open Graph for every product page, a sitemap that
lists canonical pages only, and no user-visible change to navigation (a visitor who opens a colour link keeps that colour).
Non-goals: server-side rendering of the whole app, localised URLs, structured data beyond a basic `Product` block, changing slugs, redirecting members.

## 3. Rules

1. **Canonical target.** For a product that is an effective family member (at least two visible picker members, 05v-2a 4.1) the canonical URL is
   `https://renoda.app/p/<default member slug>`, where the default member is `is_default` if visible, else the lowest `sort_order` visible member
   (same helper as the API). A product without an effective family is its own canonical. The canonical link is **self-referencing on the default
   member** and **points to the default on every other member**.
2. **No redirects for live members.** A member page stays 200 and shows its own images, price, 3D model and credits (the owner decision is per-colour
   pages). `301` is used only where a page disappears: a withdrawn (INACTIVE/taken-down/deleted) member keeps returning 404 today; when its family is
   still effective and the request comes from a crawler or has no session, the SPA shows the existing "unavailable" state with a link to the
   default member (no server redirect in v1). Old anchor URLs never change, so nothing needs migrating.
3. **Sitemap.** `GET /sitemap.xml` lists only canonical product pages (one entry per family or standalone product), plus the category and static
   pages that are public. `lastmod` = max `content_updated_at` over the family's visible members. Split into `sitemap-products-<n>.xml` of at most
   10,000 URLs under a `sitemap.xml` index (the catalogue is about 7,700 products, collapsing to roughly 5,700 canonical pages). `robots.txt`
   (`Sitemap:` line, `Disallow: /admin`, `/vendor`, `/api`, `/editor`) is new.
4. **Head metadata on every product page** (web): `<title>` = `<name> | Renoda`, meta description (first 160 characters of the description, else a
   template with category, label and price), `link rel=canonical`, `og:title|description|image|url|type`, `og:url` = the canonical URL, image = the
   member's first photo. Non-product pages keep the static head. Member pages are not `noindex`.
5. **Structured data (basic).** One `Product` JSON-LD block per page with `name`, `image`, `offers` (price, `TRY`, availability) for the page's own
   member; the default member additionally lists the family's `offers` range via `AggregateOffer` (`lowPrice`/`highPrice`/`offerCount`). Licence credit
   text is not part of the block.

## 4. Where the work goes

| piece | files (proposed) |
|---|---|
| canonical resolution | `apps/api/src/catalog/product-families.query.ts` gains `canonicalSlugOf(productIds)`; `ProductDetailResponse` (`dto/product.response.ts`) gains `canonicalSlug: string` (own slug when no effective family); cards unchanged |
| head management | `apps/web/src/seo/useDocumentHead.ts` (new, a small hook that sets `document.title` and upserts `<meta>`/`<link rel=canonical>` and removes them on unmount; no new dependency), used by `apps/web/src/pages/ProductPage.tsx`; `apps/web/src/seo/head.test.tsx` |
| crawlers that do not run JavaScript | **decision needed (Q-S1)**: either accept JS-rendered head (Google renders it; most other engines and link previews do not) or add `GET /api/seo/p/:slug` returning an HTML shell with the head already filled, and a Caddy rule that serves it for known bot user agents and for `/p/*` link-preview fetchers (`handle /p/* { @bot header_regexp User-Agent (?i)(bot|crawl|spider|facebookexternalhit|twitterbot|whatsapp|slack) ... }`). Recommend the second, because shared product links in chats are the main way members are met |
| sitemap and robots | `apps/api/src/catalog/sitemap.controller.ts` (new, `@Public()`, cached 1 h), registered in `catalog.module.ts`; Caddy: `handle /sitemap*.xml` and `/robots.txt` proxied to the API (or a static `robots.txt` in `apps/web/public/`); the per-family query is the same distinct-`gid` helper as 05v-2b |
| deploy | `infra/Caddyfile` and `infra/Caddyfile.tunnel` get the same two handlers; tested with the 05h wrapper-free `deploy.sh` path (no importer involvement) |

## 5. Tests and acceptance

- API unit/e2e: `canonicalSlug` for a standalone product, for the default member, for a non-default member, for a family whose default is withdrawn
  (falls back to the lowest `sort_order`), for a family reduced to one visible member (own slug); sitemap lists exactly one URL per family and per
  standalone product, never a withdrawn or non-default member, honours the 10,000 split, and `lastmod` follows the newest visible member.
- Web: `ProductPage` sets title, description, canonical and OG tags; navigating from a member to another updates them; unmount removes them; the canonical
  of a non-default member equals the default's canonical (no trailing-slash or query variants); the head test runs in jsdom.
- Manual/e2e after deploy: `curl -s https://renoda.app/sitemap.xml | head`, a member page fetched as a bot shows the canonical in the raw HTML (if the shell
  route is chosen), `robots.txt` reachable, a link preview of a member (messaging app) shows its own image and title.
- No change to routing, slugs, API listing responses or the editor.

## 6. Order and size

Size M (about 3 parts): (a) API `canonicalSlug` + sitemap/robots + Caddy handlers, (b) web head hook and ProductPage wiring, (c) optional bot shell
(Q-S1). Starts after 05v-3a (product page changes) and does not block wave 2. Live effect only through `main` + `infra/deploy.sh origin/main`; the
Caddyfile change reloads the web container, so deploy outside a demo.

## 7. Open question for the owner

- **Q-S1 Link previews and non-JS crawlers.** Fill the head on the server for bots (small shell route plus a Caddy rule) or rely on client-side head
  only? **Recommend: server shell for bots**, because chat link previews (WhatsApp, Slack, Facebook) do not run JavaScript, and a shared colour link should show
  that colour's photo and the family's canonical title.
