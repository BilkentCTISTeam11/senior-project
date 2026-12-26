import { cornerFrom } from '@keyif/scene-engine';
import { type Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { closeOutline, crossingWalls, FIRST_INPUT, goalOf, input, isTyping, place, typedOf, wrongWith, type Aim, type DrawInput } from './drawState';

const aim = (x: number, z: number, more: Partial<Aim> = {}): Aim => ({ pointer: [x, z], radius: 0.27, ortho: true, snap: true, ...more });
const free = (x: number, z: number, more: Partial<Aim> = {}) => aim(x, z, { ortho: false, ...more });
const mm = (...points: [number, number][]): Vec2[] => points.map(([x, z]) => [x / 1000, z / 1000]);
const walls = (outline: readonly Vec2[]) => outline.slice(1).map((p, i) => Math.round(Math.hypot(p[0] - outline[i]![0], p[1] - outline[i]![1]) * 1000));

describe('a corner is placed in one step', () => {
  it('the first one where the pointer is, on the 10 cm grid', () => {
    expect(place([], {}, aim(1.234, 2.071))).toEqual({ outline: [[1.2, 2.1]] });
  });

  it('a typed length takes the direction of the pointer, of a typed angle or of an arrow', () => {
    const start = mm([1000, 1000]);
    expect(place(start, { length: 3.857 }, aim(3, 1.2))).toEqual({ outline: mm([1000, 1000], [4857, 1000]) });
    expect(place(start, { length: 3.857, angle: 90 }, aim(3, 1.2))).toEqual({ outline: [[1, 1], [1, -2.857]] });
    expect(place(start, { length: 3.857, angle: 270 }, null)).toEqual({ outline: mm([1000, 1000], [1000, 4857]) });
  });

  it('without ortho it goes towards the caught point, and exactly along a guide through the last corner', () => {
    const slanted: Vec2[] = [[1, 1], cornerFrom([1, 1], 3, 330)!];
    const last = slanted[1]!;
    // A pointer beside the direction at 90° to the slanted wall: the guide gives the direction, not the pointer.
    const across = cornerFrom(last, 2, 240)!;
    const placed = place(slanted, { length: 2.5 }, free(across[0] + 0.05, across[1] + 0.02));
    expect(placed).toEqual({ outline: [...slanted, cornerFrom(last, 2.5, 240)] });
    // Near the corner the caught point is rounded to whole millimetres; the guide is not, so a long wall is still at 90 degrees.
    const close = cornerFrom(last, 0.35, 240)!;
    expect(place(slanted, { length: 8 }, free(close[0] + 0.01, close[1] + 0.01, { radius: 0.05 }))).toEqual({ outline: [...slanted, cornerFrom(last, 8, 240)] });
    // Nothing caught: straight to the pointer's grid point.
    expect(place(mm([0, 0]), { length: 5 }, free(3, 4, { radius: 0.01 }))).toEqual({ outline: mm([0, 0], [3000, 4000]) });
  });

  it('with only an angle the pointer gives the length, with neither both', () => {
    expect(place(mm([0, 0]), { angle: 0 }, aim(2.04, 1))).toEqual({ outline: mm([0, 0], [2000, 0]) });
    expect(place(mm([0, 0]), {}, aim(2.04, 0.3))).toEqual({ outline: mm([0, 0], [2000, 0]) });
  });

  it('says what is missing: a direction, or a length', () => {
    expect(place(mm([0, 0]), { length: 3 }, null)).toEqual({ refusal: { kind: 'DIRECTION' } });
    expect(place(mm([0, 0]), { angle: 90 }, null)).toEqual({ refusal: { kind: 'EMPTY' } });
    expect(place(mm([0, 0]), {}, null)).toEqual({ refusal: { kind: 'EMPTY' } });
    // The pointer stands on the last corner.
    expect(place(mm([0, 0]), { length: 3 }, free(0, 0))).toEqual({ refusal: { kind: 'DIRECTION' } });
  });

  it('typed at once into an empty sheet: the first corner and its wall', () => {
    expect(place([], { length: 3.85, angle: 0 }, aim(6, 4.8))).toEqual({ outline: mm([6000, 4800], [9850, 4800]) });
    // Without a direction the corner is there and the wall is asked for.
    expect(place([], { length: 3.85 }, aim(6, 4.8))).toEqual({ outline: mm([6000, 4800]) });
  });

  it('without catching (Alt) it is the millimetre under the pointer', () => {
    expect(place(mm([0, 0], [2000, 0]), {}, free(2.034, 1.507, { snap: false }))).toEqual({ outline: mm([0, 0], [2000, 0], [2034, 1507]) });
  });

  it('a pointer that is no place changes nothing', () => {
    for (const at of [aim(Number.NaN, 1), aim(Number.POSITIVE_INFINITY, 1), aim(1e300, 1)]) {
      expect(goalOf(mm([0, 0]), {}, at)).toBeNull();
      expect(place(mm([0, 0]), {}, at)).toEqual({});
    }
  });
});

describe('what is refused, in this order', () => {
  it('a wall under 100 mm or over 30 m', () => {
    expect(place(mm([0, 0]), {}, aim(0.04, 0, { snap: false }))).toEqual({ refusal: { kind: 'SHORT' } });
    expect(place(mm([0, 0]), {}, aim(30.2, 0))).toEqual({ refusal: { kind: 'LONG' } });
    // Twice on one place is not a short wall.
    expect(place(mm([0, 0]), {}, aim(0.01, 0))).toEqual({ refusal: { kind: 'DOUBLED' } });
    expect(place(mm([0, 0]), {}, aim(30, 0))).toEqual({ outline: mm([0, 0], [30000, 0]) });
  });

  it('a corner on an earlier one: by pointer and by a typed length', () => {
    expect(place(mm([0, 0], [2000, 0]), {}, aim(0, 0))).toEqual({ refusal: { kind: 'DOUBLED' } });
    const four = mm([0, 0], [2000, 0], [2000, 2000], [1000, 2000], [1000, 1000]);
    expect(place([...four, ...mm([2000, 1000])], { length: 1, angle: 90 }, null)).toEqual({ refusal: { kind: 'DOUBLED' } });
  });

  it('a spike, with both walls; one that is there already does not matter', () => {
    const first = mm([0, 0], [3000, 0]);
    expect(place(first, { length: 2, angle: 178 }, null)).toEqual({ refusal: { kind: 'SPIKE', walls: [0, 1] } });
    expect(place(first, { length: 2, angle: 174 }, null)).toHaveProperty('outline');
    expect(place(mm([0, 0], [3000, 0], [1000, 40]), { length: 2, angle: 270 }, null)).toHaveProperty('outline');
  });

  it('a 41st corner; closing with 40 is fine', () => {
    const teeth: Vec2[] = [[0, 0], [0, 5]];
    for (let i = 0; teeth.length < 40; i++) teeth.push([0.5 * (i + 1), 5 - (i % 2 === 0 ? 1 : 0)]);
    expect(place(teeth, { length: 1, angle: 270 }, null)).toEqual({ refusal: { kind: 'FULL' } });
    const back = [...teeth.slice(0, 39), [19, 0] as Vec2];
    expect(closeOutline(back)).toEqual({ closed: back });
  });

  it('range comes before the spike, the doubled corner before both the spike and the limit', () => {
    expect(place(mm([0, 0], [3000, 0]), { length: 0.05, angle: 180 }, null)).toEqual({ refusal: { kind: 'SHORT' } });
    expect(place(mm([0, 0], [3000, 0]), { length: 3, angle: 180 }, null)).toEqual({ refusal: { kind: 'DOUBLED' } });
  });

  it('the preview knows before the press', () => {
    const outline = mm([0, 0], [3000, 0]);
    const goal = goalOf(outline, {}, aim(0.5, 0.1));
    expect(wrongWith(outline, goal as never)).toEqual({ kind: 'SPIKE', walls: [0, 1] });
  });
});

describe('closing', () => {
  const three = mm([0, 0], [4000, 0], [4000, 3000]);

  it('needs three corners', () => {
    for (const outline of [[], three.slice(0, 1), three.slice(0, 2)]) expect(closeOutline(outline)).toEqual({ refusal: { kind: 'FEW' } });
    expect(closeOutline(three)).toEqual({ closed: three });
  });

  it('by a press on the first corner, without a doubled one; before the third corner that is a doubled corner', () => {
    const outline = [...three, ...mm([0, 3000])];
    expect(place(outline, {}, aim(0.05, 0.1))).toEqual({ closed: outline });
    expect(place(three.slice(0, 2), {}, free(0.02, 0))).toEqual({ refusal: { kind: 'DOUBLED' } });
  });

  it('by a typed length that ends there, also when rounding on a slanted room leaves it a hair away', () => {
    expect(place([...three, ...mm([0, 3000])], { length: 3, angle: 90 }, null)).toEqual({ closed: [...three, ...mm([0, 3000])] });
    for (let turn = 1; turn < 90; turn += 1) {
      const outline: Vec2[] = [[5, 5]];
      for (const [length, angle] of [[3.85, turn], [2.4, turn + 90], [3.85, turn + 180]] as const) outline.push(cornerFrom(outline[outline.length - 1]!, length, angle)!);
      expect(place(outline, { length: 2.4, angle: turn + 270 }, null), String(turn)).toEqual({ closed: outline });
    }
  });

  it('a corner nearer than 100 mm to the first one is refused, and "Kapat" closes the room without it', () => {
    const outline = mm([0, 0], [4000, 0], [4000, 3000], [0, 3000]);
    // Along the grid nothing is rounded: 1 mm beside is beside.
    for (const length of [2.901, 2.997, 2.999, 3.001, 3.099]) expect(place(outline, { length, angle: 90 }, null), String(length)).toEqual({ refusal: { kind: 'NEAR', close: true } });
    for (const length of [2.9, 3.1]) expect(place(outline, { length, angle: 90 }, null), String(length)).toHaveProperty('outline');
    expect(place(outline, {}, aim(0.06, 0.05, { snap: false, ortho: false, radius: 0.001 }))).toEqual({ refusal: { kind: 'NEAR', close: true } });
    expect(closeOutline(outline, 2.997)).toEqual({ closed: outline, lastWall: 3 });
    expect(closeOutline(outline, 3)).toEqual({ closed: outline });
    // A number that was typed for something else says nothing about the last wall.
    expect(closeOutline(outline, 0.777)).toEqual({ closed: outline });
  });

  it('near the first corner while the room cannot be closed: another place is asked for, not "Kapat"', () => {
    expect(place(mm([0, 0], [1000, 0]), {}, free(0, 0.095, { snap: false, radius: 0.001 }))).toEqual({ refusal: { kind: 'NEAR', close: false } });
    expect(place(mm([0, 0], [4000, 0], [8000, 0]), {}, free(0, 0.05, { snap: false, radius: 0.001 }))).toEqual({ refusal: { kind: 'NEAR', close: false } });
  });

  it('a kept outline that ends nearer than 100 mm to its first corner is closed without that corner, and says the new length', () => {
    const outline = mm([0, 0], [4000, 0], [4000, 3000], [0, 3000]);
    expect(closeOutline([...outline, [0, 0.003]])).toEqual({ closed: outline, lastWall: 3 });
    expect(closeOutline([...outline, [0.05, 0.05], [0, 0.003]])).toHaveProperty('closed', outline);
    expect(closeOutline(mm([0, 0], [4000, 0], [0, 50]))).toEqual({ refusal: { kind: 'NEAR', close: false, stands: true } });
  });

  /** Lengths and headings of a room whose walls add up to 0, and what comes of typing them one after the other. */
  const type = (walls: [number, number][], turn: number) => {
    let outline: readonly Vec2[] = [[3, 3]];
    for (const [i, [length, heading]] of walls.entries()) {
      const placed = place(outline, { length, angle: (heading + turn) % 360 }, null);
      if (i === walls.length - 1) return { outline, placed };
      outline = placed.outline!;
    }
    throw new Error('no wall');
  };
  const random = (seed: number) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const rooms = () => {
    const r = random(7);
    const L = () => Math.round(600 + r() * 6000) / 1000;
    const add = (...x: number[]) => Math.round(x.reduce((a, b) => a + b) * 1000) / 1000;
    return Array.from({ length: 400 }, () => {
      const [a, b, c, d, e] = [L(), L(), L(), L(), L()];
      const six: [number, number][] = [[add(a, c), 0], [b, 90], [c, 180], [d, 90], [a, 180], [add(b, d), 270]];
      const eight: [number, number][] = [[add(a, b, c), 0], [add(d, e), 90], [c, 180], [e, 270], [b, 180], [e, 90], [a, 180], [add(d, e), 270]];
      return { walls: r() < 0.5 ? six : eight, turn: Math.round((1 + r() * 88) * 10) / 10 };
    });
  };

  it('a slanted room of six or eight walls, typed exactly, is closed by its last wall', () => {
    for (const { walls, turn } of rooms()) {
      const { outline, placed } = type(walls, turn);
      expect(placed.closed, JSON.stringify({ walls, turn })).toEqual(outline);
      expect(Math.abs((placed.lastWall ?? walls.at(-1)![0]) - walls.at(-1)![0])).toBeLessThan(0.006);
    }
  });

  it('a last wall that was typed 12 mm too long or too short does not close it, but "Kapat" does', () => {
    for (const { walls, turn } of rooms().slice(0, 60)) for (const off of [-0.012, 0.012]) {
      const last = walls.at(-1)!;
      const { outline, placed } = type([...walls.slice(0, -1), [last[0] + off, last[1]]], turn);
      expect(placed, JSON.stringify({ walls, turn, off })).toEqual({ refusal: { kind: 'NEAR', close: true } });
      expect(closeOutline(outline)).toHaveProperty('closed');
    }
  });

  it('a room along the grid with one corner cut at 45 degrees closes too, and says the length its last wall got', () => {
    const leg = 500 * Math.SQRT1_2;
    const { placed } = type([[4, 0], [3, 270], [Math.round(4000 - leg) / 1000, 180], [0.5, 135], [Math.round(3000 - leg) / 1000, 90]], 0);
    expect(placed.closed).toHaveLength(5);
  });

  it('is refused when the last wall is too long or leaves a spike at either end', () => {
    expect(closeOutline(mm([0, 0], [29000, 0], [29000, 29000]))).toEqual({ refusal: { kind: 'LONG_CLOSE' } });
    expect(closeOutline(mm([0, 0], [4000, 0], [8000, 0]))).toEqual({ refusal: { kind: 'SPIKE', walls: [1, 2], stands: true } });
    expect(closeOutline(mm([0, 0], [4000, 0], [4000, 100]))).toEqual({ refusal: { kind: 'SPIKE', walls: [2, 0], stands: true } });
  });

  it('walls that cross may be closed: they are red and the save says so', () => {
    expect(closeOutline(mm([0, 0], [4000, 0], [0, 3000], [4000, 3000]))).toHaveProperty('closed');
  });
});

it('of an open outline only walls that are there cross, not the one that would close it', () => {
  expect(crossingWalls(mm([0, 0], [4000, 0], [4000, 3000], [2000, -1000]))).toEqual([0, 2]);
  expect(crossingWalls(mm([0, 0], [4000, 0], [0, 3000], [4000, 3000]))).toEqual([]);
  expect(crossingWalls([])).toEqual([]);
  expect(crossingWalls(mm([0, 0], [4000, 0], [0, 3000], [4000, 3000]), true)).toEqual([1, 3]);
  expect(crossingWalls(mm([0, 0], [4000, 0], [4000, 3000], [0, 3000]), true)).toEqual([]);
});

describe('what is typed', () => {
  const run = (...actions: Parameters<typeof input>[1][]): DrawInput => actions.reduce(input, FIRST_INPUT);

  it('an arrow clears a typed angle, a typed angle the arrow', () => {
    const arrow = run({ type: 'angle', text: '45' }, { type: 'arrow', angle: 90 });
    expect(arrow).toMatchObject({ angle: '', arrow: 90 });
    expect(typedOf(arrow)).toEqual({ typed: { angle: 90 } });
    const angle = input(arrow, { type: 'angle', text: '12,5' });
    expect(angle).toMatchObject({ angle: '12,5', arrow: null });
    expect(typedOf(angle)).toEqual({ typed: { angle: 12.5 } });
  });

  it('a length keeps the unit it was begun in', () => {
    const begun = run({ type: 'length', text: '3', unit: 'mm' }, { type: 'length', text: '38', unit: 'cm' }, { type: 'length', text: '3850', unit: 'cm' });
    expect(begun.unit).toBe('mm');
    expect(typedOf(begun)).toEqual({ typed: { length: 3.85 } });
    expect(input(input(begun, { type: 'length', text: '', unit: 'cm' }), { type: 'length', text: '385', unit: 'cm' })).toMatchObject({ unit: 'cm' });
  });

  it('refuses a text it cannot read, with the reason', () => {
    const read = (text: string) => typedOf(run({ type: 'length', text, unit: 'mm' }));
    expect(read('3.850')).toEqual({ refusal: { kind: 'LENGTH', reason: 'SEPARATOR_IN_MM' } });
    expect(read('99')).toEqual({ refusal: { kind: 'RANGE' } });
    expect(read('30001')).toEqual({ refusal: { kind: 'RANGE' } });
    expect(read('9999999')).toEqual({ refusal: { kind: 'RANGE' } });
    for (const text of ['361', '-10', 'x', '1e2', '.']) expect(typedOf(run({ type: 'angle', text }))).toEqual({ refusal: { kind: 'ANGLE' } });
    for (const [text, angle] of [['0', 0], ['360', 360], ['29.5', 29.5]] as const) expect(typedOf(run({ type: 'angle', text }))).toEqual({ typed: { angle } });
  });

  it('a placed wall clears length, angle, arrow and refusal; right angles and catching stay as they were set', () => {
    const before = run({ type: 'ortho' }, { type: 'length', text: '3850', unit: 'mm' }, { type: 'arrow', angle: 0 }, { type: 'refused', refusal: { kind: 'FULL' } });
    expect(before.ortho).toBe(false);
    expect(input(before, { type: 'placed' })).toEqual({ ...FIRST_INPUT, ortho: false });
    expect(input(before, { type: 'snap' }).snap).toBe(false);
  });

  it('a refusal goes with the next key', () => {
    const refused = run({ type: 'refused', refusal: { kind: 'DIRECTION' } });
    expect(refused.refusal).toEqual({ kind: 'DIRECTION' });
    for (const next of [{ type: 'length', text: '1', unit: 'mm' }, { type: 'angle', text: '1' }, { type: 'arrow', angle: 0 }, { type: 'calm' }] as const) expect(input(refused, next).refusal).toBeNull();
  });

  it('knows whether something is typed that Escape can take back', () => {
    expect(isTyping(FIRST_INPUT)).toBe(false);
    for (const action of [{ type: 'length', text: '3', unit: 'mm' }, { type: 'angle', text: '3' }, { type: 'arrow', angle: 0 }] as const) expect(isTyping(run(action))).toBe(true);
  });
});

it('a typed room: three lengths and "Kapat"', () => {
  let outline: Vec2[] = [];
  for (const [length, angle] of [[3.85, 0], [2.4, 270], [3.85, 180]] as const) outline = (place(outline, { length, angle }, aim(3, 3)) as { outline: Vec2[] }).outline;
  expect(walls(outline)).toEqual([3850, 2400, 3850]);
  expect(closeOutline(outline)).toEqual({ closed: outline });
});
