# A-09c — SAM oda görselleri hazırlığı (2026-10-26)

Hazırlık tamamlandı; sunucuda dosya oluşturulmadı/değiştirilmedi, Docker veya Blender
çalıştırılmadı, commit atılmadı. A-05c ve A-09b dosyalarına dokunulmadı. Gerçek render ve
root görsel incelemesi bekliyor; `visual_pass` ve `import_ready` false kalır.

## Seçim ve kaynak kanıtı

A-08a `rows` içinden `source_kind == sam`, `in_effective_numeric_266 == true`,
`owner_drop == false`: **16 öğe**. Sayısal evren koşulu gereklidir; yalnızca diğer iki
koşul sayısal başarısız SAM adaylarını da seçer. Washer-front-white, tamamlanmış A-08b
final A-01 çıktısından; diğer 15 öğe A-06 final primary çıktılarından alınır.

`a09c-room-inputs.json` kesin primary yolunu/hash'ini, bounds'u, A-04 anchor'ını ve
oda tipini sabitler. Tam A-06 ve A-08b results.jsonl dosyalarının hash'leri de pakette
sabitlenmiştir. Wrapper bunları yeniden okuyarak her primary ve anchor bağlantısını
kontrol eder. Washer'ın supplemental contract yolu/hash'i sabitlenmiş A-08b sonuç
satırının lineage alanından alınır. Diğer anchor'lar hash'i sabit cohort contracts
ile karşılaştırılır. Seçimdeki tüm mevcut anchor'lar FLOOR'dur.

Salt okunur `ssh ulas@ai-server` ile yalnızca `~/catalog-assets` ve
`~/seed-fixtures/gen_fixture.py` okundu. 16 gerçek primary dosyasının SHA256 değeri
paketle eşleşti; tümünde extensionsUsed/Required boş. Decode ara GLB'si gerekmiyor.
Kaynak fotoğraflar okunmadı veya pakete alınmadı.

Fixture referansı SHA256:
`1592d55fcedd372035de3d88159fb0354f81c831a27f28a82bb5345d43e6b250`.
Room WallPaint/Tile/OakFloor/StoneFloor/MatteWhite/Worktop renkleri ve roughness,
world rengi/gücü, iki area ışığının enerji/ölçek oranları, AgX kontrastı,
-0.3 exposure, 35 mm kamera ve 96 CPU sample fixture üreticisinden alınmıştır.
Çözünürlük 1600×1200'e çıkarılmıştır. Kamera sekiz bounds köşesinin %8 kenar
payıyla kadraja girdiğini kontrol eder; mikrodalga kadrajına tezgâh da dahildir.

İki küvet bathroom corner, iki tuvalet bathroom floor, sekiz büyük mutfak cihazı
kitchen floor, iki mikrodalga kitchen counter, iki çamaşır makinesi laundry floor
kullanır. Yeni renderer basin türlerini de bathroom floor olarak eşler.
Mikrodalgalarda FLOOR anchor korunur; SURFACE ipucu sahnede 90 cm yüksekliğinde
tezgâh olarak uygulanır. GLB ve içe alınmış model transformları sabit tutulur;
zemin, duvar ve tezgâh model bounds'una göre kurulur. Veri transform apply,
model export veya blend save yoktur. Sahne kutuları yalnızca düz prosedürel
Renoda malzemeleridir; dış texture kullanılmaz.

## Dosyalar ve sabit hash'ler

Aşağıdaki yedi çalışma dosyası root tarafından bağımsız incelenip aynı yeni dizine
hazırlanmalıdır: `/home/ulas/catalog-assets/a09-20261026/tools-reviewed-sam-room-v1/`.
Bu hazırlık sırasında sunucuya hiçbir dosya yüklenmemiştir.

| Dosya | SHA256 |
|---|---|
| `tools/catalog-assets/run-a09c.py` | `6b6caa6ad768a80886048629884f861d281696b63f3c3f86e0bd666b25a50fc8` |
| `tools/catalog-assets/render-sam-room.py` | `c6a7fb50e56a82c2865e82d0da8fecfa70ec5d34a32c810f2a698d9824242cd5` |
| `tools/catalog-assets/render-evidence.py` (mevcut, değiştirilmedi) | `2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632` |
| `tools/catalog-assets/create-a09c-qa.py` | `2888da6caf66deba1e102f67b6417e1e683ce96bb0cc16924f84f4715958e74b` |
| `tools/catalog-assets/a09c-room-inputs.json` | `d63035e917b9872c65b281b2481d8dab222025c47c659dd905e2d20f82372bed` |
| `docs/tasks/mobile/A-08a-evidence-reconciliation.json` | `eb4983fdb196ca8f16a526b98446314185a63b3ed71d0180aa3c65327db29664` |
| `docs/tasks/mobile/A-04-cohort-contracts-approved.jsonl` | `9ae0aa59614a94bf1cc7577f55ab8463a86bff5a0b5208a74337b48f2e8cf15a` |

