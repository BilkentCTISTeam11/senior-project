import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { captureSummaryKey, pruneCaptureSummaries, readCaptureSummaries, removeCaptureSummary, summaryObjectAttributes, upsertCaptureSummary, type CaptureSummary } from '../capture/summaryStorage';
import { deleteRoomScans } from '../capture/rawScans';
import { useSession } from '../auth/session';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../capabilities', () => ({}));
const entry = (roomId: string, savedAt: number): CaptureSummary => ({ roomId, savedAt, hints: [{ code: 'LOW_LIGHT' }], warnings: [{ code: 'OBJECTS_DROPPED', params: { count: 2 } }], objects: [{ category: 'table', attributes: { tableType: 'coffee' } }] });
beforeEach(async () => {
  await AsyncStorage.clear();
  jest.replaceProperty(Platform, 'OS', 'ios');
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(null);
});
afterEach(() => jest.restoreAllMocks());

it('whitelists nested data and stores one account key without raw geometry or identifiers', async () => {
  const unsafe = { ...entry('room', 1), rawScanId: 'raw', geometry: [], objects: [{ category: 'table', sourceId: 'identifier', position: { x: 1 }, attributes: { tableType: 'coffee', identifier: 'raw', transform: [] } }], hints: [{ code: 'STAIRS', params: { count: 2, sourceId: 'raw' }, raw: {} }], warnings: [{ code: 'OBJECTS_DROPPED', params: { count: 2, identifier: 'raw' } }] };
  await upsertCaptureSummary('a', unsafe as CaptureSummary);
  const stored = JSON.parse((await AsyncStorage.getItem(captureSummaryKey('a')))!);
  expect(stored).toEqual([{ roomId: 'room', savedAt: 1, hints: [{ code: 'STAIRS', params: { count: 2 } }], warnings: [{ code: 'OBJECTS_DROPPED', params: { count: 2 } }], objects: [{ category: 'table', attributes: { tableType: 'coffee' } }] }]);
});
it('serializes concurrent upserts, keeps 50 newest, and replaces by room id within each account', async () => {
  await Promise.all(Array.from({ length: 52 }, (_, i) => upsertCaptureSummary('a', entry(`room-${i}`, i))));
  const entries = await readCaptureSummaries('a');
  expect(entries).toHaveLength(50);
  expect(entries[0]?.roomId).toBe('room-2');
  await upsertCaptureSummary('a', entry('room-51', 60));
  await upsertCaptureSummary('b', entry('room-51', 1));
  expect(await readCaptureSummaries('a')).toHaveLength(50);
  expect(await readCaptureSummaries('b')).toHaveLength(1);
  await pruneCaptureSummaries('a', ['room-51'], 100_000);
  expect(await readCaptureSummaries('a')).toEqual([entry('room-51', 60)]);
  await removeCaptureSummary('a', 'room-51');
  expect(await AsyncStorage.getItem(captureSummaryKey('a'))).toBeNull();
  expect(await readCaptureSummaries('b')).toHaveLength(1);
});
it.each(['absent', 'throwing'] as const)('purges strictly before cutoff and all summaries with native %s', async (mode) => {
  if (mode === 'throwing') (requireOptionalNativeModule as jest.Mock).mockReturnValue({ deleteRoomScans: async () => { throw new Error('native'); } });
  await upsertCaptureSummary('a', entry('old', 99));
  await upsertCaptureSummary('a', entry('boundary', 100));
  await upsertCaptureSummary('b', entry('other', 1));
  await deleteRoomScans('a', 100).catch(() => {});
  expect(await readCaptureSummaries('a')).toEqual([entry('boundary', 100)]);
  await deleteRoomScans('a').catch(() => {});
  expect(await readCaptureSummaries('a')).toEqual([]);
  expect(await readCaptureSummaries('b')).toHaveLength(1);
});
it('keeps per-account entries across logout/account deletion session reset', async () => {
  await upsertCaptureSummary('a', entry('room', 1));
  useSession.setState({ status: 'guest', principal: null });
  expect(await readCaptureSummaries('a')).toHaveLength(1);
});
it('rejects invalid attributes and ignores corrupt storage', async () => {
  await expect(upsertCaptureSummary('a', { ...entry('room', 1), objects: [{ category: 'table', attributes: { tableType: 'identifier' } }] } as unknown as CaptureSummary)).rejects.toThrow();
  await AsyncStorage.setItem(captureSummaryKey('a'), 'invalid json');
  expect(await readCaptureSummaries('a')).toEqual([]);
});
it('uses attributes only with matching category and array length', () => {
  const summary = entry('room', 1);
  const objects = [{ category: 'table' }] as Parameters<typeof summaryObjectAttributes>[1];
  expect(summaryObjectAttributes(summary, objects, 0)).toEqual({ tableType: 'coffee' });
  expect(summaryObjectAttributes(summary, [{ category: 'sofa' }] as typeof objects, 0)).toBeUndefined();
  expect(summaryObjectAttributes(summary, [...objects, ...objects], 0)).toBeUndefined();
});


