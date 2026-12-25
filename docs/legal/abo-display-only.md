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
- Credit that must be given, by the README: **Amazon.com** for "the data, including all images and 3d models", and the people who built the dataset. The README
  names six, the site ten; we use the longer list (`ABO_DATASET_BUILDERS`).
- Conditions of the licence that matter here: credit, licence link and a note of changes (section 3(a)(1)); no hint that Amazon endorses
  Renoda (2(a)(6)); patent and trademark rights are **not** licensed (2(b)(2)); no warranty (5).

## 2. Rights per file kind

"Credit" means: Amazon.com, the licence with its link, and a note when the file was changed. All kinds are under CC BY 4.0 at the source.

| File kind                                                                 | Credit                                    | Changes to state                                                                              | What the app does today                                                                                                                                                                                                                                                                                                      | Open       |
| ------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 3D model (GLB, mobile GLB)                                                | yes                                       | yes: origin moved, triangles and textures reduced, mobile version                             | Recorded per model (`apps/worker/src/catalog-import/bulk.ts:498`, `apply.ts:789`); licence, author and change note are checked before import (`packages/catalog-manifest/src/bulk-import.ts:352`). Shown on the product page and on `/credits` (`apps/api/src/catalog/credits.ts:161`)                                       | –          |
| Texture, atlas inside the model                                           | with the model                            | yes: reduced and encoded again                                                                | Not credited apart; the model's change note covers it (`bulk-import.ts:90`)                                                                                                                                                                                                                                                  | L1 (logos) |
| Product photo                                                             | yes                                       | seed photos: 353 of 424 made smaller, 46 encoded again, 25 are the official file              | Recorded per photo (`bulk.ts:541`, `apply.ts:822`). The seed records call all 424 "unmodified"; the credit is right for each (`packages/catalog-manifest/src/display-only.ts`), see section 4. Photos of the bulk import carry the change note of the **model** (section 6)                                                  | L1         |
| Rendered picture, thumbnail of a design, light bake, presentation picture | yes, when an ABO item is visible          | that it shows a changed model (whether a render counts as an adaptation: L2)                  | Inside the app the product page and `/credits` carry the credit; a shared design (`apps/web/src/pages/SharePage.tsx:100`), the client page of a project (`ProjectSharePage.tsx`) and an open presentation version on the designer's project page link to `/credits`. The landing pages carry it in the footer (section 5)    | L2         |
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

| Place                                        | Held by                                                                                                                     | Test                                                                                |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Cart, checkout, order                        | `apps/api/src/commerce/listing.ts:56`, `:96`, `:101`; imported products are refused as well                                 | `apps/api/test/commerce.e2e.ts`                                                     |
| Quote request (Pro)                          | `apps/api/src/projects/quote-requests.service.ts:285`                                                                       | `quote-requests.display-only.spec.ts`                                               |
| Samples                                      | `apps/api/src/catalog/sample-offer.ts:9`                                                                                    | `sample-requests.rules.spec.ts`                                                     |
| Question, inquiry, attached design, AI draft | `apps/api/src/messaging/messaging.service.ts:92`, `:107`, `:268`, `:468`; `reviews.service.ts:242`; `commerce-tools.ts:109` | `display-only-enforcement.spec.ts`, `commerce-tools.spec.ts`, `display-only.e2e.ts` |
| Search engine offer                          | no `Offer`, no price, no stock text, `apps/api/src/catalog/seo-pages.ts:257`                                                | `seo-pages.spec.ts`                                                                 |
| Paid placement, newsletter                   | do not exist in the code (no such model, route or mail)                                                                     | –                                                                                   |

Listings titled "(test listing)" and products of vendors flagged `is_test` are hidden from every public surface.

## 4. Source record and credits

- Product page (web, mobile): owner, dataset, licence with link, change note, source link, per model and per photo. `/credits`: a summary
  that names the builders of the dataset, then one line per product. Both read the import record; nothing is typed by hand.
