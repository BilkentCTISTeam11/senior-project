import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { consentText } from '../capture/detectorConsent';
import { DetectorConsentCard } from '../capture/DetectorConsentCard';
import { syncDetectorModel } from '../capture/detectorModel';
import i18n from '../i18n';

jest.mock('../api/client', () => ({ client: { POST: jest.fn() } }));
jest.mock('../capture/detectorModel', () => ({ syncDetectorModel: jest.fn() }));

const POST = client.POST as unknown as jest.Mock;
const requirements = { CAPTURE: 2, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 };
const meBase = { features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true }, consents: [] as unknown[], consentRequirements: requirements };
const ok = (data: unknown) => Promise.resolve({ data, response: { ok: true, status: 200 } });
const fail = (status: number, code: string) => Promise.resolve({ error: { statusCode: status, code, message: code }, response: { ok: false, status } });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('en');
  queryClient.setQueryData(['me'], meBase);
  jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
});

afterEach(() => { queryClient.clear(); }); // the `/me` entry carries a 5-minute gc timer

const renderCard = async (type: 'DETECTOR' | 'OBJECT_PHOTOS' | 'OBJECT_PHOTOS_GEN', props: Partial<Parameters<typeof DetectorConsentCard>[0]> = {}) => {
  const onDismiss = jest.fn();
  const onGranted = jest.fn();
  const view = await render(<DetectorConsentCard testID="card" type={type} me={queryClient.getQueryData(['me']) as never} onDismiss={onDismiss} onGranted={onGranted} {...props} />);
  return Object.assign(view, { onDismiss, onGranted });
};

it('shows the Turkish package text (released, no draft line) and the English chrome; the link opens /privacy', async () => {
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  const screen = await renderCard('OBJECT_PHOTOS');
  expect(screen.getByText('Nesne fotoğrafları (isteğe bağlı)')).toBeTruthy();
  expect(screen.getByText(/30 gün geçici kopya/)).toBeTruthy();
  expect(screen.queryByText('TASLAK — avukat onayı gerekir.')).toBeNull();
  expect(screen.getByTestId('card-turkish-only')).toBeTruthy();
  expect(screen.getByText('Allow')).toBeTruthy();
  expect(screen.getByText('Not now')).toBeTruthy();
  await fireEvent.press(screen.getByRole('link'));
  expect(openURL).toHaveBeenCalledWith(expect.stringMatching(/\/privacy$/));
});

it('hides the Turkish-only note in Turkish', async () => {
  await i18n.changeLanguage('tr');
  const screen = await renderCard('DETECTOR');
  expect(screen.queryByTestId('card-turkish-only')).toBeNull();
  expect(screen.getByText('İzin ver')).toBeTruthy();
});

it('grants with the package version, hash and locale tr, refreshes /me and then syncs the model (DETECTOR)', async () => {
  POST.mockReturnValue(ok({ type: 'DETECTOR', textVersion: 1, grantedAt: '2026-11-14T10:00:00Z', created: true }));
  const screen = await renderCard('DETECTOR');
  await fireEvent.press(screen.getByTestId('card-allow'));
  await waitFor(() => expect(screen.queryByTestId('card-error')?.props.children).toBeFalsy());
  const text = consentText('DETECTOR')!;
  expect(POST).toHaveBeenCalledWith('/api/v1/users/me/consents/{type}', {
    params: { path: { type: 'DETECTOR' } },
    body: { textVersion: text.version, textSha256: text.sha256, locale: 'tr', client: 'mobile' },
  });
  await act(flush);
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
  // The new row is in the cache before the sync reads it (a failed refetch cannot make the sync clear the model).
  const cached = queryClient.getQueryData(['me']) as { consents: { type: string; withdrawnAt: string | null }[] };
  expect(cached.consents[0]).toMatchObject({ type: 'DETECTOR', withdrawnAt: null, textVersion: 1 });
  expect(syncDetectorModel).toHaveBeenCalledWith(cached);
  expect(screen.getByTestId('card-allow')).toBeTruthy();
});

