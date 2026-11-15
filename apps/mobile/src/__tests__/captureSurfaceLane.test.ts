import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { catalogCategoryForCaptureKey } from '@keyif/scene-schema';
import { DETECTOR_CLASSES, detectorClassCategory, DETECTOR_LABEL_ONLY_KEYS, DETECTOR_SURFACE_LANE_CLASSES, DETECTOR_SURFACE_ROW_LIMIT } from '../capture/detectorClasses';
import { normalizeCapture } from '../capture/normalizeCapture';
import { cropFiles, genFiles } from '../capture/objectCropUpload';
import { readSurfaceCrop } from '../capture/objectCrops';
import { sampleScanV2 } from '../capture/sample';
import {
  applyOpeningCorrection, clearSurfacePick, discardCapture, dismissSurfaceRow, removeObject, removeOpening, reviewCapture, setSurfacePick, splitOpening, useCaptureStore,
} from '../capture/store';
import { normalizeSurfaceSuggestions, objectPhotosGranted, surfaceItemPlaces, surfaceMarkers, surfacePickList, surfaceRowSlug, SURFACE_PICK_MAX, type SurfaceObject } from '../capture/surfaceLane';
import { startCapture } from '../capture/capture';
import { setDetectorReadiness } from '../capture/detectorState';
import { queryClient } from '../api/queryClient';
import type { CaptureMark, CaptureResultV2 } from '../capture/types';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../api/client', () => ({ client: { PUT: jest.fn() } }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ principal: { id: 'owner' } }), subscribe: jest.fn() } }));
jest.mock('../capture/markDefaults', () => ({ ...jest.requireActual('../capture/markDefaults'), markKeysJSON: () => '[]' }));

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, extra: object = {}) => ({ id: ID(n), score: 0.83, observations: 7, size: [0.42, 0.4], ...extra });
const row = (cls: string, items: object[] | null, extra: object = {}) => ({
  cls, key: DETECTOR_CLASSES[cls], count: items?.length ?? 0, approx: items === null, score: 0.83, items: items ?? [], ...extra,
});
const withRows = (rows: unknown[], marks: CaptureMark[] = []): CaptureResultV2 => ({ ...sampleScanV2(), marks, surfaceSuggestions: rows });
const here = resolve(__dirname, '../../');

afterEach(discardCapture);

