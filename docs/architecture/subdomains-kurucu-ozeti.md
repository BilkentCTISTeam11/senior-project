# Üç ayrı adres: müşteri, satıcı, yönetim (kurucu özeti)

Durum: **Kararların alındı (30 Kasım 2026).** Henüz hiçbir şey değiştirilmedi. Teknik ayrıntılar:
[subdomains-partner-admin.md](subdomains-partner-admin.md). Telefondaki yönetici ve satıcı girişi için ayrı
belge: [mobile-admin-vendor-access.md](mobile-admin-vendor-access.md) (sonunda Türkçe özet var).

## Verdiğin kararlar (30 Kasım 2026)

| # | Konu | Kararın |
| --- | --- | --- |
| 1 | Yönetim paneli telefonda | "Telefonda da admin ve vendor girişleri olabilecek, burayı nasıl yapacağız ayrı bir iş olarak araştır." Yani telefonda **kalıyor**; nasıl güvenli olacağı ayrı belgede |
| 2 | Satıcı adresi | Açılışa kadar sadece davetliler |
| 3 | Şirket kurulana kadar satıcı kaydı | Sadece başvuru: hesap onay bekler, plan sözü yok, ürün eklenemez |
| 4 | Aynı e-posta ile müşteri ve satıcı | Hayır, satıcı ayrı iş e-postası kullanır |
| 5 | Deneme ortamı | Yerelde test ve davetli kilidi arkasında deneme |
| 6 | Eski adreslerin yönlendirmesi | Satıcı 3 ay; yönetim 2 hafta, sonra "bulunamadı" |
| 7 | Yönetim adresinin ek kilidi | E-postaya tek kullanımlık kod, 12 saat, sadece yönetim yapanlar |
| 8 | Ziyaret ölçümü | Açılışa kadar yok; yönetim adresinde asla |
| 9 | Satıcı hukuki metinleri | Satıcı kaydı herkese açılmadan önce avukata yazdırılacak |
| 10 | "Satıcı ol" | Aynı sekmede açılır |

**1. kararın bir sonucu var, açıkça söyleyeyim:** Yönetim paneli bilgisayarda Cloudflare'in ek kilidinin
arkasına giriyor, ama telefondaki kapı o kilidin arkasına giremiyor. Telefon için ayrı önlemler planlandı
(telefonda daha küçük yetki ve kısa oturum, ikinci adım kodu, cihaz doğrulaması). **İlk ikisi, yani küçük
yetki ile kısa oturum ve ikinci adım kodu hazır olana kadar telefondaki yönetim girişi bugünkü gibi sadece
şifreyle korunuyor.** Web geçişini bu ikisi hazır olmadan yapmıyoruz; ikinci adım için yöneticilerin
telefonundaki uygulamanın da güncellenmesi gerekir.

## Ne yapacağız?

Bugün her şey tek adreste: renoda.app. Müşteri, satıcı ve yönetici aynı kapıdan giriyor, içeride ayrılıyor.
Hedef, üç ayrı kapı:

| Adres | Kim kullanır | Ne var |
| --- | --- | --- |
| renoda.app | Müşteriler | Mağaza, odalar, tasarım. Kayıt ekranında "Satıcı ol" düğmesi |
| partner.renoda.app | Satıcılar | Satıcı tanıtım sayfası, başvuru, giriş ve satıcı paneli |
| admin.renoda.app | Sadece ekip | Yönetim paneli. Önünde Cloudflare'in ek kilidi var |
| m.renoda.app | Telefon uygulaması | Bugünkü gibi kalır (ayrı planı var) |

Arkadaki uygulama tek kalıyor. Yani üç ayrı site yazmıyoruz; aynı uygulama, hangi adresten gelindiğine göre
doğru yüzünü gösteriyor. Bu en ucuz ve en kolay geri alınabilir yol.

## Kurallar

- Her adresin oturumu ayrıdır. Bir adreste giriş yapmak diğerinde giriş yapmış saymaz.
- Müşteri hesabı satıcı adresinde, satıcı hesabı müşteri adresinde çalışmaz. Yanlış yerden giriş yapan satıcıya
  "satıcı girişi şurada" diye yol gösterilir.
