# Ürün etiketleme yöntemi — M04–M06 deneyimi

- Tarih: 2026-11-01
- Hazırlayan: Codex, Ulaş'ın kare bazlı geri bildirimleriyle
- Amaç: Sonraki videolarda aynı kararları tutarlı biçimde uygulamak ve yöntemi başka bir etiketleyiciye devretmek.

Bu belge, M04–M06 sırasında uygulanan yöntemi ve düzeltilen hataları açıklar. M04 ve M05 Ulaş tarafından onaylandı. M06'nın 60 karesi incelenip inceleme aracında tamamlandı olarak kaydedildi; bu teknik durum, ayrıca kullanıcı onayı verildiği anlamına gelmez.

## 1. Hedef ve karar önceliği

Model **YOLOX-S**. Hedef, RoomPlan ile tarama sırasında görülen ev ürünlerini tanımak; bu tanımayı LiDAR/oda geometrisiyle birleştirerek ürünlerin sahnede anlamlandırılmasına ve kutularla temsil edilmesine yardımcı olmak. 2D etiketler tek başına bir ürünün gerçek 3D ölçüsünü veya kotunu vermez.

Karar sırası:

1. Ulaş'ın bu çalışma için verdiği güncel talimat ve somut nesne açıklaması.
2. Bu konuşmada netleştirilen etiketleme kararları.
3. Çalışan inceleme aracının gerçek sınıf listesi ve veri sözleşmesi.
4. Genel etiketleme rehberi ve öğretmen model önerileri.

Kaynak rehber: [labeller handoff](M8-18c-labeller-handoff.md). Rehberin eski "arka nesne yaklaşık kare yüksekliğinin onda biri olmalı" ölçütünü bu çalışmada katı eleme eşiği olarak uygulamadım: **küçük veya uzakta olsa da sınıfı ve kutusu güvenilir biçimde seçilen ürün pozitiftir.**

## 2. Bir nesne için karar ağacı

| Soru | Uygulama |
|---|---|
| Gerçek, fiziksel bir hedef sınıf nesnesi mi? | Sınıfını ve görünür sınırlarını belirle. |
| Sınıfını bu karede, yakınlaştırınca güvenle söyleyebiliyor muyum? | Pozitif etiketle; uygun nesne kimliğini bağla. |
| Kesilmiş, kısmen örtülmüş, küçük veya ışığı kapalı mı? | Bunlar tek başına ignore nedeni değildir. Tanınabiliyorsa pozitif kalır. |
| Nesne var ama sınıfı/sınırı ayırt edilemiyor mu? | Dar bir ignore kutusu veya ignore bölgesi kullan. |
| Birbirine giren küçük nesnelerin sayısını ayıramıyor muyum? | Sayı uydurma; belirsiz kümeyi dar bir ignore bölgesiyle ayır. |
| Öğretmen önerisi gölge, kaplama, resim veya boş zemin üzerinde mi? | Yanlış öneriyi sil; gerçek ürün olarak öğretme. |
| Aynadaki yansıma, masa yüzeyindeki yansıma veya duvardaki gölge mi? | İkinci fiziksel ürün oluşturma. Varsa yanlış önerileri temizle; gerektiğinde yalnız yansıma ayrıntısını ignore al. |

**İsmini verebiliyorsan neden ignore ettiğini açıklayabilmelisin.** Bununla birlikte, komşu karede kimliğini bilmek bu karede görünmeyen bir nesneyi etiketleme izni vermez. Görünen parça bu karede hâlâ sınıflandırılabilir olmalıdır.

## 3. Kareyi nasıl tarıyorum?

Her kareyi sırayla açıyorum. Öğretmen kutularını incelemekle yetinmeyip görüntünün tamamını ayrıca tarıyorum:

1. **Tavan:** gömme spotlar, sıva üstü spotlar, ray başlıkları, avize/sarkıtlar, kameralar ve sınıfı belirsiz cihazlar.
2. **Ana ürünler:** sofa, berjer, sandalye, masa, yatak, dolap, TV ünitesi ve paravanlar.
3. **Ürünlerin üstü ve içi:** gevşek yastıklar, vazolar, kaseler, şamdanlar, heykelcikler ve raf dekorları.
4. **Arka plan:** paravan arkasındaki ürünler, kapı açıklıkları, komşu showroom bölümleri ve uzaktaki aydınlatmalar.
5. **Alt kenarlar:** halı, ayaklar, saksı gövdesi, gerçek duvar süpürgeliği ve kırpılmış ürün parçaları.
6. **Yanıltıcı ayrıntılar:** fiyat kartları, kumaş kartelaları, aynalar, gölgeler, resim içindeki nesneler ve parlak yüzey yansımaları.