describe('normalizeSurfaceSuggestions', () => {
  it('keeps a valid exact row, a count-only row and the class order', () => {
    const rows = normalizeSurfaceSuggestions([row('cushion', [item(1), item(2)]), row('table_lamp', null, { count: 3 })]);
    expect(rows.map((r) => [r.cls, r.key, r.count, r.approx, r.items.length])).toEqual([['cushion', 'textiles.cushion', 2, false, 2], ['table_lamp', 'lighting.table_lamp', 3, true, 0]]);
    expect(rows[0]!.items[0]).toEqual({ id: ID(1), score: 0.83, observations: 7, size: [0.42, 0.4] });
  });
  it('drops classes outside the allowlist, unresolved or drifted keys and label-only keys', () => {
    const rows = normalizeSurfaceSuggestions([
      row('sofa', [item(1)], { key: 'seating.sofa' }), // a RoomPlan duplicate, not allowlisted
      { ...row('cushion', [item(2)]), key: 'textiles.curtain' }, // key drift
      { ...row('cushion', [item(3)]), key: 'unknown.key' },
      { ...row('decoration', [item(4)]), key: null },
      { cls: '__proto__', key: 'decor', approx: false, score: 0.5, items: [item(5)] },
      { cls: 'constructor', key: 'decor', approx: false, score: 0.5, items: [item(6)] },
      row('hob', [item(7)]),
    ]);
    expect(rows.map((r) => r.cls)).toEqual(['hob']);
    expect(DETECTOR_LABEL_ONLY_KEYS.some((key) => Object.values(DETECTOR_CLASSES).includes(key) && Object.entries(DETECTOR_CLASSES).some(([cls, k]) => k === key && cls in DETECTOR_SURFACE_LANE_CLASSES))).toBe(false);
  });
  it('drops non-finite numbers and malformed items, never the whole payload', () => {
    const rows = normalizeSurfaceSuggestions([
      row('cushion', [item(1, { score: Number.NaN }), item(2, { size: [0.3, Infinity] }), item(3, { id: 'not-a-uuid' }), item(4, { observations: 2.5 }), item(5, { size: [0, 0.3] }), item(6)]),
      row('box', [item(7)], { score: Infinity }),
      row('hob', [item(8)], { score: 0.9 }),
      42, null, 'x',
    ]);
    expect(rows.map((r) => r.cls)).toEqual(['cushion', 'hob']);
    expect(rows[0]!.items.map((i) => i.id)).toEqual([ID(6)]);
    expect(normalizeSurfaceSuggestions('nope')).toEqual([]);
    expect(normalizeSurfaceSuggestions(undefined)).toEqual([]);
  });
  it('caps items at the class limit and rows at 12, and keeps the first row of a class listed twice', () => {
    const many = Array.from({ length: 9 }, (_, i) => item(i + 1));
    expect(normalizeSurfaceSuggestions([row('microwave', many.slice(0, 3)), row('cushion', many)]).map((r) => r.items.length)).toEqual([1, 6]);
    expect(normalizeSurfaceSuggestions([row('cushion', [item(1)]), row('cushion', [item(2)])]).map((r) => r.items[0]!.id)).toEqual([ID(1)]);
    const dozen = Object.keys(DETECTOR_SURFACE_LANE_CLASSES);
    expect(dozen.length).toBeLessThanOrEqual(DETECTOR_SURFACE_ROW_LIMIT);
    expect(normalizeSurfaceSuggestions(dozen.map((cls, i) => row(cls, [item(i + 1)]))).length).toBe(dozen.length);
    expect(DETECTOR_SURFACE_ROW_LIMIT).toBe(12);
  });
  it('requires items on an exact row and none on a count-only row; decoration and box show no number', () => {
    expect(normalizeSurfaceSuggestions([row('cushion', [])])).toEqual([]);
    expect(normalizeSurfaceSuggestions([row('cushion', [item(1)], { approx: true })])).toEqual([]);
    expect(normalizeSurfaceSuggestions([row('decoration', null, { count: 4 }), row('box', null, { count: 2 }), row('hob', null, { count: 2 })]).map((r) => r.count)).toEqual([0, 0, 2]);
    expect(normalizeSurfaceSuggestions([row('cushion', [item(1), item(2)], { count: 99 })])[0]!.count).toBe(2);
  });
});

