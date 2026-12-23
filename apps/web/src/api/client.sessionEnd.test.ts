// @vitest-environment jsdom
// GENEL-02: which session ends delete the room drawing kept after a full quota.
import { afterEach, expect, it, vi } from 'vitest';
import { endChatSessionIfRevoked } from '../assistant/chat.api';
import { useAuthStore } from '../auth/auth.store';
import { readRoomDraft, writeRoomDraft } from '../rooms/roomDraft';
import { api } from './client';

const keep = () => writeRoomDraft('u1', { mode: 'quick', name: 'Salon', ceilingCm: '270', widthCm: '420', depthCm: '360', quickOpenings: [], points: [], closed: false, freeformOpenings: [], structures: null });
const answer = (status: number, code: string) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ statusCode: status, code, message: 'x' }), { status, headers: { 'content-type': 'application/json' } })));
afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); useAuthStore.getState().clear(); });

it.each([[403, 'ACCOUNT_SUSPENDED'], [401, 'SESSION_CLOSED']])('%i %s deletes it', async (status, code) => {
  keep();
  answer(status, code);
  await expect(api('/rooms')).rejects.toMatchObject({ code });
  expect(sessionStorage).toHaveLength(0);
});

it('a revoked session noticed by the chat deletes it too', () => {
  keep();
  endChatSessionIfRevoked('ACCOUNT_SUSPENDED');
  expect(sessionStorage).toHaveLength(0);
});

it('an expired sign-in keeps it for the same person', () => {
  keep();
  useAuthStore.getState().clear();
  expect(readRoomDraft('u1')?.name).toBe('Salon');
});
