# OC-09 S1 — capture advice texts, for the owner's reading

Status: draft texts, second pass (2026-11-15). The owner reads every Turkish sentence before the release that shows
them to vendors (`OC-09-review-ui.md` D8, "Release gate"). Nothing here is shown to a vendor yet: the judge and the
pre-check are switched off for vendors.

**Generated from** `packages/scene-schema/src/captureAdviceTexts.tr.json` and `.en.json`, which are the source of
truth. A change is made in the JSON files (then `pnpm --filter @keyif/scene-schema build`) and the tables below are
updated to match; the package test "docs/tasks/capture/OC-09-advice-texts.md ... holds exactly these texts"
(`captureAdvice.test.ts`) fails while a row here differs from the JSON or a key is missing. The web and the phone
both take the texts from that package.

Rules the texts follow (owner answer 4 and plan rule 12; the package test checks them): short and direct, polite
plural ("…yeniden çekin."), no exclamation mark, no dash as punctuation, no number, no score, no flaw name, no model
name. A sentence never quotes a button or a menu of the app, never names the photo route (a vendor cannot open it
today) and asks only for what a vendor can do today.

## Advice sentences

Shown to a vendor as a list under a scan or a pre-check. When an entry names a part of the product, the part is
shown as a small label after the sentence ("Bölüm: kulp"), not inside it. The middle column of the table after this
one says when each sentence is given.

| Key | tr | en |
| --- | --- | --- |
| `RESHOOT_MORE_LIGHT` | Ürünü daha aydınlık bir ortamda yeniden çekin. | Shoot the product again with more light. |
| `RESHOOT_SOFTER_LIGHT` | Sert ışık modelde parlama veya gölge bırakmış; daha yumuşak ışıkta yeniden çekin. | Hard light left glare or shadows on the model; shoot again in softer light. |
| `RESHOOT_SIDE_PASS` | Ürünün bir yüzü eksik çıkmış; çevresinde daha fazla dolaşarak yeniden çekin. | A side of the product came out incomplete; shoot again going further around it. |
| `RESHOOT_SLOWER` | Model bulanık çıkmış; telefonu daha yavaş hareket ettirerek yeniden çekin. | The model came out blurred; shoot again moving the phone more slowly. |
| `RESHOOT_CLEAR_SURROUNDINGS` | Zemin, duvar veya yandaki eşyalar modele karışmış; ürünün çevresini boşaltıp yeniden çekin. | The floor, the wall or nearby items got into the model; clear the space around the product and shoot again. |
| `REMOVE_ITEMS_ON_PRODUCT` | Ürünün üstündeki, ürüne ait olmayan eşyaları kaldırın. | Remove the items on the product that are not part of it. |
| `ADD_CLOSEUP` | Bir bölüm bulanık çıkmış; yeniden çekerken o bölüme yaklaşıp daha uzun çekin. | One part came out blurred; when you shoot again, move closer to that part and stay on it longer. |
| `USE_PHOTO_ROUTE` | Bu ürün için telefonla tarama önerilmiyor; fotoğraflarından model hazırlanması için ekibimize başvurun. | A phone scan is not recommended for this product; ask our team for a model made from its photos. |
| `MORE_LIGHT` | Ürün fotoğrafta karanlık görünüyor; ışığı artırın. | The product looks dark in the photo; add light. |
| `LEFT_SIDE_DARK` | Fotoğrafta ürünün sol tarafı karanlık; o tarafı aydınlatın. | In the photo the left side of the product is dark; light that side. |
| `RIGHT_SIDE_DARK` | Fotoğrafta ürünün sağ tarafı karanlık; o tarafı aydınlatın. | In the photo the right side of the product is dark; light that side. |
| `AGAINST_WALL_USE_FIXED_MODE` | Ürünün çevresinde tam dolaşılamıyor; görünmeyen yüzler sonradan kapatılır, ulaşabildiğiniz kadar dolaşın. | Nobody can walk all the way around the product; the sides that are not seen are closed afterwards, so go around it as far as you can. |
| `CLEAR_SURROUNDINGS` | Ürünün çevresini boşaltın. | Clear the space around the product. |
| `CHECK_SIZE` | Girdiğiniz ölçüler fotoğraftaki oranlara uymuyor; genişlik, derinlik ve yüksekliği kontrol edin. | The size you entered does not match the proportions in the photo; check the width, depth and height. |
| `PHOTO_NOT_FRONTAL` | İlk fotoğraftan ölçü karşılaştırılamadı; ilk fotoğrafta ön yüzün tamamını tam karşıdan çekin. | The size could not be compared from the first photo; in the first photo, shoot the whole front straight on. |

When each is given (from `apps/api/src/capture-ai/judge-prompt.ts`, `precheck-prompt.ts` and `precheck-rules.ts`):

- `RESHOOT_MORE_LIGHT` (judge): the model or one side of it is dark, or its texture is blurred as dim light leaves it.
- `RESHOOT_SOFTER_LIGHT` (judge): hard highlights or hard-edged shadows are painted into the model's surface.
- `RESHOOT_SIDE_PASS` (judge): a side a customer will see is missing, thin or full of holes because the camera did not
  go far enough around. Never for the back of a product that stands against a wall.