describe('normalizeCapture and the store', () => {
  it('reads the rows into meta only and still drops SURFACE marks', () => {
    const surfaceMark: CaptureMark = { key: 'decor', anchor: 'SURFACE', surface: 'floor', position: [1, 0.8, 1], method: 'detector', reseated: true, origin: 'detected', size: [0.3, 0.3], score: 0.9, n: 5, clusterId: ID(9) };
    const plain = normalizeCapture({ ...sampleScanV2(), marks: [surfaceMark] });
    const lane = normalizeCapture(withRows([row('cushion', [item(1)])], [surfaceMark]));
    expect(lane.meta.surfaceSuggestions).toHaveLength(1);
    expect(plain.meta.surfaceSuggestions).toBeUndefined();
    // The SURFACE mark is dropped as before, so the saved objects, warnings and meta objects are the same with and without the lane rows.
    expect(lane.input).toEqual(plain.input);
    expect(lane.meta.objects).toEqual(plain.meta.objects);
    expect(lane.warnings).toEqual(plain.warnings);
    expect(lane.warnings).toContainEqual({ code: 'DETECTED_DROPPED', params: { count: 1 } });
    expect(lane.input.capturedObjects.some((o) => o.source === 'DETECTOR')).toBe(false);
    expect(JSON.stringify(lane.input)).not.toContain(ID(1));
  });
  it('does not read rows from a v1 scan', () => {
    const v1 = { ...sampleScanV2(), version: 1 } as unknown as CaptureResultV2;
    expect(normalizeCapture(v1).meta.surfaceSuggestions).toBeUndefined();
  });
  it('keeps the rows through every meta rebuild of the store (remove object, remove / split / correct opening)', () => {
    const raw = { ...sampleScanV2(), marks: [{ key: 'decor.plant', anchor: 'FLOOR', surface: 'floor', position: [2, 0, 2], method: 'capturedRoom', reseated: true } as CaptureMark] };
    reviewCapture({ ...raw, surfaceSuggestions: [row('cushion', [item(1)])] }, true, 'Room');
    const door = { type: 'DOOR', width: 0.9, height: 2, sillHeight: 0, wallIndex: 0, offset: 0.2, swing: 'NONE' } as const;
    const window = { ...door, type: 'WINDOW', width: 2, height: 1.2, sillHeight: 0.8, offset: 1.5 } as const;
    const state = useCaptureStore.getState();
    useCaptureStore.setState({ input: { ...state.input!, openings: [{ ...door }, { ...window }] }, openingEdited: [false, false], meta: { ...state.meta!, openings: [{}, {}] } });
    const rows = () => useCaptureStore.getState().meta?.surfaceSuggestions;
    const before = rows();
    expect(before).toHaveLength(1);
    const manualIndex = useCaptureStore.getState().input!.capturedObjects.findIndex((o) => o.source === 'MANUAL');
    expect(manualIndex).toBeGreaterThanOrEqual(0);
    expect(removeObject(manualIndex)).toBe(true);
    expect(rows()).toBe(before);
    expect(applyOpeningCorrection(0, { ...door, width: 0.8 })).toBe(true);
    expect(rows()).toBe(before);
    expect(splitOpening(1, { doorWidth: 0.9, doorSide: 'end' })).toBe(true);
    expect(rows()).toBe(before);
    expect(removeOpening(0)).toBe(true);
    expect(rows()).toBe(before);
    expect(useCaptureStore.getState().input!.openings.length).toBeGreaterThan(0);
  });
  it('a SURFACE-anchor mark is still dropped, because native never emits anchor SURFACE or surface ""', () => {
    // Native `RoomMark.json` writes `anchor` and `surface` from PlacementSurfaceKind only (wall, floor, ceiling).
    const swift = readFileSync(resolve(here, 'modules/capabilities/ios/SurfacePlacement.swift'), 'utf8');
    expect(swift).toContain('enum PlacementSurfaceKind: String { case wall, floor, ceiling');
    const surfaceMark = { key: 'decor', anchor: 'SURFACE', surface: 'floor', position: [1, 0.8, 1], method: 'detector', reseated: true, origin: 'detected', size: [0.3, 0.3], score: 0.9, n: 5 } as CaptureMark;
    const { input, warnings } = normalizeCapture({ ...sampleScanV2(), marks: [surfaceMark] });
    expect(input.capturedObjects.some((o) => o.source === 'DETECTOR')).toBe(false);
    expect(warnings).toContainEqual({ code: 'DETECTED_DROPPED', params: { count: 1 } });
  });
  it('keeps one pick per class, keyed by class, in row order, capped at 8, and clears everything on discard', () => {
    const classes = ['cushion', 'table_lamp', 'hob', 'microwave', 'decoration', 'box', 'trash_can', 'security_camera', 'smoke_detector', 'small_appliance'];
    reviewCapture(withRows(classes.map((cls, i) => row(cls, [item(i + 1)]))), true, 'Room');
    expect(setSurfacePick('cushion', { productId: 'p-1', name: 'Cushion A' })).toBe(true);
    expect(setSurfacePick('cushion', { productId: 'p-2', name: 'Cushion B' })).toBe(true); // replaces
    expect(useCaptureStore.getState().surfacePicks).toEqual({ cushion: { productId: 'p-2', name: 'Cushion B' } });
    expect(setSurfacePick('sofa', { productId: 'p-x', name: 'x' })).toBe(false); // not a row
    for (const [i, cls] of classes.slice(1, 8).entries()) expect(setSurfacePick(cls, { productId: `p-${i + 10}`, name: cls })).toBe(true);
    expect(Object.keys(useCaptureStore.getState().surfacePicks)).toHaveLength(SURFACE_PICK_MAX);
    expect(setSurfacePick('smoke_detector', { productId: 'p-99', name: 'ninth' })).toBe(false); // a ninth class is refused
    expect(setSurfacePick('hob', { productId: 'p-98', name: 'swap' })).toBe(true); // an existing class can still change
    const list = surfacePickList(useCaptureStore.getState());
    expect(list.map((p) => p.cls)).toEqual(classes.slice(0, 8));
    expect(list.find((p) => p.cls === 'hob')!.productId).toBe('p-98');
    expect(dismissSurfaceRow('table_lamp')).toBe(true);
    expect(surfacePickList(useCaptureStore.getState()).map((p) => p.cls)).not.toContain('table_lamp');
    expect(clearSurfacePick('cushion')).toBe(true);
    expect(clearSurfacePick('cushion')).toBe(false);
    discardCapture();
    const after = useCaptureStore.getState();
    expect(after.surfacePicks).toEqual({});
    expect(after.surfaceDismissed).toEqual([]);
    expect(after.meta).toBeNull();
  });
  it('refuses picks while saving or after the room was saved', () => {
    reviewCapture(withRows([row('cushion', [item(1)])]), true, 'Room');
    useCaptureStore.setState({ saving: true });
    expect(setSurfacePick('cushion', { productId: 'p', name: 'n' })).toBe(false);
    expect(dismissSurfaceRow('cushion')).toBe(false);
    useCaptureStore.setState({ saving: false, roomId: 'r1' });
    expect(setSurfacePick('cushion', { productId: 'p', name: 'n' })).toBe(false);
  });
});

