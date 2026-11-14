# CV2-16 — Vendor image / 3D rights clause: draft

Status: DRAFT for owner and lawyer review. Owner decision 2026-11-14: draft the missing vendor-terms rights clause
([CV2-16 plan](CV2-16-catalogue-completion-plan.md), "Vendor-terms rights clause" in section 0b and "Vendor uploads" in
the promotion rules: *promotion waits for the owner's rights clause*).

**This is a drafting aid, not legal advice.** The Turkish text in Part 2 is written so that a lawyer can edit it. Nothing
here is an asserted legal conclusion. Every statute named is a pointer for the lawyer to verify, including whether it
applies at all, in which version, and whether a different law is the right one.

---

## Part 1. Cover note (owner and lawyer)

### 1.1 What the clause is for
1. Renoda stores vendor product photos and 3D models (GLB, USDZ, scans). It will display them, convert them (for
   example GLB to USDZ for AR), generate thumbnails, run quality checks and compute **derived data** (similarity or
   embedding vectors, geometry statistics) so products can be shown, matched and placed in rooms.
2. Without a written grant, Renoda has no clear right to do these things, and the vendor has not promised it owns what
   it uploads. The clause gives Renoda a narrow licence and gets the vendor's warranty and a clean takedown route.
3. It is the gate in the CV2-16 plan: vendor uploads are not promoted into the public catalogue until it is accepted.
   (Renoda-curated and open-licence assets are not affected; the plan notes it does not block W1 to W4.)

### 1.2 What it deliberately does NOT do
- It does **not** let Renoda use vendor content to **train** generative or recognition models. That is a separate,
  optional, default-NO consent (Article 8 and decision Q5), mirroring the existing optional TRAINING consent for users
  ([`training/tr/v1.md`](../../../packages/legal/documents/training/tr/v1.md)).
- It does not transfer ownership of anything. The licence is non-exclusive; the vendor keeps its rights and may sell
  the same content elsewhere.
- It does not let originals leave Renoda's storage (no handing originals to third parties, no use in marketing outside
  the vendor's listing, no resale). Third-party processors used only for hosting or delivery (storage and CDN) are
  named as a category; the lawyer must confirm how to describe them. No external generative service receives
  vendor originals under this clause.
- It does not make Renoda the seller. Sales and returns stay between vendor and customer (the e-commerce position is for
  the lawyer; see pointers below).
- It does not cover personal data of the vendor's own staff or end users. That stays under the KVKK Aydınlatma Metni
  ([`privacy/tr/v1.md`](../../../packages/legal/documents/privacy/tr/v1.md)).
- It does not decide governing law, jurisdiction, liability caps or penalty amounts: those are bracketed placeholders.

### 1.3 Questions for the owner (each with a recommended default)
1. **Licence retention after removal.** How long may Renoda keep backups and caches after the vendor removes a listing?
   *Default:* originals and derived files deleted from live storage within **30 days**; encrypted backups roll off within
   **90 days**; records of the licence and takedown (not the content) kept as evidence for the limitation period the
   lawyer names.
2. **Deletion deadline for derived vectors** (embeddings, geometry statistics) when the vendor removes content or leaves.
   *Default:* **30 days** from removal, same clock as originals; one sweep job, with a log entry per deletion.
3. **Vendor attribution.** Should the vendor's company name be displayed beside its products and on any 3D
   preview or AR view? *Default:* **yes, the company name from the vendor profile is shown on the listing**; no
   attribution on derived technical data. Owner may prefer to make this per-vendor optional.
4. **Public showcase use.** May Renoda show vendor content in Renoda's own marketing (landing page, social)?
   *Default:* **no**; only inside the vendor's listing and in users' room designs that use the product. Marketing use
   would need separate written permission.
5. **Model training (opt-in).** Offer vendors a separate, optional consent to let Renoda train its own recognition,
   matching or 3D-generation models on their content? *Default:* **not offered at launch**; the clause says NO, and the
   opt-in text (Annex A) stays unpublished until the owner decides. If offered, same limits as user TRAINING: trained
   models are not retrained or deleted on withdrawal, raw data is removed from training sets, trained in-house.
6. **Warranty scope on third-party rights.** Must the vendor warrant ownership only, or ownership **or** a licence with
   the right to sublicense? *Default:* both are accepted (required for brand-supplied or manufacturer BIM files); the
   vendor must keep the licence evidence and produce it on request.
7. **Evidence the vendor must hold.** Ask for a rights declaration per upload batch (checkbox) or only at sign-up?
   *Default:* **both**: full terms at sign-up, a one-line reminder checkbox at each product and each 3D upload.
8. **Takedown timing.** Time to remove content after a valid notice. *Default:* **disable public display within 48
   hours of a complete notice**, final decision within 10 working days; owner may prefer shorter.
9. **Liability and indemnity.** Does the vendor indemnify Renoda for third-party claims over uploaded content?
   *Default:* **yes, for losses caused by a breach of the warranties**, with the cap and notice mechanics left to the
   lawyer.
10. **Existing vendors.** Do vendors who already uploaded content re-accept the clause? *Default:* **yes**; their
    existing uploads stay private (not promoted) until they accept; re-accept on every text version bump.
11. **Where the opt-in lives.** Account-level or per-product opt-in for training (if offered)? *Default:* account-level,
    withdrawable in vendor settings, applying only to content uploaded **after** the grant.

### 1.4 Where acceptance must be recorded
| # | Moment | What to record | Notes |
|---|--------|----------------|-------|
| A | Vendor sign-up / application (before the application is submitted) | Full clause accepted, text version, text hash | Gate for becoming an approved vendor; re-accept when the version changes |
| B | Product upload (single product, CSV/bulk import, photos) | Short declaration: "I hold the rights to these images under Article 3" | Needed for imports as well, one declaration per batch |
| C | 3D upload (GLB/USDZ/scan, including `vendor/products/:productId/assets/upload`) | Same declaration, plus a field for "licence or rights document" where the file is not self-made | Higher risk: manufacturer BIM models are forbidden as a library (plan Appendix A) and allowed only through vendor upload with this clause |
| D | Optional training opt-in (only if the owner offers it) | Separate grant, separate row, separate text | Never bundled with A to C |

### 1.5 How acceptance could be recorded (existing mechanisms; proposal only, nothing implemented here)
What exists today (verified in this worktree):
- `packages/legal` holds versioned Markdown under `documents/<type>/<locale>/v<n>.md`; `index.json` carries a sha256 per
  document and a `draft` flag (all current entries are `draft: true`, `effectiveAt: null`, awaiting lawyer approval);
  `scripts/generate.mjs` regenerates `index.json` and `src/documents.generated.ts`. The type union is in `src/types.ts`.
- `UserConsent` (Prisma, `user_consents`) stores `userId, type (ConsentType enum), grantedAt, withdrawnAt, textVersion,
  textSha256, locale, client`.
- `ConsentEvidence` (`consent_evidence`) is append-only: an HMAC of the user id (no e-mail, name or IP), type, version, text
  hash, locale and event (`grant`, `withdraw`, ...). It has no API read path by design; it is queried by an operator on a
  request. Policy (required versions) lives in `apps/api/src/users/consent.ts` and is surfaced in `/users/me`.
- The existing `ConsentType` already has `OBJECT_CAPTURE` for "a vendor's photos kept beside a scan", so vendor-side
  consent rows are an accepted pattern. Vendor assets upload at `apps/api/src/assets/vendor-assets.controller.ts`.

Proposal for the engineers (to be specced separately; do not treat as decided):
1. Add two document types to `packages/legal`: `VENDOR_TERMS` (this clause, mandatory) and `VENDOR_MODEL_TRAINING`
   (Annex A, optional, only if Q5 is a yes). Both start as `draft: true` like the others.
2. Add two `ConsentType` values with matching required-version entries in `consent.ts`. A (sign-up) and B/C check that an
   **active, current** `VENDOR_TERMS` row exists for the vendor's user; B/C return a clear error code otherwise, and
   promotion of vendor uploads into the public catalogue also checks it.
3. Reuse `consent_evidence` for the grant and withdraw events. **Legal point to settle:** the evidence table is
   deliberately pseudonymous (HMAC only). For a contractual acceptance the lawyer should say whether a pseudonymous hash
   plus `user_consents` (which is linked to the account and the `VendorProfile`) is enough proof, or whether the acceptance
   must also record an identified vendor, time and IP.
4. B and C are a UI checkbox per batch; the API records one evidence row per batch with the text version, not one per file.
5. Note the distinction for the lawyer: `user_consents` rows are today KVKK-style consents that can be withdrawn and are
   never a condition of service. `VENDOR_TERMS` is a **contract term**, a condition of being a vendor, so using the
   same table is a convenience, not a statement that it is a KVKK consent. Withdrawal of it means ending the vendor
   relationship or the listing (Article 9), not a free opt-out.

### 1.6 Pointers for the lawyer to verify (not conclusions)
- **KVKK, 6698**: personal data that may appear in vendor photos/scans (people, faces, number plates, interiors that
  identify a home); who is controller; the clause asks the vendor not to upload such data and to remove it on notice.
  Check cross-border transfer if any hosting or delivery processor is outside Türkiye.
- **FSEK, 5846** (Fikir ve Sanat Eserleri Kanunu): copyright and neighbouring rights in photographs and 3D models, form
  and scope of licences and transfers (including whether a non-exclusive licence needs particular written form, and
  whether the "all derived technical data" wording is specific enough to be enforceable).
- **6563, Elektronik Ticaretin Düzenlenmesi Hakkında Kanun**: role of an intermediary service provider (aracı hizmet
  sağlayıcı), notice-and-takedown expectations and any liability exemption conditions, and its implementing regulation.
  Verify whether and how Renoda is an "aracı hizmet sağlayıcı" for vendor listings.
- **6502, Tüketicinin Korunması Hakkında Kanun** and **6098 Türk Borçlar Kanunu** (general terms, "genel işlem
  koşulları", unfair terms, indemnity and liability limits, penalty clauses): relevant to the one-sided parts (Articles
  10 and 11).
- **Markalar / trademarks, 6769 SMK**: vendor content may show third-party brands or designs; the lawyer decides whether a
  separate mention is needed.
- Retention numbers, notice addresses and the dispute forum are all bracketed placeholders.

---

## Part 2. Clause text (Turkish)

> **TASLAK - avukat onayı gerekir.** Bu metin bir taslaktır; hukuki danışmanlık değildir. Köşeli parantezli yerler
> ürün sahibinin kararını veya avukatın doğrulamasını bekler. Metnin tonu, mevcut Renoda hukuk metinleriyle
> (KVKK Aydınlatma Metni, isteğe bağlı eğitim izni) uyumlu, sade Türkçe olarak yazılmıştır.

# Satıcı İçerik Hakları Şartı: görseller ve 3B modeller

**Sürüm:** v1 (taslak) · **Taraflar:** Renoda, [VERİ SORUMLUSU / İŞLETME ADI, ADRES, E-POSTA] ("**Renoda**") ve Renoda'da satıcı hesabı açan işletme veya kişi ("**Satıcı**").

Bu şart, Satıcı'nın Renoda'ya yüklediği ürün fotoğraflarının ve 3B modellerin (GLB, USDZ, tarama dosyaları ve bunlardan
türeyen dosyalar) nasıl kullanılacağını açıklar. Satıcı hesabını açarken, ürün yüklerken ve 3B model yüklerken bu şartı
kabul eder.

### 1. Tanımlar
- **İçerik:** Satıcı'nın Renoda'ya yüklediği veya bağladığı fotoğraflar, 3B modeller (GLB, USDZ, tarama dosyaları),
  dokular, açıklama metinleri ve bunlarla gelen üst bilgiler (metadata).
- **Türev veri:** İçerikten Renoda'nın ürettiği teknik veriler: benzerlik veya gömme vektörleri (embedding), geometri
  istatistikleri (boyut, yüzey sayısı, ölçek vb.), küçük resimler, AR için dönüştürülmüş dosyalar (ör. GLB'den USDZ'ye
  veya tersi), sıkıştırılmış ve boyutu değiştirilmiş kopyalar, kalite kontrol sonuçları.
- **Liste:** Satıcı'nın Renoda'da yayınladığı ürün sayfası ve ona bağlı tüm içerik.
- **Eğitim:** İçeriğin, yapay zekâ veya makine öğrenmesi modellerinin (üretici modeller, nesne tanıma, ürün eşleştirme,
  3B üretim) öğrenmesi ya da ince ayarı için kullanılması.

### 2. Renoda'ya verilen izin (lisans)
2.1. Satıcı, Renoda'ya İçerik üzerinde **münhasır olmayan, dünya çapında, devredilemez ve alt lisans verilemeyen** [avukat: alt lisans, hosting/CDN hizmet sağlayıcıları için ayrıca yazılmalı mı?] bir kullanım izni verir.
2.2. İzin yalnızca şu amaçlar içindir:
  - a) İçeriği Satıcı'nın Listesi'nde ve bu ürünü kullanan kişilerin oda tasarımlarında (3B görünüm ve AR dahil) **göstermek**;
  - b) İçeriği teknik olarak **dönüştürmek** (biçim, boyut, sıkıştırma, küçük resim, AR dosyası) ve **önbelleğe almak**;
  - c) İçeriği Renoda'nın depolama ve dağıtım altyapısında **saklamak ve sunmak**;
  - d) İçerikten **Türev veri** üretmek ve kullanmak; ürünleri eşleştirmek, benzer ürünleri göstermek, ürünü odaya
     yerleştirmek ve kaliteyi kontrol etmek için.
