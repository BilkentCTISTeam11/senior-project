# OC-40: free capture and the photo labels

Owner's complaint (2026-12-22, a real iPhone): the instructions do not see what he does, say illogical things and get stuck; the
app does not always know which side it shoots; labels such as back diagonal and top are missing. He approved the design below, not
the exact wording: every sentence is in §7. No release switch. Supersedes the shot order and prompts of OC-12 §20-23 and OC-37 §9.

## 1. Why it got stuck

- One planned view at a time (10°, 10 cm, aim 12°); everything else the vendor shot was "wrong" until a 20 s fallback.
- A turn the phone could not follow (round, square or symmetric product) was taken as the vendor walking: every photo got the
  same side, and the "already taken" rule then stopped the automatic shutter.
- A photo needed an absolute sharpness of 100. A plain, matt product never reaches it.
- An exposure of 1/30 s, an ordinary room, was called too dark.
- The top and the second side were labelled close-up, and the server refuses to read a colour from a close-up.

## 2. The screen follows

- **Free order.** A photo is taken by itself when tracking is good, the phone is steady, there is light, the whole product is in the
  frame, the picture is sharp *for this product* (half of what the camera showed in the last 6 s, at most 100) and the view is new.
- **New** means 15° away or 1.35 times nearer or farther than every counted photo, at most two of one named view, 24 good ones in all (34
  with the blurred). When the turn is not known: the product looks different (an 8×8 brightness grid over its own rectangle), or the
  phone's place changed, and 2.5 s passed. A side nobody can name never stops the shutter.
- While the vendor's hands turn the product nothing is taken: it must rest 1 s, compared with everything seen in that second, so a
  slow turn counts too. A turn the phone follows is waited for however long: its yaw kept going one way for 2 s, or the look changes
  with it. A yaw that only jitters, or a merely restless picture, is waited for at most 6 s.
- A view whose photo comes out blurred is tried three times.
- **No silent stop.** Where no photo will come by itself although nothing is wrong, the line says what works (`only_press`, `at_rest`,
  `full` in §7): after the 24, after three blurred tries, for a handled product that looks the same from every side (or, with the turn
  unknown, after 8 s of the same look: a very dark product), and during a long turn.
- ARKit has 5 s to answer for a photo; then the preview picture is stored instead, or the photo fails with its code.
- **Deklanşör** always takes one, except while the measure lines are up or tracking is lost (the native host has no frame then). A
  press within 0.5 m of the product's box, with the product not wholly in the frame, is a close detail; further away such a photo
  has no side and the vendor is asked.
- **Text only for a real problem**: tracking lost, too fast, too dark, does not fit, not in the frame, blurred. Too near counts
  as not fitting, and that line also says that Deklanşör works. It shows after 1 s
  (0.6 s too fast, 2 s blurred), stays at least 1.5 s and goes 0.7 s after the problem ends. Otherwise there is no line. The host's
  own steps (floor, tap, measure lines) and a failed photo, with its code, keep theirs. After three
  failures in a row the shutter waits for a press and its line stays until then.
- **Nothing ends or holds the capture**: "Bitir" is the vendor's, from the first photo. "Çekilmedi" is gone from the screen.
- One button remains: "Ürün yerinden oynamaz" (back: "Ürünü çevirebilirim"). It is the certain way for a fixed product: its views
  come from the phone's place alone and its back is not listed.

All thresholds are assumptions to be set on a phone (D6).

## 3. Which side a photo shows

**A side is named only on evidence.** The phone names one only when all of these hold; otherwise the photo is unlabelled and asked:

- *The turn is measured*: the host has a reference, is not lost and not ambiguous, and measured this photo itself. A live pass that
  cannot be measured makes the turn lost. If the reference only starts at a later photo, the front is unknown.
