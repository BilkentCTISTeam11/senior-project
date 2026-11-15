import { LANE_CARRIER_CATEGORIES, DetectionSummaryInputSchema } from '@keyif/scene-schema';
import { ApiError } from '@keyif/api-client';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { buildCapturePayload, captureCarriers, isDetectionSummaryRejection, isInteriorWallRejection, saveCapture } from '../capture/flow';
import { discardCapture, setSurfaceShown, useCaptureStore } from '../capture/store';
import {
  buildDetectionSummary, detectionSummaryAllowed, shownSurfaceRows, surfaceHandoffItems, surfaceItemPlaces, SURFACE_CARRIER_CATEGORIES, type SurfaceObject,
} from '../capture/surfaceLane';
import type { CaptureRoomInput, SurfaceSuggestion } from '../capture/types';
import { pendingHandoff, PENDING_KEY, setPendingPlacements, resetPendingPlacementsForTests } from '../editor/pendingPlacements';
import { parseHostToWeb } from '../editor/protocol';
import { createDesign } from '../rooms/rooms.api';

jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn() } }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined), clear: jest.fn() } }));
jest.mock('../rooms/rooms.api', () => ({ createDesign: jest.fn(), refreshRooms: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PRODUCT = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
type ObjectInput = CaptureRoomInput['capturedObjects'][number];
const obj = (rawCategory: string, x: number, z: number, width = 1, depth = 1, rotationY = 0, extra: Partial<ObjectInput> = {}): ObjectInput => ({
  category: 'storage.cabinet', rawCategory, source: 'ROOMPLAN', width, depth, height: 0.8, position: { x, y: 0, z }, rotationY, visible: true, userCorrected: false, ...extra,
});
const asSurface = (o: ObjectInput): SurfaceObject => o as SurfaceObject;
const item = (n: number, at?: [number, number], size: [number, number] = [0.3, 0.3]) => ({ id: ID(n), score: 0.8, observations: 5, size, ...(at ? { at } : {}) });
const lane = (cls: string, key: string, items: ReturnType<typeof item>[], extra: Partial<SurfaceSuggestion> = {}): SurfaceSuggestion => ({ cls, key, count: items.length, approx: false, score: 0.8, items, ...extra });
const room = (objects: ObjectInput[]): CaptureRoomInput => ({ floorPolygon: [[0, 0], [8, 0], [8, 8], [0, 8]], ceilingHeight: 2.7, openings: [], capturedObjects: objects });
const all = (objects: readonly unknown[]) => new Set(objects.map((_, i) => i));

describe('carrier links (surfaceItemPlaces)', () => {
  it('reuses the shared carrier table', () => {
    expect(SURFACE_CARRIER_CATEGORIES).toBe(LANE_CARRIER_CATEGORIES);
    expect(SURFACE_CARRIER_CATEGORIES.cushion).toEqual(['bed', 'sofa', 'chair']);
  });
  it('a cushion links to a bed, sofa or chair; a lamp, decoration, appliance or microwave to a table or storage', () => {
    const objects = [obj('bed', 1, 1, 2, 2), obj('sofa', 4, 1, 2, 1), obj('chair', 7, 1, 0.5, 0.5), obj('table', 1, 5, 1.2, 0.8), obj('storage', 4, 5, 1, 0.5)];
    const carriers = all(objects);
    const cushions = surfaceItemPlaces(lane('cushion', 'textiles.cushion', [item(1, [1, 1]), item(2, [4, 1]), item(3, [7, 1])]), objects.map(asSurface), { carriers });
    expect(cushions.map((p) => [p.link?.index, p.link?.category])).toEqual([[0, 'bed'], [1, 'sofa'], [2, 'chair']]);
    for (const cls of ['table_lamp', 'decoration', 'small_appliance', 'microwave']) {
      const places = surfaceItemPlaces(lane(cls, 'k', [item(1, [1, 5]), item(2, [4, 5])]), objects.map(asSurface), { carriers });
      expect(places.map((p) => [p.link?.index, p.link?.category])).toEqual([[3, 'table'], [4, 'storage']]);
    }
    // A cushion on a table has no carrier, a lamp on a sofa has none.
    expect(surfaceItemPlaces(lane('cushion', 'k', [item(1, [1, 5])]), objects.map(asSurface), { carriers })[0]!.link).toBeUndefined();
    expect(surfaceItemPlaces(lane('table_lamp', 'k', [item(1, [4, 1])]), objects.map(asSurface), { carriers })[0]!.link).toBeUndefined();
  });
  it('box, trash can, hob, cameras and detectors never get a carrier, even on a table', () => {
    const objects = [obj('table', 1, 1, 2, 2)];
    for (const cls of ['box', 'trash_can', 'hob', 'security_camera', 'smoke_detector']) {
      const [place] = surfaceItemPlaces(lane(cls, 'k', [item(1, [1, 1])]), objects.map(asSurface), { carriers: all(objects) });
      expect(place!.relation).toBe('on');
      expect(place!.link).toBeUndefined();
    }
  });
  it('no link without a caller-supplied carrier set (existing outputs stay as they were), and items beside or in the room get none', () => {
    const objects = [obj('table', 1, 1, 1, 1)];
    expect(surfaceItemPlaces(lane('table_lamp', 'k', [item(1, [1, 1])]), objects.map(asSurface))[0]).not.toHaveProperty('link');
    const places = surfaceItemPlaces(lane('table_lamp', 'k', [item(1, [1.7, 1]), item(2, [5, 5]), item(3)]), objects.map(asSurface), { carriers: all(objects) });
    expect(places.map((p) => [p.relation, p.link])).toEqual([['beside', undefined], ['room', undefined], ['unknown', undefined]]);
    // 10 cm of footprint distance still links, 11 cm does not.
    expect(surfaceItemPlaces(lane('table_lamp', 'k', [item(1, [1.6, 1])]), objects.map(asSurface), { carriers: all(objects) })[0]!.link?.index).toBe(0);
    expect(surfaceItemPlaces(lane('table_lamp', 'k', [item(1, [1.61, 1])]), objects.map(asSurface), { carriers: all(objects) })[0]!.link).toBeUndefined();
  });
  it('objects that do not survive into the payload (suggested, converted, bulkhead, hidden) lose to the real carrier', () => {
    // Index 0 is a closer table that is not in `carriers`; index 1 is hidden; index 2 is the real carrier.
    const objects = [obj('table', 2, 2, 0.4, 0.4), obj('table', 2, 2, 3, 3, 0, { visible: false }), obj('storage', 2, 2.3, 2, 2)];
    const place = surfaceItemPlaces(lane('table_lamp', 'k', [item(1, [2, 2])]), objects.map(asSurface), { carriers: new Set([1, 2]) })[0]!;
    expect(place.link).toMatchObject({ index: 2, category: 'storage' });
    // Nothing eligible: no link (the old nearest-of-all rule would have named index 0).
    expect(surfaceItemPlaces(lane('table_lamp', 'k', [item(1, [2, 2])]), objects.map(asSurface), { carriers: new Set() })[0]!.link).toBeUndefined();
  });
  it('the nearest carrier wins and a tie goes to the smaller one', () => {
    const objects = [obj('table', 2, 2, 2, 2), obj('storage', 2, 2, 1, 1), obj('table', 5, 2, 0.5, 0.5)];
    expect(surfaceItemPlaces(lane('decoration', 'k', [item(1, [2, 2])]), objects.map(asSurface), { carriers: all(objects) })[0]!.link?.index).toBe(1);
    // Closer by distance: a point 5 cm off the small table's edge is nearer to it than to a table that is 8 cm away.
    const two = [obj('table', 0, 0, 1, 1), obj('storage', 1.05, 0, 0.5, 0.5)];
    expect(surfaceItemPlaces(lane('decoration', 'k', [item(1, [0.6, 0])]), two.map(asSurface), { carriers: all(two) })[0]!.link?.index).toBe(0);
  });
  it('local is the item in the carrier frame, metres rounded to the centimetre; the inverse restores the room point (rotated carrier)', () => {
    const rotation = 0.5;
    const carrier = obj('table', 3, 2, 1.6, 0.8, rotation);
    const point: [number, number] = [3.4132, 2.2381];
    const [place] = surfaceItemPlaces(lane('table_lamp', 'k', [item(1, point)]), [asSurface(carrier)], { carriers: all([carrier]) });
    const [lx, lz] = place!.link!.local;
    const dx = point[0] - 3, dz = point[1] - 2, c = Math.cos(rotation), s = Math.sin(rotation);
    expect(lx).toBeCloseTo(dx * c - dz * s, 2);
    expect(lz).toBeCloseTo(dx * s + dz * c, 2);
    expect(Math.round(lx * 100) / 100).toBe(lx);
    // The web's inverse (footprintCorners / clampSurfaceGuest write-back): x = lx c + lz s, z = -lx s + lz c.
    expect(3 + lx * c + lz * s).toBeCloseTo(point[0], 1);
    expect(2 - lx * s + lz * c).toBeCloseTo(point[1], 1);
  });
  it('reads rawCategory as saved (a user retype changes the category, not the carrier family)', () => {
    const retyped = obj('table', 1, 1, 2, 2, 0, { category: 'seating.sofa', userCorrected: true });
    expect(surfaceItemPlaces(lane('table_lamp', 'k', [item(1, [1, 1])]), [asSurface(retyped)], { carriers: all([retyped]) })[0]!.link?.category).toBe('table');
  });
});

describe('buildCapturePayload: detectionSummary and the index remap', () => {
  const rows = [lane('cushion', 'textiles.cushion', [item(1, [1, 1]), item(2, [6, 6])]), lane('table_lamp', 'lighting.table_lamp', [item(3, [3, 3])])];
  const sofa = obj('sofa', 1, 1, 2, 1);
  const table = obj('table', 3, 3, 1, 1);
  it('absent without rows; present with the shared schema and one entry per shown row', () => {
    expect(buildCapturePayload({ input: room([sofa]), meta: null, level: null, saveColors: false }).payload).not.toHaveProperty('detectionSummary');
    expect(buildCapturePayload({ input: room([sofa]), meta: null, level: null, saveColors: false, surfaceRows: [] }).payload).not.toHaveProperty('detectionSummary');
    const built = buildCapturePayload({ input: room([sofa, table]), meta: null, level: null, saveColors: false, surfaceRows: rows });
    const summary = built.payload.detectionSummary!;
    expect(DetectionSummaryInputSchema.safeParse(summary).success).toBe(true);
    expect(summary.lane.map((r) => [r.cls, r.key, r.count, r.approx, r.items.length])).toEqual([['cushion', 'textiles.cushion', 2, false, 2], ['table_lamp', 'lighting.table_lamp', 1, false, 1]]);
    expect(summary.lane[0]!.items[0]).toMatchObject({ id: ID(1), size: [0.3, 0.3], carrierIndex: 0 });
    expect(summary.lane[0]!.items[1]).not.toHaveProperty('carrierIndex'); // (6,6) stands away from the sofa
    expect(summary.lane[1]!.items[0]).toMatchObject({ id: ID(3), carrierIndex: 1 });
    expect(JSON.stringify(summary)).not.toMatch(/"at"|"score"|"observations"/);
  });
  it('carrierIndex points into the PAYLOAD objects: converted and suggested objects shift it, a kept bulkhead counts, hidden carriers drop', () => {
    const column = obj('storage', 6, 7, 0.4, 0.4, 0, { category: 'structure.column', source: 'MANUAL', rawCategory: undefined, height: 2.7 });
    const bulkhead = obj('storage', 4, 4, 2, 0.5, 0, { category: 'structure.bulkhead', source: 'MANUAL', rawCategory: undefined, position: { x: 4, y: 2.4, z: 2.3 } });
    const suggested = obj('table', 3, 3, 1, 1, 0, { source: 'DETECTOR', rawCategory: undefined });
    const hidden = obj('table', 5, 5, 1, 1, 0, { visible: false });
    const input = room([column, bulkhead, suggested, sofa, hidden, table]);
    const meta = { objects: [{}, {}, { suggested: true as const }, {}, {}, {}], openings: [] };
    const built = buildCapturePayload({ input, meta, level: null, typeConfirmed: [true, true, false, false, false, false], saveColors: false, surfaceRows: rows });
    // Payload objects: the bulkhead (hidden, kept), the sofa, the hidden table (kept, not visible) and the table: the column and the suggested box are gone.
    expect(built.payload.capturedObjects.map((o) => [o.category, o.visible])).toEqual([['structure.bulkhead', false], ['storage.cabinet', true], ['storage.cabinet', false], ['storage.cabinet', true]]);
    expect([...built.carriers.entries()]).toEqual([[3, 1], [5, 3]]);
    const summary = built.payload.detectionSummary!;
    expect(summary.lane[0]!.items[0]).toMatchObject({ id: ID(1), carrierIndex: 1 });
    expect(summary.lane[1]!.items[0]).toMatchObject({ id: ID(3), carrierIndex: 3 });
    // The suggested table sits exactly under the lamp but is not a carrier.
    expect(captureCarriers({ input, meta, level: null, typeConfirmed: [true, true, false, false, false, false], saveColors: false }).has(2)).toBe(false);
  });
  it('a level source (a step converted to a raised floor, `level.convertedIds`) takes no payload position and no carrier; later carriers shift down', () => {
    const step = obj('storage', 2, 0.5, 2, 1, 0, { category: 'structure.step', source: 'MANUAL', rawCategory: undefined, height: 0.2 });
    const input = room([step, sofa, table]);
    const level = { enabled: true, wallIndex: 0, along: 1, length: 2, depth: 1, elevation: 0.2, sourceIndex: 0 };
    const built = buildCapturePayload({ input, meta: null, level, typeConfirmed: [false, false, false], saveColors: false, surfaceRows: rows });
    expect(built.convertedIds).toEqual([0]);
    expect(built.payload.capturedObjects).toHaveLength(2);
    expect([...built.carriers.entries()]).toEqual([[1, 0], [2, 1]]);
    expect(built.payload.detectionSummary!.lane[0]!.items[0]).toMatchObject({ id: ID(1), carrierIndex: 0 });
    expect(built.payload.detectionSummary!.lane[1]!.items[0]).toMatchObject({ id: ID(3), carrierIndex: 1 });
    // A lamp standing on the converted step has no carrier (the step is not in the payload).
    const onStep = buildCapturePayload({ input, meta: null, level, typeConfirmed: [false, false, false], saveColors: false, surfaceRows: [lane('table_lamp', 'lighting.table_lamp', [item(9, [2, 0.5])])] });
    expect(onStep.payload.detectionSummary!.lane[0]!.items[0]).not.toHaveProperty('carrierIndex');
  });
  it('a carrier that was converted drops the link and the item stays', () => {
    const column = obj('table', 3, 3, 1, 1, 0, { category: 'structure.column', source: 'MANUAL' });
    const built = buildCapturePayload({ input: room([column]), meta: null, level: null, typeConfirmed: [true], saveColors: false, surfaceRows: [rows[1]!] });
    expect(built.payload.capturedObjects).toEqual([]);
    expect(built.payload.detectionSummary!.lane[0]!.items).toEqual([{ id: ID(3), size: [0.3, 0.3] }]);
  });
  it('review S6: a row that fails the schema is dropped (or loses only its carrier link), the other rows and their links stay, one warning names the path', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const long = obj('storage', 5, 5, 14, 0.6); // a 14 m storage run: an item 6.5 m from its centre is a valid link on the phone but `local` is limited to 5 m
      const far = lane('decoration', 'decor', [item(5, [11.5, 5]), item(6, [5, 5])]);
      const good = lane('table_lamp', 'lighting.table_lamp', [item(3, [3, 3])]);
      const badKey = lane('cushion', 'wrong.key', [item(1, [1, 1])]);
      const summary = buildDetectionSummary([badKey, far, good], [sofa as SurfaceObject, table as SurfaceObject, long as SurfaceObject], new Map([[0, 0], [1, 1], [2, 2]]))!;
      expect(summary.lane.map((r) => r.cls)).toEqual(['decoration', 'table_lamp']); // the bad-key row is dropped, the rest stay
      expect(summary.lane[0]!.items.map((i) => ({ id: i.id, link: 'carrierIndex' in i }))).toEqual([{ id: ID(5), link: false }, { id: ID(6), link: false }]); // links stripped from the failing row only
      expect(summary.lane[1]!.items[0]).toMatchObject({ id: ID(3), carrierIndex: 1 });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toMatch(/cushion: row unknown lane class or key/);
      expect(String(warn.mock.calls[0]![0])).toMatch(/decoration: items\.0\.local\.0/);
    } finally { warn.mockRestore(); }
  });
  it('review S3: only candidate-class rows with items are sent; count-only rows and box/trash_can/hob/security_camera/smoke_detector never are', () => {
    const rowsIn = [
      lane('cushion', 'textiles.cushion', [item(1, [1, 1])]),
      lane('decoration', 'decor', [item(2, [3, 3])]),
      lane('microwave', 'appliances.microwave', [], { count: 2, approx: true }),
      lane('hob', 'appliances.hob', [item(3, [3, 3])]),
      lane('box', 'decor', [item(4, [3, 3])]),
      lane('trash_can', 'decor', [item(5, [3, 3])]),
      lane('security_camera', 'electronics', [item(6, [3, 3])]),
      lane('smoke_detector', 'electronics', [item(7, [3, 3])]),
    ];
    const summary = buildDetectionSummary(rowsIn, [sofa as SurfaceObject, table as SurfaceObject], new Map([[0, 0], [1, 1]]))!;
    expect(summary.lane.map((r) => r.cls)).toEqual(['cushion', 'decoration']);
    expect(buildDetectionSummary(rowsIn.slice(2), [], new Map())).toBeUndefined();
  });
  it('review S6: nothing is warned for a clean summary, and an all-failing summary is undefined', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(buildDetectionSummary(rows, [sofa as SurfaceObject, table as SurfaceObject], new Map([[0, 0], [1, 1]]))).toBeDefined();
      expect(warn).not.toHaveBeenCalled();
      expect(buildDetectionSummary([lane('cushion', 'wrong.key', [item(1)])], [], new Map())).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally { warn.mockRestore(); }
  });
  it('bounds: six items fit, a count-only row is not sent (review S3), an unknown class or key is omitted whole', () => {
    const six = lane('cushion', 'textiles.cushion', [1, 2, 3, 4, 5, 6].map((n) => item(n, [1, 1])));
    const countOnly = lane('microwave', 'appliances.microwave', [], { count: 3, approx: true });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); // the dropped rows below warn once each (review S6)
    const summary = buildDetectionSummary([six, countOnly], [sofa as SurfaceObject], new Map([[0, 0]]))!;
    expect(summary.lane[0]!.items).toHaveLength(6);
    expect(summary.lane).toHaveLength(1); // review S3: the count-only row (no items) is not sent
    expect(buildDetectionSummary([lane('sofa_x', 'furniture', [item(1)])], [], new Map())).toBeUndefined();
    expect(buildDetectionSummary([lane('cushion', 'wrong.key', [item(1)])], [], new Map())).toBeUndefined();
    expect(buildDetectionSummary([], [], new Map())).toBeUndefined();
    warn.mockRestore();
  });
});

