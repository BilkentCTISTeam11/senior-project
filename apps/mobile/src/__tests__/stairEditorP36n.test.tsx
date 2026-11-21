import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import { ApiError } from '@keyif/api-client';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { StairEditor } from '../capture/StairEditor';
import { stairWriteError, type HomeDetail } from '../capture/homeCapture.api';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const square = [[0, 0], [6, 0], [6, 6], [0, 6]];
const column = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2, z: 3, width: 0.4, depth: 0.4, rotationY: 0 };
const space = (id: string, levelId: string, structures: unknown[] = []) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, ceilingHeight: 2.6, floorPolygon: square, openings: [], structures, structureOpenings: [], hasCapturedStairs: true },
});
const straight = (origin: number[]) => ({ version: 1, type: 'STRAIGHT', origin, direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 });
const homeWith = (params: unknown, structures: unknown[] = []) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Upstairs', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1', structures), space('s-b', 'l2')],
  connections: [{ id: 'cs1', kind: 'STAIR', openingAId: null, openingBId: null, params, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
}) as unknown as HomeDetail;
const open = (home: HomeDetail) => render(<StairEditor home={home} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
type Screen = Awaited<ReturnType<typeof open>>;
const press = (screen: Screen, id: string) => fireEvent.press(screen.getByTestId(id));

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  (client.PATCH as jest.Mock).mockResolvedValue({ data: {}, response: { ok: true, status: 200 } });
});
afterEach(async () => { await cleanup(); queryClient.clear(); });

describe('P3-6n footprint outside the room', () => {
  it('an edit that keeps the stair outside its room shows the issue and keeps Save off', async () => {
    const screen = await open(homeWith(straight([4, 3])));
    await press(screen, 'stair-width-inc');
    expect(screen.getByTestId('stair-issue-STAIR_FOOTPRINT_OUTSIDE_ROOM')).toHaveTextContent('Merdiven odasının dışında: önce taşıyın veya alana sığdırın');
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(true);
  });
  it('maps the API error kind footprintOutside to the same text', async () => {
    expect(stairWriteError(new ApiError(422, 'STAIR_FOOTPRINT_OUTSIDE_ROOM', 'x'))).toEqual({ kind: 'footprintOutside' });
    const screen = await open(homeWith(straight([1, 3])));
    await press(screen, 'stair-width-inc');
    (client.PATCH as jest.Mock).mockResolvedValue({ error: { statusCode: 422, code: 'STAIR_FOOTPRINT_OUTSIDE_ROOM', message: 'x' }, response: { ok: false, status: 422 } });
    await press(screen, 'stair-save');
    await waitFor(() => expect(screen.getByTestId('stair-error')).toHaveTextContent('Merdiven odasının dışında: önce taşıyın veya alana sığdırın'));
  });
});

describe('P3-6n "yine de kaydet"', () => {
  const blocked = () => homeWith(straight([1, 3]), [column]);
  it('a column conflict turns Save into "N çakışma var, yine de kaydet"; the confirm lists it and saves with acknowledgeConflicts', async () => {
    const screen = await open(blocked());
    await press(screen, 'stair-width-inc');
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(false);
    expect(screen.getByText('1 çakışma var, yine de kaydet')).toBeTruthy();
    await press(screen, 'stair-save');
    expect(client.PATCH).not.toHaveBeenCalled();
    expect(screen.getByTestId('stair-solid-dialog')).toBeTruthy();
    expect(screen.getByTestId('stair-solid-list')).toHaveTextContent(/s-a: kolon/);
    await press(screen, 'stair-solid-confirm');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    const body = (jest.mocked(client.PATCH).mock.calls.at(-1) as unknown as [string, { body: Record<string, unknown> }])[1].body;
    expect(body.acknowledgeConflicts).toBe(true);
  });
  it('cancelling the confirm saves nothing', async () => {
    const screen = await open(blocked());
    await press(screen, 'stair-width-inc');
    await press(screen, 'stair-save');
    await press(screen, 'stair-solid-cancel');
    expect(screen.queryByTestId('stair-solid-dialog')).toBeNull();
    expect(client.PATCH).not.toHaveBeenCalled();
  });
  it('without a conflict Save stays plain and sends no flag', async () => {
    const screen = await open(homeWith(straight([1, 3])));
    await press(screen, 'stair-width-inc');
    expect(screen.queryByText(/yine de kaydet/)).toBeNull();
    await press(screen, 'stair-save');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    const body = (jest.mocked(client.PATCH).mock.calls.at(-1) as unknown as [string, { body: Record<string, unknown> }])[1].body;
    expect(body.acknowledgeConflicts).toBeUndefined();
  });
});

