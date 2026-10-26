# M5-04 — Make new unread messages stand out (Messages list and thread)

Status: open

Branch `feature/mobile-m5`, after M5-03 and the phone-test fixes (commit `27f032d`). Requested by the product owner
during the phone test: new unread messages must be easy to notice. SRS: FR-MSG-05 (unread indicators), NFR-USE-08.

## Today (read these first)

- `apps/mobile/src/app/(tabs)/messages.tsx` `InquiryRow`: an unread thread only gets a small green count pill on the
  right. The party name, subject and excerpt look the same as read rows.
- `apps/mobile/src/app/messages/[id].tsx`: nothing marks which incoming messages were new. The thread is marked read on
  open (`useMarkRead`), so `message.readAt` is cleared from the cache right away.
- `ThreadSummary.unreadCount`, `MessageView.readAt` (null for unread incoming messages), `mine`.
- Helpers and tests: `src/messaging/model.ts`, `src/__tests__/messagingScreens.test.tsx`, `messagingModel.test.ts`.
- Text scale is capped at 1.6× by `src/ui/fontScale.ts`; keep rows readable at that size.

## What to build

1. **Messages list rows** — when `unreadCount > 0`:
   - a tinted row background (emerald-50) and a 4 pt emerald-600 accent bar on the leading edge;
   - the party name, subject and excerpt in bold/semibold and a darker colour, the relative time in emerald-700;
   - keep the count pill. Colour must never be the only cue (bold + pill + accent bar are all present).
   - Read rows are unchanged. Accessibility label is unchanged (it already starts with the unread count).
2. **Thread screen** — "New messages" divider:
   - when the thread is opened, take a snapshot of the unread incoming messages **before** they are marked read
     (`readAt == null && !mine`), keep that snapshot in state for as long as the screen is mounted, and render a
     divider row "New messages (N)" (tr/en, plural-aware) right above the first of them. The divider stays after the
     messages are marked read; it disappears when the screen is left.
   - new incoming messages that arrive by polling while the screen is open are added to the same group (the divider
     moves only if there was none yet). Own messages never count.
   - on first load scroll to the divider (not the bottom) when there are unread messages, otherwise keep today's
     behaviour (bottom).
   - the divider is a header for screen readers ("New messages, N") and announced once; keep the existing
     announcement of incoming message count increases as is.
3. **Tab bar badge** — unchanged.
4. i18n tr/en with the duplicate-key jest guard in mind (add keys under the existing `messages` object).
5. **Tests**:
   - jest: pure helper for "first unread index / divider position" (initial snapshot, polling additions, own
     messages ignored, nothing unread); row rendering for unread vs read (testIDs, bold, accent bar present only when
     unread); divider rendered once above the first unread message.
   - mobile web e2e: extend `e2e/web/messages.spec.ts` (or `vendor-inbox.spec.ts`): the unread row is visually
     distinguished (assert the accent-bar testID) and the thread shows the "New messages" divider with the right
     count after the vendor replied; after leaving and re-opening the thread no divider.

## Out of scope

API changes, push, sounds/haptics, per-message "seen" receipts.

## Verify

mobile eslint / typecheck / jest / full `test:e2e:web`; `expo export --platform ios|android|web` is not needed. Do not
restart servers in the `keyif:servers` tmux session. Do not commit. Report files, test output and what to check by hand
on the phones.
