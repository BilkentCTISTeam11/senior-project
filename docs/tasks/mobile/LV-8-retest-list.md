# LV-8 retest list (for the owner, when manual testing resumes)

Kept by the kot-plan window. Turkish steps, one line each; results go to the kot-plan window.

## 8c — Basamak/eğim/platform soluk duvardan bakınca kapalı görünmeli (web ve telefon editörü)
1. Salon gibi bir odada yükseltilmiş taraf (Y1) ve çapraz tavan basamağı (T3) olsun. Duvarı soluklaştır (duvar şeffaflığı), kamerayı dışarıdan alçaktan döndür: platform kenarı, basamak, eğim açık değil, kapalı görünmeli.
2. Duvar opakken kapakların titremediği, duvara tıklayınca duvarın seçildiği doğrula.
3. Tavan çerçevesi (T4) soluk duvardan kapalı mı?
4. Yükseltilmiş zemin + merdiven boşluğu aynı duvardayken kapak boşlukta asılı kalmamalı.
5. Platformlu duvarda zemin seviyesi kapı varsa: kapının alt kısmı platform kenarıyla dolu görünür (beklenen).
6. Ev genel bakışı (dollhouse) 3B'sinde açıklık hâlâ olabilir (bilerek; o dosyalar başka dalda).
7. Soluk duvardan bakınca platformun yan yüzü parke malzemesiyle görünür (duvar rengiyle değil): bunu beğenip beğenmediğini söyle.

## 8a — Çok alan, çok basamak, liste editörleri (web; telefon WebView aynı editör)
Not: liste editörü sunucu işareti desteklenene kadar kapalıdır; açmak için geliştirme bayrağı `VITE_AREA_LISTS=1`
(sunucu 8a adımı yayında olmalı). Bayrak kapalıyken 0/1 alanlı odalar eskisi gibi çalışır.
1. Boyutlar → Yükseltilmiş zemin: "Dikdörtgen" ekle, "Basamak ekle" ile üst üste üç seviye yap (iki paralel basamak): satırlarda mutlak seviye görünüyor mu, planda halka/kenar çizgileri var mı, satıra dokununca plan vurgulanıyor mu?
2. Basamak + platform (dikdörtgen) ve kesişmeyen iki çapraz basamak dene; kesişen iki çizgi neden reddedildiğini söylemeli.
3. Tavan: çerçeve bir satır olarak listede; alçak alan, çapraz basamak, eğim ekle; birden çok eğimi dene.
4. Kaydet, sayfayı yenile: bütün alanlar (halka, bant, grup) aynı mı? Başka sekmede değiştirip eski sekmeden kaydet: çakışma uyarısı çıkıyor mu?
5. Telefon: oda planı halkalı alanları çiziyor mu; "Bu bir dolap" yalnız o tavan alanını kaldırıyor mu?
6. 32 zemin + 64 tavan alanı satırı ekleyince editör akıcı mı (telefonda)?

## 8h — Zemin kenarı duvar gibi (web editörü)
1. Podyumlu odada bir mobilyayı podyum kenarına doğru sürükle: kenara yapışıyor mu (3 cm), duvar varsa duvar kazanıyor mu?
2. Daha fazla it: ayak izi üst kota tam sığıyorsa üstüne çıkıyor mu; sığmıyorsa yapışık kalıyor mu? Geri çek: iniyor mu, titremiyor mu?
3. Halı ve duvara monteli ürünler eskisi gibi mi? Podyumsuz odada hiçbir şey değişmemeli.
4. Kayıtlı tasarımı aç: mevcut ürünler sessizce oynamamalı.

## ADR-1 stage 1a (free colour, flag MATERIAL_COLOR_ENABLED off by default)
- Suggestion limitation: paints are found by paging the surface listing up to 5 pages client-side (no API paint filter); check a catalogue with more than 120 surface products.
- Baseboard colour is not part of 1a (stage 1a.2 after CV2-25 sign-off).

