# M9: sahip notları (tek yer)

Plan: `docs/tasks/mobile/M9-NEXT-plan-2026-11-21.md`. Burada senden istediklerim, sana ait işler, açık sorular ve dosya
değişiklikleri durur. Yeni not geldikçe bu dosyayı güncelliyorum.

## Testten sonra senden istediklerim

1. **Test sonuçları:** birleşik test listesi, ev taraması turu (M9-2 §10.6 A1–A8, aynı gün OFF/ON çifti: ısı, pil,
   RoomPlan hataları), mezura tablosu (M9-7b §5, 10–11 eşya, ~30 dk), ters dönen eşya sayısı, her oda için "Bu benim
   odam mı?" (1–5), yanlış görünen eşyaların ekran görüntüleri.
2. **PR onayı:** dalı güncel main ile birleştirip 3 PR'a böleceğim (API+worker / editör / mobil+native). Önce mirror CI'a
   push, sonra origin'de PR için "tamam". Deploy sırası API → matcher → web → uygulama.
3. **Kalibrasyon etiketleme:** sayfa demoda hazır (`http://ulass-macbook-pro.local:5573/admin/match-calibration`, demo
   admin hesabıyla). Bugünkü verilerle yalnız oturma (18) ve masa (8) ailesi ayarlanabilir, ~30 eşya, 10–15 dk. Asıl oturum
   doğrulama taramalarından sonra (yatak odası, mutfak ile ~60–80 eşya, 30–45 dk), sonunda "Onayla".
4. **Doğrulama taramaları:** salon, mutfak, bir yatak odası; tek oda ve ev modunda, aynı gün, test hesabıyla.
5. **Test hesabında boyuta göre otomatik yerleştirme** (`ROOM_MATCH_SIZE_AUTO_MODE=fits`, yalnız senin hesabın) canlıda
   açılacaksa onayın.