- Tarayıcıda yönetici hesabı yalnızca admin.renoda.app üzerinde çalışır. Müşteri ya da satıcı adresinde
  denenirse sıradan "e-posta ya da şifre hatalı" cevabı verilir; yönetici olduğu belli edilmez. Telefon
  uygulamasında yönetici girişi kalır (1. karar), kendi önlemleriyle.
- renoda.app üzerinde yönetim sayfaları "bulunamadı" cevabı verir.
- "Satıcı ol" düğmesi satıcı adresini açar. Yanında hiçbir kişisel bilgi taşınmaz (e-posta, ad, oturum yok);
  sadece dil tercihi ve "kayıt ekranından geldi" işareti gider.
- E-postalardaki bağlantılar doğru adrese gider: satıcıya satıcı adresi, yöneticiye yönetim adresi.
- Eski bağlantılar bir süre yeni adrese yönlendirilir, kimsenin elindeki bağlantı boşa düşmez.

## İncelerken bulduğumuz, bilmen gereken şeyler

1. **Yönetim paneli bugün telefondan da açılıyor.** Telefon uygulamasının adresi (m.renoda.app) Cloudflare
   kilidinin arkasında olamıyor. Kararın: telefonda kalsın. Bu yüzden o kapıya kendi kilitlerini takıyoruz;
   ayrıntısı ayrı belgede.
2. **Kod bugün her yeni satıcıya ücretsiz başlangıç planı veriyor** (10 ürün). Bu, "ücretsiz plan yok, deneme
   yok" kararınla çelişiyor. Ayrı küçük bir iş olarak düzeltilmesi gerekiyor (3. karar).
3. **renoda.app şu an herkese açık değil,** sadece davetli e-postalar girebiliyor. Satıcı adresini herkese
   açarsak ürünün ilk açık kayıt kapısı o olur (2. karar).
4. **Satıcılar için hukuki metin yok.** Sadece müşteri KVKK metni var, o da taslak. Satıcı sözleşmesi ve
   satıcılara özel KVKK metni yazılmadan satıcı kaydını herkese açmamalıyız.
5. **Ayrı bir deneme ortamı (staging) yok.** Öneri: yeni adresleri önce davetli kilidi arkasında açıp orada
   denemek.
6. **Aynı e-posta ile hem müşteri hem satıcı olunamıyor.** Satıcı ayrı bir (iş) e-postası kullanmalı.

## Sorulan kararlar ve önerilerim (cevapların yukarıda)

| # | Soru | Seçenekler | Önerim |
| --- | --- | --- | --- |
| 1 | Yönetim paneli telefon uygulamasında kalsın mı? | (a) Kalksın, yönetim sadece admin.renoda.app; (b) Kalsın | Önerim (a) idi. **Kararın: kalsın, güvenliği ayrı iş olarak çözülsün** |
| 2 | Satıcı adresi ilk günden herkese açık mı? | (a) Önce sadece davetliler; (b) Hemen herkese açık | **(a)**. renoda.app de hâlâ davetli; hukuki metinler de hazır değil |
| 3 | Şirket kurulana kadar satıcı kaydı nasıl olsun? | (a) Sadece başvuru: hesap açılır, bekler, plan sözü verilmez, ücretli plana kadar ürün ekleyemez; (b) Sadece bekleme listesi formu; (c) Bugünkü ücretsiz plan kalsın | **(a)** |
| 4 | Aynı e-posta hem müşteri hem satıcı olabilsin mi? | (a) Hayır, satıcı ayrı e-posta kullanır (bugünkü durum); (b) Evet | **(a)**. (b) ayrı ve büyük bir iş |
| 5 | Deneme ortamı | (a) Yerelde test + yeni adresleri davetli kilidi arkasında açıp deneme; (b) Ayrı deneme ortamı kurmak | **(a)** şimdilik |
| 6 | Eski adresler ne kadar süre yönlendirsin? | Satıcı: 1, 3 ya da 6 ay. Yönetim: 2 hafta, sonra "bulunamadı" | Satıcı **3 ay**, yönetim **2 hafta** |
| 7 | Yönetim adresinin ek kilidi | E-postaya gelen tek kullanımlık kod (bugünkü gibi) ya da Google ile giriş; oturum süresi; listede kimler var | Tek kullanımlık kod, **12 saat**, sadece gerçekten yönetim yapanlar |
| 8 | Ziyaret ölçümü (analitik) | Hiç; ya da çerezsiz ölçüm | Açılışa kadar **hiç**; yönetim adresinde **asla** |
| 9 | Satıcı sözleşmesi ve satıcı KVKK metni | Avukata yazdırmak | **Evet**, satıcı kaydı herkese açılmadan önce |
| 10 | "Satıcı ol" nasıl açılsın? | Aynı sekmede; yeni sekmede | **Aynı sekmede** |

