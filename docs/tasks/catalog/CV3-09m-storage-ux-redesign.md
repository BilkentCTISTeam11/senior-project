# CV3-09m — Storage editor UX redesign: creation flow and edit screen, with the interior first

Status: spec, rev 2 (after self-review, §11). Base: `feature/cv3-09k` (CV3-09 09a–09k plus current main).
Owner feedback (Dilara): *"Dolap düzenleme ve oluşturma ekranını daha güzel ve kullanıcı dostu yap. Kullanıcılar tam olarak ne
yapacaklarını anlamıyor. Örneğin dolabın iç özelleştirme kısmı yukarı taşınabilir. Daha kullanışlı yap."*
(Make the wardrobe edit and creation screens nicer and user friendly; users don't know what to do; e.g. move the interior
customisation up; make it more usable.)

Scope: **web UI only** (`apps/web/src/editor`). No engine, schema or API change (§9). Kitchen UX unchanged (§7).
Before-screenshots: `CV3-09m-before/` (desktop 1280×800 and phone 390×844, captured on the cv3-09k E2E stack with the
`e2e/storageEditor.ts` helpers; file names below). Note: the headless capture uses software WebGL, so the 3D wardrobe body
renders almost black on a black wall; that is the capture, not the product, but it shows how little the 3D view helps a
first-time user read *what* they built — the 2D elevation must carry that job.

---

## 1. What exists today (as built in 09h–09j)

| Step | Component | What the user sees |
|---|---|---|
| Hub | `CustomDesignHub.tsx` | Text cards: Mutfak, Gardırop, Kitaplık, TV ünitesi, Vestiyer, Duvar paneli/Lambri "Yakında". `desktop-01-hub` |
| 1 Wall | `StorageSheet` step `pick` + `KitchenPlanPicker` | "Duvarı seç", plan with numbered walls, legend (kapı / pencere / kombi… / mutfak var), wall chips "Duvar 1, 4,00 m, sıra 1", "Düz hat", **Devam**. `desktop-03`, `phone-02` |
| 2 Setup | `StorageSheet` step `setup` | "Gardırobu ayarla": Tür (Kapaklı / Sürgülü / Açık), Yükseklik (200…280 cm, Tavana kadar), Görünüm (Kapak, Kulp, Gövde pickers), Özet "1 dizi, 4 modül", Geri / **Oluştur** (below the fold). Green translucent boxes as the ghost. `desktop-04`, `desktop-06`, `phone-04` |
| 3 Run sheet | `StorageSheet` step `run` | "Gardırop": Yükseklik + "Şu an 240 cm", Derinlik, Kapak stili (Düz/Şeker/Çizgili/Hasır), Üst kutu, Metal rengi, Cam rengi, İç dekor, Görünüm pickers, "Dizideki modüller (4)" list with "Ayarla" per row, "Modüller" + green **Modül ekle**, Yeni dolap / Kapat. `desktop-07`, `desktop-08`, `phone-07` |
| Toolbar | `KitchenMemberToolbar` | Icon row: drag, ‹ ›, door (open), swap, sliders ("Ayarla"), delete, ×. No labels. `desktop-09` |
| 4 Module sheet | `StorageModuleSheet` → `KitchenModuleSheet` + `extra` | Title "Kapaklı gardırop". **Ölçüler** first (width chips, each disabled one followed by a full refusal sentence, custom ±1 stepper and field, depth…), then the **"Raflar ve bölümler"** disclosure: "Varsayılana dön", the elevation, "Düzenlemek için bir bölüm seçin." Below: Konum, Diğer ayarlar, Tür. `desktop-10`, `desktop-11`, `phone-10`, `phone-11` |
| Zone selected | `StorageZonePanel` + `StorageBayPanel` | "1. bölme, 2. alan"; Alan türü (Raf/Askı/Çekmece), Yükseklik ± field "kalan", Ön yüz (Açık/Kapaklı/Camlı), "Üstüne bölme ekle", "Alanı sil"; then bay: Bölme genişliği, Bölme ekle / Bölmeyi sil / Ortadan ikiye böl / Eşit dağıt / Bu bölmeyi tüm bölmelere kopyala, Menteşe tarafı, **Hazır düzenler** (Uzun askı, Çift askı, Raflı, Çekmece + askı, Kitaplık, Alt kapaklı kitaplık). `desktop-13`, `desktop-14`, `phone-13` |
| Open / price | toolbar door button, `KitchenEstimateChip` | "+ Dolap ~₺63.200–94.900 tahmini KDV dahil" pill top right. `phone-07` (pill overlaps the settings FAB at 390 px). |

## 2. Diagnosis — why a first-time user doesn't know what to do

Each point names the screenshot it is grounded in.

**D1. The interior — the thing people actually design a wardrobe for — is never offered during creation and is buried
afterwards.** Creation asks type, height and finish only (`desktop-04/06`). After Oluştur, the interior is reachable only via
run sheet → "Dizideki modüller" → "Ayarla" (or the unlabeled sliders icon in the toolbar) → scroll past the whole
"Ölçüler" group (`desktop-10`: ~500 px of width chips and refusal sentences) → "Raflar ve bölümler". On a phone it is
2–3 screens down. Nothing on the run sheet says the interior can be changed at all. This is the owner's main complaint.

**D2. The interior is per module, but nothing explains modules.** A 4 m wall becomes four 100 cm modules (`desktop-08`:
"1. Kapaklı gardırop 100 cm" ×4). Users think in "my wardrobe"; the UI makes them pick a module from a text list and
edit it in isolation, with no "apply to all" at module level (only "copy this *bay* to all *bays*" inside one module).

**D3. Presets are the easiest entry and they are hidden last.** "Hazır düzenler" appear only after a zone is selected,
at the very bottom of the bay panel (`desktop-14`), as text chips without pictures. A first-time user facing
"Düzenlemek için bir bölüm seçin." (`desktop-11`) doesn't know that tapping a cell is the next step, nor that ready layouts
exist.

**D4. Jargon and a word collision.** "bölme" is used for *bay* ("1. bölme", "Bölme ekle", "Bölmeyi sil") **and** for a
horizontal split ("Üstüne bölme ekle" actually adds a *zone*). "alan" (zone), "dizi" ("1 dizi, 4 modül",
"Dizideki modüller"), "Üst kutu", "kalan", "Ön yüz", "Şeker" (shaker, reads as "sugar"), "sıra 1" in the wall chip
(`desktop-03`) are engineering words. "1. bölme, 2. alan" (`phone-13`) tells the user nothing about *what* is selected
(it is the hanging rail).

**D5. No clear primary action / next step.** Setup: Oluştur is below the fold on desktop (`desktop-04`) and phone. Run sheet:
the only filled green button is **Modül ekle** (`desktop-08`), which is rarely what a user wants after creating a
wardrobe that already fills the wall; "Kapat" is the real "done". The pick step's legend (kapı/pencere/kombi/mutfak var)
is shown before anything is relevant.

**D6. Too many options at once, in form order not decision order.** The run sheet shows 8 chip groups before the finish
pickers (`desktop-07`, `phone-07`): height, depth, front style, top box, metal colour, glass colour (shown even for a
hinged wardrobe without glass), decor toggle. Several are rarely changed (depth, metal, decor). The module sheet repeats
width with a refusal sentence under every disabled chip (`desktop-10`) — three identical long sentences in a row.

**D7. Run-level vs module-level split is invisible.** Height lives on the run sheet; width on the module sheet; finishes in
both with a "Bu dolap / Bu modül" scope switch inside the picker; the interior only on the module sheet. The two sheets
look alike ("Dolap" vs "Kapaklı gardırop" titles) and users can't tell which one changes what.

**D8. The 3D view does not explain the result.** The ghost is flat green boxes (`desktop-04`); after creation the doors are
closed, so the interior is invisible in 3D until the toolbar door icon (unlabeled) is pressed. The elevation is the only
reliable picture of the interior and it is the last thing on the page.

**D9. Phone ergonomics.** On 390 px the elevation takes the whole visible half-sheet (`phone-11`); after selecting a zone
the panel scrolls the elevation away (`phone-13`), so the user edits "1. bölme, 2. alan" without seeing it. The estimate
pill wraps to three lines and overlaps the settings FAB (`phone-07`, `phone-11`). The toolbar's icons have no text.

**D10. Empty and default states say nothing.** "Düzenlemek için bir bölüm seçin." is the whole guidance; the default
interior (shelf 36 / hanging 152 / drawers 36) is not named ("Çekmece + askı"), so the user can't relate it to the presets.

## 3. Principles

