# AI planı v2: Haiku ile oda tasarımı ve taranan ürün tamamlama

## Bağlam

**Sorun.** Kullanıcı editörde saatlerce elle uğraşmasın. Sahibin istediği iki özellik var:

1. **Prompt'tan tam oda.** Kullanıcı yazar, AI yapar:
   - Oda planını (şekil, duvar, kolon, kapı ve pencere) kurar.
   - Odanın her katmanı için ürün seçer: parke, boya, aydınlatma, kapı, mobilya, beyaz eşya, perde, süpürgelik.
   - Seçilen ürünleri (kullanıcınınkiler dahil) tasarım açısından en mantıklı yere yerleştirir.
2. **Satıcının LiDAR / Object Capture taraması.** Görünmeyen ve çekilemeyen tarafları mantıklı şekilde tamamlanır. Parlak ürünler, sahibin kuracağı NeRF hattından geçip uygulamaya konabilir hale gelir.

Model **Claude Haiku 5.5** (`claude-haiku-5-5`). Test bütçesi Console'daki $100 kredi.

Bu plan `docs/tasks/ai/AI-00-plan.md` taslağının (henüz commit edilmedi) yerine geçer. Uygulamanın ilk adımı o dosyayı bu planla yeniden yazmaktır.

**Temel kural: Haiku karar verir, kod uygular.**
- Haiku metin ve görsel okur, yapılandırılmış JSON döndürür. Koordinat hesabı ve 3B geometri üretemez.
- Yerleşimi `scene-engine` çözer, mesh onarımını Blender yapar.
- Haiku stratejiyi seçer ve sonucu render üzerinden değerlendirir.

## Koddan çıkan gerçekler (yeniden kullanılacaklar)

**Sahne ve oda yapısı**
- **Oda:** `RoomDocument` (`packages/scene-schema/src/index.ts:194`) şunları taşır: `floorPolygon`, `ceilingHeight`, `openings`, `structures` (COLUMN/WALL), `structureOpenings`, `raisedAreas`, `ceilingAreas`.
- **Oda oluşturma uçları:** `POST /rooms/rect`, `POST /rooms/polygon` ve `/rooms/from-template` hazır (`apps/api/src/rooms/dto/room.dto.ts:112-193`).
- **Tasarım:** `SceneDocument` (`index.ts:419`) şunları taşır:
  - `items` (`PlacedItem`, `origin: 'MANUAL' | 'AI'` alanı zaten var).
  - `floor`, `walls`, `defaultWall` ve `ceiling` için `MaterialRef`. SURFACE ürünü (parke, boya) buraya bağlanır.
  - `openings` (`OpeningFinish`: kapı/pencere ürünü), `baseboard`, `curtainRails`, `structureFinishes`.
  - `lighting` (preset + fixtures).

**scene-engine'de hazır olanlar**
- Doğrulama: `validateScene` (validation.ts:214; çakışma, kapı açılımı, yürüme yolu vb.), `walkwayClearance`.
- Duvar ve konum: `snapFootprintToWalls`, `nearestMountWall`/`wallMountPoint`, `defaultWallMountHeight`, `findFreeOffsetOnWall`.
- Yüzey ve açıklıklar: `surfaceSpot`, `productFitsOpening`, `railForWindow`.
- Işık, ölçü, maliyet: `resolveFixtureLights`/`lightBudget`, `productDimsOf`, `summarizeCost` (eşya, yüzey m²/litre, kapı/pencere fiyatı).
- **Eksik olan:** otomatik yerleşim (layout solver) yok. Boş yer bulan tek yardımcı, açıklıklar için `findFreeOffsetOnWall`.

**Editör (web)**
- Zustand store: `apps/web/src/editor/editor.store.ts`. Her değişiklik `commit()` (:1750) üzerinden geçer, geri alma derinliği 30.
- `addItem` her zaman `origin: 'MANUAL'` yazar. `addBundle` birden fazla ürünü tek geri alma adımında ekler.
- Müşteri editöründe AI sekmesi yok. Mevcut `AiPlaceholder` satıcı ürün editöründe (`VendorProductEditPage.tsx:1359`).

