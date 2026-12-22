import { describe, expect, it } from 'vitest';
import { buildMaps, mapAt } from './agent-maps';
import { buildReadings, compareAnswers, contradictedTopics, grooves, ledge } from './agent-readings';
import type { PartMesh } from './agent-thickness';
import type { ReviewAnswer, ReviewQuestionId } from './review-questions';

type P = [number, number, number];
/** A box whose top is moved by `lean` (x, y): eight corners, twelve triangles. */
function block(name: string, min: P, max: P, lean: [number, number] = [0, 0]): PartMesh {
  const c = (i: 0 | 1, j: 0 | 1, k: 0 | 1): P => [(i ? max : min)[0] + k * lean[0], (j ? max : min)[1] + k * lean[1], (k ? max : min)[2]];
  const quads: [P, P, P, P][] = [
    [c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0)], [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)], [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(1, 1, 0), c(1, 1, 1), c(0, 1, 1)], [c(0, 0, 0), c(0, 1, 0), c(0, 1, 1), c(0, 0, 1)], [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  const tri = quads.flatMap(([p, q, r, s]) => [...p, ...q, ...r, ...p, ...r, ...s]);
  const lo: P = [Infinity, Infinity, Infinity], hi: P = [-Infinity, -Infinity, -Infinity];
  tri.forEach((value, i) => { lo[i % 3] = Math.min(lo[i % 3]!, value); hi[i % 3] = Math.max(hi[i % 3]!, value); });
  return { name, tri: Float64Array.from(tri), min: lo, max: hi };
}
const legs = (x: number, y: number, h: number): PartMesh[] => [-1, 1].flatMap((i) => [-1, 1].map((j) => block(`leg_${i}_${j}`, [i * x - 20, j * y - 20, 0], [i * x + 20, j * y + 20, h])));
/** An armchair: base, seat, arms to the base's bottom, a back leaning about 11 degrees. */
const ARMCHAIR = [...legs(330, 330, 150), block('base', [-280, -390, 150], [280, 300, 300]), block('seat_cushion', [-280, -400, 300], [280, 250, 440]),
  block('arm_left', [-400, -400, 150], [-280, 300, 620]), block('arm_right', [280, -400, 150], [400, 300, 620]), block('backrest', [-280, 200, 300], [280, 320, 900], [0, 117])];
const BED = [...legs(700, 900, 100), block('foot_rail', [-800, -1050, 100], [800, -1000, 400]), block('side_rail_left', [-850, -1050, 100], [-800, 1000, 400]), block('side_rail_right', [800, -1050, 100], [850, 1000, 400]),
  block('mattress', [-790, -990, 250], [790, 995, 550]), block('headboard', [-850, 1000, 100], [850, 1080, 1100])];
const CABINET = [...legs(550, 160, 150), block('carcass', [-590, -180, 150], [590, 200, 770]), block('door_left', [-590, -200, 155], [-2, -181, 765]), block('door_right', [2, -200, 155], [590, -181, 765]),
  block('door_left_panel', [-540, -203, 200], [-50, -200, 720]), block('knob_left', [-40, -215, 450], [-15, -200, 475]), block('knob_right', [15, -215, 450], [40, -200, 475]), block('top', [-620, -210, 770], [620, 210, 800])];

const answersOf = (given: Partial<Record<ReviewQuestionId, ReviewAnswer['a']>>): ReviewAnswer[] => Object.entries(given).map(([q, a]) => ({ q: q as ReviewQuestionId, a: a!, p: [0] }));
const verdicts = (build: readonly PartMesh[], given: Partial<Record<ReviewQuestionId, ReviewAnswer['a']>>): Record<string, string> =>
  Object.fromEntries(compareAnswers(answersOf(given), buildReadings(build)!).map((each) => [each.q, each.verdict]));
const all = (given: object, verdict: string): Record<string, string> => Object.fromEntries(Object.keys(given).map((q) => [q, verdict]));

const CHAIR_TRUE = {
  back_lean: 'clear', side_lean: 'upright', leg_lean: 'vertical', front_plan: 'straight', back_plan: 'straight', back_profile: 'straight', body_profile: 'constant', front_pieces: 'one', side_pieces: 'one',
  back_columns: 1, back_tiers: 1, seat_columns: 1, sides_same: 'same', side_thickness: 15, side_reach: 'unbroken', seat_to_sides: 'touching', seat_front: 'flush', back_surface: 'continuous', seat_crown: 'flat',
  leg_count: 4, seat_height: 49, side_height: 69, under_gap: 17,
} as const;

