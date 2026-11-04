# CV2-17 — Turkish fold for product slugs (dotless ı) and the live re-slug

Status: SPEC rev 1 (2026-11-04), not yet reviewed by the architect. Base `origin/main` 8af52ce0 (PR #65, CV2-16b1b merged).
Size S (code) + S (live procedure). Implementation waits for the owner's answers in §8.

## 1. Problem

Catalogue-importer slugs drop the Turkish dotless **ı**: it becomes a separator instead of `i`.

| live product (W1b) | productKey | live slug | expected |
|---|---|---|---|
| Altıgen Mozaik – Beyaz | `ambientcg:tiles071` | `alt-gen-mozaik-beyaz-0af75d35` | `altigen-mozaik-beyaz-0af75d35` |
| Ahşap Parke Balıksırtı – Açık Budaklı | `ambientcg:woodfloor036` | `ahsap-parke-bal-ks-rt-ac-k-budakl-f7fdfd4d` | `ahsap-parke-baliksirti-acik-budakli-f7fdfd4d` |

(Suffixes re-derived offline: `sha256(productKey)[:8]` = `0af75d35` / `f7fdfd4d`.)

**Root cause:** `packages/catalog-manifest/src/slug.ts:9-16` (`seedSlug`). It folds with `normalize('NFKD')` + strip `\p{M}`, which turns
ş ç ğ ü ö and İ (= I + U+0307) into ASCII, but **ı (U+0131) has no decomposition**, survives, and `[^a-z0-9]+` turns it into `-`.
The surface importer calls it directly at `packages/catalog-manifest/src/surface-import.ts:308`
(`slug: seedSlug(record.nameTr, record.productKey)`). Two later callers already patch around it locally — `objectSlug`
(`object-import.ts:352-353`, `name.replace(/ı/g,'i')`) and `deriveSiblingSlug` (`variant-labels.ts:882-883`) — and the comments there and
in `surface-import.test.ts:226` record a deliberate decision to keep `seedSlug` bytes unchanged "because the 267 seeded slugs are pinned".
§2.3 shows that the pinned seed slugs do not change under the fold, so that reason no longer holds.

### 1.1 Every slug function in the repo

| # | function | used for | ı | İ | ğ ü ö ş ç (lower/upper) | â î û | decomposed `i̇` | locale |
|---|---|---|---|---|---|---|---|---|
| 1 | `seedSlug` `catalog-manifest/src/slug.ts:8` | seed, bulk ABO anchors, W1a, W1b (`seed-import.ts:733`, `bulk-import.ts:748,1383`, `surface-import.ts:308`), snapshot `worker/.../snapshot.ts:26` | **dropped** | ok (NFKD) | ok | ok | ok | `toLowerCase()` (locale-free) |
| 2 | `objectSlug` `object-import.ts:352` | CV2-16c1 objects | ok (pre-replace) | ok | ok | ok | ok | — |
| 3 | `deriveSiblingSlug` `variant-labels.ts:882` | bulk family siblings | ok | ok | ok | ok | ok | — |
| 4 | `slugify` `api/src/catalog/product-identity.ts:13` | vendor/admin-created products (`uniqueSlug`) | ok | **`i-`** (lower-cases first: İ → `i`+U+0307, the `[ıİ]` branch never matches, the mark becomes `-`) | ok | **dropped** | **`i-`** | `toLowerCase()` |
| 5 | `slugify` `api/src/catalog/vendor-products.controller.ts:63` (private copy of #4) | vendor product create | as #4 | **`i-`** | ok | **dropped** | **`i-`** | `toLowerCase()` |
| 6 | `slugify` `api/src/auth/auth.service.ts:51` | vendor profile slug (`/v/<slug>`) | ok | **`i-`** | ok | **dropped** | **`i-`** | `toLowerCase()` |
| 7 | `slugify` `api/src/vendor/vendor-imports.service.ts:106` | vendor CSV/XLSX import products | ok | ok | ok | **dropped** | **`i-`** | `toLocaleLowerCase('tr')` |
| 8 | `slugify` `api/src/admin/admin-categories.controller.ts:103` | admin categories | ok | ok | ok | ok | ok | `toLocaleLowerCase('tr')` |
| 9 | `imageFilename` `web/src/editor/share/image.ts:3` | share PNG file name (not a URL) | ok | ok | ok | ok | ok | — |

Measured outputs (Node, same regexes): `İç Cephe` → #4/#5/#6 `i-c-cephe`; `Kâse` → #4–#7 `k-se`; `İSTANBUL` (with `I`) → all ok.
Locale-dependent lower-casing: #7 and #8 use `toLocaleLowerCase('tr')` (correct for Turkish, but maps `I` → `ı`, which only works because
they fold ı afterwards). Plain `toLowerCase()` (#1, #4–#6) is locale-independent in JS; the bug in #4–#6 is the order (lower-case before
folding İ), not the locale.

## 2. Affected products

### 2.1 Offline count against the committed sets (the buggy `seedSlug` vs the fold of §3)

| kind / set | records | slug changes | notes |
|---|---|---|---|
| SEED (`seed-v2-metadata.json` publicName) | 267 | **0** | English ABO names; 5 non-ASCII names fold identically |
| BULK ABO anchors | not countable offline | expected 0 | publicNames live in the bundle, not the repo; ABO English names; the golden fixture has no ı. Live query §6.1 is authoritative |
| BULK siblings (`deriveSiblingSlug`) | — | **0** | already folded |
| W1a paints `surface-set-cv216-w1a.json` (boya) | 60 | **60** | every name is "İç Cephe Boyası – … Beyazı/…" |
| W1b surfaces `surface-set-cv216-w1b.json` | 83 | **44** | parke 10/18, fayans 5/16, taş 1/13, duvar-kağıdı 8/8, halı-kaplama 8/8, beton-mikrocement 6/8, duvar-kaplama 3/8, tavan-kaplama 3/4 |
| OBJECT spots `object-set-cv216-16c1.json` | 9 | **0** | `objectSlug` already folds (`s-va-…` would have been the bug) |
| **Total importer products** | | **104** (all `kind = SURFACE`, vendor `renoda-studyo`) | the 104 new slugs are unique (suffix = productKey sha) and ≤ 58 chars |

W1b colourway variants (87, 22 with ı in the label) are `product_variants` rows without slugs: unaffected.
`CV2-16b1b-surfaces-texture.md` §279 takes W1a as APPLIED before W1b; the live W1b examples above show W1b is applied too. Neither is
verified from here (no server access): §6.1 confirms both by query.

### 2.2 Vendor/admin-created products (API #4/#5/#7)

Not countable offline. Any live product whose name has İ (→ `i-`) or â/î/û (→ dropped) has a degraded slug. §6.1 counts them read-only.

### 2.3 Why the seed pins survive

The fold of §3 differs from `seedSlug` **only** for ı (İ already folds to `i` through NFKD; pre-mapping İ → I is byte-identical). No
seed, object or sibling name contains ı, so the 267 committed seed slugs (checked by `seed-import.ts:1167`, `metadata_derivation_mismatch`)
and the 9 object slugs are unchanged.

## 3. Shared fold

New file `packages/catalog-manifest/src/tr-fold.ts`, **zero imports** (no crypto, no data), exported through a new subpath
`@keyif/catalog-manifest/tr-fold` (add to `package.json` `exports` and the tsup entry list like `./seed-import`). The api and worker already
depend on `@keyif/catalog-manifest`; web does not and keeps #9 (correct, not a URL).

```ts
/** Turkish-safe ASCII fold: ı→i and İ→I before NFKD (NFKD leaves ı alone), strip marks, locale-free lower case. */
export function trFold(input: string): string {
  return input.replace(/İ/g, 'I').replace(/ı/g, 'i').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
}
/** `[a-z0-9-]` slug base: fold, non-alphanumerics → '-', trim, cut at `max`, trim again. '' when nothing is left. */
export function slugBase(input: string, max: number): string {
  return trFold(input).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '');
}
```

Users (each local copy deleted):
- `seedSlug` → `` `${slugBase(publicName, 60) || 'product'}-${sha256(productKey).slice(0, 8)}` ``. Delete the ı pre-replace in
  `objectSlug` and `deriveSiblingSlug` (becomes redundant; keep the functions as names). Update the three comments that say seedSlug is
  frozen.
- API: one `slugify` in `product-identity.ts` = `slugBase(input, 70)`; `vendor-products.controller.ts` imports it (private copy and private
  `uniqueSlug`/`withFreshSlug` duplicates removed in favour of `product-identity.ts`); `vendor-imports.service.ts` uses `slugBase(x, 80) || 'urun'`;
  `auth.service.ts` uses `slugBase(x, 60)`; `admin-categories.controller.ts` uses `slugBase(x, 80) || 'kategori'` (its output is
  unchanged for Turkish; only non-Turkish accents now fold instead of splitting).

Tests `tr-fold.test.ts` (table-driven, exact strings):
- `Altıgen Mozaik – Beyaz` → `altigen-mozaik-beyaz`; `Ahşap Parke Balıksırtı – Açık Budaklı` → `ahsap-parke-baliksirti-acik-budakli`
- `İç Cephe Boyası` → `ic-cephe-boyasi`; `IŞIK` → `isik`; `ı İ I i` → `i-i-i-i`
- all uppercase Turkish: `ÇĞİÖŞÜ` → `cgiosu`; lowercase `çğıöşü` → `cgiosu`; `Kâse Îmaj Ûmit` → `kase-imaj-umit`
- combining-mark cases: decomposed `i̇stanbul` → `istanbul`; `İ` → `i`; NFC and NFD of the same name give the same slug
- locale independence: the result equals itself when `String.prototype.toLowerCase` runs under `LANG=tr_TR.UTF-8` (run the suite once with
  that env in CI) — guards against anyone switching to `toLocaleLowerCase()` without an argument
- `slugBase('!!!', 60)` → `''`; truncation never ends in `-`; length ≤ max
- golden: all 267 seed metadata slugs, the 9 object slugs and the family sibling slugs of the committed sets are byte-identical to
  their pre-change values (snapshot the list in the test, generated from `origin/main` before the change)

## 4. New products

After §3 every importer kind (seed, bulk, surface, object, family attach) and every API path mints folded slugs. Re-planning the live
W1a/W1b sets after the change:
- **Fingerprint:** `recordSha256 = sha256(stableJson(record))` is over the input record only; the slug is not in it.
- **Class:** bound products are classified NOOP **before** any slug check (`surface-import.ts:965-968`, likewise `object-import.ts:996`,
  `bulk-import.ts:1309`, `seed-import.ts:1416`), so live products stay NOOP whether or not their slug was renamed; no UPDATE/CONFLICT.
- **Plan sha:** `records[].slug` is part of the plan body, so the W1a/W1b `planSha256` **changes** (all NOOP). Batch rows keep the sha
  recorded at apply; `deactivate/reactivate/rollback --batch` read that stored sha, `--wave` uses the set sha (unchanged), so the kill
  switch is unaffected. Any plan sha quoted in a pending owner go must be re-quoted (`plan_stale`).
- Not-yet-applied surface records (none known; W1c onward) get the folded slug from the start.
- `surface-import.test.ts:225-226` and `object-import.test.ts:182`, `variant-labels.test.ts:1208` assert the old drop; rewrite them to the
  folded literals.

## 5. Existing products (live)

Facts that limit the blast radius (checked in code):
- Favourites (`Favorite.productId`), designs/scene (`productId` in scene-schema), credits, threads, families, cart/cost sheet: **by id**.
  Every link is built at render time from the current `product.slug` (`ProductCard.tsx:108`, `CostSheet.tsx:76`, `ThreadPage.tsx:89`,
  `CreditsPage.tsx:120`, mobile `product/[slug].tsx`).
- Slug consumers by slug: `GET /products/:slug` (`products.service.ts:389` exact match), `GET /products/:slug/credits`,
  web `/p/:slug`, `/messages/new?product=<slug>`, mobile `/product/<slug>` and the bridge `mapWebPathToRoute('/p/…')`.
- No sitemap, robots, canonical or OG tags exist (`apps/web/public`, `infra/Caddyfile` is SPA `try_files`). renoda.app is the test env.
- `slug` is not in `products_content_touch` (no moderation re-queue) nor in the vendor-immutable triggers; a slug UPDATE is invisible
  to rollback (it deletes by batch-recorded ids and fingerprints variants only).
- The affected products have been live for days; external links are limited to test users' bookmarks and pasted links.

### Options

| | (a) leave existing slugs | (b) rename + `product_slug_redirects` | (c) rename, no redirects |
|---|---|---|---|
| what | only new products fold | 104 surface slugs renamed; old slug → product id kept; API resolves old slugs | 104 renamed, old URLs 404 |
| cost | none | 1 migration, API fallback in 2 endpoints, web/mobile canonical replace, 1 worker command | 1 worker command |
| risk | none | low: compare-and-set UPDATE, reversible from the table | old links 404 |
| result | two slug styles forever in W1a/W1b; a later re-import of the same set cannot "fix" them (NOOP) | clean URLs, nothing breaks, reusable for any future rename (vendor rename, admin fix) | clean URLs, small breakage |

**Recommendation: (b).** The catalogue is public-facing and the paints are the most-linked surfaces; (a) bakes `ic-cephe-boyas-kar-beyaz`
into the product forever, and (c) is only cheaper by the table and two lookups. The table is generic (not catalogue-specific), so it also
covers §2.2 vendor products if the owner wants those renamed, and any later slug change. HTTP 301 at the edge is not possible (SPA, no
SSR); "301" here means: the API answers the old slug with a redirect and the clients replace the URL.

### 5.1 Design of (b)

Migration `2026110xxxxxxx_product_slug_redirects`:
```sql
CREATE TABLE "product_slug_redirects" (
  "old_slug"   TEXT PRIMARY KEY,
  "product_id" TEXT NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "reason"     TEXT NOT NULL CHECK ("reason" IN ('tr_fold','manual')),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "product_slug_redirects_product_id_idx" ON "product_slug_redirects"("product_id");
```
Plus Prisma model `ProductSlugRedirect`. Invariant (enforced in the writer, asserted in a db-check test): an `old_slug` never equals any
live `products.slug`. `uniqueSlug`/`withFreshSlug`, the importer snapshots (`surface.ts:556`, `object.ts:542`, bulk/seed) treat a
redirect `old_slug` as taken (`slug_taken`) so it is never re-minted for another product.

API: `detailBySlug` on miss looks up the redirect; if found and the target is visible, it responds **301** to
`/api/v1/products/<current slug>` (same for `/credits`). The api-client/fetch follow it transparently, and the payload's `slug` is the new one.
Web `ProductPage`: when `product.data.slug !== params.slug` (and it is not a family switch placeholder), `navigate('/p/'+slug, {replace:true})`.
Mobile `product/[slug].tsx`: `router.replace` likewise. `NewMessagePage` uses the returned product id. No change to favourites/designs.

Worker command `refold-slugs` (in `apps/worker/src/catalog-import/`, wrapped by `infra/catalog-import.sh`):
- `plan`: pure mapping from the **committed sets** (W1a, W1b; extensible by flag) — for each record `old = legacySeedSlug(nameTr, key)`,
  `new = seedSlug(nameTr, key)`, keep pairs that differ; then read-only snapshot: the product id (uuid5 of the set) exists, its live
  `slug = old` (else `SKIP slug_edited`), `new` is not held by another product or redirect (else CONFLICT). Prints counts and
  `planSha256 = sha256(stableJson(rows))`. `legacySeedSlug` is a frozen private copy of today's function, used only here and in tests.
- `apply --plan-sha256 P --ack P[:12] --yes`: re-plan inside one transaction with `pg_advisory_xact_lock` (the importer's lock), refuse on
  digest mismatch (exit 4); per row `UPDATE products SET slug=$new WHERE id=$id AND slug=$old` (must update 1 row) and
  `INSERT INTO product_slug_redirects(old_slug, product_id, reason) VALUES ($old,$id,'tr_fold')`. All or nothing. Writes a JSON report
  (ids, old, new) next to the log.
- `revert --plan-sha256 P --ack … --yes`: for the plan rows, `UPDATE products SET slug=$old WHERE id=$id AND slug=$new`, delete the
  redirect rows. Exit 3 if any row no longer matches (reports it, changes nothing).
- Exit codes as the importer: 0 ok, 2 gate failure, 3 conflict, 4 stale plan, 5 unexpected target.

## 6. Migration and live procedure

Order: PR (§3 + §5.1 code + migration) merged to `main` → deploy → refold. Same preamble (`c`, `BK`, `stamp`, `noclobber`) and STOP
rules as `CV2-05h-ops-runbook.md`. Nothing below is authorised by existing; each gate needs the owner's go.

### 6.1 Read-only facts (before the PR is merged; owner pane)
```bash
c exec -T postgres psql -U keyif -d keyif -At -F ' | ' -c "SELECT p.kind, v.slug, count(*) FROM products p JOIN vendor_profiles v ON v.id=p.vendor_id WHERE p.deleted_at IS NULL AND p.slug ~ '-[0-9a-f]{8}$' AND p.name ~ '[ıİ]' GROUP BY 1,2 ORDER BY 1,2"
c exec -T postgres psql -U keyif -d keyif -At -c "SELECT count(*) FROM products WHERE name ~ '[İâîûÂÎÛ]' AND slug !~ '-[0-9a-f]{8}$'"   # §2.2 vendor products
c exec -T postgres psql -U keyif -d keyif -At -c "SELECT kind,status,count(*) FROM catalog_import_batches GROUP BY 1,2 ORDER BY 1,2"
```
Expected: SURFACE | renoda-studyo | 104 (W1a 60 + W1b 44); any other kind/vendor row or a different number: STOP and re-count before
going on. Record the vendor-product count for decision D3.

### 6.2 Rehearsal (dev machine, G-R)
1. Restore the newest live-shaped dump (or `keyif_catalog_e2e` after W1a+W1b apply) into `keyif_cv217_scratch_<8hex>`; run
   `prisma migrate deploy` (adds only `product_slug_redirects`); `refold-slugs plan` → 104 rows; `apply`; check 104 slugs changed,
   104 redirects, `GET /products/<old>` → 301 → 200; `/p/<old>` in the web build lands on `/p/<new>`; re-plan W1a/W1b → all NOOP;
   `revert` → bytes equal the pre-apply `SELECT id,slug FROM products ORDER BY id` dump (sha256 equal); `apply` again; drop scratch DB.
2. Record plan sha, counts and timings in `CV2-17-validation.md`.

### 6.3 Deploy (G-D1)
`CV2-05h` §1.3 manual backup (pre-deploy dump, sha256 recorded), §1.5 `migrate deploy` rehearsal on its restored copy (the only new
migration is additive), then `infra/deploy.sh origin/main` after the owner's go. Verify `GET /products/<new-form slug>` is 404 and
`<old slug>` is 200 (nothing renamed yet).

### 6.4 Refold (G-B1 then G-A1)
1. Fresh pre-refold dump `pre-cv217-$(stamp).dump` per §1.3 (owner accepts name, size, sha256 = G-B1).
2. `infra/catalog-import.sh refold-slugs plan` — exit 0, `count=104`, digest equals the rehearsal digest (same committed sets).
3. **Canary:** owner go G-A1-canary quoting plan sha; `apply --only ambientcg:tiles071` (one row; `--only` narrows the plan and has its
   own digest). Check: `/p/altigen-mozaik-beyaz-0af75d35` renders; `/p/alt-gen-mozaik-beyaz-0af75d35` lands on it (web and phone);
   a favourite of that product still shows; a design using it still loads.
4. Owner go G-A1 quoting the full plan sha (now 103 rows; the canary row is `SKIP already_refolded`), dump name and sha256 → `apply`.
5. §6.1 query now returns 0 old-form rows; `SELECT count(*) FROM product_slug_redirects` = 104.

### 6.5 Rollback
- Code only: revert the PR (the redirect table is harmless if unused). The API fallback must not be reverted while renamed slugs exist.
- Data: `refold-slugs revert --plan-sha256 P …` (restores the 104 old slugs, deletes the redirects).
- Last resort: §6.2 of CV2-05h (restore the pre-refold dump to a copy, then swap).

## 7. Tests and acceptance

Unit (`catalog-manifest`): `tr-fold.test.ts` (§3); `slug.test.ts` golden seed/object/sibling slugs unchanged; W1a 60 and W1b 44
changes exactly (count and the two live examples as literals); surface/object/variant-label tests updated to folded literals; surface
plan of W1a/W1b against a bound snapshot is all NOOP.
API: `product-identity.spec.ts` — İ, â/î/û, decomposed i̇ cases for `slugify`; vendor-products, vendor-imports, auth vendor slug use the
shared function (one grep test: no `function slugify` left in `apps/api/src` except re-exports); `products.service` old slug → 301,
redirect to hidden/deleted product → 404, `uniqueSlug` skips redirect slugs.
Worker: `refold-slugs` plan/apply/revert on the e2e DB (`keyif_catalog_e2e`, Redis DB 6): compare-and-set skips an edited slug, conflict
on a taken new slug, stale digest exit 4, revert byte-equal, idempotent re-apply = 0 rows.
DB check: `product_slug_redirects.old_slug` never equals a live `products.slug`.
Web/mobile: ProductPage and mobile product screen replace an old slug URL with the new one (unit + 1 Playwright on 5274).
Acceptance: §6.2 rehearsal evidence; live §6.4 steps 3–5 evidence; `pnpm -r test`, typecheck, lint green; CI green.

## 8. Owner decisions

- **D1** existing W1a/W1b slugs: (a) leave, (b) rename + redirects (recommended), or (c) rename without redirects.
- **D2** live write for the 104-row refold: the 2026-10-27 approval covers catalogue seed/import writes; confirm it covers a slug rename
  too, and the push/PR timing.
- **D3** vendor/admin-created products with İ/â/î/û (§6.1 count): leave, or include them in the refold (needs `reason='manual'` rows
  and their own mapping from the live name).
- **D4** vendor profile slugs (`/v/<slug>`, auth #6) with İ: leave existing, fix new only (recommended), or rename with a vendor redirect
  table (not in this spec).
