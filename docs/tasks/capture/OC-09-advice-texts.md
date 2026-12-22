# OC-09 S1 — capture advice texts, for the owner's reading

Status: draft texts, third pass (2026-11-15, after the review of the second). The owner reads every Turkish sentence before the release that shows
them to vendors (`OC-09-review-ui.md` D8, "Release gate"). The judge and the pre-check are switched off for vendors,
so their sentences are not shown to a vendor yet. The closed-side flag's sentence (`SIDE_NOT_SHOT`, owner-approved
2026-11-15) does not depend on that switch: it is shown whenever the worker's flag gives it.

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
| `RESHOOT_SIDE_PASS` | Ürünün bir yüzü eksik çıkmış; o yüzü de gösterecek şekilde yeniden çekin. | A side of the product came out incomplete; shoot again so that this side shows too. |
| `RESHOOT_SLOWER` | Model bulanık çıkmış; telefonu daha yavaş hareket ettirerek yeniden çekin. | The model came out blurred; shoot again moving the phone more slowly. |
| `RESHOOT_CLEAR_SURROUNDINGS` | Zemin, duvar veya yandaki eşyalar modele karışmış; kadraja yalnız ürünü almaya çalışarak yeniden çekin. | The floor, the wall or nearby items got into the model; shoot again with as little else in the frame as you can. |
| `REMOVE_ITEMS_ON_PRODUCT` | Ürünün üstündeki, ürüne ait olmayan eşyaları kaldırın. | Remove the items on the product that are not part of it. |
| `ADD_CLOSEUP` | Bir bölüm bulanık çıkmış; yeniden çekerken o bölüme yaklaşıp daha uzun çekin. | One part came out blurred; when you shoot again, move closer to that part and stay on it longer. |
| `USE_PHOTO_ROUTE` | Bu ürünün modeli fotoğraflarından hazırlanabilir; bunun için ekibimize başvurun. | A model of this product can be made from its photos; ask our team for it. |
| `MORE_LIGHT` | Ürün görüntüde karanlık görünüyor; ışığı artırın. | The product looks dark in the image; add light. |
| `LEFT_SIDE_DARK` | Görüntüde ürünün sol tarafı karanlık; o tarafı aydınlatın. | In the image the left side of the product is dark; light that side. |
| `RIGHT_SIDE_DARK` | Görüntüde ürünün sağ tarafı karanlık; o tarafı aydınlatın. | In the image the right side of the product is dark; light that side. |
| `AGAINST_WALL_USE_FIXED_MODE` | Ürünün her yanı çekilemiyor; ulaşabildiğiniz yanlarını çekin. | Not every side of the product can be shot; shoot the sides you can reach. |
| `CLEAR_SURROUNDINGS` | Yandaki eşyaları kadraja olabildiğince az alın. | Keep nearby items out of the frame as far as you can. |
| `CHECK_SIZE` | Girdiğiniz ölçüler görüntüdeki oranlara uymuyor; genişlik, derinlik ve yüksekliği kontrol edin. | The size you entered does not match the proportions in the image; check the width, depth and height. |
| `PHOTO_NOT_FRONTAL` | İlk fotoğraftan ölçü karşılaştırılamadı; ilk fotoğrafta ön yüzün tamamını tam karşıdan çekin. | The size could not be compared from the first photo; in the first photo, shoot the whole front straight on. |
| `SHOOT_BLURRED` | Bu çekimin fotoğraflarının çoğu bulanık; telefonu daha yavaş hareket ettirerek yeniden çekin. | Most photos of this shoot are blurred; shoot again moving the phone more slowly. |
| `TAKE_CLOSEUP` | Bu bölüm çekimin fotoğraflarında seçilemiyor; yakından bir fotoğrafını çekin. | This part cannot be made out in the photos of the shoot; take a photo of it from close up. |
| `SIDE_NOT_SHOT` | Ürünün bir tarafı çekilmemiş görünüyor; modelde o taraf doğru olmayabilir. O tarafı da çekebiliyorsanız yeniden çekin. | One side of the product seems not to have been shot; the model may not be right on that side. If you can shoot that side too, shoot again. |

