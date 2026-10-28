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
| A6 Editör kısayolları ağaçta dal açıyor | PASS (UX) | Dekorasyon tarafında geri ve tümü doğru çalışıyor, üstteki dekorasyon geri gidince katalog olmuyor da dekorasyon olarak kalmaya devam ediyor. Ben dekorasyon olarak tool altında olsun istemiyorum, katalogdan direkt olarak dekorasyon ürünlerini görebilmeliyim. Yine geçiyor ama ux pek iyi değil ve toolda görünsün istemiyorum. |
| A7 Aydınlatma paneli kısayolu | PASS | Aydınlatmanın tool tarafta olmasının sebeplerinden biri lumen ayarlamak ve daha farklı seçenekleri var, o yüzden tool tarafında kalsın. Katalog aydınlatma tarafında açılıyor. |
| A8 Boş kök kategoriler gizli | PASS (bugs) | Kök kategorilerin hepsinde kategorisine göre ürün geliyor. Filtreleme özelliği eklenirse daha düzgün çalışacaktır. Harita çipine bastığımda uygulama saçmalıyor ve geri kataloğa geçemiyorum. Yapı elemanları kısmında ürünlerin hem fotoğrafları hem 3D modelleri bozuk. |
| A9 | pending | |
| A10–G4 | pending | |

### Follow-ups from round 1
- A1-a: catalogue "Tümü" shows only 19 (web) / 22 (phone web) products and scrolling loads no more — pagination/infinite scroll bug.
- A1-b: remove the footer disclaimer "Renoda does not sell products. Prices are vendor-supplied and indicative." (owner decision).
- A1-c: owner wants customisable filtering on the web catalogue; the filter area will be redesigned (scope to be agreed).
- A1-a/A1-b/A5: fixed in 8c8c1bc (PR #27), awaiting owner re-test.
- A5: React duplicate key warning on the mobile catalogue (index.tsx:42).
- A1-c: owner: "Sen kafana göre bir filtreleme çıkart" — orchestrator designs the filter set (spec).
- A6: remove the "Dekorasyon" tool from the editor rail; decor is reached from the catalogue directly. The sheet title stays "Dekorasyon" after Back/Tümü — fix.
- A7: Lighting stays a tool (lumen and other settings); its catalogue shortcut is fine.
- A8-a: tapping the "Harita" chip breaks the page and the user cannot get back to the catalogue.
- A8-b: "Yapı elemanları" products have broken photos and 3D models.
