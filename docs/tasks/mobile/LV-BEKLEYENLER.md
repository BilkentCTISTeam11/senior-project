# LV — bekleyen işler (başlanamayanlar ve neyi bekledikleri)

Durum tarihi: 2026-11-15. Sahibi: kot-plan penceresi. Bu dosya, başlanamayan işlerin bağlamdan kaybolmaması için
tutulur; bir iş başladığında ya da engeli kalktığında satırı güncellenir. Spec dosyaları `docs/tasks/mobile/` altında.

## A. Ulaş'ın taramalarını ve ölçülerini bekleyenler (asıl hedef: taramadan tanıma)

| İş | Spec | Bekleneni | Not |
|---|---|---|---|
| LV-0a / LV-0b telefon ölçüm koşusu | LV-00-plan, LV-1c | Telefonda DEBUG tarama (hiç koşmadı) | Hangi kanalın (mesh / derinlik / ek geçiş) kullanılacağını bu belirler (Gate F) |
| LV-1 kalibrasyon taramaları (L1–L7, S1–S7) | LV-1-calibration-capture | Ulaş'ın L/S taramaları | Ham tarama dosyaları `~/Downloads`'ta kalır, repoya girmez (CON-12) |
| LV-2 eşiklerin ayarı, LV-2b (Swift çıkarıcı), LV-2c (telefonda örnekleyici) | LV-2-floor-extractor | LV-1 taramaları | LV-2a hazır. Bilinen sınırlar: ilişkili gürültüyü ilk tahmin göremiyor; 12 mm gürültüde bozuluyor; iki basamağı eksik merdiven dizisi yakalanmıyor; eşya kutusu olmayan alçak koltuk/bank "orta" çıkabiliyor; `riser` ölçülmüyor (null). Takip: Swift yorumu "ızgaranın sıfırı RoomPlan zemini" diye düzeltilecek |
| LV-3 ilk teslim: bul + onayla (zemin) | LV-3 | LV-2 + taramalar | İnceleme ekranı, tek duvara bitişik yükseltilmiş alan |
| LV-5a tepsi tavan taramadan | LV-5a-tray-ceiling | Taramalar + mezura: eğim genişliği, düz kenar genişliği, düşüş | Tavan kesiti (8d) hazır; LV-5a `profile` gönderecek |
| LV-5d | LV-5d | Taramalar | |
| LV-6b / LV-6c merdiven kanıtı | LV-6-stair-evidence | Merdiven taramaları + basamak ölçüleri | `stairFromScanObjects` (P3-6l) `evidence` girdisini bekliyor |
| LV-7 çok odalı kotlar | LV-7 | Taramalar + RoomPlan ev modeli (P3-2) | |
| Salon tavanı varsayılanları | LV-8d-frame-profile §4 | Mezura ölçüleri | Şimdiki 40 / 30 / 20 cm tahmin |

