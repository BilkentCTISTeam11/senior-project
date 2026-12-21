import { describe, expect, it } from 'vitest';
import { boxesGlb, type GlbPart } from './__fixtures__/oc21-glb';
import { sameLoosely } from './agent-gates';
import { glbPartMeshes } from './agent-thickness';
import { hiddenParts, reviewDrift, reviewNamedParts, sightParts, type SightPart } from './agent-v1';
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
