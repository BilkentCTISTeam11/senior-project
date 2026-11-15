# M9-3c accessibility review (independent, sonnet)

Static read only (nothing run on a device); items marked "verify" need a VoiceOver check. Reviewed commits e0876e7a, 6d6b9367.
Verdict (reviewer): do not merge as is (2 BLOCKs); acceptable after ScrollViews and the focus/announcement fixes (3-8).

## Findings (reviewer text, condensed only in wording)

BLOCK
1. Withdrawal dialog can clip its Confirm/Cancel buttons (`DetectorConsentSettings.tsx` dialog: bare View > Card, no ScrollView). The
   DETECTOR dialog (2-line title, 6 long bullets, 2 buttons) overflows at the 1.6x font cap on small phones, so the person cannot
   withdraw. Fix: ScrollView wrapper like the grant modal.
2. Same defect in `ScanNotice.tsx`: it gates every scan and "Anladım"/"Vazgeç" can fall off-screen. Fix: same ScrollView wrapper.

SHOULD
3. Focus is lost when a card is dismissed or the last card is granted (the card unmounts). Fix: focus `capture-start` when `consentCard`
   becomes null (ref, as `homeStartButton`).
4. The success `announce` is probably cut off by the focus move to the next card's heading (verify). Announce after the focus move, or let
   the heading be the confirmation.
5. Settings grant modal and withdrawal dialog do not move focus to the heading (spec §5). Pass `focusOnMount`; heading ref + `Modal onShow`.
6. Focus return after modal close is not handled (ScanNotice cancel, grant and withdrawal modals); focus the result after withdrawal.
7. The withdrawal result is announced as the dialog closes (iOS dismissal can swallow it; announcement has no language); success text
   must not be `accessibilityRole="alert"`. Announce from `onDismiss`/after a delay.
8. The stale withdrawal result is never cleared after a later grant/withdrawal. Clear it when a flow starts.
9. `ListRow` label reads "title. subtitle, meta": "Geri çek" trails the date like data; no hint. Add an `accessibilityHint`.
10. The blocked row (prerequisite missing) is a non-focusable View with no reason. Show the prerequisite message as subtitle; group it.
11. Android back during an in-flight grant closes the Settings grant modal while `grant()` runs. Ignore back while busy.
12. Use `Modal onShow` for focus instead of the 300 ms timer in ScanNotice.

NIT
13. Bullets are literal "• "/"– " characters (read as "bullet", no hanging indent). Marker Text `accessible={false}` + flex content Text.
14. `accessibilityLanguage` is iOS-only; TalkBack reads Turkish with the UI voice in an English UI. Document as a limitation.
15. The draft line sits above the heading, so a focus jump to the heading skips it; "[Q4, L7]" is read aloud (verbatim draft placeholder).
16. Inline errors/update-required have no colour or icon (words are there). Use `colors.danger`.
17. Privacy link: add a hint, handle a failed `openURL`; the label equals the visible text (redundant).
18. Reading order: the whole legal text precedes the buttons (heading rotor helps). Optional summary/hint.
19. `headingRef` is assigned to every heading block; assign it to the first only.
20. "Anladım" closes the Modal and starts the native scan in the same tick; start the scan from `onDismiss` on iOS.
21. English UI mixes languages by design (spec); the dialogs lack the `turkishOnly` note.

Correct and kept: headings with role header, one Text per block, `maxFontSizeMultiplier`, touch targets, busy/disabled states, ErrorText,
contrast (danger 6.5:1, ink-700 > 9:1, emerald-600 6.4:1), `accessibilityViewIsModal` + `onRequestClose`, the grant modal ScrollView.

## Disposition
Per finding (all fixed in the follow-up commit): 1, 2, 3, 5, 6 (focus return to the start button and the
withdrawal result), 7, 8, 11, 12, 13, 16, 19, 21 applied; 4 mitigated (the announcement is made after the focus move); 9 and 10 applied
through a hint and the prerequisite subtitle (no shared `ListRow` change beyond an optional hint prop); 14, 15, 17, 18, 20 noted
(14 and 15 are owner/lawyer items: the `[Q4, L7]` placeholder is the draft's own and stays verbatim).
