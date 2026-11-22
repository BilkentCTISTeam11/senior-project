# AI-25 assistant UI redesign spec (design only, no implementation)

Scope: `apps/web/src/assistant/*` (Assistant, AssistantPage, FloatingAssistant, ChatText, DesignCards, CommerceCards, StoreMiniMap). Tailwind 4.3.3 (`src/styles.css` `@theme`), no new dependencies, no new colours, no dark mode (the app has none: no `dark:`, `color-scheme` or `data-theme` anywhere).
Evidence: live dev app (5178) screenshots, desktop 1280x720 and Pixel 7, in the session scratchpad `pw-probe/ai25-*.png` (empty, conversation, history, busy, error, launcher, dialog); contrast ratios computed from the token hex values.

## 1. Findings that drive the redesign

1. **Off-palette classes.** `@theme` only defines ink 50/100/200/300/500/700/900/950, emerald 100/400/500/600, copper 100/500/600, accent, success-600, warning-600/700/800, danger-600. Tailwind's default palette is still active, so `emerald-50/200/300/700/800` compile to Tailwind's bright mint/green (e.g. `emerald-700` = oklch 50.8% .118 165.6, not the brand green). `ink-400/600/800` and `copper-200` do not exist and silently emit no CSS: `border-copper-200` renders a black 1px border (visible on the error banner), `text-ink-600/800` inherit the parent colour, `placeholder:text-ink-400`, `disabled:text-ink-400` do nothing. 41 occurrences in `src/assistant`.
2. **Two stacked headers** in the floating panel (dialog title bar + inner bar with subtitle): ~150px of chrome on a phone.
3. **Composer is tall**: the photo consent checkbox (3 lines) is always visible; on 720px desktop the empty-state prompt cards are clipped behind the composer.
4. **History `summary` has no accessible name on phones** (`<span class="hidden sm:inline">` is display:none, the icon is aria-hidden).
5. After a reply the log is pinned to the bottom, so the start of a long answer (text + carousel) is scrolled out of view.
6. Small meta text uses `ink-500` (4.59:1 on white, 4.18:1 on ink-50, 3.73:1 on ink-100): fails AA on tinted surfaces.
7. Do NOT reuse `ChipRow` for the carousel: its wheel handler `preventDefault`s vertical wheel over the row, which would hijack scrolling of the chat log.

## 2. Token rules (apply everywhere in `src/assistant`)

