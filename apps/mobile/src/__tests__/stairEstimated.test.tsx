import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { StairEditor } from '../capture/StairEditor';
import { HomeStairsCard } from '../capture/HomeStairsCard';
import type { HomeDetail } from '../capture/homeCapture.api';
import { isEstimatedStair, stairRows } from '../capture/homeStairList';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import webEn from '../../../web/src/i18n/locales/en.json';
import webTr from '../../../web/src/i18n/locales/tr.json';

// "Tahmini (taramadan)": a stair the scan layout seeded (CAPTURE) with measurements is an estimate until the user saves it.
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));
jest.mock('../rooms/pinnedPlan', () => ({ usePinnedPlan: () => ({ pinned: true, showPanel: true, maxWidth: 400 }) }));
jest.mock('../rooms/HomeFloorPlan', () => ({ HomeFloorPlan: () => null }));
jest.mock('../panel/PanelWebView', () => ({ PanelWebView: () => null }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const square = [[0, 0], [6, 0], [6, 6], [0, 6]];
const space = (id: string, levelId: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, ceilingHeight: 2.6, floorPolygon: square, openings: [], structures: [], structureOpenings: [], hasCapturedStairs: true },
});
const params = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
const homeWith = (source: string, p: unknown = params) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1'), space('s-b', 'l2')],
  connections: [{ id: 'cs1', kind: 'STAIR', openingAId: null, openingBId: null, params: p, source, spaceAId: 's-a', spaceBId: 's-b', stale: false }],
}) as unknown as HomeDetail;

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  (client.PATCH as jest.Mock).mockResolvedValue(ok({}));
  (client.GET as jest.Mock).mockResolvedValue(ok([]));
  await i18n.changeLanguage('en');
});
afterEach(async () => { await cleanup(); queryClient.clear(); });

describe('estimated (scan-seeded) stairs', () => {
  it('isEstimatedStair and the row flag: CAPTURE with params only', () => {
    expect(isEstimatedStair({ kind: 'STAIR', source: 'CAPTURE', params })).toBe(true);
    expect(isEstimatedStair({ kind: 'STAIR', source: 'USER', params })).toBe(false);
    expect(isEstimatedStair({ kind: 'STAIR', source: 'CAPTURE', params: null })).toBe(false);
    expect(stairRows(homeWith('CAPTURE'))[0]!.seeded).toBe(true);
    expect(stairRows(homeWith('USER'))[0]!.seeded).toBe(false);
    expect(stairRows(homeWith('CAPTURE', null))[0]!.seeded).toBe(false);
  });

  it.each([['CAPTURE', params, true], ['USER', params, false], ['CAPTURE', null, false]] as const)('the card detail line says "Estimated (from scan)" for %s / params %j: %s', async (source, p, labelled) => {
    const screen = await render(<HomeStairsCard home={homeWith(source, p)} />, { wrapper });
    const detail = screen.getByTestId('home-stair-detail-cs1').props.children as string;
    expect(detail.includes('Estimated (from scan)')).toBe(labelled);
  });

  it('the editor shows the note and Save is enabled without any edit; saving sends the same params', async () => {
    const screen = await render(<StairEditor home={homeWith('CAPTURE')} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
    expect(screen.getByTestId('stair-estimated-note').props.children).toBe(en.homes.stairs.editor.estimatedNote);
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBeFalsy();
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(1));
    const body = (jest.mocked(client.PATCH).mock.calls[0] as unknown as [string, { body: { params: Record<string, unknown>; spaceAId: string; spaceBId: string } }])[1].body;
    expect(body.params).toMatchObject({ type: 'STRAIGHT', riserCount: 16, width: 0.9, treadDepth: 0.27 });
    expect([body.spaceAId, body.spaceBId]).toEqual(['s-a', 's-b']);
  });

  it('a USER stair has no note and an unedited Save stays disabled; a CAPTURE stair without params has no note', async () => {
    const user = await render(<StairEditor home={homeWith('USER')} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
    expect(user.queryByTestId('stair-estimated-note')).toBeNull();
    expect(user.getByTestId('stair-save').props.accessibilityState.disabled).toBe(true);
    await cleanup();
    const bare = await render(<StairEditor home={homeWith('CAPTURE', null)} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
    expect(bare.queryByTestId('stair-estimated-note')).toBeNull();
  });

  it('the strings exist in Turkish and English with the agreed wording, and match the web', () => {
    const s = (r: unknown) => (r as { homes: { stairs: { estimated: string; editor: { estimatedNote: string } } } }).homes.stairs;
    expect(s(tr).estimated).toBe('Tahmini (taramadan)');
    expect(s(en).estimated).toBe('Estimated (from scan)');
    expect(s(tr).editor.estimatedNote).toBe('Tahmini merdiven (taramadan). Ölçüleri kontrol edip kaydedince senin merdivenin olur.');
    expect(s(en).editor.estimatedNote).toBe('Estimated staircase (from the scan). Check the measurements and save to make it yours.');
    expect(s(webTr).estimated).toBe(s(tr).estimated);
    expect(s(webEn).editor.estimatedNote).toBe(s(en).editor.estimatedNote);
  });
});
