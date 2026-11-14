import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { DetectorConsentSettings } from '../capture/DetectorConsentSettings';
import { purgeLocalForWithdrawal } from '../capture/detectorConsentPurge';
import { isWithdrawalInFlight } from '../capture/detectorState';
import i18n from '../i18n';

jest.mock('../api/client', () => ({ client: { POST: jest.fn() } }));
jest.mock('../capture/detectorConsentPurge', () => ({ purgeLocalForWithdrawal: jest.fn() }));
jest.mock('../capture/detectorModel', () => ({ syncDetectorModel: jest.fn() }));

const POST = client.POST as unknown as jest.Mock;
const requirements = { CAPTURE: 4, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 };
const row = (type: string, extra: Record<string, unknown> = {}) => ({ type, grantedAt: '2026-11-10T10:00:00Z', withdrawnAt: null, textVersion: 1, ...extra });
const meWith = (consents: unknown[], features = ['ROOM_DETECTOR']) => ({ features, entitlements: { captureEnabled: true }, consents, consentRequirements: requirements });
const ok = (data: unknown) => Promise.resolve({ data, response: { ok: true, status: 202 } });
const fail = (status: number, code: string) => Promise.resolve({ error: { statusCode: status, code, message: code }, response: { ok: false, status } });

const show = async (consents: unknown[], features?: string[]) => {
  const data = meWith(consents, features);
  queryClient.setQueryData(['me'], data);
  return render(<DetectorConsentSettings me={data as never} />);
};

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'c@test.local' } });
  (purgeLocalForWithdrawal as jest.Mock).mockResolvedValue(true);
  jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
});

it('renders nothing for an unflagged account', async () => {
  const screen = await show([row('DETECTOR')], []);
  expect(screen.queryByText('Object recognition')).toBeNull();
});

it('lists three rows (no TRAINING) with their state: given, grantable, and blocked by the prerequisite', async () => {
  const screen = await show([row('DETECTOR')]);
  expect(screen.getByLabelText(/Object recognition\. Given on .*, Withdraw/)).toBeTruthy();
  expect(screen.getByLabelText('Object photos. Not given, Allow')).toBeTruthy();
  // GEN needs OBJECT_PHOTOS first: no action.
  expect(screen.getByText('3D model generation')).toBeTruthy();
  expect(screen.queryByLabelText('3D model generation. Not given, Allow')).toBeNull();
  expect(screen.queryByText(/training/i)).toBeNull();
});

it('a row whose text was replaced asks for the person again; one beyond this build asks for an app update', async () => {
  const outdated = await show([row('DETECTOR', { textVersion: 0 })]);
  expect(outdated.getByText('Your consent is needed again for the new text')).toBeTruthy();
  queryClient.setQueryData(['me'], { ...meWith([]), consentRequirements: { ...requirements, DETECTOR: 2 } });
  const update = await render(<DetectorConsentSettings me={queryClient.getQueryData(['me']) as never} />);
  expect(update.getByText('Update the app')).toBeTruthy();
});