describe('detectionSummaryAllowed and the shown rows', () => {
  const me = (over: object = {}) => ({ features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true }, consentRequirements: { DETECTOR: 1 }, consents: [{ type: 'DETECTOR', textVersion: 1, withdrawnAt: null }], ...over });
  it('needs ROOM_DETECTOR and an active, current DETECTOR consent', () => {
    expect(detectionSummaryAllowed(me() as never)).toBe(true);
    expect(detectionSummaryAllowed(me({ features: [] }) as never)).toBe(false);
    expect(detectionSummaryAllowed(me({ consents: [] }) as never)).toBe(false);
    expect(detectionSummaryAllowed(me({ consents: [{ type: 'DETECTOR', textVersion: 1, withdrawnAt: '2026-11-01' }] }) as never)).toBe(false);
    expect(detectionSummaryAllowed(me({ consents: [{ type: 'DETECTOR', textVersion: 0, withdrawnAt: null }] }) as never)).toBe(false);
    expect(detectionSummaryAllowed(me({ consents: [{ type: 'OBJECT_PHOTOS', textVersion: 1, withdrawnAt: null }] }) as never)).toBe(false);
    expect(detectionSummaryAllowed(undefined)).toBe(false);
  });
  it('shownSurfaceRows keeps rows the card showed and the user did not dismiss', () => {
    const meta = { surfaceSuggestions: [lane('cushion', 'textiles.cushion', [item(1)]), lane('decoration', 'decor', [item(2)]), lane('hob', 'appliances.hob', [item(3)])] };
    expect(shownSurfaceRows({ meta, surfaceDismissed: ['hob'], surfaceShown: ['cushion', 'hob'] }).map((r) => r.cls)).toEqual(['cushion']);
    expect(shownSurfaceRows({ meta, surfaceDismissed: [], surfaceShown: undefined })).toEqual([]);
  });
});