When each is given (from `apps/api/src/capture-ai/judge-prompt.ts`, `precheck-prompt.ts`, `precheck-rules.ts`,
`leave-check-rules.ts` and `apps/api/src/assets/closed-side-review.ts`):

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
  also covers box-like products). It says the action only (ask the team for a model from the photos); the reason is
  `route.PHOTO`'s, so the two do not repeat when they stand in one card. It names no route of the app
  (orchestrator's choice 1).
- `MORE_LIGHT` (pre-check): the product as a whole is too dark to see its surfaces. The pre-check also runs on the
  first frames of a scan, so the sentence says "görüntüde" (in the image), not "fotoğrafta".
- `LEFT_SIDE_DARK` (pre-check): the left side of the product, as seen in the image, is much darker than the rest.
- `RIGHT_SIDE_DARK` (pre-check): the right side of the product, as seen in the image, is much darker than the rest.
- `AGAINST_WALL_USE_FIXED_MODE` (pre-check): the product stands against a wall or in a corner, or is built in, so
  nobody can walk around it. The phone has no control for this; the sentence asks the vendor to go around as far as
  possible and promises nothing about the sides that are not seen.
- `CLEAR_SURROUNDINGS` (pre-check): other objects touch the product or stand so close that they would end up in a scan.
- `CHECK_SIZE` (code): the front face's width over height in the first image (a photo, or a scan's first frame) is
  more than 20 % away from the declared size.
- `PHOTO_NOT_FRONTAL` (code): the size was not compared because the first photo gave no reading of the front (not
  frontal, not the front, or the front face not wholly in the photo).
- `SHOOT_BLURRED` (leave check, code): right after a scan, most of the kept scan photos are too blurred to read the
  product's surfaces. No model has been made yet, so it speaks of the photos, not of a model (`RESHOOT_SLOWER` does).
- `TAKE_CLOSEUP` (leave check, code): a part the product visibly has (handle, leg, edge or surface) is not sharp or near
  enough in any kept scan photo; at most two, each with its part label. It asks for a photo of that part now, not for a
  new shoot (`ADD_CLOSEUP` does). Until the phone can take that photo (OC-06 06f) the sentence is shown as text.
- `SIDE_NOT_SHOT` (closed-side flag, code; OC-07 07e): given by the worker's closed-side flag, when the phone reports
  no completed scan pass or the file shows a closed side much coarser and plainer than its opposite. It is withheld on a
  repair child whose repair added a back panel when the flag is the phone's alone (that panel is the side the camera
  never saw). It promises no repair. Shown on the web model page and on the phone's status screen.

The two leave-check sentences were read and approved by the owner on 2026-11-15 (OC-00 rule 25 (b)).
The `SIDE_NOT_SHOT` sentences: owner-approved 2026-11-15.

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
| `band.NEEDS_WORK` | Geliştirilmeli | Needs work |
| `band.GOOD` | İyi | Good |

## Route proposal of a pre-check

| Key | tr | en |
| --- | --- | --- |
| `route.SCAN` | Bu ürün telefonla taranabilir. | This product can be scanned with the phone. |
| `route.PHOTO` | Bu ürün için telefonla tarama önerilmiyor. | A phone scan is not recommended for this product. |
| `route.EITHER` | Bu ürün telefonla taranabilir. | This product can be scanned with the phone. |

No route sentence names the photo route. `route.EITHER` is the same sentence as `route.SCAN`: a vendor whose
product scans fine is not steered to the team. `route.PHOTO` is given for box-like products as well as for products
a scan cannot capture, so it says "not recommended", not "cannot", and it says the reason only: the action (ask the
team) is `USE_PHOTO_ROUTE`'s, which stands under it in the same card.

## Why a scan cannot work (scan blockers)

| Key | tr | en |
| --- | --- | --- |
| `blocker.THIN_PARTS` | İnce parçalar (çubuk, boru, tel, ip, çıta) taramada kaybolur. | Thin parts (rods, tubes, wire, cord, slats) are lost in a scan. |
| `blocker.SEE_THROUGH` | Arkası görünen yüzeyler (örgü, hasır, file, delikli panel, cam) taramada eksik çıkar. | See-through surfaces (open weave, cane, mesh, perforated panels, glass) come out incomplete in a scan. |
| `blocker.MIRROR` | Ayna yüzeyler taramayı bozar. | Mirror surfaces break a scan. |
| `blocker.CHROME` | Parlak metal yüzeyler (krom gibi) taramayı bozar. | Polished metal surfaces (such as chrome) break a scan. |
| `blocker.HIGH_GLOSS` | Çok parlak yüzeyler (lake, cilalı taş) taramayı bozar. | High-gloss surfaces (lacquer, polished stone) break a scan. |

The examples in brackets are the ones the pre-check's prompt names for each blocker. No blocker says that a
product "cannot be scanned": the scan button stays and the proposal is "not recommended".

