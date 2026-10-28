# PR #27 manual test results (owner)

Checklist: https://claude.ai/artifact/Ugh8Zkg6RN4wQrwLUfSJfY (A1–G4). Local stack, demo@renoda.local.
Owner notes are kept verbatim (Turkish); follow-ups in English below each failed or noted step.

## Round 1 — 2026-10-28

| Step | Result | Owner note |
|---|---|---|
| A1 Katalogda seed ürünleri görünüyor | FAIL | webde filtreleme özelliği var ama özelleştirilmiş filtreleme yapamıyorum. Filtreleme kısmı değiştirilecek. Bunun dışında katalog kısmında tümü seçili ve herhangi bir kategori seçili değilken 19 ürün görünüyor, aşağı kaydırdığımda ise yeni ürünler gelmiyor. Beklenen kart, fotoğraf, ad, satıcı ve fiyat var. Telefonun web'inden açtığımda ise bu rakam 22 adet ürün görünüyor. Aşağıdaki "Renoda does not sell products. Prices are vendor-supplied and indicative." yazısını kaldıracağız. |
| A2 ABO ürün sayfası | PASS | |
| A3 SAM ürün sayfası | PASS | Model yükleniyor, renkleri doğal ve karanlık gitmiş. ABO kalitesinde değil, başlangıç için yeterli. |
| A4 Kategori ağacı editörde filtre | PASS | Editördeki katalog bütün seed ürünlerini gösteriyor. |
| A5 Mobil katalog | PASS (with bug) | Mobilde görünüyor; "Encountered two children with the same key" hatası (LogBoxData.js:235, index.tsx:42). |
| A6–A9 | pending | Owner re-entering (notes lost). |
| A10–G4 | pending | |

### Follow-ups from round 1
- A1-a: catalogue "Tümü" shows only 19 (web) / 22 (phone web) products and scrolling loads no more — pagination/infinite scroll bug.
- A1-b: remove the footer disclaimer "Renoda does not sell products. Prices are vendor-supplied and indicative." (owner decision).
- A1-c: owner wants customisable filtering on the web catalogue; the filter area will be redesigned (scope to be agreed).
- A5: React duplicate key warning on the mobile catalogue (index.tsx:42).