- *The front is known.* The first tap is made in front of the product. Every later lock (another tap, "Tekrar dene", a resume or an
  added photo without the draft's front, "Ürünü çevirebilirim") only faces the phone: unknown. Only the answer "Ön" or
  "Arka" about a measured photo names the front (within 30° of a side of the box), and with it every measured photo of that lock. A
  side or diagonal answer labels its own photo only: left and right are easily mixed up.
- A product seen to move after "Doğru" and before the first photo has an unknown front too.
- "Ürün yerinden oynamaz" keeps the turn known at that moment; with it unknown the front is unknown.
- *The product was wholly in the frame.*
- *Top*: at least 60° over the top face's own middle, with more of the top showing than of the sides. From 50° up to that the vendor
  is asked: the top or that side. *Bottom*: only from the vendor or a sure AI, never from a phone held low.

The vendor's answer, then the phone's estimate while the turn is known, then the AI's face. The AI is trusted only for front, back,
top and bottom at 0.8 or more; its left and right were at chance level (OC-14). Phone and a sure AI in conflict, or neither
knowing: no label. The vendor is then asked "which side?" with up to ten buttons (the eight views round it, the top and the bottom) for 15 s while the shutter goes on (it stands before "does not fit" and "not in the frame", which never
end in a tight room); an answer labels the
photo it was asked about, even when the next one is taken meanwhile. Without an answer the photo is unlabelled in the review grid. The grid preselects only labelled photos. Each view is kept on the phone per capture
(`captureViews.ts`), because the manifest has no word for a diagonal and is not changed. It is saved
after every photo and answer, so an app closed by iOS loses nothing. A frame without a saved view gets one only from a sure AI face, or
from a front, top or diagonal it was taken for: a `side` target was also a back diagonal's.

**AI calls.** Vendor build: 0 before, 0 now, so there the phone and the vendor decide. Test build: one naming call as before, then at
most 10 single-photo calls a capture (counted across resumes), only for a new or unknown view (before: every photo, up to 22). No new endpoint.

## 4. The checklist

All eleven labels, ticked when taken; for a fixed product or one against a wall without the back views (fixed: nor the underside).
Under it one quiet suggestion, and a line once the server's minimum is met. The server's minimum is unchanged: three photos with a
front, one front diagonal and one side. Missing views are named in the grid; only that minimum holds "Yükle".

## 5. Labels: old to new

Left and right are those of a person who stands in front and faces the product.

| Stored value | Turkish | Before |
|---|---|---|
| `FRONT` | Ön | the same |
| `DIAGONAL_LEFT`, `DIAGONAL_RIGHT` | Sol ön çapraz, Sağ ön çapraz | "Sol çapraz", "Sağ çapraz" |
| `SIDE_LEFT`, `SIDE_RIGHT` | Sol yan, Sağ yan | one `SIDE`; the second side was `CLOSEUP` |
| `BACK` | Arka | the same |
| `BACK_DIAGONAL_LEFT`, `BACK_DIAGONAL_RIGHT` | Sol arka çapraz, Sağ arka çapraz | none |
| `TOP` | Üst | `CLOSEUP` |
| `BOTTOM` | Alt ve ayaklar | none |
| `CLOSEUP` | Yakın detay | "Yakın çekim" |
| `SIDE` | Yan | still accepted and shown; no longer offered |

- No stored set is changed and there is no migration. An older app that sends `SIDE` or `CLOSEUP` works as before. A set satisfies the
  side requirement with any of `SIDE`, `SIDE_LEFT`, `SIDE_RIGHT`. A back diagonal does not count as a front one.
- Only `CLOSEUP` is refused for reading a colour. That holds on every prompt version. Older sets keep their wrong `CLOSEUP`.
- **Agent wording.** Prompt version `sc-5h` tells the agent in words what each photo shows. Versions up to `sc-5g` are byte-identical (hash
  tests). It is not the default: at the release set `PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-5h`.
- **Deploy the server before the new app**: an older server refuses the new values.

## 6. Also removed

Every request to walk round the product or to clear or move things, also in the older scan flow, the measurement's failure card and
the shared advice texts (§7). With the planned capture went its replay gate (`replay-capture.ts`); `replay-recording.ts` stays and now
reports photos, views, prompts and how many photos the minimum took.

Android and iPhones without LiDAR do not have this screen. They get the new labels and texts; nothing else changed there.

## 7. New and changed sentences


**Phone** (keys under `objectCapture`)

| Key | Before (TR) | Now (TR) | Now (EN) |
|---|---|---|---|
| `review.intro` | En çok 12 fotoğraf seç ve her birinin görünümünü işaretle. Ön, bir çapraz ve yan gerekli. | En çok 12 fotoğraf seç ve her birinin görünümünü işaretle. Ön, bir ön çapraz ve bir yan gerekli. | Choose up to 12 photos and mark each one's view. A front, a front diagonal and a side are required. |
| `skeleton.failed.too_few_aligned` | Kareler birleşmedi. Ürünü bırak, etrafında yürüyerek birkaç kare daha çek. | Kareler birleşmedi. Birbirine yakın açılardan birkaç kare daha çek. | The shots did not line up. Take a few more from angles close to each other. |
| `skeleton.failed.no_depth` | Derinlik okunamadı; ışığı artır, etrafında yürüyerek kare ekle. | Derinlik okunamadı; ışığı artırıp birkaç kare daha çek. | The depth could not be read; add more light and take a few more shots. |
| `skeleton.failed.action.more` | Etrafında yürüyerek kare ekle | Birkaç kare daha çek | Take a few more shots |
| `guided.vendorFormNote` | Ürünün etrafında dolaşabilir ya da ürünü çevirebilirsin. Bitirince yüklenecek fotoğrafları sen seçersin. | Ürünü istediğin sırayla çek. Telefon uygun anlarda kendisi çeker; Deklanşör'e basarak sen de çekebilirsin. Ürün dönüyorsa önünde çevir, dönmüyorsa önünden çekebildiğin yanlarını çek. Bitirince yüklenecek fotoğrafları sen seçersin. | Shoot the product in any order. The phone takes photos by itself when it can; you can also press Shutter. If the product can be turned, turn it in front of you; if not, shoot the sides you can reach from the front. When you finish, you choose the photos to upload. |
| `guided.turn.fixed` | (new) | Ürün yerinden oynamaz | It stays where it is |
| `guided.turn.turnable` | (new) | Ürünü çevirebilirim | I can turn the product |
| `guided.views.last` | (new) | Son çekilen: {{view}} | Last photo: {{view}} |
| `guided.views.lastUnknown` | (new) | Son çekilen: tarafı belli değil | Last photo: side not known |
| `guided.views.suggest` | (new) | İstersen sıradaki: {{view}} | Next, if you like: {{view}} |
| `guided.views.spoken` (VoiceOver) | (new) | Çekildi: {{taken}}. Eksik: {{missing}}. | Taken: {{taken}}. Missing: {{missing}}. |
| `guided.views.enough` | (new) | Gerekli fotoğraflar tamam. İstediğin zaman Bitir'e basabilirsin. | The needed photos are in. You can press Finish whenever you like. |
| `guided.views.question` | (new) | Son fotoğraf hangi taraf? Sol: ürüne önden bakınca solda kalan taraf. Seçmeden de çekebilirsin. | Which side is the last photo? Left: on your left when you face the front. You can also just go on. |
| `guided.prompts.tracking` | telefonu yavaşça gezdir | Telefon yerini bulamıyor. Yavaşça gezdir. | The phone cannot find its place. Move it slowly. |
| `guided.prompts.slow_down` | daha yavaş | Telefon çok hızlı hareket ediyor. Yavaşla. | The phone is moving too fast. Slow down. |
| `guided.prompts.more_light` | ışık yetersiz | Ortam karanlık. Işığı aç. | It is dark here. Turn the light on. |
| `guided.prompts.find_floor` | zemini göster | Önce zemini göster. | First show the floor. |
| `guided.prompts.pick_product` | ürüne dokun | Ürünün önüne geç ve ürüne dokun. | Stand in front of the product and tap it. |
| `guided.prompts.find_product` | ürünü kadraja al | Ürün aranıyor. Ürünü kadraja al. | Looking for the product. Bring it into the frame. |
| `guided.prompts.back` | biraz geri | Ürün kadraja sığmıyor. Biraz uzaklaş ya da Deklanşör'e bas. | The product does not fit the frame. Move back a little, or press Shutter. |
| `guided.prompts.reframe` | ürünü kadrajda tut | Ürün kadrajda değil. | The product is not in the frame. |
| `guided.prompts.steady` | sabit tut | Görüntü bulanık. Telefonu sabit tut. | The picture is blurred. Hold the phone still. |
| `guided.prompts.still_failed` | kare kaydedilemedi ({{code}}); Deklanşör'e basıp tekrar dene | Fotoğraf kaydedilemedi ({{code}}). Deklanşör'e basıp tekrar dene. | The photo was not stored ({{code}}). Press Shutter to try again. |
| `guided.prompts.blurred` | bulanık çıktı; biraz daha sabit tut | Son fotoğraf bulanık çıktı. İstersen yeniden çek. | The last photo came out blurred. Take it again if you like. |
| `guided.prompts.only_press` | (new) | Telefon şu an kendisi çekmiyor. Çekmek için Deklanşör'e bas. | The phone is not taking photos by itself now. Press Shutter to take one. |
| `guided.prompts.at_rest` | (new) | Ürün durunca çekilir. İstersen Deklanşör'e bas. | The photo is taken once the product rests. You can also press Shutter. |
| `guided.prompts.full` | (new) | Bu çekim doldu ({{max}} fotoğraf). Bitir'e bas. | This capture is full ({{max}} photos). Press Finish. |
| `native.notDetected` | Nesnenin etrafında yavaşça hareket et ve altındaki yüzeyi kadrajda tut. | Telefonu yavaşça gezdir ve nesnenin altındaki yüzeyi kadrajda tut. | Move the phone slowly and keep the surface under the object visible. |
| `native.walkHint` | Ürünün etrafında ulaşabildiğin kadar yavaşça dolaş ve kadrajda tut. | Telefonu yavaşça gezdir, ürünü kadrajda tut. | Move the phone slowly and keep the product in view. |
| `native.finishAnytime` | Ulaşabildiğin kadar dolaş; çekmediğin taraflar modelde doğru çıkmayabilir. İstediğin zaman Bitir. | Ulaşabildiğin yanları çek; çekmediğin taraflar modelde doğru çıkmayabilir. İstediğin zaman Bitir. | Shoot the sides you can reach; sides you did not shoot may not be right in the model. Finish whenever you like. |
| `flow.tips.walk` | Ürünün etrafında ulaşabildiğin kadar yavaşça dolaş ve kadrajda tut; tam tur gerekmez. | Telefonu yavaşça gezdir, ürünü kadrajda tut; yalnız ulaşabildiğin yanları çek. | Move the phone slowly and keep the product in view; shoot only the sides you can reach. |

**Web**

| Key | Before (TR) | Now (TR) | Now (EN) |
|---|---|---|---|
| `vendorPhotoModel.slots.intro` | En az {{min}}, en çok {{max}} fotoğraf yükleyin. Ön, bir çapraz ve yan görünüm gereklidir. | En az {{min}}, en çok {{max}} fotoğraf yükleyin. Ön, bir ön çapraz ve bir yan görünüm gereklidir. | Upload at least {{min}} and at most {{max}} photos. A front, a front diagonal and a side view are required. |
| `vendorPhotoModel.slots.oneOf` | İki çaprazdan biri gerekli | İki ön çaprazdan biri gerekli | One of the two front diagonals is required |
| `vendorPhotoModel.slots.oneOfSides` | (new) | İki yandan biri gerekli | One of the two sides is required |
| `vendorPhotoModel.errors.PHOTO_SLOTS_MISSING` | Ön, bir çapraz ve yan görünüm gereklidir. Eksik görünümün fotoğrafını ekleyin. | Ön, bir ön çapraz ve bir yan görünüm gereklidir. Eksik görünümün fotoğrafını ekleyin. | A front, a front diagonal and a side view are required. Add a photo of the missing view. |

**Shared by phone and web** (`captureAdvice`)

| Key | Before (TR) | Now (TR) | Now (EN) |
|---|---|---|---|
| `RESHOOT_SIDE_PASS` | Ürünün bir yüzü eksik çıkmış; çevresinde daha fazla dolaşarak yeniden çekin. | Ürünün bir yüzü eksik çıkmış; o yüzü de gösterecek şekilde yeniden çekin. | A side of the product came out incomplete; shoot again so that this side shows too. |
| `RESHOOT_CLEAR_SURROUNDINGS` | Zemin, duvar veya yandaki eşyalar modele karışmış; ürünün çevresini boşaltıp yeniden çekin. | Zemin, duvar veya yandaki eşyalar modele karışmış; kadraja yalnız ürünü almaya çalışarak yeniden çekin. | The floor, the wall or nearby items got into the model; shoot again with as little else in the frame as you can. |
| `AGAINST_WALL_USE_FIXED_MODE` | Ürünün çevresinde tam dolaşılamıyor; ulaşabildiğiniz kadar dolaşın. | Ürünün her yanı çekilemiyor; ulaşabildiğiniz yanlarını çekin. | Not every side of the product can be shot; shoot the sides you can reach. |
| `CLEAR_SURROUNDINGS` | Ürünün çevresini boşaltın. | Yandaki eşyaları kadraja olabildiğince az alın. | Keep nearby items out of the frame as far as you can. |
| `slot.DIAGONAL_LEFT` | Sol çapraz | Sol ön çapraz | Front left diagonal |
| `slot.DIAGONAL_RIGHT` | Sağ çapraz | Sağ ön çapraz | Front right diagonal |
| `slot.SIDE_LEFT` | (new) | Sol yan | Left side |
| `slot.SIDE_RIGHT` | (new) | Sağ yan | Right side |
| `slot.BACK_DIAGONAL_LEFT` | (new) | Sol arka çapraz | Back left diagonal |
| `slot.BACK_DIAGONAL_RIGHT` | (new) | Sağ arka çapraz | Back right diagonal |
| `slot.TOP` | (new) | Üst | Top |
| `slot.BOTTOM` | (new) | Alt ve ayaklar | Bottom and feet |
| `slot.CLOSEUP` | Yakın çekim | Yakın detay | Close detail |
| `slotHint.SIDE_LEFT` | (new) | Ürünün sol yanını tam karşıdan çekin. Sol, ürüne önden bakınca solda kalan taraftır. | Shoot the left side straight on. Left is the side on your left when you face the front. |
| `slotHint.SIDE_RIGHT` | (new) | Ürünün sağ yanını tam karşıdan çekin. Sağ, ürüne önden bakınca sağda kalan taraftır. | Shoot the right side straight on. Right is the side on your right when you face the front. |
| `slotHint.BACK_DIAGONAL_LEFT` | (new) | Arkası ve sol yanı birlikte görünsün. Sol, ürüne önden bakınca solda kalan taraftır. | The back and the left side both show. Left is the side on your left when you face the front. |
| `slotHint.BACK_DIAGONAL_RIGHT` | (new) | Arkası ve sağ yanı birlikte görünsün. Sağ, ürüne önden bakınca sağda kalan taraftır. | The back and the right side both show. Right is the side on your right when you face the front. |
| `slotHint.TOP` | (new) | Ürünün üst yüzünü yukarıdan çekin. | Shoot the top of the product from above. |
| `slotHint.BOTTOM` | (new) | Ayakları ya da ürünün altını çekin. | Shoot the feet or the underside of the product. |


Now gone: the walking and turning commands ("sağa doğru yürü", "Ürünü çeyrek tur sola çevir", "Çevirdim", "Ne kadar çevirdin?",
"etrafından dolaş ya da …"), the reasons ("Sol yan henüz yok"), the counters, the AI's "Gördüğüm … Sırada …" and "kıpırdama".

## 8. On a phone, for the owner

A new iPhone build is needed: the native part is small but could not be compiled on this Linux machine. First build it and run
`modules/capabilities/tests` on the Mac. Then:

1. A chair turned by hand, the phone still: do photos come by themselves, once per side, none with hands on it? Is each label right?
2. Start from the back, then a side, then the front. Nothing should object.
3. A round or square stool: photos still come; the side is asked, not guessed; ignoring the question costs nothing.
4. A wardrobe against a wall: tap "Ürün yerinden oynamaz", shoot from where you can stand. The back is not in the list.
5. A plain white or black product in evening light: does it shoot? Does "Işığı aç" show only when it is really dark?
6. Move normally for a minute. Is any line shown without a reason? Does one flicker?
7. Stand too close, move fast, leave the product out of the frame: does the right line come and go?
8. Press Deklanşör near a corner: is it a "Yakın detay"?
9. Finish after two photos: the grid names what is missing. Resume with "Bir fotoğraf daha çek": are the labels kept?
10. Is the checklist readable and does it leave the product visible (small phone, large text, sideways)?
11. An interruption (a call): the "Kamera döndü" line should go away after 4 s.
12. On Android or without LiDAR: choose library photos and use the new labels.
13. Turn the product by hand very slowly, for more than 6 s: no photo with hands on it, and "Ürün durunca çekilir" shows.
14. After two photos tap the product again from its side. The next photo has no label; answer "Ön" or "Arka" once: are it and the later
    ones right? A side answer must change only its own photo.
15. Turn the product a quarter, tap "Ürün yerinden oynamaz" and shoot: are the sides still right? Then "Ürünü çevirebilirim": asked again?
16. A pouf or low table from standing height, and a wardrobe with the phone held low: never "Üst" or "Alt" for a photo of the front.
17. A sofa in a tight room, too near to fit: the line shows and Deklanşör works. Near its arm: "Yakın detay". After
    a press the side question must show, not "Biraz uzaklaş".
18. Take three photos, answer one question, then close the app from the app switcher. Resume: are the labels there?
19. A dark or shaky corner: after three blurred photos "Telefon şu an kendisi çekmiyor" shows; elsewhere photos come again.
20. VoiceOver on the checklist reads "Çekildi: … Eksik: …".
21. The ten answer buttons on a small phone and with large text: reachable by scrolling?
22. If a photo hangs ("Deklanşör" grey), it must be free again after about 5 s.
23. A chair at rest for 10 s, the phone still: "Ürün durunca çekilir" must not show.
24. A very dark product turned by hand: photos, or after about 8 s "Telefon şu an kendisi çekmiyor". Never a stop with no line.
25. Press "Doğru", then turn the product before the first photo: the side is asked, not called "Ön".
26. The side question fits a small phone, also with large text.
