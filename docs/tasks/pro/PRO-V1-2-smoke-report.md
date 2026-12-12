# PRO-V1-2 smoke test raporu (müşteri ve proje yapısı)

- Dal / commit: `feat/pro-v1-2-client-projects` @ `4f5e2b49` (detached checkout, kod değiştirilmedi)
- Tarih: 2026-12-12 · Test eden: Claude (bulut oturumu), iç mimar rolüyle tarayıcıdan (Playwright, Chromium, tr-TR)
- Hesaplar (hepsi yerel, kurgusal, `@example.test`): tasarımcı 1 (Pro), tasarımcı 2 (Pro), ücretsiz kullanıcı. Müşteriler kurgusal.

## Ortam

- Docker yok: Ubuntu Postgres 16 + PostGIS 3.4 + pgvector 0.6 kuruldu, `prisma migrate deploy` (v1-2 migration dahil) temiz geçti;
  `seed-bootstrap` ile plan tanımları + admin. Redis yerel. **S3 yok** (küçük resimler `null`), `MAIL_PROVIDER=noop`,
  `RATE_LIMIT_ENABLED=false`. API 3000, web (vite) 5173.
- Ödeme kapalı olduğundan Pro planı arayüzden alınamıyor ("Yakında"); Pro, admin uç noktası `POST /admin/users/:id/plan` ile atandı.
- three-edge-projection 403'ü: lockfile'daki commit `cc3904d` ayrı klasöre klonlandı, geçici `.pnpmfile.cjs` ile `file:`
  bağımlılığına yönlendirildi; sonra `pnpm-lock.yaml` geri alındı, `.pnpmfile.cjs` silindi (`apps/web/package.json` hiç değişmedi).
- Linkin süre dolumu, yerel DB'de `expires_at` geçmişe çekilerek denendi.

## Akış sonuçları

| #   | Akış                                                         | Sonuç                                                                                                                             |
| --- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| 1   | /profile → Projelerim → Yeni proje, iki yeni müşteriyle iki proje | GEÇTİ. Not: geçersiz telefonda mesaj hangi alan olduğunu söylemiyor (B8). `/rooms`'ta giriş yok (B10).                          |
| 2   | Ev bağla; set ve tasarımlar görünür; linkler; evi çıkar       | GEÇTİ. Set ve tekil tasarım listeleniyor, set üyesi tasarım tekrar edilmiyor; `/homes/:id`, `/homes/:id/designs/:setId`, `/editor/:id` açılıyor. Çıkarma anında. |
| 3   | Aynı evi ikinci projeye bağlama                               | GEÇTİ ("Bu ev başka bir projeye bağlı. Önce o projeden çıkar."). Hangi proje olduğu yazmıyor (B4). Çıkarınca diğer projeye bağlanabiliyor. |
| 4   | Durum, ad, not; durum filtresi                                | GEÇTİ (yenileme sonrası kalıcı, not temizlenebiliyor, 5 filtre doğru). Filtre URL'de tutulmuyor (B12).                            |
| 5   | Müşteri düzenle / başka müşteri ata / kaldır                  | GEÇTİ (DB ile doğrulandı). Kaldırma yolu gizli ve yanlış etiketli (B5); kaldırılan müşterinin verisi silinemiyor (B2).            |
| 6   | Süresiz + 7 günlük link, gizli pencere, iptal                 | GEÇTİ: anonim sayfada e-posta/telefon DOM'da ve API yanıtında yok, form/buton/link yok, `noindex`, `Referrer-Policy: no-referrer`; iptal ve süre dolumu → "Bu link geçersiz, süresi dolmuş ya da iptal edilmiş." **Ama B1.** |
| 7   | İkinci kullanıcı ile `/projects/<id>`                         | GEÇTİ: "Proje bulunamadı." API'de GET/PATCH/DELETE/shares/home unlink ve kendi projesine 1. kullanıcının evini bağlama → 404.   |
| 8   | Ücretsiz hesap `/projects`                                    | GEÇTİ: "Yeni proje" yok, plan uyarısı ve `/plans` linki var. Ama `/plans` çıkmaz sokak (B3).                                       |
| 9   | Projeyi sil                                                   | GEÇTİ: onay var; ev (2), tasarım (3), set (1) sayıları aynı; `project_shares` 0; eski link geçersiz; eski URL "bulunamadı"; geri tuşu silinen projeye dönmüyor. Müşteri kaydı kalıyor (B2). |

## Bulgular (önem sırasına göre)

### Yüksek