describe('withdrawal', () => {
  const open = async (consents: unknown[], rowLabel: RegExp | string) => {
    const screen = await show(consents);
    await fireEvent.press(screen.getByLabelText(rowLabel));
    return screen;
  };
  it('shows the verbatim T5 text of the type with Geri çek / Vazgeç', async () => {
    const screen = await open([row('DETECTOR')], /Object recognition\./);
    const dialog = within(screen.getByTestId('consent-withdraw-dialog'));
    expect(dialog.getByText('Nesne tanıma iznini geri çek?')).toBeTruthy();
    expect(dialog.getByText('Odalarına daha önce eklenen eşya kutuları kalır; istersen odadan silebilirsin. [Q4, L7]')).toBeTruthy();
    expect(dialog.getByText('Withdraw')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('consent-withdraw-cancel'));
    expect(purgeLocalForWithdrawal).not.toHaveBeenCalled();
    expect(POST).not.toHaveBeenCalled();
  });
  it.each([
    ['DETECTOR', /Object recognition\./, 'Nesne tanıma iznini geri çek?', 'DETECTOR,OBJECT_PHOTOS,OBJECT_PHOTOS_GEN'],
    ['OBJECT_PHOTOS', /Object photos\./, 'Nesne fotoğrafı iznini geri çek?', 'OBJECT_PHOTOS,OBJECT_PHOTOS_GEN'],
    ['OBJECT_PHOTOS_GEN', /3D model generation\./, '3B model iznini geri çek?', 'OBJECT_PHOTOS_GEN'],
  ] as const)('%s: marks the cache, calls the API, then purges the phone, then shows the T5 result', async (type, label, title, cascade) => {
    const order: string[] = [];
    const withdrawnInCache = () => (queryClient.getQueryData(['me']) as { consents: { type: string; withdrawnAt: string | null }[] }).consents.filter((c) => c.withdrawnAt).map((c) => c.type).sort().join(',');
    (purgeLocalForWithdrawal as jest.Mock).mockImplementation(async () => { order.push('purge'); return true; });
    POST.mockImplementation(() => { order.push(`api:${withdrawnInCache()}`); return ok({ purge: 'done' }); });
    const screen = await open([row('DETECTOR'), row('OBJECT_PHOTOS'), row('OBJECT_PHOTOS_GEN')], label);
    expect(within(screen.getByTestId('consent-withdraw-dialog')).getByText(title)).toBeTruthy();
    expect(within(screen.getByTestId('consent-withdraw-dialog')).getByText('TASLAK — avukat onayı gerekir.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
    await waitFor(() => expect(screen.getByTestId('consent-withdraw-result')).toBeTruthy());
    expect(purgeLocalForWithdrawal).toHaveBeenCalledWith('customer', type);
    expect(POST).toHaveBeenCalledWith('/api/v1/users/me/consents/{type}/withdraw', { params: { path: { type } } });
    // The cascade is already marked in the cache when the API call runs (a running upload stops first); the phone purge follows the answer.
    expect(order).toEqual([`api:${cascade.split(',').sort().join(',')}`, 'purge']);
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
    expect(screen.getByText("İznin geri çekildi. Silme işlemi başlatıldı; Renoda'daki dosyaların silindi.")).toBeTruthy();
  });
  it('pending: shows the verbatim T5 retry message', async () => {
    POST.mockReturnValue(ok({ purge: 'pending' }));
    const screen = await open([row('DETECTOR')], /Object recognition\./);
    await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
    await waitFor(() => expect(screen.getByText('İznin geri çekildi. Bazı dosyalar şu an silinemedi; kısa süre içinde yeniden denenecek.')).toBeTruthy());
  });
  it('an API failure keeps the dialog for a retry, leaves the phone data alone and refetches /me (no snapshot restore)', async () => {
    POST.mockReturnValue(fail(500, 'BOOM'));
    const screen = await open([row('DETECTOR')], /Object recognition\./);
    await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
    await waitFor(() => expect(screen.getByText('The consent could not be withdrawn. Try again.')).toBeTruthy());
    expect(screen.getByTestId('consent-withdraw-dialog')).toBeTruthy();
    expect(purgeLocalForWithdrawal).not.toHaveBeenCalled();
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
    expect(screen.queryByTestId('consent-withdraw-result')).toBeNull();
    expect(isWithdrawalInFlight()).toBe(false);
  });
  it('a sign-out during the API call stops before the phone purge', async () => {
    POST.mockImplementation(async () => {
      useSession.setState({ principal: { id: 'other', role: 'END_USER', email: 'o@test.local' } });
      return { data: { purge: 'done' }, response: { ok: true, status: 202 } };
    });
    const screen = await open([row('DETECTOR')], /Object recognition\./);
    await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(purgeLocalForWithdrawal).not.toHaveBeenCalled();
  });
  it('an outdated active row can still be withdrawn', async () => {
    const screen = await open([row('DETECTOR', { textVersion: 0 })], /Object recognition\./);
    expect(screen.getByTestId('consent-withdraw-dialog')).toBeTruthy();
  });
});

it('grants a missing consent from the same card the capture screen uses', async () => {
  POST.mockReturnValue(ok({ type: 'OBJECT_PHOTOS', textVersion: 1, grantedAt: '2026-11-14T10:00:00Z', created: true }));
  const screen = await show([row('DETECTOR')]);
  await fireEvent.press(screen.getByLabelText('Object photos. Not given, Allow'));
  await fireEvent.press(screen.getByTestId('consent-settings-card-allow'));
  await waitFor(() => expect(POST).toHaveBeenCalledWith('/api/v1/users/me/consents/{type}', expect.objectContaining({ params: { path: { type: 'OBJECT_PHOTOS' } } })));
});
