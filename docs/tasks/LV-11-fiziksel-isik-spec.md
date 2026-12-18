# LV-11: Fiziksel ışık spec'i (render, gezinti, editör önizlemesi ve ışık ürünü verisi)

Durum: taslak, Ulas'ın onayını bekliyor. Tarih: 18 Aralık 2026. Taban: `main` 25f9fe0 (PR #255).
Araştırma ve kaynaklar: `bake-review/threejs-isik-arastirma/rapor.md` (repoda değil, proje dosyalarında).
Bu belge kod değiştirmez. Her faz kendi görev belgesi ve PR'ı ile yapılır.

## 1. Amaç

İç mimarın müşteriye gösterebileceği, Corona/V-Ray'e yakın, fiziksel olarak doğru ışık. Üç görünüm aynı ışık ve malzeme modelinden beslenir, böylece editörde, gezintide ve render'da gördüğün birbiriyle tutarlı olur.

Ölçüt: aynı oda, aynı kamera, aynı ışıklar için üç modun ortalama aydınlık (lux) ve renk sıcaklığı değerleri spec'teki toleranslar içinde kalır (bölüm 6).

## 2. Üç mod ve tekniği

| Mod | Kim için | Teknik | Kalite hedefi | Süre hedefi (M4 Pro, Safari) |
|---|---|---|---|---|
| **Render (sunum görseli)** | Müşteriye gidecek sabit görsel | Yol izleme: three-gpu-pathtracer (WebGPU). En az 6, en fazla 12 sekme, 1500–3000 örnek, OIDN gürültü giderici (albedo + normal), fiziksel kamera (EV100, beyaz dengesi), AgX veya ACES seçimi | Corona "Precision 1, 500 geçiş" görüntüsüne gözle yakın; fizik testleri geçer | Önizleme 10 sn içinde, son görsel ölçülecek (tahmin 2–6 dk, ölçülmedi) |
| **Gezinti (walkthrough)** | Müşteri ve tasarımcı odada dolaşır | Önceden pişirilmiş Gündüz/Gece lightmap (aynı tracer, aynı ışık modeli) + oda başına kutu izdüşümlü yansıma probları + hareketli nesneler için LightProbeGrid (sonraki faz) | Duvar, tavan, zemin ışığı render ile aynı; gürültü yok | 60 fps; pişirme süresi oda başına ölçülecek |
| **Editör önizlemesi** | Tasarım yaparken | WebGPURenderer, aynı fiziksel ışıklar (fotometrik point/spot/IESSpotLight/RectAreaLight, güneş DirectionalLight), bake varsa lightmap. Kullanıcı durunca kademeli yol izleme ("durunca keskinleş") | Işık yönü, rengi ve kabaca parlaklığı render ile tutarlı; tam GI yok | Etkileşimde 30+ fps |

Neden bu ayrım: gerçek zamanlı tarayıcı motoru Corona'nın çoklu sekmeli ışığını hesaplayamaz (rapor bölüm 7). Doğru ışık ya yol izleyerek anlık (render) ya da önceden pişirilerek (gezinti) gelir. Editör ikisinin arasında durur.

## 3. Ortak fiziksel model (tek doğruluk kaynağı)

`packages/scene-engine` zaten render ve bake için ortak ışık listesini üretiyor (`renderLights.ts`, `renderDaylight.ts`, `lightProfiles.ts`). LV-11 bunu tüm modların tek girişi yapar.

### 3.1 Birimler

| Büyüklük | Birim | Not |
|---|---|---|
| Işık akısı | lümen (lm) | Ürün verisinden; yoksa bölüm 7.6 yedek değerleri |
| Şiddet | candela (cd) | IES'ten ya da lm / katı açı |
| Alan ışığı parlaklığı | nit (cd/m²) | RectAreaLight ve pencere |
| Aydınlık | lux | Testler bununla ölçer |
| Renk | Kelvin → doğrusal RGB | Tek fonksiyon, üç mod aynı |
| Pozlama | EV100 | Kamera: f-stop, enstantane, ISO'dan hesaplanır ya da otomatik |

### 3.2 Işık türleri ve her moddaki karşılığı

