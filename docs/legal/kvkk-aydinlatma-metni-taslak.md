# Renoda KVKK Aydınlatma Metni (TASLAK)

> **Taslak.** Bu metin, uygulamanın kodunda gerçekte tutulan veriler incelenerek (main 56dc1129, 2026-11-09)
> hazırlanmıştır; hukuki görüş değildir. Yayımlanmadan önce bir hukukçu tarafından kontrol edilmeli ve
> `[DOLDURULACAK]` yerleri ekip tarafından tamamlanmalıdır. `[KONTROL]` işaretli satırlar koddan kesin
> doğrulanamamıştır. Yayın, admin panelindeki "Politikalar" ekranından (policies / policy versions) yapılmalıdır.

## 1. Veri sorumlusu
6698 sayılı Kişisel Verilerin Korunması Kanunu ("KVKK") uyarınca veri sorumlusu: **[DOLDURULACAK: unvan / ad soyad,
adres, e-posta, (varsa) MERSİS / VERBİS bilgisi]**.

## 2. Hangi kişisel verileri işliyoruz
| Kategori | Veriler | Nerede / ne zaman |
|---|---|---|
| Kimlik ve iletişim | ad, e-posta, dil tercihi | hesap oluşturma |
| Hesap güvenliği | şifre özeti (şifrenin kendisi saklanmaz), oturum ve doğrulama belirteçleri, hesap durumu | giriş, e-posta doğrulama, şifre sıfırlama |
| Onaylar | gizlilik ve (varsa) pazarlama onayının türü ve tarihi | kayıt |
| Üyelik | plan, abonelik dönemi, kullanım hakları | plan seçimi |
| Mekân ve tasarım | oluşturduğunuz odalar (ölçüler, kapı/pencere), LiDAR ile taranan oda geometrisi, tasarımlar, tasarım paylaşım bağlantıları | oda/tasarım oluşturma, tarama |
| Etkileşim | favoriler, ürün görüntüleme ve görsel arama gibi kullanım kayıtları | uygulama kullanımı `[KONTROL: hangi olay türleri]` |
| İletişim | satıcılara gönderdiğiniz mesaj ve teklif talepleri, ürün yorumları, soru-cevaplar, şikâyetler | ilgili özellikleri kullandığınızda |
| Yapay zekâ kullanımı | her yapay zekâ çağrısının özelliği, kullanılan model, token sayıları, maliyeti, sonucu ve zamanı (istek metni bu kayıtta tutulmaz); oluşturulan tasarım önerisinin özeti ve ürün listesi | yapay zekâ önerisi istediğinizde |
| Yapay zekâ sohbet geçmişi | asistanla yazışmalarınız ve asistanın kullandığı araç sonuçları | **30 gün** saklanır, istediğiniz an silebilirsiniz (özellik yayına alındığında) |
| Satıcı hesapları | firma bilgileri, vergi bilgisi, iletişim, mağaza konumları, belgeler, ürün ilanları | satıcı başvurusu ve paneli |
| Teknik | erişim kayıtları `[KONTROL: IP adresi tutuluyor mu, ne kadar süre]` | güvenlik |

**Fotoğraflar:** Yapay zekâ önerisine eklediğiniz fotoğraflar yalnızca o istek sırasında işlenir; sunucuda, veritabanında
veya kayıtlarda **saklanmaz**. Gönderimden önce konum (GPS) ve diğer üst veriler silinir. Fotoğraf eklemek için açık
rızanız alınır.

## 3. İşleme amaçları
Hesabınızı oluşturmak ve yönetmek; oda planlama, 3B tasarım ve ürün keşfi hizmetlerini sunmak; satıcılarla iletişiminizi
sağlamak; yapay zekâ ile tasarım ve ürün önerisi üretmek; kullanım haklarını ve maliyetleri takip etmek; güvenliği
sağlamak ve kötüye kullanımı önlemek; yasal yükümlülükleri yerine getirmek; (onay verdiyseniz) pazarlama iletişimi.

