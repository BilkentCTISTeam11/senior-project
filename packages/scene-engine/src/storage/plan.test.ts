/**
 * CV3-09d §4.7 — `fitToCeiling` under a flat, a stepped and a sloped ceiling, with the top box; the 4 mm gap raises no ceiling
 * issue. (`planStorage` has its own file.)
 */
import { describe, expect, it } from 'vitest';
import { emptyScene, type PlacedItem, type PlacedItemConfig, type RoomDocument } from '@keyif/scene-schema';
import { deriveRuns } from '../runs/layout';
import { rectRoom, run as runOf } from '../runs/runs.testkit';
import { validateScene } from '../validation';
import { CEILING_FIT_GAP, fitToCeiling, storageHeadroom } from './plan';
import { STORAGE_CATALOG, storageDims, storageMember } from './storageRuns.testkit';

const entry = (id: string) => STORAGE_CATALOG.get(id)!;
const configOf = (id: string, size: Partial<{ width: number; height: number; depth: number }> = {}, extra: Parameters<typeof storageMember>[5] = {}): PlacedItemConfig =>
  storageMember('m', 'r', 0, id, size, extra).config!;

describe('fitToCeiling: height, step and top box', () => {
  it('sets the height to headroom less the 4 mm gap, on the template step', () => {
    const fitted = fitToCeiling(entry('wardrobe'), configOf('wardrobe'), 2.5);
    expect(fitted).toHaveProperty('config');
    const { config } = fitted as { config: PlacedItemConfig };
    // 2.496 m on the 1 cm step from 2.0 m: 2.49 m, no top box needed (the door set stays within 2.40 m).
    expect(config.height).toBe(2.49);
    expect(config.height).toBeLessThanOrEqual(2.5 - CEILING_FIT_GAP + 1e-9);
    expect(config.options.topBox).toBe(0);
  });

  it('a door set that would exceed 2.40 m takes the smallest declared top box that brings it within, and the interior is fitted', () => {
    const { config } = fitToCeiling(entry('wardrobe'), configOf('wardrobe', { height: 2.4 }), 2.61) as { config: PlacedItemConfig };
    expect(config.height).toBe(2.6);
    expect(config.options.topBox).toBe(300);
    expect(config.interior).toBeDefined();
  });

  it('keeps the config top box when it already works, and does not change width, depth or the other options', () => {
    const base = configOf('wardrobe', { height: 2.4 }, { options: { topBox: 400, frontStyle: 'shaker' } });
    const { config } = fitToCeiling(entry('wardrobe'), base, 2.5) as { config: PlacedItemConfig };
    expect(config).toMatchObject({ width: base.width, depth: base.depth, options: { topBox: 400, frontStyle: 'shaker' }, height: 2.49 });
  });

  it('refuses a ceiling below the template range, and one the template cannot reach', () => {
    expect(fitToCeiling(entry('wardrobe'), configOf('wardrobe'), 2.0)).toEqual({ refusal: 'height-range' });
    expect(fitToCeiling(entry('wardrobe'), configOf('wardrobe'), 2.7)).toEqual({ refusal: 'height-range' });
    expect(fitToCeiling(entry('wardrobe'), configOf('wardrobe'), Number.NaN)).toEqual({ refusal: 'height-range' });
  });

  it('refuses when no declared top box works, a missing revision and a module that is not storage', () => {
    // A template with no top box option and a door set that is too tall at the fitted height.
    const noBox = { ...entry('wardrobe'), revisions: new Map([[1, { ...entry('wardrobe').revisions.get(1)!, options: {} }]]) };
    expect(fitToCeiling(noBox, configOf('wardrobe', { height: 2.4 }, {}), 2.61)).toEqual({ refusal: 'top-box' });
    expect(fitToCeiling(entry('wardrobe'), { ...configOf('wardrobe'), templateRev: 7 }, 2.5)).toEqual({ refusal: 'revision' });
    expect(fitToCeiling({ ...entry('wardrobe'), moduleType: 'BASE' }, configOf('wardrobe'), 2.5)).toEqual({ refusal: 'not-storage' });
  });

  it('a sliding module keeps panels within 2.70 m: no top box up to a 2.8 m module, the smallest declared one above', () => {
    const { config } = fitToCeiling(entry('sliding'), configOf('sliding', { height: 2.4 }), 2.81) as { config: PlacedItemConfig };
    expect(config.height).toBe(2.8);
    expect(config.options.topBox).toBe(0);
    // A taller template (3.2 m) on a 3.0 m ceiling: the panel under a 2.99 m module would be 2.85 m.
    const tall = { ...entry('sliding'), revisions: new Map([[1, { ...entry('sliding').revisions.get(1)!, params: { ...entry('sliding').revisions.get(1)!.params, height: { min: 2.0, max: 3.2, step: 0.01 } } }]]) };
    const fitted = fitToCeiling(tall, configOf('sliding', { height: 2.4 }), 3.0) as { config: PlacedItemConfig };
    expect(fitted.config.height).toBe(2.99);
    expect(fitted.config.options.topBox).toBe(300);
  });

  it('a filler takes the height only', () => {
    const { config } = fitToCeiling(entry('filler'), configOf('filler'), 2.5) as { config: PlacedItemConfig };
    expect(config.height).toBe(2.49);
    expect(config.interior).toBeUndefined();
  });
});

