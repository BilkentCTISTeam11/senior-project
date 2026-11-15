import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import Capture from '../app/rooms/capture';
import { useMe, client } from '../api/client';
import { useSession } from '../auth/session';
import { startCapture } from '../capture/capture';
import { syncDetectorModel } from '../capture/detectorModel';
import { setDetectorReadiness } from '../capture/detectorState';
import { useConsentDeclines } from '../capture/consentDeclines';
import { queryClient } from '../api/queryClient';
import { discardCapture } from '../capture/store';
import type * as Legal from '@keyif/legal';
import i18n from '../i18n';

jest.mock('expo-router', () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() }, Redirect: () => null, useLocalSearchParams: jest.fn(() => ({})) }));
jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn(), GET: jest.fn() } }));
jest.mock('../capture/capture', () => ({ startCapture: jest.fn(), captureNativeErrorCode: () => undefined }));
// P3-5a: the capture screen reads the home it resumes (`useHome`); these tests never resume one and render without a query client.
jest.mock('../capture/homeCapture.api', () => ({
  ...jest.requireActual('../capture/homeCapture.api'),
  useHome: jest.fn(() => ({ data: undefined, isError: false, refetch: jest.fn() })),
}));
jest.mock('../capture/detectorModel', () => ({ syncDetectorModel: jest.fn().mockResolvedValue({ state: 'off' }) }));
// The device class the capability check sees (A = iOS with the detector; B = a device without it).
let mockClass: 'A' | 'B' = 'A';
jest.mock('../capabilities', () => ({ get capabilityClass() { return mockClass; } }));
// Pretends the lawyer approved the package texts, to see the draft banners follow the flag.
let mockNoDraft = false;
jest.mock('@keyif/legal', () => {
  const actual = jest.requireActual<typeof Legal>('@keyif/legal');
  return { ...actual, getCurrentLegalDocument: (...args: Parameters<typeof actual.getCurrentLegalDocument>) => { const doc = actual.getCurrentLegalDocument(...args); return doc && mockNoDraft ? { ...doc, draft: false } : doc; } };
});

const requirements = { CAPTURE: 4, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 };
const row = (type: string, extra: Record<string, unknown> = {}) => ({ type, grantedAt: '2026-11-14T10:00:00Z', withdrawnAt: null, textVersion: type === 'CAPTURE' ? 4 : 1, ...extra });
const me = (consents: unknown[], features: string[] = ['ROOM_DETECTOR']) => ({
  data: { role: 'END_USER', features, entitlements: { captureEnabled: true }, consents: [row('CAPTURE'), ...consents], consentRequirements: requirements },
  isPending: false, isError: false,
});
const tree = () => (
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
    {/* The capture screen reads the home it resumes (`useHome`, P3-5a): a query client has to be there. */}
    <QueryClientProvider client={queryClient}>
      <Capture />
    </QueryClientProvider>
  </SafeAreaProvider>
);
const renderScreen = () => render(tree());

beforeEach(async () => {
  jest.clearAllMocks();
  mockClass = 'A';
  mockNoDraft = false;
  await i18n.changeLanguage('tr');
  discardCapture();
  useConsentDeclines.getState().reset();
  setDetectorReadiness({ state: 'off' });
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'c@test.local' } });
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
  (startCapture as jest.Mock).mockRejectedValue(Object.assign(new Error('x'), { code: 'CANCELLED' }));
  jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
});

afterEach(() => { queryClient.clear(); }); // the `/me` entries carry a 5-minute gc timer

it('shows no consent card to an unflagged account', async () => {
  (useMe as jest.Mock).mockReturnValue(me([], []));
  const screen = await renderScreen();
  expect(screen.queryByTestId('capture-consent-card-DETECTOR')).toBeNull();
});

it('shows no card on a device without the detector (Android, class B), whatever the account says', async () => {
  mockClass = 'B';
  (useMe as jest.Mock).mockReturnValue(me([]));
  const screen = await renderScreen();
  expect(screen.queryByTestId(/capture-consent-card/)).toBeNull();
  expect(screen.getByTestId('capture-start')).toBeTruthy();
});

it('shows the DETECTOR card (T2) first and never disables Start', async () => {
  (useMe as jest.Mock).mockReturnValue(me([]));
  const screen = await renderScreen();
  expect(screen.getByTestId('capture-consent-card-DETECTOR')).toBeTruthy();
  expect(screen.getByText('Nesne tanıma (isteğe bağlı)')).toBeTruthy();
  expect(screen.queryByTestId('capture-consent-card-OBJECT_PHOTOS')).toBeNull();
  expect(screen.getByTestId('capture-start').props.accessibilityState.disabled).toBe(false);
});

it.each([
  [[row('DETECTOR')], 'OBJECT_PHOTOS', 'Nesne fotoğrafları (isteğe bağlı)'],
  [[row('DETECTOR'), row('OBJECT_PHOTOS')], 'OBJECT_PHOTOS_GEN', 'Eşyanın 3B modelini çıkar (isteğe bağlı)'],
] as const)('shows the next card once the previous consent is current (%#)', async (consents, card, heading) => {
  (useMe as jest.Mock).mockReturnValue(me([...consents]));
  const screen = await renderScreen();
  expect(screen.getByTestId(`capture-consent-card-${card}`)).toBeTruthy();
  expect(screen.getByText(heading)).toBeTruthy();
});

it('shows no card once all three are granted', async () => {
  (useMe as jest.Mock).mockReturnValue(me([row('DETECTOR'), row('OBJECT_PHOTOS'), row('OBJECT_PHOTOS_GEN')]));
  const screen = await renderScreen();
  expect(screen.queryByTestId(/capture-consent-card/)).toBeNull();
});

