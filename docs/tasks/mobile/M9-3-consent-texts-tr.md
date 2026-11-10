# M9-3 kullanıcı metinleri (Türkçe taslaklar, rev 2)

> **TASLAK — avukat onayı gerekir.** Bu dosyadaki hiçbir metin hukuki görüş değildir. Avukatın yazılı onayı olmadan
> uygulamaya konmaz.
>
> - Köşeli parantezli yerler (`[...]`) sahibin ve avukatın dolduracağı yerlerdir.
> - Teknik dayanaklar ve avukata sorular: `M9-3-detector-consent-and-release.md` §1–§2.
> - Rev 2, bağımsız gizlilik incelemesini uygular.

Metinler "sen" diliyle yazıldı. Her metnin bir kimliği var: `<TÜR>:v<n>:tr`. Gösterilen metnin sürümü ve sha256 özeti
izin kaydına yazılır. İngilizce karşılıkları aynı sürümle `en.json`'a eklenir.

---

## T1 — KVKK aydınlatma metni (`PRIVACY:v1:tr`, `/privacy` adresinde yayımlanır; kaynak: `packages/legal/documents/privacy/tr/v1.md`, bu bölüm onunla aynı tutulur)
**TASLAK — avukat onayı gerekir.**

**Veri sorumlusu:** [VERİ SORUMLUSU AD SOYAD] (şahıs işletmesi), [ADRES], [E-POSTA].

Bu metin, 6698 sayılı Kanun'un 10. maddesi uyarınca seni bilgilendirmek içindir. Bir onay metni değildir.
Yürürlük tarihi: [tarih]. Önceki sürümler: `/privacy/v/<sürüm>`.

Nesne tanıma, nesne fotoğrafları ve 3B model üretimi isteğe bağlıdır ve **üç ayrı izin** olarak sorulur. Bu özellikler
şimdilik yalnızca Renoda'nın belirlediği test hesaplarında ve yalnızca izin verdiysen çalışır. 3B model üretimi için
yurt dışındaki hizmet (fal.ai) şimdilik yalnızca Renoda ekibinin test hesaplarında kullanılır.

**1. Hangi verileri işliyoruz?**
- **Hesap:** ad, e-posta, şifrenin özeti, dil, hesap türü, plan.
- **Oda ve ev:** duvarlar, kapılar, pencereler, eşya kutuları, eşya türleri, kendi işaretlediğin eşyalar, ortalama renk
  kodları.
- **Nesne tanıma (isteğe bağlı, izinle):**
  - Tanınan eşyaların kutuları sunucuya gönderilir.
  - Telefonun odadaki hareket yolu (kamera konumları) yalnızca telefonunda kalır, en fazla 14 gün.
- **Nesne fotoğrafları (isteğe bağlı, izinle):**
  - Eşyaların kırpılmış küçük fotoğrafları ve her fotoğrafın çekildiği kamera konumu.
  - Tam kamera görüntüsü hiçbir zaman saklanmaz ve gönderilmez.
- **3B eşya modeli (isteğe bağlı, izinle):** bu fotoğraflardan üretilen 3B model dosyası (GLB). Modelin bağlantısı tahmin
  edilemez, ancak bağlantıya sahip olan herkes açabilir.
- **Teknik kayıtlar:** IP adresi, istek kayıtları, hata kayıtları, ağ sağlayıcısının (Cloudflare) kayıtları. [süre]
- **İletişim:** mesajlar ve destek talepleri. [kapsam]
- **Yedekler:** veritabanı ve depolama yedekleri. Yedeklerde veriler [süre] boyunca kalabilir. Yedekten geri dönülürse,
  silinmiş veriler yeniden silinir.

**2. Neden işliyoruz? Hukuki sebebi ne?**
- **Hesap, oda ve ev modeli, tasarım araçları:** sözleşmenin kurulması ve ifası (m. 5/2-c).
- **Güvenlik, kötüye kullanımı önleme, hata ayıklama:** meşru menfaat (m. 5/2-f) ve hukuki yükümlülük (m. 5/2-ç).
  [avukat]
- **Nesne tanıma:** açık rıza. [avukat: L2]
- **Nesne fotoğrafları, eşleştirme ve Renoda ekibinin kalite kontrolü:** açık rıza.
- **3B üretim ve bunun için yurt dışına aktarım:** ayrı açık rıza ve m. 9'daki aktarım dayanağı.
- **Pazarlama:** yalnızca ayrıca izin verirsen.

