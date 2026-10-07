import type { LocalMessage } from '../messaging/model';
import { firstUnreadDividerIndex, unreadDividerIds } from '../messaging/model';

const message = (id: string, mine = false, readAt: string | null = null) => ({ id, mine, readAt }) as LocalMessage;

it('keeps the initial unread group, adds polling arrivals, and ignores own messages', () => {
  const initial = [message('old', true), message('first'), message('read', false, '2026-10-01T10:00:00Z')];
  const snapshot = unreadDividerIds([], initial, false);
  expect(snapshot).toEqual(['first']);
  const updated = [...initial, message('own', true), message('later')];
  expect(unreadDividerIds(snapshot, updated, true)).toEqual(['first', 'later']);
  expect(firstUnreadDividerIndex(updated, ['first', 'later'])).toBe(1);
});

it('has no divider position when there were no unread incoming messages', () => {
  const messages = [message('mine', true), message('read', false, '2026-10-01T10:00:00Z')];
  expect(unreadDividerIds([], messages, false)).toEqual([]);
  expect(firstUnreadDividerIndex(messages, [])).toBe(-1);
});

it('returns the same array when nothing new is unread, so the snapshot effect cannot loop', () => {
  const previous = ['a'];
  expect(unreadDividerIds(previous, [message('a'), message('b', true)], true)).toBe(previous);
});