| Old (off-palette / undefined) | New |
|---|---|
| `emerald-700` text/links | `emerald-600` (6.43:1 on white, 5.22 on ink-100) |
| `bg-emerald-700/800` filled CTA | `bg-emerald-500 hover:bg-emerald-600 text-white font-semibold` (= `ui/Button` primary; 4.52:1, only at >=13px semibold or icons) |
| `bg-emerald-50`, gradients `from-emerald-* to-emerald-700` | `bg-emerald-100` (#e2ebe1); no gradients anywhere |
| `border-emerald-200/300` | `border-emerald-400/40` |
| `text-ink-600` | `text-ink-700`; `text-ink-800` -> `text-ink-900`; `text-ink-400` -> `text-ink-500` |
| `border-copper-200` | `border-copper-500/30` |
| `hover:bg-emerald-50` | `hover:bg-emerald-100` |

Text rules: body `ink-950`/`ink-900`; secondary `ink-700` on ink-50/ink-100/tints, `ink-500` only on white (and >=12px). Icon-only affordances `ink-700`. Borders: containers `ink-200`; the composer and the mode select use `ink-300` (2.16:1, decorative boundary, identification is carried by text, chevron and the focus ring). Radius language: chips/pills/send `rounded-full`; cards `rounded-xl` (12px, same as `ui/Card`); panel/composer `rounded-2xl`; images `rounded-xl`. Remove `shadow-md/xl` hover lifts; only the composer (`shadow-sm`) and the popover (`shadow-lg`) keep shadows. Type: Inter via `--font-sans`; body 15px/`leading-relaxed`, meta `text-xs`, title `text-[15px] font-semibold`. Spacing on the 4px grid, message gap `gap-6`.

## 3. Layout

**Full page** (`AssistantPage`): keep the single sr-only `h1` and the `h-[calc(100dvh-10rem)]` / `-11rem` heights (they account for the sticky site header and phone tab bar).
- Desktop: `mx-auto flex h-[calc(100dvh-10rem)] min-h-[400px] max-w-3xl flex-col overflow-hidden rounded-2xl border border-ink-200 bg-white` (no shadow, max-w-4xl -> 3xl for a ~65ch reading column).
- Phone: `max-md:-mx-4 max-md:h-[calc(100dvh-11rem)] max-md:rounded-none max-md:border-x-0` (edge to edge; the page gutter is `px-4`, as `ChipRow` assumes).
- Inside: header (h-14) / log (`flex-1 overflow-y-auto overscroll-contain`) / composer dock. Log inner: `mx-auto flex min-h-full w-full max-w-2xl flex-col gap-6 px-4 py-6` (min-h-full lets the empty state use `my-auto` to centre).

**Floating panel** (`AssistantDialog`): one header only (see 4). Classes on `<dialog>`: `fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-white p-0 text-ink-950 backdrop:bg-ink-950/30 motion-safe:animate-toast-in md:inset-y-3 md:left-auto md:right-3 md:h-[calc(100dvh-1.5rem)] md:w-[440px] md:rounded-2xl md:border md:border-ink-200 md:shadow-lg`. Phone stays full-screen (simplest keyboard behaviour). The inner `<Assistant>` loses its own border/rounding there.

**Launcher**: `fixed bottom-24 right-4 z-30 inline-flex h-12 items-center gap-2 rounded-full bg-emerald-500 px-5 font-semibold text-white shadow-lg shadow-ink-950/15 transition-colors hover:bg-emerald-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 max-sm:size-12 max-sm:justify-center max-sm:px-0 md:bottom-6 md:right-6`; label `<span className="max-sm:sr-only">`. Phone becomes a 48px FAB that stops covering product names (screenshot: label overlapped a product title). Keep `aria-haspopup`, `aria-expanded`.

## 4. Header (one component, both contexts)

`<header className="flex h-14 shrink-0 items-center gap-3 border-b border-ink-100 px-4">`
- Start: avatar `size-8 rounded-full bg-emerald-100 text-emerald-600` (Sparkles `size-4`) + stack: title `text-[15px] font-semibold leading-tight` and subtitle `truncate text-xs text-ink-500` (hidden `max-sm:hidden`). Title is the `h1#assistant-heading` in the dialog (new prop below) and a `<p>` on the page (page already has the sr-only h1).
- End (`ml-auto flex items-center gap-1`): History `summary` `inline-flex size-10 cursor-pointer list-none items-center justify-center gap-1.5 rounded-full text-sm font-medium text-ink-700 hover:bg-ink-100 sm:w-auto sm:px-3 [&::-webkit-details-marker]:hidden focus-visible:outline-2 focus-visible:outline-emerald-500`, label `<span className="max-sm:sr-only">` (fixes finding 4); New chat `inline-flex h-10 items-center gap-1.5 rounded-full border border-ink-200 px-3 text-sm font-medium text-ink-900 hover:bg-ink-100` (icon-only `max-sm:w-10 max-sm:px-0` with sr-only label); then the dialog's actions.
- Dialog integration: `Assistant` gets optional `header?: { titleId: string; actions: ReactNode }`; `AssistantDialog` drops its own `<header>` and passes the "full page" link and the Close button (`size-10 rounded-full hover:bg-ink-100`, same `aria-label`s) as `actions`. DOM order = visual order: history, new, full page, close. Initial focus: change `querySelector('button')` to `button[aria-label="<close>"]` (the first button would otherwise be New chat). Focus-trap selector keeps `summary`.

## 5. Empty state

`my-auto flex flex-col items-center text-center`: mark `size-12 rounded-2xl bg-emerald-100 text-emerald-600` (Sparkles `size-6`; the copper `accent` stays reserved for the wordmark); `h2 mt-4 text-xl font-semibold tracking-tight text-ink-950 sm:text-2xl`; intro `mt-2 max-w-sm text-sm text-ink-700`. Prompts become a vertical list `mt-6 flex w-full max-w-md flex-col gap-2`, each button: `group flex items-center gap-3 rounded-xl border border-ink-200 bg-white px-3 py-3 text-left text-sm font-medium text-ink-900 transition-colors hover:border-ink-300 hover:bg-ink-50 focus-visible:outline-2 focus-visible:outline-emerald-500` with leading icon chip `flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600` and trailing `ArrowUpRight size-4 text-ink-500` (aria-hidden). The button text stays the prompt text (tests click by text). Total height ~350px, fits above the compact composer at 720px.
Loading: `role="status"` row stays; spinner `size-4 motion-safe:animate-spin text-emerald-600 motion-reduce:animate-none`.
Not allowed / disabled: `role="status"` paragraph becomes a Card (`rounded-xl border border-ink-200 bg-ink-50 p-4 text-center text-sm text-ink-700`). Sign-in CTA: the shared CTA classes (section 11) inside that Card.

## 6. Messages

- **User** (`article.flex.justify-end`, keep the sr-only "You"): `max-w-[85%] rounded-2xl rounded-br-md bg-ink-100 px-4 py-2.5 text-[15px] leading-relaxed text-ink-950` (13.9:1; neutral instead of a solid emerald block, so the emerald accent is left for actions). Remove the `[&_a]:text-white` override.
- **Assistant** (`article`, no avatar column; the full width, incl. phone, goes to content): label row `mb-1.5 flex items-center gap-2 text-xs font-semibold text-ink-700` with a `size-5 rounded-full bg-emerald-100 text-emerald-600` Sparkles (size-3) + title + tier chip `rounded-full bg-ink-100 px-2 py-0.5 font-medium text-ink-700`. Body `text-[15px] leading-relaxed text-ink-950`. Truncated note: `mt-2 flex items-center gap-1.5 text-xs text-ink-700` with `AlertCircle size-3.5 text-warning-600`.
- **ChatText**: root `space-y-2 text-[15px] leading-relaxed` (was `text-sm leading-6`, which fought the wrapper); links `font-medium text-emerald-600 underline decoration-emerald-600/40 underline-offset-2 hover:decoration-emerald-600`; lists `ml-5 list-disc space-y-1 marker:text-emerald-500`; render lines starting with `\d+.` as `<ol className="ml-5 list-decimal space-y-1 marker:text-ink-500">` (today they lose their numbers). Still `li`/`strong`/single-anchor behaviour, so `ChatText` tests hold.
- **Scroll**: keep the `log` element. Stick to the bottom only if within 120px of it (ref flag set in an `onScroll`); on send, scroll the new user bubble to the top (`scrollTop = userEl.offsetTop - 16`). When not stuck and content grows, show `Jump to latest`: `absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex h-9 items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3 text-xs font-medium text-ink-900 shadow-sm` (ArrowDown icon; needs one new i18n key `assistant.jumpToLatest`; the log wrapper gets `relative`).

## 7. Streaming, thinking, tool progress

Keep all `role="status"` nodes, text strings and `aria-busy` on the log. Position the activity block directly under the last assistant message with the same left edge as its body (`flex flex-wrap items-center gap-2`, no `pl-11`).
- Thinking row: `flex items-center gap-2 text-sm text-ink-700`; dots `size-1.5 rounded-full bg-emerald-500 motion-safe:animate-bounce motion-reduce:animate-pulse` (keep the three delays). Hide this row once the last assistant `text` is non-empty (the streamed text is the indicator) while still `busy`; show a caret `ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 bg-emerald-500 motion-safe:animate-pulse` only via CSS sibling, no DOM changes in tests.
- Empty assistant bubble: while `row.text === ''` render three skeleton lines instead of a blank body: `h-3 rounded-full bg-ink-100 motion-safe:animate-pulse` at `w-3/4`, `w-full`, `w-1/2`, `aria-hidden`.
- Tool chips: `inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs`; started `border-emerald-400/40 bg-emerald-100 text-ink-900` + Loader2 `size-3.5 text-emerald-600 motion-safe:animate-spin motion-reduce:animate-none`; done `border-ink-200 bg-ink-50 text-ink-700` + Check `text-success-600`; error `border-danger-600/30 bg-danger-600/10 text-ink-900` + AlertCircle `text-danger-600`. Order = insertion; chips of finished tools collapse to icon + label only (same strings).
- Stop button: see composer. After Stop the existing `truncated` note appears.

## 8. Product card and carousel

Carousel wrapper (replaces the `-mx-1 mt-3 flex snap-x...` div): `-mx-4 mt-3 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden` (bleeds to the panel edges, matching catalogue `ChipRow` geometry; no wheel hijack). Optional right-edge fade via the same `maskImage` linear-gradient technique as `ChipRow`, driven by a scroll listener.
Card (matches catalogue `ProductCardView`: flat image, no border/shadow): `group relative flex w-44 shrink-0 snap-start flex-col sm:w-48`.
- Image box `aspect-[4/3] overflow-hidden rounded-xl bg-ink-100`; `img` `size-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-[1.03]`. Empty image: centred `text-xs text-ink-500` "no photo" is not needed; keep an empty box.
- Favourite: keep `FavoriteToggleButton`, position `absolute left-2 top-2` (as in the catalogue grid; right side is free for a future 3D badge).
- Text block `pt-2.5`: name link `line-clamp-2 text-[15px] font-semibold leading-snug text-ink-950 hover:text-emerald-600` (stretched link: `after:absolute after:inset-0` on the name `Link` so the whole card is one target; the image gets no extra link); vendor `mt-0.5 truncate text-xs text-ink-500`; price `mt-1 text-sm font-semibold text-ink-950 tabular-nums`; unavailable price `text-ink-500 font-normal`.
- "View product" link: keep the element (tests count anchors) as `mt-1 inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:underline` but make it `relative z-10`; it is the same `href`. Focus ring on cards: `focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-emerald-500 rounded-xl`.
- Count label above the row when >3: none (keep simple).

## 9. Domain cards (placement, fit, budget, inquiry, modular, map)

Shared card shell `Card` look: `mt-3 rounded-xl border border-ink-200 bg-ink-50 p-4 text-sm`; header row `flex items-start gap-3` with icon chip `flex size-9 shrink-0 items-center justify-center rounded-lg` (tone below) and title `font-semibold text-ink-950`; hint text `text-xs text-ink-700`. Keep each `<section aria-label>`. Replace `mt-3 space-y-3` wrappers with `mt-3 space-y-3` once on the container (cards drop their own `mt-3`).
- **Placement**: chip `bg-emerald-100 text-emerald-600` (LayoutGrid/Sofa `size-4`); product names as `ul mt-2 space-y-1 text-ink-900` with 32px thumbnail `size-8 rounded-md bg-ink-100 object-cover` before each name when `item.image` is safe (reuse the carousel's regex); CTA = shared primary CTA, `w-full sm:w-auto`, same label.
- **Fit**: chip success `bg-success-600/10 text-success-600` (Check) when fits, warning `bg-warning-600/10 text-warning-700` (AlertCircle) when not; title ink-950; reasons `mt-1 list-disc pl-4 text-xs text-ink-700` (text is ink on tint, icons carry the colour; warning-700 on a warning-600/10 tint is documented >=5.25:1 in `styles.css`).
- **Budget**: Card shell, caption `pb-2 font-semibold`; table `w-full text-sm tabular-nums`; `thead th` `border-b border-ink-200 py-2 text-xs font-medium text-ink-700`; rows `py-1.5`; add a decorative share bar under each category name: `mt-1 h-1 rounded-full bg-ink-100` containing `h-1 rounded-full bg-emerald-500` (`style={{width: share/budgetTry %}}`, aria-hidden); total row `border-t border-ink-200 font-semibold`. Keep `<table>`, `caption`, `th scope`.
- **Inquiry**: chip `bg-copper-100 text-copper-600` (Mail; echoes the copper message button in the site header); product line `text-ink-700`; draft body `my-2 border-l-2 border-copper-500 pl-3 text-ink-900 line-clamp-4 whitespace-pre-wrap`; review hint `text-xs text-ink-700`; CTA primary CTA. Max 3 cards stay.
- **Modular**: chip `bg-emerald-100 text-emerald-600` (Sofa); name semibold, summary `text-ink-700`; link styled as secondary pill `mt-3 inline-flex h-10 items-center gap-1.5 rounded-full border border-ink-200 bg-white px-4 font-semibold text-ink-900 hover:bg-ink-100` + `ArrowUpRight size-4`. Still an `<a>` (test `a[href="/configure/sofa"]`).
- **Map** (`StoreMiniMap`): keep `figure[data-testid="chat-store-map"]`; `mt-3 overflow-hidden rounded-xl border border-ink-200 bg-white`; map box `h-40 sm:h-44 w-full bg-ink-100`; marker `size-6 rounded-full border-2 border-white bg-emerald-500 shadow-md` (unchanged, token-correct); figcaption `space-y-2 p-4`; list text `text-xs text-ink-700`, name `font-semibold text-ink-950`, pin `text-emerald-600`; link -> secondary pill (as Modular). Failure (no WebGL): drop the map box; caption alone, with a leading `MapPin` row. No motion beyond maplibre defaults (`fitBounds` already `duration: 0`).

## 10. Composer

Dock: `<form className="shrink-0 border-t border-ink-100 bg-white px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 md:border-t-0">`; inner `mx-auto w-full max-w-2xl`.
Card: `rounded-2xl border border-ink-300 bg-white p-2 shadow-sm transition-colors focus-within:border-emerald-500 focus-within:ring-2 focus-within:ring-emerald-500/30`.
- Textarea (`#assistant-input`, label unchanged): `block max-h-40 min-h-11 w-full resize-none bg-transparent px-3 py-2.5 text-[15px] leading-relaxed text-ink-950 placeholder:text-ink-500 [field-sizing:content] focus:outline-none` with `rows={1}` (auto-grows where `field-sizing` is supported; still one usable line elsewhere). `text-[15px]` -> on iOS use `max-sm:text-base` so focusing does not zoom the page.
- Toolbar row `flex items-center gap-2 px-1 pt-1`:
  - Photo toggle (authenticated only): `button type="button" aria-expanded aria-controls="assistant-photo"` `inline-flex size-10 items-center justify-center rounded-full text-ink-700 hover:bg-ink-100` (ImagePlus `size-5`), `aria-label` from a new key `assistant.photo.options` (not `assistant.photo.attach`, which names the file input); active state `bg-emerald-100 text-emerald-600`. State `photoOpen`; panel is `open = photoOpen || imageConsent || photo`.
  - Mode select `#assistant-mode` stays a native `select` (options and their text unchanged: tests read "Upgrade plan" / plan name): `h-10 cursor-pointer appearance-none rounded-full border border-ink-300 bg-ink-50 pl-3 pr-8 text-xs font-medium text-ink-900 hover:bg-ink-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50`; chevron `size-3.5 text-ink-700`. **Plan lock**: when `lockedMode(mode)` the select gets `border-copper-500/50 bg-copper-100 pl-8` and a `Lock size-3.5 text-copper-600` (aria-hidden) is absolutely placed at `left-3`; the existing upgrade Card appears in the log. Replace the 🔒 emoji in option text by the plain-text `· Upgrade plan` (keep the words) so it renders the same on every OS; update the `🔒` assertion if any (none found in `Assistant.test.tsx`).
  - Resolved tier text: `hidden truncate text-xs text-ink-700 sm:inline` (was ink-500).
  - Send/stop `ml-auto`: send `flex size-11 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white transition-colors hover:bg-emerald-600 disabled:bg-ink-200 disabled:text-ink-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500`; stop `... bg-ink-900 text-white hover:bg-ink-700` with the Square icon; both keep `aria-label`/`title`. 44px touch target.
- Photo panel `#assistant-photo` (always in the DOM, closed = `hidden`, so `input[type=checkbox]`, `input[type=file]` queries keep working in jsdom): `mx-1 mb-1 rounded-xl bg-ink-50 p-3` with consent label `flex items-start gap-2 text-xs text-ink-700` and checkbox `mt-0.5 size-4 accent-emerald-600`. The file input still renders only after consent. Attach chip: `inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-ink-300 bg-white px-3 text-xs font-medium text-ink-900 hover:bg-ink-100 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-emerald-500` (the sr-only input currently shows no focus; this fixes it). Preview `size-12 rounded-lg object-cover ring-1 ring-ink-200`; remove button `relative -ml-3 -mt-8 size-6 rounded-full bg-ink-900 text-white before:absolute before:-inset-2.5 before:content-['']` (visible 24px, 44px hit area; keep `aria-label`). Reading status `text-xs text-ink-700`.
- Footer line `mt-2 flex flex-wrap items-center justify-center gap-x-3 text-xs text-ink-500`; keyboard hint `hidden md:inline [@media(hover:none)]:hidden`; if `status.dailyLeft <= 3` the credits span becomes `font-medium text-warning-800`.

## 11. History, upgrade/limit, error, notice

Shared primary CTA (links and buttons): `inline-flex h-10 items-center justify-center gap-2 rounded-full bg-emerald-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-emerald-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500`; secondary: `... border border-ink-300 bg-white text-ink-900 hover:bg-ink-100` (no fill).
- **History popover** (`details.group.relative` + `summary` stay): panel `absolute right-0 top-12 z-20 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-ink-200 bg-white p-2 shadow-lg`; `ul max-h-72 space-y-0.5 overflow-auto`; row button `min-w-0 flex-1 truncate rounded-lg px-3 py-2.5 text-left text-sm text-ink-900 hover:bg-ink-50 aria-[current=true]:bg-emerald-100 aria-[current=true]:font-medium`; a second line with `updatedAt` (`toLocaleDateString(i18n.language)`, `block text-xs text-ink-500`); delete `size-10 rounded-lg text-ink-500 hover:bg-danger-600/10 hover:text-danger-600 disabled:opacity-40`, reveal only for hover pointers (`[@media(hover:hover)]:opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100`), always visible on touch. Empty text `px-3 py-4 text-center text-sm text-ink-700`; "more" `mt-1 h-10 w-full rounded-lg text-sm font-medium text-emerald-600 hover:bg-emerald-100`. Behaviour: Escape closes the popover and refocuses the `summary` (call `stopPropagation` so the dialog does not close), and click outside closes it.
- **Upgrade / limit card** (`upgrade` true): `rounded-xl border border-emerald-400/40 bg-emerald-100 p-4 text-sm text-ink-900` (no gradient); icon chip `size-8 rounded-lg bg-white text-emerald-600` with Lock; message `font-medium`; required-mode line `mt-1 text-ink-700`; actions `mt-3 flex flex-wrap gap-2`: primary CTA "View plans" + secondary "Continue with Fast". Use this card for `CHAT_UPGRADE_REQUIRED` and `CHAT_CREDITS_EXHAUSTED` and show the generic error banner only for other codes (today both show, saying the same thing twice; the credits error in the screenshot is red AND the upgrade card follows).
- **Error banner** (`role="alert"`, all codes keep it): hard failures (`CHAT_FAILED`, `AI_NOT_CONFIGURED`, `AI_BUDGET_EXCEEDED`, `CHAT_DISABLED`, `TOKEN_INVALID`, `NOT_FOUND`) `flex items-start gap-2.5 rounded-xl border border-danger-600/30 bg-danger-600/10 px-4 py-3 text-sm text-ink-950` + AlertCircle `size-4 text-danger-600` (danger-600 on its tint 5.5:1 on white); recoverable user-fixable (`CHAT_DAILY_LIMIT`, `AI_RATE_LIMITED`, `CHAT_TOO_LONG`, `IMAGE_*`, `IMAGES_NOT_ALLOWED`) `border-copper-500/30 bg-copper-100 text-ink-950` + icon `text-copper-600` (ink-950 on copper-100 12.95:1). For `CHAT_TOO_LONG` add a secondary "New chat" button (calls `reset`). Add `Retry` secondary button for `CHAT_FAILED` only if the product wants it (resends last user text); not required.
- **Notice** (`tier_capped`, `refusal`, `max_tokens`): `flex items-start gap-2.5 rounded-xl bg-ink-100 px-4 py-3 text-sm text-ink-900` + Info icon `text-ink-700`; add `role="status"`.

## 12. Phone (<640px) summary

Edge-to-edge page panel, one 56px header with icon-only History/New, 48px FAB launcher, floating dialog full-screen, assistant content full width, carousel bleeds to edges with snap, composer docked with `safe-area-inset-bottom`, 44px targets (send, photo, mode `h-10`, history rows `py-2.5`, remove-photo 44px hit area), prompt list single column, keyboard hint hidden, input font 16px to avoid iOS zoom.

## 13. Accessibility checklist

- Contrast (computed): ink-950/white 17.1, ink-900/white 15.0, ink-700/white 9.0 (ink-700/ink-100 7.3), ink-500/white 4.59 (ink-500/ink-50 4.18, /ink-100 3.73: banned for text on those), white/emerald-600 6.43, white/emerald-500 4.52 (AA only >=13px semibold: CTAs are 14px semibold; the send icon needs 3:1), emerald-600/ink-100 5.22, danger-600/white 6.54, warning-800/white 7.11, ink-950/copper-100 12.95, copper-600/white 4.52 (icons only), copper-600/copper-100 3.42 (icon chip only, >=3:1), success-600 on white >=5.2.
- Focus: every control gets `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500`; composer shows border + 2px ring on `focus-within`; the sr-only file input shows its ring via `has-[:focus-visible]` on its label; dialog trap and Escape unchanged (history Escape handled first).
- Motion: all `animate-spin/bounce/pulse` are `motion-safe:` with a static `motion-reduce:` alternative; dialog open uses `motion-safe:animate-toast-in`; no hover translate/scale except `motion-safe:`.
- Semantics kept: `role="log" aria-live="polite" aria-busy`, `role="status"` nodes, `role="alert"` on errors, `section aria-label` on cards, sr-only "You", labelled textarea/select, `aria-current` in history. New: `aria-expanded/aria-controls` on the photo toggle, accessible name for the phone History `summary` and New chat, `aria-hidden` on decorative bars/skeleton/icons.
- Text scaling to 200%: rows use `min-h`/`h-10` not fixed heights for text containers; panel is `100dvh` flex so the log shrinks, not the composer.

## 14. Test hooks that must survive (do not rename)

`#assistant-input`, `#assistant-mode` (native `select`, option values/text incl. "Upgrade plan" and plan name), `details`/`summary` (history, absent when anonymous), `[data-testid="chat-store-map"]`, `[data-favorite]`, `button[aria-haspopup="dialog"]`, `aria-label` Close / Full page / Send / Stop / Selected photo / photo attach / delete title, `button[type="submit"]`, `input[type=checkbox]` and `input[type=file]` (file only after consent), `a[href="/plans"]`, `a[href="/configure/..."]`, `table`, prompt buttons whose text is the prompt, exactly one `a` per grounded product link in `ChatText`. Tests that need an update: (a) the dialog focus query (FloatingAssistant) if a test asserts the first focused element; (b) any test asserting the dialog's own `<header>` (none found); (c) add tests for the photo toggle (`aria-expanded`), summary accessible name on phone, `ol` rendering, and lock icon on locked mode.

## 15. Implementation checklist (ordered, each step shippable)

1. Token cleanup in `src/assistant/*` per section 2 (pure class replacement, no markup change); screenshot diff; update nothing in tests.
2. `ChatText` typography and `ol` (section 6); add ChatText test for numbered lists.
3. Header unification: `Assistant` `header` prop, `AssistantDialog` single bar, focus query, History `summary` accessible name, New chat icon-only on phone (section 4).
4. Composer: compact card, `photoOpen` toggle with always-in-DOM panel, mode select + lock state, send/stop sizes, footer (section 10); add tests.
5. Message styling: user bubble, assistant label row, skeleton, activity chips, motion-safe/reduce (sections 6-7).
6. Empty state list and centring; log inner `flex min-h-full flex-col`.
7. Product card + carousel (section 8); keep favourite and anchor counts; check test `container.querySelectorAll('a')`.
8. Domain cards and map (section 9); `budgetTry` share bars.
9. Upgrade/error/notice split by code, history popover behaviour (section 11).
10. Page/dialog/launcher shells (section 3), phone pass at 390px, scroll-stick + Jump to latest (section 6).
11. New i18n keys in all locale files: `assistant.jumpToLatest`, `assistant.photo.options` (en + tr at least; check `familyLocales`-style locale tests).
12. Verify: `pnpm --filter web test assistant`, lint/typecheck, then desktop + Pixel 7 screenshots of the states in `ai25-*.png` against this spec; contrast re-check of any class not listed in section 13.
