# M8: Oda ve obje yakalama araştırma raporu

Tarih: 2026-10-09. Hazırlayan: Claude (Opus 5.5).

Durum: bu rapor bir araştırma raporudur, bir spec değildir. Plan değişiklikleri **öneri** olarak yazıldı. Hiçbiri
`M8-00-plan.md` dosyasına işlenmedi; sizin kararınızı bekliyorlar (bölüm 8).

**Girdiler:**
- Drive'daki `researches` klasörü: 33 PDF ve 1 video.
- `M8-00-plan.md`, `M7-field-test-1-room-capture.md` ve `M7-qa-status.md`.
- Ek web araştırması (bölüm 10'da kaynaklarıyla).
- Repo: `apps/worker` (BullMQ asset pipeline) ve `apps/mobile/src/capture/normalizeCapture.ts`.

**Sorulan sorular:**
1. LiDAR olmadan obje çekiminde doğru ölçü alınabilir mi?
2. Yansıyan yüzeyli objelerin 3D modeli çekilebilir mi?
3. Odanın karakteristik özellikleri gerçek ölçüleriyle ve gerçek özellikleriyle çekilebilir mi? Bunlar basamaklar,
   eşyalar, dekorasyon, avizeler, spotlar, tavan ve taban yükseklikleri, süpürgelik gibi şeyler. LiDAR'lı ve
   LiDAR'sız olarak ayrı ayrı.

**Ek hedef (oturum sırasında eklendi):**
- Odanın bütün karakteristik özellikleri ve doku kalitesi korunsun.
- Gerekirse birden fazla katman kullanılsın; yapay zekâ ve klasik kod birlikte çalışsın.
- Doğrulamalar worker'da çalışsın, son hâli orada verilsin.

---

## 1. Kısa cevaplar

| Soru | Kısa cevap | Güven |
|---|---|---|
| 1. LiDAR'sız obje ölçüsü | **Evet, ama bir ölçek referansı şart.** Bu referans bilinen boyutlu bir kart veya marker, satıcının beyan ettiği ölçü ya da kullanıcının tek bir şerit metre ölçümü olabilir. Referansla kısa mesafelerde ±1–2 cm alınıyor. Referanssız (yalnız VIO/IMU ölçeğiyle) hata kısa mesafede %1–3, uzun yolda ve düz beyaz yüzeyde %5–15'e çıkıyor. | Yüksek |
| 2. Yansıyan objeler | **Evet, neural radiance (NeRF ailesi) yöntemleriyle; ama telefonda değil, sunucuda GPU ile.** Ref-NeRF ve NeRO gibi yöntemler görünüşü yansıma yönüyle modelliyor ve geometri, renk, pürüz ile parlaklığı ayırıyor. 100–200 fotoğraf ve GPU saatleri gerekiyor. Bizim için doğru çıktı ham NeRF görüntüsü değil, bu ayrıştırmadan elde edilen **mesh + PBR malzeme**. Çünkü NeRF yansımada çekim yerini gösteriyor; editörde ise yansımanın kullanıcının odasından gelmesi gerekir (bölüm 4.1). Telefonda kalacaksak en pratik yol: dağınık ışık veya çapraz polarizör ile çekmek ya da beyan ölçüsünden parametrik model + PBR. | Yüksek |
| 3a. Oda, LiDAR'lı | **Ana yapı evet.** Duvarlar, taban, tavan yüksekliği, açıklıklar, basamak ve seviye farkı %1–3 hatayla alınıyor. **Kısmen** alınanlar: kartonpiyer veya asma tavan basamağı (10–15 cm, LiDAR ağından çıkar), avize, spot, ayna. Bunlar ancak AI tespiti ve kod kurallarının birleşimiyle çıkar. **Geometriyle alınamayan:** süpürgelik ve ince profiller. 1–2 cm'lik çıkıntı LiDAR gürültüsü seviyesinde; bunlar görüntü (doku) katmanından tespit edilip parametrik eklenmeli. | Orta–yüksek |
| 3b. Oda, LiDAR'sız (Android) | **Yaklaşık oda alınabilir, aynı doğrulukta alınamaz.** ARCore derinliği dokuya bağlı (beyaz duvarda çöküyor) ve ölçek kayıyor. RoomPlan da yok. Bu yol "yaklaşık oda + referans ölçü + kullanıcı düzeltmesi" seviyesinde tasarlanmalı. | Yüksek |
| Ek: doku kalitesi + ölçü birlikte | **Evet, katmanlı bir yapıyla mümkün.** Ölçü katmanı LiDAR/RoomPlan'dan gelir. Doku katmanı kamera karelerinden düzlemsel yüzey dokuları olarak üretilir (3DLite ve Shopify örnekleri var). Anlam katmanı AI tespitidir. Bunlar worker'da kurallarla çapraz doğrulanır. **Ancak bu, CON-12'yi ("evin kamera görüntüsü saklanmaz") değiştirmeyi gerektirir:** doku, evin görüntüsüdür. | Yüksek (teknik), karar sizde |

**Sonuç:**
- Kaynakların çoğu soruların "neden zor" kısmını sağlam biçimde kanıtlıyor.
- Ancak doğrudan uygulamaya koyabileceğimiz yöntem sayısı az. Yansıyan yüzey makalelerinin büyük kısmı telefonlarda
  olmayan donanım istiyor: polarizasyon kamerası, projektör, robot kol veya saatlerce GPU.
- Asıl fayda üç noktada:
  - doğru ürün kararlarını vermek (neyi ölçeceğiz, neyi malzeme olarak vereceğiz, neyi kullanıcıya sorduracağız);
  - tarama rehberi (06c);
  - doğrulama kuralları.

---

## 2. Kaynak listesi ve fayda kararı

**Okuma yöntemi:**
- Her PDF'in tam metni Drive'dan çekilip baştan sona okundu. Uzun derlemelerde ilgili bölümler tam, geri kalanı
  başlık düzeyinde okundu.
- İki kitap (ECCV ciltleri) Drive'ın metin çıkarma ve indirme sınırını aştı (136 MB ve 103 MB). Bu yüzden
  içindekiler listesi ECVA açık erişim dizininden çıkarıldı. İlgili bölümler oradaki PDF'lerden okundu.
- `IMG_0786.MOV` **açılmadı**. Plan kararı 8'e göre sahibin yürüyüş videosu yalnızca sahibin Mac'inde işlenir,
  Claude oturumuna girmez.
- İki dosya birebir kopya: `ID138P_CHRISTOVA.pdf` ile `-2`. NeRSP ve Ref-NeRF ise ikişer sürüm hâlinde var (konferans ve
  dergi ya da IEEE).

**Fayda ölçeği:**
- **A**: doğrudan uygulanabilir yöntem veya kural.
- **B**: karar ya da rehber için kanıt.
- **C**: arka plan bilgisi.
- **–**: bu uygulama için faydasız (laboratuvar donanımı ya da konu dışı).

| # | Kaynak (dosya) | Konu | Soru | Fayda | Neden |
|---|---|---|---|---|---|
| 1 | Nuha et al. 2026, Geodesy & Cartography (`25678.pdf`) | iPhone LiDAR'ı TLS ile karşılaştırıyor | 3 | **B** | Oda boyutları kısa mesafede <10 cm. 11–12 m'lik uzun duvarlarda +23…+58 cm kayma (SLAM birikimi). Yüzey pürüzlülüğü 1,16 cm, karanlıkta %72 kötüleşiyor. Köşe, yansıtıcı yüzey ve >4 m'de boşluklar var. Tarama rehberi ve "bölge bölge tara" önerisini doğrudan destekliyor. |
| 2 | Sheshtar et al. 2025, Appl. Sci. (`applsci-15-01085.pdf`) | iPhone 15 Pro: LiDAR ile fotogrametri | 1, 3 | **A/B** | LiDAR 5 dk taramada MAE 1,2 cm; 10 dk taramada 2,9 cm (uzun tarama daha kötü). Fotogrametri gündüz 1,7–2,0 cm, gece 3,0 cm. Ölçek için AprilTag kullanılmış. Not: özetteki "0,1084 m" gövdedeki sonuçlarla çelişiyor. |
| 3 | Christova, CHNT 2022 (`ID138P_CHRISTOVA*.pdf`) | Parlak metal objede dağınık ışık, çapraz polarizasyon ve sprey | 2 | **A** | En iyisi çapraz polarizasyon; dağınık ışık neredeyse aynı. Sprey en kötüsü: kalınlık değişiyor, haftalarca silinmiyor. Satıcı ürün çekimi rehberi için doğrudan kullanılabilir. |
| 4 | Raykovska et al. 2026, ISPRS (`isprs-archives-XLIX-B2-2026-253…`) | Kodlu hedefler: HRCT ve AprilTag | 1 | **A** | Bilinen boyutlu baskı hedef <1 mm ölçek hatası veriyor. Tespitte en sağlamı AprilTag (BSD lisans). LiDAR'sız ürün çekiminde "ölçek kartı" fikrinin dayanağı. |
| 5 | Jung et al. 2023, CVPR (HAMMER veri seti) | D-ToF, I-ToF ve stereo sensör hataları | 1, 2, 3 | **B** | iPhone LiDAR'ının sınıfı olan D-ToF düz zeminde iyi, cam ve aynada yanlış. Köşelerde çok yollu yansıma hatası var. Öğrenen ağlar sensör hatasını da öğreniyor. Hangi yüzeye güvenmeyeceğimizi söylüyor. |
| 6 | Wang et al. 2022, CVPR (PhoCaL) | Parlak ve şeffaf ev objeleri veri seti | 1, 2 | **B** | ToF LiDAR çatal ve bıçakta geçersiz, camda görünmez. RGB-D yöntemi (NOCS) 43 IoU25 alırken yalnız RGB (CPS) 61 alıyor. Parlak objede derinliğe değil görüntü ve kategori bilgisine güvenmek gerekiyor. Veri seti CC BY 4.0. |
| 7 | Jung et al. 2024, CVPR (HouseCat6D) | Kategori düzeyinde 6D poz ve boyut | 1 | **C** | Kategori düzeyinde "görüntüden 3D kutu" olgun bir alan; M8-01b'nin yöntem ailesi bu. Bizim sınıflarımızı (beyaz eşya, avize vb.) kapsamıyor. |
| 8 | Huang et al. 2023, Nature Comms | Polarize yapılandırılmış ışık sensörü | 2, 3 | **B** | Stereo kamera aynadaki insanı camın 2,4 m arkasında görüyor ("hayalet oda"); köşede zeminin altını ölçüyor. Yeni donanım gerektiriyor. Ayna ve cam hatasını açıklıyor. |
| 9 | Zeng et al. 2023, ACM MM (Mirror-NeRF) | Aynalı odalar | 2, 3 | **B** | Ayna yansımasını ayrı sanal oda sanma hatası. Çözümde kullanılan iki varsayım bizim için ucuz: "ayna düzlemdir" ve "ayna maskesi". |
| 10 | Van Holland et al. 2025, WACV (NeRF-MD) | Maskesiz ayna tespiti | 3 | **A (fikir)** | Aynalar tutarsız derinlik bölgesi olarak bulunuyor, düzlem oturtuluyor. Bizdeki karşılığı: LiDAR noktaları RoomPlan duvar düzleminin arkasında kalıyorsa orası ayna veya cam. |
| 11 | Li et al. 2022, CVM | RGB-D iç mekân geri çatımı derlemesi | 3 | **C** | Düzlem ve çizgi öncelikleri, sahne tamamlama, GravityFusion. Bizi 3DLite'a (düzlemsel yüksek kaliteli doku) yönlendirdi. |
| 12 | Zhou et al. 2024, Sensors | Görüntüye dayalı 3D derlemesi | – | **C** | Terim sözlüğü; uygulanabilir sonuç yok. |
| 13 | Xiao et al. 2026, ACM CSUR | NeRF derlemesi | 2, 3 | **C** | NeRF ve 3DGS görünüm verir; düzenlenebilir, ölçülü yapı vermez. İç mekânda düz duvar için derinlik önceliği şart. M8'de NeRF kullanmama kararını destekliyor. |
| 14 | Wang et al. 2026, TPAMI | Öğrenen MVS derlemesi | 1, 3 | **C** | LiDAR'sız yol seçenekleri (çevrimiçi derinlik haritası MVS, DUSt3R/MASt3R/VGGT). İleri beslemeli modellerin metrik doğruluğu düşük, lisansları çoğunlukla ticari değil. |
| 15 | Holroyd et al. 2010, SIGGRAPH | Eş eksenli tarayıcı: şekil + BRDF | 2 | **C** | Doğru çıktı "geometri + malzeme parametreleri" (bizde glTF PBR). Cihaz laboratuvar tipi; obje başına 6–7 saat. |
| 16 | Jin et al. 2005, IJCV | Parlak yüzeyde çok görüşlü stereo | 2 | **C** | Teori: parlaklığı gürültü saymak yerine modellemek hatayı yarıya indiriyor. |
| 17 | Cui et al. 2017, CVPR | Polarimetrik MVS | 2, 3 | **–/C** | Beyaz duvar ve parlak araba için polarizasyon yardımcı. Telefonda yok. |
| 18–19 | Verbin et al. Ref-NeRF (CVPR 2022 ve TPAMI 2025) | Parlak görünüm (NeRF) | 2 | **B** (ürün hattı) | Görünüşü yansıma yönüyle modelliyor; dağınık renk, speküler, pürüz ve normal olarak ayırıyor. PSNR 35,96 dB (mip-NeRF 29,76); normal hatası 18° (mip-NeRF 60°). Kod Apache-2.0. Telefonda çalışmaz; sunucu GPU hattında mesh + PBR çıkarmak için kullanılabilir (bölüm 4.1). |
| 20 | Ma et al. 2024, CVPR (SpecNeRF) | Oda ölçeğinde parlak yüzey | 2, 3 | **C** | Parlak zemin ve dolapta yakın ışık; yüzey pürüz tahmini. Uzak gelecekte malzeme ipucu olabilir. |
| 21 | Ge et al. 2023, ICCV (Ref-NeuS) | Parlak objede yüzey (mesh) | 2 | **B** (ürün hattı) | Yüzlerce görüntü ve yaklaşık 7 saat GPU ile parlak objenin geometrisini çıkarıyor. Sunucu tarafı ürün hattının adayı (bölüm 4.1); lisans teyit edilmeli. |
| 22–23 | Han et al. 2024, CVPR (NeRSP), 2 sürüm | Polarize 6 görüntüden parlak obje | 2 | **–** | Polarizasyon kamerası şart. |
| 24 | Naylor et al. 2026, CVPRW (Surf-NeRF) | NeRF yüzey düzenlileştirme | 2 | **–/C** | 2026'da bile parlak obje geometrisi açık bir problem. |
| 25 | Yan et al. 2023, CVPR (NeRF-DS) | Hareketli parlak obje | 2 | **–** | Bizim sahnelerimiz durağan. |
| 26 | Wang, Cossairt, Willomitzer 2025, Optica | Polarizasyon + deflektometri | 2 | **–/B** | Ayna gibi yüzey ancak ek fiziksel ipucuyla ölçülüyor; kanıt bu. Ekran + polarizasyon kamerası gerekiyor. |
| 27 | Liang et al. 2023, Photonics | Polarize yapılandırılmış ışık | 2 | **–** | Endüstriyel düzenek. |
| 28 | Zhao et al. 2024, IJAMT | Parlak yüzey ölçüm derlemesi | 2 | **B** | "Tam bir çözüm henüz yok." Polarizör metalde zayıf kalıyor. Boşluk dolduran AI görsel olarak doldurur, ölçü olarak değil. |
| 29 | Zhang & Yilmaz 2016, ISPRS | Gray code + faz kaydırma | 2 | **–** | Projektör gerekiyor. |
| 30 | Huang et al. 2024, Sensors | Holografi + saçak projeksiyonu (çip ölçümü) | 2 | **–** | Mikroskobik ölçekte laboratuvar düzeneği. |
| 31 | **Kitap: ECCV 2022 Part IX** (LNCS 13669), bölümler | PPP-Net, Self-DPDN, DfM, Detic, OV-DETR | 1, 2, M8 | **A/B** | PPP-Net, "fizik modeli + öğrenme" melez tasarımla parlak objede RGB-D'yi geçiyor (97,6'ya 67,0). Bu sizin "kod + AI katmanları" fikrinizin doğrudan kanıtı. DfM: LiDAR'sız metrik 3D kutu için kameranın hareket etmesi şart. Detic ve OV-DETR M8 tespit spike'ının adayları (Detic Apache-2.0; eğitim verisi lisanslarına bakılmalı). |
| 32 | **Kitap: ECCV 2024 Part VIII** (LNCS 15066), bölüm 12 | PISR | 2 | **–/B** | Polarizasyonla dokusuz ve parlak obje 0,5 mm Chamfer; yarım saat GPU. Polarizasyon kamerası şart; ayna gibi yüzeyde bozuluyor. |