describe('catalogue slugs and the allowlist mirrors', () => {
  it('every lane class maps to a catalogue slug, and the slug is the class one', () => {
    // M9 reads the match table: a cushion is `kirlent` (match-only), where the editor table has no slug for it.
    expect(surfaceRowSlug({ cls: 'cushion', key: 'textiles.cushion' })).toBe('kirlent');
    expect(catalogCategoryForCaptureKey('textiles.cushion')).toBeUndefined();
    expect(surfaceRowSlug({ cls: 'not_a_class', key: 'not.a.key' })).toBeUndefined();
    expect(surfaceRowSlug({ cls: 'kitchen_units', key: 'kitchen.base_cabinet' })).toBe('mutfak-dolabi');
    // CV2-22 (main) gave small appliances a catalogue leaf, so that row is no longer hidden.
    expect(surfaceRowSlug({ cls: 'small_appliance', key: 'appliances.small' })).toBe('kucuk-ev-aleti');
    expect(surfaceRowSlug({ cls: 'table_lamp', key: 'lighting.table_lamp' })).toBe('masa-lambasi');
    expect(surfaceRowSlug({ cls: 'decoration', key: 'decor' })).toBe('dekorasyon');
    expect(surfaceRowSlug({ cls: 'security_camera', key: 'electronics' })).toBe('guvenlik-dedektor');
    expect(catalogCategoryForCaptureKey('appliances.microwave')).toBe('mikrodalga');
    // The UI function agrees with the class table for every lane class, and none is left without a slug.
    for (const cls of Object.keys(DETECTOR_SURFACE_LANE_CLASSES)) {
      expect(detectorClassCategory(cls)).toBeDefined();
      expect(surfaceRowSlug({ cls, key: DETECTOR_CLASSES[cls]! })).toBe(detectorClassCategory(cls));
    }
  });
  it('mirrors the allowlist in Swift and tools/m9-replay (classes and limits)', () => {
    const swift = readFileSync(resolve(here, 'modules/capabilities/ios/RoomSurfaceLane.swift'), 'utf8');
    const block = swift.slice(swift.indexOf('let detectorSurfaceLaneClasses'), swift.indexOf(']', swift.indexOf('let detectorSurfaceLaneClasses') + 60) + 1);
    const swiftTable = Object.fromEntries([...block.matchAll(/"([a-z_]+)": (\d+)/g)].map((m) => [m[1]!, Number(m[2])]));
    expect(swiftTable).toEqual(DETECTOR_SURFACE_LANE_CLASSES);
    const python = readFileSync(resolve(here, '../../tools/m9-replay/replay.py'), 'utf8');
    const pyBlock = python.slice(python.indexOf('SURFACE_LANE_CLASSES = {'), python.indexOf('}', python.indexOf('SURFACE_LANE_CLASSES = {')) + 1);
    const pyTable = Object.fromEntries([...pyBlock.matchAll(/'([a-z_]+)': (\d+)/g)].map((m) => [m[1]!, Number(m[2])]));
    expect(pyTable).toEqual(DETECTOR_SURFACE_LANE_CLASSES);
    expect(swift).toContain(`let detectorSurfaceRowLimit = ${DETECTOR_SURFACE_ROW_LIMIT}`);
    // Every lane class is SURFACE-first in the JS class table (the native gate) and none is a RoomPlan duplicate.
    for (const cls of Object.keys(DETECTOR_SURFACE_LANE_CLASSES)) expect(DETECTOR_CLASSES[cls]).toBeTruthy();
  });
});

