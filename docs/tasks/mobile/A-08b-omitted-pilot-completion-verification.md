# A08b uygulama doğrulaması — 2026-10-26 (R1 düzeltmesi)

R1 için yerel düzeltme ve odaklı kontroller tamamlandı; root yeniden bağımsız inceleme bekleniyor. Önceki bağımsız NO-GO kararı bu uygulama raporuyla kaldırılmıyor; sunucu yürütmesi başlatılmadı. Bu rapor kabul, import veya sunucuda başarı onayı değildir.

Çalışma ağacı: `/Users/ulasctmac/projects/keyif-mobile-m8`, dal `feature/mobile-m8`. Başlangıç HEAD `5018e2a`; çalışma sırasında başka oturumun yalnızca orkestrasyon belgelerini ekleyen `f348f81` commit'i görüldü ve korundu. Bu oturum commit/push yapmadı. Salt okunur yerel tmux sorgusu `renoda:5.2 %78` sonucunu verdi. İlk sandbox sorgusu erişemedi; aynı sorgu mevcut tmux izniyle tekrarlandı.

## Teslim edilen kapsam

- `tools/catalog-assets/build-a08b-pilot-contracts.py`: tam üç sabit pilot için pending JSONL oluşturucu; eksik/tekrarlı/fazla ID ve sabit hash uyuşmazlıkları reddedilir. A04 şema/kanıt doğrulayıcısı yeniden kullanılır. Gerçek GLB generator alanı okunur; A01 primary baytları, receipt hash'i, bounds/named dimensions, render receipt ve üç görüntünün hash'i bağlanır. Kanıt bayrakları false, root_approval pending, import_ready false kalır.
- `tools/catalog-assets/run-a08b-final-a01.py`: yalnızca `a04-20261024/pilot-v5` tamamlayıcı bölümünü kabul eder. Summary/observations/approved-contracts için root'un açık beklenen hash parametreleri, kopyalanmış A04 araçları, sabit A01 araç/runtime hash'leri ve özgün A01/render kanıtları oluşturma öncesi doğrulanır. A04'ün mevcut tam receipt/proof doğrulaması yeniden kullanılır.
- `tools/catalog-assets/test_a08b_completion.py`: sentetik temp dosyaları ve yakalanmış subprocess komutlarıyla 22 test.
- `tools/catalog-assets/README.md`: yalnızca sonuna A08b yürütme paketi, root onay sınırı ve somut komutlar eklendi.
- Bu ayrı doğrulama raporu. A08a raporları ve mevcut A01/A03/A04/A06 araçları değiştirilmedi.

## Zorunlu bölüm ve sabit girdiler

| ID | A04 beklenen durum | Eylem | Final A01 |
|---|---|---|---|
| abo-B00BBDF500 | staged | preserve_bytes | tek sonuç zorunlu |
| washer-front-white | staged | preserve_bytes | tek sonuç zorunlu |
| fixture-door-flat-oak-900x2100 | quarantined | null | hariç; staged.glb yasak |

Kapı `opening` olarak korunur; gerekçe `UNRESOLVED_OR_EXCLUDED_BINDING`, output null olmalıdır. Sahip tarafından bırakılan üç SAM kaydıyla birleştirilmez. Kapıda yalnızca `fix3-results-v1` A01 ve `render-fix3-v1` render yolu vardır; en yeniyi seçen arama yapılmaz.

Yerel referans snapshot'ının SHA256 değeri bağımsız stdlib kontrolüyle doğrulandı:
`82b2d8658074427e8b3c22aee58c36cda1502cde75611cede818cf90a476ee9c`.
Snapshot'taki üç benzersiz ID'nin tüm primary, A01 receipt ve render receipt yol/hash değerleri kodun literal pinleriyle karşılaştırıldı: 3/3 eşleşme. Gerçek sunucu GLB/görüntü baytları bu yerel çalışma sırasında okunmadı; araç yürütme preflight'ında bunları ayrıca doğrular.

## Final çalıştırma ve başarısızlık davranışı

Docker komutunda sabit imaj ID'si, `--pull=never`, `--network=none`, salt okunur kök, 2 CPU/3 GiB/128 PID ve 256 MiB tmpfs vardır. Araç, iki satırlı input ve tamamlayıcı A04 ağacı salt okunur bağlanır; yalnız yeni sonuç dizini yazılabilirdir. Concurrency 2; değiştirilmeyen prepare child timeout 180s, dış timeout 1200s. Timeout'ta yalnız bu çalışmanın benzersiz container adı durdurulur, gerekirse kill fallback uygulanır.

Final postflight tam iki benzersiz terminal numeric_pass satırını bireysel disk receipt'leriyle eşitlik üzerinden denetler. Runtime/prepare hash'i, repair/preserve reçetesi, tüm lineage ve primary'nin A04 input hash'i korunmalıdır. Primary stats özgün A01 stats ile eşleşir. Mobile varsa gerçek bayt/hash, bağımsız prepare validation sonucu, 25k/1024/5MiB bütçesi, scene/normals ve bounds drift kontrol edilir. Mobile null ise ilgili türetme/validation uyarısı zorunludur.