2.3. **Orijinal dosyalar Renoda'nın depolama alanından çıkmaz.** Renoda, orijinal içeriği üçüncü kişilere vermez, satmaz
  ve Liste dışında yayınlamaz. Yalnızca depolama ve dağıtım için kullanılan hizmet sağlayıcılar bu amaçla sınırlı olarak
  erişir. [avukat: hizmet sağlayıcıların adı veya türü, yurt dışı aktarım]
2.4. Bu izin **Liste yayında olduğu sürece** ve ardından Madde 9'da yazılan **sınırlı saklama süresi** boyunca geçerlidir.
2.5. Satıcı içeriğin sahibi olmaya devam eder. Renoda'ya mülkiyet geçmez.
2.6. [SEÇENEK, karar Q3] Renoda, Listede Satıcı'nın şirket adını gösterebilir. Renoda, içeriği kendi tanıtım
  çalışmalarında (reklam, sosyal medya) Satıcı'nın ayrı yazılı izni olmadan kullanmaz. [karar Q4]

### 3. Satıcı'nın beyan ve taahhütleri
Satıcı, her yükleme için şunları beyan ve taahhüt eder:
3.1. İçeriğin **sahibi olduğunu** veya içeriği Renoda'ya Madde 2'deki şekilde kullandırmaya yetkili olduğunu; yani
  sahip olmasa da **alt lisans verme hakkını da içeren bir lisansı** olduğunu. Üretici veya marka tarafından verilen
  3B dosyalar (BIM vb.) için lisans metni bu hakkı vermiyorsa yüklenmeyeceğini.
