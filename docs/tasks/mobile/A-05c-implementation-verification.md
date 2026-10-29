# A05c — Hazırlık ve yerel doğrulama raporu

**Güncel paket: aşağıdaki “V2 — koşullu decode düzeltmesi” bölümü. Önceki v1 hash/komutları tarihsel kayıttır; yeniden çalıştırılmamalı.**

2026-10-26. Dal `feature/mobile-m8`, başlangıç HEAD `1297d2b`. Orkestrasyon Claude root %0'dadır. Bu çalışma **hazırlık** aşamasıdır: gerçek saat dokusu/GLB'si temizlenmedi, sunucuya yazılmadı, Docker/SSH çalıştırılmadı, commit/push yapılmadı. Root'un kod incelemesi ve gerçek yürütmesi bekleniyor.

Yalnız yeni A05-family dosyaları eklendi:

- `tools/catalog-assets/clock-brand-texture.py`: clock-only kaynak doğrulama, glif sınır kontrolü, object mask, mevcut A05b Telea dolgusu, lossless WebP hazırlama, final GLB'den bağımsız piksel/raw doğrulama ve ×4 QA.
- `tools/catalog-assets/run-a05c.py`: sabit kaynak ve hardcoded tool digest'leriyle gelecekte root tarafından çalıştırılacak edit → repair-mode A01 → E3 decode/render → final piksel doğrulama/QA paketi.
- `tools/catalog-assets/test_a05c_clock.py`: sentetik piksel/GLB ve yakalanmış yürütme komutlarıyla testler.
- Bu yeni doğrulama belgesi. Mevcut A05/A05b araçları, uygulamalar ve diğer oturumların WIP dosyaları değiştirilmedi.

## Kaynak ve onay sınırı

Yerel `/private/tmp/keyif-a07-takeover/results.jsonl` içinden yalnız `abo-B076VG6LF3` A06 kaydı seçildi. Reçete preserve; primary hash aşağıdaki yerel kopyanın hash'iyle eşleşti:

- Literal GLB SHA256: `c74a4381f7cae9af3ed3866739f92997c8842eb9d6e362c4e769df365708d8f4`.
- Boyut: 747164 bayt.
- Sunucu kaynağı: `/home/ulas/catalog-assets/a06-20261025/results-v1/run-01/abo-B076VG6LF3/primary.glb`.
- Yerel salt okunur kopya: `/private/tmp/keyif-a08c-visual-holds/inputs/abo-B076VG6LF3.glb`.
- Image-1 baseColor SHA256: `99c61baa6a67befa76da692d2de4a5ef962c4efd0fc321f138f4ba5966dd73bf`.
- Image-0 packed MR SHA256: `3ebd9cbe649b3c19eea15c392a61317f6332c0a129bc753a5dbc56a36b581a2e`.

**Onaylı tek dış sınır:** image-1, `[886,318,1092,385)`, 2048², sol üst başlangıçlı, sağ/alt hariç. Sınır genişletilmedi. Image-0 baytları değiştirilmez.

Gerçek kaynakta yalnız salt okunur maske teşhisi yapıldı; inpaint/encode/stage çağrılmadı. OpenCV 5.0.0 HSV V≥160/S≤105 eşikleriyle, marka bandının `[854,286,1124,417)` kontrol alanında bulunan core **2962 piksel**, bbox **[891,323,1086,380)**; onaylı dikdörtgen dışında saptanan glif pikseli **0**. İki piksel 5×5 ellipse dilation ve onaylı sınırla clipping sonrası maske **4717 piksel**, bbox **[889,321,1088,382)**. Dilate maskenin altı y382'de biter; y385 ve altındaki band sınırı maskeye girmez.

Bu teşhis sırasında boolean maske bellekte hesaplandı; PNG maskesi veya temizlenmiş gerçek doku kaydedilmedi. Bellekteki boolean maskenin `tobytes()` SHA256 değeri `4b6e4674282f7517594e4b5114048613067474faf81101afb0582327c7e5f92d`; bu bir PNG dosyası hash'i değildir. Kaynak GLB tekrar okunarak değişmediği doğrulandı.

Sınır denetimi clipping veya component elemesinden **önce** yapılır. Kontrol alanında onaylı sınır dışında tek bir eşik glifi bile `GLYPH_OUTSIDE_APPROVED_RECTANGLE` ile durdurur; output dizini oluşturulmaz. Ayrık küçük glif parçaları da filtrelenmez. Kontrol alanı marka bandını kapsar, kadrandaki korunması gereken saat rakamlarını marka olarak değerlendirmez; genel OCR/başka asset sınıflandırıcısı değildir. Kaynak GLB ve iki map hash'i sabit olduğundan farklı bir saat/texture bu heuristiğe sokulamaz.