describe('storageHeadroom and validation: flat, stepped and sloped ceilings', () => {
  const dropped = (extra: Partial<NonNullable<RoomDocument['ceilingAreas']>[number]> = {}): RoomDocument =>
    rectRoom(4.4, 3, { ceilingHeight: 2.7, ceilingAreas: [{ id: 'c', x: 0.5, z: 0, width: 1.0, depth: 1.0, elevation: 0.25, ...extra }] });
  const pose = { position: { x: 0.6, y: 0, z: 0.3 }, rotationY: 0 };

  const fitScene = (room: RoomDocument, x: number) => {
    const probe = storageMember('m', 'r', x, 'wardrobe', { width: 1.2, height: 2.4 });
    const centre = { position: { x: x + 0.6, y: 0, z: 0.3 }, rotationY: 0 };
    const headroom = storageHeadroom(room, centre, { width: 1.2, depth: 0.6 });
    const fitted = fitToCeiling(entry('wardrobe'), probe.config!, headroom);
    expect('config' in fitted).toBe(true);
    const item: PlacedItem = { ...probe, config: (fitted as { config: PlacedItemConfig }).config };
    return { headroom, scene: { ...emptyScene('room'), items: [item], kitchenRuns: [runOf('r', 'w0')] } };
  };
  const ceilingIssues = (room: RoomDocument, scene: ReturnType<typeof fitScene>['scene']) =>
    validateScene(room, scene, storageDims, { skipWalkway: true, templates: STORAGE_CATALOG }).issues.filter((i) => /CEILING|VERTICAL|TOO_TALL/.test(i.code));

  it('flat 2.70 m: the footprint minimum is the ceiling; a module fitted to it raises no ceiling issue', () => {
    const room = rectRoom(4.4, 3, { ceilingHeight: 2.6 });
    const { headroom, scene } = fitScene(room, 0);
    expect(headroom).toBeCloseTo(2.6, 6);
    expect(scene.items[0]!.config!.height).toBe(2.59);
    expect(ceilingIssues(room, scene)).toEqual([]);
  });

  it('stepped: a dropped area over part of the footprint lowers the headroom to the lowest point', () => {
    const room = dropped();
    const { headroom, scene } = fitScene(room, 0);
    expect(headroom).toBeCloseTo(2.45, 6);
    expect(scene.items[0]!.config!.height).toBe(2.44);
    expect(ceilingIssues(room, scene)).toEqual([]);
    // Away from the soffit the full ceiling is there.
    expect(storageHeadroom(room, { position: { x: 2.6, y: 0, z: 0.3 }, rotationY: 0 }, { width: 1.2, depth: 0.6 })).toBeCloseTo(2.7, 6);
    expect(storageHeadroom(room, pose, { width: 1.2, depth: 0.6 })).toBeCloseTo(2.45, 6);
  });

  it('sloped (a chamfered soffit edge): the footprint minimum still decides, and the fitted module raises no ceiling issue', () => {
    const room = dropped({ transition: { kind: 'CHAMFER', run: 0.4 } });
    const { headroom, scene } = fitScene(room, 0.3);
    expect(headroom).toBeGreaterThan(2.45 - 1e-9);
    expect(headroom).toBeLessThan(2.7);
    expect(ceilingIssues(room, scene)).toEqual([]);
  });

  it('a module one millimetre over the fitted height does raise the ceiling issue (the gap is the margin, not slack)', () => {
    const room = rectRoom(4.4, 3, { ceilingHeight: 2.6 });
    const { scene } = fitScene(room, 0);
    const over = { ...scene, items: [{ ...scene.items[0]!, config: { ...scene.items[0]!.config!, height: 2.61 } }] };
    expect(ceilingIssues(room, over).length).toBeGreaterThan(0);
  });

  it('a raised floor is subtracted: the module stands on the local floor', () => {
    const room = rectRoom(4.4, 3, { ceilingHeight: 2.7, raisedAreas: [{ id: 'ra', x: 0, z: 0, width: 4.4, depth: 3, elevation: 0.1 }] });
    const derived = deriveRuns(room, { ...emptyScene('room'), items: [storageMember('m', 'r', 0, 'wardrobe')], kitchenRuns: [runOf('r', 'w0')] }, storageDims, STORAGE_CATALOG).scene.items[0]!;
    expect(storageHeadroom(room, derived, { width: 1.2, depth: 0.6 })).toBeCloseTo(2.6, 6);
  });
});
