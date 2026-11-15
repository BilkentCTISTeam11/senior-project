# OC-09 S1 — capture advice texts, for the owner's reading

Status: draft texts (2026-11-15). The owner reads every Turkish sentence before the release that shows them to
vendors (`OC-09-review-ui.md` D8, "Release gate"). Nothing here is shown anywhere yet: the judge and the pre-check
are switched off for vendors.

**Source of truth:** `packages/scene-schema/src/captureAdviceTexts.tr.json` and `.en.json`. This file is a copy for
reading; a change is made in the JSON files (then `pnpm --filter @keyif/scene-schema build`), not here. The web and
the phone both take the texts from that package.

Rules the texts follow (owner answer 4 and plan rule 12; the package test checks them): short and direct, polite
plural ("…yeniden çekin."), no exclamation mark, no dash as punctuation, no number, no score, no flaw name, no model
name. A sentence never quotes a button or a menu of the app.

## Advice sentences

Shown to a vendor as a list under a scan or a pre-check. When an entry names a part of the product, the part is
shown as a small label after the sentence ("Bölüm: kulp"), not inside it.

| Key | tr | en |
| --- | --- | --- |
| `RESHOOT_MORE_LIGHT` | Ürünü daha aydınlık bir ortamda yeniden çekin. | Shoot the product again with more light. |
| `RESHOOT_SOFTER_LIGHT` | Sert ışık parlama ve gölge bırakmış; daha yumuşak ışıkta yeniden çekin. | Hard light left glare and shadows; shoot again in softer light. |
| `RESHOOT_SIDE_PASS` | Eksik kalan yüz de görünecek şekilde yeniden çekin. | Shoot again so that the missing side is seen too. |
| `RESHOOT_SLOWER` | Görüntü bulanık; telefonu daha yavaş hareket ettirerek yeniden çekin. | The images are blurred; shoot again moving the phone more slowly. |
| `RESHOOT_CLEAR_SURROUNDINGS` | Zemin, duvar veya yandaki eşyalar modele karışmış; ürünün çevresini boşaltıp yeniden çekin. | The floor, the wall or nearby items got into the model; clear the space around the product and shoot again. |
| `REMOVE_ITEMS_ON_PRODUCT` | Ürünün üstündeki eşyaları kaldırın. | Remove the items on the product. |
| `ADD_CLOSEUP` | Yakın çekim fotoğraf ekleyin. | Add a close-up photo. |
| `USE_PHOTO_ROUTE` | Bu ürün telefonla taramaya uygun değil; fotoğraflarından model hazırlanması için ekibimize başvurun. | This product does not suit a phone scan; ask our team for a model made from its photos. |
| `MORE_LIGHT` | Ortam karanlık; ışığı artırın. | The room is dark; add light. |
| `LEFT_SIDE_DARK` | Ürünün sol tarafı karanlık; o tarafı aydınlatın. | The left side of the product is dark; light that side. |
| `RIGHT_SIDE_DARK` | Ürünün sağ tarafı karanlık; o tarafı aydınlatın. | The right side of the product is dark; light that side. |
| `AGAINST_WALL_USE_FIXED_MODE` | Ürün duvara dayalı; taramaya başlarken bunu belirtin. | The product stands against a wall; say so when you start the scan. |
| `CLEAR_SURROUNDINGS` | Ürünün çevresini boşaltın. | Clear the space around the product. |
| `CHECK_SIZE` | Girdiğiniz ölçüler fotoğraftaki oranlara uymuyor; genişlik, derinlik ve yüksekliği kontrol edin. | The size you entered does not match the proportions in the photo; check the width, depth and height. |
| `PHOTO_NOT_FRONTAL` | İlk fotoğraf ön yüzü tam karşıdan göstermiyor; ölçü karşılaştırılamadı. Ön yüzü tam karşıdan çekin. | The first photo is not a straight view of the front, so the size could not be compared. Shoot the front straight on. |

`USE_PHOTO_ROUTE` names no route of the app and points to the team (orchestrator's choice 1 on the rev 2 questions,
until the photo route opens beyond the owner's store).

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
| `route.PHOTO` | Bu ürün telefonla taramaya uygun görünmüyor; model için ekibimize başvurun. | This product does not look suited to a phone scan; ask our team for a model. |
| `route.EITHER` | Bu ürün telefonla taranabilir veya fotoğraftan modellenebilir. | This product can be scanned with the phone or modelled from photos. |

`route.PHOTO` follows the same choice as `USE_PHOTO_ROUTE`. The two can appear in one card (the route sentence above
the advice list), so they are worded differently.

## Why a scan cannot work (scan blockers)

| Key | tr | en |
| --- | --- | --- |
| `blocker.THIN_PARTS` | İnce parçalar (çubuk, tel, ince ayak) taramada kaybolur. | Thin parts (rods, wire, slim legs) are lost in a scan. |
| `blocker.SEE_THROUGH` | Arkası görünen örgü veya delikli yüzeyler taranamaz. | See-through weave or perforated surfaces cannot be scanned. |
| `blocker.MIRROR` | Ayna yüzeyler taramayı bozar. | Mirror surfaces break a scan. |
| `blocker.CHROME` | Krom ve parlak metal yüzeyler taramayı bozar. | Chrome and polished metal break a scan. |
| `blocker.HIGH_GLOSS` | Çok parlak (lake) yüzeyler taramayı bozar. | High-gloss (lacquer) surfaces break a scan. |

## Photo slot labels

| Key | tr | en |
| --- | --- | --- |
| `slot.FRONT` | Ön | Front |
| `slot.DIAGONAL_LEFT` | Sol çapraz | Left diagonal |
| `slot.DIAGONAL_RIGHT` | Sağ çapraz | Right diagonal |
| `slot.SIDE` | Yan | Side |
| `slot.BACK` | Arka | Back |
| `slot.CLOSEUP` | Yakın çekim | Close-up |

## Differences from the table in `OC-09-review-ui.md` D8

| Key | Spec table | Here | Why |
| --- | --- | --- | --- |
| `RESHOOT_SIDE_PASS` (tr) | Eksik kalan yüzü de görecek şekilde yeniden çekin. | Eksik kalan yüz de görünecek şekilde yeniden çekin. | "görecek" has no clear subject (who sees?); "görünecek" says the side must be visible |
| `USE_PHOTO_ROUTE` (tr) | …fotoğraflarıyla model için ekibimize başvurun. | …fotoğraflarından model hazırlanması için ekibimize başvurun. | "fotoğraflarıyla model için" reads as a fragment |
| `USE_PHOTO_ROUTE` (en) | …ask our team for a model from its photos. | …ask our team for a model made from its photos. | same meaning, clearer |
| `route.PHOTO` | (open) | its own, shorter sentence | so that it does not repeat `USE_PHOTO_ROUTE` word for word in one card |

## Points for the owner's reading

1. `AGAINST_WALL_USE_FIXED_MODE` says "taramaya başlarken bunu belirtin" without naming the control, because the
   phone's label for it is not fixed yet. If the scan screen gets a fixed label, the sentence can name what to do.
2. `band.NEEDS_WORK` "Geliştirilebilir" is neutral; "Düzeltilmesi gerekir" would be stronger.
3. `blocker.SEE_THROUGH` "Arkası görünen örgü" (a woven surface one can see through, as on the string chair).
