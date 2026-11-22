import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import { queryClient } from '../api/queryClient';
import { client } from '../api/client';
import { useServerCapability } from '../api/serverCapabilities';
import { HomeOverlapCard } from '../capture/HomeOverlapCard';
import type { HomeDetail } from '../capture/homeCapture.api';
import { refreshRooms } from '../rooms/rooms.api';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

/** P3-4d S3: "Tek oda yap" on the overlap card (docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §8). */
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../api/serverCapabilities', () => ({ ...jest.requireActual('../api/serverCapabilities'), useServerCapability: jest.fn() }));
jest.mock('../rooms/rooms.api', () => ({ deleteRoom: jest.fn().mockResolvedValue(undefined), refreshRooms: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
const post = client.POST as unknown as jest.Mock;
const capability = useServerCapability as jest.Mock;

const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
const space = (id: string, name: string, poly: number[][], x = 0) => ({
  id, levelId: 'l1', kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x, z: 0, placed: true,
  room: { id: `r-${id}`, name, invalid: false, floorPolygon: poly, openings: [], structures: [], structureOpenings: [] },
});
const UPDATED = '2026-11-15T10:00:00.000Z';
const make = (spaces: unknown[], connections: unknown[] = []) =>
  ({ id: 'h1', name: 'Evim', levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }], spaces, connections, updatedAt: UPDATED }) as unknown as HomeDetail;
const nested = (connections: unknown[] = []) => make([space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Merdiven', rect(3, 4), 1)], connections);
const nestedSmallFirst = () => make([space('s-a', 'Merdiven', rect(3, 4), 1), space('s-z', 'Koridor', rect(6, 4))]);
const partial = () => make([space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Salon', rect(4, 4), 4)]);
const apart = () => make([space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Salon', rect(4, 4), 20)]);
const duplicate = () => make([space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Koridor 2', rect(6, 4))]);
const stair = (a: string, b: string) => ({ id: 'c1', kind: 'STAIR', spaceAId: a, spaceBId: b, openingAId: null, openingBId: null, params: null, source: 'USER', stale: false });

const summary = {
  intoSpaceId: 's-a', removedSpaceId: 's-b', zone: { id: 'zm_s-b', name: 'Merdiven', area: 4.246 }, clippedArea: 0.18, floorDelta: 0.074,
  ceilingChange: { from: 4.97, to: 2.98 }, ceilingWarning: true, moved: { objects: 3, structures: 1, structureOpenings: 0, openings: 2 },
  dropped: { openings: 1, structures: 2, structureOpenings: 0 }, matchedOpenings: 0, duplicates: 1, bZones: { kept: 0, dropped: 0 }, mergedHasCapturedStair: true,
  connections: { removed: 1, repointed: 2, stale: 0 },
};
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const fail = (status: number, code: string, details?: unknown) => ({ error: { statusCode: status, code, message: code, ...(details === undefined ? {} : { details }) }, response: { ok: false, status } });
const mergeCalls = () => post.mock.calls.filter(([path]) => path === '/api/v1/homes/{id}/spaces/{spaceId}/merge') as [string, { params: { path: { id: string; spaceId: string } }; body: Record<string, unknown> }][];
const press = async (node: Parameters<typeof fireEvent.press>[0]) => { await fireEvent.press(node); };
const KEY = 's-a|s-b';

let invalidate: jest.SpyInstance;
beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  capability.mockReturnValue(true);
  post.mockResolvedValue(ok({ merge: summary }));
  await i18n.changeLanguage('tr');
});
afterEach(async () => { await cleanup(); queryClient.clear(); });

describe('the action', () => {
  it('is offered for a NESTED pair with the Turkish sentence; the other actions stay', async () => {
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    expect(await screen.findByTestId(`home-overlap-merge-${KEY}`)).toHaveTextContent('Tek oda yap');
    expect(screen.getByText('Merdiven odası Koridor odasının içinde taranmış. Tek oda yapıp “Merdiven” bölgesini tutalım mı?')).toBeTruthy();
    expect(screen.getByTestId(`home-overlap-delete-${KEY}`)).toBeTruthy();
    expect(screen.getByTestId(`home-overlap-keep-${KEY}`)).toBeTruthy();
  });
  it('is offered for a PARTIAL pair too (UNION), with its own sentence; the smaller room is merged in', async () => {
    const screen = await render(<HomeOverlapCard home={partial()} />, { wrapper });
    expect(await screen.findByTestId(`home-overlap-merge-${KEY}`)).toHaveTextContent('Tek oda yap');
    expect(screen.getByText('Salon odası Koridor odasıyla kısmen örtüşüyor. İkisini tek oda yapalım mı?')).toBeTruthy();
    await press(screen.getByTestId(`home-overlap-merge-${KEY}`));
    await screen.findByTestId('merge-dialog');
    expect(mergeCalls()[0]![1]).toEqual({ params: { path: { id: 'h1', spaceId: 's-b' } }, body: { intoSpaceId: 's-a', dryRun: true } });
  });
  it('is not offered for a DUPLICATE pair', async () => {
    const screen = await render(<HomeOverlapCard home={duplicate()} />, { wrapper });
    await screen.findByTestId(`home-overlap-text-${KEY}`);
    expect(screen.queryByTestId(`home-overlap-merge-${KEY}`)).toBeNull();
    expect(screen.getByTestId(`home-overlap-delete-${KEY}`)).toBeTruthy();
  });
  it('is not offered when the server lacks home-merge@1', async () => {
    capability.mockImplementation((key: string) => key !== 'home-merge@1');
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await screen.findByTestId(`home-overlap-text-${KEY}`);
    expect(screen.queryByTestId(`home-overlap-merge-${KEY}`)).toBeNull();
    expect(capability).toHaveBeenCalledWith('home-merge@1');
  });
  it('sends the LARGE room as the target whichever id sorts first', async () => {
    const screen = await render(<HomeOverlapCard home={nestedSmallFirst()} />, { wrapper });
    await press(await screen.findByTestId('home-overlap-merge-s-a|s-z'));
    await waitFor(() => expect(mergeCalls()).toHaveLength(1));
    expect(mergeCalls()[0]![1]).toEqual({ params: { path: { id: 'h1', spaceId: 's-a' } }, body: { intoSpaceId: 's-z', dryRun: true } });
  });
});

describe('the dry run and its confirmation', () => {
  it('posts dryRun only, then lists what the summary says and the irreversible line', async () => {
    const screen = await render(<HomeOverlapCard home={nested([stair('s-b', 'up')])} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await screen.findByTestId('merge-dialog');
    expect(mergeCalls()).toHaveLength(1);
    expect(mergeCalls()[0]![1]).toEqual({ params: { path: { id: 'h1', spaceId: 's-b' } }, body: { intoSpaceId: 's-a', dryRun: true } });
    expect(invalidate).not.toHaveBeenCalled();
    expect(screen.getByText('Tek oda yapılsın mı?')).toBeTruthy();
    for (const line of [
      'Merdiven odası silinir; Koridor odasında “Merdiven” bölgesi olur (4,25 m²).',
      'Tavan Koridor odasının yüksekliğini alır: 2,98 m (Merdiven: 4,97 m).',
      'Kat farkı 7 cm: bu odaya bağlı merdivenin yüksekliği 7 cm değişir.',
      '3 nesne Koridor odasına taşınır.',
      '1 yapı Koridor odasına taşınır.',
      '2 kapı veya pencere Koridor odasının duvarına taşınır.',
      '1 kapı veya pencere taşınamaz, silinir.',
      '2 yapı Koridor odasının dışında kalır, silinir.',
      '1 bağlantı silinir.',
      '2 bağlantı Koridor odasına bağlanır.',
      'Bu işlem geri alınamaz.',
    ]) expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getByTestId('merge-confirm')).toBeTruthy();
    expect(screen.getByTestId('merge-cancel')).toBeTruthy();
  });
  it('leaves out the lines that do not apply, and says why no zone is created', async () => {
    post.mockResolvedValue(ok({ merge: { ...summary, zone: null, zoneSkipped: 'TOO_SMALL', floorDelta: 0.001, ceilingWarning: false, ceilingChange: undefined,
      moved: { objects: 0, structures: 0, structureOpenings: 0, openings: 0 }, dropped: { openings: 0, structures: 0, structureOpenings: 0 }, duplicates: 0, connections: { removed: 0, repointed: 0, stale: 0 } } }));
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await screen.findByTestId('merge-dialog');
    expect(screen.getByText(/Bölge oluşmaz:/)).toBeTruthy();
    expect(screen.queryByText(/Tavan/)).toBeNull();
    expect(screen.queryByText(/taşınır/)).toBeNull();
    expect(screen.queryByText(/bağlantı/)).toBeNull();
    expect(screen.getByText('Bu işlem geri alınamaz.')).toBeTruthy();
  });
  it('says the stair rise changes only when a stair touches the merged room', async () => {
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await screen.findByTestId('merge-dialog');
    expect(screen.queryByText(/Kat farkı/)).toBeNull();
  });
  it('closes on Vazgeç without a second request', async () => {
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await press(await screen.findByTestId('merge-cancel'));
    await waitFor(() => expect(screen.queryByTestId('merge-dialog')).toBeNull());
    expect(mergeCalls()).toHaveLength(1);
  });
  it('a double tap on the action sends one dry run', async () => {
    let resolve!: (v: unknown) => void;
    post.mockReturnValue(new Promise((r) => { resolve = r; }));
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    const action = await screen.findByTestId(`home-overlap-merge-${KEY}`);
    await press(action);
    await press(action);
    expect(mergeCalls()).toHaveLength(1);
    await act(async () => { resolve(ok({ merge: summary })); });
  });
});

describe('UNION dry run', () => {
  const union = { ...summary, mode: 'UNION', newArea: 33.5, edgesChanged: 3, openingsReattached: 2, openingsDropped: 1, coloursLost: 4, clippedArea: 0 };
  it('lists the union lines that are non-zero, then the irreversible line', async () => {
    post.mockResolvedValue(ok({ merge: union }));
    const screen = await render(<HomeOverlapCard home={partial()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await screen.findByTestId('merge-dialog');
    for (const line of [
      'İki oda birleşip tek oda olur; yeni alan 33,50 m².',
      '3 duvar değişir',
      '2 kapı/pencere yeni duvara taşınır',
      '1 kapı/pencere kaldırılır',
      '4 duvar rengi kaybolur',
      'Bu işlem geri alınamaz.',
    ]) expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByText(/bölgesi olur/)).toBeNull();
  });
  it('leaves out zero union counts', async () => {
    post.mockResolvedValue(ok({ merge: { ...union, edgesChanged: 0, openingsReattached: 0, openingsDropped: 0, coloursLost: 0 } }));
    const screen = await render(<HomeOverlapCard home={partial()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await screen.findByTestId('merge-dialog');
    expect(screen.getByText('İki oda birleşip tek oda olur; yeni alan 33,50 m².')).toBeTruthy();
    expect(screen.queryByText(/duvar değişir|duvar rengi/)).toBeNull();
    expect(screen.queryByText(/kapı\/pencere/)).toBeNull();
  });
});

describe('refusals (no confirm button)', () => {
  const codes: [number, string, unknown?, string?][] = [
    [409, 'ROOM_HAS_DESIGN', { roomId: 'r-s-b', name: 'Merdiven Odası', count: 2 }, 'Merdiven Odası odasında tasarım var. Önce eşyaları kaldır ya da tasarımı sil.'],
    [422, 'MERGE_FLOOR_MISMATCH', undefined, 'İki odanın zemin yüksekliği 30 cm’den fazla farklı; birleştirilemez.'],
    [422, 'MERGE_HAS_AREAS', undefined, 'Silinecek odada yükseltilmiş zemin ya da tavan alanı var; bunlar taşınamadığı için birleştirilemez.'],
    [422, 'MERGE_NOT_NESTED', undefined, 'Bu iki oda artık iç içe görünmüyor; ev değişmiş olabilir.'],
    [422, 'MERGE_TOO_LARGE', undefined, 'Birleşik oda çok büyük olurdu (en çok 150 nesne ve 20 yapı).'],
    [422, 'MERGE_TOO_LARGE', { objects: 160, maxObjects: 150, structures: 2, maxStructures: 20 }, 'Birleşik oda çok büyük olurdu (en çok 150 nesne ve 20 yapı).'],
    [422, 'MERGE_TOO_LARGE', { vertices: 42, maxVertices: 40 }, 'Birleşik oda çok karmaşık oluyor (40 köşeden fazla); birleştirilemez.'],
    [422, 'MERGE_NOT_ONE_PIECE', undefined, 'Birleşince ortada boşluk kalıyor ya da iki parça oluyor; bu odalar birleştirilemez.'],
    [422, 'MERGE_KIND_MISMATCH', undefined, 'Dış mekân ile iç mekân odası birleştirilemez.'],
    [422, 'MERGE_INVALID', { code: 'X' }, 'Birleşik oda geçerli olmadığı için birleştirilemedi; hiçbir şey değişmedi.'],
    [422, 'STAIR_ROOM_NOT_ELIGIBLE', { spaceId: 's-a' }, 'Bu odadan bir merdiven başlıyor; önce büyük odayı merdiven odası yap.'],
    [400, 'OPENING_ABOVE_CEILING', undefined, 'Taşınacak bir kapı ya da pencere büyük odanın tavanından yüksek; birleştirilemez.'],
    [422, 'SOMETHING_NEW', undefined, 'Birleştirilemedi; hiçbir şey değişmedi.'],
  ];
  it.each(codes)('%i %s shows its own text and no confirm', async (status, code, details, text) => {
    post.mockResolvedValue(fail(status, code, details));
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await screen.findByTestId('merge-dialog');
    expect(screen.getByText(text!)).toBeTruthy();
    expect(screen.queryByTestId('merge-confirm')).toBeNull();
    expect(mergeCalls()).toHaveLength(1);
    await press(screen.getByTestId('merge-cancel'));
    await waitFor(() => expect(screen.queryByTestId('merge-dialog')).toBeNull());
  });
});

describe('confirm', () => {
  const open = async (home: HomeDetail) => {
    const screen = await render(<HomeOverlapCard home={home} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await press(await screen.findByTestId('merge-confirm'));
    return screen;
  };
  it('posts the real merge once with the home\'s updatedAt, refreshes, drops the card and says what happened', async () => {
    post.mockResolvedValueOnce(ok({ merge: summary })).mockResolvedValueOnce(ok({ home: {}, merge: summary }));
    const screen = await open(nested([stair('s-b', 'up')]));
    await waitFor(() => expect(screen.queryByTestId(`home-overlap-${KEY}`)).toBeNull());
    expect(mergeCalls()).toHaveLength(2);
    expect(mergeCalls()[1]![1]).toEqual({ params: { path: { id: 'h1', spaceId: 's-b' } }, body: { intoSpaceId: 's-a', baseUpdatedAt: UPDATED } });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
    expect(refreshRooms).toHaveBeenCalled();
    expect(screen.queryByTestId('merge-dialog')).toBeNull();
    const notice = screen.getByTestId('home-merge-notice');
    expect(notice).toHaveTextContent(/Tek oda yapıldı: Koridor \(“Merdiven” bölge\)\./);
    expect(notice).toHaveTextContent(/Merdiven düzenleyicide “Alana sığdır” düğmesine bas\./);
  });
  it('suggests Sığdır only when the merged room was the lower room of a stair', async () => {
    post.mockResolvedValueOnce(ok({ merge: summary })).mockResolvedValueOnce(ok({ home: {}, merge: summary }));
    const screen = await open(nested([stair('up', 's-b')]));
    const notice = await screen.findByTestId('home-merge-notice');
    expect(notice).not.toHaveTextContent('Sığdır');
  });
  it('without a zone the notice names only the room', async () => {
    const noZone = { ...summary, zone: null, zoneSkipped: 'TOO_SMALL' };
    post.mockResolvedValueOnce(ok({ merge: noZone })).mockResolvedValueOnce(ok({ home: {}, merge: noZone }));
    const screen = await open(nested());
    expect(await screen.findByTestId('home-merge-notice')).toHaveTextContent(/^Tek oda yapıldı: Koridor\.Kapat$/);
  });
  it('a replay counts as success', async () => {
    post.mockResolvedValueOnce(ok({ merge: summary })).mockResolvedValueOnce(ok({ home: {}, replay: true }));
    const screen = await open(nested());
    expect(await screen.findByTestId('home-merge-notice')).toHaveTextContent(/Tek oda yapıldı: Koridor \(“Merdiven” bölge\)/);
    expect(screen.queryByTestId(`home-overlap-${KEY}`)).toBeNull();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
  });
  it('disables both buttons while the merge is pending: a double tap sends one request', async () => {
    let resolve!: (v: unknown) => void;
    post.mockResolvedValueOnce(ok({ merge: summary })).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    const confirm = await screen.findByTestId('merge-confirm');
    await press(confirm);
    await press(confirm);
    expect(mergeCalls()).toHaveLength(2);
    expect(screen.getByTestId('merge-confirm').props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByTestId('merge-cancel').props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () => { resolve(ok({ home: {}, merge: summary })); });
  });
  it.each([['HOME_CHANGED'], ['ROOM_CHANGED']])('%s reloads the home and says to try again', async (code) => {
    post.mockResolvedValueOnce(ok({ merge: summary })).mockResolvedValueOnce(fail(409, code));
    const screen = await open(nested());
    expect(await screen.findByText('Ev değişti, yeniden deneyin')).toBeTruthy();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
    expect(screen.queryByTestId('merge-dialog')).toBeNull();
    expect(screen.getByTestId(`home-overlap-${KEY}`)).toBeTruthy();
  });
  // P1 (review 2): the irreversible merge is guarded by the version the DRY RUN described, not by whatever the live prop says at the tap.
  it('P1: sends the version the dry run was made against when the home refetches before the tap', async () => {
    post.mockResolvedValueOnce(ok({ merge: summary })).mockResolvedValueOnce(ok({ home: {}, merge: summary }));
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await screen.findByTestId('merge-confirm');
    // An uploader PUT, a web edit or a foreground refetch lands while the dialog is open: the prop moves on.
    await screen.rerender(<HomeOverlapCard home={{ ...nested(), updatedAt: '2026-11-15T10:05:00.000Z' }} />);
    await press(screen.getByTestId('merge-confirm'));
    await waitFor(() => expect(mergeCalls()).toHaveLength(2));
    expect(mergeCalls()[1]![1].body).toEqual({ intoSpaceId: 's-a', baseUpdatedAt: UPDATED });
  });
  it('P1: the version is the one of the render that asked for the dry run, even when the prop changes while the dry run is in flight', async () => {
    let resolve!: (v: unknown) => void;
    post.mockReturnValueOnce(new Promise((r) => { resolve = r; })).mockResolvedValueOnce(ok({ home: {}, merge: summary }));
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await screen.rerender(<HomeOverlapCard home={{ ...nested(), updatedAt: '2026-11-15T10:07:00.000Z' }} />);
    await act(async () => { resolve(ok({ merge: summary })); });
    await press(await screen.findByTestId('merge-confirm'));
    await waitFor(() => expect(mergeCalls()).toHaveLength(2));
    expect(mergeCalls()[1]![1].body).toEqual({ intoSpaceId: 's-a', baseUpdatedAt: UPDATED });
  });
  it('P1: HOME_CHANGED at the tap re-runs the dry run against the fresh home, shows the new summary and the next confirm sends the fresh version', async () => {
    const FRESH = '2026-11-15T10:09:00.000Z';
    const fresh = { ...nested([stair('s-b', 'up')]), updatedAt: FRESH };
    const newer = { ...summary, moved: { ...summary.moved, objects: 7 } };
    post.mockResolvedValueOnce(ok({ merge: summary })).mockResolvedValueOnce(fail(409, 'HOME_CHANGED')).mockResolvedValueOnce(ok({ merge: newer })).mockResolvedValueOnce(ok({ home: {}, merge: newer }));
    (client.GET as unknown as jest.Mock).mockResolvedValue(ok(fresh));
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await press(await screen.findByTestId(`home-overlap-merge-${KEY}`));
    await press(await screen.findByTestId('merge-confirm'));
    expect(await screen.findByText('7 nesne Koridor odasına taşınır.')).toBeTruthy();
    expect(screen.getByText('Ev bu arada değişti; özet yenilendi. Yeniden kontrol edip onayla.')).toBeTruthy();
    expect(screen.getByTestId('merge-confirm')).toBeTruthy();
    expect(mergeCalls()).toHaveLength(3);
    expect(mergeCalls()[2]![1].body).toEqual({ intoSpaceId: 's-a', dryRun: true });
    expect(screen.queryByText('Ev değişti, yeniden deneyin')).toBeNull();
    await press(screen.getByTestId('merge-confirm'));
    await waitFor(() => expect(mergeCalls()).toHaveLength(4));
    expect(mergeCalls()[3]![1].body).toEqual({ intoSpaceId: 's-a', baseUpdatedAt: FRESH });
    expect(await screen.findByTestId('home-merge-notice')).toBeTruthy();
  });
  it('P1: HOME_CHANGED whose fresh home no longer has the pair closes the dialog with the old "home changed" text', async () => {
    post.mockResolvedValueOnce(ok({ merge: summary })).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    (client.GET as unknown as jest.Mock).mockResolvedValue(ok({ ...apart(), updatedAt: '2026-11-15T10:09:00.000Z' }));
    const screen = await open(nested());
    expect(await screen.findByText('Ev değişti, yeniden deneyin')).toBeTruthy();
    expect(mergeCalls()).toHaveLength(2);
    expect(screen.queryByTestId('merge-dialog')).toBeNull();
  });
  it('P1: HOME_CHANGED whose refetch fails keeps the old behaviour (reload, say so)', async () => {
    post.mockResolvedValueOnce(ok({ merge: summary })).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    (client.GET as unknown as jest.Mock).mockRejectedValue(new Error('offline'));
    const screen = await open(nested());
    expect(await screen.findByText('Ev değişti, yeniden deneyin')).toBeTruthy();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
    expect(screen.queryByTestId('merge-dialog')).toBeNull();
  });
  it('a refusal at confirm time replaces the dialog body, without a confirm button', async () => {
    post.mockResolvedValueOnce(ok({ merge: summary })).mockResolvedValueOnce(fail(409, 'ROOM_HAS_DESIGN', { name: 'Merdiven', count: 1 }));
    const screen = await open(nested());
    expect(await screen.findByText('Merdiven odasında tasarım var. Önce eşyaları kaldır ya da tasarımı sil.')).toBeTruthy();
    expect(screen.queryByTestId('merge-confirm')).toBeNull();
  });
});

describe('texts', () => {
  const leaves = (o: unknown, p = ''): string[] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k)) : [p]);
  const norm = (keys: string[]) => [...new Set(keys.map((k) => k.replace(/_(one|other)$/, '')))].sort();
  it('has the same homes.merge keys in tr and en', () => {
    expect(norm(leaves(tr.homes.merge))).toEqual(norm(leaves(en.homes.merge)));
  });
  it('renders the English sentence', async () => {
    await act(async () => { await i18n.changeLanguage('en'); });
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    expect(await screen.findByTestId(`home-overlap-merge-${KEY}`)).toHaveTextContent('Make one room');
  });
});