3.2. İçeriğin **üçüncü kişilerin haklarını** (telif, marka, tasarım, kişilik hakkı, sır niteliğindeki bilgiler)
  **ihlal etmediğini**.
3.3. İçerikte **kişisel veri bulunmadığını**: insanlar, yüzler, araç plakaları, belgeler, ekranlar, ev adresleri ve
  benzeri bilgiler. Fotoğraflarda bunlar varsa yüklemeden önce kaldıracağını veya bulanıklaştıracağını.
3.4. İçeriğin **hukuka aykırı, yanıltıcı veya zararlı** olmadığını; ürünü gerçekte olduğundan farklı göstermediğini.
3.5. Lisans veya hak sahipliğine dair belgeyi (sözleşme, üretici izni vb.) saklayacağını ve Renoda'nın makul talebi
  üzerine [5] iş günü içinde göstereceğini.

### 4. Türev veri
4.1. Türev veri, İçerik'in bir parçası gibi ele alınır: Liste kaldırıldığında ve Madde 9'daki süre dolduğunda silinir.
4.2. Türev veri **yalnızca Renoda'nın kendi sistemlerinde** üretilir ve saklanır; üçüncü kişiye verilmez. [avukat: dış
  hizmet (ör. AR dönüştürme) kullanılırsa burası değişir ve yeni sürüm ister]