describe('crop upload never carries lane crops', () => {
  const A = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
  const manifest = {
    objects: [
      { objectId: A, sourceId: `det:${A}`, lane: 'surface', crops: [{ file: `${A}/0.jpg`, azimuthBin: 1 }], gen: [{ file: `${A}/gen-0.jpg`, quadrant: 0 }] },
      { objectId: ID(5), crops: [{ file: `${ID(5)}/0.jpg`, azimuthBin: 1, thumbOnly: true }, { file: `${ID(5)}/1.jpg`, azimuthBin: 2 }] },
    ],
  };
  it('returns nothing for an unsaved room (privacy pin) and for lane rows even when the id is kept', () => {
    expect(cropFiles(manifest, new Map())).toEqual([]);
    expect(genFiles(manifest, new Map())).toEqual([]);
    const kept = new Map([[`det:${A}`, 'saved-1'], [A, 'saved-1']]);
    expect(cropFiles(manifest, kept)).toEqual([]);
    expect(genFiles(manifest, kept)).toEqual([]);
  });
  it('skips a thumbnail-only crop of a normal row', () => {
    const files = cropFiles(manifest, new Map([[ID(5), 'saved-5']]));
    expect(files.map((f) => f.file)).toEqual([`${ID(5)}/1.jpg`]);
  });
});

describe('readSurfaceCrop', () => {
  const granted = {
    features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true },
    consentRequirements: { CAPTURE: 3, DETECTOR: 1, OBJECT_PHOTOS: 2, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 },
    consents: [{ type: 'DETECTOR', textVersion: 1, withdrawnAt: null }, { type: 'OBJECT_PHOTOS', textVersion: 2, withdrawnAt: null }],
  };
  const manifest = { objects: [
    { objectId: ID(2), lane: 'surface', crops: [{ file: `${ID(2)}/0.jpg`, score: 0.4 }, { file: `${ID(2)}/1.jpg`, score: 0.9 }] },
    { objectId: ID(3), crops: [{ file: `${ID(3)}/0.jpg`, score: 1 }] },
  ] };
  const native = { objectCropStats: jest.fn(), readObjectCrop: jest.fn() };
  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, 'OS', 'ios');
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
    native.objectCropStats.mockResolvedValue({ objects: 1, crops: 2, bytes: 1, manifest });
    native.readObjectCrop.mockResolvedValue({ base64: 'QUJD' });
    queryClient.setQueryData(['me'], granted);
  });
  afterEach(() => { queryClient.clear(); jest.restoreAllMocks(); });
  it('reads the manifest once, takes the first item with a lane crop and its best-scored file', async () => {
    expect(await readSurfaceCrop('owner', 'scan', [ID(1), ID(2)])).toBe('data:image/jpeg;base64,QUJD');
    expect(native.objectCropStats).toHaveBeenCalledTimes(1);
    expect(native.readObjectCrop).toHaveBeenCalledWith('owner', 'scan', `${ID(2)}/1.jpg`);
  });
  it('ignores a manifest row that is not a lane row, and returns null without one', async () => {
    expect(await readSurfaceCrop('owner', 'scan', [ID(3)])).toBeNull();
    expect(await readSurfaceCrop('owner', 'scan', [ID(1)])).toBeNull();
    expect(native.readObjectCrop).not.toHaveBeenCalled();
  });
  it('reads nothing once OBJECT_PHOTOS is not current', async () => {
    queryClient.setQueryData(['me'], { ...granted, consents: [{ type: 'DETECTOR', textVersion: 1, withdrawnAt: null }] });
    expect(await readSurfaceCrop('owner', 'scan', [ID(2)])).toBeNull();
    expect(native.objectCropStats).not.toHaveBeenCalled();
  });
});