it('declining closes the card, sends nothing and still lets the person scan (without the detector, so no notice)', async () => {
  (useMe as jest.Mock).mockReturnValue(me([]));
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('capture-consent-card-DETECTOR-decline'));
  expect(screen.queryByTestId('capture-consent-card-DETECTOR')).toBeNull();
  expect(client.POST).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('capture-start'));
  expect(screen.queryByTestId('scan-notice')).toBeNull();
  await waitFor(() => expect(startCapture).toHaveBeenCalled());
});

it('granting calls the API, the model sync follows the refreshed /me, and the next card is offered', async () => {
  const state = { consents: [] as unknown[] };
  (useMe as jest.Mock).mockImplementation(() => me(state.consents));
  queryClient.setQueryData(['me'], me([]).data);
  (client.POST as jest.Mock).mockImplementation(async () => {
    state.consents = [row('DETECTOR')];
    return { data: { type: 'DETECTOR', textVersion: 1, grantedAt: '2026-11-14T10:00:00Z', created: true }, response: { ok: true, status: 200 } };
  });
  const screen = await renderScreen();
  (syncDetectorModel as jest.Mock).mockClear(); // the mount effect already synced once (with no consent: it clears)
  await fireEvent.press(screen.getByTestId('capture-consent-card-DETECTOR-allow'));
  await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/users/me/consents/{type}', expect.objectContaining({ params: { path: { type: 'DETECTOR' } } })));
  await waitFor(() => expect(syncDetectorModel).toHaveBeenCalledWith(expect.objectContaining({ consents: expect.arrayContaining([expect.objectContaining({ type: 'DETECTOR', withdrawnAt: null })]) })));
  await act(async () => { await screen.rerender(tree()); });
  expect(screen.getByTestId('capture-consent-card-OBJECT_PHOTOS')).toBeTruthy();
});

describe('T4 scan notice', () => {
  const ready = () => setDetectorReadiness({ state: 'ready', version: 'm42' });
  it('is shown before a detector scan; Anladım starts it', async () => {
    ready();
    (useMe as jest.Mock).mockReturnValue(me([row('DETECTOR'), row('OBJECT_PHOTOS')]));
    const screen = await renderScreen();
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(screen.getByTestId('scan-notice')).toBeTruthy();
    const notice = within(screen.getByTestId('scan-notice'));
    expect(notice.getByText('Taramadan önce')).toBeTruthy();
    expect(notice.getByText('Eşya tanıma açık. Eşyaların küçük fotoğrafları çekilecek.')).toBeTruthy();
    expect(startCapture).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('scan-notice-continue'));
    // Deferred past the sheet's fade-out (a native view controller cannot be presented under a dismissing Modal).
    expect(startCapture).not.toHaveBeenCalled();
    await waitFor(() => expect(startCapture).toHaveBeenCalledTimes(1));
  });
  it('adds the photo line when OBJECT_PHOTOS is current', async () => {
    ready();
    (useMe as jest.Mock).mockReturnValue(me([row('DETECTOR'), row('OBJECT_PHOTOS')]));
    const screen = await renderScreen();
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(screen.getByText('Eşya tanıma açık. Eşyaların küçük fotoğrafları çekilecek.')).toBeTruthy();
  });
  it('detector-only consent: no detector run, so no notice, and the scan still starts', async () => {
    ready();
    (useMe as jest.Mock).mockReturnValue(me([row('DETECTOR')]));
    const screen = await renderScreen();
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(screen.queryByTestId('scan-notice')).toBeNull();
    expect(startCapture).toHaveBeenCalled();
  });
  it('the notice draft banner follows the package draft flag', async () => {
    ready();
    (useMe as jest.Mock).mockReturnValue(me([row('DETECTOR'), row('OBJECT_PHOTOS')]));
    const screen = await renderScreen();
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(screen.getByTestId('scan-notice-draft')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('scan-notice-cancel'));
    mockNoDraft = true;
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(screen.getByTestId('scan-notice')).toBeTruthy();
    expect(screen.queryByTestId('scan-notice-draft')).toBeNull();
  });
  it('leaving the screen during the 400 ms wait cancels the scan start (the timer is cleared on unmount)', async () => {
    ready();
    (useMe as jest.Mock).mockReturnValue(me([row('DETECTOR'), row('OBJECT_PHOTOS')]));
    const screen = await renderScreen();
    await fireEvent.press(screen.getByTestId('capture-start'));
    await fireEvent.press(screen.getByTestId('scan-notice-continue'));
    await screen.unmount();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(startCapture).not.toHaveBeenCalled();
  });
  it('Vazgeç closes it without scanning', async () => {
    ready();
    (useMe as jest.Mock).mockReturnValue(me([row('DETECTOR'), row('OBJECT_PHOTOS')]));
    const screen = await renderScreen();
    await fireEvent.press(screen.getByTestId('capture-start'));
    await fireEvent.press(screen.getByTestId('scan-notice-cancel'));
    expect(startCapture).not.toHaveBeenCalled();
  });
  it('is not shown without the detector (no consent, or readiness off)', async () => {
    ready();
    (useMe as jest.Mock).mockReturnValue(me([]));
    const screen = await renderScreen();
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(screen.queryByTestId('scan-notice')).toBeNull();
    expect(startCapture).toHaveBeenCalled();
    jest.clearAllMocks();
    setDetectorReadiness({ state: 'off' });
    (useMe as jest.Mock).mockReturnValue(me([row('DETECTOR'), row('OBJECT_PHOTOS')]));
    const again = await renderScreen();
    await fireEvent.press(again.getAllByTestId('capture-start').at(-1)!);
    expect(startCapture).toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });
});