it('preserves fresh orphans at the exact refetch grace boundary while pruning older ones', async () => {
  await upsertCaptureSummary('a', entry('old-orphan', 39_999));
  await upsertCaptureSummary('a', entry('boundary-orphan', 40_000));
  await upsertCaptureSummary('a', entry('written-during-refetch', 100_001));
  await upsertCaptureSummary('a', entry('listed-room', 1));
  await pruneCaptureSummaries('a', ['listed-room'], 100_000);
  expect((await readCaptureSummaries('a')).map((value) => value.roomId)).toEqual([
    'listed-room', 'boundary-orphan', 'written-during-refetch',
  ]);
  // A later successful fetch can prune the same unlisted entries once they are old enough.
  await pruneCaptureSummaries('a', ['listed-room'], 200_000);
  expect(await readCaptureSummaries('a')).toEqual([entry('listed-room', 1)]);
});
it('P3-2f0: a summary with OPENINGS_MERGED round-trips (write, read, parse)', async () => {
  const merged: CaptureSummary = { ...entry('merged', 1), warnings: [{ code: 'OPENINGS_MERGED', params: { count: 2 } }, { code: 'OPENINGS_DROPPED', params: { count: 1 } }] };
  await upsertCaptureSummary('a', merged);
  expect(JSON.parse((await AsyncStorage.getItem(captureSummaryKey('a')))!)).toEqual([merged]);
  expect(await readCaptureSummaries('a')).toEqual([merged]);
});
describe('P3-2f7d: OPENINGS_DROPPED items', () => {
  it('a stored OPENINGS_DROPPED without items still parses', async () => {
    const old = { ...entry('old', 1), warnings: [{ code: 'OPENINGS_DROPPED', params: { count: 3 } }] };
    await AsyncStorage.setItem(captureSummaryKey('a'), JSON.stringify([old]));
    expect(await readCaptureSummaries('a')).toEqual([old]);
  });
  it('items round-trip', async () => {
    const withItems: CaptureSummary = { ...entry('items', 1), warnings: [{ code: 'OPENINGS_DROPPED', params: { count: 2, items: [
      { type: 'DOOR', width: 0.9, reason: 'COVERED' }, { type: 'OPENING', width: null, reason: 'INVALID_SIZE' },
    ] } }] };
    await upsertCaptureSummary('a', withItems);
    expect(JSON.parse((await AsyncStorage.getItem(captureSummaryKey('a')))!)).toEqual([withItems]);
    expect(await readCaptureSummaries('a')).toEqual([withItems]);
  });
  it('an item with an unknown reason, an extra key or more than 20 items is rejected', async () => {
    const bad = (items: unknown[]) => ({ ...entry('bad', 1), warnings: [{ code: 'OPENINGS_DROPPED', params: { count: 1, items } }] }) as unknown as CaptureSummary;
    await expect(upsertCaptureSummary('a', bad([{ type: 'DOOR', width: 0.9, reason: 'LOST' }]))).rejects.toBeTruthy();
    await expect(upsertCaptureSummary('a', bad([{ type: 'DOOR', width: 0.9, reason: 'COVERED', sourceId: 'raw' }]))).rejects.toBeTruthy();
    await expect(upsertCaptureSummary('a', bad(Array.from({ length: 21 }, () => ({ type: 'DOOR', width: 0.9, reason: 'LIMIT' }))))).rejects.toBeTruthy();
    await AsyncStorage.setItem(captureSummaryKey('a'), JSON.stringify([bad([{ type: 'DOOR', width: 0.9, reason: 'LOST' }])]));
    expect(await readCaptureSummaries('a')).toEqual([]);
  });
});

