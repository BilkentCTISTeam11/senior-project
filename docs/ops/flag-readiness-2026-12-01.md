# Üç bayrağın "açık" hali testi — 2026-12-01

Konu: canlıda açılması "koşullu evet" önerilen üç sunucu bayrağı. Bu dosya yalnız test sonucudur; hiçbir bayrak
açılmadı, hiçbir şey deploy edilmedi, canlı veya staging veritabanına dokunulmadı.

| Bayrak | Ne açar | Sonuç |
| --- | --- | --- |
| `MATERIAL_COLOR_ENABLED` | Zemin, duvar, tavan için "Serbest renk" (renk kodu ile boya) | **GEÇTİ, bir koşulla** (aşağıda "Bilinen sorun") |
| `CURTAIN_LAYERS_ENABLED` | Perde rayında "Katmanlar" (Tek / Çift / Üç perde) | **GEÇTİ, aynı koşulla** |
| `MODULAR_ENABLED` | Modüler kanepe ("Kanepe yapılandırıcı") | **GEÇTİ, iki koşulla** (aynı sorun + yönetimden en az bir aktif modüler sistem gerekir) |

## Nasıl test edildi

Hepsi bu bilgisayarda, kendi adı ve kendi portları olan, iş bitince silinen geçici bir docker kümesinde koştu
(`keyif-flagtest`: Postgres, Valkey, S3). Geliştirici kümesine (`keyif`) ve canlıya dokunulmadı.

1. **Mevcut testler, bayraklar açıkken.** Sunucunun tüm entegrasyon testleri (102 dosya) üç bayrak açık olarak koşuldu:
   1066 geçti, 17 kırıldı. Kırılan dosyalar bayraklar kapalıyken tekrar koşuldu:
   - 11 dosya iki koşuda da aynı şekilde kırıldı; sebep bu geçici kümede 3D/tarama işçisinin çalıştırılmaması ve bazı
     testlerin adı `_e2e` ile biten ayrı bir veritabanı istemesi. Bunlar bu testte **denenmiş sayılmaz** (hesap silme,
     3D model hattı, mutfak, dedektör izni, gömme spot, oda tarama doğrulaması gibi); bu üç bayrakla ilgileri yok, CI'da
     işçiyle koşuyorlar.
   - Bayrakla fark çıkan 4 dosyada 5 test: 4'ü "bayrak varsayılan olarak kapalı" diye kontrol ediyor, bayrak açıkken
     kırılmaları beklenen şey; 1'i gerçek bir sorun gösterdi: evin toplu uygulaması (aşağıda "Bilinen sorun").
   - Bu üç özelliğin kendi testleri (modüler, perde katmanları, paylaşım, süpürgelik) bayraklar ortamda kapalıyken 97/97
     geçti (bu testler bayrağı kendi içinde açıp kapatıyor).
   - Sunucu birim testleri: 285 dosya, 4752 test geçti.
2. **Web birim testleri** (editör, modüler, perde katmanları, serbest renk, tasarım duvarı/bölgesi): 33 dosya,
   655 test geçti. Modüler katalog okuması bayrak kapalıyken 404 dönünce editörün yine açıldığı mevcut bir testte
   (`editor.modular.api.test.ts`) zaten kontrol ediliyor.
3. **Eklenen yeni testler** (bu PR, davranış değişikliği yok):
   - `apps/api/test/flag-readiness.e2e.ts` (gerçek veritabanı): serbest renk ve perde katmanları için bayrak açık →
     kaydet, tekrar aç, başka hesaba kopyala (kopya içeriği koruyor); bayrak tekrar kapalı → eski tasarım içeriğiyle
     açılıyor, aynen kaydediliyor, renk/katman silinebiliyor, yeni renk/katman ve kopya düzgün bir hata ile (422
     FEATURE_DISABLED, bayrağın adıyla) reddediliyor, okurken kayıt değişmiyor. Testler bayrağı kendi içinde açıp
     kapattığı için CI'da da aynı sonucu verir.
   - `apps/api/test/modular-systems.e2e.ts` içinde yeni bir test: gerçek modüler katalogla aynı yaşam döngüsü (kaydet,
     aç, kopyala; kapalıyken açılıyor, aynen kaydediliyor, yeni kanepe ve kopya reddediliyor, katalog okuma kapanıyor).
   - `apps/web/src/editor/EditorPage.capability.test.tsx` içinde 3 test: sunucu "açık" derse editör üç özelliği açıyor;
     "kapalı" derse ya da hiç söylemezse kapalı tutuyor, ama içinde renk ve katman olan tasarım yine düzenlenebilir
     açılıyor.
   - Yeni testlerin hepsi hem bayraklar kapalıyken hem açıkken geçti.
4. **Migration kontrolü.** Migration zinciri testi geçti (boş → son, eski main → son, şema farkı yok). Yeni test ayrıca
   veritabanının repodaki son migration'da olduğunu, renk ve perde katmanlarının mevcut `designs.scene` (JSON) alanında
   durduğunu ve bayrak aç-kaydet-kapat sonrası hiçbir tablo/sütunun değişmediğini doğruluyor. Modüler sistem tabloları
   zaten var olan bir migration'la (`20261104140000_mod_modular_systems`) geliyor. Sonuç: **bayrağı açmak migration
   gerektirmiyor.** Canlının son migration'da olduğunu buradan doğrulayamadım (canlıya erişim yok); `main` normal deploy
   edildiyse öyledir.