describe('OBJECT_PHOTOS gate for the lane crops', () => {
  const me = (over: Record<string, unknown> = {}) => ({
    features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true },
    consentRequirements: { CAPTURE: 3, DETECTOR: 1, OBJECT_PHOTOS: 2, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 },
    consents: [{ type: 'DETECTOR', textVersion: 1, grantedAt: 'x', withdrawnAt: null }, { type: 'OBJECT_PHOTOS', textVersion: 2, grantedAt: 'x', withdrawnAt: null }],
    ...over,
  }) as never;
  it('needs the flag, the entitlement and a current DETECTOR then OBJECT_PHOTOS consent', () => {
    expect(objectPhotosGranted(me())).toBe(true);
    expect(objectPhotosGranted(undefined)).toBe(false);
    expect(objectPhotosGranted(me({ features: [] }))).toBe(false);
    expect(objectPhotosGranted(me({ entitlements: { captureEnabled: false } }))).toBe(false);
    expect(objectPhotosGranted(me({ consents: [{ type: 'OBJECT_PHOTOS', textVersion: 2, withdrawnAt: null }] }))).toBe(false); // DETECTOR missing
    expect(objectPhotosGranted(me({ consents: [{ type: 'DETECTOR', textVersion: 1, withdrawnAt: null }] }))).toBe(false);
    expect(objectPhotosGranted(me({ consents: [{ type: 'DETECTOR', textVersion: 1, withdrawnAt: null }, { type: 'OBJECT_PHOTOS', textVersion: 1, withdrawnAt: null }] }))).toBe(false); // stale text
    expect(objectPhotosGranted(me({ consents: [{ type: 'DETECTOR', textVersion: 1, withdrawnAt: null }, { type: 'OBJECT_PHOTOS', textVersion: 2, withdrawnAt: '2026-11-01T00:00:00Z' }] }))).toBe(false);
  });
  describe('startCapture options', () => {
    const originalDev = __DEV__;
    beforeEach(() => {
      Object.defineProperty(globalThis, '__DEV__', { value: false, configurable: true, writable: true });
      jest.replaceProperty(Platform, 'OS', 'ios');
      setDetectorReadiness({ state: 'ready', version: 'm42' });
    });
    afterEach(() => {
      Object.defineProperty(globalThis, '__DEV__', { value: originalDev, configurable: true, writable: true });
      queryClient.clear(); setDetectorReadiness({ state: 'off' }); jest.restoreAllMocks();
    });
    async function options() {
      const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue({ version: 2 }) };
      (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
      await startCapture().catch(() => undefined);
      return native.startCapture.mock.calls[0]?.[1] as Record<string, string> | undefined;
    }
    it('passes surfaceCrops only with the detector on and OBJECT_PHOTOS current', async () => {
      queryClient.setQueryData(['me'], me());
      expect((await options())?.surfaceCrops).toBe('1');
      queryClient.setQueryData(['me'], me({ consents: [{ type: 'DETECTOR', textVersion: 1, withdrawnAt: null }] }));
      expect(await options()).not.toHaveProperty('surfaceCrops');
      queryClient.clear();
      expect(await options()).not.toHaveProperty('surfaceCrops');
    });
    it('passes none when the detector is off, whatever the consent', async () => {
      queryClient.setQueryData(['me'], me());
      setDetectorReadiness({ state: 'off' });
      expect(await options()).not.toHaveProperty('surfaceCrops');
    });
  });
});

