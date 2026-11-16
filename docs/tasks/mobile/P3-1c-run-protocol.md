# P3-1c — saha protokolü: dış ölçüm probunu çalıştır ve sayıları kaydet

Durum: protokol, 2026-11-14. Kapsam: zaten yazılmış ve commit edilmiş probu (`32854541`, 2026-10-31) **çalıştırmak**.
Yeni kod yok. Kaynaklar: [P3-1c-exterior-probe.md](P3-1c-exterior-probe.md) (rev 3, §5, §7, §9, §11, §13, §14),
[P3-1c-verification.md](P3-1c-verification.md), `tools/p3/README.md`, `tools/p3/exterior_analysis.py`.
Repoda bu probun çalıştırma sonucu yok ([P3-open-items.md](P3-open-items.md)); bu protokol o boşluğu kapatır.

Amaç tek cümle: iPhone'daki ARKit dünya takibi evin dışını (cephe uzunluğu, kat yüksekliği, ayak izi) şerit metreyle
karşılaştırılabilir doğrulukta veriyor mu? Sonuç P3-9 (dış adım) için go / no-go verir (§7).

## 1. Süre ve iki sürüm

Spec §11: E0 yaklaşık 3 dk, Run A **yaklaşık 60 dk** (soğuma molası hariç). İstenen ~45 dk'ya sığmak için iki seçenek:

| Seçenek | Süre | Ne düşer | Ne kalır |
| --- | --- | --- | --- |
| **Tam** (spec) | ~63 dk | hiçbir şey | tüm F/G/H/D/S/A metrikleri |
| **Kısa (~45 dk)** | ~45 dk | adım 10-12 (içeri oda taraması, ikinci dış bölüm); Çatı kenarı | F1, F1f, F2, F3, F4, G1, G2, G3, H0, H1, D1-D3, T1, T2 |

Kısa sürümde S1/S2/D4/A1/A2 ölçülmez (oda taraması yok). P3-9'un "aynı oturum mu, ayrı geçiş mi" sorusu bu yüzden
**açık kalır** (§7); yalnız "dış adım yapılabilir mi" cevaplanır. Aynı oturum sorusu gerekiyorsa tam sürümü seçin.
Kısa sürümün süresi spec'te ölçülmedi, tahmindir; sahada ilk 20 dk'da cepheler bitmemişse kısaltmaya devam edin.

## 2. Ön koşullar

