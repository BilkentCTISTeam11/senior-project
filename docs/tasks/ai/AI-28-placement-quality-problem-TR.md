# Renoda — AI yerleşim kalitesini yeniden ele alma

**Tarih:** 10 Kasım 2026  
**Belge türü:** Problem tanımı, ürün beklentileri ve yeni plan için çalışma şartları  
**Durum:** Planlamaya girdi; çözüm mimarisi veya uygulama onayı değildir.

## 1. Problem ve hedef

Renoda’nın AI tasarım asistanı, kullanıcının odasına mobilya yerleştirirken güvenilir ve yaşanabilir bir düzen üretemiyor. Kullanıcı, hem **“Rearrange my layout”** akışında hem de **sıfırdan ürün önerilip yerleştirilen** senaryoda ürünlerin anlamsız konumlara yerleştirildiğini ve mevcut sonucun çok kötü olduğunu bildiriyor.

**Hedef:** Odaya sadece ürün sığdıran değil, odanın işlevini ve ürünlerin birbirleriyle ilişkisini gözeten; gerçek insanların kullanabileceği, anlaşılabilir ve dengeli yerleşimler üreten bir sistem tasarlamak.

Bir planın geometrik olarak geçerli olması, iyi bir iç mekân yerleşimi olduğu anlamına gelmez. Kullanıcının kabul edeceği sonuç; dolaşımı, erişimi, yönlenmeyi, mobilya gruplarını ve odanın kullanım amacını birlikte karşılamalıdır.

Bu belge, sorunu “prompt’u biraz iyileştirelim” veya “modeli büyütelim” varsayımına indirgemez. Önce hatanın hangi aşamalarda oluştuğu kanıtlanmalı; ardından mevcut yaklaşımı iyileştirme veya gerekli parçaları yeniden tasarlama kararı verilmelidir.

### Kanıt sınırı

Kötü yerleşim deneyimi kullanıcı bildirimidir. Bu belge hazırlanırken yeni bir gerçek model denemesi veya belirli bir başarısız odanın yeniden üretimi yapılmadı. Aşağıdaki kötü yerleşim örnekleri **test edilecek hata sınıflarıdır**; hepsinin son sürümde gözlendiği iddia edilmez.

## 2. Etkilenen iki temel senaryo

### A. Mevcut yerleşimi yeniden düzenleme

Kullanıcı mevcut odasındaki eşyalarla daha iyi bir düzen ister.

- Mevcut ürünler ve adetleri korunur; yeniden düzenleme izni ürün silme, çoğaltma veya değiştirme izni değildir.
- Taşınmasına izin verilen eşyalar daha iyi konum ve yönlere alınabilir.
- Sabit, kilitli, yapısal veya kullanıcı tarafından korunması istenen öğeler yerinde kalır. Mevcut ürünün bu ayrımları nasıl temsil ettiği teşhis sırasında doğrulanır.
- Mevcut düzen zaten iyiyse sırf değişiklik yapmak için bozulmaz.
- İyileştirme mümkün değilse sistem bunu açıklar; kötüleşmiş bir düzeni başarılı öneri olarak sunmaz.

### B. Sıfırdan öneri ve yerleştirme

Kullanıcı boş veya kısmen dolu bir oda için ürün önerisi ister.

- Odanın kullanım amacı, gerçek ölçüleri, kapı ve pencereleri, mevcut eşyaları ve kullanıcının istekleri dikkate alınır.
- Ürünlerin kategoriye uyması tek başına yeterli değildir; ölçüleri ve birlikte oluşturdukları düzen de uygun olmalıdır.
- Yerleşemeyecek ürünleri önce seçip sonradan sessizce elemek yerine, seçim ve yerleşim arasındaki uyumsuzluk ele alınır.
- Kısmen dolu odada mevcut eşyaların hangi izinle taşınabileceği açık olmalıdır.
- Temel kullanım ihtiyacını karşılamayan eksik düzen ile dolaşımı boğan aşırı dolu düzen ayrı kalite sorunlarıdır.

**Sınır:** `PICK_ONLY` gibi yalnızca ürün seçen bir mod yerleşim moduna dönüştürülmemelidir. Arayüzdeki seçeneklerin gerçek API modlarına nasıl bağlandığı önce doğrulanmalıdır.

## 3. Beklenen yerleşim davranışı