describe('OC-30 step 5 (sc-5b): the maps', () => {
  it('sees the nearest surface and its part from each side; past its time bound, null', () => {
    const map = buildMaps(CABINET)!;
    expect(mapAt(map.front, -300, 400)).toEqual({ at: -203, id: CABINET.findIndex((mesh) => mesh.name === 'door_left_panel') });
    expect(mapAt(map.top, 0, 0).at).toBeCloseTo(800, 3);
    expect(mapAt(map.bottom, 0, 0).at).toBeCloseTo(150, 3);
    expect(buildMaps(CABINET, -1)).toBeNull();
    expect(buildReadings([])).toBeNull();
  });
});

describe('OC-30 step 5 (sc-5b): the readings agree with true answers on correct builds', () => {
  it('an armchair', () => { expect(verdicts(ARMCHAIR, CHAIR_TRUE)).toEqual(all(CHAIR_TRUE, 'agree')); });
  it('a bed', () => {
    const truth = { back_lean: 'upright', front_pieces: 'one', side_pieces: 'one', back_columns: 1, back_tiers: 1, sides_same: 'same', seat_to_sides: 'touching', leg_count: 4, seat_height: 50, side_height: 36, under_gap: 9, plan_shape: 'rectangle', body_profile: 'constant' } as const;
    expect(verdicts(BED, truth)).toEqual(all(truth, 'agree'));
  });
  it('a cabinet: a door\'s panel is not a door, its fronts are not read as pieces', () => {
    const truth = { front_leaves: 2, handle_count: 2, top_overhang: 'overhangs', plan_shape: 'rectangle', under_gap: 19, leg_count: 4, front_plan: 'straight', side_pieces: 'one', side_surface: 'plain', front_surface: 'framed' } as const;
    expect(verdicts(CABINET, truth)).toEqual(all(truth, 'agree'));
    expect(verdicts(CABINET, { front_pieces: 'one', back_lean: 'clear', seat_height: 40 })).toEqual({ front_pieces: 'unread', back_lean: 'unread', seat_height: 'unread' });
  });
});

