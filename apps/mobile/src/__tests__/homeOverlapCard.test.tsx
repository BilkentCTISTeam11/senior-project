import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import { ActionSheetIOS } from 'react-native';
import { queryClient } from '../api/queryClient';
import { HomeOverlapCard, overlapDismissedKey } from '../capture/HomeOverlapCard';
import type { HomeDetail } from '../capture/homeCapture.api';
import { deleteRoom } from '../rooms/rooms.api';
import i18n from '../i18n';

jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../rooms/rooms.api', () => ({ deleteRoom: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
const space = (id: string, name: string, poly: number[][], x = 0) => ({
  id, levelId: 'l1', kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x, z: 0, placed: true,
  room: { id: `r-${id}`, name, invalid: false, floorPolygon: poly, openings: [], structures: [], structureOpenings: [] },
});
// "Evim"-like: the stairs hall (3 x 4) was scanned again inside the corridor (6 x 4), so the hall lies entirely inside it.
const nested = () => ({
  id: 'h1', name: 'Evim', levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Merdiven', rect(3, 4), 1)], connections: [],
}) as unknown as HomeDetail;
const apart = () => ({ ...nested(), spaces: [space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Salon', rect(3, 4), 20)] }) as unknown as HomeDetail;

beforeEach(async () => { jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => {}); await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks(); await i18n.changeLanguage('tr'); });
afterEach(async () => { await cleanup(); queryClient.clear(); });

describe('HomeOverlapCard (P3-6n)', () => {
  it('shows the text and hint for a nested pair and nothing for separate rooms', async () => {
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    const text = await screen.findByTestId('home-overlap-text-s-a|s-b');
    expect(text).toHaveTextContent('Koridor ve Merdiven %100 üst üste');
    expect(screen.getByText('Aynı yer iki kez taranmış olabilir')).toBeTruthy();
    await cleanup();
    const none = await render(<HomeOverlapCard home={apart()} />, { wrapper });
    await waitFor(() => expect(none.toJSON()).toBeNull());
  });
  it('"Yine de bırak" hides it and stores the pair per home; a stored pair stays hidden', async () => {
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-overlap-keep-s-a|s-b'));
    expect(screen.queryByTestId('home-overlap-s-a|s-b')).toBeNull();
    await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(overlapDismissedKey('h1')))!)).toEqual(['s-a|s-b']));
    expect(overlapDismissedKey('h1')).toBe('homes.overlapDismissed.h1');
    await cleanup();
    const again = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await waitFor(() => expect(again.toJSON()).toBeNull());
  });
  it('"Birini sil" asks which room, confirms, then deletes that room', async () => {
    const screen = await render(<HomeOverlapCard home={nested()} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-overlap-delete-s-a|s-b'));
    // jest-expo runs as iOS: the sheet is the native one; pick the second option ('Merdiven').
    await waitFor(() => expect(ActionSheetIOS.showActionSheetWithOptions).toHaveBeenCalled());
    const [config, pick] = jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)!;
    expect(config.options.slice(0, 2)).toEqual(['Koridor', 'Merdiven']);
    await act(async () => { pick(1); });
    expect(screen.getByText('Merdiven silinsin mi?')).toBeTruthy();
    expect(deleteRoom).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText(i18n.t('rooms.delete')));
    await waitFor(() => expect(deleteRoom).toHaveBeenCalledWith('r-s-b'));
  });
});