describe('saveCapture: detectionSummary on the wire', () => {
  const created = { data: { id: 'room' }, response: { ok: true, status: 201 } };
  const refused = (code: string, details: unknown, message = 'Bad request.') => ({ error: { statusCode: 400, code, message, details }, response: { ok: false, status: 400 } });
  const bodyOf = (call: number) => (client.POST as jest.Mock).mock.calls[call]![1].body;
  const rowsAll = [lane('cushion', 'textiles.cushion', [item(1, [1, 1])]), lane('decoration', 'decor', [item(2, [3, 3])]), lane('hob', 'appliances.hob', [item(5, [6, 6])])];
  const start = (over: object = {}) => {
    useCaptureStore.setState({
      input: room([obj('sofa', 1, 1, 2, 1), obj('table', 3, 3, 1, 1)]), meta: { objects: [{}, {}], openings: [], surfaceSuggestions: rowsAll },
      name: 'Salon', consent: true, surfaceShown: ['cushion', 'decoration', 'hob'], surfaceDismissed: ['hob'], ...over,
    });
  };
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    discardCapture();
    useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'c@test.local' } });
    (client.POST as jest.Mock).mockResolvedValue(created);
    (createDesign as jest.Mock).mockResolvedValue({ id: 'design' });
  });
  it('sends the shown, not dismissed rows when the account may; records that it was sent', async () => {
    start();
    expect(await saveCapture({ detection: true })).toBe('design');
    expect(bodyOf(0).detectionSummary.lane.map((r: { cls: string }) => r.cls)).toEqual(['cushion', 'decoration']);
    expect(useCaptureStore.getState().detectionSent).toBe(true);
  });
  it('sends nothing without the flag/consent, without shown rows, or when every row was dismissed', async () => {
    start();
    await saveCapture();
    expect(bodyOf(0)).not.toHaveProperty('detectionSummary');
    expect(useCaptureStore.getState().detectionSent).toBe(false);
    discardCapture(); jest.clearAllMocks(); (client.POST as jest.Mock).mockResolvedValue(created);
    start({ surfaceShown: [] });
    await saveCapture({ detection: true });
    expect(bodyOf(0)).not.toHaveProperty('detectionSummary'); // hidden rows are never uploaded
    discardCapture(); jest.clearAllMocks(); (client.POST as jest.Mock).mockResolvedValue(created);
    start({ surfaceDismissed: ['cushion', 'decoration', 'hob'] });
    await saveCapture({ detection: true });
    expect(bodyOf(0)).not.toHaveProperty('detectionSummary');
  });
  it('a 400 naming detectionSummary retries once without it and the room is saved', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    start();
    (client.POST as jest.Mock).mockResolvedValueOnce(refused('VALIDATION_FAILED', ['property detectionSummary should not exist'])).mockResolvedValueOnce(created);
    expect(await saveCapture({ detection: true })).toBe('design');
    expect(client.POST).toHaveBeenCalledTimes(2);
    expect(bodyOf(0)).toHaveProperty('detectionSummary');
    expect(bodyOf(1)).not.toHaveProperty('detectionSummary');
    expect(bodyOf(1).capturedObjects).toEqual(bodyOf(0).capturedObjects);
    expect(useCaptureStore.getState().detectionSent).toBe(false);
  });
  it('an API old enough to refuse both fields: the summary goes first, then the interior-wall fallback runs from the stripped body', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    start();
    const input = useCaptureStore.getState().input!;
    useCaptureStore.setState({ input: { ...input, structures: [{ id: 'w1', kind: 'WALL', shape: 'RECT', x: 4, z: 4, width: 2, depth: 0.1, rotationY: 0 }] } });
    (client.POST as jest.Mock)
      .mockResolvedValueOnce(refused('VALIDATION_FAILED', ['property detectionSummary should not exist', 'property structures should not exist']))
      .mockResolvedValueOnce(refused('STRUCTURE_INVALID', undefined))
      .mockResolvedValueOnce(created);
    expect(await saveCapture({ detection: true })).toBe('design');
    expect(client.POST).toHaveBeenCalledTimes(3);
    expect(bodyOf(1)).not.toHaveProperty('detectionSummary');
    expect(bodyOf(2)).not.toHaveProperty('detectionSummary');
    expect(bodyOf(2)).not.toHaveProperty('structures');
  });
  it('review N6: a 413 (summary pushed the body over the limit) retries once without the summary', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    start();
    (client.POST as jest.Mock)
      .mockResolvedValueOnce({ error: { statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large' }, response: { ok: false, status: 413 } })
      .mockResolvedValueOnce(created);
    expect(await saveCapture({ detection: true })).toBe('design');
    expect(client.POST).toHaveBeenCalledTimes(2);
    expect(bodyOf(1)).not.toHaveProperty('detectionSummary');
    expect(useCaptureStore.getState().detectionSent).toBe(false);
  });
  it('review N6: a 413 of the body without a summary is not retried', async () => {
    start({ surfaceShown: [] });
    (client.POST as jest.Mock).mockResolvedValueOnce({ error: { statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large' }, response: { ok: false, status: 413 } });
    await expect(saveCapture({ detection: true })).rejects.toMatchObject({ statusCode: 413 });
    expect(client.POST).toHaveBeenCalledTimes(1);
  });
  it('another 400 (or a 5xx) is not retried as a summary rejection', async () => {
    start();
    (client.POST as jest.Mock).mockResolvedValueOnce(refused('VALIDATION_FAILED', ['name must be shorter than or equal to 80 characters']));
    await expect(saveCapture({ detection: true })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(client.POST).toHaveBeenCalledTimes(1);
  });
  it('the two rejection predicates do not match each other\'s errors', () => {
    const summary = new ApiError(400, 'VALIDATION_FAILED', 'Bad.', ['property detectionSummary should not exist']);
    const walls = new ApiError(400, 'VALIDATION_FAILED', 'Bad.', ['property structureOpenings should not exist']);
    expect(isDetectionSummaryRejection(summary)).toBe(true);
    expect(isInteriorWallRejection(summary)).toBe(false);
    expect(isDetectionSummaryRejection(walls)).toBe(false);
    expect(isInteriorWallRejection(walls)).toBe(true);
    expect(isDetectionSummaryRejection(new ApiError(400, 'VALIDATION_FAILED', 'Invalid', [{ path: ['detectionSummary', 'lane', 0], message: 'x' }]))).toBe(true);
    expect(isDetectionSummaryRejection(new ApiError(500, 'INTERNAL', 'property detectionSummary should not exist'))).toBe(false);
    expect(isDetectionSummaryRejection(new Error('detectionSummary'))).toBe(false);
    expect(isDetectionSummaryRejection(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Payload too large'))).toBe(true);
    expect(isInteriorWallRejection(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Payload too large'))).toBe(false);
  });
  it('setSurfaceShown ignores an unchanged list and a saved room', () => {
    start({ surfaceShown: [] });
    setSurfaceShown(['cushion']);
    expect(useCaptureStore.getState().surfaceShown).toEqual(['cushion']);
    useCaptureStore.setState({ roomId: 'r' });
    setSurfaceShown(['decoration']);
    expect(useCaptureStore.getState().surfaceShown).toEqual(['cushion']);
  });
});

describe('hand-off items', () => {
  const objects = [obj('sofa', 1, 1, 2, 1), obj('bed', 6, 1, 2, 2), obj('table', 3, 5, 1, 1)].map(asSurface);
  const carriers = all(objects);
  const state = (rows: SurfaceSuggestion[], picks: Record<string, { productId: string; name: string }>, extra: object = {}) =>
    ({ meta: { surfaceSuggestions: rows }, surfacePicks: picks, surfaceDismissed: [] as string[], ...extra });
  const four = [item(1, [1, 1]), item(2, [1.5, 1]), item(3, [6, 1]), item(4, [6.5, 1.2]), item(5, [9, 9])];
  it('one keyed entry per linked item (at most 3 per class), s-<cluster uuid>; an unlinked class stays one unkeyed entry', () => {
    const s = state([lane('cushion', 'textiles.cushion', four), lane('table_lamp', 'lighting.table_lamp', [item(7, [9, 9])])], { cushion: { productId: PRODUCT(1), name: 'K' }, table_lamp: { productId: PRODUCT(2), name: 'L' } });
    expect(surfaceHandoffItems(s, objects, carriers)).toEqual([
      { productId: PRODUCT(1), key: `s-${ID(1)}` }, { productId: PRODUCT(1), key: `s-${ID(2)}` }, { productId: PRODUCT(1), key: `s-${ID(3)}` }, { productId: PRODUCT(2) },
    ]);
    for (const entry of surfaceHandoffItems(s, objects, carriers)) if (entry.key) expect(entry.key).toMatch(PENDING_KEY);
    // keyed: false (no summary reached the server): everything unkeyed.
    expect(surfaceHandoffItems(s, objects, carriers, false)).toEqual([{ productId: PRODUCT(1) }, { productId: PRODUCT(2) }]);
    // No eligible carrier: unkeyed.
    expect(surfaceHandoffItems(s, objects, new Set(), true)).toEqual([{ productId: PRODUCT(1) }, { productId: PRODUCT(2) }]);
  });
  it('review S3: a class the summary does not carry gets no key (hob, count-only rows), a candidate class keeps it', () => {
    const s = state([lane('hob', 'appliances.hob', [item(8, [3, 5])]), lane('decoration', 'decor', [item(9, [3, 5])])], { hob: { productId: PRODUCT(1), name: 'H' }, decoration: { productId: PRODUCT(2), name: 'D' } });
    expect(surfaceHandoffItems(s, objects, carriers)).toEqual([{ productId: PRODUCT(1) }, { productId: PRODUCT(2), key: `s-${ID(9)}` }]);
  });
  it('caps the whole list at 8 and a dismissed row is never listed', () => {
    const many = ['cushion', 'table_lamp', 'decoration', 'small_appliance', 'microwave', 'hob', 'box', 'trash_can', 'security_camera', 'smoke_detector']
      .map((cls, i) => lane(cls, 'k', [item(20 + i, [1, 1])]));
    const picks = Object.fromEntries(many.map((row, i) => [row.cls, { productId: PRODUCT(i + 1), name: `P${i}` }]));
    expect(surfaceHandoffItems(state(many, picks), objects, carriers).length).toBeLessThanOrEqual(8);
    expect(surfaceHandoffItems(state(many, picks, { surfaceDismissed: ['cushion'] }), objects, carriers).some((e) => e.productId === PRODUCT(1))).toBe(false);
  });
  it('review S5: every picked class keeps an entry; the extra linked items are dealt round-robin up to 8 (4 classes x 3 linked items = 2 each)', () => {
    const rich = [obj('sofa', 1, 1, 2, 1), obj('table', 4, 1, 2, 1)].map(asSurface);
    const rows = [
      lane('cushion', 'textiles.cushion', [item(1, [1, 1]), item(2, [1.5, 1]), item(3, [0.5, 1])]),
      lane('table_lamp', 'lighting.table_lamp', [item(4, [4, 1]), item(5, [4.5, 1]), item(6, [3.5, 1])]),
      lane('decoration', 'decor', [item(7, [4, 1.2]), item(8, [4.2, 1]), item(9, [3.8, 1])]),
      lane('small_appliance', 'appliances.small', [item(10, [4, 0.8]), item(11, [4.4, 0.9]), item(12, [3.6, 0.9])]),
    ];
    const picks = { cushion: { productId: PRODUCT(1), name: 'A' }, table_lamp: { productId: PRODUCT(2), name: 'B' }, decoration: { productId: PRODUCT(3), name: 'C' }, small_appliance: { productId: PRODUCT(4), name: 'D' } };
    const out = surfaceHandoffItems(state(rows, picks), rich, all(rich));
    expect(out).toHaveLength(8);
    expect([...new Set(out.map((e) => e.productId))]).toEqual([PRODUCT(1), PRODUCT(2), PRODUCT(3), PRODUCT(4)]);
    for (const productId of [PRODUCT(1), PRODUCT(2), PRODUCT(3), PRODUCT(4)]) expect(out.filter((e) => e.productId === productId)).toHaveLength(2);
    expect(out.every((e) => e.key)).toBe(true);
    // Eight picked classes (one linked item each) keep one entry each; three classes with 3 linked items fill 8 as 3 + 3 + 2.
    const three = surfaceHandoffItems(state(rows.slice(0, 3), picks), rich, all(rich));
    expect(three.map((e) => e.productId)).toEqual([PRODUCT(1), PRODUCT(1), PRODUCT(1), PRODUCT(2), PRODUCT(2), PRODUCT(2), PRODUCT(3), PRODUCT(3)]);
  });
  it('pendingHandoff: the incoming place product first, unkeyed, deduplicated; items are a subset of productIds; cap 8', () => {
    const items = [{ productId: PRODUCT(1), key: `s-${ID(1)}` }, { productId: PRODUCT(1), key: `s-${ID(2)}` }, { productId: PRODUCT(1), key: `s-${ID(1)}` }, { productId: PRODUCT(2) }, { productId: 'nope' }, { productId: PRODUCT(3), key: 'bad-key' }];
    const result = pendingHandoff(PRODUCT(9), items);
    expect(result.items).toEqual([{ productId: PRODUCT(9) }, { productId: PRODUCT(1), key: `s-${ID(1)}` }, { productId: PRODUCT(1), key: `s-${ID(2)}` }, { productId: PRODUCT(2) }, { productId: PRODUCT(3) }]);
    expect(result.productIds).toEqual([PRODUCT(9), PRODUCT(1), PRODUCT(2), PRODUCT(3)]);
    for (const entry of result.items) expect(result.productIds).toContain(entry.productId);
    // The same product placed as `place` and picked unkeyed is one chip; keyed items of it stay.
    expect(pendingHandoff(PRODUCT(1), [{ productId: PRODUCT(1) }]).items).toEqual([{ productId: PRODUCT(1) }]);
    expect(pendingHandoff(undefined, Array.from({ length: 12 }, (_, i) => ({ productId: PRODUCT(1), key: `s-${ID(i + 1)}` }))).items).toHaveLength(8);
  });
  it('the stored entry keeps items and the message stays accepted by the shared protocol, far under 32 KB', () => {
    resetPendingPlacementsForTests();
    const design = '44444444-4444-4444-8444-444444444444';
    const { productIds, items } = pendingHandoff(undefined, Array.from({ length: 8 }, (_, i) => ({ productId: PRODUCT(1), key: `s-${ID(i + 1)}` })));
    const entry = setPendingPlacements(design, productIds, 'capture', items)!;
    expect(entry.items).toEqual(items);
    const raw = JSON.stringify({ type: 'placePending', designId: design, handoffId: entry.handoffId, productIds: entry.productIds, items: entry.items, source: entry.source });
    expect(raw.length).toBeLessThan(2048);
    expect(parseHostToWeb(raw)).toMatchObject({ type: 'placePending', items });
    // An items entry outside productIds is refused by the protocol (the 20 s fallback then applies).
    expect(parseHostToWeb({ type: 'placePending', designId: design, handoffId: 'h', productIds: [PRODUCT(1)], items: [{ productId: PRODUCT(2) }] })).toBeNull();
    // Without items the entry is the old shape.
    expect(setPendingPlacements(design, [PRODUCT(1)])).not.toHaveProperty('items');
  });
});