describe('web parity: reasons line, wall names, nested rooms, wording', () => {
  const nestedHome = () => {
    const h = homeWith(straight([1, 3]), [column]) as unknown as { spaces: unknown[] };
    h.spaces.push(space('s-c', 'l1')); // same polygon as s-a on the same level: scanned inside each other
    return h as unknown as HomeDetail;
  };
  it('names the room a solid conflict is nested with, in the issue row and in the confirm', async () => {
    const screen = await open(nestedHome());
    await press(screen, 'stair-width-inc');
    expect(screen.getByTestId('stair-issue-nested-s-a')).toHaveTextContent('Bu oda s-c ile iç içe taranmış');
    await press(screen, 'stair-save');
    expect(screen.getByTestId('stair-solid-item-0')).toHaveTextContent(/s-a: kolon/);
    expect(screen.getByTestId('stair-solid-nested-0')).toHaveTextContent('Bu oda s-c ile iç içe taranmış');
  });
  it('shows no nested line without nested rooms', async () => {
    const screen = await open(homeWith(straight([1, 3]), [column]));
    await press(screen, 'stair-width-inc');
    expect(screen.queryByTestId('stair-issue-nested-s-a')).toBeNull();
    await press(screen, 'stair-save');
    expect(screen.queryByTestId('stair-solid-nested-0')).toBeNull();
  });
  it('the confirm uses the web wording: title, body, button, and the save button count', async () => {
    const screen = await open(homeWith(straight([1, 3]), [column]));
    await press(screen, 'stair-width-inc');
    expect(screen.getByTestId('stair-save')).toHaveTextContent('1 çakışma var, yine de kaydet');
    await press(screen, 'stair-save');
    expect(screen.getByText('Çakışmalara rağmen kaydedilsin mi?')).toBeTruthy();
    expect(screen.getByText('Merdiven şu katı cisimlerle çakışıyor; yine de kaydedilirse çakışma kayıt altında kalır.')).toBeTruthy();
    expect(screen.getByTestId('stair-solid-confirm')).toHaveTextContent('Yine de kaydet');
    await i18n.changeLanguage('en');
    expect(i18n.t('homes.stairs.editor.saveAnyway', { n: 2 })).toBe('Save anyway (2 conflicts)');
    expect(i18n.t('homes.stairs.editor.solidTitle')).toBe('Save despite the conflicts?');
  });
  it('lists why Save is off above it (and not while Save is enabled or the stair is unchanged)', async () => {
    const screen = await open(homeWith(straight([4, 3])));
    expect(screen.queryByTestId('stair-save-blocked')).toBeNull();
    await press(screen, 'stair-width-inc');
    expect(screen.getByTestId('stair-save-blocked')).toHaveTextContent(/^Kaydedilemiyor: Merdiven odasının dışında: önce taşıyın veya alana sığdırın/);
    await cleanup();
    const ok = await open(homeWith(straight([1, 3])));
    await press(ok, 'stair-width-inc');
    expect(ok.queryByTestId('stair-save-blocked')).toBeNull();
  });
  it('numbers a wall conflict like the web ("duvar N") in the confirm', async () => {
    const screen = await open(homeWith(straight([1.96, 3])));
    await press(screen, 'stair-width-inc');
    expect(screen.getByTestId('stair-save')).toHaveTextContent('1 çakışma var, yine de kaydet');
    await press(screen, 'stair-save');
    expect(screen.getByTestId('stair-solid-item-0')).toHaveTextContent(/s-a: duvar 2/);
  });
});