Aynı sahneye ait karelerde aynı bölgeleri karşılaştırıyorum. Bir karedeki dolap veya lamba sonraki karede benzer açıklıkta görünüyorsa, sınıf ve pozitif/ignore kararının değişmesi için somut gerekçe arıyorum.

### Yakınlaştırma

- Karmaşık bölgeleri ayrı kırpımlar halinde inceliyorum: örneğin yalnız tavan, yalnız arka sofa/yastıklar veya yalnız dolap üstü.
- M06'da seçili bölgeler için **2× kırpımlar** kullandım. Büyütme ayrıntıyı görmeyi kolaylaştırır; kaynak görüntüde bulunmayan ayrıntıyı üretmez.
- Kırpımı tam kareyle karşılaştırıyorum; kutu koordinatları kaynak karenin koordinatlarıdır.
- Sonraki kare nesnenin gerçekte ne olduğunu gösterirse önceki kareleri geri açıp yanlış kararları düzeltiyorum.

## 4. Sınıfa göre uyguladığım kurallar

### Aydınlatma

| Sınıf | Kutulanan fiziksel nesne |
|---|---|
| `spotlight` | Tavana gömülü spotun görünen halka/cam kısmı. |
| `surface_spotlight` | Tavandan çıkan, raya bağlı olmayan tek spot gövdesi. |
| `track_light` | Raya bağlı **her ayrı başlık**. Rayın tamamını bir lamba kutusu yapmıyorum. |
| `chandelier` | Ortak taban/gövdeye bağlı tek avize bütünü. |
| `pendant_light` | Fiziksel olarak ayrı bir sarkıt aydınlatma. |
| `security_camera` | Tanınabilir güvenlik kamerası; sırf beyaz bir tavan cihazı diye spot demiyorum. |

- Yanmayan bir ray başlığı da `track_light` olur.
- Paravan arkasında olmak etiketi engellemez. Fiziksel gövde ve sınır seçilebiliyorsa etiketlerim.
- Aynı başlığa önerilen spotlight, surface spotlight ve track light kutularını üç ürün olarak kabul etmem; tek doğru kutuya indirgerim.
- M06'nın ortak tabanlı beş camlı avizesini bir `chandelier` olarak etiketledim; her camına ayrıca pendant etiketi vermedim.
- Çok uzaktaki başlıkların ayrı gövdelerini/sayısını seçemiyorsam o kümeyi ignore alırım. Kapalı olması ile belirsiz olması farklı gerekçelerdir.
- Sınıfı seçilemeyen tavan diski için kamera/spot/dedektör tahmini yapmam; yerel belirsizlik olarak kaydederim veya sahibin açıklamasını isterim.

### Sofa, berjer ve yastıklar

- `sofa`, `armchair` ve `chair` ayrımını oturma biriminin görünen yapısına göre yaparım.
- Her **ayrı, gevşek dekoratif yastık** kendi `cushion` kutusunu ve kimliğini alır. Ana ürün ve yastık kutularının örtüşmesi doğaldır.
- Sofa üzerindeki sabit sırt/oturma döşemesi veya bütünleşik yastıklı kol detayı ayrı cushion değildir.
- Örtülü ya da kesilmiş ürünü tanıyabiliyorsam pozitif tutarım. Yalnızca anonim bir kumaş/kenar parçası kalmışsa ignore kullanırım.
- İki örtüşen berjeri kapsayan tek büyük sofa kutusu yerine, görünen sınırlarıyla iki ayrı berjer kutusu kurarım.

### Cabinet, wardrobe ve aynalar

