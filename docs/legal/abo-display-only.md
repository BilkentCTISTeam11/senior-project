# Açık Katalog (Amazon Berkeley Objects): licence record and rules

This is the current record for the vendor **Renoda Açık Katalog** (`renoda-acik-katalog`). When another file disagrees, this one counts
and the other file is wrong. Last checked 2026-12-24 (GENEL-16, ClickUp z8tj1j8tg8); the display rule is in force since S5 (z8tj1j71zr).
It describes sources and code. It is not legal advice: points that need a lawyer are marked **L1** to **L7** and listed in section 7.

## 1. Licence at the source

Read on 2026-12-24 at the publisher's own bucket (the dataset site links to the same files):

| Address (`https://amazon-berkeley-objects.s3.amazonaws.com/…`)               | Last changed      | Says                                                                               |
| ---------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------- |
| `README.md` (sha256 `3f42e33f…`)                                             | 2023-07-18        | "licensed under the Creative Commons Attribution 4.0 International Public License" |
| `LICENSE-CC-BY-4.0.txt` (sha256 `419896ae…`)                                 | 2023-06-26        | full text of CC BY 4.0                                                             |
| `index.html`, `3dmodels/README.md`, `images/README.md`, `listings/README.md` | 2023-07-18 (site) | the same licence for the site, the models, the photos and the listing data         |

- The entry in the AWS open data registry (`awslabs/open-data-registry`, `datasets/amazon-berkeley-objects.yaml`) says why older texts differ:
  "The license for all assets was updated from CC BY-NC to the more permissive CC BY in 2023".
- The paper (arXiv 2110.06199) and texts from before June 2023 still say CC BY-NC 4.0. For current use they are out of date.
- Requested credit: **Amazon.com** for "the data, including all images and 3d models", and the people who built the dataset. The README
  names six, the site ten; we use the longer list (`ABO_DATASET_BUILDERS`).
- Conditions of the licence that matter here: credit, licence link and a note of changes (section 3(a)(1)); no hint that Amazon endorses
  Renoda (2(a)(6)); patent and trademark rights are **not** licensed (2(b)(2)); no warranty (5).

## 2. Rights per file kind

"Credit" means: Amazon.com, the licence with its link, and a note when the file was changed. All kinds are under CC BY 4.0 at the source.

| File kind                                                                 | Credit                                    | Changes to state                                                                              | What the app does today                                                                                                                                                                                                                                                                                                      | Open       |
| ------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 3D model (GLB, mobile GLB)                                                | yes                                       | yes: origin moved, triangles and textures reduced, mobile version                             | Recorded per model (`apps/worker/src/catalog-import/bulk.ts:498`, `apply.ts:789`); licence, author and change note are checked before import (`packages/catalog-manifest/src/bulk-import.ts:352`). Shown on the product page and on `/credits` (`apps/api/src/catalog/credits.ts:161`)                                       | –          |
| Texture, atlas inside the model                                           | with the model                            | yes: reduced and encoded again                                                                | Not credited apart; the model's change note covers it (`bulk-import.ts:90`)                                                                                                                                                                                                                                                  | L1 (logos) |
| Product photo                                                             | yes                                       | yes: at most 1200 px, JPEG encoded again                                                      | Recorded per photo (`bulk.ts:541`, `apply.ts:822`). The 424 seed photos are **recorded as "unmodified", which is wrong**; the credit says what was done (`credits.ts:192`), see section 4                                                                                                                                    | L1         |
| Rendered picture, thumbnail of a design, light bake, presentation picture | yes, when an ABO item is visible          | a render is a new work with the model in it                                                   | Inside the app the product page and `/credits` carry the credit; a shared design links to `/credits` (`apps/web/src/pages/SharePage.tsx:100`). Pro client pages and landing pictures carry none (section 6)                                                                                                                  | L2         |
| Dimensions, category, colours                                             | with the product                          | dimensions are the ones of the data set, not measured                                         | Stored as product data; the record says `dataset-attested-not-real-world-size`                                                                                                                                                                                                                                               | L3         |
| Product name, description                                                 | with the product                          | yes: shortened, Amazon's own brand words removed (`packages/catalog-manifest/src/names.ts:3`) | The original title is not stored (`apply.ts:801`). The product page does not say that the name was changed                                                                                                                                                                                                                   | L3         |
| Brand names and logos in names, photos and textures                       | **no right**: trademarks are not licensed | –                                                                                             | Own-brand words of Amazon are refused in names (`packages/catalog-manifest/src/gate.ts:304`). Small logos remain in some textures and photos; Ulaş accepted this for the catalogue on 2026-10-28 (`docs/tasks/catalog/CV2-05f-bulk-abo-pipeline.md`, Q2a). The bulk set was checked by numbers and by sample, not one by one | L1         |
| Other files made by the worker (reduced sizes)                            | as the file they come from                | yes                                                                                           | No separate record; they follow the product. Every credit line comes from the source model's record, also for a sibling in a family (`apps/api/src/catalog/credits.service.ts:72`)                                                                                                                                           | L2         |
| Embeddings, colour values, descriptors                                    | open                                      | open                                                                                          | Photo embeddings are allowed for `abo` by a code list (`apps/worker/src/room-match/licence.ts:9`), are used only for matching and are never sent out; one source can be deleted by its key                                                                                                                                   | L4         |