**Katalog**
- `GET /products` (`catalog/dto/product-query.dto.ts:35`) şu filtreleri alır: `kind`, `surfaceTarget`, `category`, `roomType`, `priceMin`/`priceMax`, `style`, `colour`, `material`, `anchorType`, `has3d`. Sayfa başına en fazla 60.
- `GET /products/batch` en fazla 100 ürün döndürür.
- Kategori ağacı (`apps/api/prisma/seed/catalog-v2-tree.json`): aydınlatma, beyaz eşya, yapı elemanları (kapı/pencere/korniş), yüzey malzemeleri (parke/boya/fayans) ve daha fazlası.

**Haklar ve kota**
- `PlanDefinition.aiEnabled/aiAllowance` ve `UserSubscription.aiAllowanceRemaining` var.
- `EntitlementsService.assertUser(userId, 'ai.propose')` var ama hiçbir yerden çağrılmıyor ve hakkı düşürmüyor.
- Admin tarafında AI birim maliyeti ve aylık bütçe ayarları var. Kabul edilen öneriler `AI_ACCEPT` olayı olarak kaydediliyor.

**Obje çekimi**
- Telefondan sadece `model.usdz` (`.reduced`) çıkıyor. Ham fotoğraflar rekonstrüksiyondan sonra siliniyor (`ObjectReconstruction.swift:99`).
- Worker hattı:
  - Blender ile dönüştürme; decimate ve doku küçültme zaten yapılıyor (`apps/worker/src/convert.ts:64-100`).
  - Ardından `normalizeGlb` → `validateGlb` → `ADMIN_REVIEW`.
- Delik doldurma, simetri tamamlama veya parlaklık tespiti için hiç kod yok.
- `BLENDER_MODE` tunnel (ai-server) kurulumunda `off`.
- M8 planı (`docs/tasks/mobile/M8-00-plan.md:298-305`) zaten şu kararları içeriyor:
  - "Düz taban kapağı + Blender'da delik doldurma".
  - Karar 15: parlak ürünler için NeRO / Ref-NeRF.
  - Karar 14: üretim GPU'su ai-server olamaz.

## Mimari

```
apps/api/src/ai/                 yeni AiModule
  ai.client.ts                   tek SDK sarmalayıcı (Haiku, structured output, cache, refusal, kullanım kaydı)
  room-designer/                 Bölüm A aşamaları
  capture-judge/                 Bölüm B'nin Haiku tarafı
packages/scene-engine/src/layout/  yeni deterministik yerleşim çözücü (DB'siz, saf fonksiyon, test edilebilir)
apps/worker/src/repair/          Blender onarım betikleri + yeni iş tipi
```

- **Anahtar ve SDK:** Anahtar sadece `apps/api` ortamında durur (`ANTHROPIC_API_KEY`, repo dışında). Bağımlılık `@anthropic-ai/sdk` olur.
- **Çağrı ayarları:** Her çağrıda `output_config.format` ile JSON şeması ve `effort: low|medium` kullanılır. `temperature` gönderilmez (Haiku 5.5 reddediyor). Kararlı talimat ve şema önekinde prompt caching açılır.
- **Hata durumları:** `stop_reason: refusal` ve `max_tokens` kodda ele alınır. Haiku 5.5'te sunucu tarafı fallback yok.
- **Testler** SDK'yı mock'lar. CI'da anahtar olmaz.

## Bölüm A: Prompt'tan oda tasarımı

### Aşamalar (her biri ayrı ve küçük bir Haiku çağrısı, aralarında kod)

**A1. Brief → Tasarım Özeti (Haiku).**
- Girdi: kullanıcı metni, fiyat aralığı, varsa mevcut oda özeti.
- Çıktı JSON'u:
  - `roomType`, `style[]`, `palette`.
  - `budget` ve katmanlara bütçe dağılımı (zemin, duvar, aydınlatma, kapı/pencere, mobilya, beyaz eşya, tekstil).
  - Slot listesi, örneğin `{slot:"sofa", category:"koltuk", count:1, priority, mustHave}`.
  - Oda kurulacaksa oda isteği: ölçü, kapı ve pencere yönleri, kolon.

