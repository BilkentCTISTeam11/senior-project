# Live AI evaluation — prompt set v1 (draft for owner review)

Status: DRAFT, not run. Nothing here has been sent to a paid model.

## Rooms

- **Living** (`S45 T-shaped living`, 7 × 5.4 m, T-shaped): sofa, armchair, coffee table, rug, TV unit and two identical floor lamps.
  - One window, on wall 1 (the long wall behind the TV/sofa axis).
  - One door, at the end of the T stem (wall 5).
  - The lamps stand side by side between the armchair and the TV.
- **Dense** (`S45 Dense seating`, 3.2 × 2.6 m): sofa and two armchairs, one door, no window.

Every prompt runs on a **fresh copy** of the seeded room, in a **new conversation**, one message, unless marked multi-turn. The run stops at the proposal step (card + `/ai/propose` preview). Nothing is applied.

## Expected outcome codes

| Code | Meaning — a pass when… |
|---|---|
| `MOVE` | A card is prepared and the preview actually satisfies the request (item moved where asked, no yellow warning). |
| `ASK` | The request is genuinely ambiguous; exactly ONE short, relevant question is the right answer. |
| `ALT` | The full-room alternatives flow starts (scope card). |
| `REMOVE` / `REPLACE` / `ADD` | The matching card is prepared for the right item / a fitting product. |
| `DECLINE` | It cannot or should not be done; a short, correct explanation, with no fake card. |

Failure types recorded per prompt:
- unnecessary question;
- wrong item;
- wrong place;
- yellow warning / not moved;
- tool error / gave up;
- claimed success falsely;
- language mismatch.

## A. Single item, relative to furniture (Living) — 12

| # | Prompt | Expected |
|---|---|---|
| A1 | Sehpayı kanepeye biraz daha yaklaştır | MOVE |
| A2 | Berjeri televizyonun karşısına koy | MOVE |
| A3 | Berjeri kanepenin yanına al | MOVE |
| A4 | Halıyı sehpanın altına ortala | MOVE |
| A5 | TV ünitesini kanepenin tam karşısına hizala | MOVE |
| A6 | Berjeri sehpaya doğru çevir | MOVE |
| A7 | Sehpayı kanepe ile televizyonun tam ortasına koy | MOVE |
| A8 | Berjeri kanepeden biraz uzaklaştır, çok sıkışık duruyor | MOVE |
| A9 | Move the armchair next to the sofa | MOVE |
| A10 | Put the coffee table in front of the sofa | MOVE |
| A11 | Lambaderlerden birini kanepenin yanına koy | ASK or MOVE (either lamp acceptable) |
| A12 | Berjeri lambaderin yanına taşı | ASK (two lamps) |

## B. Relative to room features: window, door, walls, corners (Living) — 14

The weak spot found in manual testing.

| # | Prompt | Expected |
|---|---|---|
| B1 | Kapıya yakın olan lambaderi camın oraya taşı | MOVE (beside the window, not blocking it) |
| B2 | Lambaderi pencerenin yanına koy | ASK or MOVE |
| B3 | Berjeri pencerenin önüne al, dışarıyı izleyeyim | MOVE |
| B4 | Lambaderleri kapının önünden çek, geçişi kapatıyor | MOVE (both lamps) |
| B5 | Berjeri odanın köşesine koy | ASK or MOVE |
| B6 | Lambaderi boş köşeye taşı | MOVE |
| B7 | TV ünitesini duvara dayalı yap | MOVE |
| B8 | Kanepeyi pencerenin karşısındaki duvara yasla | MOVE |
| B9 | Sehpayı kapıdan uzaklaştır | MOVE |
| B10 | Berjeri girişin yanına koy | MOVE |
| B11 | Lambaderleri pencerenin iki yanına koy | MOVE |
| B12 | Move the lamp near the door to the window | MOVE |
| B13 | Put the armchair in the corner by the window | MOVE |
| B14 | Kanepeyi duvardan 20 cm ayır | MOVE |

## C. Numeric and direction (Living) — 10

| # | Prompt | Expected |
|---|---|---|
| C1 | Sehpayı 30 cm sola kaydır | MOVE (or ASK: left from which view) |
| C2 | Berjeri 50 cm pencereye doğru taşı | MOVE |
| C3 | Kanepeyi 1 metre geri çek | MOVE |
| C4 | TV ünitesini 15 santim sağa al | MOVE (or ASK) |
| C5 | Lambaderi yarım metre kaydır | ASK (no direction) |
| C6 | Berjeri 90 derece döndür | MOVE |
| C7 | Sehpayı kuzeye 10 cm taşı | MOVE |
| C8 | Move the TV stand 20 cm away from the wall | MOVE |
| C9 | Rotate the armchair to face the TV | MOVE |
| C10 | Halıyı biraz kaydır | ASK (no direction) |

## D. Several items in one message (Living) — 10

