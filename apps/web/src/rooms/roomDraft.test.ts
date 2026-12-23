// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { clearRoomDraft, readRoomDraft, writeRoomDraft, type RoomDraft } from './roomDraft';

const draft: RoomDraft = {
  mode: 'freeform', name: 'Salon', ceilingCm: '260', widthCm: '420', depthCm: '360', quickOpenings: [],
  points: [[0, 0], [4, 0], [4, 3]], closed: true, freeformOpenings: [], structures: null,
};
afterEach(() => { vi.restoreAllMocks(); sessionStorage.clear(); });

it('gives the draft back to the account that wrote it until it is cleared', () => {
  expect(writeRoomDraft('u1', draft)).toBe(true);
  expect(readRoomDraft('u1')).toEqual(draft);
  clearRoomDraft();
  expect(readRoomDraft('u1')).toBeNull();
});

it('never gives it to another account, and removes it then', () => {
  writeRoomDraft('u1', draft);
  expect(readRoomDraft('u2')).toBeNull();
  expect(sessionStorage).toHaveLength(0);
});

it('keeps nothing without a signed-in user', () => {
  expect(writeRoomDraft(null, draft)).toBe(false);
  expect(readRoomDraft(null)).toBeNull();
});

it('reports a blocked storage and reads an unreadable entry as none', () => {
  sessionStorage.setItem('keyif.rooms.draft.v1', '{oops');
  expect(readRoomDraft('u1')).toBeNull();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  expect(writeRoomDraft('u1', draft)).toBe(false);
});
