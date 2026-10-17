import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ScrollView } from 'react-native';
import { check, checks, room as checkRoom } from '../test-utils/roomCheckFixtures';
import { type ReactNode } from 'react';
import ScanSummary from '../app/rooms/[id]/scan-summary';
import { useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { useRoom } from '../rooms/rooms.api';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { normalizeCapture } from '../capture/normalizeCapture';
import { sampleScanV2 } from '../capture/sample';
import { usePurgeWithdrawnRoomScans } from '../capture/rawScans';
import { upsertCaptureSummary } from '../capture/summaryStorage';
import i18n from '../i18n';

jest.mock('../capabilities', () => ({}));
jest.mock('../api/client', () => ({ useMe: jest.fn() }));
jest.mock('../rooms/rooms.api', () => ({ useRoom: jest.fn(), confirmCaptureCheck: jest.fn(async () => {}) }));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
jest.mock('../capture/rawScans', () => ({ usePurgeWithdrawnRoomScans: jest.fn(() => true) }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
  return ({
  router: { back: jest.fn() }, useFocusEffect: jest.fn(), useIsFocused: () => true, useLocalSearchParams: () => ({ id: 'room' }),
  Redirect: ({ href }: { href: unknown }) => <Text testID="redirect">{JSON.stringify(href)}</Text>,
});
});
const input = normalizeCapture(sampleScanV2()).input;
const document = { ...input, schemaVersion: 1, source: 'CAPTURE', originClass: 'A', raisedAreas: [], openings: input.openings.map((o, i) => ({ ...o, id: `opening-${i}`, swing: 'NONE', sillHeight: o.sillHeight ?? 0 })), capturedObjects: input.capturedObjects.map((o, i) => ({ ...o, category: o.rawCategory!, rawCategory: undefined, source: undefined, id: `object-${i}`, visible: i === 0, userCorrected: false })) };
const active = { type: 'CAPTURE', grantedAt: '2026-10-01', withdrawnAt: null };
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'test@example.com' } });
  (useMe as jest.Mock).mockReturnValue({ data: { consents: [active] }, isPending: false });
  jest.mocked(usePurgeWithdrawnRoomScans).mockReturnValue(true);
  (useRoom as jest.Mock).mockReturnValue({ data: { id: 'room', name: 'Current room', area: 19.25, document }, isPending: false, isError: false });
});
afterEach(async () => {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await cleanup(); queryClient.clear();
});
it('redirects guests and disables room fetching', async () => {
  useSession.setState({ status: 'guest', principal: null });
  const screen = await render(<ScanSummary />, { wrapper });
  expect(screen.getByTestId('redirect').props.children).toContain('/auth/gate');
  expect(screen.getByTestId('redirect').props.children).toContain('/rooms/room/scan-summary');
  expect(useRoom).toHaveBeenCalledWith('room', false, expect.objectContaining({ refetchIntervalInBackground: false }));
  expect(screen.queryByTestId('scan-summary')).toBeNull();
});
it.each(['en', 'tr'])('shows current validated plan, server area, counts, visibility, local hints and warnings in %s', async (language) => {
  await i18n.changeLanguage(language);
  await upsertCaptureSummary('customer', { roomId: 'room', savedAt: 1, hints: [{ code: 'OPEN_PLAN', params: { labels: ['livingRoom', 'kitchen'] } }, { code: 'LOW_LIGHT' }], warnings: [{ code: 'OBJECTS_DROPPED', params: { count: 2 } }], objects: [{ category: 'sofa', attributes: { sofaType: 'lShaped' } }, { category: 'table', attributes: { tableType: 'coffee' } }] });
  const screen = await render(<ScanSummary />, { wrapper });
  await waitFor(() => expect(screen.getByText(i18n.t('capture.hints.LOW_LIGHT'))).toBeTruthy());
  expect(screen.getByText(i18n.t('scanSummary.currentRoom'))).toBeTruthy();
  expect(screen.queryByTestId('scan-summary-building-parts-count')).toBeNull();
  expect(screen.getByText(i18n.t('scanSummary.originalScan'))).toBeTruthy();
  expect(screen.getByText(i18n.t('scanSummary.area', { area: (19.25).toLocaleString(language) }))).toBeTruthy();
  expect(screen.getByTestId('scan-summary-counts').props.children).toBe(i18n.t('capture.counts', { walls: 4, openings: 3, objects: 2 }));
  expect(screen.getByTestId('scan-summary-object-0').props.children).toContain(i18n.t('capture.categories.lShapedSofa'));
  expect(screen.getByTestId('scan-summary-object-1').props.children).toContain(i18n.t('scanSummary.hidden'));
  expect(screen.getByText(i18n.t('capture.warnings.OBJECTS_DROPPED', { count: 2 }))).toBeTruthy();
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  expect(jest.mocked(FloorPlanCanvas).mock.calls.at(-1)?.[0].objects).toHaveLength(1);
  expect(jest.mocked(FloorPlanCanvas).mock.calls.at(-1)?.[0].document).toMatchObject({ floorPolygon: input.floorPolygon, openings: expect.any(Array) });
  expect(usePurgeWithdrawnRoomScans).toHaveBeenCalledWith([active]);
  // Withdrawal elsewhere hides already cached hints and attributes immediately.
  (useMe as jest.Mock).mockReturnValue({ data: { consents: [{ ...active, withdrawnAt: '2026-10-10' }] } });
  await screen.rerender(<ScanSummary />);
  expect(screen.queryByText(i18n.t('capture.hints.LOW_LIGHT'))).toBeNull();
  expect(screen.getByText(i18n.t('scanSummary.consentRequired'))).toBeTruthy();
  expect(screen.queryByText(i18n.t('scanSummary.onlyThisPhone'))).toBeNull();
  expect(screen.getByTestId('scan-summary-object-0').props.children).toContain(i18n.t('capture.categories.sofa'));
});
it('shows missing local metadata note', async () => {
  const screen = await render(<ScanSummary />, { wrapper });
  await waitFor(() => expect(screen.getByText(i18n.t('scanSummary.onlyThisPhone'))).toBeTruthy());
});
it('keeps existing hints visible with active outdated consent', async () => {
  (useMe as jest.Mock).mockReturnValue({ data: { consents: [{ ...active, textVersion: 1 }], consentRequirements: { CAPTURE: 2 } }, isPending: false });
  await upsertCaptureSummary('customer', { roomId: 'room', savedAt: 1, hints: [{ code: 'LOW_LIGHT' }], warnings: [], objects: [] });
  const screen = await render(<ScanSummary />, { wrapper });
  await waitFor(() => expect(screen.getByText(i18n.t('capture.hints.LOW_LIGHT'))).toBeTruthy());
  expect(screen.queryByText(i18n.t('scanSummary.consentRequired'))).toBeNull();
});
it('fails safely for an invalid server document', async () => {
  (useRoom as jest.Mock).mockReturnValue({ data: { document: { floorPolygon: [] } }, isPending: false, isError: false });
  const screen = await render(<ScanSummary />, { wrapper });
  expect(screen.getByText(i18n.t('scanSummary.loadError'))).toBeTruthy();
  expect(screen.queryByTestId('scan-summary')).toBeNull();
});