- Komşu iki farklı nesneyi, örneğin koyu döşemeli bir koltuk sırtını ve beyaz dolap adayını, tek geniş wardrobe kutusunda birleştirmem.
- Dolap/wardrobe üzerindeki **gerçek ayna yüzeyi**, dolabın parçası olsa da `mirror` olarak etiketlenebilir. Dolap ayrıca kendi sınıfında kutulanır.
- Aynadaki yatak veya sandalye görüntüsü ikinci bir gerçek ürün değildir.
- Aynı gerçek aynayı bir kutuda pozitif, başka bir kopya kutuda ignore yapmam. Yansıma ile aynanın kendisini karar gerekçesinde açıkça ayırırım.
- Aynanın tamamının üstüne gelişigüzel ignore çizmem; pozitif hedefi ve yansıma ayrıntısını çelişkili biçimde işaretlememeye dikkat ederim.
- Altın çizgi, oluklu kaplama veya dolap yan yüzeyi tek başına radiator, curtain veya room divider değildir.

### Aplik / duvar lambası — M07 sonrası ek karar

- Ulaş’ın açık “ekle” talimatıyla `wall_sconce` detektör sınıflarının sonuna eklendi (62. sınıf; sıfır tabanlı indeks 61). Önceki sınıf/prompt sırası korunur.
- Aynalı komodin paneline veya duvara bağlı aplik, `table_lamp` değildir. Tanınabiliyorsa gerçek aplik pozitif etiketlenir; ışığının açık olması gerekmez.
- Kutuda görünen ampul/abajur, kol ve metal montaj arkalığı birlikte bulunur. Ayna veya mobilyanın tamamı aplik kutusuna alınmaz.
- Aynadaki kopya yeni fiziksel aplik sayılmaz; gerekli yansıma ignore bölgesi yalnız yansımayı kapsar.
- M07’de iki gerçek aplik için kareler boyunca `m07_sconce_near` ve `m07_sconce_far` kimlikleri kullanılır. 54. karede yalnız yansıma seçildiğinden pozitif aplik eklenmez.
- M07 özel 62 sınıflı hizmetle açılır. Diğer kayıtların eski incelemesi kendiliğinden 62 sınıfı kapsıyor sayılmaz; genel eğitim geçişi için ayrı era5 snapshot gerekir.

### TV ünitesi ve raflar

- Zemindeki alt gövde: `tv_unit`.
- TV düzeninin ayrı duvar dolabı, rafı veya paneli: `tv_upper_module`.
- Fiziksel olarak ayrı yatay ve dikey modüller ayrı kutu/kimlik alır. Tek bağlantılı parça içindeki raf gözlerini ayrı ürün saymam.
- Üst ve alt gerçekten tek parça ise kaynak rehbere göre bütününü `tv_unit` alırım.
- TV düzeniyle ilgisi belirlenemeyen genel rafı sırf benziyor diye TV modülüne dönüştürmem; uygun raf sınıfını veya belirsizlik kararını kullanırım.
- Aynı alt gövde için üretilmiş table, kitchen_units, oven, hob ve cabinet kopyalarını ayrı ürünler olarak tutmam.

### Vazo, kase ve diğer dekorlar

- Tanınan gerçek vazo, heykelcik, şamdan, dekoratif kase/tepsi, dekoratif küre ve benzeri objeler: `decoration`.
- Cabinet üstünde veya uzakta olmak tek başına ignore nedeni değildir.
- Ayrı kase ile içindeki ayrı dekoratif küre, ikisi de seçilebiliyorsa ayrı nesne olarak kutulanır.
- Açık metal halka heykeli, içinde parlak parçalar var diye ayna olmaz. Duvara düşen ikinci halka ise ayrı dekor değildir.
- Fiyat kartı ve kumaş numune kartelası ev dekoru değildir. Bu örneklerde kartela/kart için yerel ignore kullandım.
- Normal yatak örtüsünü/duveti otomatik olarak ayrı dekoratif şal saymam.
- Seçilemeyen küçük raf kalabalığı için vazo/figür sayısı uydurmam; dar ignore bölgesi kullanırım.

### Saksı, paravan, halı ve süpürgelik

- Ortak uzun bir saksı içinde duran bambu düzenini, görünen bitki ve ortak kap gövdesiyle bir `potted_plant` olarak kutuladım. Tek tek kamışları ayrı bitki saymadım.
- Metal ağlı ayırıcı panel: `room_divider`; aynı panele ayrıca glass_door etiketi vermedim.
- Halının görünen saçakları da nesne sınırına dahildir.
- `skirting_board` gerçek duvar-döşeme birleşimindeki süpürgeliktir. Koltuğun altın kaidesi, dolabın tabanı ve siyah saksı gövdesi bu sınıf değildir.
- Aynı duvar boyunca görünen süpürgelik için tutarlı kimlik kullanırım; gizli kısmın geometrisini tahmin etmem. Eğik bir uzun şeridin eksenlere paralel kutusu doğal olarak boş alan da içerebilir.

