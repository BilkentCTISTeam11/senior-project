import { describe, expect, it } from 'vitest';
import { emptyScene, type CapturedObject, type RoomDocument, type RoomOpening, type SceneDocument } from '@keyif/scene-schema';
import { detectedDisplayObjects } from './detectedDisplay';
import { effectiveCapturedObjects } from './capturedEdits';

/** Synthetic numeric fixtures. Room 6 x 5 m, ceiling 2.6 m; wall 0 runs along +x at z = 0 and faces +z. */
const CEILING = 2.6;
const room = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: CEILING,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...over,
} as RoomDocument);
const obj = (id: string, category: string, size: [number, number, number], at: [number, number, number], extra: Partial<CapturedObject> = {}): CapturedObject =>
  ({ id, category, source: 'DETECTOR', width: size[0], height: size[1], depth: size[2], position: { x: at[0], y: at[1], z: at[2] }, rotationY: 0, visible: true, userCorrected: false, ...extra }) as CapturedObject;
const curtain = (id: string, w: number, along: number, bottom = 0, h = 2.4) => obj(id, 'textiles.curtain', [w, h, 0.15], [along, bottom, 0.075], { anchor: 'WALL' });
const opening = (id: string, type: RoomOpening['type'], offset: number, width: number): RoomOpening => ({ id, wallIndex: 0, type, width, height: 1.2, sillHeight: 0.9, offset, swing: 'NONE' }) as RoomOpening;
const plant = (id: string, x: number, z: number, extra: Partial<CapturedObject> = {}) => obj(id, 'decor.plant', [0.5, 1, 0.5], [x, 0, z], { anchor: 'FLOOR', ...extra });
const podium = { id: 'P', x: 3, z: 0, width: 3, depth: 4, elevation: 0.35 };
const sceneOf = (capturedEdits: SceneDocument['capturedEdits'] = []): SceneDocument => ({ ...emptyScene('room'), capturedEdits });
const display = (r: RoomDocument, scene: SceneDocument = sceneOf()) => detectedDisplayObjects(r, scene, effectiveCapturedObjects(r, scene));
const byId = (objects: readonly CapturedObject[], id: string) => objects.find((o) => o.id === id);