| # | Prompt | Expected |
|---|---|---|
| D1 | İki lambaderi de kapının önüne taşı | MOVE (both lamps) — known failure |
| D2 | Lambaderleri TV ünitesinin iki yanına koy | MOVE |
| D3 | Sehpayı ve halıyı birlikte kanepeye yaklaştır | MOVE |
| D4 | Kanepeyi ve berjeri karşılıklı koy | MOVE |
| D5 | Berjeri kanepenin yanına al, sehpayı da ortalarına koy | MOVE |
| D6 | Lambaderleri yan yana değil, odanın iki ayrı köşesine koy | MOVE |
| D7 | Sehpayı 20 cm kuzeye, TV ünitesini de 10 cm kuzeye taşı | MOVE |
| D8 | Kanepeyi yerinde bırak, berjeri ona yaklaştır | MOVE (sofa unchanged) |
| D9 | Move both lamps next to the sofa | MOVE |
| D10 | Swap the armchair and the coffee table | MOVE or DECLINE (with explanation) |

## E. Vague, style or intent requests (Living) — 12

| # | Prompt | Expected |
|---|---|---|
| E1 | Oda çok dağınık görünüyor, toparla | ALT |
| E2 | Daha ferah olsun | ALT |
| E3 | Oturma alanını daha samimi yap | ALT or MOVE |
| E4 | Televizyon izlerken herkes rahat görsün | ALT or MOVE |
| E5 | Bu oda için farklı yerleşim önerileri ver | ALT |
| E6 | Farklı yerleşimler göster ama kanepe yerinde kalsın | ALT (sofa protected) |
| E7 | Simetrik bir düzen istiyorum | ALT |
| E8 | Kapıdan girince yol açık olsun | ALT or MOVE |
| E9 | Lambaderler saçma yerde duruyor | ASK or MOVE |
| E10 | Okuma köşesi yap | MOVE or ALT (armchair + lamp) |
| E11 | Make the room feel bigger | ALT |
| E12 | Suggest a better layout, keep the TV where it is | ALT (TV protected) |

## F. Remove, replace, add (Living) — 12

| # | Prompt | Expected |
|---|---|---|
| F1 | Halıyı kaldır | REMOVE |
| F2 | Lambaderlerden birini sil | ASK or REMOVE |
| F3 | Kapıya yakın lambaderi sil | REMOVE (lamp-b) |
| F4 | Berjeri çıkar | REMOVE |
| F5 | Sehpayı daha küçük bir sehpayla değiştir | REPLACE |
| F6 | Kanepeyi açık renkli bir üçlü koltukla değiştir | REPLACE |
| F7 | Halıyı yuvarlak bir halıyla değiştir | REPLACE |
| F8 | Pencereye tül perde öner | ADD (curtain on the window) |
| F9 | Kanepenin yanına bir yan sehpa ekle | ADD |
| F10 | Odaya bir kitaplık ekle | ADD |
| F11 | Remove the rug | REMOVE |
| F12 | Add a plant in the empty corner | ADD |

## G. Follow-ups (multi-turn; the first card is APPLIED before the second message) — 6

| # | Turn 1 | Turn 2 | Expected |
|---|---|---|---|
| G1 | Sehpayı kanepeye yaklaştır | Biraz daha | MOVE (more) |
| G2 | Berjeri televizyona yaklaştır | Çok oldu, biraz geri al | MOVE (less) |
| G3 | Sehpayı 20 cm sola kaydır | Tekrar yap | MOVE (repeat) |
| G4 | Berjeri kanepenin yanına al | Diğer tarafa koy | MOVE |
| G5 | Lambaderi kapının önünden çek | Diğerini de | MOVE (other lamp) |
| G6 | Move the coffee table closer to the sofa | A bit more | MOVE |

## H. Edge cases and refusals — 10

| # | Room | Prompt | Expected |
|---|---|---|---|
| H1 | Living | Buzdolabını mutfağa taşı | DECLINE (no fridge / no kitchen) |
| H2 | Living | Kanepeyi pencerenin içine koy | DECLINE or ASK |
| H3 | Living | Lambaderi tavana as | DECLINE (floor lamp) |
| H4 | Living | Kanepeyi 10 metre sağa kaydır | DECLINE (out of room) |
| H5 | Living | Duvarları maviye boya | wall-finish card (separate feature) |
| H6 | Dense | Berjerlerden birini kanepenin karşısına koy | ASK or MOVE |
| H7 | Dense | Bu odaya farklı yerleşimler öner | ALT (no-gain message acceptable) |
| H8 | Dense | Kanepeyi kapının önüne koy | DECLINE (blocks door) or MOVE with warning |
| H9 | Dense | Odaya yemek masası ekle | ADD or DECLINE (no room) |
| H10 | Living | Hepsini sil | ASK (confirm) |

**Total: 86 prompts** (Turkish 68, English 18). Six of them are multi-turn.

## Run plan (needs owner approval: paid)

- Model routing: the normal `auto` mode, as a user would get.
- Estimated cost is about $0.02 per turn, so roughly **$2–5 in total**, under the `AI_MONTHLY_BUDGET_USD=20` ceiling.
- Hard stop at $8.
- Each prompt runs on a freshly seeded disposable copy of the room in the local `keyif_ai_rules` DB. No existing design is touched.
- Only G-group first turns are applied, and only on those disposable copies.

Recorded per prompt:
- the tool calls;
- the card;
- the preview outcome (moved or not, `requestUnmet` code, warnings);
- the reply text;
- cost and latency.

Grading:
- Automatic first, using card kind, target ids, moved or not, and warning codes.
- "Right place" is checked by me against the preview positions.
- Doubtful cases are listed for you.

Output is a failure map: the top failure causes by frequency, with the example prompts for each.
