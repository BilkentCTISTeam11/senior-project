# CV2-17 — Turkish fold for product slugs (dotless ı) and the live re-slug

Status: SPEC rev 3 (2026-11-04), IMPLEMENTED on `feat/cv2-17-slug-tr` (§10 implementation notes; evidence `CV2-17-validation.md`):
architect review ("revise first") adopted in full — review log §9. Rev 2: owner decisions D1–D4
recorded (§8). Rev 1: investigation and options. Base `origin/main` 8af52ce0 (PR #65, CV2-16b1b merged).
Size S (code) + M (live procedure, two refold scopes).

**Scope (rev 3, per §8 and §9):** (1) one shared Turkish fold for every product/vendor/category slug minted from now on (§3, §4);
(2) rename the 104 importer surface slugs (W1a 60 + W1b 44) with `product_slug_redirects`; old slugs keep resolving (D1 = b; served as 200 + canonical slug, §5.1);
(3) rename vendor/admin-created products whose slug is a legacy API slug that the shared fold would change (any accent; İ/â/î/û
and a decomposed i̇ in practice) with the same redirects (D3, candidate rule §5.1);
(4) vendor profile slugs: new vendors fold correctly, existing `/v/<slug>` stay as they are (D4). Live writes go through `main` + deploy
and the gated procedure of §6 (D2); push/PR timing is confirmed with the owner when that step is reached.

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

Not countable offline. Any live product whose name has İ (→ `i-`), â/î/û (→ dropped) or a decomposed i̇ (→ `i-`) has a degraded slug.
In scope since D3: renamed by the `vendor` scope of `refold-slugs` (§5.1). The candidate set is decided by the command (legacy match
and fold differs), not by a name regex; `refold-slugs --scope vendor plan` is the authoritative count B (§6.1). Vendor profile slugs (#6)
are out of the rename (D4).

### 2.3 Why the seed pins survive

The fold of §3 differs from `seedSlug` **only** for ı (İ already folds to `i` through NFKD; pre-mapping İ → I is byte-identical). No
seed, object or sibling name contains ı, so the 267 committed seed slugs (checked by `seed-import.ts:1167`, `metadata_derivation_mismatch`)
and the 9 object slugs are unchanged.

## 3. Shared fold

New file `packages/catalog-manifest/src/tr-fold.ts`, **zero imports** (no crypto, no data), exported through a new subpath
`@keyif/catalog-manifest/tr-fold` (add to `package.json` `exports` and the tsup entry list like `./seed-import`). The api and worker already
depend on `@keyif/catalog-manifest`; web does not and keeps #9 (correct, not a URL).

```ts
/**
 * Turkish-safe ASCII fold: ı→i and İ→I before NFKD (NFKD leaves ı alone), strip marks, locale-free lower case. The ı replace is
 * repeated after normalize: NFKD of a compatibility character (e.g. a styled/fullwidth form) may produce a fresh ı.
 */
export function trFold(input: string): string {
  return input
    .replace(/İ/g, 'I').replace(/ı/g, 'i')
    .normalize('NFKD')
    .replace(/ı/g, 'i')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}
/** `[a-z0-9-]` slug base: fold, non-alphanumerics → '-', trim, cut at `max`, trim again. '' when nothing is left. */
export function slugBase(input: string, max: number): string {
  return trFold(input).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '');
}
```

Known limits (documented, not fixed here): letters with no NFKD decomposition other than ı — ø, æ, ß, ł, đ, œ, þ — still become `-`
(`Øresund` → `resund`, `Straße` → `stra-e`). None occurs in the committed sets; a later slice may add an explicit map.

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
- locale independence by rule, not by env: a lint rule (`no-restricted-syntax` on `CallExpression[callee.property.name='toLocaleLowerCase'][arguments.length=0]`,
  same for `toLocaleUpperCase`) in the root ESLint config, plus a repo grep test that fails on a bare `toLocaleLowerCase()` in
  `apps/*/src` and `packages/*/src`
- ø/æ/ß/ł → `-` asserted as the documented limit (so a later change to it is deliberate)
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
| what | only new products fold | 104 surface slugs renamed; old slug → product id kept; API resolves old slugs (200 + canonical slug) | 104 renamed, old URLs 404 |
| cost | none | 1 migration (2 tables), resolver in 2 endpoints, web/mobile canonical replace, 1 worker command | 1 worker command |
| risk | none | low: compare-and-set UPDATE, reversible from the table | old links 404 |
| result | two slug styles forever in W1a/W1b; a later re-import of the same set cannot "fix" them (NOOP) | clean URLs, nothing breaks, reusable for any future rename (vendor rename, admin fix) | clean URLs, small breakage |

**Recommended in rev 1 and chosen by the owner (D1 = b, §8).** The catalogue is public-facing and the paints are the most-linked surfaces; (a) bakes `ic-cephe-boyas-kar-beyaz`
into the product forever, and (c) is only cheaper by the table and two lookups. The table is generic (not catalogue-specific), so it also
covers the §2.2 vendor products (D3) and any later slug change. HTTP 301 at the edge is not possible (SPA, no SSR), and an API-level
301 is not used either (§9 S1): the API answers an old slug with **200 and the canonical `slug`**, and the clients replace the URL.
This is a technical refinement of D1, not a change to the decision: old links keep working.

### 5.1 Design of (b)

#### Migration `2026110xxxxxxx_product_slug_redirects` (two new tables, nothing else)
```sql
CREATE TABLE "slug_refold_runs" (
  "id"            TEXT PRIMARY KEY,                       -- uuid
  "scope"         TEXT NOT NULL CHECK ("scope" IN ('importer','vendor','manual')),
  "plan_sha256"   TEXT NOT NULL CHECK ("plan_sha256" ~ '^[0-9a-f]{64}$'),
  "rows_sha256"   TEXT NOT NULL CHECK ("rows_sha256" ~ '^[0-9a-f]{64}$'),   -- sha256(stableJson(applied rows: product_id, old, new))
  "status"        TEXT NOT NULL CHECK ("status" IN ('APPLIED','REVERTED','PARTIALLY_REVERTED')),
  "tool_commit"   TEXT NOT NULL,
  "counts"        JSONB NOT NULL,                         -- {renamed, skipped:{reason:n}}
  "created_at"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  "reverted_at"   TIMESTAMPTZ
);
CREATE TABLE "product_slug_redirects" (
  "old_slug"   TEXT PRIMARY KEY,
  "new_slug"   TEXT NOT NULL,                             -- the slug this run set (audit + revert compare-and-set)
  "product_id" TEXT NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "run_id"     TEXT NOT NULL REFERENCES "slug_refold_runs"("id") ON DELETE RESTRICT,
  "reason"     TEXT NOT NULL CHECK ("reason" IN ('tr_fold_import','tr_fold_vendor','manual')),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "product_slug_redirects_product_id_idx" ON "product_slug_redirects"("product_id");
CREATE INDEX "product_slug_redirects_run_id_idx" ON "product_slug_redirects"("run_id");
```
Prisma models `SlugRefoldRun`, `ProductSlugRedirect`. **Inverse** (documented in the migration header like the earlier catalogue
migrations): `DROP TABLE "product_slug_redirects"; DROP TABLE "slug_refold_runs";` — allowed only after both scopes are reverted
(no `APPLIED` run), otherwise old links stop resolving. **ON DELETE CASCADE**: hard-deleting a product removes its redirect rows and
so frees their `old_slug` for re-use (soft delete, `deleted_at`, keeps them). The tables are the audit evidence (§6); the JSON report is extra.

Invariants (enforced by the writer, asserted by a db-check test): an `old_slug` never equals a live `products.slug`; for a run in
`APPLIED`, every redirect row's `new_slug` was the product's slug at apply time.

#### Taken set (§9 S4)
Every slug minter treats a redirect `old_slug` as taken: `uniqueSlug`/`withFreshSlug` in `product-identity.ts` (widen
`ProductIdentityDb` to `Pick<Prisma.TransactionClient, 'product' | 'productSlugRedirect'>`), the vendor-imports private `uniqueSlug`
(`vendor-imports.service.ts:541`, same check), and the importer snapshots (`surface.ts:556`, `object.ts:542`, bulk/seed: `slug_taken`).
A race between a minter's check and a refold insert is harmless: the resolver prefers the live slug (below), so a product that
takes a slug also present as a redirect still wins its own URL; the redirect is then dead and reported by the db-check.

#### Resolver (§9 S1: 200 + canonical, no 301)
`detailBySlug` (`products.service.ts:389`) and `CreditsService.forProduct` (`credits.service.ts:96`):
1. the live slug wins: exact `products.slug` match under the existing visibility rule;
2. else `product_slug_redirects.old_slug` → `product_id`, then the **same** visibility rule as the live route (ACTIVE, not deleted, not
   taken down, vendor APPROVED; `PUBLIC_WHERE` for credits). Not visible → 404 `NOT_FOUND`, exactly like an unknown slug, so the new
   slug of a hidden product never leaks;
3. 200 with the normal payload, whose `slug` / `productSlug` is the canonical current slug.
Chains collapse through `product_id`: an old slug always lands on the product's **current** slug, however many renames happened later;
no redirect points at another redirect. Web `ProductPage`: when `product.data.slug !== params.slug` (and it is not a family-switch
placeholder), `navigate('/p/'+slug, {replace:true})`; mobile `product/[slug].tsx`: `router.replace` likewise; `NewMessagePage` uses the
returned product id. Favourites/designs unchanged (by id).

#### Worker command `refold-slugs --scope importer|vendor`

Implemented as importer kind `--kind slug-refold` (`plan | apply | revert`): `infra/catalog-import.sh plan --kind slug-refold --scope
importer|vendor [--only KEY|ID]`, `apply … --plan-sha256 SHA --ack SHA[:12] --yes`, `revert --kind slug-refold --run RUN_ID
--rows-sha256 ROWS --ack RUN_ID:ROWS[:12] --yes`. "refold-slugs X" below means `infra/catalog-import.sh X --kind slug-refold`.
In `apps/worker/src/catalog-import/`, wrapped by `infra/catalog-import.sh`. Scopes are planned, digested, canaried, applied and reverted
separately.

- **Scope `importer`** (D1): pure mapping from the **committed sets** (W1a, W1b; extensible by flag) — per record
  `old = legacySeedSlug(nameTr, key)`, `new = seedSlug(nameTr, key)`, keep pairs that differ (104). Snapshot: the product id (uuid5 of the
  set) exists and is bound in `catalog_source_products`; class `RENAME` if live `slug = old`, `SKIP already_refolded` if live
  `slug = new` and its redirect exists, else `SKIP slug_edited`. Reason `tr_fold_import`.
- **Scope `vendor`** (D3, §9 S2/S3): scan **all** products with no `catalog_source_products` row and `deleted_at IS NULL` (taken-down
  included). For each legacy function `F ∈ {legacyApiSlug, legacyVendorImportSlug}` let `L = F(name)` and `t = slug.slice(L.length)`;
  the product is a candidate when `slug.startsWith(L)` and `t` is `''` or matches `^-(\d+)$` with N in the minter's range, **and**
  `slugBase(name, max_F) || 'urun'` ≠ `L`. This covers every accent, not only İ/â/î/û. Frozen legacy copies match the old code byte
  for byte (private, used only here and in tests, each with a test against the original source line):
  - `legacyApiSlug` = #4/#5: `toLowerCase()`, the `[ıİ]`/ş/ğ/ç/ö/ü replaces, `[^a-z0-9]+`→`-`, trim, `slice(0, 70)` **without** a
    trailing-dash trim, then `|| 'urun'` (from `uniqueSlug`); tails N = 2…50 (`i < 50`).
  - `legacyVendorImportSlug` = #7: `toLocaleLowerCase('tr')`, its replaces, `[^a-z0-9]+`→`-`, trim, `slice(0, 80)` then `|| 'urun'`;
    tails N = 2…100 (its loop is `i < 100`; the review's 2…50 is widened here to match the code byte for byte — flagged in §9).
  - A slug equal to `L + '-' + <base36 timestamp>` (the `Date.now().toString(36)` fallback of both minters) is `SKIP legacy_fallback_tail`
    (never renamed automatically; listed).
  - Neither legacy form matches the slug (name edited after creation, or minted elsewhere): `SKIP name_changed` (listed).
  `new = (slugBase(name, max_F) || 'urun') + t`; if taken (products ∪ redirects ∪ earlier plan rows), the next free `-N` by the
  `uniqueSlug` rule; none free in range → `CONFLICT slug_taken`. Reason `tr_fold_vendor`. Status, content version and moderation are
  untouched (`slug` is not in `products_content_touch`).
- **Digest (§9 S6):** `planSha256 = sha256(stableJson({scope, rows}))`, rows sorted by product id, each row `{productId, old, new, class,
  code}`. **SKIP rows are included** (so a newly edited or newly refolded product changes the digest). The importer digest depends only on
  committed bytes and the live state, so it equals the rehearsal digest **only before the canary**; after the canary one row is
  `SKIP already_refolded` and the digest is re-quoted from a fresh `plan`. `--only <productKey|productId>` narrows a plan (own digest).
- `apply --scope S --plan-sha256 P --ack P[:12] --yes`: one transaction, `pg_advisory_xact_lock` (the importer's lock), re-plan and
  refuse on digest mismatch (exit 4); insert the `slug_refold_runs` row (`APPLIED`, `rows_sha256` of the RENAME rows); per RENAME row
  `UPDATE products SET slug=$new WHERE id=$id AND slug=$old` (must update 1 row, else exit 3 and rollback) and
  `INSERT INTO product_slug_redirects(old_slug,new_slug,product_id,run_id,reason)`. All or nothing. **(§9 S5)** a unique violation on
  `products.slug` or `product_slug_redirects.old_slug` during apply (a vendor or importer took the slug after the plan) rolls back and
  exits **3 `slug_taken`**; the operator re-runs `plan` and quotes the new digest. Prints `run_id` and `rows_sha256`; writes a JSON report
  (extra; the tables are the record).
- `revert --run RUN_ID --ack <RUN_ID>:<rows_sha256[:12]> --yes` (§9 B1): one transaction, same lock; reads the run's redirect rows from the
  DB (no plan file needed); per row compare-and-set `UPDATE products SET slug=old_slug WHERE id=product_id AND slug=new_slug`, then deletes
  that redirect row. A row whose product slug has changed since (or whose product was hard-deleted) is **skipped and reported** and its
  redirect row stays. Run status → `REVERTED` (all rows) or `PARTIALLY_REVERTED`; `reverted_at` set. Exit 0 when all reverted, 3 when any
  row was skipped (the reverted rows stay reverted).
- Exit codes as the importer: 0 ok, 2 gate failure, 3 conflict/`slug_taken`/partial revert, 4 stale plan, 5 unexpected target.

## 6. Migration and live procedure

Order: PR (§3 + §5.1 code + the two-table migration) merged to `main` → deploy → refold `importer` → refold `vendor`. Same preamble (`c`, `BK`,
`stamp`, `noclobber`) and STOP rules as `CV2-05h-ops-runbook.md`. The owner approved the live write in principle (D2); each gate below
still needs the owner's go quoting its digest, and push/PR timing is confirmed with the owner when reached.

### 6.1 Read-only facts (before the PR is merged, and again right before each refold; owner pane)
```bash
# A. importer products (bound in catalog_source_products) with ı/İ in the name, per kind and vendor
c exec -T postgres psql -U keyif -d keyif -At -F ' | ' -c "SELECT 'importer', p.kind, v.slug, count(*) FROM products p JOIN vendor_profiles v ON v.id=p.vendor_id WHERE p.deleted_at IS NULL AND EXISTS (SELECT 1 FROM catalog_source_products s WHERE s.product_id=p.id) AND p.name ~ '[ıİ]' GROUP BY 2,3 ORDER BY 2,3"
c exec -T postgres psql -U keyif -d keyif -At -c "SELECT kind,status,count(*) FROM catalog_import_batches GROUP BY 1,2 ORDER BY 1,2"
# after the deploy only (the tables exist): existing runs and redirects
c exec -T postgres psql -U keyif -d keyif -At -F ' | ' -c "SELECT id, scope, status, plan_sha256, rows_sha256, created_at FROM slug_refold_runs ORDER BY created_at"
```
Expected: A = `SURFACE | renoda-studyo | 104` (W1a 60 + W1b 44); any other row or number: STOP and re-count.
**B (vendor products) is counted by the command, not by SQL** (§9 S2): after the deploy, `infra/catalog-import.sh refold-slugs --scope
vendor plan` prints `rename`, `skip` per reason and `conflict`; that is the recorded vendor baseline. If `rename = 0`, the vendor scope is
a no-op and §6.5 is skipped (recorded).

### 6.2 Rehearsal (dev machine, G-R)
1. Restore the newest live-shaped dump (or `keyif_catalog_e2e` after W1a+W1b apply) into `keyif_cv217_scratch_<8hex>`; seed it with
   synthetic vendor products covering D3: `İç Mekan Lambası` (#4 slug `i-c-mekan-lambasi`), `Kâse` (`k-se`), `Café` (`caf`), a
   decomposed `i̇`, a `-2` duplicate, a #7 `-73` tail, a 70-char #4 slug ending in `-`, a `Date.now()` fallback tail (`SKIP
   legacy_fallback_tail`), one whose name was edited after creation (`SKIP name_changed`), one taken down, one deleted (not scanned).
   Run `prisma migrate deploy` (adds only `slug_refold_runs` and `product_slug_redirects`).
2. `refold-slugs --scope importer plan` → 104 RENAME (record the pre-canary digest); `apply --only ambientcg:tiles071` (canary run);
   `revert --run <canary run>` → that product's slug is back, run `REVERTED`; re-plan → digest equals the pre-canary digest again;
   canary again, then the full `apply` (fresh digest, 103 RENAME + 1 SKIP). Check 104 slugs changed, 104 `tr_fold_import` redirects in
   two runs, `GET /products/<old>` → 200 with the new `slug`; `/p/<old>` in the web build lands on `/p/<new>`; re-plan W1a/W1b → all NOOP.
3. `refold-slugs --scope vendor plan` → renames/skips exactly as seeded; canary + full `apply`; same API and web checks; a taken-down
   renamed product → 404 on both endpoints by old and new slug; vendor panel edit of a renamed product still works and does not re-queue
   moderation (`content_version` unchanged).
4. `revert --run` each run (vendor runs first) → `SELECT id,slug FROM products ORDER BY id` sha256 equals the pre-apply one; all runs
   `REVERTED`; then `apply` both scopes again; drop the scratch DB.
5. Record digests, run ids, `rows_sha256`, counts and timings in `CV2-17-validation.md`.

### 6.3 Deploy (G-D1)
`CV2-05h` §1.3 manual backup (pre-deploy dump, sha256 recorded), §1.5 `migrate deploy` rehearsal on its restored copy (the only new
migration adds two empty tables), then `infra/deploy.sh origin/main` after the owner's go. Verify `GET /products/<new-form slug>` is 404
and `<old slug>` is 200 (nothing renamed yet); `SELECT count(*) FROM slug_refold_runs` = 0.

### 6.3a Rehearsal on the restored live copy (`--rehearsal`, G-R2; before §6.4)

After the deploy and before the live refold, the whole sequence runs once on the restored live copy `keyif_restore_rehearsal`
(CV2-05h restore procedure) through the wrapper's rehearsal path, with the same guards as the bulk/attach/surface/object rehearsals:
`--rehearsal` selects the `live-rehearsal` profile (database pinned to `keyif_restore_rehearsal`, the live URL with only the database
name replaced, `CATALOG_IMPORT_REHEARSAL=1` and never `CATALOG_IMPORT_LIVE`, the read-only R2 token), the digest and ack gating is the
live one, a rehearsal write needs HEAD contained in origin/main, and `keyif` is never a target. The api image check is skipped, as for
every rehearsal kind: the rehearsal writes only the restored copy, which the serving api never reads.

```bash
infra/catalog-import.sh plan   --kind slug-refold --rehearsal --scope importer                     # A on the copy; record D0
infra/catalog-import.sh plan   --kind slug-refold --rehearsal --scope importer --only ambientcg:tiles071
infra/catalog-import.sh apply  --kind slug-refold --rehearsal --scope importer --only ambientcg:tiles071 --plan-sha256 "$P" --ack "${P:0:12}" --yes
infra/catalog-import.sh revert --kind slug-refold --rehearsal --run "$R" --rows-sha256 "$ROWS" --ack "$R:${ROWS:0:12}" --yes   # canary revert → plan = D0
# canary again, full apply (fresh digest), --scope vendor plan (B) + canary + full; then revert every run (vendor first)
```
Record run ids, digests and counts in `CV2-17-validation.md`; the live §6.4 digest must equal the rehearsal D0 only if the copy is
current (same live state). (The scratch-profile rehearsal of §6.2 stays the dev-machine check; the scratch profile is never used in a
production image.)

### 6.4 Refold, scope `importer` (G-B1 then G-A1)
1. Fresh pre-refold dump `pre-cv217-$(stamp).dump` per §1.3 (owner accepts name, size, sha256 = G-B1). It also covers §6.5.
2. Re-run §6.1; then `infra/catalog-import.sh refold-slugs --scope importer plan` — exit 0, `rename=104`, digest equals the §6.3a
   rehearsal **pre-canary** digest when the restored copy matches the live state (same committed sets).
3. **Canary:** owner go G-A1-canary quoting the `--only` digest; `apply --scope importer --only ambientcg:tiles071` (one row); record
   `run_id` and `rows_sha256`. Check: `/p/altigen-mozaik-beyaz-0af75d35` renders; `/p/alt-gen-mozaik-beyaz-0af75d35` lands on it (web
   and phone); a favourite of that product still shows; a design using it still loads.
4. Fresh `plan` (103 RENAME + 1 `SKIP already_refolded`; new digest). Owner go G-A1 quoting that digest, the dump name and sha256 →
   `apply`; record its `run_id` and `rows_sha256`. Exit 3 `slug_taken` → nothing written; re-plan and re-quote.
5. §6.1 A rows unchanged in count; old-form slugs 0: `SELECT count(*) FROM products p JOIN product_slug_redirects r ON r.product_id=p.id
   WHERE p.slug<>r.new_slug` = 0; `SELECT r.reason, s.status, count(*) FROM product_slug_redirects r JOIN slug_refold_runs s ON
   s.id=r.run_id GROUP BY 1,2` = `tr_fold_import | APPLIED | 104`.

### 6.5 Refold, scope `vendor` (G-A2; skipped and recorded when §6.1 B = 0)
1. `refold-slugs --scope vendor plan` — exit 0 (or 3 with the `CONFLICT` rows listed: STOP, decide per row); the owner reads the
   rename list and each SKIP list (product id, vendor, name, old → new, reason). Its digest is live-only (no rehearsal digest to match).
2. **Canary:** owner go G-A2-canary; `apply --scope vendor --only <one renamed product id, chosen by the owner>`; same page, favourite
   and design checks as §6.4.3, plus the vendor panel opens and edits that product.
3. Fresh `plan`; owner go G-A2 quoting that digest and the §6.4 dump (no new dump needed if nothing else wrote in between; otherwise a
   fresh §1.3 dump) → `apply`; record `run_id` and `rows_sha256`.
4. `product_slug_redirects` now also has `tr_fold_vendor | APPLIED | <renames>`; a re-plan of the vendor scope shows only `SKIP` rows.

### 6.6 Rollback
- Data, per run, newest first (vendor runs, then the importer full run, then the canary run): find runs with the §6.1 query, then
  `infra/catalog-import.sh revert --kind slug-refold --run "$R" --rows-sha256 "$ROWS" --ack "$R:${ROWS:0:12}" --yes; echo "exit $?"`. Exit 3 = some rows skipped
  (slug changed since): they are listed, stay redirected, run `PARTIALLY_REVERTED`; decide per row. No plan file is needed: the run and
  redirect rows in the DB are the record.
- Code: revert the PR only after every run is `REVERTED` (the resolver must stay while renamed slugs exist). Schema inverse (`DROP TABLE`
  ×2) only after both scopes are reverted (§5.1).
- Last resort: §6.2 of CV2-05h (restore the pre-refold dump to a copy, then swap).

## 7. Tests and acceptance

Unit (`catalog-manifest`): `tr-fold.test.ts` (§3, incl. ı after normalize, ø/æ/ß/ł limit); lint/grep rule against a bare
`toLocaleLowerCase()`/`toLocaleUpperCase()`; `slug.test.ts` golden seed/object/sibling slugs unchanged; W1a 60 and W1b 44 changes exactly
(count and the two live examples as literals); surface/object/variant-label tests updated to folded literals; surface plan of W1a/W1b
against a bound snapshot is all NOOP.
API:
- `product-identity.spec.ts` — İ, â/î/û, decomposed i̇ cases for `slugify`; vendor-products, vendor-imports, auth vendor slug use the
  shared function (grep test: no `function slugify` left in `apps/api/src` except re-exports).
- resolver (`products.service`, `credits.service`): live slug wins over a redirect with the same text; old slug → 200 with the canonical
  `slug`; **a redirect resolving to a product that was later renamed** returns the current slug (chain collapse via product_id);
  **a taken-down product → 404 on both endpoints** by old and by new slug, and the 404 body never contains the new slug; deleted and
  vendor-not-approved likewise 404.
- taken set: `uniqueSlug`/`withFreshSlug` skip redirect slugs; **vendor import (`vendor-imports.service.ts` `uniqueSlug`) avoids redirect
  slugs**; importer snapshots report `slug_taken` for a redirect slug.
Worker (`refold-slugs` on a scratch DB `keyif_cv216_scratch_<8hex>`; implemented as `apps/worker/test/slug-refold.db-check.ts`):
- plan: digest includes SKIP rows and classes; `--only` digest; importer digest equals the committed-set digest before the canary and
  differs after it.
- apply: run row + redirect rows with `new_slug`/`run_id`; compare-and-set; stale digest exit 4; a unique violation injected between plan
  and apply → exit 3 `slug_taken`, nothing written; idempotent re-plan = only SKIP rows.
- revert: by `--run` and `run_id:rows_sha256[:12]` ack (wrong ack exit 2); byte-equal restore; a row whose slug changed since is skipped,
  reported, keeps its redirect, run `PARTIALLY_REVERTED`, exit 3; **revert after the canary only** (one run, one row) leaves the plan
  re-applicable with the pre-canary digest; reverting one scope's run leaves the other's redirects intact.
- vendor scope: legacy #4/#5 (70, no trailing-dash trim, `|| 'urun'`) and #7 (80, `|| 'urun'`) copies equal the original functions on a
  fuzz corpus; tails `-2…-50` (#4/#5) and `-2…-100` (#7) recognised, other tails not; `Date.now()` fallback → `SKIP legacy_fallback_tail`;
  edited name → `SKIP name_changed`; non-Turkish accent (`Café`) renamed; bound importer products never scanned; deleted not scanned,
  taken-down included; collision → next free `-N` over products ∪ redirects ∪ plan; `content_version`/status unchanged.
Auth (D4): a new vendor named `İnci Yapı` gets `inci-yapi`; existing vendor slugs are not touched by any code path or command.
DB check: `product_slug_redirects.old_slug` never equals a live `products.slug`; every redirect's `run_id` exists; migration inverse
(`DROP TABLE` ×2) applies cleanly on a scratch DB with no APPLIED runs.
Web/mobile: ProductPage and mobile product screen replace an old slug URL with the canonical one (unit + 1 Playwright on 5274).
Acceptance: §6.2 rehearsal evidence (both scopes, canary revert included); live §6.4 steps 3–5 and §6.5 (or its recorded skip)
evidence with run ids and `rows_sha256`; `pnpm -r test`, typecheck, lint green; CI green.

## 8. Owner decisions (recorded 2026-11-04)

Owner's reply, verbatim: **"1 b 2 evet. 3 evet. 4 tamam"**.

- **D1 = (b)**: rename the 104 importer surface slugs (W1a 60 + W1b 44) with `product_slug_redirects` and a 301 (§5.1, §6.4).
  *Technical refinement (rev 3, §9 S1), not a change to the decision:* the API answers an old slug with 200 and the canonical slug
  instead of an HTTP 301; the clients replace the URL, so old links keep working exactly as D1 requires.
- **D2 = yes**: the live-write approval covers the slug rename, only through `main` + `infra/deploy.sh origin/main` and the gated
  backup / rehearsal / canary procedure of §6. Push and PR timing are still confirmed with the owner when that step is reached.
- **D3 = yes**: also re-slug vendor/admin-created products whose names contain İ/â/î/û, with the same redirects (`--scope vendor`,
  §5.1, §6.5); counted separately by the command (§6.1 B). Rev 3 widens the candidate rule to every legacy slug the fold would change
  (§9 S2); İ/â/î/û are the practical cases.
- **D4 = fix new only**: vendor profile slugs fold correctly for new vendors (§3, auth #6); existing vendor slugs stay unchanged, no
  vendor redirect table.

## 9. Review log

| rev | date | by | result |
|---|---|---|---|
| 1 | 2026-11-04 | investigation | options (a)/(b)/(c), recommendation (b) |
| 2 | 2026-11-04 | owner | D1–D4 recorded (§8) |
| 3 | 2026-11-04 | architect review ("revise first"), all findings adopted; rev 3 accepted, #7 tails 2…100 confirmed | **B1** durable runs: `slug_refold_runs`, redirects carry `new_slug` + `run_id`, revert by run with compare-and-set and `run_id:rows_sha256[:12]` ack, tables are the audit record. **S1** 200 + canonical slug instead of 301, live slug wins, same visibility rule (404, no leak), chains collapse via product_id; refinement of D1. **S2** vendor candidates = all unbound non-deleted products with a legacy slug the fold changes; B counted by the command. **S3** tail = `slice(L.length)` `^-(\d+)$`; frozen byte-exact legacy copies; own SKIP for the `Date.now()` tail. **S4** redirect slugs taken everywhere incl. vendor-imports, `ProductIdentityDb` widened, live-wins makes the race harmless. **S5** unique violation on apply → exit 3 `slug_taken`, re-plan. **S6** digest over rows + classes incl. SKIP; equals rehearsal only before the canary. Migration: two tables, inverse `DROP TABLE` after both reverts, CASCADE frees old slugs. Nits: lint/grep rule instead of LANG test; ı replace repeated after normalize; ø/æ/ß/ł documented; §7 tests added. One deviation flagged: #7 tails are N = 2…100 (its loop is `i < 100`), not 2…50, to keep the legacy copy byte-exact. |

## 10. Implementation notes (2026-11-04, `feat/cv2-17-slug-tr`)

Where the code differs from or refines the text above (reviewers: check these first):
- **Commit order:** the two-table migration was committed before the API resolver (the resolver needs the Prisma model), i.e. steps 3/4
  of the plan are swapped; the cv216-tree migration-order test now allows later migrations that write no category row, and the
  M4/M5 runner fix (`d496da8f`, "must be the last migration" guard) is cherry-picked because this migration lands after M5.
- **Revert flags:** `revert` takes `--rows-sha256` (the full digest, copied from `slug_refold_runs`) besides `--run` and the
  `RUN_ID:ROWS[:12]` ack, so the live profile check (`--ack` = digest prefix) applies unchanged; the run's stored `rows_sha256` must
  equal it (`refold_run_mismatch`).
- **Plan rows:** importer rows come from the committed sets (always the 104 pairs; SKIP codes `not_imported`, `not_bound`, `deleted`,
  `slug_edited`, `already_refolded`). Vendor rows are only products whose current name folds differently under a legacy minter
  (the fold changes nothing for the rest); SKIP codes `already_refolded`, `already_folded` (minted by the new code), `legacy_fallback_tail`,
  `name_changed`. `--only` is part of the digest (`{scope, only, rows}`).
- **Review fixes:** importer SKIP `already_folded`; both scopes SKIP `slug_reverted_manually` / `old_slug_held_by_redirect` when the
  live slug is a former slug; `isSlugTaken` and the resolver are single statements (security L1/L2: every miss costs one query); the
  migration inverse also deletes its `_prisma_migrations` row.
- **Apply guards:** a plan with any CONFLICT is refused (`plan_conflict`, exit 3); an all-SKIP plan writes no run row (`runId: null`).
  On a local profile `--ack` must also equal the digest prefix.
- **Wrapper:** `apply`/`revert --kind slug-refold` need the api RUNNING on this checkout's image (the resolver must be serving).
- **Mobile:** no change. The product screen renders the payload (canonical slug) and share links already use `p.slug`; only the web
  address bar needed the canonical replace (before, an old slug left the web page `aria-busy`).
- **Lint:** the rule lives in the root `eslint.config.mjs` (`no-restricted-syntax`); the one existing bare call
  (`VendorSettingsPage` initials) now passes `'tr'`. A repo grep test sits in `tr-fold.test.ts`.

