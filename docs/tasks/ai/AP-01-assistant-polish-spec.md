# AP-01 — Renoda AI assistant: Direction A, polish

Branch `feat/ai-assistant-polish` (base `feat/ai-chat` f5d0df46). Web only (`apps/web`); no API, no new dependency.
Line refs are at f5d0df46. Owner choices stay untouched: copper assistant bubble (and its `font-medium`), room illustration,
glass composer and launcher, colours, the bubble send/reply motion and the welcome stagger (46d6b317, 2026-11-13), and the
"reduced motion shows the welcome and bubbles at once" behaviour. This spec fixes behaviour and craft only.

Three commits, each reviewable alone and each one implementation pass:
- **AP-01a** behaviour (items 1-5): `Assistant.tsx`, two i18n keys, tests.
- **AP-01b** panel motion, press feedback, reduced transparency (items 6, 7, 11): CSS, `FloatingAssistant.tsx`, `styles.ts`, tests.
- **AP-01c** targets, cards, type (items 8, 9, 10): class changes across the card components, tests. Item 10 moves chat text to 16 px (owner, 2026-11-17).

## Verified against the code

Already fixed, no change (tests may lock them in):
- Photo-remove hit area is already 44 px: `size-6` plus `before:-inset-2.5` (Assistant.tsx:1110). Item 8 drops it.
- Tool chips are `<p role="status">`, not interactive (Assistant.tsx:917). Item 8 drops them.
- `aria-busy={busy}` on the log (779), Esc handling, and focus return to the launcher (FloatingAssistant.tsx:71-73, 93-97) exist. Keep.
- `send()` already refuses while `busy` (397) and keeps the draft because `setInput('')` runs after that guard (426). It was unreachable only because the textarea is disabled (1133).
- Press scale exists on the launcher (styles.css:98, .97), `.ai-glass-btn` (151, .97, used by the suggestion pills and History/New chat) and `.ai-send` (209, .95). They use 150 ms and `.ai-send` uses .95. The remaining work is in item 7.
- Bubble weight: `font-medium` and `text-[15.5px]` were set on purpose by the owner in cb3092e6 (2026-11-13, "medium weight for readability"). **Keep medium.**
- The server keeps one lease per user (`ai-lease.service.ts`, `AI_BUSY` mapped to `CHAT_BUSY`, chat.service.ts:552) and records real usage on abort (9e520075). A "Try again" pressed right after Stop can therefore meet `CHAT_BUSY` while the server finishes the aborted turn; the `usage` event of an aborted stream is never delivered, so the credits footer stays stale until the next send's `/status` refresh.

Not found in the code, dropped:
- ReplaceCard has no "Details" button (grep `Details|details` in ReplaceCard/DesignCards: no hit). Only Undo is secondary.

Findings:
- ChatText's wrapper sets `text-[15px]` (ChatText.tsx:77), so the bubble's 15.5 px (Assistant.tsx:842) never applies; the real size is 15 px.
- The Stop handler (1241-1251) marks the last row `truncated` whatever that row is. Pressed during the `/status` or `/conversations` calls, before this turn's rows exist (rows are added at 449), it would mark the previous, complete answer as interrupted and hide its cards (CommerceCards hides inquiry and modular cards on truncated rows).
- `busy` stays true after the `done` event until the history refresh `list()` (567) returns, so Stop is still shown for a complete answer and would mark it interrupted.
- The `finally` focus (582) now matters more: with the composer unlocked the user may be elsewhere (a card, a link) when the turn ends.

---

## AP-01a — behaviour

Implementation order inside the commit: items 1, 5, 4, then 2 and 3 (they share `resend`).