### 3.1. Geometrik ve kullanım açısından geçerlilik

- Ürünler oda sınırları içinde ve doğru koordinat, ölçek ve yön bilgisiyle yerleştirilir.
- İstenmeyen fiziksel çakışmalar oluşmaz. Halının masa altında olması gibi bilinçli üst üste kullanım, fiziksel çakışmadan ayrılır.
- Kapılar kendi gerçek açılma yönleriyle değerlendirilir; içe ve dışa açılan kapılar aynı kabul edilmez.
- Giriş, balkon ve diğer kullanılan açıklıklara ulaşılabilir.
- Kolon, bölme, sabit eleman ve kullanılabilir zemin alanı hesaba katılır.
- Gardırop, masa, yatak ve oturma elemanları yalnızca taban alanlarıyla değil, kullanım ve erişim alanlarıyla değerlendirilir.
- Pencere, perde ve açıklık önündeki yerleşimin neyi engellediği ürünün yüksekliği ve işlevine göre değerlendirilir; her pencere önüne tek tip yasak uygulanmaz.

### 3.2. Mobilyalar arasındaki anlamlı ilişkiler

**Salon:** Oturma elemanları bir oturma grubu oluşturmalı; sehpa bu gruptan erişilebilir olmalı; TV varsa ana oturma yönü ve görüş ilişkisi anlamlı olmalı; halı, aydınlatma ve yan sehpalar ilişkili oldukları gruba hizmet etmelidir.

**Yatak odası:** Yatak ve başlık yönü, gerekli yatak erişimi, komodinlerin başucuyla ilişkisi ve dolap kullanım alanı birlikte değerlendirilmelidir.

**Yemek/çalışma alanı:** Sandalyeler ilgili masa etrafında doğru yönde olmalı; oturma ve kalkma alanları ile odanın dolaşımı korunmalıdır.

**Karma oda:** Oturma, yemek ve çalışma işlevleri birbirinden kopuk rastgele ürünler yerine anlaşılır bölgeler oluşturmalı; bölgeler arasında geçiş kalmalıdır.

Test edilecek hata örnekleri: koltuğun arkasında kalan orta sehpa, ilgili gruptan uzakta duran berjer, koltuğa hizmet etmeyen yan sehpa, ana oturma grubuna ters TV, yatağın başucundan kopuk komodin, kullanılamayan dolap, kapıya ulaşımı kesen mobilya.

### 3.3. Kullanıcı niyeti ve sonuç kalitesi

- Açıkça belirtilen ilişkiler, ürün tercihleri ve korunacak öğeler sonuçta izlenebilir olmalıdır.
- “Minimalist”, “ferah” veya “şık” gibi ifadeler, temel işlevlerin eksiltilmesi için otomatik gerekçe değildir.
- İyi bir yerleşim için daha küçük veya farklı bir ürün gerekiyorsa sistem bunu gerekçeli önerir; seçilmiş ürünü izinsiz değiştirmez.
- Sığmayan, belirsiz kalan veya karşılanamayan istekler açıkça gösterilir.
- Öneri kullanıcı incelemesinden ve onayından önce tasarımı değiştirmez.

## 4. Korunacak kararlar ve çözüm sınırları

- Gerçek katalog ürünleri, gerçek ölçüler ve mevcut oda verisi kullanılır; ürün veya fiyat uydurulmaz.
- Kullanıcı bütçe vermediyse düşük fiyat yerleşimin veya ürün seçiminin hedefi değildir. Bütçe verildiyse sınır ve karşılanamayan ihtiyaçlar görünür olmalıdır.
- Mevcut veri, katalog, abonelik/kota ve kullanıcı onayı sözleşmeleri korunur.
- Mevcut solver, kurallar ve değerlendirme araçları incelenmeden “hiçbiri yok” varsayımı yapılmaz.
- Model ve deterministik kod arasındaki iş bölümü yeniden değerlendirilebilir; mevcut yaklaşımın doğru veya yanlış olduğu baştan kabul edilmez.
- Daha pahalı model, yeni sağlayıcı veya yeni altyapı gerekiyorsa maliyet/latans etkisi ve alternatifleri plan aşamasında açıklanır.
- Bu çalışma için kendiliğinden canlı API harcaması, üretim verisi değişikliği, deploy veya kapsamlı yeniden yazım başlatılmaz.

