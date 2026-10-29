# Oda tarama v2: bu oturumdaki tüm planlar ve kararlar (2026-10-09)

Tek sayfalık özet. Ayrıntılı kaynaklar:
- [M8-00-plan.md](M8-00-plan.md): brief, sahibin kararları 1–15, spec listesi;
- [M7-qa-status.md](M7-qa-status.md): testler ve commit'ler;
- [M8-research-report.md](M8-research-report.md): araştırma;
- [P3-multi-room-draft.md](P3-multi-room-draft.md): çok oda / çok kat taslağı;
- onaylanan Türkçe plan: `~/.claude/plans/bu-oturum-renoda-mobil-typed-hamster.md`.

## 1. Sahibin bu oturumdaki kararları

| # | Karar |
|---|---|
| 7 | **Ham taramalar herkese açık.** Hesap başına son 10 tarama, en fazla 14 gün, yedeğe girmez. Ayarlar → Ham taramalar'dan paylaşılır / silinir. Onay metnine satır eklendi ("en fazla 14 gün"); "Keyif" → "Renoda". |
| 8 | **Spike verisi.** Sahibin videosu yalnız sahibin Mac'inde işlenir: buluta, repoya ve Claude'a gitmez. Ayrıca yalnız sayıları kaydeden bir geliştirici sürümü. |
| 9 | **Q1 = evet.** Kameradan yalnız ortalama renk (hex) örneklenir; onay metnine satır eklenir. |
| 10 | **Onay metni sürümü.** Renk ve tanımadan önce gelir; mevcut kullanıcılar yeni metni bir kez onaylar (G4). |
| 11 | **Doku (G5) = A, M8'den sonra.** Doku cihazda üretilir, yalnız düzlem dokuları gider (mobilya arkası doldurulmuş, kişiler bulanık). CON-12 değişikliği önce ekip ve danışmanla konuşulur. M8 boyunca CON-12 olduğu gibi kalır. |
| 12 | **Oda doğrulama worker'ı** (M8-17): `room-capture` kuyruğu, VALIDATED / NEEDS_USER / REJECTED. |
| 13 | **Android (LiDAR'sız):** P3 öncesi ayrı bir spec; M8'e girmez. |
| 14 | **Yeni taksonomi sınıfları:** gömme spot, ayna, cam kapı; yapı tipleri olarak asma tavan basamağı, süpürgelik, kartonpiyer. Süpürgelik `feature/editor`'daki `baseboard`'a eşlenir. |
| 15 | **Parlak ürünler için GPU'lu neural hat** (NeRO / Ref-NeRF → şekil + PBR → GLB). M8'den sonra, 5–10 ürünlük bir pilotla başlar. GPU barındırma ve maliyet pilottan önce sorulur. |

**Diğer kararlar:**
- Editördeki ad değiştirme alanı menüye taşındı.
- Ham tarama için Odalarım ⋯ kısayolu yapılmayacak.

## 2. M7-06 = P1 (`feature/mobile-m7`, yerel commit'ler, push yok)

| Parça | İçerik | Durum |
|---|---|---|
| 06a | CaptureResult v2 (bölümler, eşya alt türleri, güven, eğriler, tarama yönergeleri), yeni hata kodları | `445b93e` |
| 06b | Telefonda ham tarama kütüphanesi, Ayarlar → Ham taramalar, `.json` paylaşımı, onay satırı | `92f9af0` |
| 06d | Editör menüsünde oda adı; Ölçüler sekmesindeki eski ad hatası; Android geri tuşu menüyü kapatıyor | `153c517` |
| 06c | Tarama öncesi ipuçları (8 madde), tarama sonrası ipuçları, Türkçe eşya adları, hata mesajları | Codex'te düzeltme turunda; eşikler sahibin ilk gerçek v2 taramasıyla ayarlanacak |

Belge commit'leri: `8ba87e2` (plan), `8a48a7a` ve `daa9346` (araştırma raporu ve kararlar).

**M7 kapanışı:**
1. Yeni dev-client kurulur (komutlar `M7-01b-verification.md`'de).
2. Telefon testi: https://claude.ai/artifact/S6qa5gfTEDp2jq3awvkyqD, B3–B6, C, D, E ve yeni F1–F8 adımları.
3. 2–3 gerçek tek odalık v2 tarama golden testlere eklenir.
4. Tüm testler geçince sahipten izinle M7 push + PR, ardından ClickUp yorumu.

## 3. M8 = P2 (`feature/mobile-m8`, M7-06'dan sonra `feature/mobile-m7`'den açılır)

**Kapılar:**
- **G1:** `feature/editor` main'e birleşmeli.
- **G2:** Arda'nın kolon görevi (ClickUp z8tj1hbrua); ClickUp'a yazmadan önce sahibe sorulur.
- **G3:** spike'ta sınıf başına go / no-go.
- **G4:** onay metni sürümü.
- **G5:** doku ve CON-12 (M8 sonrası).

| Sıra | Id | İş | Bağımlılık |
|---|---|---|---|
| 1 | M8-01a | Spike, Mac'te 2B ölçüm (video). Ek ölçümler: ayna/cam kuralı, LVIS sınıf haritası, açık sözlüklü model ile sabit sınıflı model karşılaştırması | hemen |
| 2 | M8-02 | Kare dinleyici + Aşama 0 yoklaması (derinlik, kayma, ısı) | — |
| 3 | M8-01b/c | Spike, telefonda 3B ölçüm + sonuç dokümanı | M8-01a, M8-02 |
| 4 | M8-03 | Taksonomi sabitleri (yeni sınıflar dahil) | — |
| 5 | M8-04 | İncelemede açıklık düzeltme (genişlik, tür, pencere + kapıya bölme) | — |
| 6 | M8-05 | Eklemeli şema + DTO + motor kuralı (yalnız zemindeki eşya engel sayılır) | M8-03 |
| 7 | M8-06 | İncelemede tür değiştir / gizle (yapı türleri dahil) | M8-05 |
| 8 | M8-07 | Onay metni sürümü + yeniden onay | G4 |
| 9 | M8-08 | Renk örnekleme (hex) | M8-02, M8-05, M8-07 |
| 10 | M8-09 | Tanıma ürüne girer | G3, M8-07 |
| 11 | M8-10 | Yapı elemanları (`kind=structure`) | G1, G2 |
| 12 | M8-11 | Seviye farkı (`RaisedArea.inverted`, ARKit ağıyla teyit) | G1 |
| 13 | M8-12 | Editörde taranmış eşyalar seçilebilir (tasarım başına `capturedEdits`, spec öncesi teyit) | G1 |
| 14 | M8-13 | Görünüm şablonları (`ProxyMeshTemplate`) | G1 |
| 15 | M8-15 | Tavan analizi (asma tavan, kiriş, soffit → `ceilingAreas`) | G1 |
| 16 | M8-17 | Oda doğrulama worker'ı | M8-05 |
| 17 | M8-14 | Kapı: erişilebilirlik, kanıt, telefon checklist'i, PR | hepsi |

**Spike ölçütleri:**
- en az 20 örnek ve en az 3 ev; tek evle sonuç "geçici";
- örneğin duvar eşyasında duyarlılık ≥ %80, kesinlik ≥ %90, konum hatası ≤ 10 cm;
- performans: p95 ≤ 50 ms, ısı en fazla `.fair`.

**Lisans:**
- AGPL/GPL yok.
- Objects365 ile eğitilmiş ağırlıklar yalnız ölçüm için.
- MobileCLIP, DEIMv2, YOLO-World, YOLOv9, Ultralytics ve Inria 3DGS dışarıda.

## 4. M8 sonrası

- Doku milestone'ı (karar 11).
- Parlak ürün neural hattı pilotu (karar 15).
- Android spec'i (karar 13).
- Satıcı obje çekimi rehberi: parlak ürünlerde dağınık ışık.

## 5. P3 (yalnız ekip kararı, [P3-multi-room-draft.md](P3-multi-room-draft.md))

Kararlar:
- veri modeli (ev → kat → oda);
- editör sahibi;
- tasarım kapsamı;
- tarama akışı (`StructureBuilder`);
- sınırlar;
- "kendi eşyam";
- zemin bölgeleri;
- katalog kategorileri;
- hukuk;
- zaman çizelgesi.

## 6. Ayrı istek: oda ve tasarım paylaşımı

Sahip üç türü de istiyor: salt-okuma bağlantısı, görüntü, başka hesaba kopya. Bugün kodda hiç paylaşım yok.

**Önerim (sahibin cevabını bekliyor):**
1. Bir taslak belge yazmak.
2. Bağlantı ve kopya için ekibe ClickUp görevi açmak (metni önce sahibe gösteririm).
3. Görüntü paylaşımını M7 PR'ından sonra küçük bir iş olarak yapmak.

## 7. Sahipten beklenenler

- **Yeni dev-client kurulumu ve bir v2 tarama:** inceleme ekranından "Ham taramayı paylaş" ile `.json` dosyasını
  Mac'e göndermek. 06c eşikleri ve golden testler bu taramayla ayarlanır.
- **Telefon testleri:** B3–B6, C, D, E, F1–F8.
- **Paylaşım önerisine cevap** (bölüm 6).
- **M8-01a başlarken:** videonun Mac'teki yolu.