1. **One clear next step.** Every screen has exactly one filled primary button, always visible (sticky footer).
2. **Interior first.** In both creation and editing, "İç düzen" (interior) is the first real design decision after the wall,
   shown as a picture, not a form.
3. **Pictures over fields.** Type, interior presets and front style are chosen from small drawings (reusing the elevation
   renderer and `KitchenModuleGlyph`-style glyphs), not word chips.
4. **Progressive disclosure.** Defaults that fit 80 % of users are preselected; rarely changed options (depth, top box, metal,
   glass, decor, hinge, position) live under **"Daha fazla seçenek"**.
5. **Whole wardrobe by default, single module on request.** Edits apply to *all modules of the wardrobe* unless the user
   explicitly picks one module in the module strip.
6. **Plain Turkish.** Name things by what they are: "Raf", "Askı", "Çekmece", "Kapak", "Bölme" only for a vertical
   section. No "dizi" or "modül": a module is a "bölüm", a vertical section a "sütun", a zone an "alan" (see §8, Vocabulary).
7. **Never break what works.** Every existing store action, refusal text and a11y behaviour (44 px, keyboard, live
   regions, one undo step per edit) is kept; this is a re-composition of existing parts.

## 4. Creation flow (09m1)

A step indicator at the top of the storage sheet: **1 Duvar · 2 Tür ve ölçü · 3 İç düzen · 4 Görünüm**, with the current
step bold, done steps tappable (back-navigation), future steps disabled. Sticky footer: `Geri` (secondary) + primary
(`Devam`, and on step 4 `Oluştur`). The ghost stays live in 3D throughout; from step 3 on the ghost shows the chosen interior
(the existing ghost already renders from the plan; the plan members carry `config.interior`, see §4.5).

### 4.1 Step 1 — Duvar seç (Pick the wall)
- Same `KitchenPlanPicker`. Copy: title "Dolabın duracağı duvarı seç" (Pick the wall for the wardrobe); hint stays.
- Wall chips drop "sıra N": "Duvar 1 · 4,00 m".
- Legend collapsed into a single line "Kapı ve pencereler işaretli" with a (i) toggle for the full legend.
- Shape line "Düz hat" → "Tek duvar" / "L köşe" / "U köşe" (Single wall / L corner / U corner).
- Primary: **Devam** (sticky).

### 4.2 Step 2 — Tür ve ölçü (Type and size)
- **Type cards** (wardrobe family only): three picture cards with a mini front drawing: "Kapaklı" (hinged doors),
  "Sürgülü" (sliding doors), "Açık" (open, no doors). Unavailable presets show "Yakında" as today.