| Tarama sırasında kot / basamak / tavan çerçevesi için canlı kutulama (M9'un nesne kutuları gibi) | LV-00-plan §5 (canlı ipucu yalnızca A/B kanalıyla) | Ulaş isteği 2026-11-16; LV-2 telefonda çalışınca (LV-2c) | İlk teslim tarama sonrası inceleme ekranıydı; Ulaş tarama sırasında görmek istiyor |
| Taramadan tavan çerçevesi (koltuk ve yemek takımı üstü) ve giriş asma tavanı editörde | LV-5a, LV-5b | LV-1 taramaları; L1'de tavan 269 / 259 / 238 cm seviyeleri ölçüldü | Ulaş 2026-11-16: algılanmış olsa bile editörde görünmüyor (henüz yapılmadı) |

| Taramada geçici fotoğraf saklama (herkes için) | yok, yazılacak | Ulaş kararı 2026-11-16: "2 olsun" (geçici fotoğraf herkes için). Önce: kapsam (ne kadar süre, hangi kareler, ne amaçla), tarama izni metni ve gizlilik politikası değişikliği, avukat paketi (2026-11-14 gönderilen T1–T8 / L1–L13 güncellenir), CON-12 kuralının güncellenmesi, M9'un OBJECT_PHOTOS izniyle ilişkisi | Kod, metin ve hukuk onayı tamamlanmadan yazılmaz; tarama oturumundan sonra spec |

## B. Başka pencereyi ya da kararı bekleyenler

| İş | Spec | Bekleneni | Not |
|---|---|---|---|
| LV-8j eğimli çatı | LV-8ijk plan | RoomPlan'ın bina kabuğu (P3) | Karar: önce elle, sonra türetilmiş; beşik ve kırma çatı önce |
| LV-8g-3 çatıya oturan açıklık ürünü | LV-8efg | Katalog: çatı montajlı açıklık tipi + manifest doğrulayıcı | Geçici gökyüzü kartı o zaman silinir |
| Işık yarığı (C9) | LV-8d-3 §7 (çıkarıldı) | Katalog: lineer ışık ürünü; tasarım katmanı öğesi olarak | Oda alanı olarak yapılmayacak (ADR-1) |
| Gerçek lamba verisi | LV-8i §9 | Katalog: `luminousFluxLm`, `cctK`, `beamAngleDeg`, yayıcı konumu/şekli, difüzör ağı adı | O zamana kadar render "tahmini" notu gösterir |
| Kalın duvarda cep kapı / derin pencere | LV-8k §9 | Katalog kararı | `openingHostOf` 0.10'da kalıyor |
| LV-8i-2 sunucu render'ı | LV-8i §2 | Ulaş: "sonra" (tarayıcı render'ını gördükten sonra); hukuki bakış (Blender GPL, kullanıcıya dönük kullanım); ai-server kapasitesi | Ücretli bulut yalnızca Ulaş'ın açık onayıyla |
| Telefonda render | LV-8i §6 | Ulaş'ın telefonunda ölçüm | v1 yalnızca masaüstü WebGPU |
| Dışarıdan bakışla render (duvarları keserek) | LV-8i | Ulaş isterse | Şimdi düz bir ret metni |
| İç kapılardan gün ışığı politikası | LV-8i (rapor notu) | Ulaş'ın kararı; oda verisinde açıklığın dışa mı içe mi baktığı alanı yok | Canlı görünüm de bugün böyle |
| Doğrama engelleri AI yerleşiminde / M9 otomatik uygulamada | LV-8f | M9 ile anlaşma | `DESIGN_WALLS_ENABLED` açılmadan önce şart |
| Draco çözücü adresi (gstatic) | LV-8i §9 | Katalog: kayıtlı modellerde Draco var mı | "Hiçbir şey cihazdan çıkmıyor" demeden önce |
| Tarayıcı / telefon elle testleri, e2e | LV-8-retest-list | Ulaş'ın testi (ortak demo) | Hiçbiri koşmadı |
| LV-3s: M8-11 adaylarının SCAN etiketi (mobil) | LV-3s | LV-3 ile birlikte | |
| RoomPlan ev görünümünde alan kapakları (dollhouse dizileri) | LV-8c | RoomPlan | |
| LV-8k-2b (ev okuma modeline `wallThickness`), 2d-1 (ev görünümü kabukları, kesit kapakları `wallCap`, merdiven engelleri), 2d-2 (ev kabuğu), 2e | LV-8k-2 rev 2 | RoomPlan: dosyalar onların; birlikte yapılacak | Sunucu ev bağlamını bilmiyor: etkisiz değer SHAPE kontrolünde sayılıyor (kayıtlı sınır) |
| ADR-1 Q4 (tavan sistemi + hazır tavan), Q5/Q6 varsayılanları | LV-8-ADR-1 | Katalog (CV2-23) / Ulaş | `CEILING_PRESET` bölgesi o zamana kadar reddediliyor |

## C. Şimdi yürüyenler (engel yok)

| İş | Durum |
|---|---|
| PR #160 (8d-3, 8k-1, 8i) | BİRLEŞTİ (2026-11-15 22:04 UTC, main 21117212); deploy yapılmadı |
| LV-8k-2 ortak duvar kalınlığı | Spec rev 2 hazır; ilk parça (2a + 2c-1: oda editöründe ortak duvar salt-okunur, niş 8 cm) `feature/lv-next`'te commit'li (cad1402f). Kalan parçalar B bölümünde |
| LV-2a hesap çekirdeği (Python, çevrimdışı) | Yazıldı ve incelendi (`apps/mobile/scripts/lv1/lv2_floor.py`, sentetik sonuçlar `LV-2a-synthetic-results.md`, spec §13 Rev 3). Tüm eşikler geçici. Kalan: LV-2b (Swift), LV-2c (telefonda örnekleyici) ve eşik ayarı — hepsi A bölümünde, taramaları bekliyor |

| `feature/lv-next` (8k-2 ilk parça, LV-2a, bu not dosyası) | Yerelde, main (21117212) içine alınmış hâliyle 4aff4bc5; push / PR Ulaş'ın onayıyla |

| LV-8f-4 tasarımda duvar açıklığı (M9 perde sorusu) | Ulaş 2026-11-16: şimdi yap; mimar incelemesi ve kodlama başlıyor (ayrı dal, origin/main'den) |
| Duvar eşleştirme düzeltmesi (LV-1d) telefonda doğrulama | Ulaş 2026-11-16: M9'un demo testi bitince yeni Debug derlemesi + 2 kısa salon taraması |

## Kurallar (unutulmasın)

- Push / PR / birleştirme / deploy: Ulaş'ın bu penceredeki açık onayı; bu pencerenin push ve PR komutları izin
  sınıflandırıcısına takılıyor, komutu Ulaş'a `!` ile vermek gerekiyor. CI: `~/projects/ci-mirror-run.sh <dal>`
  (Ulaş başlatır).
- Ham tarama verisi ve hücre başına veri repoya girmez. Eğitim karelerine, ai-server'a, kimlik bilgilerine dokunulmaz.
- Ücretli model / servis yalnızca Ulaş'ın açık onayıyla.