## Photo slot labels

| Key | tr | en |
| --- | --- | --- |
| `slot.FRONT` | Ön | Front |
| `slot.DIAGONAL_LEFT` | Sol ön çapraz | Front left diagonal |
| `slot.DIAGONAL_RIGHT` | Sağ ön çapraz | Front right diagonal |
| `slot.SIDE_LEFT` | Sol yan | Left side |
| `slot.SIDE_RIGHT` | Sağ yan | Right side |
| `slot.BACK` | Arka | Back |
| `slot.BACK_DIAGONAL_LEFT` | Sol arka çapraz | Back left diagonal |
| `slot.BACK_DIAGONAL_RIGHT` | Sağ arka çapraz | Back right diagonal |
| `slot.TOP` | Üst | Top |
| `slot.BOTTOM` | Alt ve ayaklar | Bottom and feet |
| `slot.CLOSEUP` | Yakın detay | Close detail |
| `slot.SIDE` | Yan | Side |

## What to shoot for each photo slot (OC-10a part 11)

One sentence under each slot of the vendor's "model from photos" page.

| Key | tr | en |
| --- | --- | --- |
| `slotHint.FRONT` | Ürünün ön yüzünü tam karşıdan, tamamı görünecek şekilde çekin. | Shoot the front of the product straight on, with all of it in the frame. |
| `slotHint.DIAGONAL_LEFT` | Ürünü sol ön köşesinden, önü ve sol yanı birlikte görünecek şekilde çekin. | Shoot from the front left corner, so that the front and the left side both show. |
| `slotHint.DIAGONAL_RIGHT` | Ürünü sağ ön köşesinden, önü ve sağ yanı birlikte görünecek şekilde çekin. | Shoot from the front right corner, so that the front and the right side both show. |
| `slotHint.SIDE_LEFT` | Ürünün sol yanını tam karşıdan çekin. Sol, ürüne önden bakınca solda kalan taraftır. | Shoot the left side straight on. Left is the side on your left when you face the front. |
| `slotHint.SIDE_RIGHT` | Ürünün sağ yanını tam karşıdan çekin. Sağ, ürüne önden bakınca sağda kalan taraftır. | Shoot the right side straight on. Right is the side on your right when you face the front. |
| `slotHint.BACK` | Ürünün arka yüzünü tam karşıdan çekin. | Shoot the back of the product straight on. |
| `slotHint.BACK_DIAGONAL_LEFT` | Arkası ve sol yanı birlikte görünsün. Sol, ürüne önden bakınca solda kalan taraftır. | The back and the left side both show. Left is the side on your left when you face the front. |
| `slotHint.BACK_DIAGONAL_RIGHT` | Arkası ve sağ yanı birlikte görünsün. Sağ, ürüne önden bakınca sağda kalan taraftır. | The back and the right side both show. Right is the side on your right when you face the front. |
| `slotHint.TOP` | Ürünün üst yüzünü yukarıdan çekin. | Shoot the top of the product from above. |
| `slotHint.BOTTOM` | Ayakları ya da ürünün altını çekin. | Shoot the feet or the underside of the product. |
| `slotHint.CLOSEUP` | Dokuyu, deseni ve kulp gibi küçük parçaları yakından çekin. | Shoot the texture, the pattern and small parts such as a handle from close up. |
| `slotHint.SIDE` | Ürünün bir yanını tam karşıdan, tamamı görünecek şekilde çekin. | Shoot one side of the product straight on, with all of it in the frame. |

## Points for the owner's reading

1. **"ekibimize başvurun" and the plan quota.** `USE_PHOTO_ROUTE` sends the vendor to the team for a model from
   photos. That request has a monthly quota per plan (`apps/api/src/bootstrap/plans.ts:91-119`), so a vendor who has
   used it up cannot follow the advice this month. Two options: (a) add "paketinizdeki hak kadar" to the sentence
   ("…bunun için, paketinizdeki hak kadar, ekibimize başvurun."), or (b) accept the sentence as it is. Not changed
   now; the owner decides.
2. `USE_PHOTO_ROUTE` is true only while the team's request is how a vendor gets a model from photos; when the photo
   route opens to vendors it changes, and `route.EITHER` may then name both ways again.
3. `band.NEEDS_WORK` is "Geliştirilmeli", to match the English "Needs work".
4. The phone's own scan texts address the vendor with "sen" ("dolaş", "tut"); these use "siz" (owner answer 4).
