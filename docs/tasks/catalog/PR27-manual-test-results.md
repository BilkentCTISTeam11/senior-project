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
| A9 Mobil arama filtreleri | PASS | |
| A12 Yönetici: kategoriler ve kurallar | PASS | Orta sehpaya çalışma masası oda türü ekledim, 2'den 3'e çıktı. Düzenle diye bir buton yok; sağdaki düzenleme alanından bulup kaydettim. Kaydetme çalışıyor, diğerleri değişmeden kalıyor. |
| A13 Satıcı ürün formu kategori seçimi | PASS | |
| A14 Eski satıcı ve yönetici ürün işleri | PASS (orchestrator, Playwright) | Stok, kampanya, 3D model talebi, seed ürünlerinin satıcı listesinde görünmemesi, take down/restore ve kategori yerleşim kuralı çalıştı; değişiklikler geri alındı. Evidence: scratchpad/a14/ (39 screenshots). |
| A10 "Montelenebilir" ve "Yüzey üstü" işaretleri | FAIL | Montelenebilir kısmında büyük sıkıntı var. Öncelikle bir yatak eklediğimde bu montelenebilir içerisinden çağırıyorum ve bunu direkt olarak duvarın dibine montelenebilir olarak ve havada spawn ediyor. Bu olmaz ve bunun montelenebilir bir tarafı yok. Montelenebilir demek onu ya duvara ya da bir ürünün dikey yüzeyine montelemek olabilir. Örneğin ben televizyonu ki televizyonda bir duvara ya da tv ünitesinin dikey uzantısına monte edebilirsin ya da monte olmayacak şekilde tv ünitesinin üstüne eğer koyulabilir yüzeyi varsa koyabilirsin. Ki burada tv ünitesini koyduktan sonra televizyonu çağırdığımda televizyonu nereye koyacağımı bile seçemedim. Bunun için daha iyi bir ui/ux yapılması yani önce nereye monte etmek istediğimi ve hangi şekilde monte etmek istediğimi sorması gerekiyordu. Bütün montelenebilir ürünlere bakmadım ama gördüklerimde genel sıkıntı buydu. Yani gelen tap a highlighted surface modeli doğru çalışmıyor. Ayrıca eğer televizyon duvara montelenecekse ayaklarının gitmesi gerekiyor. |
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
- A10-a: a bed is offered under "Montelenebilir" and spawns against a wall, in the air. Beds are not mountable; the mountable classification and the add-from-filter placement are wrong.
- A10-b: "mountable" must mean: on a wall, or on a vertical face of another product (e.g. a TV on the TV unit's upright); a TV may also stand on a carrying top. Adding such a product must first ask where and how (wall mount / product vertical face / on top), then place it.
- A10-c: after placing a TV unit, adding a TV gave no way to choose where it goes; host-pick (tap a highlighted surface) did not work as expected.
- A10-d: a wall-mounted TV must not show its stand/legs (needs per-mode geometry or a mount variant).
- Room resize (owner, 2026-10-28): after enlarging a room, wall-attached items can stay floating at the old wall position. Wall items (and their surface guests) must follow their wall when the room is resized; if a wall becomes too short for an item, keep it and show a warning. ClickUp task to be opened; fold into CV2-12.
- Mobile editor gestures (owner, 2026-10-28, iPhone app and phone browser):
  - Zoomed close to the room, gestures become hard to perform.
  - The page sometimes zooms (browser/WebView zoom, not the 3D camera) and cannot be undone; the surrounding buttons become hard to tap. A two-finger pinch "bent the app inward" and the bottom-left button went off screen with no way back.
  - Moving in the editor sometimes triggers text selection (blue selection handles) although no text is there.
  - Owner wants ClickUp tasks for gesture handling and these mobile editor issues.
- A12 note: the placement rule page has no "Düzenle" button; editing happens in the right-hand panel (checklist wording to fix, not a defect).
- A14: owner asked the orchestrator to run it via Claude in Chrome (too many steps by hand).
- A14 side notes (not branch-related → ClickUp): mixed language on vendor/admin screens; uppercase headers render a Turkish dotted İ in English ("ACTİONS", "MİSMATCHED"); vendor panel shows "Active listings 16 / 10" (plan limit exceeded by existing data).

## Round 2 — B group (2026-10-28)

| Step | Result | Owner note |
|---|---|---|
| B1 | PASS | |
| B2 | PASS | |
| B3 | PASS | |
| B4 Yüzeye yerleştirme | PASS | Üstüne yerleştireceğim ürünü seçme kısmında belli sıkıntılar var (iş olarak verildi). Bunun dışında sıkıntı görmüyorum. |
| B5 Duvara montaj | PASS (bug) | Saat taktım ve kaydetmeye çalıştığımda ürünün bir kısmı dışarıda hatası verdi. Bu başka bir üründen saate geçtiğimde oldu. |
| B6 | PASS | |
| B7 Mobil editör | PASS (bug) | Mobilde kaydettim ama koltuk yerine farklı ürün yaptım, yerini de değiştirdim ama gelmedi. |
| B8 Gömme ürünler kapalı | PASS | Gömme ürünler ne zaman gelecek? Spotlight da bunun içine girecek mi? |
| B9 | PASS | |
| B10 | PASS | |
| B11 | PASS | |
| B12 Zemin/Yüzey seçeneği | FAIL | Zemine koyamadım. Yüzeyde de koltuğa koymak istedim ama onu da yapamadım. Sadece sehpa gibi alanlar kabul aldı. |
| B13 Montaj anahtarı sınırları | pending | Montelenebilir ama zemine de konabilen bir ürünü önce masaya yerleştirip öyle zemine almam gerekiyor. Tek seferde zemine mi yüzey üstüne mi koymak istediğimi seçmek istiyorum. Daha detaylı test adımı istendi. |
| B14 | PASS | |
| B15 | PASS | |
| B16 | PASS | |
| B17 | PASS | |

### Follow-ups from round 2
- B5: replacing another wall item with a clock, then saving, gives a "partly outside" (ROOM_BOUNDARY) error — investigate replace on WALL items (height/position not re-derived for the new product).
- B7: on mobile, a replace plus a move was saved but did not persist after reopening — investigate.
- B12: a FLOOR+SURFACE product could not be put on the floor, and sofas are not accepted as hosts (e.g. kirlent on a sofa). Chooser is 12c-2; sofa as a host needs a carrying rule/seat support decision.
- B13: owner wants the single-step choice (= 12c-2 chooser); needs clearer test steps.
- Mobile (not branch): double-tap zooms the editor page and cannot be undone; added to the CV2-13A ClickUp card.
- Owner decisions (2026-10-28, after round 2):
  - Legacy spot and curtain products: the owner disliked both (poor photo and type). Replace the spot with an ABO equivalent or a Blender-drawn model; regenerate the curtains or pull ABO curtains (05f has 14 `perde`) into the seed. Goes into the legacy-replacement work (05L).
  - Q7: yes, the 5 moved beds take the `yatak` price band.
  - Hosts accept only suitable guests: beds take pillows, duvets/quilts and blankets; sofas take only cushions (kirlent/yastık). Fold into CV2-12 12c-2 as a host→guest compatibility rule (seat/mattress support surface plus an allowed-guest category list).

## Round 3 — C to G (2026-10-28)

| Step | Result | Owner note |
|---|---|---|
| B13 | PASS | (see round 2 note; single-step choice = 12c-2) |
| C1 ABO kaynak satırları | PASS (bug) | Reader açılıyor ve o readerdan çıkamıyorum. |
| C2 SAM kaynak satırları | PASS (bug) | Reader açılıyor ve o readerdan çıkamıyorum. |
| C3 Lisanslar sayfası | PASS (bug) | Sayfalı liste geliyor ama o sayfadan çıkamıyorum. |
| C4 Mobil lisanslar | PASS | |
| C5 Eski ürünlerde kaynak yok | PASS | |
| D1 Seed "Satıcıya sor" | PASS | İstersem Renoda Stüdyo vendorüne gidip cevap verebiliyor muyum? |
| D2 Ayar kapatınca buton gizleniyor | FAIL | Mesaj seçeneğini kapatmayı göremedim. Playwright'ta dene. |
| D3–D6 | SKIPPED | Playwright'ta (D5 telefonda/emülasyonda) test edilsin. |
| E1–E2 | SKIPPED | Başka türlü gönderemiyor muyum? Playwright'ta dene. |
| F1 | SKIPPED | Boyadan kastım: Filli Boya gibi sadece boya satan bir firmanın boya ürünlerini seçerek uygulamada duvarlara boya koyabilmesi; bu da satış ürünlerine girecekti. Playwright'ta test et. |
| F2–F3 | SKIPPED | Playwright'ta test et. |
| G1–G4 | PASS | |

### Follow-ups from round 3
- C1–C3: after opening a source link (in-app reader/browser) or the credits page, the owner cannot get back. Investigate navigation/back on web and in the app.
- D2: the vendor "mesaj" contact switch (Mağaza > Konumlar) was not discoverable; run D2–D6 in Playwright and check discoverability.
- E1–E2, F1–F3: run in Playwright.

### Round 3 Playwright run (orchestrator, 2026-10-28)
| Step | Result | Note |
|---|---|---|
| D2 | PASS (UX) | Works, but the switch is hard to find: Mağaza > Mağaza Profili > "Konumlar ve çalışma saatleri" > bottom of /vendor/store/locations, labelled "Uygulama içi talep" (not "Mesaj"). |
| D3 | PASS | UI shows "Bu satıcı şu anda ürün sorusu almıyor", Send disabled; direct POST 409 INQUIRY_DISABLED. |
| D4 | PASS | lal-ev skipped with a notice; only mera-form got the thread. |
| D5 | PASS | WebKit iPhone 14: no "Satıcıya sor" in the sticky bar while off. |
| D6 | PASS | Restored; prefs back to all true. |
| E1 | PASS | Placement alone made the customer eligible (201). |
| E2 | PASS | Unrelated store 403 REVIEW_NOT_ELIGIBLE (throwaway customer). |
| F1 | PASS | Paint draft 201, DRAFT, not public. |
| F2 | PASS (spec) | NUL/negative/3-decimal/etc. 400. Price 0 is accepted as an incomplete draft by design (CV2-03c); checklist expectation was wrong. |
| F3 | PASS | Object product edit still works; restored. |

Residue (cannot be deleted via UI/API): two hidden reviews from demo (mera-form, lal-ev), one hidden review from a throwaway customer, one D4 test thread to mera-form, a throwaway customer account, and increased place counts on two legacy products.

C1–C3 root cause: web PageHeader back does `navigate(-1)` even when there is no history entry (fresh tab/deep link), so Back does nothing on /credits opened directly; external credit links opened in a new tab, which in app/embedded browser panes without tab controls is an exit-less reader. Fix on the branch: PageHeader falls back to its `back` path (`/profile` for credits) and web credit links now open in the SAME tab everywhere (no target=_blank, no "new tab" aria suffix), so browser Back always returns.

Checklist wording update (C1): "source links open in the same tab; browser Back returns to the credits page" (was: "open in a new tab").