### Kot farkı ve mimari parçalar

Zemin basamağı, tavan kademesi, kiriş veya kolon için bu veri kümesine kendiliğimden yeni ürün sınıfı eklemiyorum. Bunlar için ayrı RoomPlan/ARKit/LiDAR geometrisi planı açıldı. Ürün etiketleme işi, kot farkının doğru ölçüldüğü iddiasını içermez.

## 5. Kutuyu nasıl çiziyorum?

- Kutuyu nesnenin **bu karede görünen dış sınırlarına** göre kurarım; görünmeyen tarafı hayal ederek genişletmem.
- Nesnenin görünen ayağını, tabanını, askı kablosunu veya saksısını nesne tanımına göre kutuya dahil ederim.
- Yastığın kutusu, yastığı taşıyan koltuğun bütününe yayılmaz.
- Gölgeyi, parlama uzantısını veya yansımayı gerçek nesnenin gövdesine katmam. Güçlü parlama varsa fiziksel gövdenin seçilebildiği sınırları esas alırım.
- Ayrı fiziksel ürünleri tek büyük kutuda birleştirmem. Aynı nesnenin öğretmenlerden gelen tekrarlarını da çoğaltmam.
- Kırpılmış ürünün kutusu görüntü kenarında biter. Piksel sınırının dışına taşmaz.
- Koordinatlar kaynak görüntü boyutuna göre doğrulanır; başka videonun çözünürlüğünü varsaymam.

## 6. Nesne kimliğini kareler arasında nasıl koruyorum?

- Her fiziksel ürün bir `instance_id` alır. Aynı ürünün farklı açıları aynı kimliği kullanır.
- Benzer iki berjer veya iki yastık ayrı kimlik alır. İsimleri nesneyi takip etmeye yardımcı olacak biçimde seçerim.
- `arka_` öneki arka ürün kimliklerini okumayı kolaylaştırır; ürünün negatif örnek olduğu anlamına gelmez.
- Kamera ters tarafa geçtiğinde görüntünün sağı/solu değişebilir. Yalnız ekrandaki konuma bakarak kimliği değiştirmem; komşu kareler ve sabit sahne ilişkileriyle takip ederim.
- Bir karede aynı pozitif fiziksel kimlik iki ayrı kutuda bulunmaz.
- Kimliğin sınıfı kareden kareye keyfî değişmez. Önceki sınıf yanlışsa ilgili kareleri birlikte düzeltirim.
- Kimlik eşleştirmesi belirsizse iki farklı ürünü zorla aynı kimliğe birleştirmem; belirsizliği kayda geçiririm.

## 7. Pozitif, ignore ve yanlış öneriyi silmek arasındaki fark

| Durum | Karar |
|---|---|
| Gerçek, tanınabilir ürün | Doğru sınıf + doğru kutu + nesne kimliği + kabul. |
| Olası ürün ama bu karede belirsiz | Kimliksiz ignore kutusu veya dar ignore bölgesi. |
| Ayırt edilemeyen küçük ürün kümesi | Küme için dar ignore bölgesi; ayrı ürün sayısı tahmin edilmez. |
| Yanlış yerde/sınıfta öğretmen önerisi; ortada hedef nesne yok | Yanlış öneriyi sil. |
| Aynı gerçek nesneye ait yinelenen öneriler | Doğru olanı koru/düzelt, kopyaları sil. |
| Gölge veya resimde çizilmiş nesne | Gerçek ürün olarak etiketleme; yanlış öğretmen kutularını kaldır. |
| Fiyat kartı/kartela gibi bu çalışmada dışarıda tutulan görsel kalabalık | Yerel ignore kullan. |

Ignore bir kolaylık yöntemi değildir. Geniş bir arka plan bölgesini kapatıp içinde açıkça tanınan sofa, yatak, dolap veya lambayı da bastırmak yerine, açık ürünleri pozitif etiketleyip belirsiz araları daraltırım.