1. **Telefon ve derleme:** iPhone 17 Pro, geliştirici istemcisi (DEBUG derleme; prob kaynak düzeyinde `#if DEBUG`
   içindedir, Release'e girmez). Xcode'a bağlı değil, şarjda değil.
2. **Yeni istemci gerekli olabilir:** P3-1c-verification.md: host testleri ve Debug derlemesi geçti, ama cihaz adımları
   ("Device-only checks") yapılmadı. Dev istemcisi `32854541` sonrası kodla derlenmemişse önce yeniden derleyin
   (notlar: verification'daki "Renoda app scheme" satırı, `pod install` / detektör modeli).
3. **Pil ≥ %80, termal nominal veya fair.** Değilse prob dışla başlayan ölçümü reddeder (TR metin, run dosyası yazılmaz).
   Sonraki dış bölümler için pil ≥ %25.
4. **Hava:** gün ışığı, mümkünse gölge. Telefonu güneşte bekletmeyin (termal).
5. **Detektör Kapalı** (dev ekranındaki detektör seçeneği).
6. **Alet:** 5-10 m şerit metre (zemin baz çizgisi ve diğer ölçüler), tebeşir (kontrol noktası), not için kâğıt.
7. **Ekran:** "Geliştirici: çok odalı ölçüm" (`apps/mobile/src/app/dev/multiroom.tsx`). Açılış: UI galerisindeki
   "Çok odalı ölçüm (geliştirici)" düğmesi (`dev/ui.tsx`) veya oda tarama ekranındaki dev kartında aynı düğme
   (`rooms/capture.tsx`, yalnız `__DEV__`).
8. **Başlatma:** "Başlangıç" satırında **Dış** (`multiroom-start-exterior`), "Önizleme katmanı" anahtarı E0 sonucuna göre
   (varsayılan kapalı), "Ölçümü başlat".

## 3. Yer hazırlığı (yürüyüşten önce, ~5 dk)

1. **Kontrol noktası:** bahçe girişi sundurmasının yanında, düz zeminde tebeşirle çarpı veya paspas köşesi. Aynı noktaya
   birkaç kez nişan alacaksınız.
2. **Zemin baz çizgisi:** 5-10 m şeridi düz bir bahçe terasına veya otopark zeminine serin, iki ucu görünsün. Şerit
   yürüyüş boyunca yerinden oynamasın (en sonda yeniden yürünür). Uzunluğu `L` (m) olarak not edin.
3. §5'teki şerit ölçülerini **şimdi** alın (yürüyüşte vakit kaybetmeyin).

## 4. Yürüyüş

Nişan düğmesi = ekranın ortasındaki artı; "Nokta ekle" ile eklenir, ekrana dokunarak nokta eklenmez. Uzun basış = tekrar
noktası. Taban noktaları 2-4 m'den. Telefon "izleme normal değil" derse bekleyin veya dokulu bir yüzeye bakın.

### E0 — kısa ön oturum (3 dk, ayrı)

1. Başlangıç Dış, katman kapalı, başlat. "Telefonu 3 sn sabit tutun." çıkar; "Nokta ekle" izleme normal olana kadar pasif.
2. Önizleme canlı mı? **"Önizleme canlı / karanlık"** çipiyle cevap verin.
3. Bir Ölçü bandı çifti: 0'a 1,5 m içinden nişan, şerit boyunca yürü, L'ye 1,5 m içinden nişan. "Dışı bitir", "Evi bitir".
4. Önizleme karanlıksa tekrarlayın, bu sefer katman anahtarı açık. Katman reddedilirse dev ekranı "önizleme katmanı
   reddedildi" yazar. **Sonucu bildirin:** E0, Run A'nın katman ayarını belirler.

### Run A — tek oturum

1. **Dış.** Sabit tutun. Kontrol noktasına ilk nişan.
2. **Baz çizgisi (Ölçü bandı):** 0'a nişan (1,5 m içinden), yürü, L'ye nişan (1,5 m içinden). İsteğe bağlı: 0 ucundan L'ye
   bir kez daha (uzak nişan). Sonra **tekrar gürültüsü:** 0 işaretine 3 kez, her seferinde geri çekilip yeniden nişan
   (uzun basış).
3. **Cepheler, tam tur:** evin etrafında bir tur. Her cephe için **Yeni grup**, yan çipler (Sokak / Bahçe / Yan;
   Taş / Sıva), cephenin kendi zemin çizgisi boyunca **3-5 taban noktası**, uçlar köşelere yakın (etiket **Cephe köşesi**).
   - Yuvarlak balkonu ve camlı çıkmaları atlayın (altındaki ve arkasındaki duvara nokta alın); dış merdiveni ve istinat
     duvarını atlayın.
   - Grup 1 sokak veya bahçe cephesi olsun (bant ölçülü cephe, §5 madde 7).
   - Tur bitince grup 1'in ilk noktasını **tekrar noktasıyla** yineleyin (F2, D2).
4. **Kat hattı** (etiket + Kat 2 / 3 / 4 alt çipi): sokak cephesinde kat 2, 3, 4; bahçe cephesinde kat 3, 4. Her çizgi için
   **iki ışın:** önce çizgiye nişan, sonra **cepheden en az 3 m geri çekilip** (yana değil, geriye) aynı çizgiye tekrar.
   Otopark altında **Balkon altı** (H0): direk ile balkon altının buluştuğu nokta, birbirinden ≥ 3 m uzak iki konumdan
   iki ışın.
5. **Çatı kenarı:** sokak ve bahçe cephesi için saçak çizgisine ikişer ışın (bilgi amaçlı, alın yok). *(Kısa sürümde atla.)*
6. **Balkon çıkıntısı:** otoparktan, yuvarlak balkon döşemesinin kenarı boyunca **3 nokta**.
7. **Dış çizgiler:** **Bahçe sınırı**, her çim terası için ayrı grup (≥ 3 nokta); **Otopark** grubu.
8. **Ortak kapı:** sundurmanın dış kapısı, sol ve sağ denk, zemin hizasında, dışarıdan.
9. Kontrol noktasına tekrar nişan. **Dışı bitir.** Ekran "başlangıca dönüş X cm" gösterir; **bu sayıyı not edin**.
10. *(Tam sürüm)* **Odalar:** sundurmadan girin, kat 2'yi tarayın: önce sundurma (oda adı **Giriş**), sonra giriş holü,
    salon/mutfak, aşağı merdiven (Merdiven), kat 1'deki büyük oda ve bilgisayar odası. Her "Sonraki oda"dan sonra ~3 sn
    sabit durun.
11. *(Tam sürüm)* **İkinci dış:** geldiğiniz yoldan çıkın. Dış, sabit. Kontrol noktası, Ortak kapı ve iki cephede ikişer
    taban noktası tekrarı. Dışı bitir.
12. *(Tam sürüm)* Bir oda daha (merdiven olmayan). Sabit durun.
13. **Son dış (kısa):** baz çizgisini yeniden yürüyün (şerit yerinde), sonra Kontrol noktası tekrarı. **Dışı bitir, Evi bitir.**

**Isınma:** "Telefon ısınıyor; mümkünse mola verin" çıkarsa mevcut bölümü/odayı bitirin; ara durumda telefonu gölgede, ekran
açık ve taramadan, uyarı ~2 dk kayboluncaya kadar (5-10 dk) bekletin. **Kritik** olursa ölçüm kendiliğinden biter; o ana
kadarki noktalar korunur.

## 5. Şerit ölçüleri (run dosyasına girmez)

Santimetre, 1 cm hassasiyetle. Betiğe komut satırıyla veya dosyayla gider (spec §9).

| # | Ölçü | Nasıl | Zorunlu | Betik bayrağı |
| --- | --- | --- | --- | --- |
| 1 | **Zemin baz çizgisi L** | düz zeminde, 5-10 m, iki uç görünür | evet | `--baseline-m` (metre) |
| 2 | **Balkon çıkıntısı** | balkonun **içinden**: cephe duvar yüzünden döşeme dış kenarına, yatay | evet | `--overhang-cm` |
| 3 | **Bahçe kenarları** | bantlanabilen her düz kenar, yürüyüş sırasıyla | evet | `--garden-cm a,b,c` |
| 4 | **Giriş sundurması derinliği** | dış kapıda, dış yüzden kapı kasası düzlemine, denkte | evet | `--reveal-cm` |
| 5a | **Sokak zemin basamağı** | otopark zemini → kat 1 bitmiş zemin (Fransız kapıda) | evet (H1) | `--step-street-cm` |
| 5b | **Bahçe zemin basamağı** | sundurmada bahçe zemini → kat 2 bitmiş zemin | evet (H1) | `--step-garden-cm` |
| 6 | **Otopark net yükseklik** | otopark zemini → yuvarlak balkonun alt yüzü, direğin yanında | H0 için | `--carport-cm` |
| 7 | **Ulaşılabilir cephe uzunluğu** | grup 1 cephesi, köşeden köşeye, zemin seviyesinde, kaplama dahil | opsiyonel (F1f) | `--facade-cm` |

Not formu: `L = ___ m · balkon = ___ cm · bahçe = ___, ___, ___ cm · sundurma = ___ cm · sokak basamak = ___ cm ·
bahçe basamak = ___ cm · otopark = ___ cm · cephe 1 = ___ cm`.

## 6. Dosyayı dışa aktar ve Mac'te çalıştır

1. Dev ekranında ölçüm listesinden **"JSON'u paylaş"** (`multiroom-share-<id>`), iOS paylaşım sayfasından AirDrop ile Mac'e.
   Dosya telefonda `Application Support/dev-multiroom/` altındadır; kendiliğinden hiçbir yere gitmez.
2. Mac'te **repo dışında** bir klasöre koyun (betik repo içi yolları reddeder):
   ```sh
   mkdir -p ~/p3-runs && mv ~/Downloads/<dosya>.json ~/p3-runs/run.json
   ```
3. Çalıştırın (komut `tools/p3/README.md` ile aynı; bayraklar `--help` çıktısıyla doğrulandı):
   ```sh
   cd ~/p3-runs
   python3 -I /Users/ulasctmac/projects/renoda-roomplan/tools/p3/exterior_analysis.py run.json --out report.json \
     --baseline-m <L> --overhang-cm <..> --garden-cm <a,b,c> --reveal-cm <..> \
     --step-street-cm <..> --step-garden-cm <..> --carport-cm <..> [--facade-cm <..>]
   ```
   Sundurma telefonda `Giriş` etiketiyle taranmadıysa `--porch-room N` (rooms[] indeksi) ekleyin; kat numarası kayarsa
   `--story-offset`. Bant değerleri `--tapes degerler.json` ile de verilebilir (komut satırı üstündür).
4. Çıktı: stdout'ta §13 metrik tablosu (metric / pass / value) ve `report.json` (yalnız uzunluk, açı, artık, sayı,
   geçti/kaldı; koordinat yok). Kısa sürümde S/A satırları `-` gelir; beklenen.
5. Betik repo çalışma ağacı içindeki `run.json` veya `--out` yolunu reddeder (`refused: ...`).
6. Testler (isteğe bağlı, betiğin sağlam olduğunu görmek için): `python3 -I tools/p3/test_exterior_analysis.py -v`
   (verification: 38 test geçti).

## 7. Sonuç tablosu ve geçiş ölçütleri

"Prob" sütunu stdout/`report.json`'dan, "Bant" sütunu §5'ten. Eşikler spec §13'ten alıntıdır ve **geçicidir**
("provisional engineering limits"); geçiş **çapa tabanlı** değer üzerinden yargılanır.

| # | Ölçü | Prob | Bant | Fark | Geçiş ölçütü (spec §13) | Sonuç |
| --- | --- | --- | --- | --- | --- | --- |
| F1 | Baz çizgisi hatası (erken / geç) | ___ / ___ cm | L = ___ | ___ | ≤ max(%1,5; 5 cm), iki okuma | ☐ |
| F1f | Cephe 1 uzunluğu (`facades[].lengthCm`) | ___ cm | ___ cm | ___ | ≤ max(%2; 10 cm) | ☐ |
| — | Diğer cephe uzunlukları (bilgi) | ___ , ___ , ___ | | | yalnız rapor | |
| F2 | Ayak izi kapanışı (ilk noktanın tur sonu tekrarı) | ___ cm = %___ çevre | | | ≤ %1 çevre | ☐ |
| F3 | Cephe doğrusallığı (RMS) | ___ cm | | | ≤ 5 cm | ☐ |
| F4 | Düzlem uyumu | ___° / ___ cm | | | ≤ 3° / ≤ 10 cm, ≥ 2 cephede | ☐ |
| G1 | Bahçe kenarları | ___ | ___ | | ≤ max(%3; 10 cm) | ☐ |
| G2 | Balkon çıkıntısı | ___ cm | ___ cm | | ≤ 10 cm | ☐ |
| H0 | Otopark net yükseklik | ___ cm | ___ cm | | ≤ max(%5; 10 cm) | ☐ |
| H1 | Kat hattı yükseklikleri (sokak kat 2/3/4; bahçe kat 3/4) | ___ ... | spec referansı + basamak | | ≤ %5 her okuma | ☐ |
| — | **Kat sayısı:** H1'de reddedilmeyen kat hattı okuması | ___ / 5 | ev 4 katlı | | bilgi | |
| D1 | Başlangıca dönüş | ___ cm / 10 m | | | ≤ 10 cm / 10 m | ☐ |
| D2 | Evin etrafında tur | ___ cm / 10 m | | | ≤ 10 cm / 10 m | ☐ |
| D3 | Tekrar gürültüsü | ___ cm | | | ≤ 3 cm | ☐ |
| T1 | İzleme normal değil | %___ ; `notAvailable` ≥ 5 sn: ___ | | | ≤ %10, ≥ 5 sn yok | ☐ |
| T2 | Termal | kritik: evet/hayır | | | asla kritik değil | ☐ |
| S1, S2, D4 | Oturum sürer / hizalama / bölümler arası (**yalnız tam sürüm**) | ___ | | | spec §13 | ☐ |
| A1, A2 | İçerme / duvar aralığı (**yalnız tam sürüm**) | ___ | | | ≥ %95; ±10 cm | ☐ |

**Ayak izi köşe hatası:** spec bunun için ayrı şerit ölçüsü tanımlamaz ve betik köşe koordinatı yazdırmaz (yalnız cephe
uzunlukları, çevre, alan, köşe açıları: `footprint.cornerAnglesDeg`). Köşe hatasının vekilleri F2 (kapanış, cm) ve köşe
açılarının bilinen plana göre sapmasıdır. Bir köşegen bandı eklemek isterseniz betik onu okumaz; elle karşılaştırılır
ve "spec dışı, bilgi" diye işaretlenir.

### P3-9 için go / no-go (spec §14)

| Karar | Koşul | Sonuç |
| --- | --- | --- |
| **P3-9 dış adım: GO** | F1, G1, G2 geçer **ve** D1, D2, T1 geçer **ve** A1/A2 en az bir yolda geçer (tam sürüm gerekir) | ☐ |
| GO, hizalama yolu açık (kısa sürüm) | F1, G1, G2, D1, D2, T1 geçer; A1/A2 ölçülmedi. Dış adım yapılır, hizalama yolu karar verilmeden kalır | ☐ |
| Cephe bandı yoksa | F1f ölçülmediyse doğruluk "baz çizgisi + sürüklenme sınırı" diye yazılır (F1 + D1/D4 × yürüme mesafesi + F3/F4); adım yine GO | ☐ |
| Aynı oturum | S1, S2, D4 geçer **ve** A1/A2 `structureAlignment` ile geçer | ☐ |
| Ayrı geçiş | aksi halde; A1/A2 `footprintFit` ile geçmeli | ☐ |
| Kısmi: H1 (ve H0) kalır | yükseklik iç katlardan (merdiven parametreleri) + kullanıcının seçtiği çatı | ☐ |
| Kısmi: H1 geçer | yamaçlı ev için zemin çizgileri bina altı arazi olarak alınabilir | ☐ |
| Kısmi: G1 veya G2 kalır, cepheler geçer | bahçe planda bant değerleriyle çizilir (mevcut yedek) | ☐ |
| **NO-GO** | F1, D1 veya T1 kalır | ☐ |

NO-GO'da dış ve bahçe için plan çizimi yedek kalır; P3-9 zarfı yalnız katlardan kurar (P3-00 §7).

## 8. Geri gönderilecekler

1. E0 cevabı: önizleme canlı/karanlık, katman reddedildi mi.
2. §5 not formundaki tüm bant değerleri (sohbete).
3. Betiğin stdout tablosu (kopyala-yapıştır) ve `report.json` (koordinat içermez).
4. Yürüyüş notları: ısınma molası, izleme kaybı, atlanan adım, hangi sürüm (tam / kısa), "başlangıca dönüş" sayıları.
5. Run dosyasının kendisi **gönderilmez**; gerekirse ayrıca konuşulur.

## 9. Gizlilik

- Run dosyası evinizin geometrisini taşır; **repoya, ClickUp'a, Drive'a veya sohbete konmaz.** Repo dışında (`~/p3-runs`)
  kalır, iş bitince silinir. `.gitignore` zaten `tools/p3/*.json` dosyalarını dışlar.
- Prob kamera görüntüsü, derinlik, mesh, doku, özellik noktası veya `ARWorldMap` **saklamaz**; yalnız yuvarlanmış konum,
  açı, boyut, sayı ve zaman. Konum/GPS/pusula yok; adres veya coğrafi koordinat dosyada bulunmaz (spec §2).
- Yürürken kadrajda **yüz, araç plakası, komşu pencereleri ve sokak numarası** olmasın; prob görüntü kaydetmez, ama kendi
  ekran görüntüsü veya ekran kaydı almayın ve fotoğraf eklemeyin.
- Şerit değerleri ve `report.json` yalnız sayıdır; yine de göndermeden önce göz atın.

## 10. Sahada kontrol listesi

☐ pil ≥ %80, termal nominal/fair ☐ detektör kapalı ☐ E0 yapıldı ☐ tebeşir + şerit yerinde ☐ §5 ölçüleri alındı
☐ baz çizgisi erken + geç ☐ tam tur + tekrar ☐ kat hatları (≥ 3 m geri) ☐ balkon 3 nokta ☐ bahçe/otopark
☐ Dışı bitir, başlangıca dönüş notu ☐ JSON paylaşıldı ☐ betik çalıştı ☐ tablo dolduruldu.

## 11. Öz-eleştiri (yazar notu)

- Kısa sürüm (~45 dk) spec'te yok; süre tahmindir, adım seçimi spec §13/§14 koşullarına göre yapıldı.
- "Kat sayısı" ve "köşe hatası" satırları spec metriği değildir; betiğin gerçekten verdiği alanlardan (`floorLines`,
  `cornerAnglesDeg`) türetilmiş vekillerdir. Betik çıktısı sahada görülmeden alan adları doğrulanamaz: ilk çalıştırmada
  stdout tablosuyla karşılaştırın.
- Cihaz tarafında dev istemcisinin güncelliği doğrulanmadı (yalnız verification belgesinden).