## 4. Hukuki sebepler (KVKK m.5)
- Sözleşmenin kurulması ve ifası (hesap, tasarım, plan, mesajlaşma).
- Veri sorumlusunun meşru menfaati (güvenlik, kötüye kullanımın önlenmesi, hizmetin iyileştirilmesi).
- Hukuki yükümlülük.
- Açık rıza: pazarlama iletişimi, yapay zekâ önerisine fotoğraf eklenmesi ve yurt dışına aktarım gereken durumlar
  `[KONTROL: hukukçu - m.9 kapsamında yurt dışı aktarım dayanağı]`.

## 5. Aktarım
| Alıcı | Amaç | Yer |
|---|---|---|
| Anthropic, PBC (Claude yapay zekâ modelleri) | yapay zekâ önerisi, ilan asistanı, sohbet asistanı isteklerinin işlenmesi | yurt dışı (ABD) |
| Cloudflare | uygulamanın ve ürün dosyalarının (görseller, 3B modeller) sunulması, erişim koruması | yurt dışı / küresel |
| E-posta hizmet sağlayıcısı | doğrulama, şifre sıfırlama, bildirim e-postaları | `[DOLDURULACAK]` |
| Harita sağlayıcısı (MapTiler) | mağaza haritası | yurt dışı `[KONTROL]` |
| Satıcılar | yalnızca onlara gönderdiğiniz mesaj/teklif talepleri | Türkiye |
| Yetkili kamu kurumları | yasal zorunluluk hâlinde | Türkiye |

Yapay zekâ sağlayıcısına yalnızca isteğin işlenmesi için gereken bilgiler gönderilir (istek metniniz, oda ölçüleri, ürün
bilgileri, eklediyseniz fotoğraflar). Sağlayıcının bu verileri model eğitiminde kullanıp kullanmadığı ve saklama süresi
için sağlayıcının ticari koşulları geçerlidir `[KONTROL: güncel Anthropic ticari koşulları]`.

## 6. Toplama yöntemi
Uygulama ve mobil uygulama üzerinden, elektronik ortamda, sizin girdiğiniz bilgilerle ve kullanım sırasında otomatik
olarak.

## 7. Saklama süreleri
- Hesap verileri: hesabınız açık olduğu sürece; silme talebinden sonra `[DOLDURULACAK]` gün içinde silinir.
- Yapay zekâ sohbet geçmişi: 30 gün.
- Yapay zekâ önerisine eklenen fotoğraflar: saklanmaz.
- Yapay zekâ kullanım ve maliyet kayıtları: `[DOLDURULACAK]`.
- Yedekler: `[DOLDURULACAK]` gün (günlük veritabanı yedekleri tutulmaktadır).

## 8. Haklarınız (KVKK m.11)
Kişisel verilerinizin işlenip işlenmediğini öğrenme, bilgi talep etme, işleme amacını ve amaca uygun kullanılıp
kullanılmadığını öğrenme, aktarıldığı üçüncü kişileri bilme, eksik/yanlış işlenmişse düzeltilmesini, silinmesini veya yok
edilmesini isteme, bu işlemlerin aktarılan üçüncü kişilere bildirilmesini isteme, münhasıran otomatik sistemlerle
analiz sonucu aleyhinize bir sonuç çıkmasına itiraz etme ve zarara uğramanız hâlinde zararın giderilmesini talep etme.

## 9. Başvuru
Taleplerinizi **[DOLDURULACAK: e-posta / adres]** üzerinden iletebilirsiniz. Başvurular en geç 30 gün içinde ücretsiz
olarak sonuçlandırılır.

---
Teknik not (ekip için): `/privacy` sayfası şu an boş bir yer tutucu (`PlaceholderPage`) ve politikaları herkese açık
gösteren bir API ucu yok; politikalar yalnızca admin panelinde yönetiliyor. Metin onaylanınca: admin panelinden
yayımlanmalı ve `/privacy` sayfası yayımlanmış sürümü gösterecek şekilde bağlanmalı (küçük bir kod işi).