## 8b adım 4 — 3B "Düzenle" kolları (web ve telefon WebView; bayraklar `VITE_AREA_EDIT=1` + `VITE_AREA_EDIT_3D=1`, ikisi de varsayılan kapalı)
Not: jsdom testleri yer/yükseklik, tek commit, ikinci parmak iptali ve orbit koşulunu kanıtlar; aşağıdakiler yalnız tarayıcı/telefonda doğrulanabilir.
1. Boyutlar sekmesinde alan listesi açıkken 3B görünümde (Orbit, 3B üstten, maket) "Düzenle" düğmesi görünüyor mu (sağ üst; yeri sahibin kararı)? Basınca kamera 3B üstten görünüme uçuyor mu; hareketi azalt ayarında uçmuyor mu?
2. Listeden bir alan seç: kolları (köşe/uç noktaları mavi, kenar ortaları gri) alanın zemin üst yüzünde / tavan alanının alt yüzünde mi duruyor? Kolların ekranda sabit boyutta (yaklaşınca büyümeden) ve 44 pt'lik dokunma alanı rahat mı?
3. WKWebView'de bir kolu sürükle: parmak altında kalıyor mu (ışın–düzlem hissi), sahnedeki diğer mobilya/tavan kolun önüne geçip basışı çalıyor mu, bırakınca tek geri-al adımı oluşuyor mu?
4. Kolun dışında bir yere basıp sürükle: kamera dönüyor mu (kol sürüklemesi yalnız kolda başlıyor)? Kol sürüklerken orbit hiç oynamıyor mu, bırakınca hemen dönüyor mu (yarış: basış anında orbit'in kapanması)?
5. Kol sürüklerken ikinci parmak: düzenleme iptal oluyor mu (eski hâline dönüyor, geri-al kaydı yok), iki parmakla yakınlaştırma aynı hareketle sürüyor mu?
6. Kamerayı yataya yakın eğ (75 dereceden fazla): kollar soluklaşıp "Yukarıdan bak" ipucu çıkıyor mu, basış kamerayı döndürüyor mu?
7. Sürüklerken anahat çizgisi ve duvar adlı mesafe etiketi ("Pencere duvarından 120 cm") akıcı mı; geçersiz yerde kırmızı mı; bırakınca 3B gövde (basamak/tavan) taslakla güncelleniyor mu; geçersizse eski hâline dönüp neden yazıyor mu?
8. Ölçüm (32 zemin + 64 tavan alanı): sürükleme ≥ 30 fps, bırak → yerleş ≤ 300 ms (hedefler; iPhone 17 Pro). Tutmazsa §3 merdiveni: etiketleri kaldır, yalnız anahat, canlı kontrolleri sınırla.
9. Bayraklar kapalıyken 3B eskisi gibi: düğme yok, kol yok, tavan/zemin liste taslağıyla değişmiyor.

## 8e-3 — Bölgeler: zemin ve tavan bölgeleri (web ve telefon WebView; bayrak `VITE_DESIGN_ZONES_EDIT=1` + API `DESIGN_ZONES_ENABLED`, ikisi de varsayılan kapalı; 3B kollar ayrıca `VITE_AREA_EDIT=1` + `VITE_AREA_EDIT_3D=1`)
Not: jsdom testleri tek commit/tek geri-al adımı, red metinleri, yeniden seviyeleme sayısı, boya önerisi + "Bunu satın al", maliyet satırı, tavan bölgesi render yapısı ve bayrak kapalı kimliğini kanıtlar. Aşağıdakiler yalnız tarayıcıda/telefonda doğrulanabilir (hiçbiri çalıştırılmadı).
1. Bayraklar kapalıyken editör eskisi gibi mi: zemin/tavan seçince araç çubuğunda "Bölgele" yok, maliyet satırlarında "Bölge:" yok? Bayrak açık ama tasarımın API'si `features.designZones` vermiyorsa düğme yok mu?
2. 3B'de zemini seç → "Bölgele": "Bölgeler" paneli açılıyor mu (telefonda alt sayfa, masaüstünde yan panel); başka bir panel açınca bu kapanıyor mu? Zemin/Tavan düğmesi arasında geçiş çalışıyor mu?
3. Dikdörtgen: aracı seç → kamera plana geçiyor mu; iki köşeyi sürükle (veya iki noktaya dokun): bölge oluşuyor, seçili geliyor, tek geri-al ile gidiyor mu? Odanın dışına sürükleyince "Bir tasarım bölgesi odanın dışında" yazıp hiçbir şey eklenmiyor mu?
4. Çiz (serbest çokgen): köşelere dokun, ilk noktaya dokunarak ve "Bitti" ile kapat; 32. köşeden sonra uyarı; kendini kesen şekil reddediliyor mu (yalnız bırakınca; canlı çizgi kesişmeyi göstermez, bilinen sınır)?
5. Çizgiyle böl: tüm zeminde iki uç çiz, bir tarafa dokun → o taraf bölge olur mu; seçili bölgede → iki parçaya bölünüyor, ikisi de kaplamasını koruyor, tek geri-al ile birleşiyor mu? Çizgi bölgeyi kesmezse sebep yazıyor mu?
6. Köşe sürükle (44 pt kollar, adlı duvar etiketleri: "Pencere duvarından 120 cm"): sürüklerken anahat ve etiket akıcı mı, geçersizde kırmızı + kesik çizgi mi, bırakınca tek geri-al adımı mı? "Yapış" açıkken köşe/duvar/5 cm ızgarasına yapışıyor mu? Ok tuşlarıyla 1 cm (Shift 10 cm) oynuyor mu (her ok ayrı geri-al adımı, bilinen sapma)?
7. Kaplama: Katalog'dan parke seç, başka bölgeye serbest renk gir; planda doğru renkte mi, 3B'de zeminde görünüyor mu? Tavan bölgesi 3B'de tavanın altında doğru renkte mi, kamera tavanın üstüne çıkınca tavanla birlikte kayboluyor mu, tavana tıklayınca tüm tavan seçiliyor mu?
8. Serbest renk: "Yakın boya: … — Bunu satın al" kartı bölgenin NET alanı üzerinden tahmini litre ve tutarı gösteriyor mu; "Bunu satın al" tek dokunuş, tek geri-al adımı mı? Yakın boya yoksa kart çıkmıyor mu?
9. Maliyet: ürünlü bölge maliyet panelinde "Bölge: <ad>" satırı veriyor mu; taban kaplamanın alanı bölge kadar azalıyor mu; renk/kütüphane bölgesi "fiyatlandırılmaz" diyor mu?
10. Seviye (zemin bölgesi): "Yükseltilmiş zemin" aç → 15 cm; yükseklik yaz, "Zeminden toplam N cm" doğru mu; bölgedeki eşyalar aynı adımda yeni seviyeye çıkıyor, "N eşya yeni seviyeye taşındı" yazıyor, tek geri-al ikisini de geri alıyor mu? Elle havada bırakılmış eşya taşınmıyor ve "taşınmadı" notu çıkıyor mu? Taranmış podyumun üstüne rise: "Tasarım, taranmış yükseltilmiş zemini değiştiremez" ve bölge kırmızı mı?
11. Çakışan iki bölge: ikisi de kırmızı + "Aynı yüzeydeki iki tasarım bölgesi çakışıyor" mu; iki tavan düzlemine yayılan tavan bölgesi reddediliyor mu (basamakta bölün)?
12. 3B kollar (iki 3B bayrağıyla): seçili bölgenin kolları zemin üst yüzünde/tavan düzleminde mi, sürükleme 8b adım 4 ile aynı mı (orbit kilidi, ikinci parmak iptali, "Yukarıdan bak"), bırakınca tek geri-al? 3B'de zemine dokunarak bölge seçme YOK (bilinen eksik: listeden seçilir).
13. Ölçüm (64 zemin + 32 tavan bölgesi): sürükleme ≥ 30 fps, bırak → yerleş ≤ 300 ms (hedef; iPhone 17 Pro). Bu cihaz ölçümü 8e-3 için gönderme kapısıdır.
14. Bölgeli tasarımı kaydet-yeniden aç: bölgeler ve eşya yükseklikleri aynı mı; bölgesiz tasarım bayt bayt aynı mı (silinen son bölge `designZones` anahtarını da kaldırır)?

## 8f-2 / 8f-3 — Duvar: panel, kalınlaştırma, niş, yeni duvar, dolap kutusu (web ve telefon WebView; bayrak `VITE_DESIGN_WALLS_EDIT=1` + `VITE_DESIGN_ZONES_EDIT=1` + API `DESIGN_WALLS_ENABLED`, hepsi varsayılan kapalı; `design-walls-v1` artık varsayılan olarak bildirilir, `VITE_DECLARE_DESIGN_WALLS=0` geri alma anahtarıdır)
Not: jsdom testleri tek commit/tek geri-al adımı, şerit sürüklemesi (kenar, gövde, ok tuşu, yapışma, ikinci parmak/Esc iptali), niş sınırı (8 cm) ve kırmızı metinler, yeni duvar iki dokunuş, dolap yerleştirme engeli, i18n ve bayrak kapalı kimliğini kanıtlar. Aşağıdakiler yalnız tarayıcıda/telefonda doğrulanabilir (hiçbiri çalıştırılmadı; sunucu/tarayıcı kullanılmadı).
1. Bayraklar kapalıyken editör eskisi gibi mi: duvar seçince araç çubuğunda "Duvarı bölgele" yok, planda "Duvar" çipi yok? Bayrak açık ama `features.designWalls` yoksa hiçbiri yok mu? Gerçek bir kolon/iç duvar seçince "malzeme" ve "ayarlar" düğmeleri eskisi gibi mi; tasarımın yaptığı kaplama/yeni duvar seçilince bu iki düğme yok mu?
2. 3B'de duvara dokun → "Duvarı bölgele": "Duvar" paneli o duvarla açılıyor mu; planda "Duvar" çipi ve duvar numaraları (44 pt'lik dokunma alanı) duvarı seçiyor mu? Duvar numarası olmayan eski odada "Duvarlar numaralanıyor" yazıp araç çıkmıyor mu (numaralandırma isteği bu adımda YOK: bilinen eksik)?
3. Panel çiz: şeritte sürükle → panel oluşuyor, seçili geliyor, tek geri-al; kenarlarını (44 pt kollar, adlı etiketler "Duvar 2 başından 120–260 cm / Yerden 50–200 cm") sürükle, gövdeyi taşı; kapı/pencere kenarına ve duvar uçlarına yapışıyor mu (Yapış kapalıysa 1 cm)? Ok tuşları 1 cm (Alt 5, Shift 10), her ok ayrı geri-al adımı mı? Sürüklerken ikinci parmak veya Esc iptal ediyor mu?
4. Tüm duvar / Tavandan zemine kısayolları; yazılan cm alanları (başlangıç, bitiş, alt, üst); kapı üzerindeki kaplama paneli kapıyı atlıyor (hem çizimde hem fiyatta) mu?
5. Kaplama: Katalog'dan boya, serbest renk; "Yakın boya … Bunu satın al" panelin NET alanıyla tahmini litre/tutar veriyor mu, tek dokunuş/tek geri-al? Maliyet panelinde "Bölge: <ad>" ve taban duvar alanı panel kadar azalıyor mu?
6. 3B kaplama: panel duvarın yüzünde doğru renk/dokuda, z-çakışma/titreme yok mu (uzaktan, orbit'te); duvar solunca (kamera arkasında) panel de onunla birlikte solup geri geliyor mu; duvara dokununca panel seçimi çalmayıp duvar seçiliyor mu?
7. Kalınlaştır 8 cm: "Oda 8 cm daralır" yazıyor, 3B'de duvardan kutu olarak öne çıkıyor, ön yüz panel kaplamasında, yan dönüşler duvar renginde mi? Tavana kadar ise süpürgelik yüzünü izliyor ve eşya içine giremiyor mu; yarım yükseklikte ise eşya (zemin) içine giremiyor mu? Niş 6 cm: duvarda içeri açılan girinti (iç yüz delik, 4 yan, arka yüz kaplamada), dış yüz değişmiyor mu? 12 cm: kırmızı + "Niş duvar gövdesinden derin olamaz (8 cm)" ve 8 cm olarak çiziliyor mu? Kapı üstünde niş/kalınlaştırma reddediliyor mu?
8. Yeni duvar (planda iki dokunuş): köşeye/duvara yapışıyor, ikinci dokunuşta ekleniyor, seçili, tek geri-al; kalınlık yaz, "Asılı" (tavandan sarkar); iki yüzü de seçilen kaplamada mı; eşya içinden geçmiyor mu? Başka yeni duvarla/dolapla çakışırsa kırmızı + sebep; kapı önüne 5 cm içinde reddediliyor mu; odanın dışına reddediliyor mu?
9. Dolap / ünite: şeritte genişliği sürükle (TV ünitesi, gardırop, raf, bank, özel; boyutlar hazır ayardan), derinlik/yükseklik/zemin yüksekliği alanları, renk (kütüphane + serbest; Katalog sekmesi ve boya önerisi YOK), "Fiyatlandırılmaz, yalnızca tasarım kutusu"; 3B'de kutu, planda tür etiketli dikdörtgen mi? TV ünitesinin içine koltuk sürükle: tutuluyor (içine girmiyor) mu; üstüne duvar lambası (yüksek) konabiliyor mu; mutfak tezgâhı kutuya değerse kaydet reddediliyor mu (bilinen: `JOINERY_RUN_OVERLAP` motorda, web'de yalnız doğrulama)? Düz odada (yükseltilmiş zemin yok) da çalışıyor mu?
10. Podyum/rise üstünde dolap: kutu zeminin üstünde mi (batmıyor)? Seçili öğede paneli kapatıp açınca seçim kalıyor mu; Zemin/Tavan paneli açılınca Duvar paneli kapanıyor, 3B Düzenle kolları kapalı mı?
11. Kaydet-yeniden aç: duvar paneli, niş, kalınlaştırma, yeni duvar, kutu aynı mı; duvar tasarımı olmayan tasarım bayt bayt aynı mı (son öğeyi silince `designZones` anahtarı da gider)?
12. Bayrak kapalı kimliği: duvar tasarımı barındıran bir tasarım (API bayrağı açık bir ortamda) bayraksız build'de de 3B'de doğru çiziliyor mu (yalnız düzenleme yok)? `VITE_DECLARE_DESIGN_WALLS=0` ile build: duvar tasarımı salt-okunur açılıyor mu?
13. Ölçüm: şerit sürüklemesi ≥ 30 fps (3B işi yok), 64 duvar paneli + 32 kutu ile 3B çizim; iPhone 17 Pro (hedef).
14. Kapı kuralı (bayrak açmadan önce): AI yerleşim ve M9 otomatik yerleştirme `obstacles` geçirmiyor (spec §3.4a notu); API `DESIGN_WALLS_ENABLED` hiçbir ortamda bu iş bitmeden açılmaz. Açmadan önce: AI önerisi dolap kutusunun içine eşya koyabiliyor mu?
15. Sürükle: eşyayı TV ünitesinin içine hızla (tek hamlede, kutunun öbür yanına) sürükle: kutudan atlayıp geçmiyor, eski yerinde tutuluyor ve "Bu eşya dolap / üniteye giriyor" notu çıkıyor mu (not sürükleme boyunca titremeden sabit)?
16. Planda (düzenleme bayrağı KAPALI, API bayrağı açık ortam): kayıtlı dolap kutusu ve yeni duvar 2B planda görünüyor mu (yalnız çizim, dokunma yok)?
17. Duvar kimliği olmayan eski oda: panel açılınca "Duvarlar numaralanıyor" ve ardından duvarlar numaralanıp araçlar açılıyor mu; ağ hatasında "Duvarlara kimlik atanamadı…" yazıyor mu?