6. ~~**Demoya genel modelleri yükleme (N9c):**~~ yapıldı 2026-11-21 (34 model). yerel demo DB'sinde hiç genel model (şablon) yok; ürünü olmayan her eşya
   kutu görünüyor. Komut senin (demo DB'sine yazar): `renoda-demo5` içinde
   `pnpm --filter @keyif/api proxy-meshes:import --admin <demo admin e-postan> --dry-run`, çıktı temizse `--dry-run`
   olmadan. Testten önce yapılırsa test turu genel modelleri de gösterir.
7. **Tezgah yüksekliği (N7):** mutfak tezgahının yerden yüksekliği, cm (şerit metre, 1 dk). Tarama alt dolapları
   119–121 cm gösteriyor; modül 86 cm + tezgah. Ölçü kısaltmanın doğru mu, tarama sapması mı olduğunu belirler.

## Sana ait (avukat, CON-12, KVKK) — ben beklemiyorum

Kod bunları beklemeden ilerliyor. Gerçek müşteriye, canlı açılışa ve yayına giden adımlar bekler.
- Avukatın yazılı cevabı: T1–T8 metinleri, L1–L15 (özellikle L1 veri sorumlusu/VERBİS, L2 açık rıza, L7 saklama ve
  geri çekme sonrası kutular, L13 eğitim izni, L14 derinlik sensörü, L15 ev taraması ham kayıt saklama).
- CON-12 ekip kararı: test hesaplarındaki fotoğraf istisnası müşteriye genişleyecek mi?
- Eğitim verisi ve ağırlıkların lisans/atıf incelemesi (karar 16.4).
- Bekleyen adımlar: modelin canlıda aktifleşmesi, gerçek kullanıcılara `ROOM_DETECTOR`, müşteri izin metinleri, eğitim
  izni ekranı (3t), ev taraması ham kayıtlarının dev dışına çıkması.

## Açık sorular (önerim ilk seçenek)

1. L15 "main'e PR'dan önce" diyordu. (a) Kod main'e girebilir, bayraklar kapalı ve yalnız test hesapları; L15 ilk
   gerçek kullanıcıdan önce çözülür. (b) PR L15'i bekler.
2. Tarama renkleri (duvar/zemin/tavan) yeni tasarımda: (a) otomatik, tek "Geri al". (b) öneri kartı, dokunarak.
3. Mutfak dolapları: (a) "Mutfağı modüllerle kur?" sorusu, tek dokunuş. (b) otomatik. (c) kutu kalsın.
4. Eksik spotlar: (a) "Spotları tamamla" ızgara önerisi, dokunarak. (b) yalnız sayı.
5. Ev modunda fotoğraf kırpımı ve fotoğrafla eşleşme: (a) güvenlik spec'i şimdi, yapım tur sonrası. (b) ev odaları
   yalnız boyutla.
6. Kalibrasyon nerede (2026-11-22: (a) ile başladım, demoda açık): (a) yerel demo kopyasında. (b) canlıda, yalnız senin hesabın (deploy onayı gerekir).
7. SAM 3D ile üretim: (a) salon 4/5 olana kadar beklesin. (b) tek eşyalık deneme.
8. `tools/m9-replay` (çevrimdışı araçlar): (a) main'e girmesin. (b) girsin.
9. Zemin (N3 denemesinin sonucu, aşağıda günlükte): tarama rengi parke ile seramiği ayıramıyor. (a) İnceleme ekranında
   ve editörde kısa bir soru: "Zemin ne?" Parke / Seramik / Halı / Diğer, açık mutfakta iki alan; cevaba göre katalogdan
   en yakın zemin ürünü, tek "Geri al". (b) Zemin varsayılan kalsın.
10. Renk referansı (bir tarama için): duvara beyaz A4, renk işaretiyle işaretlenir; boya kodu ve salon/mutfak zemin
    ürünleri bilinirse renkleri mutlak olarak doğrulayabilirim. (a) Doğrulama taramasında yap. (b) Gerek yok.
11. Yeni tasarımda renkler değişince bildirim: (a) yalnız "Tarama renkleri" çipi. (b) ayrıca kısa bir bildirim.
    (2026-11-23: N3 rev 2'de çip yok; 2 ve 11 kapsamla cevaplandı: otomatik, editörün geri alması, bildirim yok. Değiştirmek istersen söyle.)
12. Dedektör modeli era8b'ye geçsin mi (M9-1g): (a) bu test turu era7 ile biter, E02 ev incelemesi ve küpeşte eşiği
    ayarlandıktan sonra geçilir. (b) Hemen geçilir.
13. Tarama renkleri (N3, mimar incelemesinden sonra daraltıldı): senin beyaz evinde görünür fark yok; yalnız renkli
    duvar veya vurgu duvarı olan odada işe yarar. (a) Şimdi yalnız çevrimdışı renk hesaplayıcısı; editöre giden kısım
    renkli/vurgu duvarlı bir oda taranınca. (b) Editör kısmı da şimdi (yalnız yapay odalarla test edilir).

## Dosyalarda yapacağım değişiklikler

- `M9-00-plan.md`: başa "kısmen geçersiz" notu (11-09 yönü: A parametrik, B benzer ürün, C gruplama; B1/B2 beklemede).
- `M9-open-items.md`: 11-13'ten kalma, güncellenecek.
- Yeni spec'ler: tarama renkleri (N3), ev odası faz 2/3 (N5), mutfak denemesi (N7), spot tamamlama (N8).
- Testten sonra: `M9-2-phase1-results.md`, M9-7b eşik notu (§14.6 M3).

## Günlük

- **2026-11-23 (N3 spec rev 2, `M9-8-scanned-surface-colours-spec.md`):** Mimar incelemesi "bu haliyle hazır değil"
  dedi; işlendi. Değişen: zemin artık "Zemin ne?" sorusunun (M9-9) işi, tavana dokunulmuyor, "Tarama renkleri" çipi
  kalktı (açık/kapalı durumu kendini gizliyordu), krem/kirli beyaz v1'de yazılmıyor (referanssız beyazdan ayrılamıyor,
  açık griye boyama riski), kendi bayrağı `VITE_SCAN_COLOURS` (`VITE_ROOM_MATCH` canlı yapıda da var). Yalnız vurgu
  duvarı ve tamamen renkli oda değişir, ilk açılışta tek geri alma ile. **Senden:** soru 13.

- **2026-11-22 (N8 spec, `M9-N8-complete-spots-spec.md` rev 2):** Taramalarında spot yoktu çünkü tek oda incelemesinde
  dedektör önerileri tek tek onaylanmadan kaydedilmiyor. Plan: incelemede "Tavan spotları: N bulundu — ekle" düğmesi ve
  editörde "Spotları tamamla" (bulunan spotlardan ızgara; yetmezse otomatik yerleşim önerisi; tasarım katmanında, tek
  dokunuşla geri alınır). Mimar incelemesi işlendi. **Senden (test turunda):** 24 spotlu salonu bir kez daha tara,
  spotları ekle, tamamlanmış görünümün ekran görüntüsü.

- **2026-11-22 (N7 ön çalışma, `M9-N7-kitchen-from-scan-spike.md` rev 2):** Mutfağı modüle çeviren kod hazır ama
  bağlı değil. Senin mutfakta çevrimdışı: Salon 1 7/18, salon 2 8/18 dolap modüle döner; evye duvarı iyi, fırın duvarı
  ve buzdolabı küçük düzeltme istiyor; ada v1'de kutu kalır. Mimar incelemesi işlendi (şema değişikliği yok; palete
  `seedKey` eklenecek). **Senden:** tezgah yüksekliği (cm, şerit metre).