it.each(['en', 'tr'])('keeps cached hints and attributes hidden through a pending withdrawal purge in %s', async (language) => {
  await i18n.changeLanguage(language);
  await upsertCaptureSummary('customer', { roomId: 'room', savedAt: 1, hints: [{ code: 'LOW_LIGHT' }], warnings: [], objects: [{ category: 'sofa', attributes: { sofaType: 'lShaped' } }, { category: 'table' }] });
  const screen = await render(<ScanSummary />, { wrapper });
  await waitFor(() => expect(screen.getByText(i18n.t('capture.hints.LOW_LIGHT'))).toBeTruthy());
  (useMe as jest.Mock).mockReturnValue({ data: { consents: [{ ...active, withdrawnAt: '2026-10-10' }] }, isPending: false });
  jest.mocked(usePurgeWithdrawnRoomScans).mockReturnValue(false);
  await screen.rerender(<ScanSummary />);
  expect(screen.getByLabelText(i18n.t('common.loading')).props.accessibilityRole).toBe('progressbar');
  expect(screen.queryByText(i18n.t('capture.hints.LOW_LIGHT'))).toBeNull();
  expect(screen.queryByText(i18n.t('scanSummary.onlyThisPhone'))).toBeNull();
  expect(screen.queryByText(i18n.t('scanSummary.consentRequired'))).toBeNull();
  expect(screen.getByTestId('scan-summary-object-0').props.children).toContain(i18n.t('capture.categories.sofa'));
  jest.mocked(usePurgeWithdrawnRoomScans).mockReturnValue(true);
  await screen.rerender(<ScanSummary />);
  expect(screen.queryByLabelText(i18n.t('common.loading'))).toBeNull();
  expect(screen.getByText(i18n.t('scanSummary.consentRequired'))).toBeTruthy();
  expect(screen.queryByText(i18n.t('capture.hints.LOW_LIGHT'))).toBeNull();
});
it('shows a spinner while account consent is loading even when local hints are cached', async () => {
  await upsertCaptureSummary('customer', { roomId: 'room', savedAt: 1, hints: [{ code: 'LOW_LIGHT' }], warnings: [], objects: [] });
  const screen = await render(<ScanSummary />, { wrapper });
  await waitFor(() => expect(screen.getByText(i18n.t('capture.hints.LOW_LIGHT'))).toBeTruthy());
  (useMe as jest.Mock).mockReturnValue({ data: { consents: [active] }, isPending: true });
  await screen.rerender(<ScanSummary />);
  expect(screen.getByLabelText(i18n.t('common.loading')).props.accessibilityRole).toBe('progressbar');
  expect(screen.queryByText(i18n.t('capture.hints.LOW_LIGHT'))).toBeNull();
  expect(screen.queryByText(i18n.t('scanSummary.onlyThisPhone'))).toBeNull();
  expect(screen.queryByText(i18n.t('scanSummary.consentRequired'))).toBeNull();
});
it('shows a spinner while consent is active but the purge is pending', async () => {
  jest.mocked(usePurgeWithdrawnRoomScans).mockReturnValue(false);
  const screen = await render(<ScanSummary />, { wrapper });
  expect(screen.getByLabelText(i18n.t('common.loading')).props.accessibilityRole).toBe('progressbar');
  expect(screen.queryByText(i18n.t('scanSummary.onlyThisPhone'))).toBeNull();
});
it('renders repeated hint and warning codes independently', async () => {
  await upsertCaptureSummary('customer', { roomId: 'room', savedAt: 1, hints: [{ code: 'STAIRS', params: { count: 1 } }, { code: 'STAIRS', params: { count: 2 } }], warnings: [{ code: 'OBJECTS_DROPPED', params: { count: 1 } }, { code: 'OBJECTS_DROPPED', params: { count: 2 } }], objects: [] });
  const screen = await render(<ScanSummary />, { wrapper });
  await waitFor(() => expect(screen.getByText(i18n.t('capture.hints.STAIRS', { count: 2 }))).toBeTruthy());
  for (const count of [1, 2]) {
    expect(screen.getByText(i18n.t('capture.hints.STAIRS', { count }))).toBeTruthy();
    expect(screen.getByText(i18n.t('capture.warnings.OBJECTS_DROPPED', { count }))).toBeTruthy();
  }
});