**B1 — İptal edilen link "oluşturulan link" kutusunda kalıyor; link satırları birbirinden ayırt edilemiyor.**
- Adım: Proje → Süresiz link oluştur → Geçerlilik 7 gün → Link oluştur → listede ilk "İptal et".
- Beklenen: Hangi linki iptal ettiğim belli olmalı; iptal edilen link kopyalanabilir durumda kalmamalı.
- Olan: Liste en yeniden eskiye sıralı ve satırlar yalnızca "Oluşturma: 12.12.2026 · Bitiş: …" gösteriyor (URL, son karakterler
  ya da etiket yok). İlk "İptal et" 7 günlük linki iptal etti; üstteki yeşil kutu hâlâ o (artık geçersiz) URL'yi "Kopyala"
  düğmesiyle gösteriyor. Aynı gün aynı süreyle iki link açılırsa hangisinin müşteriye gittiği hiç anlaşılmaz → tasarımcı
  ölü link gönderebilir ya da yanlış linki iptal edip açık kalmasını istemediği linki canlı bırakabilir (gizlilik).
- Yer: `apps/web/src/pages/ProjectPage.tsx:251` (`created` iptalde temizlenmiyor), `:279-287`, `:291-293`;
  API `GET /projects/:id/shares` satırı tanımlayacak bir alan (ör. etiket ya da token son 4 hanesi) döndürmüyor.

