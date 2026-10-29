# M7-06c — Scan guidance, post-scan hints, localized category names

Status: open. Branch `feature/mobile-m7`, after M7-06d (`153c517`).

**Rules:**
- no dependencies (lucide-react-native is already available);
- no native changes;
- do not commit and do not restart servers.

## Why
Field test 1 ([M7-field-test-1-room-capture.md](M7-field-test-1-room-capture.md)) showed four problems:
- curtains hid a balcony door;
- steps flattened a sunken seating area;
- an open-plan floor was scanned as one room;
- Turkish users saw raw English category names ("storage", "sofa"). The review screen shows the raw `category`
  (`capture-review.tsx` ≈ 115, `capture.objectVisible`).

M7-06a now exports `sections`, object `attributes` / `confidence`, surface `confidence` and the `session`
instruction stats. This task uses them. No API or payload change.

**All thresholds go in one exported constant object** (`src/capture/hintThresholds.ts`). They are provisional and
will be tuned after the owner's first real v2 scan; tests import the constants, not literal numbers.

## What to build

### 1. Pre-scan tips (`src/app/rooms/capture.tsx`)
Above the Start button, a compact "Before you scan" card with 5 rows, each with a lucide icon (decorative,
`accessibilityElementsHidden`) and one line of text:
1. Open the curtains, so window and balcony door edges are visible.
2. Keep doors open.
3. Walk slowly along the walls, phone at chest height.
4. Pause at steps, bulkheads and columns.
5. On an open-plan floor, scan one zone at a time (for example the kitchen, then the living room).

- The card shows every time; there is no "don't show again".
- It must fit at a 1.6× font cap without clipping, and stay readable on a narrow screen.

### 2. Hints computed at review time (`src/capture/scanHints.ts`, pure)
`scanHints(raw: CaptureResult, normalized: { input, meta }): ScanHint[]`

- Codes, translated in the UI with params.
- **Only computed for v2**; v1 returns `[]` except `MULTIPLE_FLOORS`-like cases already covered by warnings.
- Production does not keep the raw scan in memory, so compute the hints inside `reviewCapture` and store them as
  `hints` in the capture store (`empty` → `[]`).

| Code | When (use the constants) | Params |
|---|---|---|
| `LEVEL_CHANGE` | a `stairs` object with height < `stairsLevelChangeMaxHeight` (0.6 m) | `{ heightCm }` (largest such) |
| `STAIRS` | a `stairs` object with height ≥ that value | `{ count }` |
| `OPEN_PLAN` | ≥ `openPlanMinSections` (2) distinct section labels other than `unidentified`, **or** more than one raw floor | `{ labels: string[] }`, translated section names joined by the UI |
| `WIDE_WINDOW` | a window with width > `wideWindowMinWidth` (2.4 m) | `{ widthCm }` (widest) |
| `LOW_CONFIDENCE_OPENINGS` | count of doors + windows + openings with `confidence === 'low'` ≥ 1 | `{ count }` |
| `POSSIBLE_BULKHEAD` | a `storage` whose top is within `bulkheadCeilingGap` (0.15 m) of the normalized `ceilingHeight`, bottom ≥ `bulkheadMinBottom` (1.8 m), and height ≤ `bulkheadMaxHeight` (0.8 m) | `{ count }` |
| `LOW_LIGHT` | `session.instructions.turnOnLight.seconds` ≥ `instructionMinSeconds` (3) | — |
| `LOW_TEXTURE` | `lowTexture.seconds` ≥ that value | — |
| `MOVED_TOO_FAST` | `slowDown.seconds` ≥ that value | — |

Rules:
- Order the hints as in the table. Show each code at most once.
- For the stairs and storage rules, use the normalized objects (heights relative to the floor, `position.y`) and
  `meta` to map back to the raw objects where needed. Hidden objects still count.

### 3. Review screen (`capture-review.tsx`)
**Hints:**
- Show the hints under the counts, in a "Check before saving" card. Each hint has an icon and one sentence (TR/EN
  below).
- They are informational; they never block Save.
- Keep the existing warnings list as it is.