it.each(['en', 'tr'] as const)('shows canonical names and raw unknown fallback for new captured records in %s', async (language) => {
  await i18n.changeLanguage(language);
  const objects = [
    { ...document.capturedObjects[0]!, category: 'storage', rawCategory: 'storage' },
    { ...document.capturedObjects[1]!, category: 'storage.shelf', rawCategory: 'storage' },
    { ...document.capturedObjects[0]!, id: 'unknown', category: 'unknown', rawCategory: 'future_label' },
    { ...document.capturedObjects[0]!, id: 'unidentified', category: 'unknown', rawCategory: 'unknown' },
  ];
  (useRoom as jest.Mock).mockReturnValue({ data: { id: 'room', name: 'New capture', area: 19.25, document: { ...document, capturedObjects: objects } }, isPending: false, isError: false });
  await upsertCaptureSummary('customer', { roomId: 'room', savedAt: 1, hints: [], warnings: [], objects: objects.map((o) => ({ category: o.category, attributes: { storageType: 'shelf' } })) });
  const screen = await render(<ScanSummary />, { wrapper });
  await waitFor(() => expect(screen.getByText(i18n.t('scanSummary.noHints'))).toBeTruthy());
  expect(screen.getByTestId('scan-summary-object-0').props.children).toContain(language === 'tr' ? 'Depolama' : 'Storage');
  expect(screen.getByTestId('scan-summary-object-1').props.children).toContain(language === 'tr' ? 'Raf' : 'Shelving unit');
  expect(screen.getByTestId('scan-summary-object-2').props.children).toContain('future_label');
  expect(screen.getByTestId('scan-summary-object-3').props.children).toContain(language === 'tr' ? 'Bilinmeyen eşya' : 'Unknown item');
});