**B2 — Müşteri kaydı arayüzden silinemiyor; proje silinse / müşteri kaldırılsa da e-posta ve telefon kalıyor.**
- Adım: Projeden müşteriyi kaldır ya da projeyi sil.
- Beklenen: Artık kullanılmayan müşterinin iletişim bilgisini silebilmeliyim (spec A5 "en az veri"; API'de `DELETE /clients/:id` var).
- Olan: `clients` tablosunda kayıt e-posta/telefon/notla duruyor; web'de müşteri listesi ya da silme yok, kayıt yalnızca
  "Müşteri" açılır listelerinde görünmeye devam ediyor. Tek çıkış hesabı silmek.
- Yer: `apps/web/src/projects/projects.api.ts` (yalnızca `PATCH /clients/:id`, delete hook yok); `ProjectPage.tsx` `ClientCard`.

**B3 — Ücretsiz kullanıcı için `/projects` → `/plans` çıkmaz sokak; metinler yanlış.**
- Adım: Ücretsiz hesapla `/projects` → "Planları gör".
- Beklenen: Pro'nun ne getirdiği (müşteri projeleri) ve nasıl alınacağı.
- Olan: `/plans`'ta Pro/Studio kartlarında "müşteri projeleri / Pro araçları" hiç geçmiyor, tüm ücretli planlar "Yakında".
  Uyarı "Mevcut projelerin açık kalır." diyor (hiç projesi olmayan kullanıcıya anlamsız); altındaki boş durum
  "Her müşterin için bir proje aç…" diye yapamayacağı bir eyleme çağırıyor; durum filtreleri de boşuna gösteriliyor.
- Yer: `apps/web/src/pages/ProjectsPage.tsx:63-68`, `:98-115`; `tr.json` `projects.proOnly`, `projects.emptyBody`; Plans sayfası özellik listesi.

### Orta

**B4 — "Başka projede" uyarısı hangi projede olduğunu söylemiyor; seçim listesi o evleri işaretsiz sunuyor.**
- Adım: A projesine bağlı evi B projesinde "Ev bağla" listesinden seç → Bağla.
- Beklenen: Ev ya listede "(X projesinde)" diye işaretli/pasif olmalı ya da uyarı proje adını/linkini vermeli.
- Olan: Liste tüm evleri eşit sunuyor; 409 sonrası "Bu ev başka bir projeye bağlı. Önce o projeden çıkar." 10+ projede tasarımcı elle arar.
- Yer: `ProjectPage.tsx:186` (`candidates` yalnızca bu projedekileri çıkarıyor); API 409 gövdesi proje bilgisi taşımıyor.

**B5 — Müşteriyi kaldırma gizli ve yanlış etiketli.**
- Adım: Müşteriyi projeden kaldırmak.
- Olan: "Müşteriyi değiştir" → listeden "Müşteri yok" → **"Müşteriyi bağla"**. Kaldırma için "bağla" düğmesi; ayrıca
  formda varsayılan seçim "Yeni müşteri" olduğu için iki boş alan açılıyor.
- Yer: `ProjectPage.tsx:124`, `:160-168`; `tr.json` `projects.assignClient`.

**B6 — Müşteri kartı ortak müşteri kaydını düzenliyor, uyarı yok.**
- Olan: Bir müşteri birden çok projeye bağlanabiliyor (A4). Bir projedeki müşteri kartında telefonu değiştirmek
  diğer projelerdeki aynı müşteriyi de değiştiriyor; kartta "bu müşteri N projede" bilgisi yok.
- Yer: `ProjectPage.tsx` `ClientCard` `save` (`PATCH /clients/:id`).

**B7 — Ev/set/editör sayfalarından projeye dönüş yok; proje bağlamı kayboluyor.**
- Adım: Proje → ev ya da set linki.
- Olan: Ev sayfası "Odalarıma dön", set sayfası "Eve dön" gösteriyor; ev sayfası hangi projeye bağlı olduğunu söylemiyor.
  Tasarımcı her seferinde `/projects`'ten yeniden başlamak zorunda.

**B8 — Geçersiz telefon/e-posta hatası hangi alan olduğunu söylemiyor.**
- Adım: Yeni proje, Telefon "0532 abc" → Projeyi aç.
- Olan: "Bazı alanlar geçersiz. Lütfen kontrol et." (alan işaretlenmiyor). Telefon `type=tel` istemcide doğrulanmıyor;
  sunucu kuralı `^[0-9+()\-. ]{4,40}$` (`apps/api/src/projects/projects.dto.ts:11`) kullanıcıya hiç anlatılmıyor.

**B9 — Gizlilik metni proje adındaki müşteri adını kapsamıyor.**
- Olan: Proje adı paylaşım sayfasında başlık ve sekme adı olarak görünüyor. Tasarımcılar adı doğal olarak
  "Ayşe Y. — Çankaya daire" gibi yazıyor (spec ve e2e örnekleri de böyle). "Müşteri bilgileri … paylaşım linkinde
  gösterilmez" metni, adın görüneceğini söylemediği için yanıltıcı. Link açık olduğu sürece adı bilen herkes görür.
- Yer: `tr.json` `projects.clientPrivacy`, `projects.sharesHint`.

### Düşük

- **B10** — Yeni Pro kullanıcı `/rooms`'ta "Projelerim"i görmüyor (onboarding ekranı açık, `RoomsPage.tsx:127`); tek giriş
  `/profile`. `/projects`'in geri oku her zaman `/rooms`'a gidiyor (`ProjectsPage.tsx:53`), profilden gelen kullanıcıyı da.
- **B11** — `/projects/abc` gibi geçersiz id "Proje yüklenemedi. Tekrar dene" gösteriyor (API 400), "bulunamadı" değil;
  "Tekrar dene" işe yaramaz (`ProjectPage.tsx:37` yalnızca 404'ü not-found sayıyor).
- **B12** — Durum filtresi URL'de değil; yenileyince "Tümü"ye dönüyor. Yeni proje formunda durum seçilemiyor (API destekliyor).
- **B13** — Süresi dolan link listeden sessizce kayboluyor ("süresi doldu" bilgisi yok); hiç aktif link yokken boş durum
  metni yok; link yalnızca oluşturulduğu anda kopyalanabiliyor (sonradan yeniden kopyalama yok; tasarım gereği ama metinde söylenmiyor).
- **B14** — Tasarım satırı "Mehmet ofis · Mehmet ofis" gibi (tasarım adı = oda adı) tekrar ediyor; paylaşım sayfasında da aynı.
- **B15** — Şablondan açılan evlerin adı boş (`homes.name` NULL); projede oda adıyla görünüyor, aynı şablondan iki ev aynı
  adla listelenir. (v1-2 öncesi davranış, ama proje seçiminde karışıklık yaratıyor.)
- **B16** — Proje sayfası form ağırlıklı: asıl iş (evler/tasarımlar) müşteri formunun altında; müşteri kartı her zaman
  düzenleme modunda. Mobilde (390 px) taşma yok ama evlere ulaşmak için uzun kaydırma gerekiyor.

## Bir iç mimarın gerçek işinde eksik kalanlar

- Müşteri listesi/arama ve müşteri silme (B2); projede arama, sıralama, son güncelleme tarihi, kapak görseli yok.
- Paylaşım sayfası yalnızca ad listesi: görsel (bu ortamda S3 olmadığı için küçük resimler boş, canlıda kontrol edilmeli),
  plan, 3B, ürün listesi, tasarımcı iletişim bilgisi ya da logo yok (spec'e göre v1-5).
- Proje başına tarih/teslim, bütçe, adres alanı yok (A5 bilinçli kısıt; adres gerçek işte çoğu zaman gerekiyor).
- Ödeme kapalıyken Pro'ya geçişin kullanıcı tarafı yolu yok; Pro yalnızca admin ataması (beklenen, ama B3 ile birleşince kullanıcı takılıyor).

## Kapsam dışı / doğrulanamayanlar

- Küçük resimli paylaşım görünümü (S3 yok), e-posta doğrulaması (noop), hız sınırları (kapalı), Pro'dan düşürme sonrası davranış.
- Otomatik testler (`projects.e2e.ts`, `ProjectsPage.test.tsx`) bu smoke'ta çalıştırılmadı.