- **2026-11-22 (N5 a+b spec, `M9-N5ab-home-colours-summary-spec.md` rev 2):** Ev odalarına renk (her odada tek odadaki
  renk örnekleyici; yalnız test hesapları, başlangıçta "Renkler kaydedilsin" açık) ve "Masa/raf üstü" satırları. Ev
  odaları incelemeden önce yüklendiği için satırlar sonradan yeni bir API ucuyla (PUT) gidecek; bu uç için güvenlik
  incelemesi gerekecek. Mimar incelemesi "değişikliklerle hazır"; bulguların hepsi işlendi. Kod N1'den sonra.

- **2026-11-22 (N6, `M9-N6-photo-calibration-readiness-2026-11-22.md`):** Katalog vektörleri hazır (18.049 görselin
  17.760'ı; eksikler neredeyse hep boya/parke/fayans). 3 fotoğraflı eşleştirme var (iki salon, ulas oda 1). Kalibrasyon
  sayfası demoda kapalıydı; yalnız senin admin ve test hesabın için açtım (`apps/api/.env`, yedek
  `~/m9-backups/api.env.pre-calibration`), API yeniden başlatıldı. Bugünkü verilerle yalnız oturma ve masa ailesi
  ayarlanabilir; diğer aileler için doğrulama taramaları gerekiyor. İki salon aynı oda olduğu için eşik iyimser çıkar.

- **2026-11-21 (N9 demoda):** 34 genel model demoya yüklendi (senin komutun). Gevşetilmiş kural (a4694e52, 6d91c3cb;
  mimar ve kod incelemesi, engelleyici bulgu yok) demoda (demo/all5 0ced0b75). Gerçek taramalarda genel model 19 → 66/85.
  Eşleştirici 16 Kasım'dan beri eski kodla çalışıyordu; yeniden başlatıldı (p1b.6). Yeniden başlatma betikleri:
  `~/m9-backups/matcher-run.sh` (gizli bilgiler `matcher.env`, chmod 600) ve `~/m9-backups/web-run.sh`. Test listesine
  **M9-29** eklendi.

- **2026-11-21 (N9 genel model ölçümü, `M9-N9-generic-fallback-spec.md`):** Demoda şablon tablosu boş. 34 hazır CC0
  şablon yüklense bile bugünkü kuralla gerçek taramalardaki 85 eşyanın yalnız 19'u (%22) model bulur, çünkü şablonların
  hepsi tek ölçülü ve kural ±%25 dışını reddediyor. Model zaten eşyanın ölçüsüne esnetildiği için kural gevşetilirse
  (eksen başına 0,5–2 kat, toplam bozulma sınırı) 66'sı (%78) model bulur; ev odalarında 8'den 40'a. Şablonu hiç olmayan
  türler: TV, bulaşık makinesi, ocak, ayakkabılık, dinlenme koltuğu, eviye, bar masası. Spec mimar incelemesinde.

- **2026-11-21 (dedektör, era8b bitti):** GPU boş. era8b 88 sınıf (era7'nin 85'i + merdiven, korkuluk, küpeşte). Aynı
  85 sınıfta era7'ye göre AP50 farkı -0,006 (güven aralığı -0,023..+0,023), anlamlı düşüş yok. Küpeşte AP50 0,23, recall
  0,77, precision düşük (eşik ayarı gerekir). Ev incelemesi (E02) yapılmadı; M9 era7'de kalıyor. Geçiş kararı sende
  (soru 12). Kaynak: `keyif-detector-folds` `docs/tasks/mobile/DETECTOR-ERA8B-SPEC.md` (ce2a8531).

- **2026-11-21 (dedektör):** ai-server GPU ~6–7 saat era8b eğitiminde; bu sürede sunucuda GPU işi yok. M9 era7 modeliyle
  devam ediyor (era8 korkuluk/küpeşteyi öğrenmediği için verilmedi); era8b sonucu gelince model değişimi (M9-1g) planlanır.

- **2026-11-21 (mutfak zemini demoda):** 9d + inceleme düzeltmeleri (dcbc834b) demoda (demo/all5 ac54d814). Hol kuralıyla
  mutfak alanı salon 1'de 9,25, salon 2'de 9,48 m² (önce 11,8 / 12,2). Test listesine **M9-28** eklendi. Mutfak zemininin
  gerçek sunucuya kaydı yalnız taklit sunucuyla test edildi; ilk gerçek kayıt senin testinde.

- **2026-11-21 (zemin sorusu demoda):** 9a–9c + inceleme düzeltmeleri (68dc488c) demoda (demo/all5 d1681667), web
  `VITE_FLOOR_QUESTION=1` ile yeniden başlatıldı. Test listesine **M9-27** eklendi. Sıradaki: 9d (açık mutfakta ikinci
  zemin alanı).

- **2026-11-21 (zemin sorusu):** spec M9-9 rev 1 yazıldı, mimar incelemesi "değişikliklerle hazır". Senin cevapların:
  Parke = varsayılan laminat kalır (fiyat değişmez, yalnız cevap kaydedilir); "Halı" seçeneği "Halıfleks" (duvardan
  duvara). Rev 2 ile önce tek zemin (9a–9c), sonra açık mutfakta ikinci alan (9d) yapılacak. Açık mutfak sınırı tahmin;
  "Daralt / Genişlet" ve "Alanı çiz" ile düzeltilecek. Tasarımda ayrı mutfak zemini varken taranan oda düzenlenemez
  (kot-plan düzeltene kadar, test hesaplarında kabul).

- **2026-11-21 (katalog cevabı):** katalogda kapı ve pencere ürünleri var, ama yalnız birkaç sabit ölçüde ve "ölçüye
  uyan" filtresi yok; yani eksik tür değil, eksik ölçü. TV, mikrodalga, fırın büyük olasılıkla gerçek eksik; büyük
  kanepe, masa, TV ünitesi ve dolap ölçüleri yok. Katalog sırası: kapı/pencere ölçü aileleri + ölçü filtresi → beyaz eşya
  ve elektronik → büyük mobilya; yatak takımı işinden (CV2-24) sonra, sen öncelik değiştirmezsen. Kontrol edeceğim: yerel
  eşleştirici kapı/pencere ürünlerini neden "ürün yok" sayıyor (yerel kopyada olmayabilirler).

- **2026-11-21 (N4 ölçüm, `M9-N4-coverage-2026-11-21.md`):** gerçek taramalarda 79 değiştirilebilir eşyanın %71'ine
  ürün var (dokunarak dahil), otomatik yalnız %6. Mutfaktaki 30 dolap kutu kalıyor (N7'nin önemi arttı). Katalog
  eksikleri: kapı (21) ve pencere (11) ürünü yok; dolap, fırın, TV, 235–251 cm kanepe, ayakkabılık, TV ünitesi, mikrodalga,
  226–230 cm yemek masası ölçüye uymuyor. Masa/raf üstü 14 eşyanın hiçbiri ölçüsüne uyan ürün bulamadı. Kayıtlı
  oda belgelerinde hiç `lighting.*` eşya yok (spot önerisi N8 için önce nedenine bakılacak). Liste katalog penceresine
  senin onayınla gidecek.

- **2026-11-21 (N3 denemesi):** Yerel demodaki 7 gerçek taramanın renkleri okundu (yalnız SELECT). Ham duvar renkleri
  griye ve yeşil-sarıya kaymış; düzeltince bütün duvarlar ve tavanlar beyaz çıkıyor. Varsayılan zaten beyaz olduğu için
  senin evinde renk özelliği görünür bir fark yaratmaz; yalnız boyalı odalarda işe yarar. Zemin rengi parke ile seramiği
  ayıramıyor (iki salon "bej halı", yatak odası "beton" çıktı). Gerçek açık zemin; soru 9. Renk spec'i yazıldı
  (`M9-8-scanned-surface-colours-spec.md` rev 1.1, zemin v1'de dokunulmaz), küçük olduğu için yine yapılacak ama öncelik
  düştü.

- **2026-11-21:** Plan çıkarıldı. Dal origin/main'in 88 commit önünde, 96 gerisinde; migration yok; matcher main p1b.3,
  dal p1b.6. Bulgular: taranan duvar/zemin/tavan renkleri kaydediliyor ama editör hiç kullanmıyor (N3, ilk iş); mutfak
  dolapları hep kutu (N7); ev odalarında renk, seviye, kırpım ve masa üstü satırları yok (N5). Talimatınla avukat ve
  CON-12 beklenmeden başlıyorum; push, PR, deploy ve canlı için onayını bekliyorum.
