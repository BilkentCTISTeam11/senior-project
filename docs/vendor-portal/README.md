# Keyif Vendor Portal (V01–V31)

Satıcı portalı: bir satıcının ürünlerini, stokunu, 3D modellerini, müşteri taleplerini, yorumlarını, kampanyalarını, mağaza profilini, ekibini ve performansını yönettiği bölüm. Figma dosyasındaki **03 Vendor Wireframes** ekranlarının (V01–V31) tamamı, AI ekranları (V10/V11) hariç, çalışır halde.

> **Durum:** V10 ve V11 (AI önerileri) bilinçli olarak yapılmadı; editördeki "AI Yardımcısı" sekmesi yer tutucu. Gerekçe aşağıda.

## İçindekiler

- [Genel bakış](#genel-bakış)
- [Nasıl erişilir](#nasıl-erişilir)
- [Ekranlar](#ekranlar)
- [Mimari ve güvenlik](#mimari-ve-güvenlik)
- [Admin ile kesişen akışlar](#admin-ile-kesişen-akışlar)
- [Veritabanı değişiklikleri](#veritabanı-değişiklikleri)
- [API uçları](#api-uçları)
- [Test](#test)
- [Yerelde çalıştırma](#yerelde-çalıştırma)
- [Bilinen sapmalar ve eksikler](#bilinen-sapmalar-ve-eksikler)
- [İnceleme rehberi](#inceleme-rehberi)

## Genel bakış

|            |                                                                      |
| ---------- | -------------------------------------------------------------------- |
| Kapsam     | 29 ekran (V01–V09, V12–V31) + davet kabul sayfası                    |
| Değişiklik | ~160 dosya, ~20 bin satır ekleme; 9 migration                        |
| Katmanlar  | NestJS API, React web, BullMQ worker (3D hattı), paylaşılan paketler |
| Testler    | 66 yeni API e2e testi, 11 birim testi; API e2e 115/115, web 96/96    |

Faz sırası: **1** temel (erişim, roller) → **2** ürünler → **3** gelen kutusu → **4** yorumlar → **5** AI (ertelendi) → **6** mağaza ve hesap → **7** analitik.

## Nasıl erişilir

Ayrı bir uygulama ya da adres yok; aynı web uygulamasının `/vendor` bölümü.

1. `/register/vendor` ile başvuru → hesap **PENDING** başlar.
2. Admin `/admin/vendors` ekranından onaylar (ya da reddeder / askıya alır).
3. `/login` sonrası satıcı hesabı otomatik `/vendor`'a düşer.
4. **Vendor hesabının müşteri tarafı yoktur.** Vitrin, arama, ürün/mağaza/harita sayfaları, favoriler, müşteri mesajları, Odalarım ve müşteri editörü (`/editor/:id`) vendor oturumunda açılmaz. Bu adreslere menüden, doğrudan ya da eski bir bağlantıyla gelen vendor `/vendor`'a yönlenir. Kural hesap durumundan (PENDING, APPROVED, REJECTED, SUSPENDED) ve ekip rolünden (OWNER, MEMBER) bağımsızdır. Çıkış başlıktaki düğmede, şifre değiştirme `/vendor/settings/password` adresinde.

Giriş yapmamış biri `/vendor` açarsa `/login`'e, müşteri hesabı ana sayfaya yönlenir; API tarafında `/vendor/*` müşteri için `403 VENDOR_ONLY`. Tersi de geçerli: müşteriye özel uçlar (`rooms`, `designs`, `favorites`, talep açma ve listeleme `POST/GET /inquiries`, `users/me/plan`, `users/me/onboarding`) vendor token'ına `403 ROLE_FORBIDDEN` döner. Herkese açık katalog uçları herkese açık kalır.

## Ekranlar

### Genel bakış ve hesap durumu (V01, V02)

Onay durumuna göre banner ve "sonraki adımlar". Tüm bölümler (Genel Bakış, Ürünler, Gelen Kutusu, Talepler, Stok, Yorumlar, Analitik, Kampanyalar, Mağaza, Ayarlar) ekranın altındaki sabit menü çubuğunda; aktif bölüm dolu renkle gösterilir, dar ekranda çubuk yana kayar. Başlıkta yalnızca logo, hesap rozeti, avatar ve çıkış var. Durum değişince (admin askıya alırsa) **token yenilemeden** etkili olur.

| Onaylı                                  | Onay bekleyen                                              | Askıya alınmış                                         |
| --------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------ |
| ![V01](screenshots/v01-genel-bakis.jpg) | ![V02 bekleyen](screenshots/v02-hesap-durumu-bekleyen.jpg) | ![V02 askıda](screenshots/v02-hesap-durumu-askida.jpg) |

| Durum                | Okuma                  | Yeni ürün / CSV ile ekleme                | Mevcut taslağı düzenleme | Yayınlama / asset / gelen kutusu yazma | Sahip ayarları          |
| -------------------- | ---------------------- | ----------------------------------------- | ------------------------ | -------------------------------------- | ----------------------- |
| PENDING              | ✓                      | ✗ (`VENDOR_NOT_APPROVED`; buton disabled) | ✓                        | ✗                                      | ✓ (sahip)               |
| APPROVED             | ✓                      | ✓                                         | ✓                        | ✓                                      | ✓ (sahip)               |
| REJECTED / SUSPENDED | ✗ (gelen kutusu gizli) | ✗                                         | ✗                        | ✗                                      | ✗                       |
| MEMBER rolü          | ✓                      | duruma göre                               | duruma göre              | duruma göre                            | ✗ (`VENDOR_OWNER_ONLY`) |

### Ürünler (V03–V07) ve stok (V14), CSV içe aktarma (V20)

- Ürün listesi: durum çipleri, arama, sayfalama, plan kotası uyarısı ve boş durum.
- 5 sekmeli düzenleyici: Temel Bilgiler, Medya & 3D, Varyantlar, AI Yardımcısı (yer tutucu), Önizleme.
- Marka, SKU (satıcı içinde benzersiz, `SKU_TAKEN`), stok, minimum stok, hazırlık süresi; **stoğu 0 olan varyant otomatik duraklatılır**.
- Stok ekranı: Tükendi / Kritik / Sınırda / Normal rozetleri, satır içi düzenleme.
- CSV içe aktarma iki adımlı (yükle → doğrula → onayla); onaylamadan veritabanı değişmez.

| Liste                               | Boş durum                               |
| ----------------------------------- | --------------------------------------- |
| ![V03](screenshots/v03-urunler.jpg) | ![V04](screenshots/v04-urunler-bos.jpg) |

| Ürün düzenle                             | Medya & 3D                           |
| ---------------------------------------- | ------------------------------------ |
| ![V05](screenshots/v05-urun-duzenle.jpg) | ![V06](screenshots/v06-medya-3d.jpg) |

| Varyantlar                             | Stok                             |
| -------------------------------------- | -------------------------------- |
| ![V07](screenshots/v07-varyantlar.jpg) | ![V14](screenshots/v14-stok.jpg) |

![V20 CSV aktarım](screenshots/v20-csv-aktarim.jpg)

### 3D model yaşam döngüsü (V26) ve 3D destek (V31)

- Satıcının yüklediği GLB worker'da doğrulanır ve **`ADMIN_REVIEW`** durumuna girer; admin onaylayana kadar ürün yayına girmez (`ASSET_IN_REVIEW` kilidi).
- Reddedilen modelde gerekçe satıcıya okunur görünür.
- V31: 2–10 referans fotoğrafla Tier 1 model talebi; aylık plan kotası (ücretsiz 1, Pro 5), reddedilen talep kotadan düşmez.

| V26                                          | V31                                   |
| -------------------------------------------- | ------------------------------------- |
| ![V26](screenshots/v26-3d-yasam-dongusu.jpg) | ![V31](screenshots/v31-3d-destek.jpg) |

### Gelen kutusu ve talepler (V08, V09, V12, V13, V24)

- 3 bölmeli çalışma alanı, filtreler (okunmamış, yanıt bekleyen, kapalı, yönlendirilen, öncelikli = 24 saati geçen), hazır yanıtlar, konuşmayı kapat/aç, mağazaya yönlendir (4 adımlı süreç), satıcıya özel not.
- Tasarım eklenmiş taleplerde ürün/tasarım bağlam paneli.
- **Müşterinin e-posta ve telefonu satıcıya gösterilmez (KVKK).**

| Gelen kutusu                             | Konuşma                             |
| ---------------------------------------- | ----------------------------------- |
| ![V08](screenshots/v08-gelen-kutusu.jpg) | ![V09](screenshots/v09-konusma.jpg) |

| Talepler                             | Talep detayı                             |
| ------------------------------------ | ---------------------------------------- |
| ![V12](screenshots/v12-talepler.jpg) | ![V13](screenshots/v13-talep-detayi.jpg) |

![V24 tasarım ekli talep](screenshots/v24-tasarim-ekli-talep.jpg)

### Yorumlar ve sorular (V15, V21, V22, V23, V29)

- Ürün yorumları, mağaza puanı (alt puanlarla), müşteri soruları.
- Satıcı cevabı **önce admin onayına** gider (PENDING → yayınlanır / reddedilir); tek cevap kuralı.
- Satıcı yorumu raporlayabilir; admin kabul ederse yorum gizlenir ve puan yeniden hesaplanır.
- Analitik: puan trendi, önceki döneme göre fark, yanıt oranı/süresi, kelime tabanlı konu özeti.

| V15                                             | V21                                        |
| ----------------------------------------------- | ------------------------------------------ |
| ![V15](screenshots/v15-yorumlar-ve-sorular.jpg) | ![V21](screenshots/v21-urun-yorumlari.jpg) |

| V22                                      | V23                                         |
| ---------------------------------------- | ------------------------------------------- |
| ![V22](screenshots/v22-yorum-detayi.jpg) | ![V23](screenshots/v23-yorum-analitigi.jpg) |

![V29 mağaza puanı](screenshots/v29-magaza-puani.jpg)

### Kampanyalar (V17)

Seçili ürünler, mağaza tanıtımı ve Editörün Seçimi kampanyaları. Aktif / planlı / biten durumu tarihlerden türetilir. **Görünürlük %** = tanıtılan ürünlerden gerçekten gösterilebilenlerin oranı (yayında, görseli var, stokta). Editörün Seçimi admin onayından geçer.

![V17](screenshots/v17-kampanyalar.jpg)

### Plan ve kota (V27)

Plan karşılaştırma (ödeme yok, plan anında değişir) ve aylık (UTC) kota sayaçları: ürünler, AI açıklamaları, 3D modeller, visual search. %80 üstü uyarı rengi.

![V27](screenshots/v27-plan-ve-kota.jpg)

### Ekip ve ayarlar (V19)

E-posta ile davet (7 gün, tek kullanımlık), görev adı, üye çıkarma (oturumlar anında biter), bildirim tercihleri. Davet kabul sayfası: `/vendor-invite?token=…`.

| Ekip ve ayarlar                             | Davet kabul                               |
| ------------------------------------------- | ----------------------------------------- |
| ![V19](screenshots/v19-ekip-ve-ayarlar.jpg) | ![Davet](screenshots/v19-davet-kabul.jpg) |

### Mağaza profili (V18) ve konumlar (V25)

- Profil: kapak ve logo (yeniden kodlanır), "hakkında" (500 karakter), iletişim, hazırlık/iade/teslimat koşulları, "Şablondan doldur", şehir.
- Konumlar: MapLibre haritası, sürüklenebilir pin, haftalık çalışma saatleri, randevu seçeneği, **pin–adres doğrulaması** (geocode sonucuna ≤150 m → "Doğrulandı"), iletişim tercihleri.

| V18                                        | V25                                          |
| ------------------------------------------ | -------------------------------------------- |
| ![V18](screenshots/v18-magaza-profili.jpg) | ![V25](screenshots/v25-magaza-konumlari.jpg) |

### Hesap kararı ve itiraz (V30)

Karar gerekçesi, 30 günlük itiraz süresi, hesap geçmişi, açıklama + belge (PDF/JPG/PNG, ≤5 MB, en fazla 5) ile itiraz, adım çubuğu. **Belgeler özeldir:** liste yanıtında URL yoktur, adına tıklayınca 5 dakikalık imzalı bağlantı açılır.

![V30](screenshots/v30-hesap-karari-ve-itiraz.jpg)

### Analitik (V16) ve performans (V28)

Görüntüleme, favori, yerleştirme ve talepler; önceki döneme göre değişim, günlük/haftalık trend, en çok görüntülenen / yerleştirilen ürünler, dönüşüm hunisi, 7/30/90 gün ve ürün filtresi, CSV dışa aktarım. Veri mevcut etkileşim kaydından, talep konuşmalarından ve yorumlardan hesaplanır; yeni tablo yoktur.

| V16                                  | V28                                    |
| ------------------------------------ | -------------------------------------- |
| ![V16](screenshots/v16-analitik.jpg) | ![V28](screenshots/v28-performans.jpg) |

## Mimari ve güvenlik

- **Çok kiracılık:** `TenantGuard` her istekte canlı olarak üyelik ve satıcı durumunu okur; `@VendorScoped({ access: 'approved' | 'draft' | 'any', ownerOnly })` ile uç başına erişim modu. Başka satıcının kaynağına ID ile erişim `TenantService.assertOwned` ile **404** döner ve güvenlik günlüğüne düşer.
- **Roller:** yeni `VendorMember` tablosu (OWNER / MEMBER); mevcut satıcı sahipleri migration ile OWNER olarak taşındı.
- **Dosya yüklemeleri:** uzantıya değil içeriğe bakılır (görseller `sharp` ile yeniden kodlanır; belgeler magic-byte ile doğrulanır).
- **Gelen kutusu ölçeği:** bayraklar (yanıt bekleyen, öncelikli, okunmamış), filtre, arama ve sayfalama SQL'de hesaplanır; metrikler her zaman tüm konuşmaları kapsar, `items` istenen `limit` kadardır (`hasMore`, "Daha fazla göster").
- **SKU benzersizliği:** uygulama kontrolü (`SKU_TAKEN`) yanında veritabanında kısmi benzersiz indeks vardır; yarışan yazmalar da aynı hatayı alır. CSV içe aktarma `commit` adımı kaydı atomik olarak sahiplenir (`IMPORTING`), çift tıklama ikinci kez uygulanmaz.
- **Ekipten çıkarılan üye:** hesabı durur, aynı e-posta yeniden davet edilebilir; kabulde hesabın **kendi parolası** gerekir (davet tek başına hesabı açmaz).
- **Gizlilik:** müşteri iletişim bilgisi satıcıya gösterilmez; davet token'ı yalnızca e-postada, veritabanında sadece hash; başvuru ve itiraz belgeleri özel depoda (GENEL-04).
- **Hız sınırları:** davet, belge yükleme, model talebi ve davet kabulünde.
- **Web:** `VendorAccessProvider` / `useVendorAccess` (canWrite, canPublish, readOnly, isOwner) ve `VendorRoute` guard; her ekranda yükleniyor / boş / hata / yetkisiz durumları.

## Admin ile kesişen akışlar

Satıcı tarafını çalıştırmak için paylaşılan admin API'sine **minimal** uçlar eklendi. Admin arayüzü bu PR'da yok; ilgili admin fazlarına kalıyor.

| Akış                             | Admin ucu                                                                                |
| -------------------------------- | ---------------------------------------------------------------------------------------- |
| 3D model incelemesi              | `admin/assets` (onay / ret)                                                              |
| Tier 1 model talebi              | `admin/model-requests` (durum akışı)                                                     |
| Yorum cevabı / rapor moderasyonu | `admin/reviews/moderation`, `replies/:id/approve\|reject`, `reports/:id/uphold\|dismiss` |
| Editörün Seçimi kampanyası       | `admin/campaigns` (onay / ret)                                                           |
| Hesap itirazı                    | `admin/vendor-appeals` (incele / kabul / ret; belge bağlantısı)                          |

Ayrıca son kullanıcı için minimal yorum/soru API'si eklendi: `POST /products/:id/reviews`, `POST /vendors/:slug/reviews`, `POST /products/:id/questions` (+ herkese açık GET'ler). Yalnızca ürünle etkileşimi (tasarıma yerleştirme veya talep) olan müşteri yorum yazabilir.

## Veritabanı değişiklikleri

| Migration                                                            | İçerik                                                                                            |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `20260930120100_vendor_members`                                      | `VendorMember`, `VendorMemberRole` (+ mevcut sahip backfill)                                      |
| `20260930150000_catalog_stock_and_imports` / `…151000_product_stock` | ürün marka/SKU/stok, varyant SKU/stok/hazırlık, `VendorImport`                                    |
| `20260930170000_asset_admin_review_and_model_requests`               | `AssetStatus.ADMIN_REVIEW`, `ModelRequest`, `PlanDefinition.modelQuota`                           |
| `20260930190000_inquiry_workspace`                                   | talep numarası, `routedAt`, `vendorNote`                                                          |
| `20260930210000_reviews_and_questions`                               | ürün/mağaza yorumu, cevap, rapor, soru, cevap                                                     |
| `20260930230000_vendor_team_campaigns_appeals_ai_usage`              | `VendorInvite`, `Campaign`(+Product), `VendorAppeal`, `VendorAiUsage`, `visualSearchQuota`        |
| `20260930235900_store_profile_and_location_details`                  | mağaza kimliği/hizmet koşulları, konum saatleri/doğrulama                                         |
| `20260930235950_sku_unique_and_import_claim`                         | `(vendor_id, lower(sku))` kısmi benzersiz indeks (yayında olan ürünler), `ImportStatus.IMPORTING` |

Migration'lar ağırlıkla ekleme yapar (yeni tablo, kolon, enum değeri). Mevcut veriye dokunan tek adımlar backfill'dir: mevcut satıcı sahiplerinin `VendorMember` OWNER olarak taşınması, `modelQuota` başlangıç değerleri ve vendor planlarının AI / visual search kotaları.

## API uçları

Satıcı uçları (hepsi `VENDOR_USER` + kiracı kapsamlı): `vendor/me`, `vendor/products`, `vendor/stock`, `vendor/imports`, `vendor/model-requests`, `vendor/inquiries/*`, `vendor/reviews/*`, `vendor/store-reviews/*`, `vendor/questions/*`, `vendor/campaigns`, `vendor/plan`, `vendor/team/*`, `vendor/profile`, `vendor/locations/*`, `vendor/appeal/*`, `vendor/analytics`, `vendor/analytics/performance`. Ek olarak herkese açık `auth/vendor-invites/:token` ve `auth/vendor-invites/accept`.

Tam liste Swagger'da: `http://localhost:3000/docs`.

## Test

```bash
# API birim + e2e (worker açık olmalı; 3D testleri worker bekler)
cd apps/api && pnpm exec vitest run
cd apps/api && pnpm exec vitest run --config vitest.e2e.config.ts

# Web birim testleri ve tip kontrolü
cd apps/web && pnpm test && pnpm exec tsc --noEmit -p tsconfig.app.json

# Tarayıcı (Playwright)
cd apps/web && pnpm exec playwright test e2e/vendor-products.spec.ts e2e/messaging.spec.ts
```

Yeni e2e dosyaları (toplam 66 test): `vendor-access` (8), `vendor-stock-import` (10), `vendor-model-requests` (4), `vendor-inbox` (7), `vendor-reviews` (9), `vendor-account` (15), `vendor-store` (7), `vendor-analytics` (5); `assets.e2e` ADMIN_REVIEW akışına göre güncellendi ve kuyruk hatası testi eklendi.

**Sonuç:** API birim 11/11, API e2e 115/115 (worker açık), web 96/96. Daha önce "bilinen" diye geçen iki e2e hatası bu PR'da giderildi:

- `auth.e2e` "verifies the e-mail…": dosya `/auth/register` dakika sınırından (10) fazla hesap açıyordu; bu dosyada hız sınırı kapatıldı (hız sınırını test eden bir test yok).
- `rooms.e2e` "saves a design…": kanepe olarak en geniş zemin ürününü seçiyordu; paylaşılan geliştirme veritabanında birkaç metre derinliğinde bir set olunca yerleştirme reddediliyordu. Artık tek parça (derinliği ≤ 1,2 m) en geniş ürün seçiliyor.

`catalog.e2e` artık açtığı hesapları, kategori ağacını ve `vendor_tiny_*` planını sonunda siliyor. Bu PR'dan bağımsız kalan tek şey: Playwright `first-increment.spec` editör "Kaydet" adımı `main`'de de kırık.

## Yerelde çalıştırma

```bash
pnpm infra:up                                  # postgres, valkey, s3, mailpit
pnpm --filter './packages/*' build
cd apps/api && pnpm exec prisma migrate deploy
cd apps/api && pnpm exec nest build && node dist/main.js    # :3000
cd apps/web && pnpm exec vite                                # :5173
cd apps/worker && pnpm exec tsx src/main.ts                  # 3D hattı
```

Admin (seed): `admin@keyif.local`. Satıcı hesabı için `/register/vendor` ile başvurup admin ekranından onaylayın. Davet ve parola e-postaları Mailpit'te: `http://localhost:8025`.

## Bilinen sapmalar ve eksikler

**Yapılmayanlar**

- **V10 / V11 (AI önerileri):** AI sağlayıcısı ve bağlamı henüz yok; editördeki "AI Yardımcısı" sekmesi yer tutucu. `feature/editor-ai-assistant` branch'inde AI kodu bulunmadığı için yeniden kullanılacak bir şey çıkmadı. V27'deki AI sayacı `VendorAiUsage` tablosunu okuyor (şimdilik 0); AI akışı geldiğinde oraya yazacak.

**Figma'dan sapmalar**

- Gezinme: Figma'daki üst başlık sekmeleri ve modül sekme çubuğu yerine tek bir alt menü çubuğu (PR #10 manuel test geri bildirimi).
- V07: seçenek matrisi ve "Paket" kartı yok (paketler kapsam dışı bırakıldı); V05: "Yerden yükseklik" alanı yok.
- V16: "Tüm kanallar" filtresi, "Mağaza profili tıklaması" adımı ve "Görünümü kaydet" yok (kanal ve mağaza tıklaması verisi toplanmıyor). V28: "Maliyet özeti" adımı yok.
- V17: "En iyi trafik kaynakları" yerine etkileşim dökümü; "Önizle" yok.
- V18: Figma'daki "₺3.500" alanı yok (etiketi "İletişim tercihi" ile değeri uyuşmuyor).
- V19: iki adımlı doğrulama ve oturum yönetimi "Yakında"; bildirim **gönderimi** yok, yalnızca tercih saklanır.
- V23: konu özeti kelime tabanlı (AI değil); "Rapor indir" ve "Ürün karşılaştır" yok.
- V30: karar no / politika / eksik belge alanları ve "Destek" butonu yok.
- V31: USDZ / iOS AR çıktısı üretilmiyor.
- Gelen kutusu: müşteri e-posta/telefonu bilinçli olarak gösterilmiyor.

**Altyapı notları**

- `packages/api-client` bu PR'da yeniden üretilmedi. `main` ile birleşince tek seferde `pnpm --filter @keyif/api openapi:export && pnpm --filter @keyif/api-client generate` çalıştırılmalı (iki taraf da aynı üretilmiş dosyaya dokunduğu için şimdi üretmek birleştirmede çakışma çıkarırdı).
- Yerel depo yalnızca `products/*` yolunu anonim açıyor; bu yüzden mağaza logo/kapak görselleri `products/_stores/<satıcı>/` altında. Kalıcı çözüm depo politikasına `vendors/*` eklemek.
- Pin doğrulaması MapTiler anahtarı ister; anahtar yoksa "Adres şu an doğrulanamadı" gösterir. Mesafe hesabı birim testle doğrulandı, canlı geocode ile denenmedi.
- Bu PR'da bilinçli olarak yapılan küçük yan değişiklikler: web vitest artık Playwright `e2e/` dosyalarını toplamıyor; `favorites.api.ts` mutation tipleri düzeltildi (web typecheck artık temiz); ana site başlığındaki arama çubuğu bir miktar daraldı. Vendor hesapları müşteri arayüzünden ayrıldı (yukarıda "Nasıl erişilir" madde 4). Vendor hesabına artık son kullanıcı planı aboneliği açılmıyor; `GET /users/me` aynı şekli korur ama varsayılan limitleri yalnızca gösterir. Daha önce açılmış abonelik satırları dokunulmadan kaldı. Mağaza profilindeki "Önizle" bağlantısı (herkese açık mağaza sayfası) bu yüzden kaldırıldı.

## İnceleme rehberi

Önerilen sıra (commit'ler faz sırasındadır; tek tek incelenebilir):

1. `bb65d0a`, `0a3ff20` — erişim modeli: `tenant.guard.ts`, `VendorMember`, web `VendorAccessProvider`/`VendorRoute`.
2. `578eea3` — ürünler, stok, CSV içe aktarma.
3. `2ab1fdf` — 3D yaşam döngüsü (worker + admin incelemesi) ve model talepleri.
4. `1c42ab1` — gelen kutusu.
5. `c27fd9b` — yorumlar ve moderasyon.
6. `b758189`, `1da7378` — plan, ekip, itiraz, kampanya, mağaza profili, konumlar.
7. `ed8fcdd`, `b6ccbce`, `80553ec`, `4ca836c` — analitik, düzeltmeler, başlık kısayolu.

Özellikle bakılmasını istediğim yerler: (a) `TenantGuard` erişim modları ve `ownerOnly`; (b) admin kesişen uçlar ve durum geçişleri; (c) dosya yükleme doğrulamaları; (d) `ReviewReply` moderasyon akışı; (e) migration'ların geri alınabilirliği.