### 1. Composer stays usable while the assistant works
Today: `<textarea disabled={busy || loading}>` (Assistant.tsx:1133).
- Change to `disabled={loading}` (initial/conversation load only).
- Enter handler (1134-1139): `if (busy) { event.preventDefault(); return; }` before `void send()`. No queue, the draft stays. `send()` keeps its own `busy` guard (397); the double-send window is closed because `setBusy(true)` runs before the first `await` in `send()`.
- Stop already replaces Send while busy (1236). Keep. `aria-busy` (779) stays.
- Unchanged: mode select (1193), photo and + menu (1159, 1171) and dictation stay disabled while busy.
- Typing while busy is allowed, so when the turn ends the Send button is enabled by the existing draft rule (1261).
- Do not steal focus at the end of a turn: in the `finally` (580-583) call `editor.current?.focus()` only when `document.activeElement` is `null`, `document.body` or inside the composer form. Before the unlock the textarea was disabled so focus was always nowhere; now the user may have moved to a card or link.
- Test (Assistant.test.tsx, `describe('Assistant')`): click a suggestion, assert `textarea.disabled === false`, type a draft (native setter as at 926-929), press Enter, assert exactly one POST to `/messages` and the draft still there, no `button[aria-label="Send"]`, a `button[aria-label="Stop"]` (these two buttons have no text, so `click('Stop')` finds nothing; query by `aria-label`), `#assistant-mode` disabled, log `aria-busy="true"`. Emit `done`: textarea still holds the draft and Send is enabled. A second test: focus a link in the log while streaming, emit `done`, `document.activeElement` is still that link.

### 2. Stop gives completion feedback
Today: the Stop handler (1241-1251) aborts, sets `busy=false`, flags the last row `truncated`, and leaves tool chips in `started` (so a shimmer plus "Working" stays) and the generic "Send a new message to continue" line (845-850).
- Release the composer when the stream is over, not after the history refresh: in `send()`, right after `readChatEvents` returns and the `terminal` check passes (566-568), call `setBusy(false); setTools({});` and then run the `list()` refresh. The `finally` keeps `setBusy(false)` for the error path. After this, Stop is never shown for a finished answer.
- New refs `lastSend: { text: string } | null` and `turnRow: string | null`. In `send()`, before `setBusy(true)`, set `lastSend.current = attachedPhoto ? null : { text }` and `turnRow.current = assistantId`. No mode is stored: a retry uses whatever the mode select shows when it is clicked (the select is enabled again after Stop, and a user who switched to Fast after a timeout expects Fast).
- New state `stopped: boolean`, `resend: { text: string; code: string | null } | null`. Clear both at the start of `send()` and in `reset()`, `select()`, `remove()` (when it removes the open conversation). `code === null` means "from Stop"; item 3 uses a code.
- `send(event?, prompt?, retry = false)`. With `retry` true the call ignores `photo` (`attachedPhoto = null`) and does not touch `input` or the photo state: skip `setInput('')` and `clearPhoto()`. Without this a retry would erase a draft the user typed meanwhile, or attach a photo chosen after the failure to the old text. Normal sends are unchanged.
- Stop handler: `active.current?.abort(); setBusy(false); setTools({});`, then `editor.current?.focus()` (the `finally` focus is skipped on abort and the Stop button unmounts). Then, **only if** the current turn's row exists, i.e. `messages.some(r => r.id === turnRow.current)`: `setStopped(true); setResend(lastSend.current && { text: lastSend.current.text, code: null });` and mark that row (by id, not "the last row") `truncated: true`. If the row does not exist yet (Stop during `/status` or `/conversations`), nothing is marked and no stopped line shows; the aborted `send()` simply returns. Read `messages` through a ref or a functional update so the handler is not stale.
- Render, after the chips block (908-944) and before the notice (945), when `stopped && !busy`: a plain `<p>` (not `role="status"`: it sits inside the `role="log"` live region, whose `aria-busy` going false already makes the browser announce the addition once) with `t('assistant.stopped')`, a `<span aria-hidden> · </span>` and, when `resend` is set, a text button `t('assistant.retry')` calling `send(undefined, resend.text, true)`. Button classes: `inline-flex min-h-11 items-center px-2 text-sm font-semibold text-emerald-700 hover:underline` plus `focusRing` (44 px target; `ctaText` only exists after AP-01c). Hide the generic `assistant.partial` line (845) on the stopped row while `stopped` is set.
- Photo: the bytes are dropped at send (427), so retry cannot resend them. After a photo turn the line shows "Durduruldu" without the button. Do not attempt a photo resend.
- Retry re-posts the same text as a new turn. The stopped pair stays in the UI and on the server (no local deletion); the duplicate question is accepted. For guests the stopped pair with its partial answer also enters the next `history` (the loop at 408-418 keeps pairs with non-empty answers); accepted for the same reason. Retry right after Stop can return `CHAT_BUSY` (lease still held); item 3 shows the banner with its own "Try again" for that case.
- An abort after `POST /conversations` returned but before `rememberConversation(id)` (the `if (run.signal.aborted) return` at 443) leaves an empty server conversation that is not remembered; the retry creates another. Accepted: it is invisible (no messages) and the old code had the same hole. Do not "fix" it by remembering the id on abort: `reset()` and `select()` also abort and would resurrect a stale id.
- The credits footer is not refreshed on Stop (the server records usage after the abort, so an immediate `/status` would race it). The next send refreshes it (`/status` at 436).
- i18n (`apps/web/src/i18n/locales/en.json` and `tr.json`, `assistant` block next to `"stop"`, en 9286 / tr 9279): `stopped` = "Stopped" / "Durduruldu"; `retry` = "Try again" / "Yeniden dene". (Neither key exists in the `assistant` object today.)
- Tests: (a) emit `tool started` and `delta`, click Stop: no `.skeleton-shimmer` chip remains, the partial text is still in the bubble, `Stopped` and `Try again` are visible, `document.activeElement` is the textarea, the request signal is aborted. (b) `chooseMode('balanced')`, click `Try again`: a second POST whose `JSON.parse(init.body)` has the same `text` and `mode: 'balanced'`; and with a draft typed after Stop, the draft is still in the textarea after the retry. (c) a photo turn then Stop: `Stopped`, no `Try again`. (d) with `mount(<Assistant />, '/', 'tr')`: "Durduruldu" and "Yeniden dene" (the suggestion pill is Turkish too; click the first pill by index). (e) Stop while the `/status` fetch is pending (mock it with a deferred promise) on a conversation with a `Previous answer` row: no `Stopped` line, the previous row is not truncated (no "interrupted" text). (f) `done` then, before the `list()` fetch resolves (deferred), the Send button is back and no Stop button.
- Guest path: add one test in the anonymous test (426): Stop, then Try again posts to `/anonymous/messages` with `mode: 'fast'`.