**Fayda dağılımı (33 dosya ve 1 video):**

| Sınıf | Adet |
|---|---|
| Doğrudan uygulanabilir (A) | 5 kaynak (6 dosya): 2, 3, 4, 10 ve kitap 31. |
| Karar ve rehber kanıtı (B) | 10 kaynak (11 dosya): 1, 5, 6, 8, 9, 18–19, 21, 26, 28 ve kitap 32. Bunların içinde 18–19 ve 21 ürün hattı için aday. |
| Arka plan (C) | 8 kaynak. |
| Bu uygulama için faydasız (–) | 7 kaynak (8 dosya). |
| Açılmayan | 1 video (karar 8 gereği). |

**Yorum:** Klasör yansıyan yüzey araştırmasına ağırlık veriyor. Bu makaleler sorunun **çözülemediği yeri** iyi
gösteriyor; çözümü telefona taşımıyor.

**Klasörde eksik olan konular:**
- iç mekân yerleşimi ve oda yapısı (SceneScript, SpatialLM);
- düzlemsel doku (3DLite);
- ayna ve cam tespiti (Mei 2021);
- metrik monoküler derinlik ve lisansları;
- RoomPlan'a doku verme örneği (Shopify);
- KVKK.

Bunlar web araştırmasıyla eklendi (bölüm 10).