| Model türü | Render (tracer) | Gezinti (bake) | Editör (WebGPU) |
|---|---|---|---|
| Nokta/küre kaynak (ampul) | Küre emitter, IES ile | Aynı (pişirilir) | PointLight (candela), gölge sadece en güçlü N ışıkta |
| Spot | IES'li spot | Aynı | IESSpotLight (≤ 90° yarım açı) ya da SpotLight |
| Avize (çok ampul) | Ampul başına emitter, lm eşit bölünür | Aynı | Ampul başına PointLight, ClusteredLighting |
| Çizgisel/LED şerit | Çizgi emitter, metre başına lm | Aynı | RectAreaLight (ince), gölgesiz |
| Panel | Dikdörtgen emitter | Aynı | RectAreaLight |
| Abajur/difüzör | Emitter + yarı geçirgen difüzör malzemesi | Aynı | PointLight + emissive difüzör |
| Pencere (gök) | Dikdörtgen emitter (portal görevi) | Aynı | RectAreaLight |
| Güneş | DirectionalLight + gökyüzü | Aynı | DirectionalLight, PCF gölge |

### 3.3 Malzeme

Tüm modlarda MeshPhysicalMaterial değerleri (renk, roughness, metalness, transmission, IOR) aynı kaynaktan. Bake'te metal yüzeyler mat yapılmaz (LV-10 açık açık 3). Albedo üst sınırı 0.9, alt sınırı yok (LV-10 açık açık 2). Cam: `transmission`, gölge ışınlarına görünmez (tracer issue #1019).

### 3.4 Ton eşleme ve kamera

Tek pozlama fonksiyonu `exposure.ts` içinde kalır ve üç mod onu kullanır. Seçenekler: AgX (varsayılan önerisi), ACES, Neutral. Editörün bugünkü "okunabilirlik" ışığı (ambient 1.4, hemisphere 0.8) fiziksel modda kapanır; isterse kullanıcı "Çizim ışığı" anahtarıyla açar.

## 4. Corona özellikleri → three.js karşılıkları

| Corona/V-Ray | Renoda'da | Durum | Faz |
|---|---|---|---|
| Yol izleme + UHD Cache | three-gpu-pathtracer, önbelleksiz; daha çok örnek | Var, yükseltme gerekli | A |
| Portal / Adaptive Env Sampler | Pencere = dikdörtgen emitter | Var | — |
| Fiziksel güneş/gök | DirectionalLight + Preetham sky; pencere emitter'ı gök ışığını taşır | Var (LV-9) | — |
| Fotometrik ışık (IES, lm) | 24 IES profili + özel IES; lm/cd | Var, ürün verisi eksik | D |
| Çoklu sekme | `maxBounces` 8 (render), 6 (bake), test ile sabit | Eksik | A |
| Enerji korunumlu PBR | MeshPhysicalMaterial (r186 çoklu saçılma) | Yükseltme ile | A |
| Fiziksel kamera | EV100 + beyaz dengesi; f-stop/enstantane/ISO alanları | Kısmen | B |
| Ton eşleme (ACES/Filmic) | AgX/ACES/Neutral seçimi | Kısmen (sadece ACES) | B |
| Gürültü giderici | oidn-webgpu (albedo + normal) | Bağımlılık var, kullanımı doğrulanmalı | A |
| Oda başına yansıma probu | Kutu izdüşümlü prob, oda başına; `getParallaxCorrectNormal` | Tek prob | C |
| LightMix | Pişirmeden sonra ışık grubu parlaklığı (render: AOV başına ışık grubu) | Yok | E (isteğe bağlı) |
| Işık önbelleği | Yok; yerine daha çok örnek ya da ileride bulut render | Yok | — |

## 5. Fazlar

Tahminler bir geliştirici günüdür. Her faz kendi PR'ı ile, merge Ulas'ın onayıyla.

