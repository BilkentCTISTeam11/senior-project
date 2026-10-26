# A08c — Üç görsel hold için salt okunur teşhis

2026-10-26. **Üç hold korunuyor; root kararı pending, import_ready:false.** Yalnız bu rapor ve [ayrıntılı JSON](A-08c-visual-hold-diagnosis.json) oluşturuldu. Ayrıca görevde izin verilen yeni temp dizinine dokuz mevcut gömülü image payload'u baytları değiştirilmeden çıkarıldı: `/private/tmp/keyif-a08c-visual-holds/diagnostic-images-v1/`. Görüntü kırpma, boyutlandırma, dolgu, inpaint, GLB değişikliği veya yeni render yapılmadı. A08b yeniden çalıştırılmadı.

## Doğrulanmış girdiler

Root'un `inputs.json` kaydındaki üç final A06 primary'nin hash ve uzunluğu başlangıçta ve analiz sonunda doğrulandı. Kaynak fotoğraflarının başlangıç SHA256 değerleri de sonda yeniden karşılaştırıldı. JSON her primary için tam kaynak kimliğini, A06 identity/input hash/preserve reçetesini, A04 parent translation'ını, ham materyalleri, primitive/texture/image bağlarını, BIN chunk hash'ini ve her gömülü image'ın byteOffset/byteLength/hash/dimensions/alpha histogramını içerir.

| ID | Primary SHA256 | Bayt |
|---|---|---:|
| abo-B07B4SC2KW | `cd276df0389715e79a8590b65268076f757164bb2e780637eb1a5d6ffdf4d9c3` | 2394784 |
| abo-B07B4Z9BS4 | `be9150d160f2b8505932685abe0e49c6c27f93b63a62a14f2d5e329097d99d30` | 1195636 |
| abo-B076VG6LF3 | `c74a4381f7cae9af3ed3866739f92997c8842eb9d6e362c4e769df365708d8f4` | 747164 |

A06 kayıtlarında üçü de `recipe:preserve` ve input hash=primary hash; bu, sorunun A06 tarafından yaratıldığı sonucunu vermez. Özgün pre-A01 export baytları burada incelenmedi.

A07 ledger'ındaki tam primary hash'leri bu üç yerel GLB ile eşleşiyor. Orijinal `a07qa/index.json` sıfır tabanlı indeksleri saat için 36/sheet4, dört başlıklı aplik için 49/sheet5, kase için 52/sheet5. JSON ilgili remote receipt digest'lerini ve üçer view hash'ini korur. Yerel `light4-front.png` ve `bowl-front.png` hash'leri ledger'ın 1000px front hash'leriyle doğrulandı; kaynak fotoğraflarla birlikte görsel incelendi. Saatin sheet4'ü de kayıtlı sheet hash'iyle doğrulandı ve görsel incelendi.

## İki cam hold'unun nedeni

**İncelenen cam hacimleri GLB'de var. Ölçülen sorun, düşük alpha taşıyan cam yüzeylerinin tek `MASK` malzemeyle kesilmesi.** İki modelde de bir mesh/primitive ve bir materyal var; `alphaMode:MASK`, `alphaCutoff:0.5`. `baseColorFactor` yazılmamış, etkin alpha çarpanı 1; vertex COLOR yok. Cam için ayrı BLEND materyali, transmission/volume/ior uzantısı veya ayrı optik shader tanımı yok. İki GLB'de extension listesi de boş. Bütün yüzeyler aynı materyali kullanıyor; bu nedenle materyali global değiştirmek metal/duy gibi opak bölümleri de etkiler.

| Ölçüm | Dört başlıklı aplik B07B4SC2KW | Kase B07B4Z9BS4 |
|---|---:|---:|
| Toplam üçgen | 39732 | 16178 |
| BaseColor bağı | material0 → texture0 → image2 PNG | material0 → texture0 → image3 PNG |
| Camda örneklenen alpha | 25/255 ≈ 0.0980 | 2/255 ≈ 0.00784 |
| Haritada alpha<128 piksel | 201713 / 4194304 | 1836594 / 4194304 |
| Üç köşe, üç kenar ortası ve merkezde alpha<0.5 çıkan üçgen | 20240 | 9941 |
| Tüm UV-AABB + bilinear komşu texelleri cutoff altında kalan üçgen | 20208 | 9914 |

İkinci kontrol, yedi nokta örneklemesinden daha konservatiftir: üçgenin UV dikdörtgenindeki bütün taban-seviye alpha texellerini kapsar. Aplikte bu 20208 üçgenin footprint'i tamamen alpha25. Kasede 9904 üçgen alpha2, altı üçgen 2–8 ve dört üçgen 2–12 aralığında. Kenar/mipmap görünümü ve framebuffer sonucu ayrıca test edilmiş sayılmaz.