4.3. Türev veri, İçerik'in yerine geçmez ve İçerik olarak yeniden oluşturulamaz biçimde tutulmaya çalışılır. Bunu
  teknik olarak her durumda garanti etmek mümkün olmayabilir. [avukat: ifade kontrolü]

### 5. Model eğitimi: varsayılan HAYIR
5.1. Renoda, İçerik'i veya Türev veriyi **hiçbir üretici ya da tanıma modelini eğitmek veya ince ayar yapmak için
  kullanmaz.** Bu şart, böyle bir izin vermez.
5.2. Bu konuda Satıcı'dan **ayrı, isteğe bağlı** bir izin istenebilir (Ek A). Bu izin bu şartın kabulünün koşulu
  değildir. Vermezsen başka hiçbir şey değişmez; Liste, AR ve diğer özellikler aynı çalışır.
5.3. Ayrı izin verilirse yalnızca izinden **sonra** yüklenen içerik kapsanır ve izin Ayarlar'dan geri çekilebilir.

### 6. Kaldırma ve bildirim
6.1. **Satıcı** içeriğini veya Listesini istediği zaman kaldırabilir (Madde 9).
6.2. **Üçüncü kişiler ve hak sahipleri**, içeriğin haklarını ihlal ettiğini düşünürse [KİM, E-POSTA] adresine bildirim
  yapabilir. Bildirim şunları içermelidir: bildiren kişinin kimliği ve iletişim bilgisi, ilgili içeriğin bağlantısı,
  hakkın sahibi olduğuna dair açıklama, ihlalin gerekçesi ve doğruluk beyanı. [avukat: 6563 ve ilgili yönetmelikteki
  bildirim usulüyle uyum]
