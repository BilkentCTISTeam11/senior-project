// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { clearRoomDraft, readRoomDraft, withoutDoubledCorners, writeRoomDraft, type RoomDraft } from './roomDraft';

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

it.each([
  ['no draft', undefined], ['a missing list', { ...draft, points: undefined }], ['a bad point', { ...draft, points: [[0, null]] }],
  ['a bad opening', { ...draft, quickOpenings: [null] }], ['a wrong mode', { ...draft, mode: 'x' }], ['bad structures', { ...draft, structures: {} }],
])('drops an entry with the wrong shape (%s) instead of handing it to the page', (_name, value) => {
  sessionStorage.setItem('keyif.rooms.draft.v1', JSON.stringify({ userId: 'u1', draft: value }));
  expect(readRoomDraft('u1')).toBeNull();
  expect(sessionStorage).toHaveLength(0);
});

it('keeps a drawing that is not valid yet: an opening being typed, an unfinished outline', () => {
  const unfinished: RoomDraft = { ...draft, points: [[1, 1]], closed: false, widthCm: '', quickOpenings: [{ id: 'a', wallIndex: 0, type: 'DOOR', width: 0, height: 2.1, sillHeight: 0, offset: -1, swing: 'NONE' }] };
  writeRoomDraft('u1', unfinished);
  expect(readRoomDraft('u1')).toEqual(unfinished);
});

it('reads no drawing with a corner farther than 10 km', () => {
  for (const far of [1e17, -1e17, 10_001]) {
    writeRoomDraft('u1', { ...draft, points: [[0, 0], [far, 0], [4, 3]] });
    expect(readRoomDraft('u1'), String(far)).toBeNull();
    writeRoomDraft('u1', { ...draft, points: [[0, 0], [4, far], [4, 3]] });
    expect(readRoomDraft('u1'), String(far)).toBeNull();
  }
  writeRoomDraft('u1', { ...draft, points: [[0, 0], [1200, 0], [4, 3]] });
  expect(readRoomDraft('u1')).not.toBeNull();
});

it('takes doubled neighbours out of an outline that is still open, for the drawing that has none; a closed one stays as it is', () => {
  const doubled: Vec2[] = [[1, 1], [1, 1], [4, 1], [4, 1.0004], [4, 3], [1, 1]];
  expect(withoutDoubledCorners({ ...draft, points: doubled, closed: false }).points).toEqual([[1, 1], [4, 1], [4, 3]]);
  expect(withoutDoubledCorners({ ...draft, points: doubled }).points).toBe(doubled);
  expect(withoutDoubledCorners({ ...draft, points: [[2, 2], [2, 2]], closed: false }).points).toEqual([[2, 2]]);
  expect(withoutDoubledCorners({ ...draft, points: [], closed: false }).points).toEqual([]);
});