- `RESHOOT_SLOWER` (judge): blur and soft, melted shapes all over the model, as fast camera movement leaves them.
- `RESHOOT_CLEAR_SURROUNDINGS` (judge): floor, wall or neighbouring objects are fused to the model.
- `REMOVE_ITEMS_ON_PRODUCT` (judge and pre-check): things that are not the product stand, lie or hang on it, or were
  scanned with it.
- `ADD_CLOSEUP` (judge): one small part or a patterned surface came out melted or blurred while the rest is good. A scan
  vendor cannot add a photo, so the sentence says how to shoot that part again. The part label may be absent.
- `USE_PHOTO_ROUTE` (judge: scanning cannot work for this product; pre-check: the proposal is the photo route, which
  also covers box-like products). It names no route of the app and points to the team (orchestrator's choice 1).
- `MORE_LIGHT` (pre-check): the product as a whole is too dark in the photos to see its surfaces.
- `LEFT_SIDE_DARK`, `RIGHT_SIDE_DARK` (pre-check): that side of the product, as seen in the photo, is much darker.
- `AGAINST_WALL_USE_FIXED_MODE` (pre-check): the product stands against a wall or in a corner, or is built in, so
  nobody can walk around it. The phone has no control for this; it asks the vendor to go around as far as possible
  and the server closes the unseen sides.
- `CLEAR_SURROUNDINGS` (pre-check): other objects touch the product or stand so close that they would end up in a scan.
- `CHECK_SIZE` (code): the front face's width over height in the first photo is more than 20 % away from the declared
  size.
- `PHOTO_NOT_FRONTAL` (code): the size was not compared because the first photo gave no reading of the front (not
  frontal, not the front, or the front face not wholly in the photo).

## Part labels

| Key | tr | en |
| --- | --- | --- |
| `part.HANDLE` | kulp | handle |
| `part.LEG` | ayak | leg |
| `part.EDGE` | kenar | edge |
| `part.SURFACE` | yüzey | surface |
| `part.BACK` | arka | back |
| `part.TOP` | üst | top |
| `part.FRONT` | ön | front |

## Band (the only summary a vendor sees; never the score)

| Key | tr | en |
| --- | --- | --- |
| `band.RESHOOT` | Yeniden çekim önerilir | Re-shoot recommended |
| `band.NEEDS_WORK` | Geliştirilebilir | Needs work |
| `band.GOOD` | İyi | Good |

## Route proposal of a pre-check

| Key | tr | en |
| --- | --- | --- |
| `route.SCAN` | Bu ürün telefonla taranabilir. | This product can be scanned with the phone. |
| `route.PHOTO` | Bu ürün için telefonla tarama önerilmiyor; model için ekibimize başvurun. | A phone scan is not recommended for this product; ask our team for a model. |
| `route.EITHER` | Bu ürün telefonla taranabilir; dilerseniz model için ekibimize de başvurabilirsiniz. | This product can be scanned with the phone; you can also ask our team for a model. |

`route.PHOTO` and `route.EITHER` follow the same choice as `USE_PHOTO_ROUTE`: no sentence names the photo route.
`route.PHOTO` is given for box-like products as well as for products a scan cannot capture, so it says "not
recommended", not "cannot". It can appear in one card with `USE_PHOTO_ROUTE` (the route sentence above the advice
list), so the two are worded differently.

## Why a scan cannot work (scan blockers)

| Key | tr | en |
| --- | --- | --- |
| `blocker.THIN_PARTS` | İnce parçalar (çubuk, boru, tel, ip, çıta) taramada kaybolur. | Thin parts (rods, tubes, wire, cord, slats) are lost in a scan. |
| `blocker.SEE_THROUGH` | Arkası görünen yüzeyler (örgü, hasır, file, delikli panel, cam) taranamaz. | See-through surfaces (open weave, cane, mesh, perforated panels, glass) cannot be scanned. |
| `blocker.MIRROR` | Ayna yüzeyler taramayı bozar. | Mirror surfaces break a scan. |
| `blocker.CHROME` | Parlak metal yüzeyler (krom gibi) taramayı bozar. | Polished metal surfaces (such as chrome) break a scan. |
| `blocker.HIGH_GLOSS` | Çok parlak yüzeyler (lake, cilalı taş) taramayı bozar. | High-gloss surfaces (lacquer, polished stone) break a scan. |

The examples in brackets are the ones the pre-check's prompt names for each blocker.

## Photo slot labels

| Key | tr | en |
| --- | --- | --- |
| `slot.FRONT` | Ön | Front |
| `slot.DIAGONAL_LEFT` | Sol çapraz | Left diagonal |
| `slot.DIAGONAL_RIGHT` | Sağ çapraz | Right diagonal |
| `slot.SIDE` | Yan | Side |
| `slot.BACK` | Arka | Back |
| `slot.CLOSEUP` | Yakın çekim | Close-up |

## Points for the owner's reading

1. `USE_PHOTO_ROUTE`, `route.PHOTO`, `route.EITHER` send the vendor to "ekibimiz". That is true only while the 3D
   support request is how a vendor gets a model from photos; when the photo route opens to vendors these three change.
2. `band.NEEDS_WORK` "Geliştirilebilir" is neutral; "Düzeltilmesi gerekir" would be stronger.
3. `AGAINST_WALL_USE_FIXED_MODE` is long because it has to say both why and what to do; a shorter form would be
   "Ürünün çevresinde ulaşabildiğiniz kadar dolaşın."
4. The phone's own scan texts address the vendor with "sen" ("dolaş", "tut"); these use "siz" (owner answer 4).
