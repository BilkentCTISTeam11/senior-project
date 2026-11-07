import { describe, expect, it } from 'vitest';
import { UNPLACED_CODES } from './propose.types';
import { STOOL_HOSTS, stoolsWithoutHost } from './pipeline';

/** AI-19 B (rev 2 items 6-7): bar stools need a host; a generic stool only yields next to a seated dining table. */
const inst = (requestId: string, category: string, extra: { userPinned?: boolean; moved?: unknown } = {}) => ({
  requestId, category, userPinned: false, ...extra,
});
const none = new Set<string>();

describe('AI-19 B stoolsWithoutHost', () => {
  it('drops bar stools around a seated dining table when no host is planned or in the room', () => {
    const plan = [inst('t', 'yemek-masasi'), inst('c1', 'sandalye'), inst('c2', 'sandalye'), inst('s1', 'tabure'), inst('s2', 'tabure')];
    expect([...stoolsWithoutHost(plan, none)].sort()).toEqual(['s1', 's2']);
    expect(UNPLACED_CODES).toContain('HOST_MISSING');
  });

  it('keeps them with a host as an instance or standing in the room', () => {
    const plan = [inst('t', 'yemek-masasi'), inst('c1', 'sandalye'), inst('s1', 'tabure')];
    for (const host of STOOL_HOSTS) {
      expect(stoolsWithoutHost([...plan, inst('h', host)], none).size).toBe(0);
      expect(stoolsWithoutHost(plan, new Set([host])).size).toBe(0);
    }
  });

  it('a generic stool stays without a seated dining table; a dining table with seats in the room counts', () => {
    expect(stoolsWithoutHost([inst('s1', 'tabure')], none).size).toBe(0);
    expect(stoolsWithoutHost([inst('t', 'yemek-masasi'), inst('s1', 'tabure')], none).size).toBe(0);
    expect([...stoolsWithoutHost([inst('s1', 'tabure')], new Set(['yemek-masasi', 'sandalye']))]).toEqual(['s1']);
  });

  it('a bar-taburesi always needs a host; pinned or moved stools are never dropped', () => {
    expect([...stoolsWithoutHost([inst('b', 'bar-taburesi')], none)]).toEqual(['b']);
    const plan = [inst('t', 'yemek-masasi'), inst('c', 'sandalye'), inst('p', 'tabure', { userPinned: true }), inst('m', 'tabure', { moved: {} })];
    expect(stoolsWithoutHost(plan, none).size).toBe(0);
  });
});