describe('M9-1f rev 3: room-local item positions', () => {
  it('keeps a finite `at` rounded to the centimetre, and drops a malformed one without dropping the item', () => {
    const rows = normalizeSurfaceSuggestions([row('cushion', [item(1, { at: [1.2345, 0.5] }), item(2, { at: [1, 2, 3] }), item(3, { at: [Number.NaN, 1] }), item(4, { at: [1e6, 1] }), item(5, { at: 'x' }), item(6)])]);
    const items = rows[0]!.items;
    expect(items.map((i) => i.at)).toEqual([[1.23, 0.5], undefined, undefined, undefined, undefined, undefined]);
    expect(items).toHaveLength(6);
    expect(Object.keys(items[1]!)).not.toContain('at');
  });
  it('an old scan without positions still normalises, and a leaked world member is never kept', () => {
    const rows = normalizeSurfaceSuggestions([row('cushion', [item(1), item(2, { world: [12.5, -3.25], position: [1, 2, 3] })])]);
    expect(rows[0]!.items.map((i) => Object.keys(i).sort())).toEqual([['id', 'observations', 'score', 'size'], ['id', 'observations', 'score', 'size']]);
    expect(JSON.stringify(rows)).not.toMatch(/world|12\.5|position/);
    expect(surfaceMarkers(rows[0])).toEqual([]);
  });
  it('the result form has no world-frame coordinates and leaves the marks and objects untouched', () => {
    const marks: CaptureMark[] = [{ key: 'decor.plant', anchor: 'FLOOR', surface: 'floor', position: [2, 0, 2], method: 'capturedRoom', reseated: true } as CaptureMark];
    const plain = normalizeCapture({ ...sampleScanV2(), marks });
    const lane = normalizeCapture(withRows([row('cushion', [item(1, { at: [1.5, 2.25] })])], marks));
    expect(lane.input).toEqual(plain.input);
    expect(lane.meta.objects).toEqual(plain.meta.objects);
    expect(lane.meta.surfaceSuggestions![0]!.items[0]!.at).toEqual([1.5, 2.25]);
    expect(JSON.stringify(lane.input)).not.toContain('2.25');
  });
  it('the room frame inverts a rigid world placement, as the native converter assumes (same fixture idea as RoomSurfaceLaneTests)', () => {
    // Move the whole sample room by a yaw and a translation; the frame must map a world point back to its room point.
    const yaw = Math.PI / 6, c = Math.cos(yaw), s = Math.sin(yaw);
    const base = sampleScanV2();
    const move = (m: number[]): number[] => {
      // new = R(yaw) * T(7, 3) applied on the left of m (column-major 4x4).
      const left = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 7, 0, 3, 1];
      return Array.from({ length: 16 }, (_, i) => { const col = Math.floor(i / 4), r = i % 4; return [0, 1, 2, 3].reduce((sum, k) => sum + left[k * 4 + r]! * m[col * 4 + k]!, 0); });
    };
    const mv = <T extends { transform: number[] }>(e: T): T => ({ ...e, transform: move(e.transform) });
    const raw = { ...base, floors: base.floors.map(mv), walls: base.walls.map(mv), doors: base.doors.map(mv), windows: base.windows.map(mv), openings: base.openings.map(mv), objects: base.objects.map(mv) } as CaptureResultV2;
    const { input, meta } = normalizeCapture(raw);
    const f = meta.frame!;
    const local = (x: number, z: number) => { const rx = x * Math.cos(f.rotation) + z * Math.sin(f.rotation), rz = -x * Math.sin(f.rotation) + z * Math.cos(f.rotation); return [rx - f.minX, rz - f.minZ]; };
    // Sample-room point (1, 1) in the moved world: x_w = c*x + s*z + 7, z_w = -s*x + c*z + 3.
    const [lx, lz] = local(c + s + 7, -s + c + 3);
    const sample = normalizeCapture(base).input;
    // The moved room has the same polygon as the unmoved one, so the same point lands at the same room-local place.
    expect(input.floorPolygon).toEqual(sample.floorPolygon);
    const [ux, uz] = (() => { const g = normalizeCapture(base).meta.frame!; return [1 * Math.cos(g.rotation) + 1 * Math.sin(g.rotation) - g.minX, -1 * Math.sin(g.rotation) + 1 * Math.cos(g.rotation) - g.minZ]; })();
    expect(lx).toBeCloseTo(ux, 6);
    expect(lz).toBeCloseTo(uz, 6);
  });
});