## Hazırlanan yöntem ve kanıt zinciri

Kaynak WebP payload'ları hash, RGB/2048² ve profile koşullarıyla doğrulanır. Core'dan 2px dilate edilmiş ve onaylı dış sınırla clip edilmiş object mask oluşturulur. **Mevcut A05b `inpaint()` Telea radius3** kullanılır; yalnız maskeli pikseller geri kopyalanır. Dikdörtgenin tamamı veya flat median doldurulmaz. Horizontal grain görünümü gerçek QA'da root tarafından değerlendirilecektir; bu hazırlık kalite kabulü üretmez.

Image-1 decoded görüntüsü lossless VP8L WebP olarak kaydedilir; tekrar decode sonrası array eşitliği ve object-mask dışında sıfır piksel farkı zorunludur. Image-0 gömülü payload'u orijinal baytlarıyla kopyalanır. PNG maskesi yeniden okunup hesaplanan binary maskeyle karşılaştırılır. Doku raporu threshold/dilation, rect, mask/core pixel count/bbox, input/output/mask hash'leri, OpenCV/Pillow/NumPy sürümleri, object-mask ve dış rectangle farklarını kaydeder.

Mevcut pinned `repack-brand-textures.mjs` değiştirilmeden yeniden kullanılır. Pinned worker candidate image payload'unu orijinal raw JSON/BIN iskeletine finalizer ile yerleştirir; yalnız image-1 bufferView offset/length ve buffer0 length değişebilir. Eski image slot'u non-overlap kanıtından sonra zero edilir; diğer fiziksel geometry/BIN aralıkları, accessor typed data, materyal/sampler/node/UV ve image-0 korunur.

Yeni Python kontrolü düzenlenmiş ve son A01 primary GLB'lerinden image-1'i **yeniden çıkarır**; hash'i, staged encoded image baytları, kaynak pinleri ve yeniden hesaplanan PNG maskesi ile eşleştirir. Object mask dışında ve onaylı dış rectangle dışında changed/max/mean değerlerinin sıfır olması zorunludur. Raw JSON yalnız image-view offset/length ve buffer0 length için normalize edilir; kalan JSON ve zero edilmiş kaynak BIN prefix'i birebir karşılaştırılır. Yalnız editor belleğindeki before/after görüntüsüne güvenilmez.

A01 **repair** modu concurrency1 kullanır; yeni mobile zorunludur. Primary'nin edited GLB hash'iyle eşitliği ve recipe=preserve zorunlu; beklenmedik yeniden onarım/primary değişimi durdurur. Tek results satırı bireysel receipt'e eşit, metadata/runtime/tool/input hash zinciri doğru olmalıdır. E3 decode ve render final A01 primary hash'ine bağlanır; önceki render onayı yeniden kullanılmaz. QA dört adet gerçek ×4 before/after/mask/diff crop ve üç hash-doğrulanmış E3 view içerir.

Edit receipt'inde `modification:"brand mark removed from texture"`, `licence:"CC BY 4.0"`, `author:"Amazon.com"` bulunur; rectangle ve gerçek mask pixel count `images[1]` altında kaydedilir. Final manifest bunları top-level `rectangle`/`mask_pixels` olarak da taşır. Her receipt/QA/manifest sonucu `visual_pass:false`, `import_ready:false` kalır. Gerçek yürütme başarı özeti ancak final primary'den tekrar piksel doğrulaması ve kaynak/tool hash recheck'leri tamamlanınca yazılır.

## Gelecekteki root yürütme paketi

Önceden yalnız root'un hazırlayacağı `/home/ulas/catalog-assets/a05c-20261026/tools-v1/` altına şu altı dosya konulmalıdır. Wrapper digest'leri kendisinde literal sabittir; yüklenen serbest bir hash manifest'ine güvenmez:

| Dosya | Literal SHA256 |
|---|---|
| clock-brand-texture.py | `749a7a4da42a1d8c5df14d82f5597b9a3d65c733336ba3f8fdf33e08c07d0ba5` |
| repack-brand-textures.mjs | `2cd403be896b1b121313815f3b2451931a46346c1bdfbe883401bab706b7a49e` |
| decode-evidence.mjs | `db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0` |
| remove-brand-textures.py | `df2bac0660335f6197ca89e5227d2b0ff2201f84d82176cc6cc824e21c8a8e6e` |
| inpaint-fridge-magnet.py | `ea4fe5a0254f3497c8a9ad7fdb3ef64d416ec2d4dcb3de5b1248aed7604104c7` |
| run-a05.py | `1e167b088eae808a28d444c2f69aec20a475eb28f4b481f75c0f659d0d7c2404` |