6.3. Renoda, **eksiksiz bir bildirimi** aldıktan sonra [48 saat] içinde içeriğin herkese açık gösterimini durdurabilir
  ve Satıcı'yı bilgilendirir. Satıcı [5] iş günü içinde itiraz edebilir ve hakkını gösterebilir. Renoda [10] iş günü
  içinde karar verir.
6.4. Renoda, hakkı olmayan veya kişisel veri içeren içeriği bildirim beklemeden de kaldırabilir.
6.5. Tekrarlayan ihlallerde Renoda Satıcı hesabını [askıya alabilir veya kapatabilir]. [avukat: usul güvencesi]

### 7. Sorumluluk dağılımı
7.1. İçerik'in doğruluğu, yasalara uygunluğu ve hakları Satıcı'nın sorumluluğundadır. Renoda içeriği yüklemeden
  önce incelemekle yükümlü değildir; kalite kontrolü yalnızca teknik amaçlıdır ve hak sahipliği kontrolü sayılmaz.
7.2. Madde 3'teki beyanlardan birinin doğru çıkmaması yüzünden Renoda'ya yöneltilen üçüncü kişi taleplerinden doğan
  makul zararı (avukat ve mahkeme masrafları dahil) Satıcı [tazmin eder]. [avukat: tazmin, üst sınır, bildirim
  usulü, genel işlem koşulları denetimi]
7.3. Renoda, İçerik'i **gösterme, dönüştürme ve saklama** işlerini özenle yapar. Teknik arıza, kayıp veya sunum
  farklarından doğan sorumluluk [avukat tarafından sınırlandırılacak].
7.4. Satış, teslimat, iade ve müşteri ilişkisi Satıcı ile müşteri arasındadır. [avukat: 6563'teki aracı hizmet
  sağlayıcı konumu ve sorumluluk]

### 8. Kişisel veri
8.1. Bu şart, Satıcı çalışanlarının veya müşterilerinin kişisel verilerini işlemek için bir dayanak oluşturmaz. Bu
  veriler KVKK Aydınlatma Metni kapsamındadır.
8.2. Renoda, İçerik'te kişisel veri fark ederse içeriği kaldırabilir, Satıcı'yı bilgilendirir ve gerekirse ilgili
  kayıtları siler.

