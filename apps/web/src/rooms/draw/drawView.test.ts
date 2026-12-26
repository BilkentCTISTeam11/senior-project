import { type Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { bringIn, covers, FIRST_VIEW, fitView, freeLabelAt, labelAt, MAX_VIEW_M, MIN_VIEW_M, panBy, scaleOf, startView, toMetres, toPixels, zoomAround, type SheetSize, type View } from './drawView';

const WIDE: SheetSize = { w: 533, h: 426 };
const PHONE: SheetSize = { w: 334, h: 267 };
const near = (a: Vec2 | null, b: Vec2, by = 1e-9) => {
  expect(Math.abs(a![0] - b[0])).toBeLessThan(by);
  expect(Math.abs(a![1] - b[1])).toBeLessThan(by);
};

describe('pixels and metres', () => {
  it('there and back, at three zooms on two sheets', () => {
    for (const size of [WIDE, PHONE])
      for (const width of [12, 3, 60]) {
        const view: View = { x: -1.5, z: 2.25, width };
        for (const px of [[0, 0], [100, 50], [size.w, size.h]] as Vec2[]) near(toPixels(view, size, toMetres(view, size, px)!), px, 1e-6);
        expect(scaleOf(view, size)).toBeCloseTo(size.w / width);
      }
  });

  it('a sheet without a size is no place', () => {
    expect(toMetres(FIRST_VIEW, { w: 0, h: 0 }, [10, 10])).toBeNull();
    expect(toMetres(FIRST_VIEW, WIDE, [Number.NaN, 10])).toBeNull();
  });

  it('opens at 12 m across, as the drawing before it', () => {
    near(toMetres(FIRST_VIEW, WIDE, [0, 0]), [0, 0]);
    expect(toMetres(FIRST_VIEW, WIDE, [WIDE.w, 0])![0]).toBeCloseTo(12);
  });
});

describe('moving the view', () => {
  it('the point under the fingers stays where it is, also at the ends of the zoom', () => {
    const at: Vec2 = [3.2, 4.1];
    for (const factor of [1.3, 0.5, 1000, 0.0001]) {
      const before = toPixels(FIRST_VIEW, WIDE, at);
      const after = zoomAround(FIRST_VIEW, factor, at);
      near(toPixels(after, WIDE, at), before, 1e-6);
      expect(after.width).toBeGreaterThanOrEqual(MIN_VIEW_M);
      expect(after.width).toBeLessThanOrEqual(MAX_VIEW_M);
    }
  });

  it('a drag moves the paper with the hand', () => {
    const view = panBy(FIRST_VIEW, WIDE, 50, -20);
    near(toPixels(view, WIDE, toMetres(FIRST_VIEW, WIDE, [100, 100])!), [150, 80], 1e-6);
    expect(panBy(FIRST_VIEW, { w: 0, h: 0 }, 50, 50)).toEqual(FIRST_VIEW);
  });

  it('fits an outline with a margin, whichever side is the longer one', () => {
    for (const outline of [[[0, 0], [30, 0], [30, 2]], [[-5, -20], [-4, 10]], [[4, 4], [4.1, 4]]] as Vec2[][]) {
      const view = fitView(outline, PHONE);
      for (const p of outline) {
        const [x, y] = toPixels(view, PHONE, p);
        for (const [value, side] of [[x, PHONE.w], [y, PHONE.h]] as const) {
          expect(value).toBeGreaterThanOrEqual(30);
          expect(value).toBeLessThanOrEqual(side - 30);
        }
      }
    }
    expect(fitView([], PHONE)).toEqual(FIRST_VIEW);
    expect(fitView([[4, 4]], PHONE).width).toBe(12);
  });

  it('starts at 12 m, or on the whole outline when a kept one lies outside of it', () => {
    expect(startView([[1, 1], [5, 1]], WIDE)).toEqual(FIRST_VIEW);
    const far: Vec2[] = [[1, 1], [25, 1]];
    expect(startView(far, WIDE)).toEqual(fitView(far, WIDE));
  });
});

describe('a new corner comes into the view', () => {
  it('nothing moves when it is there already', () => {
    expect(bringIn(FIRST_VIEW, WIDE, [[1, 1], [5, 1]])).toBe(FIRST_VIEW);
    // Not even close to the edge: it was placed where the finger was, and the next tap must find the sheet as it is.
    for (const p of [[0.1, 0.1], [11.9, 9.5], [0, 5]] as Vec2[]) expect(bringIn(FIRST_VIEW, PHONE, [[6, 5], p])).toBe(FIRST_VIEW);
  });

  it('the view moves just as far as needed, at the same zoom', () => {
    const view = bringIn(FIRST_VIEW, WIDE, [[8, 4], [13, 4]]);
    expect(view.width).toBe(12);
    expect(view.z).toBe(0);
    const [x] = toPixels(view, WIDE, [13, 4]);
    expect(x).toBeLessThanOrEqual(WIDE.w - 30);
    expect(x).toBeGreaterThan(WIDE.w - 40);
  });

  it('a wall longer than the sheet shows the whole outline', () => {
    const outline: Vec2[] = [[1, 1], [31, 1]];
    expect(bringIn(FIRST_VIEW, WIDE, outline)).toEqual(fitView(outline, WIDE));
  });
});

describe('where a length stands', () => {
  const text = '5000 mm · 180°';
  it('beside the middle of its wall, as long as nothing is there', () => {
    expect(labelAt([50, 100], [250, 100], text)).toMatchObject({ x: 150, y: 116, anchor: 'middle' });
    expect(labelAt([100, 50], [100, 250], text)).toMatchObject({ x: 90, y: 150, anchor: 'end' });
    expect(labelAt([100, 250], [100, 50], text)).toMatchObject({ x: 110, y: 150, anchor: 'start' });
    expect(freeLabelAt([50, 100], [250, 100], text, [], PHONE)).toEqual(labelAt([50, 100], [250, 100], text));
  });

  it('a narrow room at 390 px: the label of the wall being placed keeps off that of the opposite wall', () => {
    // 5 m to the right, 0.7 m down, and back: 28 px a metre.
    const walls: [Vec2, Vec2][] = [[[60, 100], [200, 100]], [[200, 100], [200, 120]]];
    const there = walls.map(([a, b]) => labelAt(a, b, '5000 mm').box);
    const plain = labelAt([200, 120], [60, 120], text);
    expect(there.some((box) => covers(box, plain.box))).toBe(true);
    const free = freeLabelAt([200, 120], [60, 120], text, there, PHONE);
    expect(there.some((box) => covers(box, free.box))).toBe(false);
    expect(free.y).toBe(136); // the other side of its wall
  });

  it('stays on the sheet, and goes along the wall when both sides are taken', () => {
    const wall: [Vec2, Vec2] = [[300, 255], [20, 255]];
    const above = { x: 100, y: 230, w: 110, h: 18 };
    const at = freeLabelAt(...wall, text, [above], PHONE);
    expect(covers(at.box, above)).toBe(false);
    expect(at.box.x).toBeGreaterThanOrEqual(0);
    expect(at.box.x + at.box.w).toBeLessThanOrEqual(PHONE.w);
    expect(at.box.y + at.box.h).toBeLessThanOrEqual(PHONE.h);
  });

  it('is not moved off the sheet to be free', () => {
    // Every place on the sheet is taken; below its lower edge there is room.
    const wall: [Vec2, Vec2] = [[300, 255], [20, 255]];
    const full = { x: 0, y: 0, w: PHONE.w, h: PHONE.h - 10 };
    expect(freeLabelAt(...wall, text, [full], PHONE)).toEqual(labelAt(...wall, text));
  });

  it('with no free place it stands where it always stood', () => {
    expect(freeLabelAt([50, 100], [250, 100], text, [{ x: -500, y: -500, w: 2000, h: 2000 }], PHONE)).toEqual(labelAt([50, 100], [250, 100], text));
  });
});