describe('P3-2g: interior-wall drops and the INTERIOR_OPENINGS warning', () => {
  it('INTERIOR_WALL items with a hostIssue and INTERIOR_OPENINGS round-trip', async () => {
    const warnings: CaptureSummary['warnings'] = [
      { code: 'OPENINGS_DROPPED', params: { count: 1, items: [{ type: 'DOOR', width: 0.79, reason: 'INTERIOR_WALL', hostIssue: 'API' }] } },
      { code: 'INTERIOR_OPENINGS', params: { count: 3 } },
    ];
    await upsertCaptureSummary('a', { ...entry('room', 1), warnings });
    expect((await readCaptureSummaries('a'))[0]?.warnings).toEqual(warnings);
  });
  it('an unknown hostIssue drops only that field, never the item or the summary', async () => {
    await AsyncStorage.setItem(captureSummaryKey('a'), JSON.stringify([{ ...entry('room', 1), warnings: [
      { code: 'OPENINGS_DROPPED', params: { count: 1, items: [{ type: 'DOOR', width: 0.79, reason: 'INTERIOR_WALL', hostIssue: 'FUTURE' }] } },
    ] }]));
    const [stored] = await readCaptureSummaries('a');
    expect(stored?.warnings).toEqual([{ code: 'OPENINGS_DROPPED', params: { count: 1, items: [{ type: 'DOOR', width: 0.79, reason: 'INTERIOR_WALL' }] } }]);
    expect(JSON.stringify(stored)).not.toContain('FUTURE');
  });
});

describe('P3-2g-g: open plan and the interior-wall counts', () => {
  it('an OPEN_PLAN item, INTERIOR_WALLS_FOUND and INTERIOR_WALLS_REMOVED round-trip (write, read, parse)', async () => {
    const warnings: CaptureSummary['warnings'] = [
      { code: 'OPENINGS_DROPPED', params: { count: 1, items: [{ type: 'OPENING', width: 2.72, reason: 'OPEN_PLAN' }] } },
      { code: 'INTERIOR_WALLS_FOUND', params: { count: 5 } },
      { code: 'INTERIOR_WALLS_REMOVED', params: { count: 1 } },
    ];
    await upsertCaptureSummary('a', { ...entry('room', 1), warnings });
    expect(JSON.parse((await AsyncStorage.getItem(captureSummaryKey('a')))!)[0].warnings).toEqual(warnings);
    expect((await readCaptureSummaries('a'))[0]?.warnings).toEqual(warnings);
  });
});
it('keeps the separate DETECTED_DROPPED warning code', async () => {
  await upsertCaptureSummary('a', { ...entry('room', 1), warnings: [{ code: 'DETECTED_DROPPED', params: { count: 3 } }, { code: 'MARKS_DROPPED', params: { count: 1 } }] });
  expect((await readCaptureSummaries('a'))[0]?.warnings).toEqual([{ code: 'DETECTED_DROPPED', params: { count: 3 } }, { code: 'MARKS_DROPPED', params: { count: 1 } }]);
});