---

## 3. Soru 1: LiDAR olmadan obje çekiminde doğru ölçü

### Ne biliyoruz

**Telefon fotogrametrisi ölçek referansıyla santimetre doğruluğa iniyor:**
- iPhone 15 Pro + Pix4D'de marker arası 0,75–2,5 m mesafelerde MAE 1,7–2,0 cm (gündüz). Gece ve flaşla 3,0–3,2 cm
  (kaynak 2).
- Bilinen boyutlu baskı hedefler (AprilTag, HRCT) <1 mm ölçek hatası veriyor (kaynak 4, DSLR ile).

**Ölçek yalnızca VIO'dan (kamera + ivmeölçer) gelirse:**
- ARKit/ARCore uzun yürüyüşte 120 m'de yaklaşık 17 m kayıyor; ölçek hatası metre başına 14,4 cm'ye çıkabiliyor.
- Google Measure kısa ölçümde yaklaşık 1 cm, uzunda birkaç inç hatalıydı ve 2021'de kapatıldı.
- Düz beyaz duvar kaymayı artırıyor.

**ARCore Depth API dokuya bağlı:**
- Dokulu odada karelerin %26–84'ünde derinlik veriyor, çıplak odada yalnızca %0,4–11'inde.
- 30–40 lux altında ve 2 m'nin ötesinde hata hızla artıyor.

**Apple Object Capture:**
- Ölçeği derinlik verisinden tahmin ediyor. LiDAR'sız iPhone'da bu veri çift kameralı stereo farkından gelebilir.
- Geliştirici raporlarına göre özel kare beslemede ölçek tutarsız. Bilinen boyutlu bir obje ile test şart.