describe('OC-30 step 5 (sc-5b): the comparison names what a build got wrong', () => {
  const chair = (change: Record<string, PartMesh | PartMesh[]>): PartMesh[] => ARMCHAIR.flatMap((mesh) => change[mesh.name] ?? [mesh]);
  it('an upright back, a leaning side, a thick side', () => {
    expect(verdicts(chair({ backrest: block('backrest', [-280, 200, 300], [280, 320, 900]) }), { back_lean: 'clear' })).toEqual({ back_lean: 'contradict' });
    const flared = chair({ arm_left: block('arm_left', [-400, -400, 150], [-280, 300, 620], [-80, 0]), arm_right: block('arm_right', [280, -400, 150], [400, 300, 620], [80, 0]) });
    expect(verdicts(flared, { side_lean: 'upright' })).toEqual({ side_lean: 'contradict' });
    expect(verdicts(flared, { side_lean: 'outward' })).toEqual({ side_lean: 'agree' });
    expect(verdicts(ARMCHAIR, { side_lean: 'outward', side_thickness: 7 })).toEqual({ side_lean: 'contradict', side_thickness: 'contradict' });
  });
  it('sides that differ, a side that stops above the bottom, a slot beside the seat', () => {
    expect(verdicts(chair({ arm_right: block('arm_right', [280, -400, 150], [340, 300, 620]) }), { sides_same: 'same' })).toEqual({ sides_same: 'contradict' });
    const short = chair({ arm_left: [block('arm_left', [-400, -400, 320], [-280, 300, 620]), block('skirt_l', [-340, -390, 150], [-280, 300, 320])], arm_right: [block('arm_right', [280, -400, 320], [400, 300, 620]), block('skirt_r', [280, -390, 150], [340, 300, 320])] });
    expect(verdicts(short, { side_reach: 'unbroken' })).toEqual({ side_reach: 'contradict' });
    expect(verdicts(short, { side_reach: 'stepped' })).toEqual({ side_reach: 'agree' });
    expect(verdicts(chair({ seat_cushion: block('seat_cushion', [-268, -400, 300], [268, 250, 440]) }), { seat_to_sides: 'touching', seat_front: 'flush' })).toEqual({ seat_to_sides: 'contradict', seat_front: 'agree' });
    expect(verdicts(chair({ seat_cushion: block('seat_cushion', [-280, -300, 300], [280, 250, 440]) }), { seat_front: 'flush' })).toEqual({ seat_front: 'contradict' });
  });
  it('a body split in two, a back split in two, a stepped back', () => {
    const split = BED.flatMap((mesh) => (mesh.name === 'foot_rail' ? [block('foot_rail_1', [-800, -1050, 100], [-10, -1000, 400]), block('foot_rail_2', [10, -1050, 100], [800, -1000, 400])] : [mesh]));
    expect(verdicts(split, { front_pieces: 'one' })).toEqual({ front_pieces: 'contradict' });
    expect(verdicts(split, { front_pieces: 'separate' })).toEqual({ front_pieces: 'agree' });
    expect(verdicts(BED, { front_pieces: 'separate' })).toEqual({ front_pieces: 'contradict' });
    const halves = chair({ backrest: [block('back_1', [-280, 260, 300], [-6, 380, 900]), block('back_2', [6, 260, 300], [280, 380, 900])] });
    expect(verdicts(halves, { back_columns: 1, back_tiers: 1 })).toEqual({ back_columns: 'contradict', back_tiers: 'agree' });
    const stepped = chair({ backrest: [block('back_low', [-280, 260, 300], [280, 380, 660]), block('back_top', [-280, 200, 660], [280, 380, 900])] });
    expect(verdicts(stepped, { back_surface: 'continuous', back_lean: 'upright' })).toEqual({ back_surface: 'contradict', back_lean: 'agree' });
    expect(verdicts(ARMCHAIR, { back_surface: 'stepped' })).toEqual({ back_surface: 'contradict' });
  });
  it('a feature buried in the body is not shown', () => {
    const buried = [...CABINET, block('display', [100, -190, 600], [300, -186, 700])];
    expect(verdicts(buried, { face_features: ['display'] })).toEqual({ face_features: 'contradict' });
    expect(buildReadings(buried)!.readings.face_features!.text).toContain('hidden inside other parts: display');
    expect(verdicts([...CABINET, block('display', [100, -212, 600], [300, -199, 700])], { face_features: ['display'] })).toEqual({ face_features: 'agree' });
  });
  it('"cannot tell" and "none" never contradict, but none against counted parts does; a missing back is said once', () => {
    expect(verdicts(ARMCHAIR, { back_lean: 'cannot_tell', side_lean: 'none', leg_count: 'none' })).toEqual({ back_lean: 'cannot_tell', side_lean: 'none', leg_count: 'none' });
    expect(verdicts(CABINET, { front_leaves: 'none' })).toEqual({ front_leaves: 'contradict' });
    const stool = ARMCHAIR.filter((mesh) => !/arm|back/.test(mesh.name));
    const compared = compareAnswers(answersOf({ back_lean: 'clear', back_plan: 'gentle', side_lean: 'upright', side_reach: 'open' }), buildReadings(stool)!);
    expect(compared.map((each) => each.verdict)).toEqual(['contradict', 'unread', 'contradict', 'unread']);
    expect(contradictedTopics(compared)).toBe(2);
  });
});

describe('OC-30 step 5 (sc-5b): the slit census and the ledge', () => {
  const line = (depth: number[], step = 2) => ({ pos: depth.map((_d, i) => i * step), depth, id: depth.map(() => 0) });
  const flat = (n: number, d: number): number[] => new Array<number>(n).fill(d);
  it('counts grooves and open gaps once, not steps, slopes or wide recesses', () => {
    expect(grooves(line([...flat(50, 0), ...flat(5, 10), ...flat(50, 0)]))).toBe(1);
    expect(grooves(line([...flat(50, 0), 10, 10, NaN, NaN, 10, ...flat(50, 0)]))).toBe(1);
    expect(grooves(line([...flat(50, 0), ...flat(60, NaN), ...flat(50, 0)]))).toBe(1);
    expect(grooves(line([...flat(50, 0), ...flat(50, 20)]))).toBe(0);
    expect(grooves(line(Array.from({ length: 100 }, (_v, i) => i)))).toBe(0);
    expect(grooves(line([...flat(50, 0), ...flat(5, 2), ...flat(50, 0)]))).toBe(0);
  });
  it('reads a lasting jump, not a slope', () => {
    expect(ledge(line([...flat(60, 0), ...flat(60, 30)]))).toBeCloseTo(30, 5);
    expect(ledge(line(Array.from({ length: 120 }, (_v, i) => i * 0.4)))).toBeLessThan(1);
  });
});
