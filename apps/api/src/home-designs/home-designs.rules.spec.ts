import { describe, expect, it } from 'vitest';
import { CONTENTS_ETAG_VERSION } from '../homes/homes.contents';
import { HOME_DESIGN_CONTENTS_ETAG_VERSION, HOME_DESIGN_LIMITS, homeDesignContentsEtag, newestPerRoom, type SetContentsSpaceRow } from './home-designs.rules';

const row = (over: Partial<SetContentsSpaceRow> = {}): SetContentsSpaceRow => ({
  spaceId: 's1', roomId: 'r1', roomUpdatedAt: '2026-11-16 10:00:00.123456', memberId: 'd1', memberVersion: 2, memberUpdatedAt: '2026-11-16 10:05:00.000001', ...over,
});

describe('home design set rules', () => {
  it('allows 5 live sets per home', () => expect(HOME_DESIGN_LIMITS.setsPerHome).toBe(5));

  it('the contents ETag has its own recipe version, distinct from GET /homes/:id/contents', () => {
    expect(HOME_DESIGN_CONTENTS_ETAG_VERSION).not.toBe(CONTENTS_ETAG_VERSION);
    expect(CONTENTS_ETAG_VERSION).toBe('v1'); // the home route is unchanged by P3-7
  });

  it('the ETag is a quoted 32-hex tag, stable for equal input and independent of the row order', () => {
    const a = row();
    const b = row({ spaceId: 's2', roomId: 'r2' });
    const tag = homeDesignContentsEtag('set', 'lvl', [a, b]);
    expect(tag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(homeDesignContentsEtag('set', 'lvl', [b, a])).toBe(tag);
  });

  it.each([
    ['the set id', () => homeDesignContentsEtag('other', 'lvl', [row()])],
    ['the level id', () => homeDesignContentsEtag('set', 'other', [row()])],
    ['the member version', () => homeDesignContentsEtag('set', 'lvl', [row({ memberVersion: 3 })])],
    ['the member updated_at', () => homeDesignContentsEtag('set', 'lvl', [row({ memberUpdatedAt: '2026-11-16 10:05:00.000002' })])],
    ['the member id', () => homeDesignContentsEtag('set', 'lvl', [row({ memberId: 'd2' })])],
    ['the room updated_at', () => homeDesignContentsEtag('set', 'lvl', [row({ roomUpdatedAt: '2026-11-16 10:00:00.123457' })])],
    ['a member appearing', () => homeDesignContentsEtag('set', 'lvl', [row({ memberId: null, memberVersion: null, memberUpdatedAt: null })])],
  ])('the ETag moves with %s', (_label, other) => {
    expect(other()).not.toBe(homeDesignContentsEtag('set', 'lvl', [row()]));
  });

  it('newestPerRoom keeps the first (newest) row of each room, in order', () => {
    const rows = [{ id: 'a', roomId: 'r1' }, { id: 'b', roomId: 'r2' }, { id: 'c', roomId: 'r1' }, { id: 'd', roomId: 'r3' }];
    expect(newestPerRoom(rows).map((r) => r.id)).toEqual(['a', 'b', 'd']);
    expect(newestPerRoom([])).toEqual([]);
  });
});