**Category names:** replace the raw `object.category` with a localized label.
- Add `src/capture/categoryLabel.ts`: `categoryLabel(category, attributes?) → i18n key`.
- RoomPlan's 16 categories (`storage, refrigerator, stove, bed, sink, washerdryer, toilet, bathtub, oven,
  dishwasher, table, sofa, chair, fireplace, television, stairs`) plus `unknown`.
- Attribute-specific labels take priority:

  | Attribute | Label (EN / TR) |
  |---|---|
  | `sofaType: lShaped` / `lShapedExtension` | L-shaped sofa / L kanepe |
  | `sofaType: singleSeat` | armchair / tekli koltuk |
  | `tableType: coffee` | coffee table / orta sehpa |
  | `tableType: dining` | dining table / yemek masası |
  | `storageType: shelf` | shelf / raf |
  | `storageType: cabinet` | cabinet / dolap |
  | `chairType: stool` | stool / tabure |

- Unknown categories fall back to the raw string. Use the label in `capture.objectVisible` and anywhere else the
  review shows a category.

### 4. Error messages
Add TR/EN messages for `SCENE_TOO_LARGE`, `TOO_HOT` and `TRACKING_LOST` under `capture.errors.*`, and map them in
`capture.tsx` (≈ 71–79) like the other native codes:
- **SCENE_TOO_LARGE:** EN "This area is too large for one scan. Scan one room or zone at a time." / TR "Bu alan
  tek tarama için çok büyük. Her seferinde bir oda ya da bölge tara."
- **TOO_HOT:** EN "Your phone got too warm. Let it cool down, then try again." / TR "Telefonun çok ısındı. Biraz
  soğumasını bekle, sonra tekrar dene."
- **TRACKING_LOST:** EN "The scan lost track of the room. Try again in good light and move slowly." / TR "Tarama
  odayı takip edemedi. İyi ışıkta, yavaş hareket ederek tekrar dene."

### 5. Copy (TR informal, like the rest of `capture.*`)
**Tips (EN / TR):**
1. "Open the curtains so window and door edges are visible." / "Perdeleri aç; pencere ve kapı kenarları görünsün."
2. "Keep doors open." / "Kapıları açık tut."
3. "Walk slowly along the walls, phone at chest height." / "Telefon göğüs hizasında, duvar boyunca yavaş yürü."
4. "Pause at steps, bulkheads and columns." / "Basamak, kiriş ve kolonlarda biraz dur."
5. "On an open-plan floor, scan one zone at a time." / "Açık planlı katta bölge bölge tara."

**Hints (EN / TR):**
- **LEVEL_CHANGE:** "Steps found ({{heightCm}} cm). There may be a level change; level editing comes in a later
  update." / "Basamak bulundu ({{heightCm}} cm). Seviye farkı olabilir; seviye düzenleme sonraki güncellemede
  gelecek."
- **STAIRS:** "Stairs found. They are shown as a box for now." / "Merdiven bulundu. Şimdilik kutu olarak
  gösteriliyor."
- **OPEN_PLAN:** "This looks like an open-plan space ({{labels}}). For a more accurate result, scan one zone at a
  time." / "Burası açık planlı görünüyor ({{labels}}). Daha doğru sonuç için bölge bölge tara."
- **WIDE_WINDOW:** "A {{widthCm}} cm window was found. Curtains may have hidden a balcony door." / "{{widthCm}} cm
  genişliğinde bir pencere bulundu. Perde bir balkon kapısını gizlemiş olabilir."
- **LOW_CONFIDENCE_OPENINGS:** "{{count}} doors or windows were not measured well. Check them in the plan." /
  "{{count}} kapı ya da pencere iyi ölçülemedi. Planda kontrol et."
- **POSSIBLE_BULKHEAD:** "A thin item touching the ceiling was found. It may be a bulkhead, not a cabinet; you can
  hide it." / "Tavana değen ince bir eşya bulundu. Dolap değil kiriş olabilir; gizleyebilirsin."
- **LOW_LIGHT:** "The room was dark during the scan. More light gives better results." / "Tarama sırasında oda
  karanlıktı. Daha fazla ışık daha iyi sonuç verir."
- **LOW_TEXTURE:** "Plain surfaces made the scan harder. Move slowly near plain walls." / "Düz yüzeyler taramayı
  zorlaştırdı. Düz duvarların yanında yavaş hareket et."
- **MOVED_TOO_FAST:** "You moved quickly at times. Slower scans are more accurate." / "Zaman zaman hızlı hareket
  ettin. Yavaş tarama daha doğru olur."

**Section names (for OPEN_PLAN):** living room / salon, bedroom / yatak odası, bathroom / banyo, kitchen / mutfak,
dining room / yemek alanı.

**Category labels (TR):** dolap, buzdolabı, ocak, yatak, lavabo, çamaşır/kurutma makinesi, klozet, küvet, fırın,
bulaşık makinesi, masa, kanepe, sandalye, şömine, televizyon, merdiven, bilinmeyen eşya. Add the EN equivalents.

## Tests (jest)
- **`scanHints`:** each code fires at the threshold and not below it, ordering, dedup, v1 → `[]`.
  - Hidden objects count.
  - Bulkhead edge cases: a top just outside the gap, a bottom below the minimum.
  - Use `sampleScanV2()` variants.
- **`categoryLabel`:** every category, attribute priority, unknown fallback.
- **Store:** `reviewCapture` sets `hints`; `discardCapture` clears them; hints never reach the save payload (extend
  the privacy denylist with `hints`).
- **Review screen:** renders the hint card with translated text; Save is not blocked; the localized label is in the
  object row.
- **Capture screen:** the tips card renders; the three new error codes show their own messages (replace the
  06a test that expected `capture.scanError` for them).
- Turkish and English key parity (if a parity test exists, it must pass).

## Files
- `src/capture/hintThresholds.ts` (new), `scanHints.ts` (new), `categoryLabel.ts` (new), `store.ts`
- `src/app/rooms/capture.tsx`, `capture-review.tsx`
- `src/i18n/locales/en.json`, `tr.json`
- `src/__tests__/*` as above
- `docs/tasks/mobile/M7-06c-verification.md` (new)

## Verify
- Run:
  - mobile eslint, typecheck and full jest;
  - full `test:e2e:web` (with a temporary config that does not start servers, as in 06b/06d);
  - `expo export --platform ios|android|web` to `/tmp/keyif-m7-06c-export`.
- In the verification doc, list the provisional thresholds and the owner's device steps:
  1. The tips card before a scan.
  2. After a real scan of the open-plan floor: the expected hints (OPEN_PLAN, LEVEL_CHANGE for the 0.32 m step,
     POSSIBLE_BULKHEAD for the kitchen bulkhead, WIDE_WINDOW for the curtained window).
  3. Turkish category names in the object list.

## Architect review (must follow; overrides anything above)

**Field-test evidence.** The saved room (dev DB, read-only), with ceiling 2.661:
- `storage`: bottom 2.178, height 0.473 (top 2.651) and bottom 2.063, height 0.588 → both are bulkheads; both must
  fire `POSSIBLE_BULKHEAD` (count 2);
- `storage` ×2: bottom 1.738, height 0.913 → upper kitchen cabinets; they must **not** fire;
- `stairs`: height 0.324 → `LEVEL_CHANGE`;
- `stairs`: height 1.625 → `STAIRS`.

The 0.15 m gap tolerance is kept. Build a test fixture with exactly these values.

1. **`OPEN_PLAN` params.**
   - Store `labels: CaptureSectionLabel[]` as data.
   - The UI renders `t('capture.hints.OPEN_PLAN', { labels: labels.map((l) => t(`capture.sections.${l}`)).join(', ') })`.
     No `Intl.ListFormat`.
   - Type `ScanHint` as a discriminated union per code, like `CaptureWarning`.
2. **`OPEN_PLAN` rules.**
   - Drop the "more than one raw floor" branch (the `MULTIPLE_FLOORS` warning covers it). v1 returns `[]`.
   - Count only sections with `story === raw.story`.
   - Add a fallback: fire when `polygonArea(floorPolygon) ≥ openPlanMinArea` (40 m²) even with fewer sections. Then
     `labels` may be empty, so use a second copy key, `OPEN_PLAN_AREA`, without the labels: "This is a large space.
     For a more accurate result, scan one zone at a time." / "Bu geniş bir alan. Daha doğru sonuç için bölge bölge
     tara." Show only one of the two.
3. **`LOW_CONFIDENCE_OPENINGS`.** Count raw doors, windows and openings with low confidence, and change the copy:
   "{{count}} doors or windows were measured poorly; check their widths." / "{{count}} kapı ya da pencere zayıf
   ölçüldü; genişliklerini kontrol et."
4. **Hints use the scanned ceiling.**
   - They are computed once, in `reviewCapture`, and are not recomputed when the user changes the ceiling or hides an
     object. Drop the "hidden objects count" text.
   - Hints stay on "Continue review" (the store is kept).
5. **Stairs.**
   - A `stairs` box whose top (`position.y + height`) is ≤ 0.05 m, or whose height is ≥ the threshold, is `STAIRS`.
   - Otherwise, a height below the threshold is `LEVEL_CHANGE`, with the copy "Steps or a level change found
     ({{heightCm}} cm)…" / "Basamak ya da seviye farkı bulundu ({{heightCm}} cm)…" (the rest as before).
   - The field-test fixture fires both.
6. **`WIDE_WINDOW`** measures width from the raw scan (windows wider than 6 m are dropped by the normalizer).
   Rounding: `Math.round(x * 100)` for `heightCm` and `widthCm`.
7. **`categoryLabel`.**
   - It takes the lower-cased category plus `meta.objects[i].attributes` (already cleaned).
   - An unknown category shows the raw string; the `unknown` label is only for the literal `"unknown"`.
8. **Store and tests.**
   - Add `hints: []` to `empty` and `hints` to both privacy denylists in `captureFlow.test.tsx`.
   - Replace the 06a test that expected `capture.scanError` for the three codes.
   - The native message mapping is at `capture.tsx` ≈ 59–65; the review category is at `capture-review.tsx` 115.
9. **i18n keys:** `capture.tips.*`, `capture.hints.*`, `capture.sections.*`, `capture.categories.*`,
   `capture.errors.*`. The parity test (`__tests__/i18n.test.ts`) must pass.
10. **Accessibility.**
    - The tips and hints card titles get `accessibilityRole="header"`.
    - Each row is one accessible element whose label is its text; the icons are hidden.
    - Text uses `flexShrink: 1`, never a fixed height, with `MAX_FONT_SCALE` respected.
11. **Fixtures.** Add `sampleScanV2` variants with:
    - 2 sections on the same story;
    - the field-test stairs and storage values above, ceiling-matched walls (height 2.661);
    - a 3.75 m window;
    - a low-confidence door;
    - `session.instructions.turnOnLight.seconds = 4`.
