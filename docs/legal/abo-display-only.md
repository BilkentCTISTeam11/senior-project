# Açık Katalog (ABO) products: display only, never in marketing

Status: rule in force from S5 (`docs/tasks/catalog/S5-display-only-abo.md`, ClickUp z8tj1j71zr). The licence question itself
is on the owner's lawyer list; this note does not decide it, it records the boundary the app enforces.

## What and why

- Vendor **Renoda Açık Katalog** (`renoda-acik-katalog`) lists products imported from the **Amazon Berkeley Objects (ABO)**
  data set. ABO is released under **CC BY 4.0** (re-released June 2023; the original paper, arXiv 2110.06199, said
  CC BY-NC 4.0): attribution required, commercial use allowed.
- These products stay in the catalogue so interior designers can show furniture in a design until real vendors fill the
  catalogue. They are **display products**: "Gösterim ürünü · satışta değil" / "Display product · not for sale".

## What the app enforces

- One rule, `apps/api/src/catalog/display-only.ts` (`isDisplayOnly`, `isPurchasable`, `assertPurchasable`): the vendor slug, or
  an `abo` source on the product or its source model. Any cart, order, checkout or supplier-quote code must call it.
- No inquiry, design inquiry, product question or AI inquiry draft for these products; no schema.org `Offer` on their SEO pages.
- The label is shown on the product card and the product page (web and mobile).
- Attribution (BY) stays: the credits endpoints and page (`/credits`) keep naming the source and licence.
- Listings titled "(test listing)" and products of vendors flagged `is_test` are hidden from every public surface.

## Marketing rule (landing pages, VSL, ads, social, decks, app-store screenshots)

- **Never** use Açık Katalog / ABO products, their images, 3D models or renders in marketing or promotional material:
  landing pages, video sales letters, ads, social posts, pitch decks, store listings or screenshots made for promotion.
- Do not present them as products a customer can buy, and do not quote their estimated prices.
- For marketing visuals use products of real vendors (with their consent) or Renoda's own models (`renoda-studyo`).
- When in doubt, ask the owner before publishing.