Aynı dizine yeni `run-a05c.py` eklenir; root'un bağımsız karşılaştıracağı wrapper SHA256:
`0ab8dbbe6813dde192f101e78b0272755a2b80e625ef40aa025b6fa70bd4c1ff`.

Test dosyası SHA256:
`c9f4d23a5c5f115a61909ca5345b2a98b8dce7d39e17391652aec2b943ea72a6`.

Mevcut dış araçlar da wrapper'da literal pinlidir:

- A01 `prepare.mjs`: `88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90`.
- E3 `render-evidence.py`: `2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632`.
- E3 `keyif-a01-runtime.json`: `5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84`.
- Worker image ID: `sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac`.
- Worker module SHA256: `0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9`.
- Blender image digest: `sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163`.

Host interpreter'da mevcut OpenCV/NumPy/Pillow gerekir; bu oturum sunucu ortamını sorgulamadı veya dependency kurmadı. Import/bağımlılık eksikliği preflight'ta çıktı oluşturulmadan hata verir. Root doğru mevcut interpreter'ı doğrulamalıdır. Sabit container'lar `--pull=never`, network-none/read-only, CPU2/RAM2GiB/PID128/tmpfs256MiB, salt okunur source/tools/inputs ve yalnız ilgili yeni output mount'uyla hazırlanır. Mevcut A05 watchdog her named container'ı 180s sonunda durdurur.

Yeni dizinlerin tamamı önceden bulunmamalı: `textures-v1`, `inputs-v1`, `edit-v1`, `inspection-v1`, `decode-v1`, `render-v1`, `qa-v1`. Yarım girişimler devam ettirilmez. Preflight tüm helper/runtime/source hash'lerini, maskeyi ve yeni dizin koşullarını kontrol eder; daha sonra her container öncesi/sonrası ve en sonda **orijinal beklenen digest'lere** karşı yeniden doğrular. Kaynak mutasyonları yeni baseline yapılmaz.

**Root'un sunucuda inceleme sonrasında çalıştıracağı tam komut; burada çalıştırılmadı:**

```sh
set -C
nohup python3 -B -u /home/ulas/catalog-assets/a05c-20261026/tools-v1/run-a05c.py \
  > /home/ulas/catalog-assets/a05c-20261026/launch-v1.log 2>&1 < /dev/null &
```

Araç source ve root onaylı rectangle için sabittir; scope genişletme argümanı yoktur. Glif sınırı dışına taşarsa wrapper `success:false` ve `GLYPH_OUTSIDE_APPROVED_RECTANGLE` ile durur; root yeni sınır onayı vermeden tekrar tasarlanmaz.

## Çalıştırılan yerel kontroller

```sh
/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B -m unittest discover -s tools/catalog-assets -p test_a05c_clock.py -v
/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B -m unittest discover -s tools/catalog-assets -p test_a05_textures.py -v
/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B -m unittest discover -s tools/catalog-assets -p test_a05b_mask.py -v
node --test tools/catalog-assets/test_a05_repack.mjs tools/catalog-assets/test_a05b_metadata.mjs
```

Sonuçlar: **12 yeni A05c Python + 5 A05 Python + 6 A05b Python + 13 Node = 36 test**, hata/skip yok. Yeni testler sentetik glif sınırı dışına taşma/ayrık glif, dilation clipping, mask dışı lossless piksel koruması, band edge koruması, kaynak/mask/geometry tamper reddi, fresh/symlink koşulları, hardcoded helper pin reddi, geç kaynak mutasyonu, yakalanmış repair-mode komutu, mobile üretim şartı ve yeni hash'e bağlı decode/render/QA zincirini kapsar. Mock işlerde Docker çağrısı yapılmaz; sentetik GLB/PNG/WebP dosyaları yalnız yeni temporary dizinlere yazılır.

Üç yeni Python dosyasında stdlib AST, literal package hash karşılaştırması, `git diff --check` ve yeni dosyalarda `git diff --no-index --check /dev/null ...` kontrolleri geçti. Yerel gerçek GLB yalnız başlangıç/son hash ve salt okunur glif/mask teşhisi için okundu; kaynak görüntüler üzerinde inpaint veya repack yürütülmedi.