## 8. Kayıt ve son kontrol yöntemi

1. Doğru video kodunu, çalışan hizmeti, güncel revizyonu ve sınıf listesini doğrularım. Paylaşılan tmux panellerini veya mevcut hizmetleri körlemesine yeniden başlatmam.
2. Başlangıç durumunu ve kare bazlı karar gerekçelerini çalışma kaydında tutarım.
3. Kareleri sırayla inceler; küçük gruplar halinde kaydederim.
4. Web aracı veya aynı aracın **revizyon korumalı etiket API'si** üzerinden yazarım. Çalışan hizmetin arkasındaki `labels.json` dosyasını elle değiştirmem.
5. Her kayıt öncesi güncel durumu okur; eşzamanlı bir değişiklik varsa eski kopyayla üstüne yazmam. İlgisiz kareleri korurum.
6. Tutulan/düzeltilen öğretmen kutularının kaynak metadatasını korurum. Elle eklenen kutuları öğretmen üretmiş gibi göstermem; gerçek düzenleme geçmişini sunucu hesaplar.
7. Kaydı sunucudan tekrar okuyup gönderilen değişiklikle eşleştiğini doğrularım. Normal sunucu yedekleme akışını kullanırım.
8. Son turda kutuları görüntünün üzerine çizdirip hizayı kontrol ederim. M06'da 60 karenin tamamının işaretli temas sayfalarını, seçili karelerin de tam boy işaretli görüntülerini inceledim.
9. Sınıf, kutu sınırları, kabul durumu, nesne kimliği/sınıf uyumu, aynı karede tekrar eden kimlikler ve bekleyen etiketleri kontrol ederim.
10. İnceleme tamamlandı işaretini bütün karelerin incelemesi bittikten sonra kaydederim. Uygulamanın `finished` durumu kullanıcı onayından ayrıdır.

M04–M06 akışında `exhaustive` bayraklarını otomatik açmadım. Teknik kontrollerin geçmesi veya bütün karelerin incelenmiş olması, her olası ayrıntının kesinlikle kusursuz yakalandığının kanıtı değildir.

## 9. Bu konuşmadan somut dersler

| Örnek | Uygulanan düzeltme / ders |
|---|---|
| M04'te dolap içindeki aynanın hem pozitif hem ignore görünmesi | Gerçek aynayı yansımasından ayır; aynı hedef için çelişkili karar bırakma. |
| M04'te benzer açıklıkta görünen bed/cabinet/table lamp için farklı kararlar | Kararı nesne bazında ve komşu karelerle tutarlı ver; tanınabilir nesneyi sırf geride diye ignore alma. |
| M05'in ilk karelerindeki yanmayan spot | Işığın kapalı olması tanınabilir armatürü ignore yapmaz. |
| M05 4–5: paravan arkasındaki spot ve ray başlıkları | Tek tek seçilenleri ekle; en uzaktaki ayrışmayan kümeyi yerel ignore olarak tut. |
| M05 57–59: siyah dikdörtgen nesne | Yakınlaştırınca fiyat kartı olduğu görüldü; yanlış dekor etiketleri kaldırıldı. Yanındaki gerçek metal vazo pozitif kaldı. |
| M05 81–82: arka gri sofa | Ayrı desenli yastıklar eklendi. |
| M06 2–4 ve 31: beyaz sofa üzerindeki şeritli parça | İlk yorum şaldı; yakın kare kartela olduğunu gösterdi. Önceki karelere dönülüp dekor etiketi kaldırıldı. |
| M06 6: siyah saksı gövdesi | Son kırpım kontrolünde yanlış süpürgelik etiketi kaldırıldı; saksı zaten bitki kutusundaydı. |
| M06 22–23: tablonun içindeki masa çizimi | Çizimdeki masa fiziksel masa değildir; yanlış kutu silindi. |
| M06 39–42: altın halka süsleri | Dekor pozitif; siyah tekrarları gölge. Yanlış mirror önerileri kaldırıldı. |
| M06 60: karmaşık showroom arka planı | Tavan, raf, yatak/dolap ve sofa/yastık bölgeleri ayrı büyütülerek kontrol edildi; tanınanlar pozitif, ayrışmayan ayrıntılar dar ignore. |