5. **Playwright (tarayıcı).** Perde katmanları editör akışı ve çizim testleri (sahte sunucuyla, veri gerektirmiyor),
   telefon ve masaüstü görünümünde, testler tek tek sırayla koşunca 26/26 geçti. Aynı anda birkaç tarayıcıyla koşunca
   bazıları editörün 5 saniyede açılmaması yüzünden zaman aşımına düştü (makine yükü; katman davranışında hata
   görülmedi). Modüler Playwright testleri ayrı bir e2e veritabanı, fixture ve çalışan sunucu istediği için koşulmadı.

## Bilinen sorun (üç bayrak için ortak koşul)

Ev sayfasındaki **toplu uygulama** (birden çok odaya aynı zemin/duvar/tavan/süpürgelik) web'den gönderilirken
"bu tasarımdaki özellikleri tanıyorum" bilgisini göndermiyor. Bu yüzden bir odada **serbest renk**, **perde katmanı**
ya da **modüler kanepe** varsa, o odaya toplu uygulama reddediliyor ve kullanıcı "Bu tasarım, uygulamanın bu
sürümünün kaydedemediği özellikler kullanıyor" benzeri bir mesaj görüyor. Veri bozulmuyor, sadece toplu uygulama o oda
için çalışmıyor; tek tek editörden değiştirmek çalışıyor. Bayraklar kapalıyken kimse bu içeriği oluşturamadığı için bugün
görünmüyor; bayrak açıldıktan sonra görünür. Renk ve perde katmanı için bu denendi; modüler kanepe için aynı kural
geçerli ama ayrıca denenmedi. Aynı istek, editörün gönderdiği bilgi eklenerek gönderildiğinde (renk + katman olan oda)
sunucu kabul etti; yani düzeltme web tarafında, toplu uygulama isteğine bu bilgiyi eklemek. Bu PR'da yapılmadı (yalnız
test + rapor istendi).

Ek not: perde katmanları açıkken yapay zekâ önerileri ve sohbet de bir pencereye ikinci kat perde (tül + fon) ekleyebilir
hale gelir. Telefonda bir kez "pencereye tül ve fon ekle" gibi bir istekle denemek iyi olur.

Küçük not: bayrak kapatılırken editörü açık olan bir kullanıcı yeni renk/katman eklemeye çalışırsa genel bir "hata"
mesajı görür; sayfayı yenileyince kontroller kaybolur. Zararsız.

## Telefonda yapman gereken test (bayrağı açtıktan sonra)

Bayrağı canlıda açtıktan ve deploy ettikten sonra, telefondaki Renoda uygulamasında (editör sunucudan geldiği için
uygulama güncellemesi gerekmez). Her adımdan sonra uygulamayı kapatıp açmak, kaydın gerçekten tutulduğunu gösterir.

**Serbest renk (`MATERIAL_COLOR_ENABLED`)**
1. Bir odanın tasarımını aç → "Zemin" → aşağıda "Serbest renk" bölümünü gör.
2. "Renk kodu (#rrggbb)" alanına örn. `#aa3300` yaz → "Uygula". Zemin o renge dönmeli.
3. "Duvar ve tavan" → aynı şekilde bir duvara renk ver.
4. Uygulamayı kapat, aç, tasarımı tekrar aç: renkler duruyor olmalı.
5. "Paylaş" → "Davet oluştur" → bağlantıyı ikinci bir hesapta aç ve kopyala: kopyada renkler olmalı.

**Perde katmanları (`CURTAIN_LAYERS_ENABLED`)**
1. Pencereli bir odada "Kapı & pencere" → bir pencerenin kartı → "Korniş ekle (tavan)" ya da "Rail ekle (duvar)".
2. Kartta "Katmanlar" bölümü çıkmalı → "Çift" seç.
3. "Arka" satırında "Perde ekle" → bir tül seç; "Ön" satırında "Perde ekle" → bir fon perde seç.
4. "Öne al" / "Arkaya al" ile yer değiştir; "Açık" / "Kapalı" ile ön perdeyi aç-kapa.
5. Kapat-aç ile kalıcılığı, "Paylaş" → "Davet oluştur" ile kopyayı kontrol et.

**Modüler kanepe (`MODULAR_ENABLED`)**
0. Önce bilgisayardan "Yönetim" → "Modüler sistemler" içinde en az bir sistemin **aktif** olduğundan emin ol. Hiç aktif
   sistem yoksa bayrak açık olsa da kullanıcı hiçbir şey görmez (seed bir sistem oluşturmuyor).
1. Editörde katalogdan "Modüler" etiketli bir kanepe parçası seç.
2. "Bu ürün modüler bir kanepenin parçası" sorusunda "Yapılandır" → "Kanepe yapılandırıcı" açılmalı → parça ekle → "Uygula".
3. Kanepe odada grup olarak durmalı; grubu taşı.
4. Kapat-aç ile kalıcılığı, "Paylaş" → "Davet oluştur" ile kopyayı kontrol et.

**Bilinen sorunu görmek için (isteğe bağlı):** renk ya da katman verdiğin bir odayı içeren bir evde, ev sayfasından
toplu zemin uygulamayı dene: o oda için ret mesajı beklenir (yukarıdaki "Bilinen sorun").

## Geri alma

1. Sunucuda `infra/.env.production` içinde ilgili satırı `false` yap (örn. `MATERIAL_COLOR_ENABLED=false`).
2. Normal deploy et (`infra/deploy.sh origin/main`). Web'i yeniden derlemek gerekmez; editör bayrağı her tasarım
   açılışında sunucudan okur.
3. Geri alınca: yeni renk/katman/kanepe **oluşturulamaz**, ama bayrak açıkken yapılmış olanlar **silinmez**, ekranda
   görünmeye devam eder, tasarım açılır ve aynen kaydedilir, kullanıcı isterse kaldırabilir. Bu içeriği taşıyan bir
   tasarımın kopyalanması (davet) reddedilir. Migration geri almak gerekmez.