## 5. Önce yapılacak teşhis

### 5.1. Başarısız örnekleri sabitle

İki akıştan da somut örnekler topla. Her örnekte oda geometrisi ve açıklıkları, ürün ölçüleri, başlangıç yerleşimi, kullanıcı isteği, aktif mod/izinler, üretilen sonuç ve kullanıcı açısından neyin yanlış olduğu bulunmalı. Ekran görüntüsü ve sahne verisi aynı örneğe ait olmalı; kişisel veriler ayıklanmalıdır.

### 5.2. Uçtan uca tek bir hatayı takip et

Arayüz isteği → oda/mevcut ürün özeti → ihtiyaç ve ürün seçimi → modelin ilişkileri → ilişki dönüştürme/varsayımlar → yerleşim adayları → kısıtlar ve puanlama → seçilen sonuç → arayüz önizlemesi → uygulanan sahne.

Her aşamada şunları ayır:

- Bilgi doğru geliyor mu, kayboluyor mu, yanlış yorumlanıyor mu?
- Ürün ölçüsü, kategori, merkez/orijin veya modelin ön yönü hatalı mı?
- Model doğru ilişkiyi üretse bile sonraki aşama bunu bozuyor mu?
- İyi bir yerleşim hiç üretilmiyor mu, yoksa üretilip yanlış puanlama nedeniyle eleniyor mu?
- Sonuç verisi doğruyken önizleme veya uygulama aşaması mı yanlış gösteriyor?

Bunlar **araştırma sorularıdır**; henüz doğrulanmış kök nedenler değildir.

### 5.3. Kod için başlangıç noktaları

Referans checkout: `/Users/utkukaya/renoda/senior-project-ai-chat`. Claude, çalışacağı branch ve worktree’yi yeniden doğrulamalıdır.

- Arayüz ve istek: `apps/web/src/editor/sheets/AiForm.tsx`, `apps/web/src/editor/ai/ai.store.ts`.
- Mod/izin kontrolü: `apps/api/src/ai/propose/propose.service.ts`, `propose.types.ts`.
- Orkestrasyon ve seçim/yerleşim aktarımı: `apps/api/src/ai/propose/pipeline.ts`, `apps/api/src/ai/propose/stages/relations.ts`, `apps/api/src/ai/candidate-query.service.ts`, `apps/api/src/ai/candidate-fit.ts`.
- Yerleşim: `packages/scene-engine/src/layout/solve.ts`, `groups.ts`, `effective.ts`, `scoring.ts`, `coffeeFront.ts`; geometri ve doğrulama kodları da izlenmelidir.
- Mevcut ölçüm ve tekrar oynatma: `apps/api/test/live/eval/layout-replay.ts`, `seating-diagnose.ts`, `judge.ts` ve mevcut fixture’lar.

Bu liste çözümü bu dosyalarla sınırlamaz; mevcut kodda doğrulanmış başlangıç noktalarını verir.

## 6. Kabul kriterleri ve değerlendirme

**Önce baseline, sonra değişiklik.** Aynı sahne, ürünler ve değerlendirme koşullarıyla karşılaştırma yapılmalıdır. Sadece toplam ortalama değil; örnek, oda türü ve iki ana akış bazında sonuçlar gösterilmelidir.

Başlangıç değerlendirme seti için **öneri:** Her ana akışta en az 10 farklı sahne. Dar/geniş salon, yatak odası, karma işlevli oda, kısmen dolu oda, düzensiz geometri, balkon geçişi, içe/dışa kapı ve sığmayan ürün durumları kapsansın. Bu sayı test tasarımı önerisidir; hazır veri seti bulunduğu anlamına gelmez.

### Zorunlu geçiş koşulları

1. Kabul edilmiş bir sonuçta yeni, izin verilmeyen sınır ihlali, fiziksel çakışma, kapı/geçiş engeli veya sabit öğe hareketi olmamalı. Girdide zaten bulunan sorunlar ayrı raporlanmalı.
2. Yeniden düzenlemede ürün kimlikleri ve adetleri korunmalı; kaldırma/değiştirme ayrıca onaylanmadıkça yapılmamalı.
3. Kritik kullanıcı isteği karşılanmıyorsa sonuç bunu belirtmeli; sessiz başarı sayılmamalı.
4. Yerleşemeyen öğeler ve nedenleri görünür olmalı. Daha az ürün yerleştirerek skor yükseltme, tek başına iyileştirme kabul edilmemeli.
5. Önizleme ile uygulanan sahnenin konum/yön sonuçları aynı olmalı.
6. Değiştirilmeyecek iyi örneklerde gerileme kontrolü yapılmalı.

