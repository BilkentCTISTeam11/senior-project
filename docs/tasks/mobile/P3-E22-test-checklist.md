# E22 — Kullanıcı geri bildirimleri ve tekrar test listesi

Kayıt: 2026-11-11, incelenen başlangıç `9837b217`. E22 kullanıcı testi tamamlandı; aşağıdaki sorunlar bu testte bildirildi.
Bu dosya düzeltmelerin veya tekrar testin geçtiği anlamına gelmez. Eski Claude test artefaktına erişim doğrulanmadı; bu dosya
yerel kalıcı kayıt olarak tutulur. Canlı uygulama/API erişimi ve cihaz kontrolü ayrı ayrı kanıtlanmalıdır.

| # | Bildirim / beklenen sonuç | İş ve tekrar test | Durum |
|---|---|---|---|
| 1 | Dış görünümde üzerine gelinen katın adı ve vurgusu anlaşılır olsun. | E22a: duvar/çatı üstünde aynı kat vurgusu; klavye odağı; mobil dokunma. | Bildirildi; tekrar test bekliyor. |
| 2 | Tüm iç duvar/gövde kesitleri kısa ve tutarlı olsun; uydurulan 2,10 m duvar açıklığı kalksın. | E22b + E22c1; yeni gerçek yüksek açıklık verisi E22g. Duvar kesiti ile açıklık kanıtını ayrı kontrol et. | Bildirildi; tekrar test bekliyor. |
| 3 | Üst katta yüksek alt-hol duvarı/merdivene giren kolon sorunu; gerçek model çakışmaları kayıtta engellensin. | E22b kesit, E22d gerçek katı geometri. Yuvarlak gövdenin taranmış kolon mu merdivenin kendi desteği mi olduğu belirlenmeli. | Bildirildi; kaynak/çakışma doğrulaması bekliyor. |
| 4 | Klasik 3B de kısa duvar kullansın. | E22b; tek kat, tüm katlar, merdiven önizlemesi ve 360° dönüş. | Bildirildi; tekrar test bekliyor. |
| 5 | Alana sığdır hol duvarına oturtsun; genişliği elle daraltma zorunluluğu yaratmasın. | E22e1 poz; E22e2 tarama önerisinde zoraki daraltmayı kaldır. Aynı ölçülerle önce/sonra; imkânsızsa dürüst açıklama. | Bildirildi; tekrar test bekliyor. |
| 6 | Koridor/komşu odanın taranmış açıklıkları hol duvarına doğru yansısın. | E22c2; yüz yüze duvar, tam XZ/Y aralığı; pencereyi geçit sanma. Kaybedilmiş yükseklik için E22g. | Bildirildi; veri kanıtı ve tekrar test bekliyor. |
| 7 | Oda/kat görünümünde dolaşılamayan alt katlar görünmesin; yüksek hol/merdiven bağlamı doğru kalsın. | E22b; sadece seçili katın tabanları; yüksek eleman kesiti ve gelen merdiven ayrı, seçilemeyen bağlam. | Bildirildi; tekrar test bekliyor. |
| 8 | Duvar gizlenince/kısalınca duvar korkuluğu havada kalmasın. | E22b2; bağlı duvar yüksekliği ile aynı görünürlük; serbest korkuluklar ayrı. | Bildirildi; tekrar test bekliyor. |
| 9 | Kat değiştirme ve geri geçişte patlama/sıçrama olmasın. | E22b3; dış↔kat, kat↔kat, oda↔kat, hızlı kesilen geçiş ve azaltılmış hareket. | Bildirildi; kare bazlı ve görsel test bekliyor. |
| 10 | Plandaki döşeme boşluğu ile alttaki kesik merdiven izdüşümü anlaşılsın. | E22c3; görünür açıklama/legend. Boşluk modelden türetilir; taranmış duvar açıklığı diye sunulmaz. | Bildirildi; tekrar test bekliyor. |
| 11 | Yerleşim düzenlemesinden sonra katlar arasında boşluk oluşuyor. | E22f; önce/sonra/kayıt/yenileme sayısal yükseklikler ve kabuk geometrisiyle kök neden bulunsun. | Bildirildi; yeniden üretim ve neden bekliyor. |
| 12 | Oda görünümünde ortadaki oda adı/m² kutusu kalksın; tasarım alanını kapatmasın. | E22b: oda aşamasında orta etiket yok; breadcrumb/kart kimliği korur; kat aşamasındaki etiketler kalır. | Son kullanıcı eklemesi; tekrar test bekliyor. |

Test sonucu girerken her satıra commit, test komutu ve gerçek çıktısı, sentetik tarayıcı kanıtı ve varsa cihaz/ev kontrolünü
ayrı yazın. Sentetik fixture testi gerçek ev taramasının doğruluğunu veya cihaz kontrolünü kanıtlamaz. Bu oturumda yerel servis
ulaşılabilirliği doğrulanmadığı sürece önceki port/çalışıyor bilgilerini kanıt olarak kullanmayın.

Ölçüm sınırı: RoomPlan kutuları tek başına ölçülmüş basamak sayısı/dönüş konumu/tüm açıklıklar garantisi vermez. E22c mevcut
kanıtı doğru aktarır; E22g yeni girişin mevcut yüksekliğini korur. LV-6 merdiven ölçümü, LV-7 kat kotu ve M9 açıklık tespiti
bağımlılıkları ayrı kalır. Eski kayıtta sıfırlanmış açıklık tabanı ham veri veya yeniden tarama olmadan geri çıkarılamaz.

İş sırası: E22a/E22e bağımsız; E22b tek renderer sahibi; E22c küçük kaldırma sonra kanıt aktarımı/plan açıklaması; E22g tam
dikey açıklık yolu; E22d bağımsız mimari/API incelemesinden sonra katı çakışma ve atomik kayıt; E22f kanıtlanan kök nedene göre.
Hiçbir satır otomatik geçti sayılmaz; son cihaz testi ayrıca planlanır.
