import { describe, expect, it } from 'vitest';
import { boxesGlb, type GlbPart } from './__fixtures__/oc21-glb';
import { emptyGates, gateStateOf, sameLoosely } from './agent-gates';
import { SC5A_TEXT } from './agent-prompts';
import { glbPartMeshes } from './agent-thickness';
import { twinRead } from './agent-twins';
import { hiddenParts, reviewDrift, reviewNamedParts, sightParts, v1Check, type SightPart } from './agent-v1';
import { glbTransparentParts, partVisibility } from './agent-visibility';

const part = (name: string, min: [number, number, number], max: [number, number, number], material = 'white'): GlbPart => ({ name, material, boxes: [{ min, max }] });
const BODY = part('body', [-294, -278, 0], [294, 308, 822]);
/** A closed hollow case (six walls 10 mm thick round a cavity): a lamp's shade, a cabinet with its doors shut. */
const CASE: GlbPart = { name: 'case', material: 'white', boxes: [
  { min: [-300, -300, 0], max: [300, -290, 600] }, { min: [-300, 290, 0], max: [300, 300, 600] }, { min: [-300, -290, 0], max: [-290, 290, 600] },
  { min: [290, -290, 0], max: [300, 290, 600] }, { min: [-290, -290, 0], max: [290, 290, 10] }, { min: [-290, -290, 590], max: [290, 290, 600] },
] };
const v1Of = (parts: readonly GlbPart[], seen: ReadonlyMap<string, number> = new Map()) => {
  const glb = boxesGlb(parts);
  const meshes = glbPartMeshes(glb)!;
  const reading = partVisibility(meshes, glbTransparentParts(glb))!;
  return { ...hiddenParts(reading, meshes, seen), sight: sightParts(reading, meshes) };
};

describe('OC-30 step 4 (sc-5a): V1 hidden parts', () => {
  it('a face feature a hair behind the face it belongs on gives a line (under the body)', () => {
    const { lines, others } = v1Of([BODY, part('display', [110, -277.5, 663], [280, -274.5, 753], 'black')]);
    expect(lines).toEqual([{ part: 'display', why: 'under', over: 'body', depthMm: 0.5, view: 'front' }]);
    expect(others).toEqual([]);
  });

  it('a part legitimately inside (a drawer box behind a thin front, a core deep inside) is only counted', () => {
    const front = part('drawer_front', [-260, -300, 100], [260, -296, 300]);
    const box = part('drawer_box', [-240, -295, 110], [240, 200, 290]);
    const carcass: GlbPart = { name: 'carcass', material: 'white', boxes: [{ min: [-294, -296, 0], max: [-260, 308, 822] }, { min: [260, -296, 0], max: [294, 308, 822] }, { min: [-294, 290, 0], max: [294, 308, 822] }, { min: [-294, -296, 0], max: [294, 308, 100] }, { min: [-294, -296, 300], max: [294, 308, 822] }] };
    const { lines, others } = v1Of([carcass, front, box]);
    expect(lines).toEqual([]);
    expect(others).toEqual(['drawer_box']);
    // A hub in a closed hollow case (not inside its solid).
    expect(v1Of([CASE, part('hub', [-100, -100, 200], [100, 100, 400])]).others).toEqual(['hub']);
  });

  it('a part buried deep inside another\'s solid gives a line at any depth (architect review)', () => {
    expect(v1Of([BODY, part('display', [110, -268, 663], [280, -265, 753], 'black')]).lines).toEqual([{ part: 'display', why: 'inside', over: 'body' }]);
  });

  it('a part an earlier build showed and this one hides gives a line, unless what hides it is new (doors added in front)', () => {
    const shelf = part('shelf', [-200, -200, 280], [200, 200, 300]);
    expect(v1Of([CASE, shelf], new Map([['shelf', 2], ['case', 2]])).lines).toEqual([{ part: 'shelf', why: 'became', lastSeen: 2 }]);
    expect(v1Of([CASE, shelf], new Map([['shelf', 2]]))).toMatchObject({ lines: [], others: ['shelf'] });
  });

  it('records each part\'s box and whether it was seen', () => {
    const { sight } = v1Of([BODY, part('display', [110, -277.5, 663], [280, -274.5, 753], 'black')]);
    expect(sight).toEqual([
      { name: 'body', min: [-294, -278, 0], max: [294, 308, 822], seen: true, hidden: false },
      { name: 'display', min: [110, -277.5, 663], max: [280, -274.5, 753], seen: false, hidden: true },
    ]);
  });
});