**3. Verilerini kimler görür, kimlere aktarılır?**
- **Sen**, uygulamada.
- **Renoda ekibi** (yetkili operatörler): yalnızca nesne fotoğraflarına izin verdiysen. Fotoğrafları eşleştirmenin ve 3B
  üretimin kalitesini kontrol etmek için görür. Bu iş için operatör bilgisayarına geçici kopya alınabilir; kopya en fazla
  [30] gün tutulur.
- **Cloudflare, Inc.:** ağ geçişi ve özel dosya deposu (R2). [veri yeri: ...]
- **fal.ai (ABD):** 3B üretim, yalnızca izin verirsen. Şimdilik yalnızca Renoda ekibinin test hesapları için.
- [Anthropic (ABD), yapay zekâ asistanı: kapsam ayrıca yazılacak.]
- [E-posta hizmeti: ...]
- **Yetkili kamu kurumları:** yalnızca kanunun gerektirdiği hâllerde.

**4. Yurt dışına aktarım**
Cloudflare'e ve fal.ai'ye aktarım yurt dışına yapılabilir. Dayanak: [m. 9: yeterlilik kararı / Kurul'a bildirilen
standart sözleşme / diğer — avukat, L5].

**5. Ne kadar saklıyoruz?**
- **Hesap ve odalar:** hesabın açık olduğu sürece.
  - Odayı sildiğinde oda, o odanın fotoğrafları ve 3B modelleri silinir.
  - Hesabını silersen 30 gün içinde silinir.
- **Telefondaki tarama dosyaları:** en fazla 14 gün; son 10 tarama tutulur.
- **Nesne fotoğrafları (Renoda):** en fazla 30 gün. İzni geri çekersen hemen silinir.
- **Ekip kopyaları:** en fazla [30] gün. İzni geri çekersen en geç [7] gün içinde silinir.
- **3B modeller:** odayla birlikte durur. İzni geri çekersen ya da odayı silersen silinir.
- **fal.ai'ye gönderilen fotoğraflar:** orada en fazla 7 gün sonra kendiliğinden silinir. Bunu öne çekemiyoruz.
- **İzin kayıtları:** hangi metni ne zaman kabul ettiğinin ya da geri çektiğinin kaydı. Hesabın silindikten sonra da,
  adın ve e-postan olmadan, [süre] saklanır. Amacı, izinleri doğru aldığımızı kanıtlamaktır.
- **Teknik kayıtlar ve yedekler:** [süre].

**6. Verileri nasıl topluyoruz?**
Uygulama ve web sitesi üzerinden, otomatik ya da kısmen otomatik yollarla. Oda taraması telefonunun kamerası ve derinlik
sensörüyle yapılır. Görüntü telefonunda işlenir.

**7. Hakların (KVKK m. 11)**
Şunları isteyebilirsin:
- verilerinin işlenip işlenmediğini öğrenmek ve bilgi istemek;
- amacını ve amaca uygun kullanılıp kullanılmadığını öğrenmek;
- yurt içinde ve yurt dışında aktarıldığı kişileri bilmek;
- eksik ya da yanlışsa düzeltilmesini istemek;
- silinmesini veya yok edilmesini istemek;
- düzeltme ve silme işlemlerinin, verilerin aktarıldığı kişilere bildirilmesini istemek;
- yalnızca otomatik sistemlerle yapılan analiz sonucunda aleyhine bir sonuç çıkarsa itiraz etmek (örneğin otomatik eşya
  tanıma veya ürün eşleştirme) [avukat: uygulanır mı? L12];
- kanuna aykırı işleme nedeniyle zarara uğrarsan zararının giderilmesini istemek.

Başvuru: [e-posta / KEP / adres]. En geç 30 gün içinde yanıtlarız.
İzinlerini Ayarlar'dan geri çekebilir, hesabını Ayarlar → Hesabı sil ile silebilirsin.
[Yaş sınırı: avukat, L11.]

---

## T2 — Açık rıza: nesne tanıma (`DETECTOR:v1:tr`)
**TASLAK — avukat onayı gerekir.**

**Nesne tanıma (isteğe bağlı)**
Tarama sırasında telefonun, kamera görüntüsünden odadaki eşyaları (koltuk, masa, lamba gibi) kendisi tanır.

- **Görüntü:** telefonunda işlenir. Saklanmaz, Renoda'ya gönderilmez.
- **Renoda'ya giden:** yalnızca tanınan eşyaların türü, ölçüsü ve odadaki yeri, bir kutu olarak.
- **Telefonunda kalan:** tarama boyunca telefonun odada nasıl hareket ettiği (kamera konumları) ve tanımayı yeniden
  kontrol etmek için sayısal ölçümler.
  - Bunlar en fazla 14 gün kalır.
  - "Ham taramayı paylaş" dersen, tek oda taramasında bu bilgiler de paylaşılan dosyada olur.