## Senin yapacağın tıklamalar (Cloudflare)

Sırası önemli; kilidi önce koyuyoruz, adresi sonra açıyoruz.

1. **Erişim kilidi:** admin.renoda.app için yeni bir kilit (sadece yönetici e-postaları). 2. karara göre
   partner.renoda.app için de davetli kilidi.
2. **Tünel:** partner.renoda.app ve admin.renoda.app adreslerini mevcut tünele ekle (bugünkü iki adresle aynı
   hedef). Yönetim adresinde "Protect with Access" seçeneğini aç.
3. **Dosya deposu (R2):** izinli adresler listesine iki yeni adresi ekle. Eklenmezse satıcı ve yönetim
   panelinde 3B modeller açılmaz.
4. **Önbellek ve güvenlik kuralları:** birkaç kural (teknik belgede tek tek yazıyor).
5. **Yeni yönetici davet etmeden önce** e-postasını yönetim kilidinin listesine ekle. Yoksa davet bağlantısını
   açamaz.

Alan adı, sertifika ve e-posta gönderimi için ek bir şey gerekmiyor.

## Nasıl ilerleyeceğiz?

1. **Hazırlık (görünür değişiklik yok):** Kod, yeni adresleri tanıyacak hale gelir. Ayarlar kapalıyken her şey
   bugünkü gibi çalışır.
2. **Sessiz açılış:** Yeni adresler davetli kilidi arkasında açılır. renoda.app ve telefon uygulaması aynen
   çalışmaya devam eder. Bu sırada yeni adresleri deneriz.
3. **Geçiş:** Önce telefondaki yönetici girişine ikinci adım ve küçük yetki gelir. Sonra renoda.app sadece
   müşteri yüzünü gösterir. Eski satıcı ve yönetim adresleri yenilerine
   yönlendirir. Satıcılar ve yöneticiler yeni adreste bir kez daha giriş yapar. Müşteri bir şey fark etmez.
4. **Temizlik:** Yönlendirmeler süresi dolunca kaldırılır, eski kod silinir.

Her adım ayarla geri alınabilir. Hiçbir adres bir anda çalışmaz hale gelmez. Tek kesinti, bugün de her
güncellemede olan kısa yeniden başlatmadır.

## Riskler (kısa)

- Telefon uygulamasındaki satıcı ve yönetim paneli bozulabilir: telefon adresine dokunmuyoruz ve bunu her
  adımda test ediyoruz.
- Telefondaki yönetim girişi ek kilidin dışında kalıyor: ayrı belgedeki önlemler gelene kadar sadece şifre
  koruyor.
- Satıcılar yeni adresi şaşırabilir: yönlendirme, giriş sayfasında bilgi notu ve bir duyuru e-postası.
- Ayarlar dört yerde tutuluyor (sunucu, uygulama, Cloudflare, e-posta bağlantıları): hepsini tek tek denetleyen
  bir kontrol betiği yazılacak.
- Bu iş ödeme altyapısı kurmaz. Ücretli planlar ve tahsilat ayrı bir iştir.