it('syncs the model after the OBJECT_PHOTOS grant too (the download waits for both consents; the sync itself checks them), not after the GEN grant', async () => {
  POST.mockReturnValue(ok({ type: 'OBJECT_PHOTOS', textVersion: 1, grantedAt: '2026-11-14T10:00:00Z', created: true }));
  const screen = await renderCard('OBJECT_PHOTOS');
  await fireEvent.press(screen.getByTestId('card-allow'));
  await waitFor(() => expect(screen.onGranted).toHaveBeenCalled());
  expect(syncDetectorModel).toHaveBeenCalledTimes(1);
  (syncDetectorModel as jest.Mock).mockClear();
  POST.mockReturnValue(ok({ type: 'OBJECT_PHOTOS_GEN', textVersion: 1, grantedAt: '2026-11-14T10:00:00Z', created: true }));
  const gen = await renderCard('OBJECT_PHOTOS_GEN');
  await fireEvent.press(gen.getByTestId('card-allow'));
  await waitFor(() => expect(gen.onGranted).toHaveBeenCalled());
  expect(syncDetectorModel).not.toHaveBeenCalled();
});

it('decline closes the card and sends nothing', async () => {
  const screen = await renderCard('DETECTOR');
  await fireEvent.press(screen.getByTestId('card-decline'));
  expect(screen.onDismiss).toHaveBeenCalled();
  expect(POST).not.toHaveBeenCalled();
});

it('disables both buttons while the grant runs and ignores a second tap', async () => {
  let resolve!: (value: unknown) => void;
  POST.mockReturnValue(new Promise((r) => { resolve = r; }));
  const screen = await renderCard('DETECTOR');
  await fireEvent.press(screen.getByTestId('card-allow'));
  await fireEvent.press(screen.getByTestId('card-allow'));
  expect(POST).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('card-decline').props.accessibilityState.disabled).toBe(true);
  await act(async () => {
    resolve({ data: { textVersion: 1, grantedAt: '2026-11-14T10:00:00Z' }, response: { ok: true, status: 200 } });
    await flush();
  });
});

it.each([
  ['NETWORK_ERROR', 0, 'No connection. Connect to the internet and try again.'],
  ['DETECTOR_DISABLED', 403, 'Object recognition is not enabled for this account.'],
  ['CONSENT_OUTDATED', 400, 'This consent text is not current in this app version. Update the app.'],
  ['VALIDATION_FAILED', 400, 'The consent could not be saved: the server did not accept the request. Update the app if it is out of date, then try again.'],
  ['CONSENT_TEXT_NOT_APPROVED', 400, 'This text is not approved yet; it cannot be used for now.'],
  ['PURGE_PENDING', 409, 'The earlier deletion is still running. Try again shortly.'],
  ['CONSENT_PREREQUISITE', 409, 'The previous consent is needed first.'],
  ['SOMETHING_ELSE', 500, 'The consent could not be saved. Try again.'],
])('maps the %s answer to a message, keeps the card open and allows a retry', async (code, status, message) => {
  POST.mockImplementation(() => status === 0 ? Promise.reject(new TypeError('Network request failed')) : fail(status, code));
  const screen = await renderCard('OBJECT_PHOTOS_GEN');
  await fireEvent.press(screen.getByTestId('card-allow'));
  await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
  expect(screen.onGranted).not.toHaveBeenCalled();
  // A refused text version is final (no grant button); every other failure, a rejected body (VALIDATION_FAILED) included, allows a retry.
  if (code === 'CONSENT_OUTDATED') expect(screen.queryByTestId('card-allow')).toBeNull();
  else expect(screen.getByTestId('card-allow').props.accessibilityState.disabled).toBe(false);
  if (code === 'DETECTOR_DISABLED' || code === 'CONSENT_PREREQUISITE') expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
});

it('asks for an app update, without a grant button, when the server needs a newer text', async () => {
  queryClient.setQueryData(['me'], { ...meBase, consentRequirements: { ...requirements, DETECTOR: 2 } });
  const screen = await renderCard('DETECTOR');
  expect(screen.getByTestId('card-update')).toBeTruthy();
  expect(screen.queryByTestId('card-allow')).toBeNull();
  expect(screen.getByTestId('card-decline')).toBeTruthy();
});

it('after the server refuses this text version for good, the grant button goes away', async () => {
  POST.mockReturnValue(fail(400, 'CONSENT_OUTDATED'));
  const screen = await renderCard('DETECTOR');
  await fireEvent.press(screen.getByTestId('card-allow'));
  await waitFor(() => expect(screen.getByTestId('card-update')).toBeTruthy());
  expect(screen.queryByTestId('card-allow')).toBeNull();
});