### Kalite ölçütleri

Geçerli yerleşen ürün oranı, erişim/dolaşım, grup bütünlüğü, sehpa erişimi, oturma–TV ilişkisi, yatak–komodin ilişkisi, kullanım alanları, açık isteğe uyum ve gereksiz hareket birlikte ölçülmelidir. İnsan incelemesi, üstten görünüm ve gerekiyorsa 3D görünümle yapılmalıdır; yalnızca modelin kendi değerlendirmesi yeterli değildir.

**Sayısal eşikler:** Claude mevcut kodun eşiklerini çıkarmalı, hangi değerlerin sert güvenlik koşulu hangilerinin konfor tercihi olduğunu açıklamalı ve önerilen eşikleri baseline üzerinden gerekçelendirmelidir. Bu belge evrensel bir iç mimarlık veya mevzuat ölçüsü dayatmaz.

**Yayın kararı:** Kullanıcı/iç mimarlık incelemesi için “doğrudan kullanılabilir / küçük düzeltme gerekir / kullanılamaz” ayrımı önerilir. Hedef başarı oranı ve izin verilen maliyet/latans artışı, baseline görüldükten sonra uygulama öncesinde açıkça kararlaştırılmalıdır.

## 7. Claude’dan beklenen çıktı

İlk aşamada kod değil, şu çıktılar hazırlanmalı:

1. İki akışın gerçek uçtan uca haritası ve mevcut korumalar.
2. Sabitlenmiş başarısız örnekler ve baseline; henüz elde edilemeyen kanıtların listesi.
3. Kanıtlı kök nedenler ile hipotezlerin ayrımı; önem ve etki sırası.
4. Mevcut yaklaşımı düzeltme, daha kapsamlı revizyon ve gerekiyorsa yeniden tasarım seçenekleri. Her seçenek için beklenen fayda, risk, maliyet, süre ve gerileme riski.
5. Önerilen yaklaşımın gerekçesi; modelin ve kodun sorumlulukları.
6. Küçük, sıralı ve ayrı doğrulanabilir uygulama aşamaları; her aşama için kabul testi, durma koşulu ve geri dönüş yöntemi.
7. En önce yapılacak, ölçülebilir ilk çalışma ve bizden gerçekten gereken kararlar/veriler.

**Kaçınılacak yaklaşım:** Başarısız sahneleri incelemeden prompt’a daha fazla iç mimarlık kuralı eklemek; tek güzel örneği genel başarı saymak; eski yamaların üzerine gerekçesiz yeni yamalar yığmak; bütün sistemi peşinen yeniden yazmaya karar vermek.

## 8. Claude’a başlangıç istemi

> Renoda’nın AI yerleşim kalitesini yeniden planlamak istiyoruz. Hem “Rearrange my layout” hem de sıfırdan ürün önerip odaya yerleştirme akışları kullanıcı açısından çok kötü sonuç veriyor. Ürünlerin yalnızca odaya sığması yetmiyor; yaşanabilir, işlevsel ve bir iç mimarın savunabileceği bir düzen gerekiyor.
>
> Bu problem spec’ini oku. Önce mevcut kodu ve gerçek başarısız örnekleri incele; sorunu ürün seçimi, model ilişkileri, solver, puanlama, geometri ve arayüz aktarımı boyunca takip et. Mevcut kuralların olmadığını varsayma. Kanıtlı kök nedenlerle hipotezleri ayır ve değişiklik öncesi ölçülebilir baseline oluştur.
>
> Ardından çözüm seçeneklerini karşılaştırıp aşamalı bir plan öner. Plan hem mevcut ürünleri yeniden düzenlemeyi hem de yeni ürünlerle tasarım oluşturmayı kapsasın. Kullanıcı izinleri, ürün/adet korunumu, açıklıklara erişim ve başarısızlıkların açık gösterimi zorunlu olsun. Henüz kod değiştirme, ücretli model denemesi veya deploy başlatma. İlk çıktın teşhis, değerlendirme tasarımı ve gerekçeli uygulama planı olsun.