| Faz | İçerik | Tahmin | Risk |
|---|---|---|---|
| **A. Yükseltme ve fizik açıkları** | three 0.187, tracer 0.0.28; `maxBounces` sabit; LV-10'un 4 açığı (çok ampul her armatürde, albedo tabanı kaldırma, bake'te metal, sekme sayısı); cam gölge ayarı; IES'in WebGPU tracer'da uygulandığı testi; bake imzası 5 → 6 | 4–6 | IES şiddeti ve ACES değişir, altın testler yeniden ölçülür; prod bake'leri yeniden pişirilmeli; tracer 0.0.28 Safari'de denenmemiş (PR #920 eksik olabilir) |
| **B. Render sunum kalitesi** | 1500–3000 örnek, OIDN, fiziksel kamera alanları, AgX/ACES seçimi, 2000 nit kırpmanın ölçülerek ayarlanması, "Projeye gönder" | 4–5 | Safari'de süre ve bellek; OIDN'in Safari'de çalışması kanıtsız |
| **C. Gezinti kalitesi** | Bake örneklerini artırma ya da 32 örnek + UV uzayında OIDN; oda başına çok prob; ışık sızıntısı ve ek yerleri; hareketli nesne için LightProbeGrid denemesi | 5–7 | Tarayıcıda pişirme süresi; LightProbeGrid çok yeni |
| **D. Işık ürünü verisi** | Bölüm 7: şema, migration, satıcı/admin formu, GLB'de emitter işaretleme, yedek kurallar, render/bake'e bağlama | 5–7 | Satıcıların veri girmemesi; yanlış datasheet değerleri |
| **E. Editör önizlemesi** | Viewport'u WebGPURenderer'a taşıma, fiziksel ışıklar, "Çizim ışığı" anahtarı, durunca keskinleşen tracer | 6–10 | R3F/drei uyumu, eski cihazlar (WebGL'e düşüş yolu korunmalı), performans |
| **F. (karar)** | Bulut render: aynı sahne JSON'u sunucuda yol izlenir | Ayrı karar | Maliyet; senin kararın |

Önerilen sıra: A → D → B → C → E. D erken geliyor, çünkü doğru ışık verisi olmadan render ve bake ne kadar iyi olursa olsun yanlış sonucu güzel gösterir.

## 6. Kabul testleri (PR #255'in üzerine)

`apps/web/src/editor/render/physicsRequirements.live.test.tsx` içindeki 4 `it.fails` Faz A'da `it` olur. Yeni testler aynı dosyaya ya da yanına:

| No | Test | Geçme koşulu |
|---|---|---|
| T1 | 3 başlı sarkıt (CHANDELIER değil, PENDANT) | 3 emitter, lm her birine 1/3 |
| T2 | Yüzde 3 yansıtan halı, 120 lux | Pişirilmiş değer 120 lux ± %10 |
| T3 | Bake'te krom yüzey | roughness ve metalness malzemeden gelir |
| T4 | Tracer sekme sayısı | Render 8, bake 6, testte okunur |
| T5 | Mod tutarlılığı | Aynı oda: render ile bake ortalama lux farkı ≤ %15; renk sıcaklığı farkı ≤ 150 K |
| T6 | Enerji korunumu (beyaz fırın) | Kapalı beyaz kutuda (albedo 0.8) sekme sayısı artarken aydınlık artar ve analitik değere ≤ %5 yakınsar |
| T7 | Ters kare yasası | Nokta ışıktan 1 m ve 2 m'de lux oranı 4 ± %5 |
| T8 | IES uygulanıyor | Dar spot profilinde ışın ekseni dışında lux, eksenin %10'undan az |
| T9 | Cam gölgesi | Camlı pencereden giren güneş zeminde aydınlık leke bırakır |
| T10 | Ürün verisi yedeği | Lümeni girilmemiş ürün `estimated` işaretiyle yedek lümeni alır; arayüzde "tahmini" görünür |
| T11 | Emitter işaretleme | GLB düğüm adı eşleşmeyen ürün, elle işaretlenen emitter konumlarını kullanır |
| T12 | Editör tutarlılığı (Faz E) | Editör ile render arasında ışık yönü aynı, ortalama parlaklık farkı ≤ %30 |
| T13 | Safari elle kontrol | Ulas'ın Mac'inde render, bake ve editör açılır; ekran görüntüsü PR'a eklenir |

Gerçek GPU gerektiren testler container'da çalışmaz; bunlar elle kontrol listesine girer.

## 7. Işık ürünü veri şeması

### 7.1 Bugün ne var, ne eksik

Bugün (`schema.prisma` `ProductLightSpec`, `lightProfiles.ts`, `lightSpecs.ts`, `LightProfileFields.tsx`):
- Ürün başına tek: `fixtureType`, `lightType`, `profileId`, `lumens`, `cct`, özel IES dosyası (kaynak URL ve lisans ile).
- Işın açısı 18 spot ürün için koda gömülü (`lightSpecs.ts`), veritabanında değil.
- Ampul konumları sadece avizede, GLB düğüm adı `bulb`, `bulb.001` vb. ise ya da geometriden tahminle.

Eksik: ürün içindeki her ışık kaynağının (emitter) ayrı kaydı, şekli, konumu; watt, verim, CRI; ışın ve alan açısı; dağılım (aşağı/yukarı); difüzör malzemesi; kısılabilirlik; montaj ve varsayılan yükseklik; parlama; her değerin kaynağı ve güven düzeyi.

### 7.2 Kavramlar

- **Armatür (fixture)**: satılan ürün, bir GLB.
- **Işık kaynağı (emitter)**: armatürün içinde ışık çıkan bir nokta, yüzey ya da çizgi. Avizede 5 ampul = 5 emitter. Tüm emitter'lar ürüne bağlıdır.
- **Değer kaynağı**: her sayının nereden geldiği. Render bu bilgiyi kullanmaz, ama arayüz "tahmini" uyarısını ve kalite puanını bundan üretir.

### 7.3 Armatür alanları (ürün başına)

| Alan | Tip | Zorunlu | Açıklama | Yedek |
|---|---|---|---|---|
| fixtureType | enum (mevcut) | Evet | Avize, sarkıt, spot, şerit, lambader, masa lambası, aplik, panel, lineer | — |
| mountType | enum: TAVAN_GOMME, TAVAN_SIVA_USTU, SARKIT, DUVAR, ZEMIN, MASA, RAY | Evet | Nereye takılır | fixtureType'tan |
| defaultMountHeightM | sayı | Hayır | Sarkıt için tavandan sarkma, aplik için yerden yükseklik | Tür varsayılanı |
| totalLumens | tam sayı | Önerilir | Armatürün toplam çıkışı (datasheet "luminaire lumens") | Emitter toplamı ya da tür yedeği |
| totalPowerW | sayı | Önerilir | Toplam güç | — |
| efficacyLmW | hesaplanan | — | totalLumens / totalPowerW; 30–200 dışında uyarı | — |
| cctK | tam sayı ya da liste | Önerilir | Tek değer ya da seçenekler (2700/3000/4000) | 2700 K (konut) |
| tunableWhite | aralık | Hayır | Örn. 2200–6500 K | — |
| cri | tam sayı (Ra) | Hayır | 80, 90, 95 | 80 |
| distribution | enum: DIRECT, INDIRECT, DIRECT_INDIRECT, GENERAL_DIFFUSE | Önerilir | Işığın aşağı/yukarı oranı | Türden |
| upwardRatio | 0–1 | Hayır | Yukarı giden pay (ULOR) | distribution'dan |
| beamAngleDeg / fieldAngleDeg | sayı | Spotta evet | %50 ve %10 şiddet açıları | Profil yedeği |
| photometry | dosya (IES LM-63 ya da EULUMDAT .ldt) | Hayır | Üreticinin fotometrik dosyası | Yerleşik profil |
| dimmable | bool + minPercent | Hayır | Kısılabilir mi, en düşük yüzde | Hayır |
| ugr | sayı | Hayır | Parlama değeri (ofis panelleri) | — |
| ipRating | metin | Hayır | Banyo için bilgi | — |
| housingMaterial | malzeme referansı | Hayır | Gövde rengi, metal mi | GLB malzemesi |
| diffuser | nesne (aşağıda) | Abajur/difüzörde önerilir | Işığın geçtiği malzeme | GLB malzemesi |
| datasheetUrl | URL | Önerilir | Kaynak belge | — |
| photometrySourceUrl, licenceTerms | URL, metin | Dosya varsa evet | Mevcut alanlar korunur | — |

Difüzör nesnesi: `transmission` (0–1, ışığın ne kadarı geçer), `colorHex`, `thicknessMm`, `roughness`, `kind` (opal cam, buzlu cam, kumaş, kâğıt, akrilik). Opal cam için yedek geçirgenlik 0.6, kumaş 0.4, kâğıt 0.5 (kaynak: tahmini, ölçülmedi; "estimated" işaretlenir).

### 7.4 Emitter alanları (her ışık kaynağı için)

| Alan | Tip | Zorunlu | Açıklama |
|---|---|---|---|
| id | uuid | Evet | |
| index | tam sayı | Evet | Sıra |
| shape | enum: POINT, SPHERE, DISC, RECT, LINE | Evet | Işığın şekli |
| positionM | x,y,z (ürün yerel koordinatı, metre) | Evet | Konum |
| directionM | birim vektör | Spot ve diskte evet | Bakış yönü |
| size | yarıçap ya da en/boy ya da uzunluk (m) | SPHERE/DISC/RECT/LINE için | Alan ışığı boyutu |
| glbNodeName | metin | Hayır | Eşleşen GLB düğümü |
| lumens | tam sayı | Hayır | Yoksa armatür toplamı eşit bölünür |
| cctK | tam sayı | Hayır | Yoksa armatürden |
| profileId / photometryKey | referans | Hayır | Emitter'a özel IES; yoksa armatürünki |
| lampType | enum: LED_MODUL, E27, E14, GU10, G9, LED_SERIT, FLORESAN | Hayır | Bilgi ve yedek lümen için |
| replaceable | bool | Hayır | Ampul değişebilir mi (müşteri sıcaklık seçebilir) |

Şerit ürünlerde emitter yerine `lumensPerMetre` ve `wattsPerMetre` (mevcut metre başına mantık korunur).

### 7.5 Değer kaynağı ve güven

Her sayısal alanın yanında iki küçük alan (`<alan>Source`, `<alan>Confidence` yerine tek bir JSON sütunu `provenance` önerilir):

| Kaynak | Anlamı | Güven |
|---|---|---|
| PHOTOMETRY_FILE | IES/LDT dosyasından okundu | Yüksek |
| DATASHEET | Üretici belgesinden elle girildi | Orta-yüksek (URL zorunlu) |
| MEASURED | Ölçüldü (lüksmetre, küre) | Yüksek (not zorunlu) |
| VENDOR_CLAIM | Satıcı yazdı, belge yok | Orta |
| ESTIMATED | Renoda yedek değeri | Düşük |
| DERIVED | Başka değerlerden hesaplandı (örn. lm = W × verim) | Alt değerlerin en düşüğü |

Kural: IES/LDT dosyası varsa toplam lümen ve dağılım dosyadan okunur; elle girilen değer dosyayla %10'dan fazla farklıysa form uyarır ve hangisinin geçerli olacağını sorar.

Ürün kalite puanı: tüm ışık alanları PHOTOMETRY_FILE/DATASHEET/MEASURED ise "Fotometrik doğrulanmış", lümen ve CCT girilmişse "Üretici verisi", aksi halde "Tahmini ışık". Render çıktısında bu rozet küçük yazıyla görünebilir (karar Ulas'ın).

### 7.6 Eksik veride yedekler

| Eksik | Yedek | İşaret |
|---|---|---|
| Lümen | totalPowerW × 90 lm/W (LED); o da yoksa `RENDER_LUMENS_BY_TYPE` | ESTIMATED |
| CCT | 2700 K (konut), panel 4000 K | ESTIMATED |
| Emitter listesi | GLB düğüm adları (`bulb`, `light`, `emitter`, `lamp` + numara); yoksa emissive malzemeli parçalar; yoksa tür kuralı (avize halkası, tek nokta) | ESTIMATED |
| Işın açısı | `SPOT_PROFILE_FALLBACK` | ESTIMATED |
| Dağılım | Tür varsayılanı (sarkıt DIRECT, lambader GENERAL_DIFFUSE, aplik DIRECT_INDIRECT) | ESTIMATED |
| Difüzör | GLB malzemesinin transmission değeri; o da yoksa tür yedeği | ESTIMATED |

### 7.7 Satıcı/admin formunda neler sorulur

Zorunlu (kaydetmeden önce):
1. Armatür türü ve montaj şekli.
2. Işık kaynakları: sistem GLB'yi açar ve bulduğu emitter'ları gösterir. Satıcı sayıyı ve konumları onaylar ya da düzeltir.
3. Toplam lümen **veya** toplam watt (biri zorunlu).
4. Renk sıcaklığı (tek ya da seçenekler).
5. Spotta ışın açısı (ya da IES dosyası).

Önerilen (kalite puanını yükseltir):
6. Datasheet bağlantısı.
7. IES ya da LDT dosyası, kaynağı ve lisansı (mevcut akış).
8. CRI, dağılım, kısılabilirlik.
9. Abajur/difüzör malzemesi ve rengi.

İsteğe bağlı: UGR, IP sınıfı, değiştirilebilir ampul, tunable white.

### 7.8 Emitter işaretleme arayüzü

GLB düğüm adları eşleşmezse satıcı veya admin şunu yapar:
1. Ürün önizlemesinde "Işık kaynaklarını düzenle" düğmesi.
2. Model üzerinde tıklanan yere emitter eklenir (yüzeye yapışır, normal yönü alınır).
3. Şekil seçilir (nokta, küre, disk, dikdörtgen, çizgi) ve boyutu tutamaçlarla ayarlanır.
4. "Simetrik çoğalt" (avize kolları için: N kopya, eksen etrafında).
5. "Bu parçayı ışık say" ile bir GLB parçası (malzeme ya da düğüm) emitter olarak seçilir.
6. Önizlemede her emitter küçük bir küre ve lümen etiketiyle görünür; toplam lümen alt satırda.
Kayıt emitter listesine yazılır, `provenance` = VENDOR_CLAIM (admin onaylarsa DATASHEET).

### 7.9 Önerilen veri modeli (Prisma taslağı, Faz D'de kesinleşir)

```prisma
model ProductLightSpec {
  // mevcut alanlar korunur: lightType, profileId, lumens, cct, customIes*
  mountType           LightMount?
  defaultMountHeightM Float?
  totalPowerW         Float?
  cctOptions          Int[]       @default([])
  cri                 Int?
  distribution        LightDistribution?
  upwardRatio         Float?
  beamAngleDeg        Float?
  fieldAngleDeg       Float?
  dimmable            Boolean?
  dimMinPercent       Int?
  ugr                 Float?
  ipRating            String?
  diffuser            Json?       // { kind, transmission, colorHex, thicknessMm, roughness }
  datasheetUrl        String?
  photometryFormat    String?     // IES | LDT
  provenance          Json        @default("{}") // { lumens: { source, note? }, ... }
  emitters            ProductLightEmitter[]
}

model ProductLightEmitter {
  id           String  @id @default(uuid(7))
  productId    String
  index        Int
  shape        EmitterShape
  position     Json    // [x,y,z] metre, ürün yerel
  direction    Json?
  size         Json?   // { radius } | { width, height } | { length }
  glbNodeName  String?
  lumens       Int?
  cctK         Int?
  profileId    String?
  lampType     String?
  replaceable  Boolean?
  @@unique([productId, index])
}
```

`lightSpecs.ts` içindeki koda gömülü ışın açıları bu tabloya taşınır (migration ile). Mevcut `bulbRing` mantığı, emitter listesi boş olduğunda yedek olarak kalır.

## 8. Sınırlar ve kararlar

- Tarayıcı render'ı Corona'nın hızına yetişmez; kalite aynı fizikle gelir ama süre daha uzun. Bulut render (Faz F) senin kararın.
- Gezinti ve editör modları yaklaşık; sabit görsel her zaman render modundan alınır.
- three.js'in yeni LightMapper'ı Renoda bake'inin yerine geçmez (sadece dolaylı diffuse, 256 örnek sınırı); LightProbeGrid sadece hareketli nesneler için denenir.
- Bu spec merge edilince hiçbir şey değişmez; her faz ayrı PR'dır.

## 9. Açık sorular

1. Render rozetinde ("Tahmini ışık") gösterilsin mi?
2. Bulut render seçeneği yol haritasına girsin mi?
3. Satıcı formunda lümen/watt zorunluluğu mevcut ürünlerde nasıl uygulanacak (eski ürünler "tahmini" kalır mı, yoksa doldurana kadar yayından mı kalkar)?