## 3. Display rule (code)

These products fill the catalogue until real vendors do: "Gösterim ürünü · satışta değil" / "Display product · not for sale". The
reason is that no vendor stands behind them. It is **not** the licence, which allows commercial use. Lifting it is the owner's decision.

One rule, `apps/api/src/catalog/display-only.ts:39`: the vendor's slug, or an `abo` source on the product or on its source model. It
answers "display product" when the source was not loaded.

| Place                                          | Held by                                                                                                                     | Test                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Cart, checkout, order                          | `apps/api/src/commerce/listing.ts:56`, `:96`, `:101`; imported products are refused as well                                 | `apps/api/test/commerce.e2e.ts`                                                     |
| Quote request (Pro)                            | `apps/api/src/projects/quote-requests.service.ts:285`                                                                       | `quote-requests.display-only.spec.ts`                                               |
| Samples                                        | `apps/api/src/catalog/sample-offer.ts:9`                                                                                    | `sample-requests.rules.spec.ts`                                                     |
| Question, inquiry, attached design, AI draft   | `apps/api/src/messaging/messaging.service.ts:92`, `:107`, `:268`, `:468`; `reviews.service.ts:242`; `commerce-tools.ts:109` | `display-only-enforcement.spec.ts`, `commerce-tools.spec.ts`, `display-only.e2e.ts` |
| Vendor campaign                                | refused at publish, `apps/api/src/vendor/vendor-campaigns.controller.ts:236`                                                | `campaign-object-boundaries.spec.ts`                                                |
| Discover page: Editor's pick, featured vendors | left out, `apps/api/src/catalog/home.service.ts:142`, `:188`; the admin overview counts them as not shown                   | `home.service.spec.ts`, `admin-home.controller.spec.ts`                             |
| Search engine offer                            | no `Offer`, no price, no stock text, `apps/api/src/catalog/seo-pages.ts:257`                                                | `seo-pages.spec.ts`                                                                 |
| Social preview of `/p/:slug`                   | no picture, `seo-pages.ts:470`                                                                                              | `seo-pages.spec.ts`                                                                 |
| Paid placement, newsletter                     | do not exist in the code (no such model, route or mail)                                                                     | –                                                                                   |

Listings titled "(test listing)" and products of vendors flagged `is_test` are hidden from every public surface.

## 4. Source record and credits

- Product page (web, mobile): owner, dataset, licence with link, change note, source link, per model and per photo. `/credits`: a summary
  that names the builders of the dataset, then one line per product. Both read the import record; nothing is typed by hand.
- **Known wrong record.** The pinned seed manifest and the rows written from it call 424 photos "unmodified". A sample of 24 was compared
  with the official files on 2026-12-24: 24 of 24 differ (most are 2560 px at the source and 1200 px here). The API corrects this when it
  reads (`ABO_PHOTO_CHANGES`). Correcting the rows is a live data change and waits for the owner.
- The published licence page (`packages/legal/documents/licenses/tr/v1.md`, 2.1) says the same: CC BY 4.0, models simplified, photos resized.
  Two of its sentences do not match the app: it quotes a credit sentence that the product page words differently, and it says names are
  adapted into Turkish, while most are English. A new version of that text is the owner's and the lawyer's (**L7**).

## 5. Marketing: two rules disagree (owner decides)

