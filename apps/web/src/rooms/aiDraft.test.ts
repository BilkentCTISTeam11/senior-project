import { describe, expect, it } from 'vitest';
import { type RoomOpening, type RoomStructure } from '@keyif/scene-schema';
import { aiOpeningId, currentStructures, keepFittingAiOpenings } from './aiDraft';

const opening = (id: string, wallIndex: number, offset: number, width = 1): RoomOpening => ({
  id,
  wallIndex,
  type: 'WINDOW',
  width,
  height: 1.2,
  sillHeight: 0.9,
  offset,
  swing: 'NONE',
});
const walls = [
  { index: 0, length: 4 },
  { index: 1, length: 2 },
];

describe('keepFittingAiOpenings', () => {
  it('keeps AI openings that fit their wall, drops the ones that do not or whose wall is gone', () => {
    const list = [
      opening(aiOpeningId(0), 0, 1),
      opening(aiOpeningId(1), 0, 3.5),
      opening(aiOpeningId(2), 1, 0.5),
      opening(aiOpeningId(3), 5, 0),
    ];
    expect(keepFittingAiOpenings(list, walls).map((o) => o.id)).toEqual(['ai-open-1', 'ai-open-3']);
  });

  it('never keeps openings the user added by hand (existing reset-on-edit behaviour)', () => {
    expect(keepFittingAiOpenings([opening('opening-1', 0, 0)], walls)).toEqual([]);
  });
});

describe('currentStructures', () => {
  const column: RoomStructure = { id: 's1', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 };
  const polygon: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ];
  const base = { items: [column], polygon, mode: 'quick' as const };

  it('counts structures as hidden (not silently lost) in another mode or on an unclosed room', () => {
    expect(currentStructures(base, 'freeform', polygon, [])).toEqual({ items: [], dropped: 0, hidden: 1 });
    expect(currentStructures({ ...base, mode: 'freeform' }, 'freeform', null, [])).toEqual({
      items: [],
      dropped: 0,
      hidden: 1,
    });
  });

  it('keeps them in the mode of the draft', () => {
    expect(currentStructures(base, 'quick', polygon, [])).toEqual({ items: [column], dropped: 0, hidden: 0 });
    expect(currentStructures(null, 'quick', polygon, [])).toEqual({ items: [], dropped: 0, hidden: 0 });
  });
});
