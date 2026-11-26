# AI-25 P2c: one AI entry in the editor ("C · Tasarım asistanı sahnesi")

Branch `feat/ai-chat`. Owner picked direction C from the design canvas. Visual reference (static mockup, read it,
do not copy its markup literally): `docs/tasks/ai/design/AI-panel-C.dc.html` — left panel = start state, right panel =
pending-proposal state.

## Today
`editor/chrome/ToolRail.tsx` has two rail buttons: the chat bubble (opens `AssistantDialog` from
`assistant/FloatingAssistant.tsx`) and the sparkle (opens the AI sheet `editor/sheets/AiSheet.tsx` with
AiForm/AiPending/AiReview/AiApplied/AiError/AiUpsell/AiAlternatives).

## Target
- ONE rail button (sparkle, label "AI asistan"). The chat-bubble rail button is removed. It opens ONE panel
  (desktop: right side panel, ~420px, same position as today's assistant dialog; phone: the existing bottom sheet).
- Panel views (single component, e.g. `editor/ai-panel/AiPanel.tsx`), internal navigation with a back arrow:
  1. **Home** (no conversation yet): direction-C hero (copper-100 background, small flat room illustration built
     from simple shapes/inline SVG, title "Odanı birlikte tasarlayalım", one-line subtitle), then a bento grid of
     three actions: wide emerald "Odayı AI ile tasarla" (opens the existing AiForm view; show the existing credit
     estimate if available, else nothing — no invented numbers), outlined "Yerleşimi düzenle" (runs the P2b
     rearrange intent directly; disabled with hint when the design has no items), ink-950 "Ürün bul / sor"
     (focuses the composer). Below: 2-3 suggestion chips and the chat composer with a "+" menu (the three actions
     + "Fotoğraf ekle" using the existing photo attach).
  2. **Chat**: the existing assistant conversation (reuse `Assistant` internals, do not fork its logic), with a
     compact hero header.
  3. **Form / Pending / Review / Applied / Error / Upsell / Alternatives**: the existing AiSheet views rendered
     inside the panel instead of a separate sheet (move, don't rewrite their logic).
- **Pinned proposal strip**: whenever the AI store has an unresolved proposal (pending or ready for review), the
  panel shows a pinned ink-950 strip at the top on every view: status text ("Öneri hazırlanıyor…" with progress,
  or "Öneri hazır · N ürün · ₺X" with copper price), buttons "İncele" (to Review view) and "Vazgeç" (existing
  discard). This replaces the P2b blocked notice flow where possible (keep its logic as fallback).
- Chat placement/rearrange/replace cards (P2b) open the relevant view inside the same panel instead of navigating
  away when already in the editor for that design; outside the editor keep today's navigation.
- Anything that today opens the AI sheet (`openSheet('ai')`, deep links, upsell) opens the panel on the right view.
- Pages outside the editor (`FloatingAssistant`, `/assistant`) keep working; they may adopt the new hero but no
  functional change is required.
- Colors only from `styles.css` theme tokens (ink/emerald/copper/accent). Inter. No gradient washes, no emoji,
  44px targets, AA contrast, focus trap/Escape like today's dialog, `aria-label` on icon buttons, reduced motion.
- i18n tr/en for all new strings.

## Tests / checks
Rail renders one AI button; Home actions route to the right views; pinned strip appears for pending/ready
proposals and İncele/Vazgeç work; `openSheet('ai')` callers land in the panel; chat cards inside the editor do not
navigate; existing AiSheet and Assistant tests adapted, not deleted (update selectors). Update any Playwright e2e
selectors that target the old buttons. `pnpm lint`, `pnpm typecheck`, web vitest `--maxWorkers=2`. No live
Anthropic calls, no server restarts, do not commit.
