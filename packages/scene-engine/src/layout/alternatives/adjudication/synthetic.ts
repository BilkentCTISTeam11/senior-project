// S4.5 adjudication: frozen SYNTHETIC cases (fixture family v), one analytic known answer each. Hand-built, independent of any engine or oracle code.
// Coordinates: x right, z down; rotation convention of witnesses.ts. Every case carries its own scene; `expected` is the analytic truth of the named witness.
import type { V2, Verdict, WItem, WOpening, WRoom } from './witnesses';

export type Question = 'a' | 'b' | 'c' | 'd' | 'e';
export interface SyntheticCase {
  readonly id: string; readonly question: Question; readonly description: string;
  readonly widthM: number; readonly room: WRoom; readonly seatIds: readonly string[];
  readonly baseItems: readonly WItem[]; readonly candItems: readonly WItem[];
  readonly protectedRegions: readonly (readonly V2[])[]; readonly protectedObjectIds: readonly string[];
  readonly carriedPairs: readonly { readonly host: string; readonly child: string; readonly trusted: boolean }[];
  /** Expected witness verdicts by witness name (reachability | strip entry | stripAny | sample | regions | carried). */
  readonly expected: Readonly<Record<string, Verdict>>;
}

const item = (id: string, slug: string, x: number, z: number, rot: number, width: number, depth: number, height: number, extra: Partial<WItem> = {}): WItem =>
  ({ id, productId: slug, slug, x, z, rot, width, depth, height, y: 0, anchor: 'FLOOR', ...extra });
const door = (id: string, wallIndex: number, offset: number, width = 0.9): WOpening => ({ id, type: 'DOOR', wallIndex, offset, width });
const rect = (w: number, d: number, openings: WOpening[]): WRoom => ({ polygon: [[0, 0], [w, 0], [w, d], [0, d]], openings });
const base = (over: Partial<SyntheticCase> & Pick<SyntheticCase, 'id' | 'question' | 'description' | 'expected'>): SyntheticCase => ({
  widthM: 0.8, room: rect(6, 3, [door('door', 3, 1.0)]), seatIds: ['sofa'], baseItems: [], candItems: [], protectedRegions: [], protectedObjectIds: [], carriedPairs: [], ...over,
});
const sofa = (x = 4.5, z = 1.5) => item('sofa', 'kanepe', x, z, 0, 1.0, 0.6, 0.85);

/** A solid partition at x = 3 (thickness 0.2) from wall to wall with a slit of exact height `gap` starting at z = 1.0. The only route to the sofa is through it. */
function partition(gap: number): WItem[] {
  const below = item('part-a', 'panel', 3, (1.0 - 0.1) / 2, 0, 0.2, 1.1, 2.0);            // z from -0.1 (outside the room) to 1.0
  const aboveTop = 1.0 + gap, aboveLen = 3.1 - aboveTop;                                      // z from 1.0 + gap to 3.1 (outside)
  const above = item('part-b', 'panel', 3, aboveTop + aboveLen / 2, 0, 0.2, aboveLen, 2.0);
  return [below, above];
}
/** Two stacks of 45-degree squares (side 0.6) whose facing tips are exactly `gap` apart on x = 3; the stacks overlap each other and run past the walls. */
function diamonds(gap: number): WItem[] {
  const s = 0.6, d = s / Math.SQRT2, rot = Math.PI / 4, out: WItem[] = [];
  const topA = 1.0;                                    // tip of the lowest-z stack member nearest the gap, at z = 1.0
  for (let k = 0; k < 4; k++) out.push(item(`dia-a${k}`, 'panel', 3, topA - d - k * d * 0.8, rot, s, s, 2.0));
  const botB = 1.0 + gap;
  for (let k = 0; k < 4; k++) out.push(item(`dia-b${k}`, 'panel', 3, botB + d + k * d * 0.8, rot, s, s, 2.0));
  return out;
}
/** A single board from the top wall down to `gap` above the bottom wall (z from `gap` to 3.1): the pinch is board edge to WALL. */
const wallBoard = (gap: number): WItem[] => [item('board', 'panel', 3, (gap + 3.1) / 2, 0, 0.2, 3.1 - gap, 2.0)];