### 3. Recoverable errors offer "Try again"
Today only `CHAT_TOO_LONG` has a button (969-973).
- Set `resend = { text: lastSend.current.text, code }` only at the two error points inside `send()` (SSE `error`, 552-563; catch, 569-578), only when `lastSend.current` is set and only when the code is in the allow-list `CHAT_FAILED`, `CHAT_TIMEOUT`, `CHAT_RATE_LIMITED`, `CHAT_BUSY`. Both points are already guarded by `!run.signal.aborted`, so a superseded turn cannot set it. A network `TypeError` already maps to `CHAT_FAILED` (571). Errors from init, delete or "load more" never set `resend`.
- Bind the button to the error it belongs to: the banner shows it only when `resend && resend.code === error && !busy`. Add `useEffect(() => { if (error === null) setResend((r) => (r?.code ? null : r)); }, [error])`. Without this, changing the mode select (which clears the error, 1195-1210) leaves `resend` set and a later unrelated `CHAT_FAILED` (a failed delete, say) would show a button that re-sends the old message.
- Banner (954-976): add `<button type="button" className={`${ctaSecondary} mt-2`} onClick={() => void send(undefined, resend.text, true)}>` with `t('assistant.retry')`. `CHAT_TOO_LONG` keeps only "New chat".
- No button for `CHAT_UPGRADE_REQUIRED`, `CHAT_CREDITS_EXHAUSTED`, `CHAT_DAILY_LIMIT`, `AI_BUDGET_EXCEEDED`, `AI_RATE_LIMITED`, `AI_NOT_CONFIGURED`, `CHAT_DISABLED`, `TOKEN_INVALID`, `NOT_FOUND`, `IMAGE_*`, or the suspended/revoked codes handled by `endChatSessionIfRevoked`. A photo turn has no button either (`lastSend` is null).
- Tests: SSE `error CHAT_FAILED` shows `Try again`, and clicking it posts the same text; fetch rejecting with `TypeError` on `/messages` shows it; each of `AI_BUDGET_EXCEEDED` (extend the 399 test), `CHAT_DAILY_LIMIT` (extend 495) and `CHAT_CREDITS_EXHAUSTED` shows no `Try again`; `CHAT_TOO_LONG` shows "New chat" and no `Try again`. Stale button: after `CHAT_FAILED`, `chooseMode('balanced')` (clears the banner), then fail a conversation delete with `CHAT_FAILED`: the banner shows no `Try again`. Photo turn with `CHAT_FAILED`: no button.