## 10. Gizlilik ve çalışma sınırları

Kaynak rehber eğitim piksellerinin ajanlara/buluta gösterilmesini varsayılan olarak yasaklar. Buradaki görüntülü incelemeler, Ulaş'ın bu konuşmada verdiği açık izinler ve devam talimatlarıyla yürütüldü. Bu belge başka veri kümeleri için sınırsız görüntü erişimi veya başka servislere yükleme izni vermez.

- ai-server erişimini sahibin yetkilendirdiği SSH panelinden yaparım; sudo kullanmam, şifreli kökü açmam.
- Frame, video, ekran görüntüsü ve giriş anahtarını repoya, belgeye veya ticketa koymam. Bu rehberde gerçek kare veya erişim anahtarı yoktur.
- İzinli yerel inceleme için oluşan geçici kare/kırpımları ve anahtar dosyalarını iş sonunda temizlerim. Bu temizlik kaynak eğitim karelerini silmez.
- Drop frame kalıcı silmedir. Etiketleme düzeltmesi yerine kendiliğimden kullanmam. Ulaş bu çekimlerde kişilerin rızalı olduğunu söyleyip etiketlemeye devam etmemizi istedi; kişi/yansıma görülmesini otomatik silme sebebi yapmadım. Bu karar başka çekimlere kendiliğinden taşınmaz.
- Model eğitimi, deploy, yeni sınıf ekleme ve başka dış AI servislerine kare gönderme ayrı işlemlerdir; etiketleme talimatından bunlar için yetki çıkarmam.

## Yeni videoda uygulanacak kısa kontrol listesi

### M51 aydınlatma kararı (2026-11-01)

Ulaş uzun beyaz çubukları lineer armatür olarak tanımladı. Sınıf ayrımı odanın işlevine, kare/dikdörtgen şekle veya tahmini LED/floresan teknolojisine göre yapılmaz:

- `linear_light`: uzatılmış lineer/çubuk armatür; görünür gövde ve bağlantısı birlikte tek kutu. Rayın kendisi bu sınıfa girmez.
- `troffer_light`: geniş petekli, tüp sıralı veya derin reflektör hücreli okul/ofis armatürü; tüpler ayrı nesne değildir.
- `ceiling_light`: belirgin kapalı gövdeli sıva üstü yaygın ışıklı plafonyer; kare veya yuvarlak olabilir.
- Mevcut `led_panel`: ince, düz ve geniş yaygın ışıklı panel. Kare tuvalet armatürü panel, plafonyer veya gömme spot olabilir; sadece mekâna bakıp sınıf seçilmez.

Yanmayan armatür de tanınıyorsa pozitiftir. Gerçek tek armatüre iki sınıf verilmez; görünür yapı ayrışmıyorsa belirsizlik korunur. Bu üç sınıf yerel kodda hazırlanmıştır; M51 servisinde kullanılabilirliği API üzerinden ayrıca doğrulanmalıdır. Kod değişikliği model eğitildiği anlamına gelmez.

- [ ] Kod, kare sayısı, güncel sınıflar, revizyon ve erişim kapsamını doğrula.
- [ ] Her kareyi sırayla aç; tavan, ana ürünler, küçük objeler, arka plan ve alt kenarları tara.
- [ ] Karmaşık bölgeleri büyüt; görünmeyen ayrıntıyı tahmin etme.
- [ ] Tanınabilir ürünleri mesafe/ışık/kırpılma nedeniyle gereksiz ignore alma.
- [ ] Yastıkları, gerçek vazoları ve paravan arkasındaki lambaları ayrıca kontrol et.
- [ ] Yansıma, gölge, fiyat kartı, kartela ve dekoratif kaplama karışıklıklarını temizle.
- [ ] Tekrarlı önerileri azalt; ayrı fiziksel ürünleri birleştirme.
- [ ] Kimlik ve sınıf kararlarını komşu karelerle tutarlı tut.
- [ ] Revizyon korumalı kaydet; yeni kanıt eski kararı değiştiriyorsa önceki kareleri düzelt.
- [ ] İşaretli görüntülerle hizayı ve veri tutarlılığını kontrol et; sunucudan son kaydı doğrula.
- [ ] Tamamlanan ve belirsiz kalan noktaları raporla; geçici pikselleri/anahtarı temizle.