const W = 0.8;
export function syntheticCases(): SyntheticCase[] {
  const out: SyntheticCase[] = [];
  const corridor = (id: string, gap: number, expected: Verdict, description: string, items: WItem[] = partition(gap), w = W): void => {
    out.push(base({ id, question: 'b', description, widthM: w, baseItems: [sofa(), ...items], candItems: [sofa(), ...items], expected: { reachability: expected } }));
  };
  // ---- (b) narrow passages: exact clearance against w with eps = 1 mm
  corridor('syn-b1-exact-w', W, 'uncertain', 'Slit of exactly w = 0.800 m between two parallel panel edges: clearance == w, inside the +-eps band.');
  corridor('syn-b2-plus-2mm', W + 0.002, 'pass', 'Slit of w + 2 mm: clearance >= w + eps.');
  corridor('syn-b3-minus-2mm', W - 0.002, 'fail', 'Slit of w - 2 mm: clearance < w - eps.');
  corridor('syn-b4-plus-0.5mm', W + 0.0005, 'uncertain', 'Slit of w + 0.5 mm: inside the eps band.');
  corridor('syn-b5-touching', 0, 'fail', 'Two rectangles touching (gap 0): no passage.');
  corridor('syn-b6-wide', 1.2, 'pass', 'Slit of 1.2 m: wide open.');
  corridor('syn-b7-diamond-plus-2mm', W + 0.002, 'pass', 'Two stacks of 45-degree rotated squares, facing tips w + 2 mm apart.', diamonds(W + 0.002));
  corridor('syn-b8-diamond-minus-2mm', W - 0.002, 'fail', 'Two stacks of 45-degree rotated squares, facing tips w - 2 mm apart.', diamonds(W - 0.002));
  corridor('syn-b9-wall-plus-2mm', W + 0.002, 'pass', 'Board edge to wall gap of w + 2 mm.', wallBoard(W + 0.002));
  corridor('syn-b10-wall-minus-2mm', W - 0.002, 'fail', 'Board edge to wall gap of w - 2 mm.', wallBoard(W - 0.002));
  // ---- (a) door strip versus the single sample point
  const pillar = item('pillar', 'column', 0.7, 1.55, 0, 0.3, 0.3, 2.0);
  out.push(base({ id: 'syn-a1-sample-blocked-strip-passes', question: 'a', description: 'A pillar stands exactly on the sample point 0.7 m in from the door centre; the strip is passable beside it. Sample point: fail; strip entry: pass.',
    widthM: 0.5, baseItems: [sofa(), pillar], candItems: [sofa(), pillar], expected: { reachability: 'pass', entry: 'pass', stripAny: 'pass', sample: 'fail' } }));
  const wardrobe = item('wardrobe', 'gardirop', 0.3, 1.55, 0, 0.6, 1.2, 2.0);       // x 0..0.6, z 0.95..2.15: covers the whole door mouth
  out.push(base({ id: 'syn-a2-mouth-blocked', question: 'a', description: 'A wardrobe against the door wall covers the door mouth. Strip points beyond it exist (stripAny pass) but the door cannot be entered (entry fail); the sample point is blocked too.',
    widthM: 0.5, baseItems: [sofa(), wardrobe], candItems: [sofa(), wardrobe], expected: { reachability: 'fail', entry: 'fail', stripAny: 'pass', sample: 'fail' } }));
  const second = rect(6, 3, [door('door', 3, 1.0), door('door-2', 1, 0.5)]);
  const blocker = item('blocker', 'gardirop', 5.7, 1.0, 0, 0.6, 1.2, 2.0);            // covers door-2's mouth on the right wall (x = 6), door-2 at z 0.5..1.4
  out.push(base({ id: 'syn-a3-second-door-blocked', question: 'a', description: 'Two doors; the second door mouth is blocked by a wardrobe. Every-door reading: fail; any-door reading: pass.', widthM: 0.5, room: second,
    baseItems: [sofa(), blocker], candItems: [sofa(), blocker], expected: { reachability: 'fail', hardAnyDoor: 'pass' } }));
  out.push(base({ id: 'syn-a4-door-narrower-than-w', question: 'a', description: 'Clear width 0.95 m through a 0.90 m door: no disc of diameter w fits the opening.', widthM: 0.95, baseItems: [sofa()], candItems: [sofa()], expected: { reachability: 'fail' } }));
  out.push(base({ id: 'syn-a5-door-exactly-w', question: 'a', description: 'Clear width equal to the 0.90 m door width: clearance == w, inside the band.', widthM: 0.9, baseItems: [sofa()], candItems: [sofa()], expected: { reachability: 'uncertain' } }));
  // ---- (c) protected-region intrusion: region = 0.9 x 1.0 strip in front of the door (x 0..1, z 1.1..2.0)
  const strip: V2[] = [[0, 1.1], [1.0, 1.1], [1.0, 2.0], [0, 2.0]];
  const reg = (id: string, description: string, items: WItem[], expected: Verdict, extra: Partial<SyntheticCase> = {}): void => {
    out.push(base({ id, question: 'c', description, protectedRegions: [strip], baseItems: items, candItems: items, expected: { regions: expected }, ...extra }));
  };
  reg('syn-c1-flush-contact', 'A cabinet edge lies exactly on the region boundary (zero-area contact).', [item('cab', 'dolap', 1.3, 1.55, 0, 0.6, 0.8, 1.0)], 'pass');
  reg('syn-c2-overlap-5cm', 'A cabinet overlaps the region by 5 cm over 0.8 m (area 0.04 m2).', [item('cab', 'dolap', 1.25, 1.55, 0, 0.6, 0.8, 1.0)], 'fail');
  reg('syn-c3-overlap-0.5mm', 'A cabinet penetrates 0.5 mm: inside eps.', [item('cab', 'dolap', 1.2995, 1.55, 0, 0.6, 0.8, 1.0)], 'pass');
  reg('syn-c4-rotated-corner-poke', 'A square rotated 45 degrees pokes one corner 6 mm into the region: penetration > eps, area 3.6e-5 m2 < 1e-4 (sliver).',
    [item('cab', 'dolap', 1.0 + 0.3 * Math.SQRT2 - 0.006, 1.55, Math.PI / 4, 0.6, 0.6, 1.0)], 'uncertain');
  reg('syn-c5-rug', 'A rug (height 0.02 m, flat floor covering) covers the region: not an intrusion.', [item('rug', 'hali', 0.5, 1.55, 0, 2.2, 1.6, 0.02)], 'pass');
  reg('syn-c6-low-object', 'A 3 cm high object (above the flat-covering limit) lies in the region: an object.', [item('step', 'platform', 0.5, 1.55, 0, 0.6, 0.6, 0.03)], 'fail');
  reg('syn-c7-rotated-big-overlap', 'A square rotated 30 degrees overlaps the region clearly.', [item('cab', 'dolap', 0.9, 1.55, Math.PI / 6, 0.8, 0.8, 1.0)], 'fail');
  // ---- (d) protected, unmoved object inside a protected region
  const wd = item('wd', 'gardirop', 0.5, 1.55, 0, 0.6, 0.8, 2.0);
  reg('syn-d1-protected-unmoved-inside', 'A protected wardrobe, unmoved, already stands inside the protected region: the two requirements contradict the inventory.', [wd], 'contradictory', { question: 'd', protectedObjectIds: ['wd'] });
  reg('syn-d2-protected-unmoved-outside', 'A protected wardrobe outside the region.', [item('wd', 'gardirop', 2.5, 1.55, 0, 0.6, 0.8, 2.0)], 'pass', { question: 'd', protectedObjectIds: ['wd'] });
  reg('syn-d3-unprotected-inside', 'The same wardrobe is NOT protected: a plain intrusion.', [wd], 'fail', { question: 'd' });
  out.push(base({ id: 'syn-d4-protected-moved-inside', question: 'd', description: 'A protected wardrobe that MOVED into the region: a violation of both requirements, not a contradiction.', protectedRegions: [strip], protectedObjectIds: ['wd'],
    baseItems: [item('wd', 'gardirop', 2.5, 1.55, 0, 0.6, 0.8, 2.0)], candItems: [wd], expected: { regions: 'fail', poses: 'fail' } }));
  reg('syn-d5-protected-unmoved-sliver', 'A protected unmoved object slivers 6 mm into the region at a rotated corner: not decidable as contradiction.', [item('wd', 'gardirop', 1.0 + 0.3 * Math.SQRT2 - 0.006, 1.55, Math.PI / 4, 0.6, 0.6, 2.0)], 'uncertain', { question: 'd', protectedObjectIds: ['wd'] });
  // ---- (e) carried / support
  const rugAt = (x: number) => item('rug', 'hali', x, 1.5, 0, 2.2, 1.6, 0.02);
  const table = (x: number, extra: Partial<WItem> = {}) => item('coffee', 'sehpa', x, 1.5, 0, 1.0, 0.55, 0.4, extra);
  out.push(base({ id: 'syn-e1-rug-table-id-cooccurrence', question: 'e', description: 'A rug and a floor-standing table co-occur and the table lies inside the rug footprint; no scene link, no trusted declaration. The rug moves, the table stays: no carried relation exists.',
    baseItems: [rugAt(2), table(2)], candItems: [rugAt(3), table(2)], carriedPairs: [{ host: 'rug', child: 'coffee', trusted: false }], expected: { carried: 'not_applicable' } }));
  const tab = (x: number) => item('tab', 'masa', x, 1.5, 0, 1.2, 0.8, 0.75);
  const lamp = (x: number, extra: Partial<WItem> = {}) => item('lamp', 'lamba', x, 1.5, 0, 0.3, 0.3, 0.5, { y: 0.75, anchor: 'SURFACE', ...extra });
  out.push(base({ id: 'syn-e2-slot-link-left-behind', question: 'e', description: 'Declared scene link (parentItemId): the host moves 1 m, the child stays behind.', baseItems: [tab(2), lamp(2, { parentItemId: 'tab' })], candItems: [tab(3), lamp(2, { parentItemId: 'tab' })],
    carriedPairs: [{ host: 'tab', child: 'lamp', trusted: true }], expected: { carried: 'fail' } }));
  out.push(base({ id: 'syn-e3-supported-rigid', question: 'e', description: 'Geometric support (footprint inside the host top, base on the host top, not floor-anchored): host moves, the child travels rigidly.', baseItems: [tab(2), lamp(2.1)], candItems: [tab(3), lamp(3.1)],
    carriedPairs: [{ host: 'tab', child: 'lamp', trusted: false }], expected: { carried: 'pass' } }));
  out.push(base({ id: 'syn-e4-supported-left-behind', question: 'e', description: 'Geometric support, but the child stays when the host moves.', baseItems: [tab(2), lamp(2.1)], candItems: [tab(3), lamp(2.1)],
    carriedPairs: [{ host: 'tab', child: 'lamp', trusted: false }], expected: { carried: 'fail' } }));
  out.push(base({ id: 'syn-e5-overhanging-child', question: 'e', description: 'Child base on the host top but its footprint overhangs the host: not supported, not declared.', baseItems: [tab(2), lamp(2.55)], candItems: [tab(3), lamp(2.55)],
    carriedPairs: [{ host: 'tab', child: 'lamp', trusted: false }], expected: { carried: 'not_applicable' } }));
  out.push(base({ id: 'syn-e6-trusted-declaration-floor-table', question: 'e', description: 'The rug-table pair WITH a trusted declaration (user/server): the table must travel with the rug; it stays.', baseItems: [rugAt(2), table(2)], candItems: [rugAt(3), table(2)],
    carriedPairs: [{ host: 'rug', child: 'coffee', trusted: true }], expected: { carried: 'fail' } }));
  out.push(base({ id: 'syn-e7-rigid-error-0.5mm', question: 'e', description: 'Declared pair; the child follows with a 0.5 mm error.', baseItems: [tab(2), lamp(2.1)], candItems: [tab(3), lamp(3.1005)],
    carriedPairs: [{ host: 'tab', child: 'lamp', trusted: true }], expected: { carried: 'pass' } }));
  out.push(base({ id: 'syn-e8-rigid-error-3mm', question: 'e', description: 'Declared pair; the child follows with a 3 mm error: between eps and 5 mm.', baseItems: [tab(2), lamp(2.1)], candItems: [tab(3), lamp(3.103)],
    carriedPairs: [{ host: 'tab', child: 'lamp', trusted: true }], expected: { carried: 'uncertain' } }));
  return out;
}
