# Renoda AI · Odayı kullanacak kişiden başlayan tasarım

**Ürün ve uygulama planı · 18 Aralık 2026**  
[Görsel planı aç](index.html) · [Arayüzü dene](studio.html) · [Masa ve 4 sandalye](studio.html#dining) · [Teknik analiz](01-architecture.md) · [UI tasarım şartnamesi](02-experience.md) · [Kabul planı](03-acceptance.md) · [36 test senaryosu](04-cases.csv)

**Mevcut motoru koruyalım.** İlk geliştirme hedefi, kullanıcının istediği düzenin gerçekten kullanılabildiğini ve gördüğü haliyle kaydedileceğini kanıtlamak olsun. Ardından aynı oda için farklı yaşam biçimlerine uygun düzenler üretelim. Bugünkü sürümü güvenilir bir otomatik iç mimar olarak sunmak için henüz yeterli kanıt yok.

[**Arayüz taslağını dene**](studio.html). “Mevcut” ile “Öneri” arasında geç, “Ayrıntı”yı aç, uygula ve geri al. Üstteki **Akışı dene** menüsünde “Masa ve 4 sandalye”, “Kısmi sonuç”, “Pencere erişimi” ve “Bütçeli oda tasarımı” dahil sekiz örnek var. Taslak çevrimdışı çalışır. Gerçek odana yazmaz, satın alma başlatmaz, kredi harcamaz.

![Ölçünün, değişikliğin, kalan sorunların ve tek bir uygulama kararının aynı ekranda göründüğü Renoda taslağı](evidence/concept-desktop.png)

## 1 · Neden hâlâ kötü sonuç görebiliyorsun?

**Sandalye sayısı doğru olduğu halde masayı kullanamayabilirsin.** Senin örneğini “Masayı camın hizasına getir ve etrafına 4 tane sandalye koy. Kanepe sabit kalsın.” şeklinde daraltıp gerçek yerleşim motorunda denedim. Dil modelinin verebileceği ilişki tariflerini ben hazırladım. Sonuçları üreten Renoda’nın mevcut koduydu.

| Aynı isteğin denemesi | Ölçülen sonuç | Ürün kararı |
|---|---|---|
| 5 × 6,5 m odada pencereyle merkez hizası | Yanal sapma 170 cm’den sıfıra indi. İki tarafta ikişer sandalye var. Kanepeye en yakın sandalye 1,38 m uzakta. | Masanın duvara dayanmasını kendiliğinden şart koşma. Hem hizayı hem de masanın diğer yöndeki hareketini göster. |
| Aynı odaya ek duvar şartı koyunca | Masa 40 cm kaçtı. Deneysel aramada dördüncü sandalye masadan 2,11 m uzakta kaldı. Yanıt kısmi olarak işaretlendi. | “Dört sandalye eklendi” diye bitirme. Hangisinin kullanılamadığını göster. Kullanıcının gerçekten koyduğu bir şart ancak izinle değişebilir. |
| 4 × 4,8 m dar oda | İstek karşılandı görünürken iki sandalye için 55 cm çekme payı kaldı. Renoda’nın alt sınırı 60 cm. Deneysel arama masayı çeyrek tur döndürünce bu sorun kalktı. Bölgeler arası mesafe 53,2 cm’den 78,2 cm’ye çıktı. | Aynı hizayı koruyan farklı yönleri karşılaştır. 90 cm’lik konfor hedefine hâlâ 11,8 cm kaldığını bildir. Bu değerler Renoda’nın iç ölçütleri. |

[Bu örneğin planını aç](evidence/concept-dining.png) · [Deney kayıtları](evidence/dining-checks.json). Burada “salonla uyumlu” talebinin görsel tarafı ayrıca sınanmalı. Test ürünleri, gerçek malzeme uyumunu kanıtlamıyor. Bu deney canlı modelin hangi yorumu ne sıklıkta yaptığını da ölçmüyor.

**İyi bir seçenek bazen mevcut, fakat kullanıcıya ulaşmıyor.** Arşivdeki üç farklı Japandi salonunda koltuk ile sehpa arası 79,3 cm, 70 cm ve 7,6 cm idi. Her birinde yalnızca ilgili oturma elemanını 30 cm kaydıran bir deneme, geçiş güvenliği ve iki işlev kontrolünden geçti. Son örnekte aralık 37,6 cm oldu ve diğer 10 nesne aynı kaldı. Sehpayı diğer yöne kaydırmak ise pencere yolunu kapattı. İyi seçeneği adaylar arasına koyduğumda mevcut seçici üçünde de uygun bir seçeneği buldu.

Bu, **önce hangi hareketlerin denendiğini ve hangi iyi adayın nerede kaybolduğunu** düzeltmek için güçlü bir gerekçe. Her odaya 30 cm kuralı eklemek yanlış olur. Bu ölçümden odanın tamamının güzel olduğu sonucu çıkmaz. Son odada berjer yönü ve bazı rotalar hâlâ incelenmeli. [Ölçümler ve sınırlar](01-architecture.md)

**Şu anda tasarım kararı birkaç noktada kopuyor.**

- **İstek ve fiyat.** Kontrollü sohbet örneğinde 90.000 TL sınırı kartta vardı, tasarım isteğine sayısal üst sınır olarak iletilmedi. Gerçek bir para aşımı gözlemlemedim. Yeni alınacakların bedeli ile toplam oda değeri ayrı tutulmalı.
- **Varsayılan ürünler.** Denediğim tamamlama yardımcısı “TV ünitesi, perde, boya, parke ekleme” bilgisini ayrı bir yasak olarak alamadığı için bunları isteğe bağlı listeye geri koyabildi. Bu bir bileşen deneyi. Tam sohbetin her defasında böyle davranacağı anlamına gelmiyor.
- **Görsel kalite.** Mevcut görsel ölçüm testi, işaretlenmiş 31 kusurun genel ayarda 6’sını, tercih verildiğinde 9’unu yakaladı. Tercihli ayarda üç yanlış alarm da var. Bu oranlar oda güzelliğini puanlamıyor. Görsel kalite hakkında otomatik hükmün kapsamını gösteriyor.
- **Karar ekranı.** Beş ekran boyutunda, denediğim uzun yanıtın işlem düğmesi ilk görünümün aşağısında kaldı. İncelemeye girince “Uygula” görünürken eklediğim önemli kalite uyarısı görünmedi. Telefonda panel ekranın yaklaşık %86’sını kapladı. [Mevcut ekran](evidence/390x844-review.png) · [Yeni düzen](evidence/concept-phone.png)

**Önceki puanlamalar neden yetmedi?** Puanlanan bir oda belirli bir envanter ve istekle üretildi. Aynı amaca giden tekil taşıma, ürün ekleme, toplu düzenleme ve yeni oda tasarımı farklı yollardan geçebiliyor. Önceki bir tercihin her ürün setinde ve her akışta korunduğunu ayrıca sınamamız gerekiyor. Örneğin “2+2” adlı eski kontrol, dört kenara birer sandalye konunca da geçiyor. Bunu doğrudan ölçtüm.

## 2 · Asistan nasıl düşünsün?

Tek bir konuşma ve karar akışı öneriyorum. Dil modeli isteği ve belirsizliği yorumlasın. Ölçü, fiyat, hareket yetkisi, fiziksel uygunluk ve kayıt kararlarını mevcut kod doğrulasın. Her aday için yeniden modele gitmeye gerek yok.

1. **Amacı anla.** Kullanıcı fikir mi istiyor, tek eşya mı taşınacak, mevcut oda mı düzenlenecek, yeni ürünlere izin var mı? “Ferah olsun” isteği mobilya silme yetkisi vermez. Açık kısıtları, seçili nesneleri, fiyat kapsamını ve reddedilenleri koru. Yalnızca sonucu önemli ölçüde değiştiren belirsizliği sor.
2. **Odayı kullanım halinde ölç.** Kapıdan gir, servis noktasından masaya yürü, sandalyeyi çek, gardırobun önünde dur, koltuğa otur ve görüşü kontrol et. Yemek ve oturma aynı anda kullanılırken kesişen yolları ölç. Pencerenin önünde yer olması koluna erişildiğini kanıtlamaz.
3. **Önce düzeni, sonra ürün takımını düşün.** Ana parçaların nereye sığacağını ve hangi alanın boş kalacağını belirle. Örneğin misafir ağırlanan bir salonda birbirine dönük oturma ile TV odaklı düzeni, kullanıcının amacına göre karşılaştır. Kullanıcı TV istemediyse sırf ürün listesi dolsun diye TV duvarı üretme.
4. **Görsel bütünlük kur.** Büyük parçaların hacmini, odak noktasını, boşlukları, renk ve malzeme tekrarını, kontrastı, aydınlatma katmanlarını ve mevcut yüzeyleri birlikte incele. Gerçek ölçüsü ve fiyatı bilinen uyumlu bir takım bul. Etiket tek başına uyum garantisi vermesin. Gün ışığı, kumaş veya renk bilinmiyorsa bunu söyle.
5. **Zayıf ilişkiyi düzelt.** En çok sorun yaratan ilişki için izinli iki ucu, yönü ve grubun tamamını aynı işlem bütçesi içinde dene. İyi başlangıcı da aday tut. Kötü bir öneriyi sırf farklı göründüğü için sunma. Bir güçlü öneri yeterli olabilir.
6. **Son halini doğrula ve açıkla.** Kullanıcının seçtiği ürünleri, alt öğeleri, yüzeyleri, güncel fiyatı, kilitleri ve son yerleşimi yeniden ölç. Ne iyileşti, ne aynı kaldı, hangi sorun sürüyor? Önemli eksik varsa onu onaydan önce belirt. Elde iyi bir öneri yoksa mevcut düzeni koru.

**Örneğin** “Dört kişilik misafir ağırlıyorum, ferah bir oda istiyorum, kitaplık kalsın” dendiğinde, sonucu değiştirecekse “Daha çok yemek masasında mı, oturma bölümünde mi vakit geçiriyorsunuz?” diye sorsun. Sohbet ağırlıklı yanıtta bir seçenek oda ortasını açık tutabilir, diğeri insanları birbirine yaklaştırabilir. İkisi de dört kişiyi oturtabilmeli ve kitaplığa ulaşılabilmeli. Bu koşulları sağlayamayan seçeneği fazla eşya ekleyerek iyi göstermeye çalışmasın.

## 3 · Arayüz kararı

**Oda görünür, sohbet yerinde, karar tek yerde.** Masaüstünde daraltılabilir sağ panel, telefonda normalde ekranın yaklaşık yarısını kullanan bir alt panel. İnceleme aynı mesajın altında açılır. Teknik bir teklif sekmesine otomatik geçilmez. Mevcut ve önerilen düzen aynı açıdan görünür. Kullanıcı farkı planda ve santimetre olarak görebilir.

| İstek | Deneyim |
|---|---|
| “Kanepeyi 30 cm geri çek.” | Tek açık onay, aynı kartta ilerleme, kapsam değişmediyse doğrudan uygulama ve geri alma. |
| “Masayı hizala, dört sandalye ekle.” | Birlikte önizleme, korunan eşya, ürün ×4 ve toplam bedel. Onaylanan tam sonucu tek işlemle kaydet. |
| “Salonu daha ferah yap.” | Yetki belirsizse “Mevcutlarla mı çalışayım, yeni ürün de önereyim mi?” Soruyla ilgisiz stil anketi yok. |
| “Salon tasarla, 90 bin lirayı aşma.” | Limitin kapsamını netleştir. Yeni harcama, oda değeri ve AI kredisi ayrı gösterilsin. |
| “Bunu istemedim.” | Eşyalar değişmesin. Sohbet, taslak ve bağlam korunsun. Yeni deneme reddedilen öneriye dayanmasın. |

Tam sonuç önceden onaylanan eylemle aynıysa ikinci onay gerekmez. Fiyat, kapsam veya yapılabilecek iş değişirse kullanıcının yeni kararı gerekir. Güvenli olmayan sonuçta uygulama sunulmaz. Katalog, bağımsız sohbet sayfası, oda oluşturma, görsel yükleme ve mobil geçişler [arayüz şartnamesinde](02-experience.md) ayrı ayrı tanımlı.

## 4 · Hangi sırayla geliştirelim?

Aşağıdaki sıra öneridir. Aşamayı ancak sağdaki koşul sağlanınca kapatalım. Her değişikliği ayrı ölçüp geri alabilecek şekilde ilerleyelim.

| Sıra | Sorumluluk ve teslim | Bir sonraki aşamaya geçiş |
|---|---|---|
| 0 · Hataları sabitle | Test + ürün. Bugünkü dar oda, 4 sandalye, yasaklı ekleme, eski sahne, bütçe ve gizli uyarı örneklerini değişmeyen girdilerle yakala. | Eski davranış aynı koşulda tekrarlanabiliyor. Sonuçlar ayrı ayrı ölçülüyor. |
| 1 · İstek ve onay | API + editör. Kapsamı, yasağı, bütçeyi ve sürümü baştan sona taşı. Son değişikliği sunucuda doğrula. Aynı kartta tek karar ve görünür uyarı sun. | Yetkisiz hareket, hatalı ücret, kaybolan zorunlu ürün, yanlış başarı ve yinelenen kayıt sıfır. |
| 2 · İşlevsel yerleşim | Motor + API. Adayları kalan soruna göre çeşitlendir. Önce hizalama, çekilme, servis, görüş ve hareket iznini ölç. Yerleşim sonrası eklemeleri tekrar doğrula. | Canlı yardım almadan bilinen iyi seçenekleri motor kendisi buluyor. İyi odalar bozulmuyor. |
| 3 · Oda tasarımı | Ürün + katalog + motor. Kullanım senaryolarını ve katalog takımlarını birlikte karşılaştır. Gerçek 3B modellerde ölçek ve malzeme kanıtı göster. | Yeni odalarda kullanılabilirlik ve kör görsel tercih birlikte iyileşiyor. “İkisi de kötü” sonuçları gizlenmiyor. |
| 4 · Genel deneyim | Tasarım + web + mobil. Sohbet, katalog ve editörü aynı etkileşim kurallarına geçir. Sonuç ve geri alma durumlarını birleştir. | Telefon, Safari, masaüstü, kesilen bağlantı ve yeniden açılan odada aynı onaylı sonuç korunuyor. |

Arayüzün karar ve uyarı düzeltmesi 1. aşamada başlar. Panel tasarımı bu sırada motoru beklemeden prototipte sınanabilir. Son aşama tüm giriş noktalarını birleştirir. Verimlilik için mevcut hedefli taşıma yolu korunmalı. Ölçülen bir kayıtta 26,64 saniyelik önerinin yaklaşık 0,53 saniyesi aday kararıydı. Beklemenin asıl kaynağını bulmak için kalan süreyi adımlara ayırmadan arama bütçesini büyütmeyelim.

## 5 · Sen denemeden önce

İlk iş [kabul listesindeki](04-cases.csv) R04, R06, R17–R21 ve R35’i tekrarlanabilir ürün testlerine çevirmek ve bugünkü sonuçlarını kaydetmek. Başarıyla çalışan örnekler de korunacak. Yeni sürüm her örnekte eski sürümle aynı girdi ve bütçede yarışsın. İstenen görev, güvenlik, gerçek kullanılabilirlik ve kullanıcının gördüğü sonuç ayrı ölçülsün. Başarısız ama güvenli bir deneme çözülmüş sayılmasın.

Ayrıca geliştirme sırasında görülmemiş 30 farklı oda ayıralım. Önce planı, sonra aynı kameradan gerçek ürünlerle 3B görüntüyü bağımsız karşılaştıralım. Senin önüne tekrar tekrar tüm odaları getirmek yerine yalnızca anlaşmazlıkları ve rastgele seçilmiş birkaç kontrolü getirelim. Bu incelemede insan oyu veya iç mimar onayı üretilmedi.

**Bugünkü durum.** 633 odaklı test geçti. Dört ek ölçüm ve politika dosyasındaki 50 kontrol, eksik geçici çıktı dizini sağlanıp ilgili dosya yeniden çalıştırıldıktan sonra geçti. Ayrı sunum listesinde 68 kontrolün 64’ü geçti, ikisi başarısız ve ikisi bilinen sorun. İki kırmızı testten biri, ön boşluk artık yeterli olduğu halde eski testin burada hata beklemesinden kaynaklanıyor. Kanepeyi taşıma testinde ise hareket gerçekten 0 cm. [Sonuçlar ve teslim koşulları](03-acceptance.md)

Bu plan `feat/ai-room-design` dalında `11fc244d7` ve yereldeki RD-04 çalışması üzerinden hazırlandı. 4.937 JavaScript/TypeScript ve 179 Python dosyası araçlarla tarandı. Kritik akışlar ayrıca elle incelendi ve örneklerle sınandı. Depodaki her satırın tek tek okunduğu anlamına gelmiyor. Uygulama kodu, üretim ayarları ve kayıtlı odalar değiştirilmedi. Tarayıcı incelemesinde kontrollü yanıtlar kullanıldı. Gerçek oturumla kayıt, canlı model başarısı ve görsel üstünlük henüz doğrulanmış değil.