describe('detectedDisplayObjects (S1b, display only)', () => {
  it('draws the curtain boxes of one window as ONE box: the widest at the opening centre with window + 2 x 0.15; the others are not drawn; ids stay real', () => {
    const r = room({ openings: [opening('win', 'WINDOW', 2, 1.6)], capturedObjects: [curtain('frag', 0.4, 2.3, 0.9, 0.8), curtain('panel', 0.9, 3.1)] });
    const { objects } = display(r);
    expect(objects.map((o) => o.id)).toEqual(['panel']);
    expect(byId(objects, 'panel')).toMatchObject({ width: 1.9, position: { x: 2.8, z: 0.075 }, rotationY: 0 });
    // The stored room is untouched.
    expect(r.capturedObjects.find((o) => o.id === 'panel')!.width).toBe(0.9);
    expect(r.capturedObjects).toHaveLength(2);
  });
  it('a curtain over a narrow interior door binds nothing and is drawn as it is', () => {
    const r = room({ openings: [opening('door', 'DOOR', 1, 0.9)], capturedObjects: [curtain('c', 0.8, 1.4)] });
    expect(display(r).objects).toEqual(r.capturedObjects);
  });
  it('a floor box on a raised level stands on it; a box on the room floor does not move', () => {
    const r = room({ raisedAreas: [podium as never], capturedObjects: [plant('on', 4.5, 2), plant('off', 1, 2)] });
    const { objects } = display(r);
    expect(byId(objects, 'on')!.position.y).toBe(0.35);
    expect(byId(objects, 'off')!.position.y).toBe(0);
    expect(r.capturedObjects[0]!.position.y).toBe(0);
  });
  it('a wall box past a wall end is pulled back inside; one that fits, or wider than its wall, is left', () => {
    const r = room({ capturedObjects: [obj('mirror', 'decor.mirror', [1, 1, 0.05], [5.8, 1, 0.025], { anchor: 'WALL' }), obj('ok', 'decor.mirror', [1, 1, 0.05], [3, 1, 0.025], { anchor: 'WALL' }), obj('long', 'decor.mirror', [6.4, 1, 0.05], [3, 1, 0.025], { anchor: 'WALL' })] });
    const { objects } = display(r);
    expect(byId(objects, 'mirror')!.position.x).toBeCloseTo(5.5, 9);
    expect(byId(objects, 'mirror')!.position.z).toBeCloseTo(0.025, 9);
    expect(byId(objects, 'ok')!.position.x).toBe(3);
    expect(byId(objects, 'long')!.position.x).toBe(3);
  });
  it('the second box of one item is listed as a duplicate (an outline), the kept one is not', () => {
    const chandelier = (id: string, x: number, size: number, drop: number) => obj(id, 'lighting.chandelier', [size, drop, size], [x, CEILING - drop, 2.5], { anchor: 'CEILING' });
    const { duplicates, objects } = display(room({ capturedObjects: [chandelier('big', 3, 0.8, 0.7), chandelier('small', 3.2, 0.5, 0.5)] }));
    expect([...duplicates]).toEqual(['small']);
    expect(objects.map((o) => o.id).sort()).toEqual(['big', 'small']);
  });
  it('an object the user touched in any way is returned exactly as the effective list had it, and it is not folded into a run', () => {
    const r = room({ openings: [opening('win', 'WINDOW', 2, 1.6)], raisedAreas: [podium as never], capturedObjects: [curtain('frag', 0.4, 2.3, 0.9, 0.8), curtain('panel', 0.9, 3.1), plant('moved', 4.5, 2), plant('tinted', 4.8, 3)] });
    const scene = sceneOf([{ capturedId: 'moved', move: { dx: 0.1, dz: 0, dRotationY: 0 } }, { capturedId: 'tinted', colorHex: '#aa0000' }, { capturedId: 'frag', move: { dx: 0.05, dz: 0, dRotationY: 0 } }]);
    const effective = effectiveCapturedObjects(r, scene);
    const { objects } = detectedDisplayObjects(r, scene, effective);
    for (const id of ['moved', 'tinted', 'frag']) expect(byId(objects, id), id).toEqual(byId(effective, id));
    // The moved fragment is not a run member; the untouched panel is a run of its own on the window.
    expect(byId(objects, 'panel')!.width).toBeCloseTo(1.9, 9);
  });
  it('RoomPlan, manual and corrected boxes are never touched; an invisible box stays as it is (the renderer skips it)', () => {
    const r = room({ raisedAreas: [podium as never], capturedObjects: [plant('rp', 4.5, 2, { source: 'ROOMPLAN' }), plant('man', 4.8, 2, { source: 'MANUAL' }), plant('fixed', 5, 2.5, { userCorrected: true }), plant('hid', 4.6, 3, { visible: false })] });
    const { objects } = display(r);
    expect(objects).toEqual(r.capturedObjects);
    for (const o of objects) expect(o.position.y).toBe(0);
  });
  it('is deterministic, does not mutate its inputs, and returns the effective list for a room with no detector box', () => {
    const r = room({ openings: [opening('win', 'WINDOW', 2, 1.6)], capturedObjects: [curtain('frag', 0.4, 2.3, 0.9, 0.8), curtain('panel', 0.9, 3.1)] });
    const before = JSON.stringify(r);
    expect(display(r)).toEqual(display(r));
    expect(JSON.stringify(r)).toBe(before);
    const plain = room({ capturedObjects: [plant('rp', 1, 1, { source: 'ROOMPLAN' })] });
    expect(display(plain).objects).toEqual(plain.capturedObjects);
  });
});
