# Renoda — AI yerleşim kalitesi: teşhis ve plan (1. çıktı)

**Tarih:** 10 Kasım 2026 · **Girdi:** `AI-PLACEMENT-QUALITY-PROBLEM-SPEC-TR.md` · **Worktree:** `/Users/utkukaya/renoda/senior-project-ai-chat`, branch `feat/ai-chat` (push yok).
**Ayrıntılı kanıtlar:** `docs/tasks/ai/AI-27-review/` (pipeline-map.md, solver.md, pipeline.md, results.json, SVG'ler) ve `docs/tasks/ai/AI-27-interior-design-rulebook.md`.

> Not (şeffaflık): Bu spec'ten önce aynı gün branch'e yerleşimle ilgili 3 kod commit'i girdi: `993e3222` (oturma grubu yamaları), `ed32e96e` (hayalet engel düzeltmesi), `5d0bbe7f` (bağlı olmayan oturma kalıbı üreteci). Hiçbiri push/deploy edilmedi; baseline bunlarla ve bunlar olmadan (geri alınmış hâliyle) ölçülecek, gerekirse geri alınır.

## 1. İki akışın uçtan uca haritası (özet; tam hâli `pipeline-map.md`)

| Aşama | A. Rearrange (`PLACE_ONLY` + `allowMoveManual`, pin yok) | B. Sıfırdan (`FULL_ROOM`) |
|---|---|---|
| Arayüz → API | Sohbet kartı / AI paneli → `propose.service.ts` (kota, `design.place`) | AiForm → aynı servis |
| İhtiyaç/ürün seçimi | **Atlanır** (brief, slot, aday, seçim yok) | Brief → slot planı → aday sorgusu → A4 seçim (LLM); **A4 oda ölçüsünü ve diğer slotları görmez** |
| Model ilişkileri (A5) | Tek LLM çağrısı: duvar, bölge, kime bakar | Aynı |
| İlişki dönüştürme | `effective.ts`, `groups.ts`, `livingPair.ts` modelin ilişkilerini yeniden yazar | Aynı; mevcut eşyalar `fixed` (taşınamaz) |
| Yerleşim | `solve.ts`: eşya eşya açgözlü arama (büyük taban alanı önce), en fazla ~6 yeniden çözüm + `coffeeFront` + koltuk-TV düzeltmesi | Aynı + onarım LLM çağrısı + nötr tur |
| Sert kontroller | `validateScene` BLOCK, açıklık erişimi (0,6 m), fiyatsız ürün | Aynı |
| Önizleme/uygulama | AiReview → apply | Aynı |

Mevcut korumalar: deterministik solver, çakışma/kapı açılışı/erişim ızgarası doğrulaması, ürün ve fiyat uydurmama, kota ve onaysız değişiklik yok, prompt injection koruması.

## 2. Sabitlenmiş örnek ve baseline durumu

- **Var:** Tek bir başarısız salon (`ai-rearrange-living.json`, 4,8×5,6 m, TV ünitesi, kanepe, ikili kanepe, berjer, sehpa, halı, kapı, pencere) ve kullanıcının elle yaptığı hedef düzen (`golden.svg`).
- **Eksik:** Modelin gerçek ilişki cevabı kaydedilmemiş (tahminle tekrar oynatıldı). B akışından hiç sabit örnek yok. Önizleme ile uygulanan sahnenin aynı olup olmadığı doğrulanmadı. Katalogda ürün ön yönü/orijin denetimi yapılmadı.
- **Baseline yok.** Faz 0'ın amacı bu.

## 3. Kök nedenler

### Kanıtlı (deney/kodla doğrulandı)
1. **Hayalet engel (A, yüksek etki):** Taşınacak eşyalar yerleşene kadar eski yerinde engel olarak kalıyordu (`solve.ts` ~1566). Kanıt: aynı cevapla sehpa oda merkezinden 1,92 m (A) vs 0,67 m (B). `ed32e96e` ile düzeltildi; A, B ile aynı pozları veriyor.
2. **Tek tip oturma grubu (A+B, yüksek):** Solver grup düzeni (U/L/karşılıklı) kavramına sahip değil; en büyük kanepe çapa olup TV'ye bakmak zorunda. Hedef U düzeni bu modelle üretilemiyor (hedef düzen mevcut metriklerde solver çıktısından **kötü** puan alıyor).
3. **Ölçütler yanlış sıralıyor (A+B, yüksek):** `cohesion` ve odak kontrolü sadece en büyük kanepeye bakıyor; U düzenleri cezalandırılıyor. Kalite ölçümü (`quality.ts`) üretimde hiç çalışmıyor, sadece eval'de.
4. **Pencere kuralları tutarsız (A+B, orta):** Pencere, merkez noktasından "yürüme hedefi" sayılıyor (`walkway.ts:46-49`); solver/pipeline bunu sert, editör uyarı sayıyor. Denizlikten yüksek koltuk pencere duvarına 0,12 m'den yakınsa BLOCK. Spec 3.1 ile çelişir (pencere önü yüksekliğe/işleve göre değerlendirilmeli; yürüme hedefi giriş/balkon gibi kullanılan açıklıklar).
5. **İlişki çıktısı kaydedilmiyor (gözlemlenebilirlik):** Kötü sonuçlar tekrar üretilemiyor; teşhis tahmine dayanıyor.

### Hipotez (henüz kanıt yok)
6. B'de seçilen ürünlerin birbirine ve odaya ölçü uyumsuzluğu (A4 odayı görmüyor) yerleşim başarısızlığını artırıyor.
7. LLM'in duvar/bölge seviyesinde geometri kararı vermesi gürültü üretiyor; kod sonradan düzeltmeye çalışıyor (koltuk-TV düzeltmesi, onarım çağrısı).
8. Bazı katalog ürünlerinde ön yön/orijin hatası olabilir.
9. Önizleme ile uygulama arasında fark olabilir.
10. Yatak/yemek/çalışma grupları da benzer şekilde eşya eşya bozuluyor (salon dışında örnek yok).

## 4. Seçenekler

| | Kapsam | Fayda | Risk | Maliyet/süre | Gerileme riski |
|---|---|---|---|---|---|
| **S1 Düzelt** | Hayalet engel + pencere kuralları + metrik düzeltmesi | Rearrange'da temiz L düzeni; hedef U yok | Düşük | 1-2 gün | Düşük |
| **S2 Katmanlı revizyon (önerilen)** | Gruplar kod tarafından kalıpla (archetype) yerleşir; LLM üst düzey plan (bölgeler, odak, kalıp tercihi) verir; solver kalan eşyalar; `validateScene` filtre; yeni kalite puanı aday seçer | Grup düzeyinde iç mimar mantığı, açıklanabilir, hızlı (kalıp üretimi ~0,1 s) | Orta: kalıp kapsamı, düzensiz odalar | Faz başına 1-3 gün, toplam ~2 hafta | Orta, bayrak + benchmark ile kontrol |
| **S3 Yeniden yazım** | Tüm pipeline/solver | Belirsiz | Yüksek | Haftalar | Yüksek |

## 5. Önerilen yaklaşım: S2

- **Model:** Kullanıcı niyeti, ürün seçimi, bölge/odak/kalıp tercihi ("U mu L mi, TV hangi duvarda"), açıklamalar. Koordinat ve açı vermez.
- **Kod:** Grupların geometrisi (kalıp + kural kitabı ölçüleri), kalan eşyalar (mevcut solver), sert kontroller (mevcut validator), aday puanlama ve seçim, "yerleşemedi/iyileşmedi" raporu.
- Gerekçe: Kanıtlı nedenlerin (2, 3) kaynağı grup kavramının yokluğu; mevcut validator/erişim ızgarası/aday üretici sağlam ve korunur. Kalıp üretecinin ilk adayı gerçek sert kontrollerden kural değişikliği olmadan geçti.

## 6. Aşamalar (her biri ayrı doğrulanır, bayrakla geri alınabilir)

**F0 — Ölçüm altyapısı ve baseline (kod değişikliği yalnız ölçüm amaçlı)**
- Ham aşama kaydı (LLM cevapları dahil) + `AI_CAPTURE_LAYOUT_DIR` yerelde açık.
- Benchmark: her akış için ≥10 sahne (dar/geniş salon, yatak odası, karma, kısmen dolu, düzensiz geometri, balkon, içe/dışa kapı, sığmayan ürün). Sabit model cevaplarıyla çevrimdışı tekrar oynatma.
- Üstten kroki sayfası + "doğrudan kullanılabilir / küçük düzeltme / kullanılamaz" insan değerlendirmesi.
- Zorunlu geçiş koşulları (spec §6) otomatik kontrol.
- Kabul: Baseline tablosu (akış, oda türü, sahne bazında). **Durma:** Benchmark gerçek kullanım hatalarını yansıtmıyorsa F1'e geçilmez.
- Ücretli canlı baseline (gerçek modelle bir tur, tahmini ~1-3 $) ancak onayla.

**F1 — Kural tutarlılığı**: Yürüme hedefleri = kapı/balkon; pencere önü yüksekliğe göre; odak ölçütü "TV'ye en iyi bakan koltuk". Kabul: hedef düzen sert kontrolleri geçer, baseline'da gerileme yok.

**F2 — Salon oturma kalıpları, yalnız rearrange (bayrakla)**: Kalıp üreteci `validateScene` ile filtrelenir, ortak kural modülünü kullanır. Kabul: rearrange salon sahnelerinde insan değerlendirmesi ve puan iyileşir, sert ihlal yok, iyi örneklerde gerileme yok. Geri dönüş: bayrak kapat.

**F3 — Yatak, yemek, çalışma kalıpları** (aynı kalıp ve kabul).

**F4 — Sıfırdan akış**: Seçim sonrası grup-uyum kontrolü (ürünler birlikte sığıyor mu), kalıplar yeni ürünlere de uygulanır; sığmayan ürün için gerekçeli alternatif önerisi.

**F5 — Temizlik**: Benchmark gereksiz olduğunu gösteren yamalar (koltuk-TV düzeltmesi, `livingPair`, fazla yeniden çözüm katmanları) kaldırılır.

## 7. İlk ölçülebilir iş ve sizden gerekenler

**İlk iş:** F0 — 10+10 sahnelik benchmark, ham kayıt, kroki sayfası ve baseline tablosu (ücretsiz, çevrimdışı).

**Sizden gereken kararlar/veriler:**
1. Ücretli canlı baseline için bütçe onayı (öneri: tek seferde ≤3 $).
2. İnsan değerlendirmesini kim yapacak (siz/ekip; mümkünse mimari bilgisi olan biri).
3. Gerçek başarısız örnekler: her iki akıştan kayıtlı sahneler (kaydı açtıktan sonra yeniden denemeniz yeterli).
4. Baseline sonrası hedef başarı oranı ve kabul edilebilir maliyet/gecikme artışı.
5. Bugünkü 3 commit (`993e3222`, `ed32e96e`, `5d0bbe7f`) baseline ölçülene kadar tutulsun mu, geri mi alınsın?