|                    | Rule A: never in marketing                                                                                                             | Rule B: allowed with a credit                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Where              | this document since 2026-12-08; `docs/strategy/01-market-and-revenue-strategy.md` 3.6; `docs/tasks/landing/LP-01-handoff.md` section 7 | `apps/landing/public/shots/README.md`                                                                         |
| Since              | 2026-12-08, commit `b8693f8e8`, merged by Ulaş in PR #220. Kept on 2026-12-16 when PR #245 corrected the licence                       | 2026-12-22, commit `20d281107`, written by an agent session and merged by Ulaş in PR #277 a few seconds later |
| Reason given       | the licence was thought to be non-commercial; no vendor sells the products                                                             | the licence is CC BY 4.0                                                                                      |
| Decision on record | the owner's handoff for S5 and LP-01                                                                                                   | none in words: PR #277 listed it under "points to decide before merge", then it was merged                    |

Rule B is newer. Rule A was never withdrawn. Until the owner decides, both texts stay and **no new** ABO picture goes into marketing.

What is on the landing pages now: H1, H2, S3 and H8-1 to H8-6 are renders of ABO models, and H1 is also the social preview of all three
pages (`apps/landing/site/render.ts:39`). The pages carry **no** credit, and their word test forbids the words that a credit needs
("amazon", "abo", `apps/landing/test/forbidden.ts`). The six H8 pictures stand under "Satıcıların ürünleri, tek katalogda." with texts such
as "Satıcı ürünü: kanepe" (`apps/landing/src/i18n/tr.json:67`, `:144`), although no vendor sells them.

| Option             | What must happen                                                                                                                                                                                                                      | Consequence                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A stays            | Replace the nine pictures with renders of Renoda's own models (`renoda-studyo`) or of a real vendor's products with written consent; change the shots README                                                                          | Until then those places show "picture coming". No credit and no trademark question on the landing |
| B becomes the rule | Put a visible credit on every page that shows them (owner, licence link, "changed"), let the word test accept it, give H8 a heading and texts that do not call them vendors' products, change this document and the strategy document | The pictures stay. L1, L2 and L5 stay open for advertising use                                    |

Under both options today's state is not finished: the credit is missing and the H8 texts are not true.

Rule A in full: no Açık Katalog product, photo, 3D model or render on landing pages, in video sales letters, ads, social posts, pitch decks,
store listings or promotional screenshots; do not present them as products a customer can buy and do not quote their estimated prices.

## 6. Known gaps (not changed by GENEL-16)

1. Landing pages: section 5.
2. Pro client pages: a presentation shows ABO photos (`apps/api/src/projects/presentation.snapshot.ts:117`) and a project share shows design
   pictures (`apps/web/src/pages/ProjectSharePage.tsx:65`) without a credit or a link to `/credits`. Belongs to the Pro work.
3. "Yeni gelenler" on the Discover page (`home.service.ts:168`) lists the newest products, display products with their label included. It
   is a list by date, not a choice; leaving them out could empty the section while few vendors have products. Owner's decision.
4. Structured data of `/p/:slug` still names the photo (`seo-pages.ts:282`), and the pages are in the sitemap, so search engines can show it.
5. Pictures a user makes (screenshot, render, exported file) carry no credit when they leave the app (**L2**).

## 7. Questions

For the lawyer:

- **L1** Logos and brand names that stay visible in photos and textures: may we show them in the catalogue (the owner accepted them there on 2026-10-28), and may they
  appear in advertising?
- **L2** Must a render, a screenshot, an exported file or a client presentation with ABO models carry its own credit, or is the credit in
  the app enough ("reasonable to the medium", section 3(a)(2))? Who is responsible when the user shares it?
- **L3** Names, dimensions and other listing data: does the credit line of the product cover them, and must we say that names were changed?
- **L4** Embeddings and descriptors made from the photos: is a credit or another duty attached to them?
- **L5** May ABO furniture stand in advertising for a paid service if it is credited, and is it misleading when it cannot be bought?
- **L6** What proof should we keep that the licence was CC BY 4.0 when we took the files (copy of the licence file, date)?
- **L7** Correct the two sentences of the published licence page (section 4).

For the owner:

- **O1** Marketing rule A or B (section 5).
- **O2** Correct the 424 photo rows on live, or leave the correction in the API.
- **O3** Display products in "Yeni gelenler": keep or leave out.
- **O4** Should `/p/:slug` pages of display products stay open to search engines?
