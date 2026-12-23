# Renoda Admin Paneli (A01–A28)

Platform ekibinin vendor başvurularını, ürün ve 3D model kalitesini, yorum ve mesaj raporlarını, kategorileri, ana sayfa vitrinini, politikaları, kullanıcıları, admin ekibini, planları ve maliyetleri yönettiği bölüm. Figma dosyasındaki **04 Admin Wireframes** ekranlarının (A01–A28) tamamı çalışır halde. Figma'dan bilinçli sapmalar [aşağıda](#bilinen-sapmalar-ve-eksikler) listelenmiştir.

> **İsim:** Ürünün adı **Renoda** oldu (eski adı Keyif). Kodda, paket adlarında (`@keyif/*`), altyapıda ve ekran görüntülerindeki logoda hâlâ "keyif" geçiyor; kullanıcıya görünen markanın değişmesi ayrı bir PR'ın konusu.

> **Bağımlılık:** Bu branch vendor portalını (#10) içerir: `feature/vendor-portal`, PR #10'un manuel test düzeltmeleriyle birlikte merge edildi. Bu yüzden PR'ın base'i `feature/vendor-portal`; diff yalnızca admin işini gösterir. #10 merge edildikten sonra base `main` olarak değiştirilir ve `origin/main` bu branch'e merge edilir.

## İçindekiler

- [Genel bakış](#genel-bakış)
- [Nasıl erişilir](#nasıl-erişilir)
- [Ekranlar](#ekranlar)
- [Mimari ve güvenlik](#mimari-ve-güvenlik)
- [Vendor ve müşteri tarafıyla kesişen akışlar](#vendor-ve-müşteri-tarafıyla-kesişen-akışlar)
- [Veritabanı değişiklikleri](#veritabanı-değişiklikleri)
- [API uçları](#api-uçları)
- [Test](#test)
- [Yerelde çalıştırma](#yerelde-çalıştırma)
- [Bilinen sapmalar ve eksikler](#bilinen-sapmalar-ve-eksikler)
- [İnceleme rehberi](#inceleme-rehberi)

## Genel bakış

| | |
|---|---|
| Kapsam | 28 ekran (A01–A28) + admin davet kabul sayfası + müşteri/vendor görüşme ekranında "Raporla" |
| Değişiklik | ~150 dosya, ~19 bin satır ekleme (üretilmiş `api-client` hariç); 5 migration |
| Katmanlar | NestJS API, React web, BullMQ worker (3D hattı yeniden kullanıldı), `api-client` |
| Testler | 60 yeni API e2e testi, 4 yeni birim testi; web testleri 96/96 |

Faz sırası: **1** temel (canlı yetki, audit log, atomik kararlar, kabuk) → **2** vendor yönetimi → **3** moderasyon → **4** içerik ve platform → **5** kullanıcılar, roller ve raporlar → **6** özet, analitik, planlar, maliyet.

## Nasıl erişilir

Ayrı bir uygulama yok; aynı web uygulamasının `/admin` bölümü.

1. Seed admin hesabı (`admin@keyif.local`) migration ile **Süper Admin** olur.
2. Yeni adminler `/admin/users/admins` ekranından e-posta ile davet edilir. Davet bağlantısı `/admin-invite?token=…` (7 gün, tek kullanımlık). Mevcut bir hesaba davet gönderilemez.
3. Giriş yapan admin `/admin`'e (Özet) düşer. Bölümler (Özet, Vendorlar, Ürünler, Moderasyon, Kategoriler, Vitrin, Kullanıcılar, Ayarlar, İşlem Geçmişi) vendor portalındaki gibi ekranın altındaki tek sabit çubukta; çubuk ve butonlar admin rolüne göre görünür. Başlıkta logo, avatar (şifre değiştirme: `/admin/account/password`) ve çıkış var.
4. **Admin hesabının müşteri tarafı yoktur** (vendor hesabı gibi): vitrin, arama, ürün/mağaza/harita sayfaları, favoriler, mesajlar, Odalarım ve müşteri editörü admin oturumunda `/admin`'e yönlenir; müşteri sitesinde "Yönetim" kısayolu yok. API'de müşteriye özel uçlar (`rooms`, `designs`, `favorites`, `GET/POST /inquiries`, `users/me/plan`, `users/me/onboarding`) admin token'ına da `403 ROLE_FORBIDDEN` döner; admin hesabına son kullanıcı planı aboneliği açılmaz. Vitrini müşteri gözüyle görmek için A13 önizlemesi ya da ayrı bir müşteri hesabı kullanılır.

Giriş yapmamış biri `/admin` açarsa `/login`'e, müşteri ve vendor hesapları ana sayfaya yönlenir. API tarafında tüm `/admin/*` uçları anonim için **401**, `END_USER` ve `VENDOR_USER` için **403** döner. Bu, her controller için e2e ile kanıtlanır.

### Admin rolleri

| Rol | Alanlar | Yazma |
|---|---|---|
| Süper Admin | hepsi + admin ekibi | ✓ |
| Moderasyon | moderasyon, ürünler, son kullanıcılar, işlem geçmişi | ✓ |
| Vendor Operasyonu | vendorlar, ürünler, işlem geçmişi | ✓ |
| İçerik Editörü | kategoriler, vitrin, işlem geçmişi | ✓ |
| Analist | hepsi | ✗ (GET dışı her istek `403 ADMIN_AREA_FORBIDDEN`) |

Alanlar `apps/api/src/admin/admin-access.ts` içinde tanımlıdır. Her admin controller `@AdminAreas(...)` taşır; alan belirtilmemiş bir admin ucu yalnızca Süper Admin'e açıktır (güvenli varsayılan).

## Ekranlar

### Özet (A09) ve platform analitiği (A16)

- **Özet:** bekleyen vendor (+ en eski), incelenmemiş ürün (+ yüksek risk), açık rapor (+ son 30 günde hedef içinde çözülen %), aktif vendor. Öncelikli kuyruklar A18'deki hedef sürelere göre işaretlenir. Son 7 günün medyan karar süreleri hedefle karşılaştırılır. Platform sağlığı ve CSV.
- **Analitik:** 7/30/90 gün, kategori alt ağacı ve vendor filtresi; ürün görüntüleme / tasarıma yerleştirme / müşteri talebi ve önceki döneme göre değişim, günlük/haftalık trend, kök kategori kırılımı, içerik kalitesi ve 3D model etkisi. "Görünümü kaydet" tarayıcıda saklanır. CSV.

| A09 | A16 |
|---|---|
| ![A09](screenshots/a09-ozet.jpg) | ![A16](screenshots/a16-platform-analitigi.jpg) |

### Vendorlar (A01–A05, A25, A27)

- **A01/A03/A04** tek ekranda üç görünüm (başvurular / onaylı / reddedilen ve askıya alınan): sayaçlar, arama, sıralama, aktiflik filtresi, son 90 gün, sayfalama, CSV.
- **A02** başvuru detayı: işletme bilgileri, 4 maddelik kontrol listesi (kim, ne zaman), yalnızca adminlerin gördüğü iç notlar.
- **A27** belge ve konum incelemesi: vendor'un V02'de yüklediği belgeler (5 dakikalık imzalı bağlantı, açılıp kapanan maskeleme katmanı), konum haritası ve pin farkı, "Belge iste" (vendor'a e-posta + V02 uyarısı).
- **A25** vendor detayı ve hesap sağlığı: aktif ürün, ortalama yanıt süresi, puan, açık talepler, konumlar, plan kotaları (V27 ile aynı hesap), son 90 gün ihlal özeti, son aktiviteler.
- **A05** karar modalı: tüm geri dönüşü zor kararlarda gerekçe kategorisi + açıklama zorunlu. Uyarı metni gösterilir, her karar işlem geçmişine yazılır.

**Hesap sağlığı kuralı (A25):** askıda ya da son 90 günde ≥3 ihlal (reddedilen 3D model, reddedilen yorum cevabı, yayından kaldırılan ürün, mesaj ihlali) → **Riskli**. 1–2 ihlal, açık itiraz, istenen belge, 48 saati aşan ortalama yanıt veya 5+ değerlendirmede 3,5 altı puan → **Dikkat**. Hiçbiri yoksa → **İyi**.

**Vendor durum geçişleri:** PENDING → APPROVED | REJECTED, APPROVED → SUSPENDED, SUSPENDED → APPROVED (*geri al*), REJECTED → PENDING (*yeniden aç*). Diğer geçişler `409`.

| A01 | A03 |
|---|---|
| ![A01](screenshots/a01-vendor-basvurulari.jpg) | ![A03](screenshots/a03-onayli-vendorlar.jpg) |

| A25 | A02 / A27 |
|---|---|
| ![A25](screenshots/a25-vendor-detayi.jpg) | ![A27](screenshots/a02-a27-basvuru-incelemesi.jpg) |

![A05 karar modalı](screenshots/a05-karar-modali.jpg)

### Moderasyon (A06, A07, A08, A15, A21, A28)

- **A06** rapor kuyruğu: vendor'ların yorum raporları, sayaçlar, hedef süreyi aşanlar "yüksek öncelik".
- **A07** rapor detayı: yorum bağlamı, rapor nedeni, **Gizle** (geri alınabilir, puana dahil edilmez, puan yeniden hesaplanır) / **Reddet** / **Geri aç**.
- **A21** vendor cevabı ön onayı: üç panel (kuyruk, cevap + yanıtlanan yorum + yazarın uygunluğu, karar).
- **A15** raporlar ve itirazlar: hesap itirazları (#APL), yorum raporları (#RPT) ve mesaj raporları (#MSG) tek kuyrukta. İtiraz kararı burada verilir, diğerleri A07/A28'e gider.
- **A28** mesaj raporları: rapor kuyruğu, görüşme bağlamı (telefon/e-posta maskeli; **her açılış işlem geçmişine yazılır**), kararlar: *ihlal yok* / *uyarı* (raporlanan tarafa e-posta) / *görüşmeyi kısıtla* (iki taraf da yazamaz).
- **A08** işlem geçmişi: tüm admin kararları, filtre (grup, işlem, admin, hedef), arama, CSV. Kayıtlar **değiştirilemez** (DB trigger).

| A06 | A07 |
|---|---|
| ![A06](screenshots/a06-moderasyon-kuyrugu.jpg) | ![A07](screenshots/a07-yorum-raporu-detayi.jpg) |

| A21 | A15 |
|---|---|
| ![A21](screenshots/a21-cevap-on-onayi.jpg) | ![A15](screenshots/a15-raporlar-ve-itirazlar.jpg) |

| A28 | A08 |
|---|---|
| ![A28](screenshots/a28-mesaj-raporlari.jpg) | ![A08](screenshots/a08-islem-gecmisi.jpg) |

### Ürünler ve 3D (A10, A11, A20, A22, A23)

- **A10/A11** yayın sonrası ürün incelemesi: ürün yayında kalır. Kuyruk, hiç incelenmemiş ya da incelemeden sonra içeriği değişmiş ürünlerdir (`content_version` trigger'ı). 6 otomatik kontrol (görsel ≥3, açıklama ≥120 karakter, ölçüler, malzeme, kategori, yerleşim türü) ve risk (A18 eşiği). Kararlar: *İncelendi* (tekli/toplu), *Düzeltme iste* (vendor'a e-posta), *Yayından kaldır* / *Geri aç*. Kaldırılan ürün katalog, arama, mağaza ve editörde görünmez; vendor listesinde gerekçesiyle rozet görür.
- **A20** 3D model incelemesi: görüntüleyici + tel kafes, doğrulama raporu (boyut, üçgen, kaynak, anchor/fixture), beyan edilen ölçüyle karşılaştırma (tolerans), sürümler, gerekçeli onay/ret. **Tier 1 model talepleri:** admin GLB yükler, worker doğrular, onaylanınca talep aynı transaction'da *Teslim edildi* olur.
- **A22** anchor ve fixture sözlüğü: görünen ad, uyumlu anchor, kategori → varsayılan yerleşim kuralı ve uyumsuz ürün sayısı.
- **A23** proxy mesh kütüphanesi: GLB yükleme (magic byte + boyut), JSON incelemesi (normals, pivot, sınır kutusu, mobil uyumu), ACTIVE / INVALID / ARCHIVED.

| A10 | A11 |
|---|---|
| ![A10](screenshots/a10-urun-moderasyonu.jpg) | ![A11](screenshots/a11-urun-detayi.jpg) |

| A20 kuyruk | A20 detay |
|---|---|
| ![A20](screenshots/a20-3d-modeller.jpg) | ![A20 detay](screenshots/a20-3d-model-detayi.jpg) |

| A22 | A23 |
|---|---|
| ![A22](screenshots/a22-anchor-fixture.jpg) | ![A23](screenshots/a23-proxy-mesh.jpg) |

### Kategoriler (A12) ve vitrin (A13)

- **A12:** 3 seviyeli ağaç, alt ağaç toplamlı ürün sayaçları; oluştur, yeniden adlandır, URL anahtarı, taşı (döngü ve derinlik kontrolü), sırala, gizle (müşteri ağacından alt ağacıyla çıkar). Yalnızca boş kategori silinir. Kategoriye zorunlu ürün alanları tanımlanır.
- **A13:** ana sayfa modülleri (Hero, Öne çıkan vendorlar, Editörün Seçimi, Yeni gelenler, Odaya göre). Taslak / yayında / arşiv, başlangıç-bitiş tarihi, sıralama, müşteri bileşeniyle önizleme, yayın kontrolleri. Herkese açık `GET /home` yalnızca onaylı vendor ve yayındaki ürünü döner; Keşfet sayfası modül varsa onları üstte gösterir.

| A12 | A13 |
|---|---|
| ![A12](screenshots/a12-kategoriler.jpg) | ![A13](screenshots/a13-vitrin.jpg) |

### Kullanıcılar (A24) ve admin ekibi (A14)

- **A24:** liste, arama, sayfalama. Risk sinyalleri SQL'de hesaplanır (30 günde aynı mesaj, 7 günde yazılan mağaza sayısı, mağaza raporları). E-posta maskeli. *Uyarı* (e-posta + audit), *geçici askı* 1/3/7/30 gün veya süresiz; askı oturumları kapatır ve süre dolunca kendiliğinden kalkar.
- **A14:** admin listesi, roller ve kapsadıkları alanlar, davetler (yeniden gönder / geri al), rol değiştir, devre dışı bırak / etkinleştir, oturumları kapat, "Yetkileri dışa aktar" (CSV). Admin kendi rolünü değiştiremez. **Son Süper Admin** advisory lock ve DB trigger ile korunur.

| A24 | A14 |
|---|---|
| ![A24](screenshots/a24-musteriler.jpg) | ![A14](screenshots/a14-admin-ekibi.jpg) |

### Ayarlar (A17, A18, A19, A26)

- **A17** politikalar: taslak → yayınla (önceki aktif sürüm aynı transaction'da arşivlenir; bir aktif ve bir taslak sürüm DB'de kısmi benzersiz indeksle garanti edilir), kural listesi, sürüm geçmişi.
- **A18** sistem ayarları: hedef süreler (vendor kararı, ürün inceleme, rapor), risk eşiği, varsayılan dil, admin bildirimleri, A26 birim fiyatları. Hepsi davranışa bağlıdır. Sistem durumu canlı kontrollerden gelir (DB, kuyruk/worker, depolama, e-posta, arama indeksi).
- **A19** planlar ve limitler: vendor ve kullanıcı planları matrisi + bu ayki kullanım. Düzenleme önce **etkiyi gösterir** (etkilenen üye, yeni limitin üzerinde kalan). Not zorunlu; `expected` ile karşılaştır-ve-yaz yapılır, araya giren değişiklik `409` alır.
- **A26** maliyet ve altyapı: seçili ayda visual search, AI (gerçek değer: 0), 3D işleri ve kuyruk durumları, ortalama işleme süresi. Tahmini ₺ maliyet yalnızca A18'de girilen birim fiyatlarla hesaplanır. Hatalı 3D işler için atomik "Yeniden dene".

| A17 | A18 |
|---|---|
| ![A17](screenshots/a17-politikalar.jpg) | ![A18](screenshots/a18-sistem-ayarlari.jpg) |

| A19 | A26 |
|---|---|
| ![A19](screenshots/a19-planlar-ve-limitler.jpg) | ![A26](screenshots/a26-maliyet-ve-altyapi.jpg) |

### Müşteri tarafı: görüşmeyi raporla

Müşteri ve vendor görüşme ekranında bayrak simgesi raporlama penceresini açar. Rapor A28 kuyruğuna düşer. Aynı görüşmede aynı kişinin tek açık raporu olabilir. Kısıtlanan görüşmede iki taraf da banner görür ve yazamaz.

![Görüşmeyi raporla](screenshots/g-gorusmeyi-raporla.jpg)

## Mimari ve güvenlik

- **Canlı yetki:** `RolesGuard` her istekte kullanıcıyı ve `AdminMember` kaydını DB'den okur. Token'daki role güvenilmez. Rol değişikliği ve devre dışı bırakma bir sonraki istekte geçerli olur. `JwtAuthGuard` da hesabı her istekte okur: silinmiş hesap `401`, askıdaki hesap `403 ACCOUNT_SUSPENDED` alır (herkese açık rotalarda misafir sayılır). Login ve refresh askıdaki hesabı ve devre dışı admini reddeder.
- **Audit log:** `admin_audit_logs` tablosuna kararla **aynı transaction'da** yazılır (`AuditService.record(tx, …)`). UPDATE/DELETE bir trigger ile engellenir; bakım için tek kaçış yolu `SET LOCAL keyif.audit_maintenance = 'on'`.
- **Atomik kararlar:** tüm karar uçları `UPDATE … WHERE status = beklenen` kullanır. Etkilenen satır yoksa `409`. Her karar türü için yarış testi `[201, 409]` döner.
- **Sayfalama:** tüm admin listeleri SQL'de sayfalanır (`limit` varsayılan 50, en fazla 200; `{ items, total, hasMore }`). Filtre, arama ve sayaçlar da SQL'dedir.
- **Veri bütünlüğü (DB düzeyinde):** son Süper Admin trigger'ı; tek aktif / tek taslak politika sürümü; e-posta başına tek açık admin daveti; görüşme ve raporlayan başına tek açık mesaj raporu; belge türü ve boyutu için CHECK kısıtları; `deliveredAssetId` benzersiz.
- **Dosyalar:** vendor ve itiraz belgeleri özel depoda (GENEL-04; her açılış audit'e yazılır). Tier 1 GLB ve proxy mesh yüklemeleri genel depoda. İçerik magic byte ile doğrulanır. Liste yanıtlarında URL yoktur; açarken 5 dakikalık imzalı bağlantı üretilir.
- **Gizlilik:** müşteri e-postası ve telefonu admin ekranlarında maskelenir. Adminler görüşmeleri artık `/inquiries/:id` ile okuyamaz; yalnızca A28'de bir rapor üzerinden açabilir ve her açılış audit'e yazılır.
- **Zaman karşılaştırmaları:** Docker DB saati ile API saati arasındaki farktan etkilenmemek için "incelemeden sonra değişti" bilgisi zaman damgası yerine `content_version` sayacıyla tutulur. UTC tarih sınırları SQL'de hesaplanır.
- **Web:** her ekranda yükleniyor / boş / hata / yetkisiz durumları; `AdminTable`, `DecisionModal`, `ConfirmModal`, `useAdminList` (sonsuz sayfalama). Tüm metinler tr + en.

## Vendor ve müşteri tarafıyla kesişen akışlar

Admin kararlarının karşı tarafta görünmesi için yapılan küçük değişiklikler (her biri ayrı commit):

| Akış | Değişiklik | Commit |
|---|---|---|
| Başvuru belgeleri | V02'de belge yükleme (`vendor/documents`: yalnızca sahip, yalnızca PENDING, en fazla 5, `FOR UPDATE` kilidi) | `85a5c7b` |
| Ürün yayından kaldırma | Vendor ürün listesinde rozet + gerekçe, düzenleyicide uyarı; kampanyalar kaldırılan ürünü saymaz | `f05a4cd` |
| İtiraz e-postası | Ekibe giden itiraz e-postası A18 `notify.newAppeal` ayarına uyar | `71d6407` |
| Görüşme raporlama | Müşteri ve vendor "Raporla"; kısıtlanan görüşme banner'ı | `82d232f` |
| Vendor durumu | Askı, geri alma ve yeniden açmada e-posta; A25 ihlal özeti V30 ile tutarlı | Faz 2 |

## Veritabanı değişiklikleri

| Migration | İçerik | Backfill |
|---|---|---|
| `20261003120000_admin_audit_log` | `AdminAuditLog` + değiştirilemezlik trigger'ı | — |
| `20261003150000_vendor_documents_and_admin_notes` | `VendorDocument` (+ CHECK'ler), `AdminNote`, `review_checklist`, `documents_requested_*` | — |
| `20261003180000_moderation_placement_proxy_meshes` | ürün inceleme/kaldırma alanları, `content_version` trigger'ı, `ReviewReport` karar notu, `ModelRequest.deliveredAssetId`, yerleşim türleri ve kategori kuralları, `ProxyMeshTemplate` | `content_updated_at`, yerleşim türleri |
| `20261003210000_categories_home_policies_settings` | kategori durumu, `CategoryField`, `HomeModule`, `Policy` + `PolicyVersion`, `SystemSetting` | 4 politika v1.0 ACTIVE |
| `20261003230000_admin_users_reports_messages` | `UserStatus`, `AdminRole`, `AdminMember` (+ son Süper Admin trigger'ı), `AdminInvite`, `MessageReport`, `InquiryThread.restrictedAt`, itiraz ve rapor numaraları | mevcut ADMIN → SUPER_ADMIN; itiraz/rapor numaraları oluşturulma sırasıyla |

Migration'lar ağırlıkla ekleme yapar (yeni tablo, kolon, enum, trigger). Mevcut veriye dokunan adımlar yalnızca tablodaki backfill'lerdir. Boş bir DB'de `prisma migrate deploy` + seed ile, `migrate diff` ile de şema farkı olmadığı doğrulandı.

## API uçları

Tüm uçlar `@Roles(ADMIN)` + `@AdminAreas(...)` taşır.

| Alan | Uçlar |
|---|---|
| Özet, analitik | `admin/overview` (+ `export.csv`), `admin/analytics` (+ `export.csv`) |
| Vendorlar | `admin/vendors` (liste, `counts`, `export.csv`, `next`, `:id`, `approve`, `reject`, `suspend`, `reinstate`, `reopen`), `:id/overview`, `:id/checklist`, `:id/notes`, `:id/documents/:documentId/link`, `:id/request-documents`; `admin/vendor-appeals`; `admin/campaigns` |
| Moderasyon | `admin/reviews` (`replies`, `reports`, `counts`, `hide`, `restore`, `approve`, `reject`, `uphold`, `dismiss`), `admin/queue`, `admin/message-reports` (`:id` audit'li, `decide`), `admin/audit-log` (+ `export.csv`) |
| Ürünler ve 3D | `admin/products` (`moderation`, `counts`, `next`, `reviewed`, `request-changes`, `take-down`, `restore`), `admin/assets`, `admin/model-requests` (+ `deliver`), `admin/placement`, `admin/proxy-meshes` |
| İçerik | `admin/categories` (+ `reorder`, `fields`), `admin/home-modules` (+ `preview`, `reorder`) |
| Kullanıcılar | `admin/users` (`counts`, `warn`, `suspend`, `unsuspend`), `admin/me`, `admin/admins` (+ `export.csv`, `invites`, `role`, `disable`, `enable`, `sessions/revoke`) |
| Ayarlar | `admin/policies` (+ `versions`, `publish`), `admin/settings`, `admin/system/status`, `admin/plans` (+ `preview`), `admin/costs` (+ `assets/:id/retry`) |
| Admin dışı | `GET /home`, `POST /inquiries/:id/report`, `GET/POST /auth/admin-invites…`, `vendor/documents` |

Tam liste Swagger'da: `http://localhost:3000/docs`. `packages/api-client` her fazda yeniden üretildi (`chore(api-client)` commit'leri).

## Test

```bash
# API birim + e2e (worker açık olmalı; 3D testleri worker'ı bekler)
cd apps/api && pnpm exec vitest run
cd apps/api && pnpm exec vitest run --config vitest.e2e.config.ts

# Web birim testleri ve tip kontrolü
cd apps/web && pnpm test && pnpm exec tsc --noEmit -p tsconfig.app.json
pnpm typecheck
```

| Paket | Sonuç |
|---|---|
| API birim | 15/15 (yeni: `glb-inspect.spec.ts` 4) |
| API e2e | 176/176 (worker açık) |
| Web birim | 96/96 |
| Typecheck | tüm paketler temiz |

Yeni e2e dosyaları (toplam 60 test): `admin-foundation` (15), `admin-vendors` (9), `vendor-documents` (3), `admin-moderation` (10), `admin-content` (9), `admin-users` (9), `admin-insights` (5). Kapsam: her admin controller için anonim 401 / müşteri 403 / vendor 403; rol alanları ve analistin salt okunurluğu; her karar türünde yarış testi `[201, 409]`; audit log'un değiştirilemezliği; son Süper Admin koruması; askıya alınan hesabın oturumunun hemen düşmesi; A28 görüşme açılışının audit'e yazılması ve maskeleme; plan düzenlemede karşılaştır-ve-yaz; Vendor Operasyonu rolünün kuyrukta yalnızca itirazları görmesi; kuyruk hatasında 3D işinin ve Tier 1 teslimatının geri alınması.

**Test altyapısı:** e2e paketleri seed admin yerine her çalışmada açılan ayrı bir süper admin (`e2e-admin@test.local`) ile çalışır; sonunda yalnızca o hesabın işlem kayıtları ve hesabın kendisi silinir, seed admin ile yapılan gerçek kararlar korunur. Test uygulaması tek bir yerel portta dinler (eşzamanlı isteklerde `ECONNRESET` olmaz). `auth.e2e` ve `rooms.e2e`'deki eski kırıklar #10'da giderildi. Testler paylaşılan geliştirme veritabanını kullanır; birkaç paket `@test.local` kaydı bırakır, çalıştırmadan sonra temizlenmeli.

## Yerelde çalıştırma

```bash
pnpm infra:up                                  # postgres, valkey, s3, mailpit
pnpm --filter './packages/*' build
cd apps/api && pnpm exec prisma migrate deploy && pnpm exec prisma db seed
cd apps/api && pnpm exec nest build && node dist/main.js    # :3000
cd apps/web && pnpm exec vite                                # :5173
cd apps/worker && pnpm exec tsx src/main.ts                  # 3D hattı
```

Admin (seed): `admin@keyif.local`. Davet, uyarı ve karar e-postaları Mailpit'te: `http://localhost:8025`.

## Bilinen sapmalar ve eksikler

**Bilinçli olarak yapılmayanlar**
- **AI:** AI sağlayıcısı yok. A06 "AI çıktıları" sekmesi boş durumla gösterilir; A19/A26'daki AI kullanımı `VendorAiUsage`'dan gelen gerçek değerdir (0). Sahte veri üretilmez.
- **2FA, IP kısıtlaması, KVKK talepleri** (A14, A24), **sponsorluk ağırlığı** (A19), **P95 / API SLO / uptime** kartları (A26), **proxy mesh otomatik üretimi** (A23): kapsam dışı, kartlar çıkarıldı.
- **Kullanıcı yorum raporu, kullanıcı yorum ön onayı, kalıcı kaldırma ve kullanıcı itirazı** (A06, A07, A21): yalnızca vendor raporları ve vendor cevabı ön onayı var. Yorum yalnızca **gizlenir** (geri alınabilir). Son kullanıcıya mesaj kararı itirazı da yok.

**Figma'dan sapmalar**
- Kabuk: Figma'daki sayfa başlığı altı sekme şeridi yerine, vendor portalıyla aynı desende ekranın altında sabit bir bölüm çubuğu (PR inceleme geri bildirimi); header'daki hızlı bağlantılar (Vendorlar, Moderasyon, İşlem Geçmişi) kaldırıldı, hepsi bu çubukta. Ekran görüntüleri eski sekme şeridini gösterir.
- A01–A04: "Vendor Ekle" ve başvurudaki "Kategori" beyanı yok. A27 maskeleme gerçek redaksiyon değil, açılıp kapanan bulanıklık katmanı. PDF önizlemesi tarayıcının görüntüleyicisine bağlı; "yeni sekmede aç" bağlantısı var.
- A10/A11: "AI açıklaması" kontrolü yok. "Düzeltme iste" vendor'a e-posta gönderir; vendor portalında ayrı bir görev kutusu yok.
- A12/A13: sürükle-bırak yerine yukarı/aşağı okları. Kategori zorunlu alanları vendor editöründe henüz zorlanmıyor. Kategori silmede gerekçe istenmez (yalnızca boş kategori silinir).
- A16: "Vendor yönlendirmesi" yerine **tasarıma yerleştirme** (REDIRECT event'i toplanmıyor); grafikler tek seri.
- A18: webhook, yedekleme, durum sayfası ve analitik servisi "yapılandırılmadı". Haftalık özet ve bazı bildirim türleri yok. Risk eşiği 0–100 puan yerine "6 kontrolden N başarısız".
- A19: "taslak → yayın" yerine önizlemeli doğrudan düzenleme + audit. "%80 uyarı" yalnızca metin, bildirim gönderilmez. Visual search kotası yalnızca gösterilir (bu branch'te görsel arama akışı yok).
- A20: ölçüm ve kesit araçları ile doku/materyal raporu yok. 3D için "Değişiklik iste" gerekçeli ret olarak çalışır.
- A22: yeni tür ekleme ve arşiv yok (türler kodda sabit). A23: editör henüz bu şablonları kullanmıyor.
- A14: "Rol ekle" yok (roller sabit). "Oturumları kapat" yenileme oturumlarını hemen bitirir; erişim token'ı en geç 15 dakikada düşer (devre dışı bırakma ise hemen etkili).
- A26: maliyet yalnızca girilen birim fiyatlarla tahmin edilir (fiyat 0 ise "tahmin yok").

**Altyapı notları**
- API e2e testleri geliştirme DB'sini paylaşıyor; ayrı test şeması kalıcı çözüm olur.
- Lint: bu branch'te değişen dosyalarda ESLint temiz. Tek istisna `consistent-type-imports` kuralı: Nest controller'larındaki DI importları çalışma zamanında gerektiği için `import type` yapılamaz (mevcut controller'larla aynı durum). Repo genelinde `pnpm lint`, `node_modules`/`dist` ve bu PR'ın dokunmadığı dosyalar (ör. `Field.tsx`) yüzünden zaten kırık.
- Haritalar MapTiler anahtarı ister; anahtar yoksa harita zemini boş görünür, pin ve adres yine gösterilir.

## İnceleme rehberi

Önerilen sıra (commit'ler faz sırasındadır; her `chore(api-client)` commit'i yalnızca üretilmiş istemcidir ve atlanabilir):

1. `8c47080` (+ `456886a`): temel: `roles.guard.ts`, `audit.service.ts` ve trigger, atomik karar kalıbı, `PageQueryDto`, web kabuğu (`AdminLayout`, `AdminTable`, `DecisionModal`).
2. `a818b71`, `85a5c7b`: vendor yönetimi ve V02 belgeleri.
3. `1d68bd6`, `f05a4cd`: moderasyon, ürün incelemesi ve kaldırma, 3D ve Tier 1 teslimi, yerleşim, proxy mesh.
4. `6d8f308`, `71d6407`: kategoriler, vitrin, politikalar, ayarlar.
5. `eb26381`, `82d232f`: roller (`admin-access.ts`), admin ekibi, son kullanıcı askısı, birleşik kuyruk, mesaj raporları.
6. `b727dac`: özet, analitik, planlar, maliyet.

Özellikle bakılmasını istediğim yerler: (a) `RolesGuard` + `@AdminAreas` ve analistin salt okunurluğu; (b) `JwtAuthGuard`'ın her istekte hesap okuması (performans/doğruluk dengesi); (c) son Süper Admin koruması (advisory lock + trigger); (d) audit log trigger'ı ve bakım kaçış yolu; (e) A28'in görüşme içeriğine erişimi ve maskeleme; (f) migration backfill'leri.