**A2. Oda planı.**
- **Oda yoksa:** Haiku, `RoomDocument` alt kümesini döndürür (dikdörtgen veya basit poligon, `openings`, `structures`). Bu alt küme `RoomDocumentSchema` ve `validateStructures` ile doğrulanır. Oda mevcut `/rooms/rect|polygon` servis mantığıyla oluşturulur.
- **Oda varsa** dokunulmaz. Sadece "kapı ekle" gibi açık istekler `findFreeOffsetOnWall` ile uygulanır.
- `source` için ilk sürümde `CONFIGURATOR_POLYGON` kullanılır. AI kaynağı tasarım tarafında saklanır (bkz. Kararlar 3).

**A3. Aday çekme (kod, LLM yok).**
- Her slot için `ProductQueryDto` mantığıyla sorgu: `has3d=true`, `roomType`, `category`, `style`, slot bütçesi `priceMax`, `anchorType`.
- Yüzey slotları için `kind=SURFACE` ve `surfaceTarget`.
- Kapı ve pencere için `productFitsOpening`.
- Oda boyutuna sığmayanlar `productDimsOf` ile elenir.
- Slot başına en fazla 8–12 aday; kompakt satır: `id | ad | fiyat | ölçü | stil | renk | malzeme`.

**A4. Ürün seçimi (Haiku).**
- Her slot için bir ürün ve varyant seçilir, kısa gerekçe yazılır.
- Sunucu `summarizeCost` ile toplamı hesaplar. Bütçe aşılırsa en az önemli slotun daha ucuz adayına deterministik olarak geçer. Haiku'ya tekrar sorulmaz.
- Kullanıcının elle seçtiği ürünler bu aşamaya "sabit" olarak girer.

**A5. Anlamsal yerleşim (Haiku).**
- Koordinat yerine ilişki döndürür, örneğin:
  - `{item:"sofa", zone:"living", against:"wall:2", facing:"tv_unit", centeredOn:"wall"}`
  - `{item:"rug", under:["sofa","coffee_table"]}`
  - `{item:"curtain", onWindow:"opening:w1"}`
  - `{item:"pendant", above:"dining_table"}`
- Girdi olarak kompakt oda özeti alır: duvar uzunlukları, kapı ve pencere konumları, kolonlar.

**A6. Yerleşim çözücü (kod, yeni: `packages/scene-engine/src/layout/`).**
- Her ilişki için aday pozisyonlar üretilir:
  - Duvara dayalı: duvar boyunca örnekleme + `snapFootprintToWalls`.
  - Duvara monte: `wallMountPoint` + `defaultWallMountHeight`.
  - Yüzey üstü: `surfaceSpot`.
  - Perde: `railForWindow`.
  - Tavan: ilgili eşyanın üstü.
- Adaylar şu ölçütlerle puanlanır: kapı açılımı ve yürüme yolu (`walkwayClearance`), ilişkiye uygunluk, karşılıklı bakma, kenar boşlukları.
- Büyükten küçüğe açgözlü yerleştirme yapılır. Her adım `validateScene` ile kontrol edilir.
- Aydınlatma için `resolveFixtureLights` + `lightBudget` ile tavan ve ana ışık sayısı ayarlanır, `lighting.preset` brief'ten seçilir.
- Zemin, duvar ve tavan `MaterialRef`'leri, `baseboard`, `curtainRails` ve `openings` finişleri doğrudan yazılır.
- **Onarım:** Kalan BLOCK sorunları bir kez Haiku'ya özet olarak gönderilir ("koltuk kapı açılımına giriyor"). Gelen yeni ilişkilerle bir tur daha çözülür. Yine çözülmeyen eşya öneriden düşer ve kullanıcıya söylenir.
- **Özel mod "sadece yerleştir":** Kullanıcının seçtiği veya odadaki ürünler A4 atlanarak doğrudan A5–A6'ya girer. Kullanıcı isterse bunlara dokunulmaz; istemezse yeniden düzenlenir.

