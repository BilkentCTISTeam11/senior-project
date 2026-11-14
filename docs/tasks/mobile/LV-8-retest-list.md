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