Bu hazırlık root'un gerçek asset görsel kabulünün yerine geçmez. Gerçek output primary/mobile/mask/QA hash'leri henüz üretilmedi; yürütme sırasında raporlanacaktır. Saatin görsel hold'u ve import kapıları root kararına kadar açık kalır.


## V2 — koşullu decode düzeltmesi (2026-10-26)

Root'un v1 çalıştırması edit/repack/A01 aşamalarını tamamlamış, zorunlu decode çağrısında `MESHOPT_NOT_PRESENT` ile durmuş. Root'un bildirdiği bu gerçek sonuç dışında bu düzeltme turunda sunucuya erişilmedi. V1 dizinleri silinmedi, değiştirilmedi veya devam ettirilmedi.

İstenen kapsamda yalnız wrapper ve odaklı testleri değişti:

- Son A01 primary'nin gerçek GLB JSON'u okunur. Yalnız ham `extensionsUsed` listesinde `EXT_meshopt_compression` varsa decode çalıştırılır, decoder receipt hash'i render config'ine eklenir ve decode çıktısı render container'ına salt okunur bağlanır.
- Meshopt yoksa son primary doğrudan render kaynağıdır. Decode komutu, decode config'i ve decoder receipt üretilmez; render config'inde `decoder_receipt` alanı bulunmaz ve decode mount'u eklenmez. Ayrılmış `decode-v2` kökü boş kalabilir.
- Açık `ATTEMPT_LABEL='v2'` sabiti hem `tools-v2` paketini hem `textures-v2`, `inputs-v2`, `edit-v2`, `inspection-v2`, `decode-v2`, `render-v2`, `qa-v2` yollarını belirler. Wrapper'ın yeni dizinleri `exist_ok=False` ile oluşturulur; helper'ın texture dizini oluşturması da mevcut exclusive davranışını korur. QA ve manifest dosyaları da `qa-sheet-v2.png` / `final-manifest-v2.jsonl` olur.
- Marka maskesi, onaylı rectangle, helper byte'ları, kaynak/runtime pinleri, repair-mode A01 ve piksel/raw doğrulama kuralları değiştirilmedi.

İki ayrı sentetik tam-pipeline testi eklendi/ayrıldı: meshopt olmayan primary için edit→repair→render; meshopt kullanan primary için edit→repair→decode→render. Her ikisi render kaynağının son primary olduğunu, decoder receipt varlığını/yokluğunu ve decode mount koşulunu doğrular. Preflight testi mevcut yedi `*-v1` ağacında sentinel dosyaları bırakarak yalnız yeni `*-v2` yollarının seçildiğini ve v1 baytlarının korunduğunu denetler. Var olan v2 çıktıda ikinci çalıştırma reddedilir.

Çalıştırılan komut:

```sh
/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B -m unittest discover -s tools/catalog-assets -p test_a05c_clock.py -v
```

Sonuç: **13/13 test geçti**, hata/skip yok. İki değiştirilmiş Python dosyasında AST ve `git diff --check` geçti. Testlerde gerçek Docker/sunucu/asset kullanılmadı; yürütme callback'leri sentetik GLB/receipt/view dosyaları üretti.

Güncel literal SHA256:

| Dosya | SHA256 |
|---|---|
| run-a05c.py | `7c764eff0ce919bbf11ceef6663a6c04d93c850f14bc02c6da11169c51b0c6d9` |
| test_a05c_clock.py | `9d5736142e34f81c49ce2c68cd56f95786a69d2739379da20e276dad9439c9b1` |
| clock-brand-texture.py (değişmedi) | `749a7a4da42a1d8c5df14d82f5597b9a3d65c733336ba3f8fdf33e08c07d0ba5` |

Root yeni wrapper ve aynı literal pinli altı helper'ı yeni `tools-v2` dizininde inceleyip stage etmelidir. Root'un oluşturduğu mevcut venv ile **hazırlanan, burada çalıştırılmayan** tam komut:

```sh
set -C
nohup /home/ulas/catalog-assets/a05c-venv-20261026/bin/python -B -u \
  /home/ulas/catalog-assets/a05c-20261026/tools-v2/run-a05c.py \
  > /home/ulas/catalog-assets/a05c-20261026/launch-v2.log 2>&1 < /dev/null &
```

Sunucu çalıştırması, commit/push yapılmadı. V2 gerçek numeric/render/QA sonucu ve root görsel kabulü henüz yoktur; `visual_pass:false`, `import_ready:false` sınırı korunur.
