# M9-1a part 3 — accessibility review (review-screen suggestions UI)

Reviewer: independent accessibility sub-agent, code-level only (no device / VoiceOver run). Scope: uncommitted
`SuggestedObjects`, "Algılandı" badge, `FloorPlanCanvas` suggestion drawing, `ObjectTypePicker` gate, tr/en strings.
Evidence: `pnpm --filter @keyif/mobile test -- captureDetected captureFlow` → 3 suites, 167 tests passed.

**Verdict: CHANGES REQUESTED** (findings 1–2 fixed before commit; 3–7 can follow or be accepted with a note).

## What already works
- Suggested state is in text ("öneri, henüz eklenmedi"), badge is text ("Algılandı" / "Detected"), not colour (spec §8).
- Every control has a label; labels begin with the visible text ("Ekle: …"), so WCAG 2.5.3 Label in Name and Voice
  Control hold. Buttons are `size="sm"` = 44 pt min height/width; row text wraps (no `numberOfLines`), global 1.6× cap.
- Card header uses `accessibilityRole="header"`; disabled state comes from `Button`'s `accessibilityState`.
- The plan stays `aria-hidden`; the lists are the text alternative, as before.
- tr/en plural keys for `addAllLabel` / `addedAll` are right (`tr` uses one/other with an uninflected noun).

## Findings

1. **Serious — focus is lost or lands on a different item after Ekle/Kaldır** (WCAG 2.4.3 Focus Order).
   `ObjectCorrections.tsx:126` keys rows by `capturedObjects` index. After **Ekle**, the row unmounts and VoiceOver
   focus goes to an unpredictable element (often the top of the screen). After **Kaldır**, `removeObject` moves the
   later indices down, so React reuses the same native buttons for the *next* suggestion. Focus stays put and now
   reads "Kaldır: <next item>". A second double-tap then removes a different item, and there is no undo. When the
   last suggestion goes, the whole card returns `null` (line 116).
   *Fix:* keep refs per row. After the action, call `AccessibilityInfo.setAccessibilityFocus(findNodeHandle(ref))`
   on the next suggestion's row text. If there is none, focus the card header, or the "Eşyalar" header once the
   card is gone. Do this in an effect after the store update. Add a test that checks the focus target.

2. **Moderate — Ekle/Kaldır labels do not say which item when two names match** (WCAG 2.4.6, 1.3.1).
   `ObjectCorrections.tsx:130,135` use only `name`. Detectors often find several of the same thing ("Sandalye"), and
   then the buttons read "Ekle: Sandalye" twice. *Fix:* add the size, or a position: `"Ekle: {{name}}, {{size}}"`,
   or `"… ({{n}}/{{total}})"`. Use the same text in the `added`/`removed` announcements.

3. **Moderate — copper dashed outline on the plan falls below 3:1** (WCAG 1.4.11).
   `FloorPlanCanvas.tsx:107` uses `copper[500]` `#c17d40` at 2 px with a `2 3` dash. Against the floor fill
   `emerald[100]` `#e2ebe1` that is about 2.7:1 (about 3.3:1 on white). *Fix:* use `copper[600]` (about 3.7:1 on the
   floor). Keep it apart from the highlight by width (2 vs 4) and dash. A slightly longer dash (`4 3`) also reads
   better at phone scale.

4. **Minor — the plan has no key for sighted users.** Short copper dash means a suggestion and long grey dash means
   a hidden item, but nothing says so (cognitive clarity). *Fix:* add a one-line caption under the plan when
   suggestions exist, e.g. "Kesikli bakır çizgi: önerilen eşya".

5. **Minor — the announcement may be cut off.** `announceForAccessibility` runs on the same tick as the re-render
   (lines 131/136/144). VoiceOver often drops it in favour of reading the newly focused element. This is the same
   pattern as `RoomCheckCard`, so it is not a regression. When finding 1 is fixed, announce after the focus move,
   or use `announceForAccessibilityWithOptions(msg, { queue: true })` on iOS.

6. **Minor — English plural.** `en.json:1020` `DETECTED_DROPPED` gives "1 detected items". It copies the existing
   `OBJECTS_DROPPED` pattern; add `_one`/`_other`. Turkish is fine.

7. **Minor — Turkish wording.** `tr.json:1021`: "Bunları tarama sırasında telefon algıladı." reads awkwardly.
   Suggested: "Telefonun bunları tarama sırasında algıladı." Separately, `capture.objects.suggestions` ("Öneriler",
   the type picker header) and the new "Önerilen eşyalar" are close in meaning. That is acceptable, since one is
   inside the editor modal, but consider "Önerilen türler" for the picker.

## Not an issue / notes
- No dark theme exists (`theme/colors.ts` is a single palette), so only light contrast was checked. The row's dashed
  border `ink[500]` on white is about 4.6:1.
- `capture.counts` leaves suggestions out. The header "Önerilen eşyalar (n)" gives the count, which is enough.
- Kaldır has no confirmation. That is acceptable, because suggestions that are not added are never saved anyway.
  Finding 1 is what makes an accidental removal likely.
