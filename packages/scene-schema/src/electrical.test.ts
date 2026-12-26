import { describe, expect, it } from 'vitest';
import {
  ELECTRICAL_LIMITS, ElectricalSchema, SCENE_CAPABILITIES, SCENE_CAPABILITY_FLAGS, SceneDocumentSchema, emptyScene, isEmptyElectrical, requiredSceneCapabilities,
  type Electrical,
} from './index';

const point = { id: 'p1', kind: 'SOCKET', on: { wallId: 'w0' }, along: 1.205, height: 0.4 };
const full: Electrical = {
  points: [
    { ...point, existing: true },
    { id: 'p2', kind: 'SWITCH', on: { structureId: 'dz:wall-1', side: 'B' }, along: 0.35, height: 1.1 },
  ],
  controls: [{ id: 'c1', switches: ['p2'], outside: true, lights: ['item:a', 'dz:line-1', 'cap:3', 'pt:p9'] }],
  notLights: ['item:shelf'],
};
const parse = (electrical: unknown) => SceneDocumentSchema.safeParse({ ...emptyScene('room'), electrical });
const withPoint = (patch: object) => ({ points: [{ ...point, ...patch }], controls: [] });
const withControl = (patch: object) => ({ points: [], controls: [{ id: 'c1', switches: [], lights: [], ...patch }] });

describe('PRO-V2-12 electrical points of a design', () => {
  it('a scene without the field is the same document as before', () => {
    const scene = emptyScene('room');
    expect(scene).not.toHaveProperty('electrical');
    expect(JSON.stringify(SceneDocumentSchema.parse(JSON.parse(JSON.stringify(scene))))).toBe(JSON.stringify(scene));
    expect(requiredSceneCapabilities(scene)).toEqual([]);
  });

  it('comes back exactly as it was, to the millimetre', () => {
    const parsed = parse(full);
    expect(parsed.data?.electrical).toEqual(full);
    expect(parsed.data?.electrical?.points[0]?.along).toBe(1.205);
  });

  it('checks the shape: ids, kind, wall, numbers in their range', () => {
    for (const patch of [
      { id: '' }, { id: 'x'.repeat(17) }, { kind: '' }, { kind: 'K'.repeat(33) }, { on: { wallId: '' } }, { on: { wallId: 'x'.repeat(65) } }, { on: { structureId: 's', side: 'C' } }, { on: {} },
      { on: { wallId: 'w0', side: 'A' } }, { along: -0.001 }, { along: 1000.1 }, { along: Number.NaN }, { along: Infinity }, { along: '1' }, { height: -0.001 }, { height: 20.1 }, { height: null }, { existing: false },
    ]) expect(parse(withPoint(patch)).success, JSON.stringify(patch)).toBe(false);
    for (const patch of [{ id: 'x'.repeat(16) }, { kind: 'K'.repeat(32) }, { on: { wallId: 'x'.repeat(64) } }, { along: 0, height: 0 }, { along: 1000, height: 20 }])
      expect(parse(withPoint(patch)).success, JSON.stringify(patch)).toBe(true);
    for (const patch of [{ id: 'x'.repeat(17) }, { switches: ['x'.repeat(17)] }, { switches: [''] }, { lights: [''] }, { lights: ['x'.repeat(73)] }, { outside: false }, { lights: undefined }])
      expect(parse(withControl(patch)).success, JSON.stringify(patch)).toBe(false);
    expect(parse({ ...full, notLights: ['x'.repeat(73)] }).success).toBe(false);
    expect(parse({ points: [] }).success).toBe(false);
  });

  it('refuses NUL and half a surrogate pair in every text, and takes a whole one', () => {
    for (const bad of ['a\0', 'a\ud83d', '\ude00a', '\ude00\ud83d']) {
      for (const patch of [{ id: bad }, { kind: bad }, { on: { wallId: bad } }, { on: { structureId: bad, side: 'A' } }]) expect(parse(withPoint(patch)).success, JSON.stringify(patch)).toBe(false);
      for (const patch of [{ id: bad }, { switches: [bad] }, { lights: [bad] }]) expect(parse(withControl(patch)).success, JSON.stringify(patch)).toBe(false);
      expect(parse({ ...full, notLights: [bad] }).success).toBe(false);
    }
    expect(parse(withPoint({ on: { wallId: 'oda \ud83d\ude00' } })).success).toBe(true);
  });

  it('keeps a kind and a reference it does not know, links that lead nowhere and an empty group', () => {
    const odd: Electrical = { points: [{ ...point, kind: 'FLOOR_BOX_2031' }], controls: [{ id: 'c1', switches: ['gone'], lights: ['later:7', 'item:gone'] }, { id: 'c2', switches: [], lights: [] }] };
    expect(parse(odd).data?.electrical).toEqual(odd);
  });

  it('a stored design over a limit stays readable: numbers of entries are no limits of the schema', () => {
    const many = { points: Array.from({ length: ELECTRICAL_LIMITS.points + 1 }, (_, i) => ({ ...point, id: `p${i % 3}` })), controls: [] };
    expect(ElectricalSchema.safeParse(many).success).toBe(true);
  });

  it('needs electrical-points-v1 as soon as one of the lists has an entry, and nothing when all are empty', () => {
    const scene = emptyScene('room');
    const empty: Electrical = { points: [], controls: [], notLights: [] };
    expect(SCENE_CAPABILITIES.at(-1)).toBe('electrical-points-v1');
    expect(SCENE_CAPABILITY_FLAGS['electrical-points-v1']).toBe('ELECTRICAL_PLAN_ENABLED');
    expect(requiredSceneCapabilities({ ...scene, electrical: empty })).toEqual([]);
    expect(isEmptyElectrical(empty)).toBe(true);
    for (const part of [{ points: full.points }, { controls: full.controls }, { notLights: full.notLights }]) {
      expect(requiredSceneCapabilities({ ...scene, electrical: { ...empty, ...part } })).toEqual(['electrical-points-v1']);
      expect(isEmptyElectrical({ ...empty, ...part })).toBe(false);
    }
  });
});
