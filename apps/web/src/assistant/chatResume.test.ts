// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { clearChatResume, readChatResume, writeChatResume } from './chatResume';
import { useAuthStore } from '../auth/auth.store';

afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });

it('clearChatResume removes every chat-resume entry of every user and design, and nothing else', () => {
  writeChatResume('u1', 'd1', { conversationId: 'c1' });
  writeChatResume('u1', undefined, { conversationId: 'c2' });
  writeChatResume('u2', 'd2', { conversationId: 'c3', panel: { open: true, view: 'chat' } });
  sessionStorage.setItem('other.key', 'keep');
  clearChatResume();
  expect(readChatResume('u1', 'd1')).toEqual({ conversationId: null });
  expect(readChatResume('u1')).toEqual({ conversationId: null });
  expect(readChatResume('u2', 'd2')).toEqual({ conversationId: null });
  expect(sessionStorage.getItem('other.key')).toBe('keep');
});
it('clearChatResume never throws when storage is blocked', () => {
  vi.spyOn(Storage.prototype, 'key').mockImplementation(() => { throw new Error('blocked'); });
  writeChatResume('u1', 'd1', { conversationId: 'c1' });
  expect(() => clearChatResume()).not.toThrow();
});
it('clearing the auth store (logout, revoked session) clears the chat-resume pointers', () => {
  writeChatResume('u1', 'd1', { conversationId: 'c1' });
  useAuthStore.getState().clear();
  expect(readChatResume('u1', 'd1')).toEqual({ conversationId: null });
});