- **Hatalar:** tanıma yanılabilir. Yanlış eşyaları gizleyebilir ya da silebilirsin.
- **İzin vermezsen:** tarama yine çalışır, yalnızca eşyalar otomatik tanınmaz.
- **Geri çekme:** izni Ayarlar'dan istediğin zaman geri çekebilirsin.

[KVKK aydınlatma metni](/privacy)
Düğmeler: **İzin ver** · **Şimdi değil**

---

## T3 — Açık rıza: nesne fotoğrafları (`OBJECT_PHOTOS:v1:tr`)
**TASLAK — avukat onayı gerekir.** Yalnızca nesne tanıma izni verildiyse gösterilir.

**Nesne fotoğrafları (isteğe bağlı)**
Eşyalarına benzeyen ürünleri bulmak için tarama sırasında eşyaların küçük, kırpılmış fotoğrafları çekilir.

- **Ne kaydedilir:**
  - Yalnızca eşyanın çevresi kırpılır. Tam kamera görüntüsü kaydedilmez.
  - Her fotoğrafla birlikte, çekildiği andaki kamera konumu da kaydedilir.
  - Bu konumlar ve evin oda yerleşimi birlikte, tarama sırasında evde hangi noktalardan geçtiğini gösterebilir.
- **Nerede durur:** telefonunda en fazla 14 gün. Renoda'nın özel deposunda en fazla 30 gün.
- **Kimler görür:**
  - sen;
  - Renoda ekibinden yetkili kişiler, eşleştirmenin kalitesini kontrol etmek için. Bunun için kendi bilgisayarlarına
    en fazla [30] gün geçici kopya alabilirler;
  - depolama hizmeti Cloudflare, yalnızca saklama için.
  - Başka hiç kimseyle paylaşılmaz.
- **Fotoğrafa başka şeyler girebilir:** eşyanın arkasında insanlar, yüzler, ekranlar, belgeler, fotoğraflar veya kişisel
  eşyalar görünebilir. Taramadan önce odada kimse olmamasına dikkat et; ekranları ve belgeleri kapat.
- **Silme:** odayı sildiğinde o odanın fotoğrafları da silinir.
- **İzin vermezsen:** tarama ve nesne tanıma yine çalışır.
- **Geri çekme:** izni Ayarlar'dan istediğin zaman geri çekebilirsin.

Düğmeler: **İzin ver** · **Şimdi değil**

---

## T3b — Açık rıza: 3B model üretimi ve yurt dışına aktarım (`OBJECT_PHOTOS_GEN:v1:tr`)
**TASLAK — avukat onayı gerekir.** Yalnızca nesne fotoğrafı izni verildiyse, ayrı bir kart olarak gösterilir.

**Eşyanın 3B modelini çıkar (isteğe bağlı)**
Katalogda benzeri bulunmayan eşyalar için, eşyanın fotoğraflarından 3B model üretilebilir.

- **Yurt dışına aktarım:** bunun için eşyanın en fazla 4 fotoğrafı, ABD'deki **fal.ai** hizmetine gönderilir.
- **fal.ai'deki fotoğraflar:** en fazla 7 gün sonra kendiliğinden silinir. Bu süreden önce silinmesini sağlayamıyoruz.
- **Üretilen model:** odanda gösterilir.
  - Modelin bağlantısı tahmin edilemez, ancak bağlantıya sahip olan herkes açabilir.
  - Odayı silersen ya da bu izni geri çekersen model silinir.
- **İzin vermezsen:** fotoğraflar yalnızca eşleştirme için kullanılır, yurt dışına gönderilmez.

Düğmeler: **İzin ver** · **Şimdi değil**
[Avukat: ayrı onay kutusu ve metin aktarım için yeterli mi? L5]

---

## T4 — Tarama başında kısa uyarı (izin değildir, kaydedilmez)
**TASLAK — avukat onayı gerekir.**

**Taramadan önce**
- Odada kimse olmasın.
- Ekranları kapat, belgeleri ve fotoğrafları kaldır.
- Eşya tanıma açık. [Fotoğraf izni varsa:] Eşyaların küçük fotoğrafları çekilecek.

Düğme: **Anladım**

---

## T5 — İzni geri çekme metinleri
**TASLAK — avukat onayı gerekir.**