Renderer, mevcut material/image doğrulamalarını içeren render-evidence helper'ını
kullanır; helper değiştirilmemiştir. Üç tool hash'i wrapper içinde literal sabittir;
wrapper'ın kendi hash'i yukarıdaki bağımsız inceleme pinidir. Tüm girdilerden beklenen
hash'ler tutulur; çıktı öncesinde, her render öncesi/sonrasında ve finalde yeniden
kontrol edilir. Symlink, yol kaçışı, mevcut çıktı dizini ve hash uyuşmazlığı reddedilir.

## Root çalıştırma komutu — burada çalıştırılmadı

İncelenmiş yedi dosya yukarıdaki dizine aynı basename'lerle konduktan ve pinned
Blender image sunucuda önceden mevcut olduktan sonra sunucuda:

```sh
python3 -B -u /home/ulas/catalog-assets/a09-20261026/tools-reviewed-sam-room-v1/run-a09c.py \
  --reconciliation /home/ulas/catalog-assets/a09-20261026/tools-reviewed-sam-room-v1/A-08a-evidence-reconciliation.json \
  --contracts /home/ulas/catalog-assets/a09-20261026/tools-reviewed-sam-room-v1/A-04-cohort-contracts-approved.jsonl
```

Çıktı yalnızca yeni `/home/ulas/catalog-assets/a09-20261026/sam-room-v1/`
dizinine yazılır: `<id>/room.png`, `<id>/scene.json`, `<id>/receipt.json`, item log'ları
ve `SUMMARY.json`. Mevcut/yarım dizinle devam edilmez. Başarılı summary 16 receipt,
`success:true`, `complete:true`, `all_originals_unchanged:true` içermelidir.
Receipt: source/image/renderer SHA256, 1600×1200 boyutlar, scene kind, anchor,
SURFACE hint, scene hash, `CC0-1.0`, `Renoda` ve bekleyen review durumu.

Image:
`renoda/blender:4.2.3@sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163`.
`--pull=never`, network none, read-only rootfs, read-only source/tool mounts,
2 CPU, 2 GiB RAM, 128 PID, 256 MiB tmpfs; tek seferde bir renderer.
Her öğe 900 saniye timeout; timeout/kesintide rastgele verilmiş container adıyla
stop, gerekirse kill uygulanır. Hata summary'ye yazılır; başarısız run QA'ya alınmaz.
Gerçek render süresi ve görünümü henüz doğrulanmadı.

## Yerel QA contact sheet

Root tamamlanmış `sam-room-v1` dizinini yerel
`/private/tmp/keyif-a09c-review/sam-room-v1` altına aldıktan sonra:

```sh
/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B \
  tools/catalog-assets/create-a09c-qa.py \
  --root /private/tmp/keyif-a09c-review/sam-room-v1 \
  --output /private/tmp/keyif-a09c-review/contact-sheet.png
```

1600×1480, 4×4 sheet; tüm 16 kimlik, scene kind/anchor ve image hash prefix'i görünür.
Summary başarı/count/tool hash'leri, receipt hash'leri, source/image/scene hash'leri,
receipt alanları ve decode edilmiş PNG boyutları doğrulanır. Kaynak server path'leri
receipt'te korunur; görseller yerel kopyadan okunur. Sheet ve JSON yeniyse yazılır;
sheet kendi başına görsel kabul vermez. Root tam çözünürlüklü PNG'leri de incelemelidir.

## Yerel doğrulama

Yeni `test_a09c_rooms.py`: 12 sentetik test; tam preflight, seçim, drop/duplicate,
scene mapping, literal pinler, receipt/boyutlar, path/symlink, sonradan değişen kaynak,
container sınırları, exclusive output, timeout/named stop/kill, 16 öğeli başarılı
summary ve QA hash reddi. Gerçek Docker/Blender/SSH testlerde kullanılmaz.

```sh
/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B \
  -m unittest discover -s tools/catalog-assets -p 'test_*.py' -v
node --test tools/catalog-assets/test_*.mjs
```

Sonuç: **141/141 Python**, **119/119 Node** testi geçti; hata/skip yok.
Python testleri detector-data venv ile çalıştırıldı. AST, whitespace, handoff tool
hash eşleşmesi ve `git diff --check` kontrolleri geçti.

Mobil uygulama dosyaları/dependency'leri değiştirilmedi; Expo/pnpm uygulama
build kontrolleri bu araç değişikliği için çalıştırılmadı.