### 9. Süre, geri alma ve silme
9.1. İzin, Liste yayında olduğu sürece geçerlidir. Satıcı Listeyi veya içeriği kaldırdığında ya da hesabını
  kapattığında izin sona erer.
9.2. İzin sona erdiğinde Renoda, orijinalleri ve önbellek kopyalarını **[30] gün** içinde canlı depodan siler.
  **Türev vektörler ve geometri istatistikleri [30] gün** içinde silinir. Şifreli yedekler en geç **[90] gün** içinde
  kendiliğinden düşer. [karar Q1, Q2]
9.3. Başkasının oda tasarımında kullanılmış bir ürün için, kullanıcının tasarımı bozulmasın diye Renoda ürünün
  yerine bir ürün bilgisini ve küçük bir görseli [saklayabilir]; ancak 3B model silinir. [avukat/ürün sahibi: karar]
9.4. Renoda, lisans kabul kaydını (içerik değil) ve bildirim geçmişini yasal süre boyunca tutabilir. [avukat: süre]
9.5. Eğitim izni (Madde 5) ayrıca verilmişse ve geri çekilirse, ham veriler eğitim kümelerinden silinir; **o veriyle
  daha önce eğitilmiş modeller silinmez ve yeniden eğitilmez**. Ayrıntı Ek A'dadır.

### 10. Şartın değişmesi ve kabulün kaydı
10.1. Şartın metni sürümlüdür. Yeni sürümde Satıcı yeniden kabul eder; kabul edilene kadar yeni yüklemeler yayına
  alınmaz ve mevcut içerik herkese açık listeye alınmaz. [karar Q10]
10.2. Renoda, kabulün zamanını, metnin sürümünü ve özetini (hash) kaydeder.

### 11. Uygulanacak hukuk ve uyuşmazlık
11.1. Bu şart [Türk hukukuna] tabidir; uyuşmazlıklarda [YETKİLİ MAHKEME / İCRA DAİRELERİ] yetkilidir. [avukat]
11.2. Metnin bir hükmü geçersiz sayılırsa diğerleri geçerli kalır. [avukat]

**Yasal dayanak notu (avukat doğrulayacak, taslak):** 6698 sayılı KVKK, 5846 sayılı Fikir ve Sanat Eserleri Kanunu,
6563 sayılı Elektronik Ticaretin Düzenlenmesi Hakkında Kanun, 6098 sayılı Türk Borçlar Kanunu ve ilgili yönetmelikler.
Bu listede yer almak, ilgili kanunların bu metne uygulanacağı anlamına gelmez; uygulanıp uygulanmadığını avukat belirler.

### Ek A. Model eğitimi izni (isteğe bağlı, ayrı, yalnızca ürün sahibi sunmaya karar verirse yayınlanır)
> **TASLAK - avukat onayı gerekir.** Kullanıcılar için olan [eğitim izni metni](../../../packages/legal/documents/training/tr/v1.md) örnek alınmıştır.

**Renoda'nın yapay zekâ modellerini geliştirmesine yardım et (isteğe bağlı)**

Yüklediğin fotoğrafların ve 3B modellerin, Renoda'nın kendi modellerini (nesne tanıma, ürün eşleştirme, 3B model
üretimi) eğitmek için kullanılmasına izin verebilirsin.
- **Bu izin tamamen isteğe bağlıdır.** Vermezsen Satıcı hesabını ve tüm özellikleri aynı şekilde kullanırsın.
- **Hangi içerik:** yalnızca bu izin açıkken yüklediğin içerik. Daha önce yüklenenler kullanılmaz.
- **Nerede eğitiliyor:** Renoda'nın kendi bilgisayarında; üçüncü taraf hizmet sağlayıcılar kullanılmaz. Bu değişirse yeni
  metin sürümü yazılır ve yeniden izin istenir.
- **Geri çekersen:** ham dosyalar eğitim kümelerinden silinir; **bu içerikle önceden eğitilmiş modeller silinmez ve
  yeniden eğitilmez.** Eğitilmiş bir modelden belirli bir içeriği çıkarmak teknik olarak mümkün değildir. Bunu bilerek
  izin ver.
- **Geri çekme:** izni Ayarlar'dan istediğin zaman geri çekebilirsin. Diğer izinlerini etkilemez.