Tüketilen özgün dosyalar için beklenen hash değerleri literal pinlerden, CLI argümanlarından ve doğrulanmış üst makbuzlardan saklanır; mevcut baytlar bu aynı değerlere karşı preflight sonunda, çıktı oluşturulmadan önce ve yürütme sonrasında yeniden doğrulanır. Geç bir dosya taramasıyla yeni baseline oluşturulmaz. Özgün A01 GLB/receipt, render receipt/görüntüler, A04 staged/receipt/summary/observations/contracts ve araçlar korunur. Door staged çıktısının sonradan oluşması da reddedilir. Pending/approved contract kaynakları değiştirilmez. Yeni input dosyası 0444 ve input dizini 0555 yapılır.

Mevcut, kısmi veya symlink çıktı kökü devam ettirilmez. Başarısız komut, timeout, eksik/fazla/tekrarlı sonuç, disk receipt uyuşmazlığı, primary değişimi veya kaynak değişimi nonzero döner. Yalnız satır sayısının 2 olması başarı üretmez. Özet `success:false`, `complete:false`, somut failure_reason ve gerçek gözlenen sonuç sayısını tutar; başarılı durumda da `import_ready:0` kalır. İşletim sistemi tarafından kesilen ve summary oluşmayan dizinler de yeniden kullanılamaz.

## Gerçekten çalıştırılan kontroller

| Komut / kontrol | Sonuç |
|---|---|
| `python3 -B -m unittest discover -s tools/catalog-assets -p test_a08b_completion.py` | 22/22 geçti |
| `python3 -B -m unittest discover -s tools/catalog-assets -p test_a04_pilot.py` | 38/38 geçti |
| `node --test tools/catalog-assets/test_prepare.mjs tools/catalog-assets/test_runtime_compat.mjs` | 11/11 geçti |
| `node --test tools/catalog-assets/test_a04_pilot_placement.mjs` | 4/4 geçti |
| Üç yeni Python dosyasında stdlib `ast.parse` | geçti |
| Snapshot SHA256 + 3 ID'nin literal primary/A01/render pinlerini karşılaştırma | geçti |
| `git diff --check` ve yeni dosyalarda `git diff --no-index --check /dev/null ...` | geçti |

Toplam 75 test, hata/skip yok. Yeni testler import sırasında dosya/iş oluşturulmamasını, pending-only sözleşmeleri, fix3 kapıyı, tam ID kümelerini, eksik girdide çıktı oluşturulmamasını, kaynak/receipt/render pinlerini, onaylı sözleşme içeriğini, observations/receipt bağını, opening'in çıktısız kalmasını, mevcut/kısmi dizin/symlink/ancestor overlap reddini, mount ve kaynak sınırlarını, timeout/failure, gerçek primary değişimini, nullable mobile uyarılarını ve özgünlerin korunmasını kapsar. Testlerin tamamı yereldir; hiçbir gerçek Docker/SSH/ağ/model/DB/storage/service işlemi çağrılmadı.

## R1 uygulama kanıtı — 2026-10-26

Root'un `A-08b-review-fixes.md` bulgu dosyası değiştirilmedi. Düzeltme final wrapper, odaklı test dosyası, mevcut README eki ve bu raporla sınırlı kaldı; builder ve dondurulmuş A01/A04 dosyaları değiştirilmedi.

Önceki final wrapper doğrulanmış dosyaları sonradan yeniden hash'leyerek watcher referansı oluşturuyordu. Bu, doğrulama ile watcher oluşturulması arasındaki değişikliği meşru referans gibi kabul ediyordu. Artık `originals` yalnız beklenen digest değerlerini içeriyor:

- Araç/runtime ve referans snapshot: mevcut literal pinler.
- Summary/observations/contracts ve onaylı sözleşme kopyası: açık CLI digest değerleri.
- Özgün A01 primary/receipt ve render receipt: her ID'nin literal PINS değerleri.
- Görüntüler: hash'i doğrulanmış render receipt'in aynı byte snapshot'ından ayrıştırılan digest değerleri.
- A04 receipt: hash'i doğrulanmış observations snapshot'ındaki receipt digest'i; lineage da bu değeri taşır.
- A04 staged GLB: onaylı sözleşmedeki preserve-only input digest'i.

`bound` veriyi bir kez okur, beklenen digest ile doğrular ve JSON/JSONL aynı baytlardan ayrıştırılır. Aynı yol için çelişkili beklenen digest reddedilir. Final primary stats kontrolü de preflight'ta doğrulanmış özgün A01 snapshot'ından saklanan stats değerini kullanır; postflight'ta özgün receipt yeniden okunup doğrulanmamış metadata referansı yapılmaz.

Üç yeni regresyon testi eklendi:

1. `test_r1_late_mutation_never_becomes_watcher_baseline`: tam satır doğrulamasının dönüşünde, eski geç watcher taramasından hemen önce her izlenen dosya tek tek değiştirilir. Sentetik kümedeki **33 yolun tamamı** için preflight reddeder; çıktı dizini ve subprocess oluşmaz. GLB yanında summary/observations/contracts, snapshot, araç/runtime, A01/A04 receipt, render receipt ve görüntüler kapsanır.
2. `test_r1_retained_expectations_survive_plan_and_execution`: 33 yolluk beklenen kapsamın eksiksizliği ayrıca assert edilir. Preflight sonrası her dosya tek tek değiştirilince `unchanged` false olur, execute çıktı oluşturmadan reddeder ve beklenen digest haritası değişmez.
3. `test_r1_metadata_is_parsed_from_the_authenticated_bytes`: mocked başarılı sonuçlar sonrasında özgün A01 receipt değişirse sonuç nonzero, `success:false`, `originals_unchanged:false` olur; saklanan stats ve summary içindeki beklenen hash değerleri korunur.

Red/green doğrulaması ayrıca yapıldı. `/private/tmp/keyif-a08b-review-snapshot/tools/run-a08b-final-a01.py` salt okunur yüklenip yalnız testin preflight çağrısına enjekte edildi. Yeni ilk regresyon eski wrapper üzerinde **33/33 alt durumda “ValueError not raised”** hatası verdi; başka test hatası oluşmadı. Düzeltilmiş wrapper ile aynı regresyon ve tam 22 test geçiyor. Eski snapshot dosyaları değiştirilmedi; bütün mutasyonlar sentetik temporary dosyalardaydı.

Post-fix gerçek komutlar: yukarıdaki Python odaklı suite 22/22, A04 suite 38/38; `node --test tools/catalog-assets/test_prepare.mjs tools/catalog-assets/test_runtime_compat.mjs tools/catalog-assets/test_a04_pilot_placement.mjs` 15/15 geçti. AST ve whitespace kontrolleri yeniden çalıştırıldı. Root'un yeniden bağımsız incelemesi ve paket dondurması hâlâ gereklidir.

## Root için somut yürütme paketi

[README A08b bölümündeki](../../../tools/catalog-assets/README.md#a-08b-omitted-pilots-bounded-supplemental-execution) üç komut bloğu sırayla kullanılmalıdır: pending builder; yalnız root incelemesinden sonra mevcut A04 `--cohort --run-label v5`; ardından final A01 wrapper. Paket açık yolu `/home/ulas/catalog-assets/a08b-20261025/tools-reviewed-v1`; snapshot açık yolu `/home/ulas/catalog-assets/a08b-20261025/pilot-completion-inputs.json` olarak yazıldı. Bunlar burada oluşturulmadı/yüklenmedi.

`A08B_CONTRACTS_SHA`, `A08B_SUMMARY_SHA`, `A08B_OBSERVATIONS_SHA` root'un bağımsız incelemesiyle doldurulmalıdır. İlk hash manuel onaylı yeni sözleşmeye, diğer ikisi henüz çalıştırılmamış tamamlayıcı A04 artefaktlarına aittir; şu anda değer uydurulmadı. Komutlar boş değişkenleri reddeder. Yeni araçlar otomatik root onayı üretmez.

Yerleşim için mevcut `check-a04-pilot-placement.mjs --mode cohort` komutu README'de somut yerel kopya yollarıyla verilmiştir. Bu kontrolün mevcut dört sentetik testi geçti; gerçek tamamlayıcı pilot GLB'leri henüz yoktur. Araç A04 `staged.glb`/receipt şemasını okur; final A01 receipt/primary şemasını doğrudan desteklemez. Bu nedenle root tamamlayıcı A04 kopyalarını kontrol eder, final A01'in zorunlu byte identity kapısı bu yerleşim kanıtını korur. Gerçek sonuçların yerleşim matematiği veya sabit runtime ile yürütme başarısı burada iddia edilmiyor.

Kod paketi SHA256:

| Dosya | SHA256 |
|---|---|
| build-a08b-pilot-contracts.py | `6094247154b8d353520b444f737ce0c130b357630db8eeb20658d4ad63427415` |
| run-a08b-final-a01.py | `e1e92b695c73bc64a14e4cf4909b7cd6766fb9294c376a4e101bc08d4b9fb4be` |
| test_a08b_completion.py | `ebcef2dab1d884da1c5d05ae8a3004b970f27291998f82566bb2a7c5ab468b00` |
| README.md (A08b eki dahil) | `e54389af0d621d165b18365474edb75b5b072ab5eb67b71b191a67c99127d4f7` |

Yeniden kullanılan değişmemiş araçlar: A04 wrapper `88a1afd104282596e9777fdf54fec2a1390a7fb82a5ccbd69652bc7b6629e55a`, normalize `bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3`, prepare `88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90`, runtime receipt `5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84`. İlk üçünün gerçek yerel dosya hash'i okundu; sonuncu mevcut A06 sabit pininden yeniden kullanıldı ve sunucu yürütmesinde ayrıca doğrulanmak zorunda.

Sonraki sınır root'un bağımsız kod/paket incelemesi ve yalnız bu üç pilotun tamamlanmasıdır. 253 mevcut sonuç yeniden işlenmez; manifest/B seçimi, nominal ölçek, provenance eksikleri, glass/brand hold'ları veya import kabulü bu değişiklikle kapanmaz.