**A7. Uygulama ve onay (web + mobil WebView).**
- Yeni uç `POST /designs/:id/ai/propose` → sonuç bir `SceneDocument` önerisi + maliyet özeti + gerekçeler. Kaydedilmez.
- Kontrol: `assertUser('ai.propose')` + hakkın düşürülmesi.
- Editörde yeni store aksiyonu `applyAiProposal(proposal)`: tek `commit()`, tek geri alma adımı, eşyalar `origin:'AI'`.
- Yeni AI paneli `ToolRail`'e eklenir. İçeriği:
  - Brief kutusu, fiyat aralığı, mod (tam oda / sadece yerleştir / sadece ürün seç).
  - Katman bazında önizleme: her slotta tut, sil veya "başka öner".
- "Başka öner" yalnız o slot için A3–A6'yı tekrar çalıştırır.
- Kabul edilen öneriler `AI_ACCEPT` olayına yazılır.

### Haiku maliyeti (tahmin, ilk hafta ölçülecek)

- Tam oda yaklaşık 4–5 çağrı (A1, A2, A4, A5, onarım). Toplam ~40K giriş ve ~12K çıkış token.
- Haiku 5.5 fiyatı $0.10 / $0.50 per 1M token → **oda başına ≈ $0.01**. $100 ile kabaca 10 000 oda tasarımı.
- Önbellek ile daha da düşer.
- Kullanım kaydı yeni bir tabloya yazılır. Gerçek token sayıları bu tablodan raporlanır.

## Bölüm B: Taranan ürünün görünmeyen tarafları ve parlak ürünler

**Dürüst sınır.** Haiku 3B geometri üretemez. Tamamlamayı Blender betikleri yapar, Haiku stratejiyi seçer ve sonucu render'dan değerlendirir. Görünmeyen yüzeyi "hayal eden" üretken 3B modeller (fal vb.) ücretli. Sahibin onayı olmadan plana girmez.

**B1. Mesh analizi (worker, kod).**
- `normalizeGlb` sonrası yeni adım: sınır döngüleri (delikler), açık taban, alt yüzde kapsama, en olası simetri düzlemi ve simetri skoru.
- Konum: `apps/worker/src/repair/`. Ağır işler Blender `bpy`/`bmesh` betiğinde, mevcut `blenderConvert` altyapısında yapılır.

**B2. Strateji seçimi (Haiku, görsel).**
- Blender, ürünü 6 açıdan düşük çözünürlükte render eder.
- Bu render'lar + analiz JSON'u + ürün kategorisi ve ölçüsü Haiku'ya gider.
- Çıktı: `{strategy: cap_base | fill_holes | mirror_x | mirror_z | combo | rescan, reflective: bool, confidence}`.

**B3. Onarım (Blender, kod).**
- Düz taban kapağı: `y=0` düzleminde. M8'de kararlaştırılan yöntem.
- Delik doldurma: `bmesh.ops.holes_fill` / grid fill.
- Simetri tamamlama: eksik tarafı aynalayıp birleştirme.
- Doldurulan yüzeylere komşu UV ve doku rengi yayılır.
- Sonuç yeni `Asset3D` sürümü olarak `validateGlb` → `ADMIN_REVIEW` hattına girer. Satıcı ve admin önce/sonra render'ını görür.
- Orijinal sürüm saklanır. `make-current` ile geri dönülebilir.

**B4. Sonuç değerlendirme (Haiku, görsel).**
- Onarım sonrası render'lar Haiku'ya gider: "makul mü?" kararı ve kısa Türkçe not.
- Güven düşükse yeniden tarama istenir. Mevcut flip/ek geçiş yönlendirmesi kullanılır.