it.each(['en', 'tr'])('counts saved building parts separately and passes their geometry to the plan in %s', async (language) => {
  await i18n.changeLanguage(language);
  const structures = [{ id: 'server-column', kind: 'COLUMN', shape: 'RECT', x: 2, z: 2, width: 0.4, depth: 0.4, rotationY: 0.2 }];
  const ceilingAreas = [{ id: 'server-ceiling', x: 2, z: 1, width: 1, depth: 0.5, elevation: 0.3 }];
  (useRoom as jest.Mock).mockReturnValue({ data: { id: 'room', name: 'Structural room', area: 19.25, document: { ...document, structures, ceilingAreas, capturedObjects: [document.capturedObjects[0]] } }, isPending: false, isError: false });
  const screen = await render(<ScanSummary />, { wrapper });
  await waitFor(() => expect(screen.getByText(i18n.t('scanSummary.onlyThisPhone'))).toBeTruthy());
  expect(screen.getByTestId('scan-summary-counts').props.children).toBe(i18n.t('capture.counts', { walls: 4, openings: 3, objects: 1 }));
  expect(screen.getByTestId('scan-summary-building-parts-count').props.children).toBe(i18n.t('capture.structure.count', { count: 2 }));
  expect(jest.mocked(FloorPlanCanvas).mock.calls.at(-1)?.[0]).toMatchObject({ structures, ceilingAreas });
});
it.each(['en', 'tr'])('passes the saved raised area to the summary plan (%s)', async (language) => {
  await i18n.changeLanguage(language);
  const raisedAreas = [{ id: 'server-raised', x: 0, z: 0, width: 2, depth: 1, elevation: 0.4 }];
  (useRoom as jest.Mock).mockReturnValue({ data: { id: 'room', name: 'Platform', area: 19.25, document: { ...document, raisedAreas } }, isPending: false, isError: false });
  await render(<ScanSummary />, { wrapper });
  expect(jest.mocked(FloorPlanCanvas).mock.calls.at(-1)?.[0].raisedAreas).toEqual(raisedAreas);
});


