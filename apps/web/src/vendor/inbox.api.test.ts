import { expect, it } from 'vitest';
import { badgeOf } from './inbox.api';

const item = { status: 'OPEN', routedAt: null, awaitingReply: false, unreadCount: 0 } as const;
const routedAt = '2026-12-01T10:00:00Z';

it.each([
  ['a closed conversation', { status: 'CLOSED', routedAt, unreadCount: 2 }, 'CLOSED'],
  // GENEL-03: a new question can join a conversation the vendor already handed over.
  ['a new question after the hand-over', { routedAt, unreadCount: 1, awaitingReply: true }, 'NEW'],
  ['a handed-over conversation that was read', { routedAt, awaitingReply: true }, 'ROUTED'],
  ['an unread question', { unreadCount: 1, awaitingReply: true }, 'NEW'],
  ['a read question', { awaitingReply: true }, 'AWAITING'],
  ['an answered question', {}, 'ANSWERED'],
] as const)('%s', (_name, state, badge) => {
  expect(badgeOf({ ...item, ...state })).toBe(badge);
});