**B5. Parlak ürünler.**
- Haiku'nun `reflective` bayrağı ve yansıma kaynaklı delik deseni ürünü `NEEDS_REFLECTIVE` kuyruğuna alır.
- **Mobil tarafta değişiklik gerekiyor:** Bu ürünlerde ham kareler silinmemeli (`ObjectReconstruction.swift:99`) ve 100–200 karelik rehberli set yüklenmeli. Yeni uç açılır; kareler özel depoya yazılır.
- NeRF hattı (sahibin kuracağı NeRO / Ref-NeRF; üretim GPU'su ai-server olmaz) bu kareleri alır. Sonucu GLB + PBR doku olarak mevcut yükleme/sürüm yoluna (`process-asset`) geri bırakır.
- Bu planın işi: sözleşme, kuyruk ve UI durumları. NeRF'in kendisi kapsam dışı.

**Ön koşul:** Hedef ortamda `BLENDER_MODE` açık olmalı. Tunnel kurulumunda şu an `off`.

## İş kalemleri ve sıra

| ID | İş | Bağımlılık |
|---|---|---|
| AI-01 | `AiModule` + `ai.client.ts` + kullanım tablosu (Prisma migration) + entitlement'ın hakkı düşürmesi | — |
| AI-02 | A3 aday sorgusu (servis + birim testleri) | — |
| AI-03 | `scene-engine/layout` çözücü + fixture odalarla testler (LLM yok, ilişki JSON'u girdi) | — |
| AI-04 | A1/A4/A5 Haiku aşamaları + JSON şemaları + `POST /designs/:id/ai/propose` | 01, 02, 03 |
| AI-05 | A2 metinden oda (oda yoksa) | 01 |
| AI-06 | Editör AI paneli + `applyAiProposal` + slot "başka öner" + mobil WebView doğrulaması | 04 |
| AI-07 | Eval seti: 25 brief × 6 oda şablonu (`/seed/rooms`). Ölçütler kodla puanlanır: bütçe, `validateScene` temiz, yürüme yolu, kapsanan katman sayısı, tur başına maliyet | 04 |
| AI-08 | B1 mesh analizi + B3 Blender onarım betikleri + yeni sürüm akışı | — |
| AI-09 | B2/B4 Haiku görsel değerlendirme + satıcı/admin önce-sonra UI | 01, 08 |
| AI-10 | B5 parlak ürün kuyruğu + mobilde kare saklama/yükleme + NeRF teslim sözleşmesi | 08 |

- AI-01/02/03 ve AI-08 paralel başlayabilir. Codex'e verilir.
- Her kalem repodaki akışla ilerler: spec → Codex → bağımsız inceleme → yerel commit.

## Kararlar

Sahip tarafından 2026-10-29'da verildi:

1. **Haiku 5.5'in görsel desteği:** doğrulandı (2026-10-29). `GET /v1/models/claude-haiku-5-5` → `image_input: supported`; 64×64 PNG ile gerçek çağrı doğru cevap verdi (44 giriş / 14 çıkış token, ≈ $0.00001). B2/B4 Haiku ile yapılır; Sonnet gerekmez.
2. **Kare yükleme:** sadece parlak ürünlerde. Haiku ürünü parlak olarak işaretlerse kareler saklanır ve özel depoya yüklenir. Diğer taramalar bugünkü gibi kalır.
3. **Oda kaynağı:** `RoomSourceSchema`'ya `AI` eklenmez. Oda `CONFIGURATOR_POLYGON` olarak kurulur; AI'ın kurduğu bilgisi tasarım üst verisinde tutulur.
4. **Ücretsiz plan:** `user_free` için ayda 10 AI önerisi (`aiEnabled=true`, `aiAllowance=10`). Premium aylık **ve** yıllık: takvim ayı başına 300. Her END_USER planı her ay yenilenir; plan değiştirmek yeni hak vermez. Plan başına günlük deneme (ücretsiz 10, premium 30) ve kullanıcı başına aylık maliyet sınırı (ücretsiz $0,50, premium $2). _(AI-12 F5, sahip kararı 2026-11-02; önceki değer: ücretsiz 3, premium 50/600.)_
5. **Elle konan eşyalar:** sadece açık onayla taşınır. "Sadece yerleştir" modunda kullanıcı "benimkileri de düzenle" derse taşınır; aksi halde AI yalnızca boş alanı kullanır.

## Doğrulama

- **Birim testleri:**
  - `pnpm --filter @keyif/scene-engine test`: layout çözücü fixture'ları; çıktı her zaman `validateScene` temiz.
  - API: SDK mock'lu servis testleri, bütçe aşımı, refusal ve `max_tokens` yolları.
- **Eval (AI-07):** Gerçek Haiku ile `keyif-dev` workspace anahtarıyla, $5 tavanla koşturulur. Rapor: geçen oran ve oda başına gerçek $ (`usage` tablosundan).
- **Uçtan uca:**
  - Web'de `pnpm` dev yığını; AI paneliyle 3 brief (salon, yatak odası, mutfak) → öneri → tut/sil → kaydet (`PUT /designs/:id` `PLACEMENT_BLOCKED` vermemeli).
  - Telefonda WebView editörde aynı akış (artifact ile test listesi).
- **Obje onarımı:** Bilinen 5 eksik tabanlı tarama ile önce/sonra render'ları ve `validateGlb` geçişi. Parlak bir ürünün `NEEDS_REFLECTIVE` kuyruğuna düşmesi.

## Ek kararlar (sahip, 2026-10-29)

6. **Asistana resim (AI-11, yeni kalem):** Kullanıcı öneriye en fazla **10 resim** ekleyebilir (ilham fotoğrafı veya odanın fotoğrafı). Resimler **saklanmaz**: yalnızca istek sırasında Haiku'ya gönderilir, sunucuda diske/S3'e yazılmaz, log'a girmez. Gönderimden önce kullanıcı **KVKK açık rıza onay kutusunu** işaretlemek zorundadır; işaretlemezse resim alanı kapalıdır. Video yok (Claude API video almıyor; oda geometrisi için LiDAR taraması var). Haiku resimden stil, renk ve malzeme çıkarır; ölçü ve konum resimden alınmaz. AI-06'dan sonra yapılır; AI-04 brief aşamasına opsiyonel resim girdisi olarak eklenir. Maliyet: 1024 px resim ≈ 1 000 giriş token ≈ $0.0001; 10 resim öneriyi ≈ $0.001 artırır, kullanıcı başına aylık USD alt sınırına sayılır.
7. **Ücretsiz plan limitleri:** `user_free` için **3 oda**, **3 tasarım** (her oda bir tasarım gerektirdiği için) ve tasarım başına **100 ürün** (eskisi 1 / 1 / 15). Premium (10 oda, 30 tasarım, 200 ürün) değişmez. Kod varsayılanları, `.env.example`, `infra/.env.production.example` ve mevcut `user_free` satırı için bir veri migration'ı güncellenir. CI env'i testler için açık değerlerle kalır. Sunucu `.env` dosyasında değerler açıkça yazılıysa orada da değiştirilmesi gerekir (sahip yapar).
8. **Ücretsiz planda LiDAR ve AI açık:** Planlar sayfasında ücretsiz planda "Yapay zekâ tasarım asistanı" ve "LiDAR ile oda tarama" üstü çizili kalmayacak; ikisi de ücretsiz planda gerçekten açılır (`aiEnabled` AI-01 migration'ı ile, `captureEnabled` 20261030120000_free_plan_limits ile). `capture.e2e.ts` yetki testi artık kendi taramasız planını kurar.

## Gizlilik / saklanan veriler (AI-07 E6e)

Bir öneri makbuzu (`AiProposalReceipt.proposalJson`), makbuz durduğu sürece, kullanıcının brief'inden türeyen iki metni saklar: `summary.title` (Haiku'nun tek cümlelik özeti) ve `unmet` (katalogda karşılığı olmayan istekler, örneğin "piyano"; en fazla 5 madde, her biri en fazla 60 karakter). İkisi de yalnızca o kullanıcıya gösterilir ve hiçbir sonraki prompt'a girmez. `unmet` sunucuda temizlenir: NFKC, kontrol/biçim karakterleri yok, URL/e-posta/telefon/@kullanıcı içeren madde atılır, düz metin izin listesi (harf, rakam, boşluk, `,.'()&/-`), tekrarlar ve planlanan kategorilerin adları çıkarılır. İletişim filtresi kişi adlarını çıkarmaz ("annemin piyanosu" kalabilir); bu, kullanıcının kendi verisi olarak `summary.title` ile aynı ayak izinde kabul edilmiştir. AI-11 (resim girdisi) geldiğinde `unmet` resim içeriğinden de türeyebilir; AI-11 bu notu yeniden yazmalıdır.