it('places the check card above hints and selects targets while scrolling the plan into view', async () => {
  const scroll = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
  try {
    (useRoom as jest.Mock).mockReturnValue({ data: checkRoom(), dataUpdatedAt: Date.now(), isPending: false, isError: false });
    const screen = await render(<ScanSummary />, { wrapper });
    await waitFor(() => expect(screen.getByText(i18n.t('scanSummary.onlyThisPhone'))).toBeTruthy());
    await fireEvent(screen.getByTestId('scan-summary'), 'layout', { nativeEvent: { layout: { y: 70 } } });
    await fireEvent(screen.getByTestId('scan-summary-plan'), 'layout', { nativeEvent: { layout: { y: 80 } } });
    for (const [item, expected] of [
      [checks[1]!, { highlightCorner: 0 }],
      [checks[2]!, { highlightOpeningId: 'door' }],
      [checks[5]!, { highlightStructureId: 'wall' }],
      [checks[8]!, { highlightObjectId: 'lamp' }],
    ] as const) {
      await fireEvent.press(screen.getByTestId(`room-check-${item.key}`));
      expect(jest.mocked(FloorPlanCanvas).mock.calls.at(-1)?.[0]).toMatchObject(expected);
      if (item.code === 'CORNER_ANGLE') expect(jest.mocked(FloorPlanCanvas).mock.calls.at(-1)?.[0].selectedWall).toBeUndefined();
      expect(scroll).toHaveBeenLastCalledWith({ y: 150, animated: true });
      expect(screen.getByTestId(`room-check-${item.key}`).props.accessibilityState.selected).toBe(true);
    }
    const tree = JSON.stringify(screen.toJSON());
    expect(tree.indexOf('room-check-card')).toBeLessThan(tree.indexOf('scan-summary-hints'));
  } finally { scroll.mockRestore(); }
});


it('confirm keeps the card in view; room targets never scroll or claim a plan highlight', async () => {
  const scroll = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
  try {
    (useRoom as jest.Mock).mockReturnValue({ data: checkRoom([checks[0]!, checks[2]!]), dataUpdatedAt: Date.now(), isPending: false, isError: false });
    const screen = await render(<ScanSummary />, { wrapper });
    await waitFor(() => expect(screen.getByText(i18n.t('scanSummary.onlyThisPhone'))).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`room-check-${checks[0]!.key}`));
    expect(screen.getByTestId(`room-check-${checks[0]!.key}`).props.accessibilityState.selected).toBe(true);
    expect(screen.queryByText(i18n.t('roomCheck.selected'))).toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId(`room-check-${checks[2]!.key}`));
    expect(scroll).toHaveBeenCalledTimes(1);
    scroll.mockClear();
    await fireEvent.press(screen.getAllByRole('button', { name: /^Looks right:/ })[1]!);
    expect(scroll).not.toHaveBeenCalled();
    expect(screen.getByTestId('room-check-card')).toBeTruthy();
  } finally { scroll.mockRestore(); }
});

it('passes ceiling-area targets through to the plan when a row is selected', async () => {
  const item = check('FUTURE_CODE', { kind: 'ceilingArea', id: 'ceiling' });
  const data = checkRoom([item]);
  data.document = { ...data.document, ceilingAreas: [{ id: 'ceiling', x: 1, z: 1, width: 1, depth: 1, elevation: 0.3 }] };
  (useRoom as jest.Mock).mockReturnValue({ data, dataUpdatedAt: Date.now(), isPending: false, isError: false });
  const screen = await render(<ScanSummary />, { wrapper });
  await waitFor(() => expect(screen.getByText(i18n.t('scanSummary.onlyThisPhone'))).toBeTruthy());
  await fireEvent.press(screen.getByTestId(`room-check-${item.key}`));
  expect(jest.mocked(FloorPlanCanvas).mock.calls.at(-1)?.[0].highlightCeilingAreaId).toBe('ceiling');
  expect(screen.getByText(i18n.t('roomCheck.selected'))).toBeTruthy();
});