### 4. Finished tool chips
Today the chip keeps `toolLabel` ("Searching the catalogue…") beside a check mark (916-941) and the chips stay until the next send (`tools` is only reset at 425, 337, 354).
**Decision: hide finished chips; no past-tense labels.** Chips are progress for a turn in flight; once the reply exists, the text and cards carry the result, so a lingering "Searching…" is both wrong and clutter below the answer. Past tense would need 18 new strings in two languages for no information.
- Render the chips block only while `busy`, and skip `state === 'done'` entries (`Object.entries(tools).filter(([, s]) => s !== 'done')`). A failed tool keeps its "No result" chip until the turn ends.
- `setTools({})` when the stream ends (item 2) and in the Stop handler. `send()` already clears it at 425.
- Remove the dead `done` branches and the now-unused `Check` import (7, 931) and the `sr-only` done text. Leave `toolStatusLabel` and its test.
- Tests: extend the 219 test: after `tool done` no chip text "Searching the catalogue"; after `done` + stream close no chip `role=status` is left. New: `tool started` then `tool error`: chip shows "No result" during the turn, gone after `done`.

### 5. Phone composer row
Cause: the mode wrapper has `min-w-0` (1178) but its child `div.relative` (1182) and the `select` (1190) have no shrink rules. The select's width comes from its longest option, `Automatic · {plan name}` (1214-1219), and on touch screens the global rule `@media (pointer: coarse) { select { font-size: max(16px, 1rem) } }` (styles.css:351) enlarges it from `text-xs`. The row (1144) overflows and the Send button lands under the select.
- Row 1144: add `min-w-0`. Mode wrapper 1178: `min-w-0 flex-1`. `div.relative` 1182: `min-w-0 max-w-full` (no `flex-1`/`grow`, so the desktop select keeps its content width). Select: add `w-full min-w-0 truncate`, and keep `h-9` while adding `max-sm:h-11` (also item 8). `truncate` on a `select` clips reliably in Chrome; on iOS Safari it may clip without an ellipsis, which is fine.
- Dictation (`ml-auto shrink-0`) and Send (`shrink-0`, `size-11`) stay.
- Budget at 393 px: 393 - 32 (page padding) - 20 (composer) - 4 = 337; fixed controls 3 x 44 + gaps 12 = 144, which leaves about 190 px for the select. In the editor panel the `+` menu replaces the photo button at the same 44 px; check it at 360 px too.
- Test: a class assertion that the wrapper has `min-w-0 flex-1` and the select `min-w-0` and `truncate`, plus the manual 393 and 360 check below.

---

## AP-01b — panel motion, press feedback, reduced transparency