- **Known wrong record.** The pinned seed manifest and the rows written from it call 424 photos "unmodified". All 424 were compared with the
  official files on 2026-12-24 (sizes from the dataset's `images.csv.gz`, and the sha256 where the size is the same): 353 are smaller here,
  46 have the same size but other bytes, 25 are the same file. The API corrects the first two groups when it reads (`aboPhotoChanges`) and
  leaves the 25 alone. Correcting the rows is a live data change and waits for the owner (**O2**); it must leave the 25 as they are.
- The published licence page (`packages/legal/documents/licenses/tr/v1.md`, 2.1) says the same: CC BY 4.0, models simplified, photos resized.
  Two of its sentences do not match the app: it quotes a credit sentence that the product page words differently, and it says names are
  adapted into Turkish, while most are English. A new version of that text is the owner's and the lawyer's (**L7**).

## 5. Marketing: allowed with a credit (owner decision, 2026-12-24)

On **24 December 2026** Ulaş was asked "May open catalogue products be used in marketing pictures?" and answered yes. This replaces the rule
"never in marketing" of 2026-12-08.

Our reading of the answer: it covers what the old rule listed (landing pages, videos, ads, social posts, pitch decks, store listings,
promotional screenshots). So the app also keeps these products in places it had them before: the picture of a shared product link and the
Discover page. Whether the team may pick them there is asked in **O5**.

Points 1 and 2 are the display rule and stay. Point 3 is the licence. Points 4 and 5 are how we work until the lawyer answers:

1. **Never as something to buy.** Do not present them as products a customer can order, or as the products of a vendor.
2. **No prices.** Do not quote their estimated prices.
3. **Credit with every such picture**, where people see the picture or one step away from it: Amazon.com, Amazon Berkeley Objects, CC BY 4.0
   with its link, and that the models were changed. On a web page a line in the footer; in a video or a deck a line in the picture, the
   end card or the description. How little is enough for a social preview or an ad is **L2**.
4. **No hint that Amazon supports or recommends Renoda** (licence, 2(a)(6)).
5. **Brand names and logos stay open (L1).** The licence gives no right to them. Until the lawyer answers, choose pictures without a readable
   brand or logo. Whether this use in advertising is safe at all is **L5**.

What holds it on the landing site: `ABO_SHOTS` (`apps/landing/site/shots.ts:74`) lists the pictures; a page that shows one, also only as
its social preview, carries the credit in the footer (`apps/landing/site/layout.ts:130`), which also says that the furniture is not for
sale. Tests: the list agrees with the licence record in `apps/landing/public/shots/README.md`, every page has its credit, and the word test
accepts the name of the dataset in that line only.

Pictures there today: H1, H2 and H8-1 to H8-6 on the homeowner page, S3 on the Studio page, and H1 as the social preview of all three
pages (`apps/landing/site/render.ts:39`). Before GENEL-16 none of the pages had a credit.

**Not in line with condition 1 yet:** the six H8 pictures stand under "Satıcıların ürünleri, tek katalogda." with picture texts such as "Satıcı
ürünü: kanepe" (`apps/landing/src/i18n/tr.json:71`, `:148`, the same in English), although no vendor sells them. The wording is the owner's (**O1**).

History: the old rule came with S5 (commit `b8693f8e8`, PR #220), when the licence was thought to be non-commercial. The shots README
allowed the pictures from 2026-12-22 (commit `20d281107`, PR #277), and the two texts disagreed until this decision.

## 6. Known gaps (not changed by GENEL-16)

1. Landing page: heading and picture texts of the H8 pictures, section 5.
2. Closed: the client page of a project links to `/credits` (section 2). A published presentation is frozen, but `/credits` lists only the products that
   are public now, so the line of a product taken down later disappears while its picture stays in the presentation.
3. "Yeni gelenler" on the Discover page (`home.service.ts:168`) lists the newest products, display products with their label included. It
   is a list by date, not a choice; leaving them out could empty the section while few vendors have products. Owner's decision.
4. Photos of the bulk import carry the change note of the model ("origin translation, triangle and texture reduction …",
   `packages/catalog-manifest/src/bulk-import.ts:90`), which does not describe what was done to a photo.
5. The guard test against the old licence text does not run for a pull request that changes documents only (CI skips those); it
   then fails on the next one with code.
6. Structured data of `/p/:slug` still names the photo (`seo-pages.ts:282`), and the pages are in the sitemap, so search engines can show it.
7. Pictures a user makes (screenshot, render, exported file) carry no credit when they leave the app (**L2**).

## 7. Questions

For the lawyer:

- **L1** Logos and brand names that stay visible in photos and textures: may we show them in the catalogue (the owner accepted them there on 2026-10-28), and may they
  appear in advertising?
- **L2** Must a render, a screenshot, an exported file or a client presentation with ABO models carry its own credit, or is the credit in
  the app enough (section 3(a)(2): "in any reasonable manner based on the medium, means, and context")? Who is responsible when the user shares it? For
  marketing: is a credit on the linked page enough for a social preview or an ad picture?
- **L3** Names, dimensions and other listing data: does the credit line of the product cover them, and must we say that names were changed?
- **L4** Embeddings and descriptors made from the photos: is a credit or another duty attached to them?
- **L5** The owner allows ABO furniture in marketing (section 5). Is that safe in advertising for a paid service when it is credited, and is it
  misleading when the furniture cannot be bought?
- **L6** What proof should we keep that the licence was CC BY 4.0 when we took the files (copy of the licence file, date)?
- **L7** Correct the two sentences of the published licence page (section 4).

For the owner:

- **O1** Heading and picture texts of the six H8 pictures on the homeowner page, which call them vendors' products (section 5). Proposal:
  "Mobilyalar, tek katalogda." / "Furniture, in one catalogue." and "Katalogdan kanepe" / "From the catalogue: sofa". (Marketing use itself was
  decided on 2026-12-24.)
- **O2** Correct the 399 wrong photo rows on live (never the 25 unchanged ones), or leave the correction in the API.
- **O3** Display products in "Yeni gelenler": keep or leave out.
- **O4** Should `/p/:slug` pages of display products stay open to search engines?
- **O5** May the team pick display products for "Editor's pick" and the open catalogue for "Featured vendors" on the Discover page, and may
  they be in a campaign? Today it is possible, as before GENEL-16. If not, the admin page must say why such a pick is not shown.
