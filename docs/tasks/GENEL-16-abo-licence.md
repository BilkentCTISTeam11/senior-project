# GENEL-16: one licence record for the open catalogue (ABO)

ClickUp z8tj1j8tg8 (P0, R-018 G07). Branch `fix/genel-abo-lisans`, from `main` 151c3f79c. Status: implemented, waiting for review.
Follows S5 (`catalog/S5-display-only-abo.md`) and PR #245.

## Goal

- Every current file says the same about the licence of Amazon Berkeley Objects (ABO), checked at the primary source.
- One document holds the rights per file kind: `docs/legal/abo-display-only.md`.
- Content without approval appears neither in sale, promotion nor marketing pictures; what the code does not hold is named.
- The source record, the product page and the credits page agree, also about changes made to the files.

## Found on `main`

1. The official README, licence file and site say CC BY 4.0. Eight code comments, three API descriptions, the generated client and the
   strategy document still said CC BY-NC.
2. All 424 seed photos are recorded as "unmodified", but the importer resized them to at most 1200 px and encoded them again (24 of 24
   sampled photos differ from the official file). The product page therefore said "Değiştirilmedi". CC BY 4.0 section 3(a)(1)(B) asks
   for the opposite. The published licence page (`packages/legal`, licenses v1) already says they are resized.
3. The dataset README asks to credit the people who built the dataset; nothing did.
4. The Discover page sections "Editor's pick" and "Featured vendors" and a vendor campaign accepted display products.
5. The server-rendered product page (`/p/:slug`) gave a display product a social preview picture, said "Stokta" and showed the photo
   without a credit.
6. A shared design (`/share/:token`) shows ABO models to a guest without a way to the credits.
7. The landing site shows nine ABO pictures without a credit, and two rules disagreed about it. Ulaş decided on 2026-12-24: allowed in
   marketing pictures, with a credit and never as something to buy (legal document, section 5).

## Changes

| #   | Change                                                                                                                                                | Files                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1   | Licence text corrected; `NON_COMMERCIAL_SOURCES` renamed to `DISPLAY_ONLY_SOURCES`                                                                    | API DTO and comments, web, mobile, landing test, `display-only.ts`, api-client (descriptions only) |
| 2   | A photo of an ABO model recorded as "unmodified" is credited with what was done to it. The stored record stays                                        | `apps/api/src/catalog/credits.ts`                                                                  |
| 3   | Product credit names the dataset; the credits page names its builders                                                                                 | web and mobile credits, locales                                                                    |
| 4   | Editor's pick and featured vendors leave display products out; the admin overview counts them as not shown; a campaign with one is refused at publish | `home.service.ts`, `admin-home.controller.ts`, `vendor-campaigns.controller.ts`                    |
| 5   | No preview picture and no stock text for a display product; credit line under the photo                                                               | `seo-pages.ts`, `seo-pages.controller.ts`                                                          |
| 6   | Link to the credits in the header of a shared design                                                                                                  | `SharePage.tsx`                                                                                    |
| 7   | Guard test: a file that says ABO is BY-NC fails                                                                                                       | `packages/catalog-manifest/src/abo-licence.guard.test.ts`                                          |
| 8   | ABO entry                                                                                                                                             | `THIRD_PARTY_NOTICES.md`                                                                           |
| 9   | Marketing rule replaced; visible credit on every landing page that shows an ABO shot or uses one as its social preview                                | legal document, strategy, shots README, `apps/landing/site`, landing tests                         |

## Not touched

No migration, no schema and no contract change. No landing picture is changed or added. The pinned manifest and
live rows keep "unmodified". Published legal texts, `apps/web/src/editor` (one comment aside) and `apps/api/src/projects` stay.

## Acceptance

- The guard test passes, and fails when a scanned file calls ABO non-commercial.
- `git diff` of `packages/api-client` holds description lines only, and its `check` passes.
- Unit tests cover changes 2 to 6 and 9.

## Open

Questions for the owner and for the lawyer: `docs/legal/abo-display-only.md`, sections 5 to 7.