### 6. Floating panel motion (FloatingAssistant.tsx, styles.css)
Today the dialog mounts and unmounts at once (68-75) with `motion-safe:animate-toast-in` (132; 150 ms, 6 px, opacity 0 to 1).
- Tokens in styles.css `:root`: `--ease-spring-soft: linear(0, 0.136 8.3%, 0.367 16.7%, 0.573 25%, 0.726 33.3%, 0.83 41.7%, 0.897 50%, 0.938 58.3%, 0.964 66.7%, 0.979 75%, 0.988 83.3%, 0.993 91.7%, 1)` (critically damped, no overshoot, settles by about 350 ms).
- Classes: `.ai-dialog { transform-origin: var(--ai-origin, 100% 100%); }`; `.ai-dialog[open] { animation: ai-panel-in 350ms var(--ease-spring-soft) both; }`; `.ai-dialog[data-state='closing'] { animation: ai-panel-out 200ms cubic-bezier(0.4, 0, 1, 1) both; }` (declared after the `[open]` rule: same specificity, later wins). `ai-panel-in`: from `opacity 0; transform scale(.96)` to `opacity 1; transform none`. `ai-panel-out` is the reverse, same origin. Backdrop: `.ai-dialog::backdrop` fades in 200 ms, `.ai-dialog[data-state='closing']::backdrop` fades out. Swap the dialog's `motion-safe:animate-toast-in` for `ai-dialog`. Leave the global `toast-in` keyframes alone (other callers).
- Origin: `Launcher` stores the trigger's centre (`getBoundingClientRect()`) on click and passes optional `origin` to `AssistantDialog`. In the mount effect, immediately after `showModal()` and in the same task (so the first animation frame already sees it), set `--ai-origin` on the dialog as `x - box.left` / `y - box.top` px. Without `origin` (the existing `AssistantDialog` test mounts it bare) the CSS fallback is the bottom-right corner. On phones the dialog is full screen, so the origin is simply a point inside it.
- Exit before unmount: `AssistantDialog` owns the closing logic.
  - `requestClose()` is idempotent through a ref (`closing.current`), not state, so a double click or Esc plus click in one tick cannot call `onClose` twice. First call: set `data-state="closing"` on the dialog element and the `inert` attribute (React 19.2 supports the `inert` prop), and start a 400 ms fallback timer stored in a ref.
  - Finish once (`finished.current` guard): call `onClose` from `onAnimationEnd` when `closing.current && event.target === event.currentTarget && !event.pseudoElement`, or from the timer. Do not test `animationName`: jsdom has no `AnimationEvent`, so tests would dispatch a plain `Event`. The `pseudoElement` check matters because `::backdrop` animation events are dispatched on the dialog element too. The timer covers jsdom, `display: none`, background tabs and reduced motion.
  - The effect cleanup must `clearTimeout` the timer and set `finished.current = true`. React StrictMode (main.tsx:19) runs mount, cleanup, mount in development; a timer that survived the first cleanup would call `onClose` after unmount and its `trigger.current?.focus()` could steal focus after a route change. The cleanup keeps `target?.close?.()`, restoring `overflow`, and `previous?.focus()` (93-97).
  - Esc (111-114), native cancel (106-109), the close button (142) and `onPlacementConfirmed` (153) all call `requestClose`. Add `onClose={...}` on the `<dialog>` for the native `close` event: if the browser closes the dialog itself (Chrome's close watcher lets a second Esc through without a cancelable `cancel`), call the parent `onClose` at once unless `finished.current`; the unmount cleanup's own `close()` fires the event after `finished` is set.
  - While closing, the stream keeps running until unmount; the existing unmount abort (Assistant's init effect cleanup) still ends it. Focus: the dialog is `inert` for up to 200 ms and focus returns to the launcher at unmount (the launcher is outside the modal and cannot take focus earlier). Accepted.
  - Reopen while closing is not possible: the modal dialog makes the launcher inert until unmount, and the launcher's `open` flag stays true until `onClose`. If `Launcher` remounts on navigation (`key={key}`, 14) the dialog unmounts at once without an exit, as today.
- No backdrop-click close in this pass. The panel is 440 px wide on desktop, so most of the screen is backdrop; a stray click would abort a paid stream and drop the draft. Owner decision 2026-11-17: the backdrop never closes the panel.
- Reduced motion: a `@media (prefers-reduced-motion: reduce)` block maps `.ai-dialog[open]` and `.ai-dialog::backdrop` to a 120 ms `ai-fade-in`, and `[data-state='closing']` (and its backdrop) to a 120 ms `ai-fade-out`. No transforms. Only the dialog: the bubble and welcome animations stay as the owner left them (disabled under reduce).
- Do not touch `chat-send-in`, `chat-reply-in` (including its 120 ms delay, which staggers the reply after the bubble) or `ai-welcome-in` (owner's motion from 46d6b317).
- Safari: the dialog now animates opacity and transform for 350 ms around a subtree with `backdrop-filter` (composer, glass buttons), and 7de168ac fixed a WebKit unpainted-backdrop-filter bug after opacity 0 to 1. The old 150 ms toast-in already animated opacity, so this is not a new class of risk, but check iOS Safari and macOS Safari by hand (open, close, open again).
- Tests (FloatingAssistant): use `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })` so streams and `act` keep working. Close click leaves the dialog in the DOM with `data-state="closing"` and `inert`; a plain `animationend` `Event` dispatched on the dialog (bubbling from a child does nothing) or `advanceTimersByTime(400)` removes it and focuses the trigger; `onClose` runs once after Esc plus close plus a timer; unmounting mid-close does not call `onClose` later. Update the two existing tests that assume an immediate close: 'traps dialog focus and handles Escape' (444, `onClose` once) and 'aborts and restores launcher focus' (473). Both advance 400 ms before asserting `onClose`/abort/null dialog. A CSS contract test (see tests) covers the keyframes and the reduce block.

### 7. Press feedback
- `styles.ts` `ctaPrimary`/`ctaSecondary` (4-5): replace `transition-colors` with `transition-[background-color,color,scale] duration-100 active:scale-[.97] motion-reduce:active:scale-100`. In Tailwind 4 `scale-*` uses the `scale` property, so `scale` must be in the transition list.
- `.ai-send:active:not(:disabled)` (styles.css:209) goes from .95 to .97. `.ai-glass-btn` (144, 151) transform duration 150 to 90 ms.
- `.ai-launcher` (98): its transform transition also drives the phone slide-away (86-92), so do not shorten it globally. Use `.ai-launcher:active { transform: scale(0.97); transition: transform 90ms ease-out, background-color 200ms ease, box-shadow 200ms ease, opacity 200ms ease, padding 220ms ease; }` (the full list, so a press during the desktop collapse does not drop the padding and opacity transitions). The existing reduce rule (99, `transition: none !important`) still wins.
- Not on the textarea, the select or `.ai-chip`.
- Test: class assertion on `ctaPrimary`/`ctaSecondary` (`active:scale-[.97]`), plus the CSS contract test for the `.ai-send`/launcher rules.

### 11. `prefers-reduced-transparency`
No such rule exists (grep). Add at the end of the assistant block in styles.css (unlayered, after the rules it overrides):
```
@media (prefers-reduced-transparency: reduce) {
  .ai-launcher, .ai-launcher[data-compact='true'], .ai-composer, .ai-glass-btn, .ai-send:disabled, .ai-glass-disc {
    -webkit-backdrop-filter: none; backdrop-filter: none; }
  .ai-launcher, .ai-launcher:hover { background-color: var(--color-emerald-600); background-image: none; }
  .ai-composer, .ai-composer:focus-within, .ai-glass-btn, .ai-glass-btn:hover, details[open] > .ai-glass-btn,
  .ai-send:disabled { background-color: #fff; background-image: none; box-shadow: 0 0 0 1px var(--color-ink-200); }
  .ai-glass-btn--primary, .ai-glass-btn--primary:hover { background-color: var(--color-emerald-600); background-image: none; box-shadow: none; }
}
```
(`.ai-glass-btn:hover` and `details[open] > .ai-glass-btn` have higher specificity than `.ai-glass-btn`, and `--primary` comes after it, so they are listed explicitly; otherwise hover would bring the translucent fill back.)
- `aiPanelIconDisc` (AiPanelHero.tsx:6) uses `bg-white/60 backdrop-blur-sm` (Tailwind layered utilities lose to this unlayered block): add the class `ai-glass-disc` to it and give it `#fff` in the same block. The dialog shell is already opaque (`bg-ink-50`).
- Contrast: white on emerald-600 is 6.3:1 (existing comment, styles.css:57).
- Test: CSS contract test (the block exists and names `.ai-composer`, `.ai-launcher`, `.ai-glass-btn` with `backdrop-filter: none`). Manual: macOS "Reduce transparency".

---

## AP-01c — targets, cards, type

### 8. Touch targets (44 px)
- `ctaPrimary`/`ctaSecondary` `h-10` to `h-11` (styles.ts:4-5). This grows every card button by 4 px; check ReplaceCard, RemoveCard, DesignCards and the upgrade card at 393 px for wrapping.
- History delete `size-10` to `size-11` (Assistant.tsx:722). Also "Load more" `h-10` to `h-11` (744).
- Mode select: keep `h-9` and add `max-sm:h-11` (1194, done in item 5); the photo attach chip keeps `h-9` and adds `max-sm:h-11` (1081). Visual size on desktop stays.
- Dictation popover close `size-8` to `size-11 -mr-2 -mt-2` (DictationControl.tsx:39).
- Jump-to-latest `h-9` (1043): keep the look, add `before:absolute before:-inset-y-1 before:inset-x-0 before:content-['']` (the button is already `absolute`, so the pseudo-element is positioned against it).
- Test: class assertions for `h-11`/`size-11` on delete and CTA; manual check for the rest.

### 9. Cards: one primary button
Rule: a card's filled `ctaPrimary` is its single committing action (apply or send). Undo and "continue" are text buttons.
- New in styles.ts: `ctaText = 'inline-flex h-11 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-semibold text-emerald-700 transition-[background-color,scale] duration-100 hover:bg-emerald-100 active:scale-[.97] motion-reduce:active:scale-100 ' + focusRing`.
- Undo: ReplaceCard.tsx:120, RemoveCard.tsx:70, ApplyFooter.tsx:45 from `ctaSecondary` to `ctaText` (keep the `disabled:*` classes). The upgrade card's "Continue with Fast" (Assistant.tsx:1007) also becomes `ctaText` next to the primary "View plans". The AP-01a stopped-line retry button may adopt `ctaText` then.
- Unchanged: `CommerceCards` (74 primary, 100 link) and `StoreMiniMap` (80) link `ctaSecondary`, since each card has a single navigation action. The AP-01a banner "Try again" and "New chat" stay `ctaSecondary`. Keep every `data-testid` (`replace-result`, `remove-result`, `*-undo-reason`, ...).
- Test: existing `ReplaceCard`, `RemoveCard` and `DesignCards` specs keep passing (they query by text and `button.disabled`); add an assertion that the Undo button's class contains `text-emerald-700` and not `border`.

### 10. Typography
- styles.css `@theme`: `--text-chat: 1rem; --text-chat--line-height: 1.5; --text-caption: 0.8125rem; --text-caption--line-height: 1.35; --text-caption--letter-spacing: 0.01em; --text-label: 0.75rem; --text-label--line-height: 1rem; --text-label--letter-spacing: 0.04em;`.
- **Owner answer 2026-11-17: 16 px.** `text-chat` for the user bubble (Assistant.tsx:824), the ChatText wrapper (ChatText.tsx:77, which is the single place that sets reply size), the welcome intro (803), the textarea (1132); drop the size and `leading-relaxed` from the assistant bubble (842) and keep its `font-medium`. This moves reply text from the 15 px it renders at today to 16 px.
- Plain `text-base` for the 15 px titles and product name (659, 667, 878; keep their `leading-*`): this is a 1 px bump on UI chrome, not on the owner's bubbles.
- `text-caption` for the credits/keyboard footer (1268, 11 to 13 px).
- `text-label` plus the existing `uppercase tracking-wide` for the card labels (ReplaceCard.tsx:24, 98, 105; RemoveCard.tsx:59, 63). Widen the label column `w-12` to `w-14` in those three ReplaceCard spots (24, 98, 105; 24 is the shared `rowLabel`).
- Left alone: the display headings (30/22 px, `font-display`), the owner's hero.
- Test: the CSS contract test asserts the three tokens exist; the existing bubble tests (219, 575) assert colour classes only and still pass. Add `expect(container.innerHTML).not.toMatch(/text-\[(11|15|15\.5)px\]/)` after a streamed reply with a placement card, only for the parts that shipped (drop `15` from the pattern while the bubble size is pending; `text-[15px]` also stays on ChatText).

---

## Files touched
- `apps/web/src/assistant/Assistant.tsx` (1-5, 8, 9, 10)
- `apps/web/src/assistant/FloatingAssistant.tsx` (6)
- `apps/web/src/assistant/styles.ts` (7, 8, 9)
- `apps/web/src/assistant/ChatText.tsx` (10, pending), `AiPanelHero.tsx` (11)
- `apps/web/src/assistant/ReplaceCard.tsx`, `RemoveCard.tsx`, `ApplyFooter.tsx` (9, 10), `DictationControl.tsx` (8)
- `apps/web/src/styles.css` (6, 7, 10, 11)
- `apps/web/src/i18n/locales/en.json`, `tr.json` (`assistant.stopped`, `assistant.retry`)
- Tests: `Assistant.test.tsx` (extend and update two), `ReplaceCard.test.tsx`, `RemoveCard.test.tsx`, new `assistantStyles.test.ts`.

`assistantStyles.test.ts` (`@vitest-environment node`) reads `../styles.css` and asserts: the `--ease-spring-soft` and `--text-*` tokens exist; `ai-panel-in/out` exist; `prefers-reduced-motion: reduce` names `.ai-dialog`; `prefers-reduced-transparency: reduce` names `.ai-composer`, `.ai-launcher`, `.ai-glass-btn` and `details[open] > .ai-glass-btn` with `backdrop-filter: none`; `chat-send-in`, `chat-reply-in` (and its delay) and `ai-welcome-in` are unchanged. Put each assertion in the commit that ships its rule (b: motion, press, transparency; c: tokens).

## Commands
```
pnpm --filter @keyif/web exec vitest run src/assistant
pnpm --filter @keyif/web exec vitest run src/i18n
pnpm --filter @keyif/web exec vitest run src/editor/ai-panel   # Assistant is shared with the editor panel (1-4)
pnpm --filter @keyif/web typecheck
```
Run only these; no full web suite. AP-01a: all four. AP-01b: the first and the last. AP-01c: the first and the last.

## Manual check list
Desktop 1440 (`/assistant`, and the launcher dialog on `/p/<slug>`):
- Type while streaming; Enter does nothing; Stop turns the line into "Durduruldu · Yeniden dene", focus is in the textarea; retry resends and keeps a draft typed meanwhile. Stop right after Send (before any text) shows no stopped line and leaves the earlier answer untouched. Retry straight after Stop either streams or shows the busy banner with its own retry.
- While streaming, focus a link in an earlier answer; when the answer ends, focus stays on the link.
- Kill the API mid-reply: "Yeniden dene" appears; credit or plan errors show none; switch the mode, then fail a delete: no stale button.
- No chip text left after the answer.
- Panel opens from the launcher corner (about 0.35 s, no overshoot), closes the same way; Esc and X close and focus returns to the launcher; clicking the backdrop does nothing. The bubble and reply motion are unchanged.
- Press scale on launcher, Send/Stop, CTAs, suggestion pills; none on the textarea.
- (c) Cards show one filled button; Undo reads as text.
- Safari (macOS and iOS): open and close the panel three times; the composer glass paints every time.
Phone 393 and 360 (iPhone Safari or devtools):
- Photo, mode select, mic, Send all visible, 44 px, nothing under the select; long plan name truncates. Same in the editor panel.
- (c) The delete icon and CTAs are 44 px tall, and the 11-13 px labels do not wrap in the card label column.
Reduced motion (OS setting): the panel fades in 120 ms with no movement; bubbles and welcome appear at once as before; launcher press has no scale.
Reduced transparency (macOS): launcher, composer, glass buttons (also on hover) and header discs are opaque and legible.

## Owner decisions (2026-11-17)
1. Chat text (user bubble, reply, welcome intro, textarea) is 16 px via `text-chat`; the bubble keeps `font-medium`.
2. Clicking the backdrop does not close the panel.

## Out of scope
Motion library, bottom sheet, queued messages, photo resend, the API/SSE contract, removing the stopped turn from history, refreshing credits on Stop, the orphan empty conversation after an early abort, the bubble send/reply/welcome motion, backdrop-click close, restyling the owner's bubble/illustration/glass/colours, display-heading sizes.

## Review notes (architect, rev 2)
Verified every line reference against f5d0df46; those not listed below were correct. Changes:
- **Blockers fixed (AP-01a):** (1) Stop marked the last row interrupted even when the turn's rows did not exist yet, and while the post-`done` history refresh still held `busy`; now the row is matched by id (`turnRow`), the composer is released when the stream ends, and no stopped line shows for a turn that never started. (2) `send(..., prompt)` clears the draft and attaches any new photo, so a retry would have erased the draft or sent a freshly chosen photo with the old text; retry now uses `send(..., true)` which touches neither. (3) `resend` outlived the error that set it, so a later unrelated error could show a button that re-sends the old message; it is now bound to the error code and cleared when the error clears. (4) The `finally` focus would steal focus from a link or card now that the composer stays enabled; it only focuses from nowhere or the composer.
- **Should-fix (AP-01a):** retry uses the current mode instead of a stored one (drops the `opts.mode` plumbing); Stop and Send buttons have no text, so tests query by `aria-label`; the stopped line is a plain `<p>` inside the `role="log"` live region, with a 44 px button; documented `CHAT_BUSY` after Stop (server lease) and the stale credits footer, both accepted; guest history and orphan-conversation behaviour documented; new tests (stop before row exists, focus kept, stale button, guest retry, release at `done`); the pointer-coarse wording for the select font rule; `flex-1` must not reach `div.relative`.
- **Blockers fixed (AP-01b):** the exit race list is now concrete (ref-based idempotence, timer cleared on cleanup for StrictMode and unmount, `pseudoElement` check for `::backdrop` events, no `animationName` check that jsdom cannot satisfy, native `close` event handled, origin set in the same task as `showModal()`); fake timers limited to `setTimeout`; Safari backdrop-filter check added.
- **Owner conflicts removed:** the bubble spring and reply-delay changes (46d6b317 "rise and settle, replies fade in"), the reduced-motion fades for bubbles and welcome (owner: reduced motion shows them at once) and the matching CSS contract assertions are dropped; the bubble size change is gated on an owner answer; backdrop-click close removed pending an owner answer.
- **Other fixes:** launcher `:active` transition lists every property; reduced-transparency rules cover hover and `details[open]` (specificity); `h-9` kept with `max-sm:h-11` additions; AP-01b split into 01b and 01c so each pass stays small.
