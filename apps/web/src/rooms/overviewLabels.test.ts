import { describe, expect, it } from 'vitest';
import { LABEL_MAX_WIDTH, labelSize, nestedLabelIds, offsetNestedLabels, pixelsPerMetre, scaleBar, visibleLabelIds, type LabelBox } from './overviewLabels';

const box = (id: string, x: number, y: number, weight: number): LabelBox => ({ id, x, y, w: 80, h: 32, weight });

describe('visibleLabelIds', () => {
  it('keeps every label when none overlap', () => {
    expect([...visibleLabelIds([box('a', 0, 0, 10), box('b', 100, 0, 5), box('c', 0, 50, 1)])].sort()).toEqual(['a', 'b', 'c']);
  });
  it('drops the label of the smaller room when two overlap, whatever the input order', () => {
    expect([...visibleLabelIds([box('small', 30, 5, 4), box('big', 0, 0, 20)])]).toEqual(['big']);
    expect([...visibleLabelIds([box('big', 0, 0, 20), box('small', 30, 5, 4)])]).toEqual(['big']);
  });
  it('compares against the kept labels only: a dropped label does not hide a third one', () => {
    // a overlaps b, b overlaps c, a and c do not overlap: a and c stay.
    expect([...visibleLabelIds([box('a', 0, 0, 30), box('b', 60, 0, 20), box('c', 120, 0, 10)])].sort()).toEqual(['a', 'c']);
  });
  it('breaks equal weights by id so the result is stable', () => {
    expect([...visibleLabelIds([box('b', 0, 0, 5), box('a', 10, 0, 5)])]).toEqual(['a']);
  });
});

describe('visibleLabelIds, room stage', () => {
  it('keeps only the focused room\'s label, even when a larger room overlaps it', () => {
    expect([...visibleLabelIds([box('small', 30, 5, 4), box('big', 0, 0, 20), box('far', 300, 0, 9)], 'small')]).toEqual(['small']);
  });
  it('keeps none when the focused room has no box (off screen), and everything again without a focus', () => {
    expect([...visibleLabelIds([box('a', 0, 0, 10), box('b', 300, 0, 5)], 'gone')]).toEqual([]);
    expect([...visibleLabelIds([box('a', 0, 0, 10), box('b', 300, 0, 5)], null)].sort()).toEqual(['a', 'b']);
  });
});

describe('scale', () => {
  it('sizes a label from its longest line', () => {
    expect(labelSize(2).w).toBe(36);
    expect(labelSize(20).w).toBeGreaterThan(labelSize(10).w);
  });
  it('caps the width at the CSS maximum (144 px), so a long name does not hide its neighbours', () => {
    expect(labelSize(40).w).toBe(LABEL_MAX_WIDTH);
    expect(LABEL_MAX_WIDTH).toBe(144);
    // Two long names 150 px apart no longer overlap (uncapped they would be ~270 px wide each).
    const wide = { ...labelSize(40), h: 32 };
    expect([...visibleLabelIds([{ id: 'a', x: 0, y: 0, weight: 2, ...wide }, { id: 'b', x: 150, y: 0, weight: 1, ...wide }])].sort()).toEqual(['a', 'b']);
  });
  it('is the viewport height over the visible height at the distance', () => {
    // 90 degrees: the view is 2 * distance tall.
    expect(pixelsPerMetre(5, 90, 600)).toBeCloseTo(60);
    expect(pixelsPerMetre(0, 40, 600)).toBeNaN();
    expect(pixelsPerMetre(5, 40, 0)).toBeNaN();
  });
  it('picks the longest round length that fits, or nothing', () => {
    expect(scaleBar(60)).toEqual({ metres: 2, px: 120 });
    expect(scaleBar(10)).toEqual({ metres: 10, px: 100 });
    expect(scaleBar(200)).toEqual({ metres: 0.5, px: 100 });
    expect(scaleBar(0.1)).toBeNull();
    expect(scaleBar(NaN)).toBeNull();
    expect(scaleBar(1000)).toBeNull();
  });
});

describe('nested pair labels stay (Stairs inside Corridor)', () => {
  const corridor = { id: 'corridor', x: -42, y: 9, w: 110, h: 32, weight: 6.5 };
  const stairs = { id: 'stairs', x: -54, y: 10, w: 36, h: 32, weight: 4.4 };
  const pairs = [{ aId: 'corridor', bId: 'stairs' }];
  it('the smaller label moves under the larger one and is pinned, so a heavier neighbour cannot hide it', () => {
    const neighbour = { id: 'hall', x: -50, y: 50, w: 70, h: 32, weight: 12 }; // heavier, sits where the moved label lands
    const placed = offsetNestedLabels([corridor, stairs, neighbour], pairs);
    expect(placed.find((b) => b.id === 'stairs')!.y).toBeGreaterThan(corridor.y + 30);
    expect([...visibleLabelIds(placed)].sort()).not.toContain('stairs'); // without pinning the heavier neighbour wins
    const pinned = nestedLabelIds(placed, pairs);
    expect([...pinned].sort()).toEqual(['corridor', 'stairs']);
    expect([...visibleLabelIds(placed, null, pinned)].sort()).toEqual(['corridor', 'stairs']);
  });
  it('a pair with a missing box pins nothing', () => {
    expect(nestedLabelIds([corridor], pairs).size).toBe(0);
  });
});