describe('M9-1f rev 3: where an item stood', () => {
  const obj = (rawCategory: string, x: number, z: number, width: number, depth: number, rotationY = 0, visible = true): SurfaceObject => ({ rawCategory, position: { x, y: 0, z }, width, depth, rotationY, visible });
  const place = (cls: string, ats: ([number, number] | undefined)[]) => ({ cls, items: ats.map((at, i) => ({ id: ID(i + 1), score: 0.8, observations: 5, size: [0.3, 0.3] as [number, number], ...(at ? { at } : {}) })) });
  it('names the object under an item, the one beside it, or just the room; a missing position is unknown', () => {
    const objects = [obj('table', 2, 2, 1.2, 0.8), obj('sofa', 5, 2, 2, 0.9), obj('storage', 0.5, 0.2, 1, 0.4)];
    const places = surfaceItemPlaces(place('table_lamp', [[2.3, 2.1], [5, 2.9], [9, 9], undefined]), objects);
    expect(places.map((p) => [p.n, p.relation, p.object])).toEqual([[1, 'on', 'table'], [2, 'beside', 'sofa'], [3, 'room', undefined], [4, 'unknown', undefined]]);
    expect(places[3]).not.toHaveProperty('at');
  });
  it('honours the object rotation (a table turned a quarter, items on the long axis)', () => {
    const turned = [obj('table', 2, 2, 2, 0.5, Math.PI / 2)];
    // footprintCorners: local x runs along world -z for rotationY = pi/2, so (2, 2.8) is on the table and (2.8, 2) is not.
    expect(surfaceItemPlaces(place('table_lamp', [[2, 2.8]]), turned)[0]!.relation).toBe('on');
    expect(surfaceItemPlaces(place('table_lamp', [[2.8, 2]]), turned)[0]!.relation).not.toBe('on');
  });
  it('ignores hidden objects and prefers the smaller of two overlapping objects', () => {
    expect(surfaceItemPlaces(place('table_lamp', [[1, 1]]), [obj('table', 1, 1, 1, 1, 0, false)])[0]!.relation).toBe('room');
    const places = surfaceItemPlaces(place('table_lamp', [[1, 1]]), [obj('sofa', 1, 1, 3, 3), obj('table', 1, 1, 1, 1)]);
    expect(places[0]!.object).toBe('table');
  });
  it('cushions look only at beds, sofas and chairs and name the carrier', () => {
    const objects = [obj('table', 1, 1, 1, 1), obj('bed', 4, 1, 2, 1.6), obj('sofa', 8, 1, 2, 0.9), obj('chair', 11, 1, 0.5, 0.5)];
    const places = surfaceItemPlaces(place('cushion', [[1, 1], [4.2, 1], [8, 1.2], [11.1, 1], [8, 2.5]]), objects);
    expect(places.map((p) => [p.relation, p.carrier])).toEqual([['room', undefined], ['on', 'bed'], ['on', 'seat'], ['on', 'seat'], ['room', undefined]]);
  });
  it('a cushion row is kirlent whatever it stands on (bed, sofa, mixed or count-only), never yastik', () => {
    const base = { key: 'textiles.cushion', count: 2, approx: false, score: 0.8 };
    const rows = [
      { ...base, ...place('cushion', [[4, 1], [4.3, 1.1]]) }, // both on the bed
      { ...base, ...place('cushion', [[8, 1], [8.2, 1.1]]) }, // both on the sofa
      { ...base, ...place('cushion', [[4, 1], [8, 1]]) }, // mixed
      { ...base, count: 3, approx: true, ...place('cushion', []) }, // count-only
    ];
    for (const row of rows) expect(surfaceRowSlug(row)).toBe('kirlent');
    expect(surfaceRowSlug({ ...rows[0]!, cls: 'table_lamp', key: 'lighting.table_lamp' })).toBe('masa-lambasi');
  });
  it('classes without a key of their own use their class-level slug (box, trash can, security)', () => {
    for (const [cls, key, slug] of [
      ['box', 'decor', 'kutu-sepet'], ['trash_can', 'decor', 'kutu-sepet'],
      ['security_camera', 'electronics', 'guvenlik-dedektor'], ['smoke_detector', 'electronics', 'guvenlik-dedektor'],
    ] as const) expect(surfaceRowSlug({ cls, key })).toBe(slug);
    expect(surfaceRowSlug({ cls: 'decoration', key: 'decor' })).toBe('dekorasyon');
  });
  it('the dots are numbered like the lines and skip items without a position', () => {
    expect(surfaceMarkers(place('cushion', [[1, 2], undefined, [3, 4]]))).toEqual([{ n: 1, x: 1, z: 2 }, { n: 3, x: 3, z: 4 }]);
    expect(surfaceMarkers(undefined)).toEqual([]);
  });
});