**Nesne tanıma iznini geri çek?**
- Bundan sonraki taramalarda eşyalar otomatik tanınmaz.
- Nesne fotoğrafı ve 3B model izinlerin de geri çekilir.
- Renoda'daki fotoğrafların ve 3B modellerin silinir.
- fal.ai'ye daha önce gönderilmiş fotoğraflar orada en fazla 7 gün içinde silinir; bunu öne çekemiyoruz.
- Telefonundaki tanıma modeli ve tarama dosyalarındaki tanıma bilgileri (kamera konumları dahil), uygulamayı bu
  telefonda bir dahaki açışında silinir.
- Odalarına daha önce eklenen eşya kutuları kalır; istersen odadan silebilirsin. [Q4, L7]

Düğmeler: **Geri çek** · **Vazgeç**

**Nesne fotoğrafı iznini geri çek?**
- Bundan sonra fotoğraf çekilmez ve 3B model üretilmez.
- Renoda'daki nesne fotoğrafların, ekip kopyaları ve 3B modellerin silinir.
- fal.ai'ye gönderilmiş fotoğraflar orada en fazla 7 gün içinde silinir.
- Telefonundaki fotoğraflar, uygulamayı bu telefonda bir dahaki açışında silinir.

Düğmeler: **Geri çek** · **Vazgeç**

**3B model iznini geri çek?**
- Bundan sonra fotoğrafların yurt dışına gönderilmez.
- Üretilmiş 3B modellerin silinir.
- fal.ai'deki fotoğraflar orada en fazla 7 gün içinde silinir.

Düğmeler: **Geri çek** · **Vazgeç**

**Sonrasında gösterilen kısa bilgi:**
- Sunucu `done` dönerse: "İznin geri çekildi. Silme işlemi başlatıldı; Renoda'daki dosyaların silindi."
- `pending` dönerse: "İznin geri çekildi. Bazı dosyalar şu an silinemedi; kısa süre içinde yeniden denenecek."

---

## T6 — Oda tarama izni, sürüm 4 (`CAPTURE:v4:tr`; v3 metnine ek)
**TASLAK — avukat onayı gerekir.**

v3'teki "görüntünün kendisi saklanmaz ve gönderilmez" cümlesinin yerine:
> Renkler tarama sırasında kamera görüntüsünden telefonunda hesaplanır. Görüntünün kendisi saklanmaz ve gönderilmez.
> **Tek istisnası, ayrıca izin verirsen çekilen nesne fotoğraflarıdır.** Nesne tanıma, nesne fotoğrafları ve 3B model
> üretimi isteğe bağlıdır ve ayrı ayrı sorulur.

Değişiklik listesi (`capture.consentChanges.v4`):
> Metin artık isteğe bağlı nesne tanıma, nesne fotoğrafları ve 3B model üretiminin ayrı izinler olduğunu belirtiyor.

---

## T7 — Hesabı silme (`ACCOUNT_DELETE:v1:tr`)
**TASLAK — avukat onayı gerekir.**

**Hesabını silmek istiyor musun?**
- Oturumların hemen kapanır.
- Odaların, tasarımların, nesne fotoğrafların ve 3B modellerin silinir.
- Hesabın 30 gün içinde tamamen silinir. Bu süre içinde aynı e-postayla yeniden kayıt olabilirsin, ama eski verilerin
  geri gelmez.
- fal.ai'ye gönderilmiş fotoğraflar orada en fazla 7 gün içinde silinir.
- Yedeklerdeki kopyalar [süre] içinde silinir.
- **İzin kayıtların** (hangi metni ne zaman onayladığın), adın ve e-postan olmadan, [süre] saklanır. Amacı, izinleri doğru
  aldığımızı kanıtlamaktır.
- Bu telefondaki tarama dosyaların hemen silinir. Başka telefonlardaki dosyalar, o telefonda uygulama açıldığında
  ya da en geç 14 gün içinde silinir.

Onay için şifreni gir. Düğmeler: **Hesabımı sil** · **Vazgeç**

---

## Kayıt ekranı ve mevcut kullanıcılar (G-1, L8)
- **Kayıt kutusu:** "[KVKK aydınlatma metnini](/privacy) okudum." Gösterilen sürüm kaydedilir.
- **Eski kayıtlar** için, sürümü olmayan kullanıcılara bir kez gösterilecek sayfa:
  > **Aydınlatma metnimiz yayımlandı.** Verilerinin nasıl işlendiğini [buradan](/privacy) okuyabilirsin. Bu bir onay
  > değildir; uygulamayı kullanmaya devam edebilirsin.

  Düğme: **Okudum**