- **Height**: the chips stay but "Tavana kadar" becomes the first chip and is **the default when it fits** (owner
  decision 2: the ceiling is within the main template's height range and the plan has no `ceilingLow` warning; otherwise
  the template's standard height is preselected); the cm chips follow. A one-line result under
  it: "Yükseklik: 260 cm" (resolved).
- A read-only line: "4,00 m duvara 4 bölüm" (4 sections on a 4.00 m wall) — the plan's member count in plain words
  (replaces "1 dizi, 4 modül").
- Warnings of the plan stay, under the line.
- **Daha fazla seçenek** (collapsed): Derinlik (depth) chips — needs the main template's depth range, available from
  `mainEntry` the same way `heightRange` is read; if a depth in the draft is not supported by `StorageDraft`, see §9 (we
  keep depth on the run sheet only in v1 of 09m and show nothing here). **Decision: no advanced options in step 2.**
- Bookcase / TV / vestiyer: no type cards; step 2 is just height (+ the line).

### 4.3 Step 3 — İç düzen (Interior)
- Title "İçini nasıl kullanacaksın?" (How will you use the inside?).
- **Preset cards** in a 2-column grid (1 column below 360 px), each a real mini elevation drawn by the same SVG renderer
  as `StorageInteriorEditor` (read-only, ~96×140 px), with a name and a one-line use:
  - Wardrobe: **"Askılı + raflı"** (default revision interior: shelf / hanging / drawers → name it "Askı + çekmece"),
    **"Uzun askı"** (long coats, dresses), **"Çift askı"** (shirts, trousers), **"Çekmeceli"** (drawers + hanging,
    = `drawersHang`), **"Raflı"** (folded clothes, = `shelves`).
  - Bookcase: **"Kitaplık"**, **"Alt kapaklı kitaplık"**.
  - Card = a `BAY_PRESETS` key applied to *every bay of every module* (or "Standart" = revision default). Only presets
    for which `presetZones(p, ctx)` is non-null for the main template are shown.
- Below the grid, muted: "Sonra her sütunu tek tek değiştirebilirsin." (You can change each section later.)
- The ghost shows the chosen preset in 3D with doors drawn open (view state only, `useStorageView` on the ghost is out of
  scope → we show the 2D card only; see §11 R3).

### 4.4 Step 4 — Görünüm (Look)
- The three finish pickers (`KitchenLookRow`, unchanged) under "Kapak, kulp ve gövde".
- **Kapak stili** as small picture chips (Düz / Çerçeveli / Oluklu / Hasır — "Şeker" and "Çizgili" renamed, §8) — only when the type
  has doors; needs the declared `frontStyle` values of the main template revision (available on `lineOptions`/revision
  params, no API change) written to the draft? **Not supported by `StorageDraft`** → keep front style on the edit
  screen only (§9). Step 4 shows the three finish pickers only.
- Summary card (replaces "Özet"): "Kapaklı gardırop · 4,00 m × 260 cm · Askı + çekmece" and the estimate range if
  the estimate is computable from the draft (it is not today → omit; the chip appears after Oluştur).
- Primary: **Oluştur** (sticky, green). After success the sheet switches to the edit screen (§5) with the interior tab
  open and a one-time toast "Dolabın hazır. İç düzeni buradan değiştirebilirsin."

### 4.5 Data path (web only)
- `StorageDraft` gains `interiorPreset?: BayPreset | 'standard'` (web type in `storage.ts`, not persisted).
- `createStorage` (`kitchen.store.ts`) maps `plan.members`: for each storage member with an interior context,
  `config.interior = applyPresetToAll(defaultInterior(ctx), preset, ctx)`; a member that refuses the preset keeps its
  default and the result carries `presetSkipped: n` (shown as a note "2 bölümde bu düzen olmadı; standart bırakıldı").
  Still **one** `commitRun` → one undo step.
- `applyPresetToAll(interior, preset, ctx)` is a new pure helper in `storageInterior.ts` (loops `applyPreset` per bay).
- `storagePreview.ts` passes the preset into the previewed members so the ghost/summary match.

## 5. Edit screen (09m2)

One sheet, `StorageSheet` run step, rebuilt as **the wardrobe editor**. The separate module sheet stays for kitchen
modules and as a deep link, but storage members open the wardrobe editor focused on that module.

### 5.1 Layout (top to bottom)
1. **Header**: "Gardırop" + a small summary "4,00 m · 260 cm · 4 bölüm" + close ×.
2. **Bölüm şeridi (module strip)**: a horizontal strip of mini fronts, one per module, plus a first chip **"Tümü"**
   (All, default). Tapping a module selects it in the scene (existing `select`) and scopes the editor below to that
   module; tapping "Tümü" goes back. Same strip on phone (horizontal scroll, 44 px tall chips). Selecting a member in 3D
   or via the toolbar's "Ayarla" opens this sheet with that module selected.
3. **Tabs** (segmented control, sticky under the strip): **İç düzen** · **Görünüm** · **Ölçüler**. Default tab: İç düzen.
4. Tab content (below).
5. **Sticky footer**: secondary toggle **"Kapakları aç" / "Kapakları kapat"** (existing `StorageOpenButton` logic, now with
   text), the estimate as a quiet line "Tahmini ₺63.200–94.900" (tap → cost summary, existing chip action), and primary
   **Bitti** (Done, closes the sheet).

### 5.2 Tab "İç düzen" (interior) — the main canvas
- **Elevation first**, as large as allowed (desktop: full sheet width up to 360 px tall; phone: ≤ 40 % viewport height,
  as today) — `StorageInteriorEditor`'s elevation, unchanged rendering.
  - "Tümü" selected: the elevation shows the **first module** with a label "Tüm bölümlere uygulanır" (Applied to all
    sections) and every edit is written to all modules whose interior context accepts it (§5.5).
  - A module selected: that module, label "Sadece 2. bölüm".
- Each zone cell gets a **text label inside** when tall enough (≥ 28 px): "Raf ×3", "Askı", "Çekmece ×2", plus the cm.
  Doors drawn as now (hatch). Tap a cell → selected (as now; doors open in 3D as now).
- **Empty state** (nothing selected), above the elevation, a one-line instruction with an icon: "Değiştirmek istediğin
  bölüme dokun" (Tap the part you want to change), and directly under the elevation the **preset row as picture cards**
  (same cards as creation step 3, horizontal scroll), titled "Hazır düzenler". With "Tümü" a preset applies to every bay of
  every module; with one module, to every bay of that module (today: only the selected bay — that stays available as
  the zone toolbar's "Bu bölmeye uygula", §5.3).
- **Zone selected** → a compact **zone toolbar** directly under the elevation (on phone: pinned under the elevation, so
  the elevation never scrolls away):
  - Title in words: "Askı · 152 cm" (kind + height), not "1. bölme, 2. alan".
  - Kind as icon toggle buttons with text: [▤ Raf] [⌒ Askı] [☰ Çekmece].
  - Count stepper (only Raf/Çekmece): "Raf sayısı − 3 +".
  - Height stepper "− 152 cm +" (field behind a small "cm yaz" button on phone, to keep one row).
  - Actions with icons: **[⬍ Yatay böl]** (= `addZoneAbove`, was "Üstüne bölme ekle"), **[⬌ Dikey böl]**
    (= split bay, was "Ortadan ikiye böl"), **[🗑 Sil]** (remove zone).
  - "Daha fazla" (disclosure): Ön yüz (Açık / Kapaklı / Camlı → "Kapaksız / Kapaklı / Camlı kapak"), bay width stepper,
    "Bölmeyi sil", "Eşit dağıt", "Bu bölmeyi tüm bölmelere kopyala", Menteşe tarafı, "Bu bölmeye hazır düzen" (the
    per-bay presets), "Varsayılana dön".
- Desktop divider drag, keyboard shortcuts, refusals and notices: unchanged (`StorageInteriorEditor`).

### 5.3 Tab "Görünüm" (look)
- Finish pickers (`KitchenLookRow`, scope = run for "Tümü", module for one module — the picker's own scope switch is
  hidden here because the strip already decides the scope).
- Kapak stili as picture chips; Metal rengi and Cam rengi only when the wardrobe has metal/glass parts (glass: only if any
  zone front is GLASS or the type is sliding with glass mix) — else hidden.
- "Daha fazla seçenek": İç dekoru göster (decor toggle).

### 5.4 Tab "Ölçüler" (size)
- "Tümü": Yükseklik (Tavana kadar first), Derinlik, then "Daha fazla seçenek": Üst kutu ("Üst dolap" — top cupboard,
  §8), Sürgü paneli sayısı.
- One module: Genişlik chips (enabled ones only; one shared line "Bazı genişlikler bu bölüme uymuyor" with (i) listing
  the reasons once, instead of a sentence per chip), custom width, then "Daha fazla seçenek": Konum, Türünü değiştir
  (existing groups of `KitchenModuleSheet`).
- Bottom of the tab: "Bölüm ekle" (was "Modül ekle", now secondary) and "Bu bölümü sil" (one module only), and
  "Yeni dolap" (start another).

### 5.5 "Tümü" semantics (web only)
- Interior edit with "Tümü": the edit function (`setZoneKind`, `setCount`, `addZoneAbove`, `applyPreset`…) is applied to each
  storage member of the run whose interior is shape-compatible (same bay count and zone count in that bay); members it
  refuses are skipped and counted (note "1 bölümde uygulanamadı"). All writes in one `commitRun` → one undo step.
  New store action `setRunInterior(runId, edit: (interior, ctx) => InteriorEdit)` in `kitchen.store.ts` built from the
  existing `setModuleConfig` path (`fitInterior` + `resolveConfig`).
- Divider drags with "Tümü": allowed only when all compatible members have the same widths; else the elevation shows the
  first module with drags disabled and the hint "Sürüklemek için bir bölüm seç".
- Look with "Tümü" = run scope (exists). Size with "Tümü" = `setStorageRun` (exists).

### 5.6 Toolbar
`KitchenMemberToolbar` for storage members: show text labels on desktop ("Aç", "Düzenle", "Sil"), keep icons on phone with
`aria-label`s; the sliders button opens the wardrobe editor scoped to that module (not the kitchen module sheet).

## 6. Wireframes

### 6.1 Desktop (1280×800), side sheet 420 px — creation, step 3

```
┌──────────────────────────────────────────── 3D view (ghost with chosen interior) ─┐┌─ Dolap ─────────────── × ┐
│                                                                                     ││ ① Duvar ─ ② Tür ─ ❸ İç ─ ④ │
│                                                                                     ││ İçini nasıl kullanacaksın?│
│                                                                                     ││ ┌────────┐ ┌────────┐     │
│                                                                                     ││ │▔▔▔│▔▔▔ │ │▔▔▔│▔▔▔ │     │
│                                                                                     ││ │ ⌒ │ ⌒  │ │ ⌒ │ ⌒  │     │
│                                                                                     ││ │   │    │ │ ⌒ │ ⌒  │     │
│                                                                                     ││ │▭▭▭│▭▭▭ │ │   │    │     │
│                                                                                     ││ └────────┘ └────────┘     │
│                                                                                     ││ ● Askı + çekmece  ○ Çift  │
│                                                                                     ││ ┌────────┐ ┌────────┐     │
│                                                                                     ││ │ Uzun   │ │ Raflı  │ …   │
│                                                                                     ││ Sonra her bölmeyi tek tek │
│                                                                                     ││ değiştirebilirsin.        │
│                                                                                     ││┌────────┐┌──────────────┐│
│                                                                                     │││  Geri  ││    Devam  →  ││ sticky
└─────────────────────────────────────────────────────────────────────────────────────┘└───────────────────────────┘
```

### 6.2 Desktop — edit screen, "İç düzen" tab, a zone selected

```
┌─ Gardırop · 4,00 m · 260 cm · 4 bölüm ─────────── × ┐
│ [Tümü] [▯1] [▯2] [▯3] [▯4]                          │  module strip
│ ( İç düzen | Görünüm | Ölçüler )                    │  tabs, sticky
│ Tüm bölümlere uygulanır                             │
│        ┌──────────┬──────────┐                      │
│        │ Raf  36  │ Raf  36  │                      │
│        ├══════════┼──────────┤                      │
│        │▓Askı 152▓│ Askı 152 │  ← selected cell     │
│        │▓▓▓▓▓▓▓▓▓▓│          │                      │
│        ├──────────┼──────────┤                      │
│        │Çekm.×2 36│Çekm.×2 36│                      │
│        └──────────┴──────────┘                      │
│ Askı · 152 cm                                       │  zone toolbar
│ [▤ Raf] [⌒ Askı●] [☰ Çekmece]   Yükseklik − 152 +   │
│ [⬍ Yatay böl] [⬌ Dikey böl] [🗑 Sil]   Daha fazla ▾ │
│ Hazır düzenler  [mini][mini][mini][mini] →          │
│─────────────────────────────────────────────────────│
│ [Kapakları aç]   Tahmini ₺63.200–94.900   [ Bitti ] │  sticky footer
└─────────────────────────────────────────────────────┘
```

### 6.3 Phone (390×844), bottom sheet at the tall detent — edit screen

```
┌──────────── 3D (top ~30 %) ────────────┐
│        estimate moved to footer        │
├────────────────────────────────────────┤
│ ▁▁▁  Gardırop · 4 bölüm            ×   │
│ [Tümü][▯1][▯2][▯3][▯4] →               │ 44 px
│ ( İç düzen | Görünüm | Ölçüler )        │ 44 px
│   ┌──────┬──────┐                      │
│   │Raf 36│Raf 36│   elevation ≤ 40 %vh │
│   │▓Askı▓│ Askı │   (pinned, does not  │
│   │▓152 ▓│ 152  │    scroll away)      │
│   │Çk×2  │Çk×2  │                      │
│   └──────┴──────┘                      │
│ Askı · 152 cm                          │
│ [Raf][Askı●][Çekmece]                  │ 44 px each
│ Yükseklik  [−] 152 cm [+]              │
│ [⬍ Yatay böl][⬌ Dikey böl][🗑]  ⋯      │
│ ────── (scroll area ends) ──────       │
│ [Kapakları aç]  ~₺63–95 bin  [Bitti]   │ sticky
└────────────────────────────────────────┘
```

Phone creation steps use the same layout as desktop, one column, sticky footer; preset cards 2 per row (≥ 160 px wide).

## 7. Component-by-component changes

| File | Change | Part |
|---|---|---|
| `StorageSheet.tsx` | Split into `StorageCreateFlow` (steps 1–4 + step indicator) and `StorageEditor` (strip, tabs, footer). The file keeps the `Sheet` shell, the live region and the step derivation; the step bodies move to new files. | 09m1, 09m2 |
| new `StorageStepper.tsx` | The step indicator (`<ol>` with `aria-current="step"`, done steps are buttons). | 09m1 |
| new `StoragePresetCards.tsx` | Picture cards for interior presets (radio group); `StorageElevationThumb` inside. | 09m3 |
| `StorageInteriorEditor.tsx` | Extract the pure SVG/DOM elevation drawing into `StorageElevation` (props: view, selection, onSelect, readOnly, scale); the editor composes it. Cell labels in words. Empty state copy and preset row. Zone panel placement becomes "pinned under the elevation" on phone (CSS `sticky` inside the sheet scroller). `scope: 'run' | id` prop. | 09m2, 09m3 |
| `StorageZonePanel.tsx` | Becomes the compact zone toolbar; bay actions and hinge move into a "Daha fazla" `Disclosure`; per-bay presets move into it as "Bu bölmeye hazır düzen". Test ids kept (`storage-add-zone`, `storage-remove-zone`, `storage-split-bay`, …). | 09m2 |
| `StorageModuleSheet.tsx` | `ModuleSheet` routes storage members to the wardrobe editor with that module selected (`storageTool.runId` + new `storageTool.moduleId`). `StorageModuleSheet` kept as a thin wrapper for deep links/tests until 09m4 removes it. | 09m2 |
| new `StorageModuleStrip.tsx` | "Tümü" + mini fronts; `role="radiogroup"`; arrow keys move. Uses run order from `KitchenModuleList` helpers (no change to that component). | 09m2 |
| `KitchenModuleSheet.tsx` | **No behaviour change for kitchens.** Export the size/position/type groups as components (`ModuleSizeGroup`, `ModulePositionGroup`, `ModuleTypeGroup`) so the storage "Ölçüler" tab can reuse them; `KitchenModuleSheet` renders them exactly as today. Add an optional `compactRefusals` prop (default false) to the width chips. | 09m2 |
| `KitchenControls.tsx` | Optional `icon` on `ChipRadios` options (default none → kitchen unchanged). New `Tabs` segmented control (44 px). | 09m2 |
| `KitchenMemberToolbar.tsx` | Storage members: text labels on ≥ 768 px; sliders opens the wardrobe editor. Kitchen branch untouched. | 09m2 |
| `KitchenEstimateChip.tsx` | Storage: render inside the sheet footer while the storage sheet is open (prop `placement`); the floating pill keeps its kitchen behaviour; fix the 390 px overlap by truncating to "~₺63–95 bin" below 400 px. | 09m4 |
| `storage.ts` | `StorageDraft.interiorPreset`; `CREATION_PRESETS` per family. | 09m1 |
| `storageInterior.ts` | `applyPresetToAll`, `compatibleMembers`, `zoneTitle(zone, t)` (words). Pure, unit tested. | 09m1, 09m2 |
| `kitchen.store.ts` | `createStorage` applies `draft.interiorPreset`; new `setRunInterior(runId, edit, options)`. | 09m1, 09m2 |
| `storage.store.ts` | Tool state: `step` (1–4), `moduleId` (null = Tümü), `tab`. | 09m1, 09m2 |
| `storagePreview.ts` | Ghost/plan preview carries the preset. | 09m1 |
| `CustomDesignHub.tsx` | Cards get a small illustration (reuse `StorageElevationThumb` with a preset) and the CTA verb "Başla". Kitchen card unchanged. | 09m3 |
| `i18n/locales/tr.json`, `en.json` | §8. | 09m4 (keys needed by 09m1–3 are added in those parts) |

Reuse without kitchen UX change: `KitchenPlanPicker`, `KitchenLookRow`, `KitchenOptionPicker`, `Sheet`, `Disclosure`,
`ChipRadios` (new optional prop only), the module-sheet groups (extracted, same render). The kitchen Playwright and UI tests
must stay green unchanged — that is the guard.

### 7.1 Accessibility
- All new targets ≥ 44×44 px (strip chips, tabs, zone toolbar buttons, preset cards, footer buttons).
- Step indicator: `<nav aria-label="Adımlar"><ol>`; current `aria-current="step"`; focus moves to the step heading on
  change (as today).
- Preset cards and module strip: `role="radiogroup"` with roving tabindex; card accessible name = preset name + use line.
- Tabs: `role="tablist"`/`tab`/`tabpanel`, arrow keys.
- Elevation cell names change from "1. bölme, 2. alan: Askı, Kapaklı, 152 cm" to
  "Sol bölme, askı, kapaklı, 152 cm" (bay named by position when ≤ 3 bays: Sol / Orta / Sağ; else "2. bölme").
- Live region announces scope ("Tüm bölümlere uygulandı" / "2. bölüme uygulandı") and preset skips.
- Sticky footer must not cover the focused element (scroll-padding-bottom on the sheet scroller).

## 8. i18n — keys to add / rename (tr; en gloss)

Add (`editor.storage.*`):
| Key | tr | en |
|---|---|---|
| `flow.step.wall` / `.type` / `.interior` / `.look` | Duvar / Tür ve ölçü / İç düzen / Görünüm | Wall / Type & size / Interior / Look |
| `flow.stepsLabel` | Adımlar | Steps |
| `flow.wallTitle` | Dolabın duracağı duvarı seç | Pick the wall for the wardrobe |
| `flow.interiorTitle` | İçini nasıl kullanacaksın? | How will you use the inside? |
| `flow.interiorLater` | Sonra her sütunu tek tek değiştirebilirsin. | You can change each section later. |
| `flow.fit` | {{m}} m duvara {{count}} bölüm | {{count}} sections on a {{m}} m wall |
| `flow.ready` | Dolabın hazır. İç düzeni buradan değiştirebilirsin. | Your wardrobe is ready. Change the interior here. |
| `flow.presetSkipped` | {{count}} bölümde bu düzen olmadı; standart bırakıldı. | {{count}} section(s) could not take this layout; left standard. |
| `preset.standard` (+ `.use`) | Askı + çekmece · Günlük kullanım | Hanging + drawers · Everyday |
| `preset.<key>.use` for each `BAY_PRESETS` | Uzun askı · Mont, elbise; Çift askı · Gömlek, pantolon; Çekmeceli · Katlanan giysi ve iç çamaşırı; Raflı · Katlanan giysi; Kitaplık · Kitap ve obje; Alt kapaklı kitaplık · Altta kapalı dolap | uses |
| `editor.all` | Tümü | All |
| `editor.allHint` / `editor.oneHint` | Tüm bölümlere uygulanır / Sadece {{n}}. bölüm | Applies to all sections / Only section {{n}} |
| `editor.tab.interior` / `.look` / `.size` | İç düzen / Görünüm / Ölçüler | Interior / Look / Size |
| `editor.tapHint` | Değiştirmek istediğin bölüme dokun | Tap the part you want to change |
| `editor.done` | Bitti | Done |
| `editor.more` | Daha fazla seçenek | More options |
| `editor.skipped` | {{count}} bölümde uygulanamadı | Could not apply to {{count}} section(s) |
| `editor.dragNeedsOne` | Sürüklemek için bir bölüm seç | Pick one section to drag |
| `editor.widthsHidden` | Bazı genişlikler bu bölüme uymuyor | Some widths don't fit this section |
| `interior.splitH` / `.splitV` | Yatay böl / Dikey böl | Split across / Split down |
| `interior.zoneTitleWords` | {{kind}} · {{cm}} cm | {{kind}} · {{cm}} cm |
| `interior.bayPos.left/middle/right` | Sol / Orta / Sağ | Left / Middle / Right |
| `interior.applyToBay` | Bu bölmeye hazır düzen | Ready layout for this section |

Rename (value change, key kept unless noted):
| Key | Old | New |
|---|---|---|
| `interior.addZone` | Üstüne bölme ekle | Yatay böl (key kept; `splitH` aliases it) |
| `interior.bay.split` | Ortadan ikiye böl | Dikey böl |
| `interior.title` | Raflar ve bölümler | İç düzen |
| `interior.selectHint` | Düzenlemek için bir bölüm seçin. | Değiştirmek istediğin bölüme dokun |
| `interior.front.OPEN` | Açık | Kapaksız |
| `interior.front.label` | Ön yüz | Kapak |
| `interior.remainder` | kalan | kalan boşluk |
| `option.frontStyle.shaker` | Şeker | Çerçeveli |
| `option.frontStyle.fluted` | Çizgili | Oluklu (a fluted front; "Çizgili" reads as striped and is the wallpaper word) |
| `row.topBox` | Üst kutu | Üst dolap |
| `option.topBox.none` | Yok | Üst dolap yok |
| `shape.straight/L/U` | Düz hat / L hat / U hat | Tek duvar / L köşe / U köşe |
| `summary.counts` | {{runs}} dizi, {{modules}} modül | replaced by `flow.fit` (key removed in 09m4) |
| `newRun` | Yeni dolap | Yeni dolap ekle |
| `kitchen.moduleList.listTitle` | Dizideki modüller | **unchanged** (kitchen); storage no longer renders the list |

**Vocabulary (owner decision 1, 2026-11-26).** A module (one vertical unit of a run) is a **"bölüm"** in storage copy
("kanat" was dropped: it also means a door leaf). Inside one bölüm, a vertical section is a **"sütun"** (bay; was "bölme", replaced in the 09m1 review) and a
horizontal sub-area is an **"alan"** (zone); "bölme" is not used at all, and the horizontal/vertical splits are the
verbs "Yatay böl" / "Dikey böl". Visible zone names say what is in it (Raf, Askı, Çekmece); "alan" is kept for the rare
sentence that must name the zone itself (labels read by screen readers, refusals). "dizi" and "modül" no longer appear in
storage copy. `storage.interior.i18n.test.ts` gets a check that no storage string uses "bölme" for a zone and that
"dizi"/"modül"/"kanat" no longer appear in `editor.storage.*` values. Risk to watch in the owner round: "bölüm" and
"bölme" share a root; if users mix them up, the fallback is "sütun" for a bay (a key-value change only).

## 9. Non-goals and engine/API impact

- **No engine, schema or API change.** Everything is composed from existing store actions (`createStorage`, `setStorageRun`,
  `setModuleConfig`, `setLook`, `insertModule`, `removeModule`) and the pure helpers in `storageInterior.ts`.
  `interiorPreset` is a web draft field; the scene stores the resulting `config.interior` as today.
- Not in scope: depth and front style during creation (`StorageDraft` has no field the planner reads; adding one is a
  `planStorage` change → later), a 3D interior preview with doors open on the ghost, new presets beyond `BAY_PRESETS`,
  hub restructuring for the kitchen, kitchen sheet changes, price breakdown per module, drag-to-reorder in the strip.
- Not in scope: fixing the dark 3D rendering seen in headless captures (software GL); verify on a real GPU in the owner round.

## 10. Parts (one implementation agent each, in order; small commits per step)

### 09m1 — Creation flow (steps, interior step, preset in the plan)
Files: `StorageSheet.tsx`, new `StorageCreateFlow.tsx`, new `StorageStepper.tsx`, `storage.ts`, `storageInterior.ts`
(`applyPresetToAll`), `kitchen.store.ts` (`createStorage`), `storagePreview.ts`, `storage.store.ts`, tr/en keys `flow.*`,
`preset.*.use`, shape renames. Preset step uses **text radio cards** until 09m3 adds thumbnails.
Done when: unit tests (`storage.tool.store.test.ts`: preset applied to every member, skip count, one undo step;
`storageInterior.test.ts`: `applyPresetToAll`); `StorageSheet.ui.test.tsx` updated for 4 steps, sticky primary, back
navigation via the stepper, focus on step change; Playwright `startStorage` helper goes 1→2→3→4 (`storage-next` on each
step, `storage-create` on step 4, new `storage-step-<n>` ids) and one spec asserts a "Uzun askı" creation yields
HANG-only bays; screenshots of the 4 steps at 1280 and 390 committed to `CV3-09m-after/`; kitchen tests untouched and green.

### 09m2 — Edit screen with the interior first
Files: new `StorageEditor.tsx`, `StorageModuleStrip.tsx`; `StorageInteriorEditor.tsx` (extract `StorageElevation`, scope,
labels in cells, pinned zone toolbar on phone), `StorageZonePanel.tsx` (compact toolbar + "Daha fazla"),
`StorageModuleSheet.tsx` (routing), `KitchenModuleSheet.tsx` (extract groups, `compactRefusals`), `KitchenControls.tsx`
(`Tabs`, chip `icon`), `KitchenMemberToolbar.tsx` (storage labels/route), `kitchen.store.ts` (`setRunInterior`),
`storageInterior.ts` (`compatibleMembers`, `zoneTitle`), `storage.store.ts` (`moduleId`, `tab`).
Done when: unit tests for `setRunInterior` (all compatible members change, incompatible skipped and counted, one undo
step) and `compatibleMembers`; UI tests: default tab İç düzen, "Tümü" scope label, strip selection selects in scene, tabs
keyboard, zone toolbar actions call the same helpers, elevation stays visible after selecting a zone at 390 px; the
existing `StorageInteriorEditor.ui.test.tsx` / a11y tests pass with updated queries; Playwright `storage-editor.spec.ts`:
"Ayarla" → wardrobe editor (`storage-editor`, `storage-module-strip`, `storage-tab-interior`) instead of
`kitchen-module-sheet`, zone ids unchanged, a new case "Tümü: Raf on zone b1z1 changes all 4 modules", the phone 40 % check
kept; `KitchenModuleEditing*.ui.test.tsx` and kitchen Playwright untouched and green; screenshots at both widths.

### 09m3 — Visual presets, thumbnails, picture chips
Files: new `StoragePresetCards.tsx`, `StorageElevationThumb` (read-only `StorageElevation` at small scale), type cards in
step 2, front-style picture chips (Görünüm tab), hub card illustrations in `CustomDesignHub.tsx`.
Done when: UI tests (cards render one per available preset of the main template; radio semantics; a preset that
`presetZones` refuses is not shown); visual snapshot of thumbnails is stable (DOM snapshot, not pixels); Playwright picks a
preset by card name; screenshots at both widths; bundle size delta noted (< 5 kB gz).

### 09m4 — Copy, i18n and polish
Files: `tr.json`, `en.json` (§8 renames, removal of `summary.counts`), `storage.interior.i18n.test.ts` (word checks),
`KitchenEstimateChip.tsx` (storage in footer, phone truncation), toast "Dolabın hazır…", toolbar text labels, removal of
the now-unused `StorageModuleSheet` wrapper and the run-sheet module list for storage, docs: As-built note in this file
and in `CV3-09-storage-systems.md` §7.
Done when: i18n parity test green (tr/en same keys), no "dizi"/"modül"/"kanat" in storage values, Playwright selectors use
the new names (`Yatay böl`, `Dikey böl`, `Kapaksız`), the 390 px estimate no longer overlaps the FABs (bounding-box check in
Playwright), full `storage-editor.spec.ts` + kitchen specs green on desktop and mobile projects; final screenshot set at
1280 and 390 replaces `CV3-09m-after/`.

## 11. Self-review (rev 1 → rev 2)

- **R1 — "Tümü" can silently do the wrong thing.** Modules differ (corner bölüm, different widths, sliding panels): rev 1
  applied every edit to all modules. Rev 2: only shape-compatible members, skipped ones counted and announced; divider
  drags need one module. Corner modules (`fixed-bays`) are always skipped for bay-width edits.
- **R2 — Creation scope creep.** Rev 1 put depth and front style in creation steps; neither is in `StorageDraft` nor read
  by `planStorage`, so it would need an engine change. Rev 2 keeps them on the edit screen (§9).
- **R3 — 3D preview of the interior during creation.** Opening doors on the ghost needs `useStorageView` on ghost meshes
  (not built). Rev 2 relies on the 2D preset cards; noted as a later improvement.
- **R4 — Kitchen regression risk.** The edit screen reuses `KitchenModuleSheet` internals. Rev 2 extracts groups with
  identical render and requires the kitchen UI and Playwright tests to pass unchanged in every part.
- **R5 — Too many steps for a power user?** Four steps with good defaults: a user can press Devam three times and Oluştur;
  the stepper makes it skippable backward. Kept.
- **R6 — "kanat" vs "modül".** "Kanat" can also mean a door leaf. Resolved by owner decision 1: the module is a "bölüm"
  (see §8), and "bölme" stays the vertical section inside it.
- **R7 — Test churn.** Keeping existing test ids (`storage-zone-*`, `storage-add-zone`, `storage-create`, `storage-next`,
  `storage-run` → now on the editor root) limits Playwright edits to the helpers and the Ayarla route.
- **R8 — Phone sticky elements.** Strip + tabs + footer + pinned toolbar could eat the 390 px sheet. Rev 2: at the tall
  detent the 3D keeps ~30 %; strip and tabs collapse into one row ("Tümü ▾" dropdown + tabs) below 400 px if the measured
  sheet content height is < 360 px.

## 12. Decisions (owner, 2026-11-26)

Open questions of rev 2 are closed; the text above is adjusted accordingly.

1. **Module = "bölüm"** (not "kanat"). The zone is a plain "alan". The bay is a **"sütun"** (the §8 fallback, applied in
   review: "bölüm" and "bölme" share a root and read almost alike, the very confusion the redesign removes); "bölme" no
   longer appears in `editor.storage.*` (guarded in `storage.interior.i18n.test.ts`; "bölme duvarı" for a partition wall
   lives outside storage copy and is unchanged). See §8, Vocabulary.
2. **"Tavana kadar" is the default height when it fits**: the draft starts on "Tavana kadar" if the ceiling is within the
   main template's height range and the plan has no `ceilingLow` warning; otherwise on the template's standard height.
3. **No explicit skip** on the interior step ("Sonra karar veririm" is not added): a default preset card is preselected
   and "Devam" moves on.

## 13. As built (09m1)

- **Files:** new `StorageCreateFlow.tsx` (steps 1-4, sticky footer), `StorageStepper.tsx`, `StoragePresetCards.tsx` (`CardRadios` + preset cards),
  `StorageTypeCards.tsx` (placeholder SVG fronts; 09m3 replaces them), `StorageElevationThumb.tsx` (read-only elevation reusing `ZoneGlyph`,
  now exported from `StorageInteriorEditor.tsx`). `StorageSheet.tsx` keeps the shell, live region and run step. `storage.store.ts`: tool state
  `step` (1-4) and `setStorageStep` (view state, no scene write). `storage.ts`: `StorageDraft.interiorPreset`, `CREATION_PRESETS`,
  `applyCreationPreset`, `creationPresetsFor`. `storageInterior.ts`: `applyPresetToAll`. `kitchen.store.ts`: `planStorageDraft` applies the preset,
  so the ghost plan and `createStorage` (one `commitRun`, one undo step, `presetSkipped` in the result) build the same interior; the existing
  `storageEnabled()` guard (flags + not read-only) covers it. `KitchenPlanPicker` gains `compact` (kitchen unchanged).
- **Deviations:** (1) interior cards are real mini elevations already in 09m1 (owner request); 09m3 reuses them. (2) A preset is judged by
  `configuredItemProblem`, not only by resolving the interior; a tall module that would need one door over `STORAGE_DOOR_MAX_H` (a long hang at
  "Tavana kadar") gets the smallest declared top box; a card is shown only when at least one module takes the preset (the spec said
  `presetZones` non-null). (3) "Tavana kadar" resolves to 2.59 m on a 2.6 m ceiling (the 4 mm gap, 1 cm step), so the line reads "Yükseklik: 259 cm".
  (4) Standard card name: "Askı + çekmece" for wardrobes, "Standart" otherwise; a TV unit shows only that card plus a note. (5) Step labels
  wrap to two lines on a phone ("Tür ve / ölçü"; review: no truncation); the accessible names are complete. (6) The Playwright helper picks "240 cm" for wardrobes by default so older
  specs keep their geometry; the new spec covers the default. (7) Steps 2-4 "Özet" box is replaced by the fit line (step 2) and the summary line (step 4).
- **Tests:** unit tests in `storageInterior.test.ts`, `storage.tool.store.test.ts`, `StorageSheet.ui.test.tsx`; Playwright `storage-editor.spec.ts`
  26/26 on desktop and mobile. After-screenshots: `CV3-09m-after/` (desktop 1280x800, phone 390x844, steps 1-4).

## 14. As built (09m2)

- **Files:** new `StorageEditor.tsx` (the run step: sticky strip + tabs + pinned elevation, tab panels, sticky footer), `StorageModuleStrip.tsx`
  (radio group over the scene selection), `StorageEditorPresets.tsx` (ready layouts as picture cards in a sideways-scrolling row),
  `StorageZoneGlyph.tsx` (`ZoneGlyph` moved out of the editor, re-exported). `StorageInteriorEditor.tsx`: `scope` (`one` | `all`), cell labels in words,
  the hint "Değiştirmek istediğin alana dokun", the elevation / hint / notice portalled into the editor's sticky block (`pinTo`), phone elevation about
  34 % of the screen height (the 40 % cap stays). `StorageZonePanel.tsx` is the compact toolbar ([Raf][Askı][Çekmece], count and height steppers,
  Yatay böl / Dikey böl / Sil, the rest under "Daha fazla": front, height in cm, sütun width, add / delete / equalise / copy, hinge, "Bu sütuna hazır düzen").
  `KitchenModuleSheet.tsx` exports `useModuleData`, `ModuleWidthSection` (with `compactRefusals`), `ModulePositionSection`, `ModuleTypeSection`; the kitchen
  renders them as before. `KitchenControls.tsx`: `Tabs` (+ `hideReasons` on `ChipRadios`, default off). `kitchen.store.ts`: `setRunInterior`
  (pure half `applyRunInterior` in `storage.ts`; `RUN_ACTION_NAMES`, so read-only and AI phases refuse). `storage.store.ts`: `tab`, `setStorageTab`,
  `openStorageEditor`. `KitchenEstimateChip.tsx`: `useFamilyRange` (the footer reads the same band as the chip). `StorageSheet.tsx` shrinks to the shell.
- **Scope = scene selection (deviation from §5.5 / §7 `storageTool.moduleId`).** The editor is scoped to the selected member of its run and is "Tümü" when
  none is, so a tap in 3D, the strip and "Ayarla" cannot disagree. Consequences: the hub opens a storage run on "Tümü" (it no longer selects the first
  module); `ModuleSheet` for a storage member only forwards to `openStorageEditor` (the old stacked module sheet is gone for storage; 09m4 deletes the wrapper).
- **"Tümü" semantics.** `setRunInterior(runId, edit, { reference })`: `edit` is a function of each module's `InteriorView` (a superset of the spec's `(interior, ctx)`,
  zone edits need the resolved layout). Only modules of the reference's shape (bay count, zone count per bay) take a zone edit; the others, and any the edit or
  `resolveConfig` refuses, are skipped and counted ("N bölümde uygulanamadı", also a polite live announcement). Presets and "Varsayılana dön" go to every module
  (no reference). A divider drag needs all compatible modules to be alike (same interior and size); else no handles and "Sürüklemek için bir bölüm seç".
  A coalesced stepper chain is one undo entry. A ready-layout card is shown only when the engine accepts the whole module with it (a long hang at "Tavana kadar"
  needs a top box the editor does not add silently; lower the height or pick the layout in creation).
- **Görünüm / Ölçüler.** Look rows (picker without its own scope switch: `scopesOf` for a storage target is `['run']` or `['module']`), front style, metal colour
  (only with a sliding type, a hanging zone or glass), glass colour (only with a glass front or `alt-glass` panels), decor under "Daha fazla seçenek". Size, "Tümü":
  height with "Tavana kadar" first (the "Şu an" line names an added top box), depth, top box and panel count under "Daha fazla seçenek". Size, one bölüm: width chips
  with the refusals said once behind "Nedenleri göster", position and type under "Daha fazla seçenek". "Bölüm ekle", "Bu bölümü sil" (the toolbar's confirm path),
  "Yeni dolap" at the bottom.
- **Not done here (later parts):** `ChipRadios` has no `icon` prop (the kind buttons put the icon in the label); the floating estimate chip is unchanged and the footer repeats the band (09m4
  moves it); "Üst kutu" / "Kapaksız" / "Yatay böl" key renames stay with 09m4 (the toolbar uses the new `interior.splitH` / `splitV` keys); picture chips for front style are 09m3.
  Toolbar text labels (Aç / Düzenle / Sil) show from 768 px for storage members only.
- **09m1 review leftovers:** interior refusal and reason strings say "bölüm", not "modül"; the step 4 summary says "Tavana kadar için N cm üst kutu eklendi." when a top
  box was added; the code comment quoting "Üstüne bölme ekle" is updated.
- **Phone / desktop layout:** the strip and tabs stick on every size; the elevation is pinned only on a phone (the sheet opens at the tall detent when the editor opens or a zone is selected, the
  picture is about 30 % of the screen); on desktop the picture is at most 36 % of the window height and scrolls with the toolbar (a 600 px sheet cannot keep both in view). The sheet's scroller gets
  scroll padding for the sticky parts. `itemDims.guard.test.ts` allow-list gained the new template reads.
- **Tests:** unit tests for `compatibleMembers` / `allAlike` / names, `setRunInterior` (all compatible change, skipped counted, one undo step, coalesce, preview, guards), tab and
  `openStorageEditor` state, `Tabs`, the editor (default tab, strip scope, arrow keys, Tümü apply and skip count, pinned elevation at 390 px, labels, toolbar, tabs content,
  footer); Playwright `storage-editor.spec.ts` updated (Ayarla opens the wardrobe editor) plus a "Tümü" case. After-screenshots: `CV3-09m-after/edit-{desktop,phone}-*.png`
  (interior Tümü, zone selected, one bölüm, Görünüm, Ölçüler Tümü, Ölçüler one bölüm).

## 15. As built (09m3 and 09m4)

- **Pictures (09m3).** New `StoragePictures.tsx`: `TypePicture` (Kapaklı, Sürgülü, Açık fronts for the step 2 cards, replacing the placeholder drawings of
  `StorageTypeCards`), `FrontStylePicture` (düz, çerçeveli, oluklu, hasır swatches inside the Görünüm tab's front-style chips, `data-testid="front-style-<key>"`),
  `HubPicture` (gardırop, kitaplık, TV ünitesi, vestiyer for the hub cards, with a "Başla" label; the kitchen and the "yakında" wall cards keep their glyph). Plain
  inline SVG, `currentColor` and the ink fills, `aria-hidden`, no external assets; about 2.2 kB gz of source (the whole 09m3/09m4 source diff is about 7 kB gz before
  minification; no build was measured, the < 5 kB gz budget is met by the pictures themselves). The interior preset cards already used the real mini elevations
  (09m1); `StorageEditorPresets` reuses them. Tests: `StoragePictures.ui.test.tsx` (a different picture per type, style and hub art; an inline DOM snapshot) and the
  front-style chip assertion in `StorageSheet.ui.test.tsx`.
- **Copy (09m4).** The §8 renames are in `tr.json` and `en.json`: `interior.addZone` "Yatay böl", `interior.bay.split` "Dikey böl", `interior.title` "İç düzen",
  `interior.front.OPEN` "Kapaksız", `interior.front.label` "Kapak", `interior.remainder` "kalan boşluk", `option.frontStyle.shaker` "Çerçeveli", `row.topBox` "Üst dolap",
  `option.topBox.none` "Üst dolap yok", `newRun` "Yeni dolap ekle"; `summary.counts` is removed; the remaining "dizi"/"modül" in storage values (the two warnings, the
  picker scope and total) say "bölüm". `storage.interior.i18n.test.ts` checks that no storage string says "bölme", "dizi", "modül" or "kanat". **Deviations:** (1) the
  brief named the front style "oluklu", so `fluted` reads "Oluklu" (the spec kept "Çizgili"); (2) the top box is "Üst dolap" in every storage string (the labels, the
  note "Tavana kadar için N cm üst dolap eklendi.", the refusal reasons), as §8 says, not "Üst kutu".
- **Estimate placement (09m4).** `KitchenEstimateChip` has `placement="footer"` (storage): the wardrobe editor's footer renders the chip component as the quiet line
  "Tahmini ₺…" (a button to the cost summary, with the same spoken name as the pill); the floating pill hides while the editor is open. Below 400 px the floating
  storage pill reads "~₺63–95 bin" (no KDV text) and, below md, keeps left of the tool rail (`max-md:mr-14`): the Playwright bounding-box check found it under
  "Özelleştir" at 390 px and the margin is the fix. The kitchen pill is unchanged. `estimate.payload.guard.test.ts` allows `StorageEditor.tsx` (mounts the chip).
- **Toolbar labels, cleanup (09m4).** The storage member toolbar shows text beside the icon from 768 px for Aç, Değiştir, Düzenle and Kaldır (Sil). The `StorageModuleSheet`
  component is gone (the file keeps `ModuleSheet`, which forwards a storage member to the editor); `KitchenModuleSheet` lost its unused `extra` prop. Two typecheck
  errors of 09m2 (`headingRef` type, a module type guard in the toolbar) are fixed; `itemDims.guard.test.ts` allow-list updated.
- **09m2 review leftovers.** (1) At "Tavana kadar" a ready layout that needs a top cupboard shows disabled with "Üst dolap gerekir" and a button "Üst dolap ekle"
  that adds the smallest declared top cupboard and applies the layout (`setRunPresetWithTopBox`, pure half `applyPresetWithTopBox` reusing `withPreset` of the
  creation flow): one undo step, "Tümü" or one bölüm; a layout no top cupboard helps is still not shown. (2) Cell labels always carry the size with the unit:
  "Raf ×1 · 36 cm", "Askı · 152 cm"; in a narrow cell two lines ("Çekmece ×3" / "36 cm"), or the size alone ("36 cm"; the cell's glyph says the kind); a sliver has no text
  (its accessible name says all). (3) The "…Tümü'nden değişir" line of Ölçüler shows only with one bölüm selected. (4) Phone, one bölüm selected: the floating member toolbar
  has no free place between the top buttons and the full-height sheet, so it is not rendered while the wardrobe editor is open on a phone ("Bitti" brings it back; the
  strip, "Kapakları aç" and Ölçüler cover what it does there). (5) Phone, Tümü: a "Hazır düzenler" link beside the scope hint scrolls the cards to the top of the scrolling
  part; on a phone the cards' explanatory line is spoken only so the whole card fits above the footer.
- **Tests.** Unit: web 587 files / 7247 tests, scene-engine 8264, scene-schema 518, api 4747 (the web and engine runs include the new tests above). Playwright
  `storage-editor.spec.ts` and `kitchen-editor.spec.ts` on the desktop and mobile projects against :5574 (45 passed, 3 skipped by design), with two new cases (new names,
  front-style pictures, the top-cupboard card and the phone jump link; the phone toolbar and pill checks at 390 px).
- **Screenshots.** `CV3-09m-after/` is re-taken in full at 1280x800 and 390x844: `{desktop,phone}-0-hub`, `-1-wall` to `-4-look` (creation) and
  `edit-{desktop,phone}-1` to `-7` (interior Tümü, zone selected, one bölüm, Görünüm, Ölçüler Tümü, Ölçüler one bölüm, interior Tümü with the ready layouts).
- **Polish (after 09m4).** (1) Phone creation: the sheet opens at 70 % of the screen (`halfRatio`) instead of 50 %, and the three wardrobe types of step 2 sit in one
  row with a shorter picture (`CardRadios` `compact`); at 390x844 step 3 shows the first row of two preset cards (y 428-615) fully above the footer (top 775), and step 2
  shows the types and the first height rows without scrolling. (2) Phone editor, Tümü / no zone selected: the ready layouts are a compact sideways row pinned right under
  the elevation (`StorageEditorPresets` `part="cards"` inside the pinned block; "Varsayılana dön" stays in the scrolling part); the elevation stays 30 % of the screen
  (cap 40 %). A card that needs a top cupboard is itself the "Üst dolap ekle" button there (no room for a button under it; one undo step as before); the "Hazır düzenler"
  jump link of §15 is gone. (3) Copy: the hub TV card reads "açık raflı"; the `front-height` and `door-width` reasons say "sen" (daralt / böl / ekle); the i18n guard also
  covers the hub storage cards and the sen form. (4) `applyPresetWithTopBox` returns the same scene when nothing applied (no refusal), so `commitRun` writes no empty undo step
  (test in `storage.tool.store.test.ts`). (5) Re-taken: `phone-2-type`, `phone-3-interior`, `phone-4-look`, `edit-phone-7-interior-tumu-presets`. Kitchen unchanged.

### Test feedback 1 (owner, 2026-11-28)

Four findings from the owner's manual test, each fixed in its own commit with a test; screenshots in `CV3-09m-after/feedback-*` (`-before-` / `-after-`, `desktop` and `phone`).

1. **"Daha fazla seçenek" looked empty (Görünüm).** The expander was not empty: İç dekoru göster (`storage-decor`) was inside it, but under the sheet's sticky footer, and the sheet did not scroll to
   it, so opening it showed nothing. `Disclosure` has a `reveal` prop (used by the three storage disclosures and the zone one): opening scrolls the content into view; the editor's scroll padding keeps
   it above the footer. The disclosure is only rendered when the toggle exists (the template declares `decor`), so it is never empty. Playwright: the toggle lies fully above the footer.
2. **The bookcase showed no books until something changed.** Root cause: `StorageFill.dispose()` also cleared the fill's `group`. The dev root (`StrictMode`) runs an effect's cleanup and then the effect
   again on the same memoised fill, so the fill that stayed in use had lost its instanced meshes (`storage-fill` had 0 children); a decor toggle, a resize or any edit built a new fill and the books
   came. `dispose` now only frees the GPU resources (the renderer re-uploads them); the draws stay. Test: `storageFillState.test.ts` (fails before), and a Playwright check that the fill meshes are
   there on creation and after save and reload. The creation preview is the green ghost box, which draws no fill by design.
3. **Side view: an empty bottom.** The run's plinth is a board 2 cm behind the carcass front (`toeRecess`); its return at an open end stopped at that board, so from the end a slit of that width stayed open under
   the side panel. For storage runs (`lineKind` `STORAGE`) the `PLINTH_RETURN` now runs on to the carcass front, flush with the exposed side, so the side looks closed from floor to top. Only
   `runs/parts.ts` changed, behind the storage check: `kitchen-digest.txt` and the kitchen differential test are unchanged, and no golden file changed (none covers a storage return's length); the new
   test is in `storageRuns.test.ts`. The end panel (a module that caps the run) is unchanged. If the owner meant another hole (e.g. a run end with a visible gap to the wall), the screenshot is needed.
4. **Camera in the editor and the pickers.** The default orbit view hid the wardrobe behind the sheet (a dark wall of it filling a corner). `StorageEditor` now asks the camera framer to hold the whole wardrobe,
   or the selected bölüm, from the front, when the editor opens and when the scope, the tab or a picker changes (not on every edit). `FrameRequest` has an optional `visible` window (fractions of the canvas
   the sheets leave free) and `height`; the rig's `visibleFramePose` fits the front into it with padding and puts the target at its centre (the zone frame of `exposeZone` is unchanged without `visible`).
   Desktop: the part left of the 420 px card (the picker's card too). Phone: the editor sheet is full height, so while a picker is open it steps down to `small` and the wardrobe is whole above the picker
   (back to `full` when the picker closes); with the editor alone the canvas is a 20 px strip, so nothing new can be seen there. The kitchen camera is not touched. Tests: `storageFrame.test.ts` (pose math) and
   a Playwright check that the projected wardrobe corners lie inside the free part (desktop and 390 px).
5. **Phone ready layouts (polish review).** A card that needs a top cupboard no longer has a green border and a caption that reads as an add button: the layout name stays the main text, with a small "+ Üst dolap"
   line (the card is still the add button; its accessible name says so).

### Wall width (09w, owner, 2026-11-28)

Owner test: "the user should decide whether the wardrobes cover the whole wall" and "it still comes covering the whole wall". A new run now covers a chosen width, not the free wall.

- **Engine (`planStorage`).** `StoragePlanRequest.span?: { width, align }` (metres; `align` is `left | center | right` seen from inside the room facing the wall, resolved to the wall's `u` direction from `dir` and `inwardNormal`). On **one** picked wall the free stretch that can hold the width at that side is chosen (a door or window splits the wall into stretches; if none holds it, the longest, clamped), the window is cut out of it and the existing split puts equal modules on the template step in it, with **no filler** (the width is built exactly; `built >= width - 0.0099`). The TV unit sits at the side instead of being centred. No `span` = the whole free wall, byte for byte as before (the kitchen planner and its golden / differential tests are untouched; only `storage/plan.ts` changed). A width that cannot be built is `{ refused: 'span', nearest }` (nearest buildable width on this wall, or null): too narrow for the template, wider than the longest free stretch, a TV unit above 2.4 m, a sliding width between its two templates. A wall with no free stretch keeps the plain "nothing" refusal. `StoragePlan.free` is the longest free stretch of a single wall (metres), whatever width was asked; `storageFeasibleWidths(catalog, preset, mainProductId, maxLen)` lists the widths a template can build (1 cm step for the line's templates).
- **Web.** `StorageDraft.span?: { width: number | 'wall'; align }` (not persisted). `planStorageDraft` passes `engineSpan(draft)` (a number on exactly one wall) to every template candidate; among refusals the one whose nearest width is closest to the asked one wins, so the sentence is "Bu genişlikte kurulamıyor; en yakın 180 cm." (`editor.kitchen.refuse.spanNearest`). `createStorage` is unchanged (one `commitRun`, one undo step), and the ghost, the 3D and the built run all read the same draft.
- **Step 2 "Tür ve ölçü".** New `StorageWidthPicker` under the height: chips **Tüm duvar** | **{N} cm**; with a chosen width a stepper (−10, −1, value, +1, +10 cm; each press snaps to a buildable width, the ends disable) and **Sol / Orta / Sağ** chips; a line "Duvarda N cm boş kalır" (free wall minus what is built; "Duvarın tamamını kaplar" for Tüm duvar). The fit line reads "2,40 m genişliğe 2 bölüm" (the covered width) with a chosen width and the old "4,00 m duvara 4 bölüm" with Tüm duvar; the step 4 summary shows the covered width.
- **Defaults.** Decided in the flow's existing default effect (one `setDraft`, with the height and the look) once a wall is picked, and again after a wall or type change: the family's standard width, snapped down to a buildable one and clamped to the wall; "Tüm duvar" when the wall is no wider than that. Standard widths (`DEFAULT_SPAN_WIDTH`): hinged and open wardrobe 240 cm, sliding 200 cm, bookcase 180 cm, TV unit 180 cm, vestiyer 120 cm. Alignment defaults to **Orta** for all (owner may prefer Sol/Sağ for wardrobes: one constant, `DEFAULT_SPAN_ALIGN`).
- **Several walls (L / U).** The width choice is not offered: two or three picked walls always fill, because the corner modules need both legs; the step says so ("Köşeli yerleşimde seçtiğin duvarların tamamı kullanılır…") and `engineSpan` is undefined. Per-wall widths are a follow-up.
- **Ölçüler (afterwards).** Already possible with the existing actions: "Bölüm ekle" and "Bu bölümü sil" at either end, each bölüm's width chips and its position stepper (one undo step each). A whole-run **Sol / Orta / Sağ** shift and a run-width stepper in Ölçüler "Tümü" are **not** built here (they need a run-level action that moves the run's `inset` against corner links and obstacles): follow-up.
- **Tests.** Engine `planStorage.span.test.ts` (width, alignment on a wall and its opposite wall, door, TV, sliding, no filler, several walls, refusals with the nearest width, `free`, `storageFeasibleWidths`); web `storage.tool.store.test.ts` (span previews, alignment, one undo step, refusal key, sliding wide template, defaults per preset) and `StorageSheet.ui.test.tsx` (default 240 cm centred, Tüm duvar, stepper snapping, alignment, type change decides again, two walls). Playwright `storage-editor.spec.ts`: the helper `startStorage` clicks "Tüm duvar" by default (`width: 'default'` keeps the flow's choice, a number picks that width) so the older cases keep their geometry; the 09m1 case expects the standard 240 cm; a new case covers the default, Tüm duvar and a chosen width and side.

### Bölüm count (owner, 2026-11-29)

Owner decision: the default stays (240 cm hinged = 2 bölüm of 120 cm, each with two 60 cm doors), but step 2 lets the user choose more, narrower bölüm for the same width.

- **Engine.** `StorageSpan.count?: number` (only with a `span` on one wall): `planStorage` builds exactly that many modules of equal width on the template step (the remainder is spread in whole steps, so widths differ by at most one step), no filler. Without `count` the split is byte-for-byte the old one (fewest modules the template maximum allows); asking for the default count gives the same plan. A count that cannot be built (too few for the maximum width, too many for the minimum) is `{ refused: 'span', nearest }`. `storageFeasibleCounts(catalog, preset, mainProductId, width)` lists `{ count, width }` (widest bölüm) for an exact width; a TV unit (one module) lists none. The kitchen planner and its golden / differential tests are untouched. Door counts follow from the bölüm width (one leaf up to 60 cm clear, two above), so the template's width range is the whole rule.
- **Web.** `StorageSpanChoice.count?`; `engineSpan` passes it (never for several walls); `spanCounts` merges the counts of the preset's templates. Step 2: **Bölüm sayısı** chips under the width stepper ("2 bölüm · 120 cm", "3 bölüm · 80 cm", ...), shown only when the chosen width offers more than one count; the selected chip is the count the plan builds now (the default when nothing was chosen). Changing the width keeps the count while it can still be built, otherwise it falls back to the default. Ghost, 3D and the built run read the same draft; `createStorage` is still one `commitRun` (one undo step).
- **Tests.** Engine `planStorage.count.test.ts` (counts offered, equal split, remainder, refusals, default unchanged, sliding); web `storage.tool.store.test.ts` and `StorageSheet.ui.test.tsx`; Playwright `storage-editor.spec.ts` (count case, ghost = 3D = built with Sol / Orta / Sağ, the L / U note, phone 390 px step 2). The no-span plan is also compared with a frozen copy of the pre-09w planner (`plan.pre09w.testkit.ts`, free field ignored).
