# Landing shots

Drop `<ID>.(jpg|jpeg|png|webp|avif)` here (IDs and sizes: `docs/tasks/landing/LP-01-handoff.md` §2.3 and the shot list
`design/Cekim.dc.html`; the registry is `apps/landing/site/shots.ts`). The build derives AVIF, WebP and JPEG at full and half
width; the originals are not shipped. A missing file renders a labelled placeholder.

Rules: red-tagged shots (renders, screenshots) must be real Renoda output, never generated. No brand names or logos, no
prices, no test data.

Furniture from the "Renoda Açık Katalog" (Amazon Berkeley Objects, ABO, CC BY 4.0) is allowed (owner decision, 2026-12-24;
full rule: `docs/legal/abo-display-only.md` section 5). Never show it as something to buy, quote no estimated price, and
credit it: name ABO in the licence row below **and** add the shot to `ABO_SHOTS` in `apps/landing/site/shots.ts`, which puts
the visible credit on the page (a test compares the two). A video or image exported from these shots needs its own credit.

## Licence record

Every file committed here gets a row (source, author, licence or written permission, date).

| File | Source | Licence / permission | Added |
| ---- | ------ | -------------------- | ----- |
| H1.png | Renoda editor 3D view (eye level) of the demo room "Tanıtım salonu", day lighting preview | Own output; furniture models from Amazon Berkeley Objects (ABO), CC BY 4.0 | 2026-12-22 |
| H8-1.png | Renoda product 3D viewer, green velvet sofa from the catalog | Own output; model from Amazon Berkeley Objects (ABO), CC BY 4.0 | 2026-12-22 |
| H8-2.png | Renoda product 3D viewer, cream wingback armchair from the catalog | Own output; model from Amazon Berkeley Objects (ABO), CC BY 4.0 | 2026-12-22 |
| H8-3.png | Renoda product 3D viewer, marble coffee table with brass frame from the catalog | Own output; model from Amazon Berkeley Objects (ABO), CC BY 4.0 | 2026-12-22 |
| H8-4.png | Renoda product 3D viewer, marble and brass floor lamp from the catalog | Own output; model from Amazon Berkeley Objects (ABO), CC BY 4.0 | 2026-12-22 |
| H8-5.png | Renoda product 3D viewer, dining table from the catalog | Own output; model from Amazon Berkeley Objects (ABO), CC BY 4.0 | 2026-12-22 |
| H8-6.png | Renoda product 3D viewer, rug from the catalog | Own output; model from Amazon Berkeley Objects (ABO), CC BY 4.0 | 2026-12-22 |
| H2.png | Same camera as H1, editor night lighting preview (lamps on) | Own output; furniture models from ABO, CC BY 4.0 | 2026-12-22 |
| S3.png | H1 (day) above H2 (night), cropped and stacked into one image | Own output; furniture models from ABO, CC BY 4.0 | 2026-12-22 |