**Diğer yollar:**
- Kategori öncellikleri (PhoCaL'da CPS, ECCV'22'de Self-DPDN) yaklaşık boyut veriyor; kesin değil, yeni objede hızla
  düşüyor.
- Hareketten derinlik (ECCV'22 DfM): kamera hareket etmezse baz çizgisi yok, ölçek de yok. Kullanıcıya "telefonu yana
  kaydır" dedirtmek gerekir.

**Metrik monoküler derinlik modelleri (2025–2026):**

| Model | Lisans | Ticari kullanım |
|---|---|---|
| MoGe-2 | MIT | En serbest seçenek. |
| Depth Anything V2 Small, metrik Hypersim | Apache-2.0 | Uygun. VKITTI varyantları ticari değil. |
| UniDepthV2 | Büyük olasılıkla CC BY-NC | Kaçınılmalı. |
| Apple Depth Pro | Kısıtlayıcı Apple lisansı | Hukuki inceleme gerekir. |

Bu modeller tek başına "ölçü cihazı" değil; ölçek çapası ve doğrulama ile birlikte kullanılmalı.

### Öneri

**Satıcı obje çekimi (M7-03 akışı, Android ve LiDAR'sız iPhone):**
- Ölçek kaynağı sırasıyla:
  1. satıcının beyan ettiği ölçüler: worker bunu zaten "scale sanity check" olarak yapıyor (`packages/jobs`,
     `ProcessAssetJob.declared`);
  2. isteğe bağlı bir **ölçek kartı**: AprilTag veya kredi kartı boyutunda bir baskı;
  3. hiçbiri yoksa model "ölçüsü doğrulanmadı" diye işaretlenir.
- Worker'daki kontrol şuna genişletilmeli: ölçek kartı görünüyorsa kart ile beyan karşılaştırılır; ±%2'yi aşarsa
  admin incelemesine düşer.

**Oda (Android):** tek duvarı şerit metreyle ölçtürüp ölçeği düzeltmek. Doğrulama katmanı (bölüm 6) bunu bir
"kullanıcı onayı görevi" olarak ister.

**Beklenen doğruluk:**

| Durum | Beklenen hata |
|---|---|
| Ölçek referansı varken | Kısa mesafede ±1–2 cm |
| Referans yokken | %3–15 |

Bu değerler kendi saha testimizle teyit edilmeli.

---

## 4. Soru 2: Yansıyan yüzeyli objeler

### Ne biliyoruz

**Fizik sınırı:**
- Ayna gibi yüzeyin görünüşü bakış açısıyla değişir. Fotogrametri ve MVS eşleşme bulamaz (kaynak 16 ve 28).
- ToF ve LiDAR yanlış ölçer: cam ve aynada "toplam yansıma yolu" ölçülür, metal kenarlarda geçersiz pikseller oluşur
  (kaynaklar 5, 6, 8, Mei 2021).
- Polarizör dielektrikte işe yarar, metalde zayıftır (kaynak 28).

**Çalışan çözümlerin hepsi ek bilgi istiyor:**

| Yöntem | Gerekenler | Sonuç |
|---|---|---|
| Polarizasyon | polarizasyon kamerası | NeRSP 6 görüntü; PISR 0,5 mm; PPP-Net (kaynaklar 22–23, 31, 32) |
| Deflektometri | ekran + kamera | kaynak 26 |
| Yapılandırılmış ışık | projektör | kaynaklar 6, 27, 29 |
| Çok sayıda görüntü + GPU | yüzlerce görüntü | Ref-NeuS 7 saat; Ref-NeRF ve SpecNeRF görünüm odaklı |

**Telefonda yapılabilenler:**
- Apple'ın kendi önerisi: yansıtıcı, şeffaf ve ince objelerden kaçının; dağınık ışık kullanın.
- Kaynak 3: dağınık ışık ve çapraz polarizasyon (lamba önüne ve objektif önüne iki ucuz filtre) neredeyse sprey kadar
  iyi geometri veriyor. Sprey objeyi kirletiyor; e-ticarette kabul edilemez.

**Görünüm için (ölçü için değil):**
- 2025–2026 yansımalı Gaussian splat yöntemleri (Ref-Gaussian, SSR-GS, Ref-DGS) ve Scaniverse'in cihaz içi splat'ı
  parlaklığı iyi gösteriyor.
- Geometrisi ölçü için kullanılamıyor ve dosyaları ağır.

### Öneri

**Ürün (satıcı) tarafı:**
1. Parlak, şeffaf veya ayna yüzeyli ürün kategorilerinde Object Capture yerine şu tercih edilsin:
   - satıcının GLB'si veya CAD'i (PBR malzemeyle); ya da
   - beyan ölçülerinden **parametrik model + PBR malzeme** (metallic/roughness/renk).
   Bu "Tier 2 parametric" (`GenerateParametricJob`) hattında zaten var; yalnızca malzeme parametreleri eklenecek.
2. Object Capture kullanılacaksa çekim rehberi:
   - ışık çadırı veya dağınık ışık;
   - doğrudan spot ışık yok;
   - isteğe bağlı çapraz polarizör.
   Worker kategorisi "parlak" olan modeli admin incelemesine yönlendirsin.

**Oda tarafı:**
- Aynadaki "hayalet oda", cam kapı ve parlak zemin LiDAR'ı yanıltır. Bunlar doğrulama kuralıyla yakalanmalı (bölüm 6.3).

### 4.1 Neural radiance (NeRF) yöntemleri: ne verir, ne vermez

Bu bölüm sahibin itirazı üzerine eklendi. İlk sürümde yeterince açık değildi.

**Kaynakların söylediği doğru.**
- Ref-NeRF (kaynak 18–19), görünüşü bakış yönüyle değil, **yansıma yönüyle** (bakış vektörünün yüzey normaline göre
  yansıması) öğreniyor. Görünüşü şu parçalara ayırıyor:
  - dağınık renk;
  - speküler renk;
  - pürüz (roughness);
  - normal.
- Bu sayede parlak noktalar yeni açılarda gerçekçi biçimde kayıyor. Synthetic Shiny Blender'da PSNR 35,96 dB alıyor;
  mip-NeRF 29,76 dB. Normal hatası 18,4°; mip-NeRF'te 60,4°.
- Krom topta öğrenilen yansıma, çekimin yapıldığı yerin ışığının makul bir kopyası çıkıyor.
- Aynı aileden olanlar:
  - SpecNeRF: oda ölçeğinde, yakın ışık kaynağı;
  - Ref-NeuS: parlak objede yüzey/mesh;
  - Mirror-NeRF: ayna ışın izleme;
  - NeRO: geometri + BRDF.
- Parlak objenin **gerçek görünüşünü** fotoğraflardan yeniden üretmek mümkün. Hem görünüm kalitesi hem geometri, klasik
  fotogrametriden belirgin biçimde daha iyi.

**Bizim kullanımımız için kritik ayrıntı.**
- NeRF'in verdiği "gerçek görüntü", objenin **çekildiği yerdeki ışık altındaki** görüntüsü. Yansımada o depo ya da
  stüdyo görünür.
- Bizim editörde ürün, kullanıcının odasına konuyor. Orada yansımanın kullanıcının odasından gelmesi gerekir.
- Ref-NeRF tam ayrıştırma yapmıyor (makalenin kendi ifadesi: "full inverse-rendering decomposition" yok). İç yansıma ve
  yakın ışık modellenmiyor.
- Mirror-NeRF ışık kaynağının yerini bilmiyor; yeniden aydınlatma yapamıyor.
- Bu yüzden ham NeRF'i ürün olarak göstermek doğru olmaz. Bize lazım olan, NeRF ailesinin **ayrıştırdığı parçalar**:
  - geometri (mesh);
  - temel renk;
  - pürüz;
  - metaliklik.
- Bunlar glTF PBR malzemesine dönüşür. Editör (three.js) yansımayı kullanıcının odasının ortam haritasından yeniden
  hesaplar.
- **NeRO** (SIGGRAPH 2023, MIT lisansı) bunu doğrudan veriyor: yansıtıcı objenin çok açılı fotoğraflarından geometri +
  BRDF.

**Kısıtlar:**

| Kısıt | Ayrıntı |
|---|---|
| Çekim | Objenin etrafından 100–200 fotoğraf ve bilinen kamera pozları gerekir. ARKit pozları kullanılırsa ölçek de metrik olur. |
| Hesap | Telefonda çalışmıyor; GPU saatleri gerekiyor. Ref-NeuS yaklaşık 7 saat, NeRO yaklaşık 20 saat (RTX 3090; PISR karşılaştırma tablosu). Mevcut worker'ımız Node/CPU; ayrı bir GPU servisi gerekir. |
| Geometri doğruluğu | Gerçek parlak objelerde Chamfer NeuS 1,3 mm, NeRO 1,7 mm, Ref-NeuS 1,6 mm. Ürün için fazlasıyla yeterli. Ayna gibi yüzeyde hâlâ bozulma var (NeRF-DS, Surf-NeRF). |
| Lisans (GitHub'dan kontrol edildi) | Uygun: multinerf/Ref-NeRF Apache-2.0, NeRO MIT, nerfstudio ve gsplat Apache-2.0. Uygun değil: orijinal 3D Gaussian Splatting (Inria) ticari olmayan lisans. 3DGS-DR'de lisans dosyası yok, kullanılamaz. Ref-NeuS taşınmış; lisans teyit edilmeli. |
| Gizlilik | Ürün çekiminde sorun yok: satıcının ürünü, ev değil. Oda için CON-12 ve KVKK geçerli (bölüm 6.4). |

**Revize öneri: parlak ürünler için sunucu tarafında neural hat.** M8 sonrası ayrı bir kilometre taşı (karar 6).
1. Satıcı uygulaması, ARKit pozlarıyla objenin etrafından rehberli bir çekim yapar (Object Capture benzeri; 100–200
   kare).
2. GPU worker NeRO veya Ref-NeRF tabanlı bir hatla mesh + PBR malzeme çıkarır, GLB'ye çevirir.
3. Mevcut asset doğrulaması çalışır:
   - beyan ölçüsüyle ölçek karşılaştırması;
   - poligon sınırları;
   - admin incelemesi.
4. İsteğe bağlı olarak ürün sayfası için fotogerçekçi 360° önizleme üretilir (gsplat, Apache-2.0). Bu önizleme
   editöre konmaz; yalnızca vitrin içindir.

Odalar için NeRF'i yapı veya ölçü kaynağı olarak önermiyorum. Gerekçeler:
- CON-12;
- aynalı odada hayalet geometri (Mirror-NeRF);
- düzenlenemez temsil.

Odadan alınan fikir, aynanın düzlem olarak modellenmesi (bölüm 6.3).

---

## 5. Soru 3: Odanın karakteristik özellikleri

Ölçü, saha testi 1'den (iPhone 17 Pro, RoomPlan):
- oda boyutu %1–3;
- mobilya ±10–20 cm;
- açıklıklar 20–55 cm hatalı ve birleşiyor;
- basamak 0,32 m (gerçek 0,30);
- tavan 2,66 m (gerçek 2,60).

Literatür:
- iPhone LiDAR'ında kısa mesafe <10 cm, uzun duvarda kayma var.
- Yüzey pürüzü yaklaşık 1,2 cm; karanlıkta daha kötü.
- Hakemli ve RoomPlan'a özel bir doğruluk çalışması bulunamadı. Bizim saha testlerimiz bu yüzden önemli.

### Özellik bazında tablo

| Özellik | LiDAR'lı (iPhone Pro) | LiDAR'sız (Android) | Hangi katman | Plan karşılığı |
|---|---|---|---|---|
| Duvar, taban, tavan yüksekliği | **Evet**, %1–3. Uzun açık planda kayma için bölge bölge tarama. | Yaklaşık. Düz beyaz duvarda ARCore derinliği çöker; ölçek çapası şart. | Yapı (RoomPlan + kod) | var |
| Duvar kalınlığı, duvar parçası, kolon | **Evet**, iki yüzü görülen duvarda; iç duvarlar RoomPlan'da var. | Zayıf | Yapı + kural | M8-10 |
| Basamak ve seviye farkı (çukur oturma alanı) | **Evet**, "stairs" objesi + iki taban yüksekliği. ARKit ağıyla teyit önerilir. | Zayıf | Yapı + kural + kullanıcı onayı | M8-11 |
| Asma tavan, kartonpiyer basamağı (10–15 cm), kiriş/soffit | **Kısmen**: RoomPlan modellemiyor, ARKit sahne ağında "ceiling" sınıflı yüzeylerde görülür. 10 cm, ~1,2 cm gürültünün üstünde. | Hayır | Yapı (ağ analizi, kod) | **yeni öneri** (G1: `ceilingAreas`) |
| Süpürgelik, kartonpiyer profili, pervaz | **Geometriyle hayır** (1–2 cm, gürültü seviyesinde). **Görüntüden evet**: duvar-taban birleşiminde 2D bölütleme veya kenar; yükseklik görüntüden ve düzlemden. | Görüntüden kısmen | Görünüm + AI → parametrik | **yeni öneri** (editörde parametrik profil) |
| Kapı ve pencere ölçüsü | Evet, ama zayıf (saha testi). Perde kasayı saklıyor; kapı kasası dahil değil. | Zayıf | Yapı + kullanıcı düzeltmesi | M8-04, 06c |
| Mobilya | Kutu ±10–20 cm; 16 sınıf | Zayıf | Yapı + vekil şablon | M8-13 |
| Beyaz eşya, klima, TV | RoomPlan bazılarını veriyor; diğerleri tespitle. LVIS'te **refrigerator, dishwasher, oven, stove, microwave_oven, automatic_washer, air_conditioner, television_set** var. | Tespit evet, 3D konum zayıf | Anlam (AI) + yapı | M8-01/09 |
| Avize, aplik, lamba | Tespit (LVIS: chandelier, lamp, table_lamp, lampshade); 3D konum = görüntü ışını ∩ tavan düzlemi. Cam avizede LiDAR güvenilmez; tespit kutusu + düzlem kullanılır. | Tespit evet, konum çapayla | Anlam + kod | M8-01/09 |
| Gömme spot | Geometride yok; yalnız görüntüde (LVIS: spotlight, lightbulb). Konum = ışın ∩ tavan düzlemi (cm doğruluk). | Aynı | Anlam + kod | **yeni sınıf** |
| Ayna, cam, cam kapı | LiDAR yanlış ölçer: duvarın **arkasında** noktalar. Kural (duvar düzlemi arkasında dikdörtgen bölge) + tespit (LVIS: mirror) ile yakalanır. | Tespit | Anlam + kural | **yeni kural** |
| Tablo, perde, halı, bitki | Tespit (LVIS: painting, poster, curtain, flowerpot, vase). **Halı ve tavan vantilatörü LVIS'te yok**; Open Images veya ince ayar gerekir. | Tespit | Anlam | M8-01/09 |
| Duvar boyası, parke, fayans | Ortalama renk (karar 9). Gerçek doku için CON-12 değişmeli. | Aynı | Görünüm | M8-08 + **yeni öneri** |

### Doku kalitesi (ek hedef)

**RoomPlan çıktısı dokusuz:**
- Birim küplerden oluşuyor; taban ve tavan elemanı yok.
- Apple'ın doku koordinatı veren bir API'si yok (Apple geliştirici forumu).

**Çalışan örnekler:**
- **Shopify (2022):**
  - RoomPlan modelini ARWorldMap ile odaya hizalamış;
  - kamera görüntüsünü "tersine" modele yazmış (kamera → doku);
  - mobilya arkasında kalan bölgeleri RoomPlan kutularıyla silip inpainting ile doldurmuş.
  - Kendi notları: "en iyisi tarama sırasında dokuyu eşlemek".
- **3DLite (SIGGRAPH Asia 2017):**
  - Taranan odayı **düşük poligonlu düzlemlere** indirgiyor.
  - Bulanıklık, pozlama ve poz hatalarını telafi edip yüksek çözünürlüklü, keskin yüzey dokuları üretiyor.
  - Kendi ifadesi: grafik uygulamaları için yüksek kaliteli doku, çok detaylı geometriden daha önemli.
  - Bu, bizim "ölçü = düzlemsel yapı, görünüm = düzlem dokuları" ayrımımızla birebir örtüşüyor.
- **Işığı dokudan ayırma** (aydınlatmayı değiştirebilmek için): ScribbleLight (CVPR 2025), SAIL (2025). Bunlar tek
  görüntülük araştırma modelleri; M8 kapsamı dışında, ileride değerlendirilir.

---

## 6. Önerilen katmanlı mimari

**İlke:**
- Her katman ayrı saklanır ve kaynağını taşır. Örnekler: "ölçüldü: LiDAR", "tahmin: AI", "kullanıcı düzeltti".
- Düşük güvenli her öğe kullanıcı onayına düşer.
- AI tek başına ölçü üretmez. Ölçü her zaman bir sensöre veya referansa bağlanır.

Bu, PPP-Net'in (fizik önceliği + öğrenme) ve NeRF-MD'nin (öğrenme + düzlem varsayımı) yaklaşımının bizdeki karşılığı.

### 6.1 Katmanlar

| Katman | İçerik | Kim üretir | Nerede |
|---|---|---|---|
| **K0 Ham sensör** | ARKit kareleri, pozlar, LiDAR derinliği, sahne ağı (sınıflı), RoomPlan `CapturedRoom/Structure` | ARKit, RoomPlan | Yalnız cihaz (CON-12) |
| **K1 Metrik yapı** | duvar, taban poligonları, seviye farkları, tavan alanları, açıklıklar, kolon, duvar parçası, kalınlık | RoomPlan + **kod kuralları** (dik açıya yakalama, iki yüzden kalınlık, basamak → seviye, tavan çok düzlem analizi) | Cihaz (normalizer) |
| **K2 Anlam** | özel sınıflı objeler (beyaz eşya, avize, spot, ayna...), çapa (zemin, duvar, tavan), güven | **AI** (2D tespit) + **kod** (ışın ∩ RoomPlan düzlemi, kareler arası birleştirme) | Cihaz (M8-01b/09) |
| **K3 Görünüm** | yüzey başına doku atlası (duvar, taban, tavan), ortalama renk ve malzeme, mobilya arkası silinmiş ve doldurulmuş bölgeler, süpürgelik ve profil tespiti | **kod** (projeksiyon, karışım, pozlama denkleştirme) + **AI** (inpainting, süpürgelik bölütleme) | Cihazda üretim; yükleme CON-12 kararına bağlı |
| **K4 Doğrulama** | kural kontrolleri, katmanlar arası tutarlılık, güven puanı, "kullanıcıya sor" listesi, son durum | **worker** (BullMQ `room-capture` kuyruğu) | Sunucu |
| **K5 İnsan** | inceleme ekranında düzeltmeler (tip, ölçü, gizle, onayla) | kullanıcı | Cihaz + API |

### 6.2 Akış

```
iPhone tarama ─► K0 (cihazda) ─► K1 yapı (kural) ─┐
                     │                            ├─► RoomDocument + katman dosyaları ─► API ─► worker K4
                     ├─► K2 anlam (AI + ışın) ─────┤                                         │
                     └─► K3 doku (bake) ───────────┘                     VALIDATED / NEEDS_USER / REJECTED
                                                                                             │
                                                     inceleme ekranı K5 ◄── "şunları onayla" listesi
```

### 6.3 Worker doğrulamaları (K4) — ilk liste

**Geometri kuralları (kod):**
- Taban poligonu kapalı mı, kendini kesiyor mu?
- Duvar açıları 90°'ye ±3° içinde mi? Değilse yakalama önerilir.
- Tavan yüksekliği 2,1–4,5 m arasında mı?
- Kapı genişliği 0,6–1,3 m, pencere eşiği 0–1,5 m arasında mı?
- Basamak yüksekliği 0,12–0,22 m'nin katı mı? (0,32 m = iki basamak.)
- Duvar kalınlığı 0,08–0,6 m arasında mı?

**Katmanlar arası tutarlılık:**
- Her tespit oda içinde mi?
- Çapa yüzeyi doğru mu? Örnek: avize tavanda, aplik duvarda.
- Mobilya kutuları duvarla çakışıyor mu?
- Spot tavan düzlemine yeterince yakın mı?

**Ayna ve cam kuralı:**
- Bir duvar düzleminin **arkasında**, dikdörtgen bir bölgede yoğun LiDAR noktası varsa ve tespit "mirror" veya
  pencere/kapı ise bu bölge ayna veya cam sayılır.
- O bölgedeki derinlik yok sayılır, kullanıcıya sorulur.

**Ölçek:**
- Kullanıcı bir duvarı ölçtüyse sapma %2'yi aşıyor mu?
- Android'de çapa yoksa durum NEEDS_USER olur.

**Doku:**
- Yüzey başına kapsama yüzdesi ve bulanıklık skoru.
- Inpaint oranı %40'ı aşarsa "doku güvenilmez" işareti.

**Çıktı:**
- Alan başına `confidence` ve `source`.
- `needsUser[]`.
- Durum: `VALIDATED | NEEDS_USER | REJECTED`.

**Mevcut altyapı:** `apps/worker` zaten BullMQ ile asset doğrulaması yapıyor. Sözleşmeler `packages/jobs` içinde.
Aynı desenle `ROOM_CAPTURE_QUEUE` eklenir.

### 6.4 Gizlilik ve CON-12 (karar gerekli)

Doku katmanı (K3) evin görüntüsüdür. Şu an geçerli kurallar:
- **CON-12:** mesh ve kamera görüntüsü saklanmaz.
- **Karar 8:** kareler cihazdan çıkmaz.
- **Karar 10:** rıza metni sürümlenir.

Seçenekler:

| Seçenek | Ne gider | Kalite | Gizlilik ve KVKK | Not |
|---|---|---|---|---|
| **A: cihazda bake, yalnız atlas** | Yüzey dokuları: mobilya arkası silinmiş, yüz ve kişi bulanıklaştırılmış, sıkıştırılmış. Ham kare gitmez. | İyi (3DLite ve Shopify kalitesi) | CON-12 "atlas saklanabilir" diye değişir. Rıza metnine eklenir. | **Önerim varsayılan olarak** |
| **B: seçili kareler worker'a** | Şifreli anahtar kareler, N gün sonra silinir | En iyi (daha büyük AI, sunucu doğrulaması) | CON-12 ve karar 8 değişir. KVKK: sunucu yurt dışındaysa yeterlilik kararı veya standart sözleşme gerekir (7499 s. Kanun, 1.6.2024). Açık rıza yalnız arızi aktarımda dayanak olabilir. | İleride, isteğe bağlı |
| **C: yalnız sayılar** (mevcut plan) | Kutu, poligon, etiket, hex renk | Doku yok | Değişiklik yok | Doku hedefini karşılamaz |

KVKK notu genel bilgidir, hukuki görüş değildir. B seçilirse avukat görüşü alınmalı.

---

## 7. Lisans tablosu (ürüne girebilecek bileşenler)

| Bileşen | Durum |
|---|---|
| AprilTag | BSD — uygun |
| MoGe-2 | MIT — uygun; metrik checkpoint'in lisansı teyit edilmeli |
| Depth Anything V2 Small, metrik Hypersim | Apache-2.0 — uygun; VKITTI ve büyük modeller NC |
| Detic | Kod Apache-2.0. LVIS (CC BY 4.0), ImageNet-21k ve CC verisi; eğitim verisi şartları kontrol edilmeli |
| OV-DETR | Kod lisansı kontrol edilmeli; CLIP (MIT) |
| LVIS | Ek açıklamalar CC BY 4.0; görüntüler COCO/Flickr şartları |
| Open Images V7 | Ek açıklamalar CC BY 4.0; görüntüler CC BY 2.0 (görüntü bazında) |
| PhoCaL | CC BY 4.0 |
| ARKitScenes | "other": LICENSE okunmalı |
| ScanNet++ | **Ticari değil** |
| SceneScript ASE verisi | **Ticari değil** |
| SpatialLM | v1 encoder CC BY-NC; v1.1 teyit edilmeli |
| UniDepthV2, VGGT/MASt3R türleri | Büyük olasılıkla NC; kaçınılmalı |
| Apple Depth Pro | Kısıtlayıcı; hukuki inceleme |
| multinerf (Ref-NeRF) | Apache-2.0 — uygun (GitHub API ile kontrol edildi) |
| NeRO | MIT — uygun |
| nerfstudio, gsplat | Apache-2.0 — uygun |
| Orijinal 3D Gaussian Splatting (Inria) | **Ticari değil** |
| 3DGS-DR | Lisans dosyası yok — kullanılamaz |
| Ref-NeuS | Repo taşınmış; teyit edilmeli |

Plan kararları geçerli: AGPL/GPL yok; Objects365 ile eğitilmiş ağırlıklar yalnız ölçüm için.

---

## 8. Plan revizyon önerileri (onayınızı bekliyor)

Plandaki sıra (P1 → P2 → P3) korunuyor. Öneriler bu sıraya ekleniyor.

**P1 (M7-06c, şu an):** tarama rehberine kanıtlı maddeler eklensin:
- iyi ışık (karanlıkta LiDAR %72 kötüleşiyor);
- kısa ve bölge bölge geçiş (uzun tarama daha kötü; uzun duvarda kayma);
- aynalara ve cam kapılara uzun süre bakmama;
- köşelerde yavaşlama;
- 4 m'den uzağı tek seferde taramama.

**M8 değişiklikleri:**
1. **G5 kapısı:** CON-12 ve rıza kararı (bölüm 6.4: A, B veya C). G4 ile birleştirilebilir.
2. **M8-01a spike'ına ekler:**
   - ayna ve cam kuralının (duvar arkası noktalar) ölçümü;
   - LVIS sınıf haritası: halı, tavan vantilatörü ve kurutma makinesi eksik;
   - aday karşılaştırması: Detic/OV-DETR türü açık sözlüklü ile LVIS ile eğitilmiş sabit sınıflı detektör.
   - Ölçüt sınıf başına precision/recall + 3D konum hatası olarak kalıyor.
3. **M8-03 taksonomisine yeni sınıflar:**
   - `spotlight` (gömme spot), `mirror`, `glass_door`;
   - yapı tipleri: `tray_ceiling_step`, `skirting`, `cornice`.
4. **M8-11 seviye farkı:** "stairs" objesine ek olarak ARKit ağında iki taban yüksekliği teyidi. Yanlış pozitif azalır.
5. **Yeni M8-15: tavan analizi.** ARKit sahne ağındaki "ceiling" yüzeylerinde çok düzlem uyumu. Asma tavan basamağı,
   kiriş ve soffit önerileri üretir; `ceilingAreas`/`ceilingFrame`'e (G1) eşlenir.
6. **Yeni M8-16: görünüm katmanı (cihazda doku bake).** G5 = A ise:
   - duvar, taban ve tavan düzlem atlası;
   - mobilya bölgelerinin silinmesi ve doldurulması;
   - pozlama denkleştirme;
   - KTX2/WebP;
   - editörde "taranmış yüzey" malzemesi, açılıp kapatılabilir.
   Süpürgelik ve kartonpiyer bu katmandan tespit edilip editörde **parametrik profil** olarak eklenir; editör şeması
   gerekir (G1, ekiple).
7. **Yeni M8-17: oda doğrulama worker'ı.**
   - `packages/jobs` içine `ROOM_CAPTURE_QUEUE`;
   - bölüm 6.3'teki kurallar;
   - `confidence`, `source` ve `needsUser` alanları;
   - inceleme ekranında "onayla" listesi.
   Şema ekleri M8-05 (additive schema) ile birlikte tasarlanmalı.
8. **Android ("LiDAR'sız seviye"):**
   - RoomPlan yok; ARCore derinliği + tek duvar ölçümü zorunlu;
   - sonuç her zaman NEEDS_USER;
   - P3 öncesi ayrı bir spec.
9. **M7-03 satıcı obje çekimi rehberi:**
   - parlak ürünlerde dağınık ışık ve çapraz polarizör;
   - mümkünse GLB/CAD veya parametrik + PBR;
   - LiDAR'sız cihazda ölçek kartı veya beyan ölçüsü;
   - worker'da parlak kategori → admin incelemesi.

**Yapılmamasını önerdiklerim (M8 kapsamında):**
- NeRF, 3DGS, Ref-NeuS veya PISR tipi GPU eğitimli yeniden çatım;
- polarizasyon donanımı;
- yapılandırılmış ışık.

Nedenleri: telefonda çalışmıyorlar, düzenlenebilir ve ölçülü yapı vermiyorlar ve CON-12 ile çatışıyorlar.
Oda için splat önizleme ancak G5 = B olursa ve ayrı bir özellik olarak ileride değerlendirilebilir.

**İstisna: parlak ürünler.** NeRF ailesinin ürünler için kullanımı (bölüm 4.1) ayrı bir kilometre taşı olarak
önerilir:
- sunucuda GPU hattı;
- NeRO veya Ref-NeRF'ten mesh + PBR;
- gsplat ile vitrin önizlemesi.

Bu, M7-03'teki satıcı obje çekiminin devamıdır; oda tarafındaki CON-12 kısıtına takılmaz.

---

## 9. Sizden gereken kararlar

1. **CON-12 ve doku (G5):** Görünüm katmanı için A, B veya C? Önerim: **A** (cihazda bake, yalnız düzlem dokuları;
   kişi ve yüz bulanık), rıza metnine bir satır.
2. **Worker doğrulaması:** Oda sonucu worker'da kesinleşsin mi? (Bölüm 6.3.) Mevcut asset worker'ın yanına
   `room-capture` kuyruğu açılır. Önerim: evet.
3. **Süpürgelik ve kartonpiyer:** Editöre parametrik profil eklensin mi? Editör ekibinin işi (G1), ClickUp'ta ekiple
   konuşulmalı.
4. **Android seviyesi:** M8'e mi girsin, P3'e mi kalsın? Önerim: P3 öncesi ayrı spec; M8'de yalnız Android'de
   "yaklaşık + onay" mesajı.
5. **Yeni sınıflar:** gömme spot, ayna, cam kapı, asma tavan basamağı ve süpürgelik taksonomiye eklensin mi?
6. **Parlak ürünler için neural hat** (bölüm 4.1): sunucuda GPU servisi, NeRO veya Ref-NeRF, mesh + PBR, gsplat
   önizleme.
   - Bir kilometre taşı olarak planlansın mı? Ne zaman?
   - GPU barındırma maliyeti ve yeri (Türkiye veya yurt dışı) seçilmeli.
   - Önerim: M8'den sonra; önce 5–10 gerçek parlak ürünle bir spike.

---

## 10. Kaynaklar

### Drive klasörü (`researches`)

- Nuha, M.U. et al. (2026). Performance evaluation of smartphone-based LiDAR for indoor 3D modelling applications.
  *Geodesy and Cartography* 52(S1). https://doi.org/10.3846/gac.2026.25678
- Sheshtar, F.M. et al. (2025). Comparative Analysis of LiDAR and Photogrammetry for 3D Crime Scene Reconstruction.
  *Applied Sciences* 15:1085. https://doi.org/10.3390/app15031085
- Christova, A. (2022). A Comparison of Selected Photogrammetric Techniques for Creating 3D Models of Cultural Objects
  with Specular Surface. CHNT 27.
- Raykovska, M. et al. (2026). Experimental Validation of Human-Readable Coded Targets… ISPRS Archives XLIX-B2-2026.
  https://doi.org/10.5194/isprs-archives-XLIX-B2-2026-253-2026
- Jung, H. et al. (2023). On the Importance of Accurate Geometry Data for Dense 3D Vision Tasks. CVPR 2023.
  https://github.com/Junggy/HAMMER-dataset
- Wang, P., Jung, H. et al. (2022). PhoCaL… CVPR 2022.
- Jung, H. et al. (2024). HouseCat6D… CVPR 2024. https://sites.google.com/view/housecat6d
- Huang, X. et al. (2023). Polarization structured light 3D depth image sensor for scenes with reflective surfaces.
  *Nature Communications* 14:6855. https://doi.org/10.1038/s41467-023-42678-5
- Zeng, J. et al. (2023). Mirror-NeRF. ACM MM 2023. https://doi.org/10.1145/3581783.3611857
- Van Holland, L. et al. (2025). NeRFs are Mirror Detectors. WACV 2025. https://github.com/vc-bonn/nerfs-are-mirror-detectors
- Li, J. et al. (2022). High-quality indoor scene 3D reconstruction with RGB-D cameras: A brief review.
  *Computational Visual Media* 8(3). https://doi.org/10.1007/s41095-021-0250-8
- Zhou, L. et al. (2024). A Comprehensive Review of Vision-Based 3D Reconstruction Methods. *Sensors* 24:2314.
- Xiao, W. et al. (2026). Neural Radiance Fields for the Real World: A Survey. *ACM Computing Surveys* 58(15).
  https://doi.org/10.1145/3837758
- Wang, F. et al. (2026). Learning-Based Multi-View Stereo: A Survey. *IEEE TPAMI* 48(6).
  https://doi.org/10.1109/TPAMI.2026.3654665
- Holroyd, M., Lawrence, J., Zickler, T. (2010). A Coaxial Optical Scanner… *ACM TOG* 29(4).
  https://doi.org/10.1145/1778765.1778836
- Jin, H., Soatto, S., Yezzi, A. (2005). Multi-View Stereo Reconstruction of Dense Shape and Complex Appearance.
  *IJCV* 63(3).
- Cui, Z. et al. (2017). Polarimetric Multi-View Stereo. CVPR 2017.
- Verbin, D. et al. Ref-NeRF. CVPR 2022 and *IEEE TPAMI* 47(11), 2025. https://doi.org/10.1109/TPAMI.2024.3360018
- Ma, L. et al. (2024). SpecNeRF. CVPR 2024.
- Ge, W. et al. (2023). Ref-NeuS. ICCV 2023.
- Han, Y. et al. (2024). NeRSP. CVPR 2024. https://yu-fei-han.github.io/NeRSP-project/
- Naylor, J., Ila, V., Dansereau, D.G. (2026). Surf-NeRF. CVPR Workshops 2026.
- Yan, Z., Li, C., Lee, G.H. (2023). NeRF-DS. CVPR 2023. https://github.com/JokerYan/NeRF-DS
- Wang, J., Cossairt, O., Willomitzer, F. (2025). 3D imaging of complex specular surfaces by fusing polarimetric and
  deflectometric information. *Optica* 12(4). https://doi.org/10.1364/OPTICA.538331
- Liang, J. et al. (2023). A Polarized Structured Light Method… *Photonics* 10:695.
- Zhao, X. et al. (2024). A review on 3D measurement of highly reflective objects using structured light projection.
  *Int J Adv Manuf Technol* 132. https://doi.org/10.1007/s00170-024-13566-z
- Zhang, Y., Yilmaz, A. (2016). Structured light based 3D scanning for specular surface… ISPRS Archives XLI-B3.
- Huang, C.-H. et al. (2024). 3D Surface Reconstruction for Specular/Diffuse Composite Surfaces. *Sensors* 24:7942.

**Kitaplar:**
- ECCV 2022 Part IX (LNCS 13669), https://doi.org/10.1007/978-3-031-20077-9. Okunan bölümler:
  - Polarimetric Pose Prediction (Gao et al.)
  - Self-DPDN (Lin et al.)
  - Depth from Motion (Wang et al.)
  - Detic (Zhou et al.), https://github.com/facebookresearch/Detic
  - OV-DETR (Zang et al.)
- ECCV 2024 Part VIII (LNCS 15066), https://doi.org/10.1007/978-3-031-73242-3. Okunan bölüm:
  - PISR (Chen et al.), https://github.com/GCChen97/PISR

**İçindekiler listeleri:** https://www.ecva.net/papers.php

### Web (klasör dışı)

**Apple ve RoomPlan:**
- Apple RoomPlan forumları: https://developer.apple.com/forums/tags/room-plan/ (dokusuz çıktı; doku koordinatı API'si
  yok: 719106, 727996)
- WWDC23 "Explore enhancements to RoomPlan": https://developer.apple.com/videos/play/wwdc2023/10192/
- WWDC23 "Meet Object Capture for iOS": https://developer.apple.com/videos/play/wwdc2023/10191

**Doku ve görünüm:**
- Shopify, RoomPlan dokulama: https://threadreaderapp.com/thread/1547227797793284096
- 3DLite: https://graphics.stanford.edu/projects/3dlite/
- Düzlem tabanlı geometri ve doku: https://arxiv.org/abs/1905.08853
- Polycam Room/Space Mode: https://learn.poly.cam/room-mode
- Scaniverse splat: https://scaniverse.com/support

**ARCore ve VIO doğruluğu:**
- ARCore derinlik: https://arxiv.org/pdf/2204.01693, https://rt.nure.ua/article/view/350221
- VIO doğruluğu: https://arxiv.org/pdf/2207.06780, https://www.scitepress.org/Papers/2020/89899/89899.pdf

**Metrik derinlik modelleri:**
- MoGe: https://github.com/microsoft/moge
- Depth Anything V2: https://github.com/DepthAnything/Depth-Anything-V2
- Depth Pro: https://github.com/apple/ml-depth-pro

**Yapılandırılmış iç mekân modelleri:**
- SceneScript: https://projectaria.com/scenescript
- SpatialLM: https://github.com/manycore-research/SpatialLM

**Yansıtıcı Gaussian splat yöntemleri:**
- Ref-Gaussian: https://arxiv.org/abs/2412.19282
- SSR-GS: https://arxiv.org/pdf/2603.05152
- Ref-DGS: https://arxiv.org/pdf/2603.07664

**Ayna ve cam tespiti:**
- Mei et al. 2021, Depth-Aware Mirror Segmentation:
  https://openaccess.thecvf.com/content/CVPR2021/papers/Mei_Depth-Aware_Mirror_Segmentation_CVPR_2021_paper.pdf
- MSD: https://arxiv.org/pdf/1908.09101
- 3DRef: https://arxiv.org/pdf/2403.06538

**Veri setleri:**
- LVIS sınıf listesi: detectron2 `lvis_v1_categories.py`
- ARKitScenes: https://github.com/apple/ARKitScenes
- ScanNet++ kullanım şartları: https://scannetpp.mlsg.cit.tum.de/scannetpp/

**Işık ayrıştırma:**
- ScribbleLight:
  https://openaccess.thecvf.com/content/CVPR2025/html/Choi_ScribbleLight_Single_Image_Indoor_Relighting_with_Scribbles_CVPR_2025_paper.html
- SAIL: https://arxiv.org/abs/2505.19751

**Basamak tespiti:** Remote Sensing 16:4718 (2024).

**KVKK yurt dışı aktarım (2024 değişikliği):**
- https://www.ey.com/tr_tr/insights/law/kvkk-degisikliginin-yurt-disi-veri-aktarimina-etkisi
- https://www.erdem-erdem.av.tr/bilgi-bankasi/kisisel-verilerin-korunmasi-kanununda-neler-degisti

## Ek: sınırlar ve yapılamayanlar

- `IMG_0786.MOV` plan kararı 8 gereği açılmadı.
- İki ECCV kitabının tam metni Drive'dan çıkarılamadı. Yalnızca konuyla ilgili bölümleri okundu. Diğer bölümler
  başlıktan elendi; liste ECVA'dan çıkarıldı.
- RoomPlan'a özel hakemli bir doğruluk çalışması bulunamadı. Saha testlerimiz bu yüzden birincil kanıt olmaya devam
  ediyor.
- Lisans bilgilerinin bir kısmı ikincil kaynaklardan. Ürüne almadan önce resmi LICENSE dosyaları okunmalı.
- Ayrıntılı kaynak notları oturum çalışma dosyasında tutuldu (repoya alınmadı).
