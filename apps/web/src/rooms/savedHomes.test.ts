import { expect, it } from 'vitest';
import type { HomeSummary } from './homes.api';
import { groupRoomsByHome } from './savedHomes';
import type { RoomView } from './rooms.api';

const roomOf = (id: string, name: string, homeId: string | null) => ({ id, name, homeId, spaceId: homeId ? `s-${id}` : null, source: 'CAPTURE', updatedAt: '2026-10-10' }) as unknown as RoomView;
const rooms = [roomOf('r-b', 'Bedroom', 'h1'), roomOf('r-a', 'Atelier', 'h1'), roomOf('r-solo', 'Solo', 'h2'), roomOf('r-manual', 'Manual', null)];
const summary = (id: string, spaceCount: number, updatedAt: string): HomeSummary => ({ id, name: id, levelCount: 1, spaceCount, primaryRoomId: null, updatedAt });
const summaries = [summary('h1', 2, '2026-10-10T00:00:00Z'), summary('h2', 1, '2026-10-11T00:00:00Z')];

it('makes a multi-space home a section and keeps one-space homes in the plain list', () => {
  const groups = groupRoomsByHome(rooms, summaries);
  expect(groups.sections.map((s) => [s.home.id, s.rooms.map((r) => r.name)])).toEqual([['h1', ['Atelier', 'Bedroom']]]);
  expect(groups.plain.map((r) => r.id)).toEqual(['r-solo', 'r-manual']);
});
it('is all plain without a homes list, and orders sections by latest update', () => {
  expect(groupRoomsByHome(rooms, undefined)).toEqual({ sections: [], plain: rooms });
  const two = [...summaries, summary('h3', 2, '2026-11-09T12:00:00Z')];
  expect(groupRoomsByHome([...rooms, roomOf('r-c', 'C', 'h3')], two).sections.map((s) => s.home.id)).toEqual(['h3', 'h1']);
});