describe('OC-30 step 4 (sc-5a): V1 on a build (v1Check)', () => {
  const cores = Array.from({ length: 9 }, (_v, k) => part(`core_${k}`, [-200, -100, 100 + 60 * k], [200, 100, 130 + 60 * k]));
  const check = (parts: readonly GlbPart[], reviewed: Parameters<typeof v1Check>[1]['reviewed'], twins: Parameters<typeof v1Check>[3] = twinRead, budgetMs?: number) => {
    const glb = boxesGlb(parts);
    return v1Check(3, { meshes: glbPartMeshes(glb), transparent: new Set(), seenBefore: new Map([['old', 1], ['body', 1]]), reviewed, same: sameLoosely, text: SC5A_TEXT }, partVisibility, twins, budgetMs);
  };
  const reviewed = { build: 2, named: [] as string[], parts: [{ name: 'trim', min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number], seen: true }] };

  it('at the 8-line cap the drift line keeps its slot, and what is left out is counted (code review)', () => {
    const result = check([BODY, ...cores], reviewed);
    expect(result.lines).toHaveLength(8);
    expect(result.lines.at(-1)).toBe(SC5A_TEXT.drift(2, { removed: 'trim', hidden: '' }));
    expect(result).toMatchObject({ dropped: 2, driftLined: true });
    // Said once: not again for the same reviewed build.
    expect(check([BODY], { ...reviewed, lined: true })).toMatchObject({ lines: [], entry: { drift: { build: 2, removed: 1 } } });
  });

  it('a part seen again is the newest of `seen`; a name a stored sight cannot hold is left out alone', () => {
    const result = check([BODY, part('\u00e7ekmece', [-100, -300, 100], [100, -278, 200])], null);
    expect([...result.seen.entries()]).toEqual([['old', 1], ['body', 3]]);
    expect(result.sight!.map((entry) => entry.name)).toEqual(['body']);
  });

  it('a file that does not read, or a reading past its bound, is unread: no line, no sight', () => {
    expect(v1Check(3, { meshes: null, transparent: new Set(), seenBefore: new Map(), reviewed: null, same: sameLoosely, text: SC5A_TEXT }, partVisibility, twinRead)).toMatchObject({ lines: [], sight: null, entry: { unread: true } });
    expect(partVisibility(glbPartMeshes(boxesGlb([BODY]))!, new Set(), 5, 256, -1)).toBeNull();
  });
});

describe('OC-30 step 4 (sc-5a): the V1 state in the stored gates', () => {
  const sight = { build: 2, parts: [{ name: 'body', min: [0, 0, 0], max: [1, 1, 1], seen: true, hidden: false }] };
  it('reads back what was stored; an older round has none of it', () => {
    const stored = { ...emptyGates(), seen: [{ part: 'body', build: 2 }], lastSight: sight, reviewed: { ...sight, named: ['body'], lined: true }, v1UnreadSaid: true };
    expect(gateStateOf(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    expect(gateStateOf(JSON.parse(JSON.stringify(emptyGates())))).toEqual(emptyGates());
  });
  it('leaves out only what does not read', () => {
    const state = gateStateOf({ seen: [{ part: 'body', build: 2 }, { part: 3, build: 1 }, null], lastSight: { build: 2, parts: [...sight.parts, { name: 'x', min: [null, 0, 0], max: [1, 1, 1], seen: true }] }, reviewed: { build: 'two', parts: [] }, v1UnreadSaid: 'yes' });
    expect(state.seen).toEqual([{ part: 'body', build: 2 }]);
    expect(state.lastSight).toEqual(sight);
    expect(state).not.toHaveProperty('reviewed');
    expect(state).not.toHaveProperty('v1UnreadSaid');
  });
});

describe('OC-30 step 4 (sc-5a): V1 drift since the review', () => {
  const sp = (name: string, min: [number, number, number], max: [number, number, number], seen = true): SightPart => ({ name, min, max, seen });
  const reviewed = { build: 2, parts: [sp('body', [-294, -278, 0], [294, 308, 822]), sp('display', [110, -279, 663], [280, -276, 753]), sp('knob', [-24, -296, 682], [44, -276, 750]), sp('rib', [0, 0, 0], [10, 10, 10])] };

  it('lists parts removed, hidden since, and moved more than 5 mm without being named by the review', () => {
    const now = [sp('body', [-294, -268, 0], [294, 308, 822]), { ...sp('display', [110, -267.5, 663], [280, -264.5, 781], false), hidden: true }, sp('knob', [-94, -286, 682], [-26, -266, 750]), sp('relief', [0, 0, 0], [1, 1, 1])];
    expect(reviewDrift(reviewed, now, ['display', 'knob'], sameLoosely)).toEqual({
      build: 2, removed: ['rib'], added: ['relief'], hidden: ['display'], moved: [{ part: 'body', mm: 10, side: 'y min', from: -278, to: -268 }],
    });
  });

  it('nothing changed: null; a move of 5 mm or less is not a change', () => {
    expect(reviewDrift(reviewed, reviewed.parts.map((part) => ({ ...part, min: [part.min[0] + 5, part.min[1], part.min[2]] as [number, number, number] })), [], sameLoosely)).toBeNull();
  });

  it('reads the parts a review names (differences, parts not ok, missing and invented)', () => {
    const answer = 'Independent review #1:\n{"differences":[{"part":"display","fix":"x"},{"part":"knob"}],"missing":["handle"],"invented":[{"part":"plate"}],"parts":[{"part":"body","verdict":"ok"},{"part":"door","verdict":"differs"}]}';
    expect(reviewNamedParts(answer)).toEqual(['display', 'knob', 'handle', 'plate', 'door']);
    expect(reviewNamedParts('no json')).toBeNull();
  });
});