Aplikte pozisyonlar yalnız analiz için 1e-6 m hassasiyetle gruplanınca maskelenen dört büyük dış hacim ayrı ayrı **3452 üçgen** içeriyor. Her birinin boyutu yaklaşık 0.1488 × 0.1660 × 0.1488 m; X boyunca dört ayrı konumdalar. Bunların içinde dört adet 1056 ve dört adet 552 üçgenlik düşük-alpha hacim daha var. Bu konum/boyutlar kaynak fotoğrafın dört dış fanusu ve iç ampul hacimleriyle örtüşüyor. JSON her bileşenin ham mesh-local bounds'unu verir; parent Y translation=0.14606428146362305 m ayrı kaydedilmiştir. Bu sınıflandırma tam fiziksel montaj kabulü değildir.

Kasede dış/iç kase hacimleriyle örtüşen iki büyük bileşen **4992 ve 2400 üçgen**; dış bileşen yaklaşık 0.2794 m çap ve 0.1778 m yükseklikte. İç ampul zarfıyla örtüşen 1597 ve 432 üçgenlik hacimler de mevcut ve düşük alpha örnekli. Parent translation ayrı kaydedildiği için mesh-local negatif Y değerleri zemine yerleşim hatası olarak yorumlanmamalı.

**Renderer ile ilgili doğrulananlar:** mevcut `render-evidence.py` glTF materyalini yerleşik Blender importer ile alıyor; packed image baytlarını doğruluyor, shader snapshot kaydediyor ve sonradan shader değiştirilmediğini kontrol ediyor. Cycles/CPU, 24 sample, denoise kapalı, 1000px ve nötr area-light düzeni kullanılıyor. Yerel Three `GLTFLoader.js:3670–3685` de MASK'i `alphaTest=alphaCutoff` olarak bağlıyor. Bu statik kod ve ham texture ölçümleri, yalnız ışıklandırma/arka plan zayıflığı açıklamasını desteklemiyor: mevcut GLB'nin kendi alpha/malzeme semantiğinde somut uyumsuzluk var.

**Doğrulanmayanlar:** gerçek tarayıcı/mobil görünümü denenmedi. Yerel `server-evidence.json` A07 makbuzlarının kısaltılmış metadata kopyasını içeriyor; tam imported shader graph orada bulunmuyor. Dolayısıyla gerçek Blender graph'ındaki alpha link/threshold düğümleri yeniden doğrulanmadı ve ilave importer sapması kesin dışlanmadı. Hatalı MASK tercihinin ilk hangi export aşamasında oluştuğu da bilinmiyor. IOR/roughness/transmission için fiziksel değer uydurulmadı.

**En küçük sonraki kapsam:** root önce cam görünümünün korunması için bu iki kaydı ayrı düzeltmeye alma veya hold'da bırakma kararını versin. Düzeltme seçilirse yalnız bu iki ID için opak/cam bölgeleri ayıran ve alpha/transparency semantiğini açıkça tarifleyen yeni incelenmiş spec gerekir. Sadece cutoff düşürmek, tüm materyali OPAQUE/BLEND yapmak veya renderer'ı global değiştirmek gerekçelendirilmiş çözüm değildir. Önce bu teşhis üzerinden kapsam seçilmeli; şimdi hiçbir asset değiştirilmedi.

## Saat: SOLIMO işareti ve aday bölgeler

Saat tek mesh/primitive/material kullanıyor. **Marka image-1'de:** material0 → pbrMetallicRoughness.baseColorTexture(texture0) → EXT_texture_webp.source1. Image adı `B076VG6LF3_Base_Color.png` olsa da gerçek MIME/payload **WebP**, 2048×2048, RGB; alpha255. Image-0 aynı materyalin texture1 metallicRoughness haritası ve o da WebP. Normal/emissive image yok; markayı taşıyan başka image slot saptanmadı. Saatte alphaMode yazılmamış (etkin OPAQUE); cam hold'larıyla aynı sorun değil.

| Harita | Gömülü payload SHA256 |
|---|---|
| image-1 baseColor, marka var | `99c61baa6a67befa76da692d2de4a5ef962c4efd0fc321f138f4ba5966dd73bf` |
| image-0 packed MR, marka izi yok | `3ebd9cbe649b3c19eea15c392a61317f6332c0a129bc753a5dbc56a36b581a2e` |

Koordinatlar özgün **2048×2048 dokuda**, sol üst başlangıçlı, `[x1,y1,x2,y2)`:

| Aday | image | Dikdörtgen | Kapsam |
|---|---:|---|---|
| CLOCK-BRAND-COMBINED | 1 | **[886,318,1092,385)** | SOLIMO ve soldaki marka ikonu birlikte |
| CLOCK-ICON-ALTERNATIVE | 1 | [886,318,929,385) | İkon; combined yerine alternatif |
| CLOCK-WORD-ALTERNATIVE | 1 | [933,350,1092,384) | Sözcük; combined yerine alternatif |

Bunlar **onay değil**, padding içeren adaylardır. Birleşik bölge ile iki alt bölge aynı anda uygulanacak üç maske değildir. Kaynak fotoğraf/render piksel koordinatlarıyla karıştırılmamalı. Beyaz piksel kontrolünün bounding box'ı [891,323,1086,380), 2723 piksel; ikon [891,323,924,380), yazı [938,355,1086,379). Eşik sadece okunabilir işaretin yerini destekleyen ölçümdür; anti-aliasing veya bütün marka sınırları için otomatik düzenleme maskesi kabulü değildir.

MR haritasında birleşik aday bölge ve padding'i çevreleyen [884,316,1096,388) kontrol alanındaki **15264 pikselin tamamı RGB=[254,77,0]**; burada yazı/ikon kopyası veya relief izi yok. MR bağı roughness G ve metallic B kanallarını kullanıyor; R kanalı için ayrı occlusionTexture bağı yok. Marka silme için image-0'ı değiştirme gerekçesi bulunmadı.

**En küçük sonraki kapsam:** root tam image-1 üzerinde ikon+yazı bölgelerini görsel doğrulasın. Ardından yalnız bu image ve onaylanan bölge için yeni incelenmiş marka temizleme spec hazırlanabilir. Ahşabın yatay çizgileri korunmalı; önceki A05 düz median/ring yaklaşımı saate otomatik kalite onayı değildir. Geometri/accessor/node/material/sampler/UV ve image-0 baytları aynı kalmalı; dış decoded piksel farkı sıfır, yeni payload/GLB hash'leri ve yeni numeric/render/mobile kanıtları gerekir. Önceki AC/fan dikdörtgen onayları bu saat için yetki sağlamaz.

## Gerçek kontroller ve sınırlar

Çalıştırılan işlemler: `cat/sed/rg` ile görev, ilgili önceki A05 belgeleri ve mevcut renderer/loader kodunun salt okunur incelenmesi; `python3 -B - <<'PY'` ile stdlib GLB JSON/BIN, kimlik ve SHA256 okuması; mevcut `/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B - <<'PY'` ile image çıkarımı, Pillow 12.3.0 / NumPy 2.5.4 alpha/UV/bileşen/piksel analizi ve named JSON üretimi; `view_image` ile değişmemiş dokular/fotoğraflar/mevcut evidence görüntülerinin görsel incelenmesi. Yeni script, dependency veya test aracı eklenmedi.

Son kontrol: 3/3 GLB ve 3/3 kaynak fotoğraf hash'i değişmedi; dokuz çıkarılmış image payload'u kaynağın bufferView baytlarıyla birebir eşit. JSON yeniden ayrıştırıldı, tam üç benzersiz ID ve pending hold/import_ready:false durumları doğrulandı; `git diff --check` ve iki yeni raporda whitespace kontrolü geçti. Ağ, SSH, Docker, sunucu/service, ücretli model, A01/A03/A04/A06 yürütmesi, commit/push ve asset/image düzenlemesi yok.

JSON'daki bütün ölçümler tanı amaçlıdır. Üç hold kaldırılmadı; bu rapor yeni accepted/import-ready manifest veya root onayı üretmez. Mobile GLB'ler bu üç primary girdisine dahil olmadığından byte/görünüm analizi yapılmadı. Sonraki asset değişikliği ayrı incelenmiş spec ve root kararı gerektirir.

## Root follow-up — 2026-10-26

Root independently rechecked all recorded source-artifact/GLB hashes and diagnostic flags, raw GLB
material modes/factors and full decoded alpha histograms with existing Sharp. These corroborate the
MASK/cutoff diagnosis; no browser or physical-optics approval is added. Root chooses a separate,
two-ID MASK→BLEND experiment for architect review (`A-08d-glass-alpha-experiment.md`); holds stay open.

Root also viewed the full unmodified clock image1 and confirms the combined proposed rectangle
[886,318,1092,385) covers the icon/wordmark for a future specifically reviewed repair. This is region
confirmation only; no pixels were changed, no old AC/fan approval was transferred, and the clock
hold/import gate remains open. Preserve the horizontal wood grain in any later proposed fill.
