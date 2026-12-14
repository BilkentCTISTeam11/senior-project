import AsyncStorage from '@react-native-async-storage/async-storage';
import { LEGAL_INDEX, getLegalDocument } from '@keyif/legal';
import type * as ReactModule from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { RoleMore } from '../account/RoleMore';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import i18n from '../i18n';
import { ConsentCard } from '../legal/ConsentCard';
import { legalText } from '../legal/documents';
import { markdownBlocks, markdownSpans } from '../legal/markdownBlocks';
import {
  activeObjectCaptureGrant, CONSENT_WAIT_MS, currentObjectCaptureGrant, objectCaptureConsentState, objectCaptureGrantKnowledge,
  readObjectCaptureDecline, sameGrant,
} from '../objectCapture/consent';
import { evidenceIdle, evidenceInFlight, flushEvidence, purgeLocalEvidence } from '../objectCapture/evidenceUpload';
import * as capture from '../objectCapture/objectCapture';
import type { StoredObjectCapture } from '../objectCapture/objectCapture';
import type { ScanProduct } from '../objectCapture/model';
import { daysLeft, ObjectCaptureScanScreen } from '../objectCapture/ScanScreen';
import { uploadObjectCapture } from '../objectCapture/upload';
// OC-19: the scan is behind its build flag (off by default); these tests run the test stack's build with it on.
process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1';

// OC-06 06b: the consent text lookup and renderer, the consent step of the scan flow, and the withdrawal row of the More tab.

type Consent = { type: string; grantedAt: string; withdrawnAt: string | null; textVersion: number | null };
const mockPrincipal = { id: 'user', role: 'VENDOR_USER', vendorId: 'vendor', email: 'store@example.com' };
type Account = { name: string; email: string; consents: Consent[]; objectCaptureConsent: { enabled: boolean; grantable: boolean; latest: number; required: number } };
const mockAccountData: Account = { name: 'Store Owner', email: 'store@example.com', consents: [], objectCaptureConsent: { enabled: true, grantable: true, latest: 1, required: 1 } };
// `data` is undefined while the account is loading, or when /users/me failed and nothing is cached (`isError`).
const mockAccount: { data: Account | undefined; isError: boolean; refetch: jest.Mock } = { data: mockAccountData, isError: false, refetch: jest.fn() };
const mockProduct: ScanProduct = { id: '00000000-0000-4000-8000-000000000002', name: 'Chair', thumbnailUrl: null, asset: null };
const mockProducts = { data: { pages: [{ items: [mockProduct], page: 1, pageSize: 30, total: 1 }] }, isPending: false, isError: false,
  hasNextPage: false, isFetchingNextPage: false, fetchNextPage: jest.fn(), refetch: jest.fn() };
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null),
  useNavigation: () => ({ dispatch: jest.fn() }),
  useLocalSearchParams: () => ({}),
  useFocusEffect: (callback: () => (() => void)) => jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback]),
}));
jest.mock('../auth/session', () => {
  const state = () => ({ status: 'authenticated', principal: mockPrincipal, logout: jest.fn() });
  return { useSession: Object.assign((selector: (value: ReturnType<typeof state>) => unknown) => selector(state()), { getState: state }) };
});
jest.mock('../api/client', () => ({ useMe: () => mockAccount, client: { POST: jest.fn(), GET: jest.fn() } }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn(), fetchQuery: jest.fn(), setQueryData: jest.fn() } }));
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: { id: 'vendor', status: 'APPROVED' } }) }));
jest.mock('../objectCapture/products.api', () => ({ useScanProducts: () => mockProducts, loadScanAsset: jest.fn() }));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
jest.mock('../objectCapture/upload', () => ({ ...jest.requireActual('../objectCapture/upload'), uploadObjectCapture: jest.fn(), recoverSentUpload: jest.fn() }));
jest.mock('../objectCapture/objectCapture', () => ({
  ...jest.requireActual('../objectCapture/objectCapture'), getObjectCaptureSupport: jest.fn(),
  listObjectCaptures: jest.fn(), startObjectCapture: jest.fn(), reconstructObject: jest.fn(), reconstructObjectWithEvidence: jest.fn(),
  removeObjectCaptureEvidence: jest.fn(), cancelReconstruction: jest.fn(), discardObjectCapture: jest.fn(), useObjectReconstructionProgress: () => 0,
}));
jest.mock('../objectCapture/useEvidenceOutbox', () => ({ useEvidenceOutbox: () => null }));
jest.mock('../objectCapture/evidenceUpload', () => ({ flushEvidence: jest.fn(async () => {}), evidenceIdle: jest.fn(async () => true), evidenceInFlight: jest.fn(() => null), purgeLocalEvidence: jest.fn(async () => {}) }));
jest.mock('../product/ar', () => ({ viewInAR: jest.fn(), cancelARQuickLook: jest.fn(), arErrorKey: () => 'ar.errors.interrupted' }));

const captureId = '00000000-0000-4000-8000-000000000001';
const frames = [{ uri: 'file:///c/Evidence/00.jpg', bytes: 300_000 }, { uri: 'file:///c/Evidence/01.jpg', bytes: 310_000 }];
const model = { uri: 'file:///c/Models/model.usdz', bytes: 2_097_152 };
const grantedAt = '2026-11-14T09:00:00.000Z';
const grantRow = (overrides: Partial<Consent> = {}): Consent => ({ type: 'OBJECT_CAPTURE', grantedAt, withdrawnAt: null, textVersion: 1, ...overrides });
const owned = (userId: string, at = grantedAt) => ({ evidenceUserId: userId, evidenceConsentVersion: '1', evidenceGrantedAt: at });
const index = (locale: string, version = 1) => LEGAL_INDEX.find((entry) => entry.type === 'OBJECT_CAPTURE' && entry.version === version && entry.locale === locale)!;
const originalOS = Platform.OS;
const wrap = (screen: React.ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{screen}</SafeAreaProvider>;

beforeEach(async () => {
  jest.clearAllMocks(); jest.useRealTimers(); await AsyncStorage.clear();
  mockAccount.data = mockAccountData; mockAccount.isError = false;
  jest.mocked(evidenceIdle).mockResolvedValue(true);
  jest.mocked(evidenceInFlight).mockReturnValue(null);
  jest.mocked(flushEvidence).mockResolvedValue(undefined);
  jest.mocked(purgeLocalEvidence).mockResolvedValue(undefined);
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  await i18n.changeLanguage('en');
  mockPrincipal.id = 'user'; mockPrincipal.role = 'VENDOR_USER';
  mockAccountData.consents = [];
  mockAccountData.objectCaptureConsent = { enabled: true, grantable: true, latest: 1, required: 1 };
  jest.mocked(capture.getObjectCaptureSupport).mockReturnValue('supported');
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([]);
  jest.mocked(capture.startObjectCapture).mockResolvedValue({ captureId, imageCount: 24 });
  jest.mocked(capture.reconstructObject).mockResolvedValue(model);
  jest.mocked(capture.reconstructObjectWithEvidence).mockResolvedValue({ ...model, evidence: frames, ...owned('user') });
  jest.mocked(capture.removeObjectCaptureEvidence).mockResolvedValue(undefined);
  jest.mocked(uploadObjectCapture).mockReturnValue({ promise: new Promise(() => {}), cancel: jest.fn() });
  jest.mocked(client.POST).mockResolvedValue({ response: { ok: true }, data: { created: true, grantedAt: '2026-11-14T09:00:00.000Z', textVersion: 1 } } as never);
  // The grant is on the server: the refreshed account carries it.
  jest.mocked(queryClient.invalidateQueries).mockImplementation(async () => {});
});
afterEach(() => Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS }));

describe('consent state', () => {
  const me = (consents: Consent[], flags: Partial<Account['objectCaptureConsent']> = {}) => ({
    consents, objectCaptureConsent: { enabled: true, grantable: true, latest: 2, required: 2, ...flags },
  });
  it('finds the newest active grant and accepts it only from the required version up', () => {
    const account = me([grantRow({ textVersion: 1 }), grantRow({ textVersion: 2, withdrawnAt: '2026-11-14T10:00:00Z' }), grantRow({ type: 'CAPTURE', textVersion: 9 })]);
    expect(activeObjectCaptureGrant(account)).toEqual({ textVersion: 1, grantedAt: '2026-11-14T09:00:00.000Z' });
    expect(currentObjectCaptureGrant(account)).toBeNull();
    expect(currentObjectCaptureGrant(me([grantRow({ textVersion: 1 })], { required: 1 }))).toEqual({ textVersion: 1, grantedAt });
    expect(objectCaptureGrantKnowledge(account)).toBe('none');
    expect(objectCaptureGrantKnowledge(me([grantRow({ textVersion: 2 })]))).toEqual({ textVersion: 2, grantedAt });
    // Not loaded, or a server that does not send the field: unknown, which never deletes anything.
    expect(objectCaptureGrantKnowledge(undefined)).toBe('unknown');
    expect(objectCaptureGrantKnowledge({ consents: [] } as never)).toBe('unknown');
    expect(sameGrant(grantedAt, '2026-11-14T09:00:00Z')).toBe(true);
    expect(sameGrant(grantedAt, '2026-11-14T12:00:00.000Z')).toBe(false);
    expect(sameGrant(undefined, undefined)).toBe(false);
    expect(activeObjectCaptureGrant(undefined)).toBeNull();
  });
  it('asks before the first scan, and again when the required version is above the granted one', () => {
    expect(objectCaptureConsentState(me([]), null, true)).toBe('ask');
    expect(objectCaptureConsentState(me([grantRow({ textVersion: 1 })]), null, true)).toBe('ask');
    expect(objectCaptureConsentState(me([grantRow({ textVersion: 2 })]), null, true)).toBe('granted');
  });
  it('C2: the server\'s state decides when it is sent: OUTDATED asks again whatever the version, CURRENT is granted', () => {
    const latest = [grantRow({ textVersion: 2 })];
    expect(objectCaptureConsentState(me(latest, { scanFrames: 'OUTDATED' } as never), null, true)).toBe('ask');
    expect(currentObjectCaptureGrant(me(latest, { scanFrames: 'OUTDATED' } as never))).toBeNull();
    expect(objectCaptureGrantKnowledge(me(latest, { scanFrames: 'OUTDATED' } as never))).toBe('none');
    expect(objectCaptureConsentState(me(latest, { scanFrames: 'NONE' } as never), null, true)).toBe('ask');
    expect(objectCaptureConsentState(me(latest, { scanFrames: 'CURRENT' } as never), null, true)).toBe('granted');
    // CURRENT from the server stands even where the version alone would not have counted it.
    expect(currentObjectCaptureGrant(me([grantRow({ textVersion: 1 })], { scanFrames: 'CURRENT' } as never))).toEqual({ textVersion: 1, grantedAt });
    // An unknown value (a newer server) is not trusted: the version alone decides, as for a server without the field.
    expect(objectCaptureConsentState(me(latest, { scanFrames: 'SOMETHING' } as never), null, true)).toBe('granted');
  });
  it('remembers a decline for its text version only', () => {
    expect(objectCaptureConsentState(me([]), 2, true)).toBe('declined');
    expect(objectCaptureConsentState(me([]), 1, true)).toBe('ask');
  });
  it('is off while the feature is dark, for an older server, or when this build lacks the text', () => {
    expect(objectCaptureConsentState(me([], { enabled: false }), null, true)).toBe('off');
    expect(objectCaptureConsentState(me([], { grantable: false }), null, true)).toBe('off');
    expect(objectCaptureConsentState(me([grantRow({ textVersion: 2 })], { grantable: false }), null, true)).toBe('off');
    expect(objectCaptureConsentState(undefined, null, true)).toBe('off');
    expect(objectCaptureConsentState({ consents: [] } as never, null, true)).toBe('off');
    expect(objectCaptureConsentState(me([]), null, false)).toBe('off');
  });
});

describe('legal text lookup', () => {
  it('returns the entry of the app language with the index hash of that entry', () => {
    for (const locale of ['tr', 'en'] as const) {
      const text = legalText('OBJECT_CAPTURE', 1, locale)!;
      expect(text).toMatchObject({ version: 1, locale, sha256: index(locale).sha256, draft: index(locale).draft });
      expect(text.markdown).toBe(getLegalDocument('OBJECT_CAPTURE', 1, locale)!.markdown);
    }
    expect(legalText('OBJECT_CAPTURE', 1, 'en-GB')!.locale).toBe('en');
  });
  it('falls back to Turkish, with the Turkish hash and locale, when the language has no document', () => {
    expect(legalText('PRIVACY', 1, 'en')).toMatchObject({ locale: 'tr', sha256: LEGAL_INDEX.find((entry) => entry.type === 'PRIVACY' && entry.locale === 'tr')!.sha256 });
    expect(legalText('OBJECT_CAPTURE', 1, 'de')!.locale).toBe('tr');
  });
  it('is null for a version this build does not hold', () => {
    expect(legalText('OBJECT_CAPTURE', 99, 'tr')).toBeNull();
  });
});

describe('markdown', () => {
  it('reads headings, paragraphs, nested list items and bold or code spans', () => {
    expect(markdownBlocks('# Title\n\nA paragraph\nover two lines.\n\n- **Bold:** item\n  - nested `code`\n- wrapped\n  line')).toEqual([
      { kind: 'heading', level: 1, spans: [{ text: 'Title' }] },
      { kind: 'paragraph', spans: [{ text: 'A paragraph over two lines.' }] },
      { kind: 'item', depth: 0, spans: [{ text: 'Bold:', bold: true }, { text: ' item' }] },
      { kind: 'item', depth: 1, spans: [{ text: 'nested ' }, { text: 'code', code: true }] },
      { kind: 'item', depth: 0, spans: [{ text: 'wrapped' }, { text: ' line' }] },
    ]);
    expect(markdownSpans('a * b ** c')).toEqual([{ text: 'a * b ** c' }]);
  });
  it.each(LEGAL_INDEX.map((entry) => [entry.type, entry.locale, entry.version] as const))('drops no word of %s (%s) v%s', (type, locale, version) => {
    const markdown = getLegalDocument(type, version, locale)!.markdown;
    const words = (value: string) => value.replace(/\*\*|`/g, '').replace(/^#+\s|^\s*-\s/gm, ' ').split(/\s+/).filter(Boolean);
    const shown = markdownBlocks(markdown).map((block) => block.spans.map((span) => span.text).join('')).join(' ');
    expect(words(shown)).toEqual(words(markdown));
  });
});

describe('ConsentCard', () => {
  it('shows the text as it is, marks a draft, and enables the grant only after the box is ticked', async () => {
    const text = legalText('OBJECT_CAPTURE', 1, 'en')!;
    const onGrant = jest.fn(), onDecline = jest.fn();
    const screen = await render(<ConsentCard text={text} busy={false} error={null} onGrant={onGrant} onDecline={onDecline}
      labels={{ checkbox: 'I allow', grant: 'Allow', decline: 'Without', draft: 'Draft text' }} />);
    expect(screen.getByRole('header', { name: 'Scan photos (optional)' })).toBeTruthy();
    expect(screen.getByText('Draft text')).toBeTruthy();
    const grant = screen.getByRole('button', { name: 'Allow' });
    expect(grant.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(grant); expect(onGrant).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('checkbox', { name: 'I allow' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Allow' })); expect(onGrant).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Without' })); expect(onDecline).toHaveBeenCalledTimes(1);
  });
});

describe('the consent step of the scan flow', () => {
  const choose = async () => {
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    const select = i18n.t('objectCapture.flow.selectProduct', { name: 'Chair' });
    await waitFor(() => expect(screen.getByRole('button', { name: select })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: select }));
    return screen;
  };
  it('asks before the first scan and grants exactly the text that was shown', async () => {
    jest.mocked(queryClient.invalidateQueries).mockImplementation(async () => { mockAccountData.consents = [grantRow()]; });
    const screen = await choose();
    await waitFor(() => expect(screen.getByTestId('object-capture-consent')).toBeTruthy());
    expect(screen.getByRole('header', { name: 'Scan photos' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start product scan' })).toBeNull();
    await fireEvent.press(screen.getByRole('checkbox', { name: i18n.t('objectCapture.consent.checkbox') }));
    await fireEvent.press(screen.getByRole('button', { name: 'Allow and continue' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    expect(client.POST).toHaveBeenCalledTimes(1);
    expect(client.POST).toHaveBeenCalledWith('/api/v1/vendor/consents/object-capture/grant',
      { body: { textVersion: 1, textSha256: index('en').sha256, locale: 'en', client: 'mobile' } });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
    // The grant goes into the cached account before the refetch, so a failed refetch does not lose it.
    const [key, update] = jest.mocked(queryClient.setQueryData).mock.calls[0]! as unknown as [unknown, (me: Account | undefined) => Account | undefined];
    expect(key).toEqual(['me']);
    expect(jest.mocked(queryClient.setQueryData).mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(queryClient.invalidateQueries).mock.invocationCallOrder[0]!);
    expect(update(undefined)).toBeUndefined();
    const stale = grantRow({ grantedAt: '2026-01-01T00:00:00.000Z' }), withdrawn = grantRow({ withdrawnAt: '2026-02-01T00:00:00.000Z' });
    expect(update({ ...mockAccountData, consents: [stale, withdrawn, grantRow({ type: 'CAPTURE' })] })!.consents)
      .toEqual([withdrawn, grantRow({ type: 'CAPTURE' }), grantRow()]);

    // With the grant, the reconstruction selects frames for this user and the upload carries them.
    await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.reconstructObjectWithEvidence).toHaveBeenCalledWith(captureId, { userId: 'user', consentVersion: 1, grantedAt });
    expect(capture.reconstructObject).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0]).toMatchObject({ captureId, evidence: { userId: 'user', consentVersion: 1, grantedAt, frames: 2 } });
  });
  it('sends the Turkish text’s hash and locale when the app is in Turkish', async () => {
    await i18n.changeLanguage('tr');
    const screen = await choose();
    await waitFor(() => expect(screen.getByTestId('object-capture-consent')).toBeTruthy());
    await fireEvent.press(screen.getByRole('checkbox', { name: i18n.t('objectCapture.consent.checkbox') }));
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('objectCapture.consent.grant') }));
    await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/vendor/consents/object-capture/grant',
      { body: { textVersion: 1, textSha256: index('tr').sha256, locale: 'tr', client: 'mobile' } }));
  });
  it.each(['en', 'tr'] as const)('with a newer text (latest 2, required 1) grants version 2 with its own hash, and a version 1 grant is not asked again (%s)', async (locale) => {
    await i18n.changeLanguage(locale);
    mockAccountData.objectCaptureConsent = { enabled: true, grantable: true, latest: 2, required: 1 };
    expect(index(locale, 2).sha256).not.toBe(index(locale, 1).sha256);
    const screen = await choose();
    await waitFor(() => expect(screen.getByTestId('object-capture-consent')).toBeTruthy());
    await fireEvent.press(screen.getByRole('checkbox', { name: i18n.t('objectCapture.consent.checkbox') }));
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('objectCapture.consent.grant') }));
    await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/vendor/consents/object-capture/grant',
      { body: { textVersion: 2, textSha256: index(locale, 2).sha256, locale, client: 'mobile' } }));
    await screen.unmount();

    // An account that holds only a version 1 grant meets the required version: granted, no step, frames under that grant.
    jest.clearAllMocks();
    mockAccountData.consents = [grantRow({ textVersion: 1 })];
    expect(objectCaptureConsentState(mockAccountData, null, true)).toBe('granted');
    const granted = await choose();
    await waitFor(() => expect(granted.getByRole('button', { name: i18n.t('objectCapture.flow.start') })).toBeTruthy());
    expect(granted.queryByTestId('object-capture-consent')).toBeNull();
    await fireEvent.press(granted.getByRole('button', { name: i18n.t('objectCapture.flow.start') }));
    await waitFor(() => expect(capture.reconstructObjectWithEvidence).toHaveBeenCalledWith(captureId, { userId: 'user', consentVersion: 1, grantedAt }));
    expect(client.POST).not.toHaveBeenCalled();
  });
  it('declining is an equal choice: the scan goes on without frames, and the choice is remembered for this user and version', async () => {
    const screen = await choose();
    await waitFor(() => expect(screen.getByTestId('object-capture-consent')).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Continue without allowing' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    expect(client.POST).not.toHaveBeenCalled();
    expect(await readObjectCaptureDecline('user')).toBe(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.reconstructObject).toHaveBeenCalledWith(captureId);
    expect(capture.reconstructObjectWithEvidence).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0].evidence).toBeUndefined();
    await screen.unmount();

    // The next scan does not ask again; another user of the phone, or a new text version, is asked.
    const again = await choose();
    await waitFor(() => expect(again.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    expect(again.queryByTestId('object-capture-consent')).toBeNull();
    await again.unmount();
    mockAccountData.objectCaptureConsent = { enabled: true, grantable: true, latest: 99, required: 99 };
    const newer = await choose();
    // This build holds no version 99 text, so there is nothing to show: the step is skipped, not failed.
    await waitFor(() => expect(newer.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    await newer.unmount();
    mockAccountData.objectCaptureConsent = { enabled: true, grantable: true, latest: 1, required: 1 };
    mockPrincipal.id = 'second-user';
    const other = await choose();
    await waitFor(() => expect(other.getByTestId('object-capture-consent')).toBeTruthy());
  });
  it('keeps the step and offers both choices when the grant fails', async () => {
    jest.mocked(client.POST).mockResolvedValue({ response: { ok: false, status: 400 }, error: { statusCode: 400, code: 'CONSENT_TEXT_NOT_APPROVED', message: 'x' } } as never);
    const screen = await choose();
    await waitFor(() => expect(screen.getByTestId('object-capture-consent')).toBeTruthy());
    await fireEvent.press(screen.getByRole('checkbox', { name: i18n.t('objectCapture.consent.checkbox') }));
    await fireEvent.press(screen.getByRole('button', { name: 'Allow and continue' }));
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.consent.grantFailed'))).toBeTruthy());
    expect(screen.getByTestId('object-capture-consent')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue without allowing' })).toBeTruthy();
  });
  it.each([['evidence storage is off', { enabled: false }], ['the text is not grantable', { grantable: false }]])('shows no step and selects no frames while %s', async (_name, flags) => {
    mockAccountData.objectCaptureConsent = { enabled: true, grantable: true, latest: 1, required: 1, ...flags };
    mockAccountData.consents = [grantRow()];
    const screen = await choose();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    expect(screen.queryByTestId('object-capture-consent')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.reconstructObjectWithEvidence).not.toHaveBeenCalled();
  });
  it('deletes another user’s frames when their capture is resumed, and sends the model without them', async () => {
    const saved: StoredObjectCapture = { captureId, imageCount: 0, hasModel: true, bytes: model.bytes, createdAt: '2026-11-14T10:00:00Z',
      meta: { productId: mockProduct.id, productName: 'Chair', vendorId: 'vendor', ...owned('first-user') },
      evidenceCount: 2, evidence: frames };
    jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved]);
    // The signed-in user declined; the native side still reports the first user's frames.
    await AsyncStorage.setItem('keyif.object-capture.consent-declined.user', '1');
    jest.mocked(capture.reconstructObject).mockResolvedValue({ ...model, evidence: frames, ...owned('first-user') });
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.removeObjectCaptureEvidence).toHaveBeenCalledWith(captureId);
    await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0].evidence).toBeUndefined();
  });
  it('keeps a consenting user’s own frames on resume', async () => {
    mockAccountData.consents = [grantRow()];
    const saved: StoredObjectCapture = { captureId, imageCount: 0, hasModel: true, bytes: model.bytes, createdAt: '2026-11-14T10:00:00Z',
      meta: { productId: mockProduct.id, productName: 'Chair', vendorId: 'vendor', ...owned('user') },
      evidenceCount: 2, evidence: frames };
    jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved]);
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.removeObjectCaptureEvidence).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0].evidence).toEqual({ userId: 'user', consentVersion: 1, grantedAt, frames: 2 });
  });
  it('does not offer a capture whose model is sent and whose frames still wait, and removes orphaned frames', async () => {
    const waiting = '00000000-0000-4000-8000-00000000000a', orphan = '00000000-0000-4000-8000-00000000000b';
    const trimmed = (id: string): StoredObjectCapture => ({ captureId: id, imageCount: 0, hasModel: false, bytes: 600_000, createdAt: '2026-11-14T10:00:00Z',
      meta: { productId: mockProduct.id, productName: 'Chair', vendorId: 'vendor', ...owned('user') }, evidenceCount: 2, evidence: frames });
    await AsyncStorage.setItem(`keyif.object-capture.uploaded.${waiting}`, JSON.stringify({ assetId: '00000000-0000-4000-8000-000000000003', productId: mockProduct.id,
      evidence: { state: 'PENDING', attempts: 2, firstAt: Date.now(), userId: 'user', consentVersion: 1, grantedAt } }));
    jest.mocked(capture.listObjectCaptures).mockResolvedValue([trimmed(waiting), trimmed(orphan)]);
    jest.mocked(capture.discardObjectCapture).mockResolvedValue(undefined);
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Select product: Chair' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Continue scanning Chair' })).toBeNull();
    expect(capture.discardObjectCapture).toHaveBeenCalledTimes(1);
    expect(capture.discardObjectCapture).toHaveBeenCalledWith(orphan);
    expect(await AsyncStorage.getItem(`keyif.object-capture.uploaded.${waiting}`)).not.toBeNull();
    expect(flushEvidence).toHaveBeenCalledTimes(1);
  });
  const ownCapture = (at = grantedAt): StoredObjectCapture => ({ captureId, imageCount: 0, hasModel: true, bytes: model.bytes, createdAt: '2026-11-14T10:00:00Z',
    meta: { productId: mockProduct.id, productName: 'Chair', vendorId: 'vendor', ...owned('user', at) }, evidenceCount: 2, evidence: frames });
  const resumeOwn = async (at = grantedAt) => {
    jest.mocked(capture.listObjectCaptures).mockResolvedValue([ownCapture(at)]);
    jest.mocked(capture.reconstructObject).mockResolvedValue({ ...model, evidence: frames, ...owned('user', at) });
    jest.mocked(capture.reconstructObjectWithEvidence).mockResolvedValue({ ...model, evidence: frames, ...owned('user', at) });
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
    return screen;
  };
  it('resume while me is pending or errored keeps the frames', async () => {
    // Pending: the resume is held, nothing is deleted; after the wait the scan goes on as if the feature were off.
    jest.useFakeTimers();
    mockAccount.data = undefined;
    const pending = await resumeOwn();
    expect(pending.getByRole('button', { name: 'Continue scanning Chair' }).props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await fireEvent.press(pending.getByRole('button', { name: 'Continue scanning Chair' }));
    expect(capture.reconstructObject).not.toHaveBeenCalled();
    await act(async () => { await jest.advanceTimersByTimeAsync(CONSENT_WAIT_MS + 1); });
    await fireEvent.press(pending.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(pending.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.removeObjectCaptureEvidence).not.toHaveBeenCalled();
    expect(capture.reconstructObject).toHaveBeenCalledWith(captureId);
    // The frames travel with the model; the outbox asks the server about the grant before it sends them.
    await fireEvent.press(pending.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0].evidence).toEqual({ userId: 'user', consentVersion: 1, grantedAt, frames: 2 });
    await pending.unmount();
    jest.useRealTimers(); jest.clearAllMocks();

    // Errored with nothing cached: no wait, and still nothing is deleted.
    mockAccount.isError = true;
    const errored = await resumeOwn();
    await waitFor(() => expect(errored.getByRole('button', { name: 'Continue scanning Chair' }).props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(errored.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(errored.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.removeObjectCaptureEvidence).not.toHaveBeenCalled();
    await fireEvent.press(errored.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0].evidence).toEqual({ userId: 'user', consentVersion: 1, grantedAt, frames: 2 });
  });
  it('keeps the frames when the server says nothing about the consent (an older server)', async () => {
    mockAccount.data = { name: 'Store Owner', email: 'store@example.com', consents: [] } as unknown as Account;
    const screen = await resumeOwn();
    await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.removeObjectCaptureEvidence).not.toHaveBeenCalled();
  });
  it.each([
    ['the account is loaded and holds no grant', [] as Consent[]],
    ['the grant was withdrawn and given again since', [grantRow({ grantedAt: '2026-11-14T12:00:00.000Z' })]],
  ])('deletes the user’s own frames on resume only on a positive answer: %s', async (_name, consents) => {
    mockAccountData.consents = consents;
    await AsyncStorage.setItem('keyif.object-capture.consent-declined.user', '1');
    const screen = await resumeOwn();
    await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.removeObjectCaptureEvidence).toHaveBeenCalledWith(captureId);
    await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0].evidence).toBeUndefined();
  });
  it('goes on without the consent step when there is no answer about it after three seconds', async () => {
    jest.useFakeTimers();
    mockAccount.data = undefined;
    const screen = await choose();
    expect(screen.queryByRole('button', { name: 'Start product scan' })).toBeNull();
    await act(async () => { await jest.advanceTimersByTimeAsync(CONSENT_WAIT_MS + 1); });
    expect(screen.getByRole('button', { name: 'Start product scan' })).toBeTruthy();
    await screen.unmount();
  });
  it('one slow answer does not switch the consent off for good: the step comes back when the account is read', async () => {
    jest.useFakeTimers();
    mockAccount.data = undefined;
    const screen = await choose();
    await act(async () => { await jest.advanceTimersByTimeAsync(CONSENT_WAIT_MS + 1); });
    expect(screen.getByRole('button', { name: 'Start product scan' })).toBeTruthy();
    mockAccount.data = mockAccountData;
    await screen.rerender(wrap(<ObjectCaptureScanScreen />));
    await act(async () => { await jest.advanceTimersByTimeAsync(1); });
    expect(screen.getByTestId('object-capture-consent')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start product scan' })).toBeNull();
  });
  it('lists the saved captures only after a running outbox flush is done', async () => {
    let idle!: (settled: boolean) => void;
    jest.mocked(evidenceIdle).mockReturnValue(new Promise((resolve) => { idle = resolve; }));
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    expect(capture.listObjectCaptures).not.toHaveBeenCalled();
    await act(async () => { idle(true); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Select product: Chair' })).toBeTruthy());
    expect(capture.listObjectCaptures).toHaveBeenCalledTimes(1);
  });
  it('a flush that never settles does not keep the scan screen loading', async () => {
    // The wait gave up (`false`): the flush still sends one capture's frames and has finished another since the list.
    const sending = '00000000-0000-4000-8000-00000000000a', finished = '00000000-0000-4000-8000-00000000000b';
    const withModel = (id: string): StoredObjectCapture => ({ ...ownCapture(), captureId: id });
    jest.mocked(evidenceIdle).mockResolvedValue(false);
    jest.mocked(evidenceInFlight).mockReturnValue(sending);
    jest.mocked(capture.listObjectCaptures)
      .mockResolvedValueOnce([withModel(sending), withModel(finished), ownCapture()])
      .mockResolvedValue([withModel(sending), ownCapture()]);
    mockAccountData.consents = [grantRow()];
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Continue scanning Chair' })).toHaveLength(1));
    // Only the capture the flush does not touch is offered; nothing was deleted from here.
    expect(screen.getAllByRole('button', { name: /^Discard saved scan/ })).toHaveLength(1);
    expect(capture.discardObjectCapture).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.reconstructObjectWithEvidence).toHaveBeenCalledWith(captureId, { userId: 'user', consentVersion: 1, grantedAt });
  });
  it('tells on an unfinished capture in how many days it will be deleted', async () => {
    const now = Date.parse('2026-11-14T12:00:00Z');
    expect(daysLeft('2026-11-14T12:00:00Z', now)).toBe(14);
    expect(daysLeft('2026-11-04T11:00:00Z', now)).toBe(4);
    expect(daysLeft('2026-11-01T11:00:00Z', now)).toBe(1);
    expect(daysLeft('2026-10-01T11:00:00Z', now)).toBe(1);
    expect(daysLeft('2026-12-01T11:00:00Z', now)).toBe(14);
    expect(daysLeft('not a date', now)).toBe(14);
    jest.useFakeTimers({ now, doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'nextTick', 'queueMicrotask'] });
    mockAccountData.consents = [grantRow()];
    const screen = await resumeOwn();
    expect(screen.getByText('This unfinished scan will be deleted in 14 days.')).toBeTruthy();
    await screen.unmount();
    await i18n.changeLanguage('tr');
    jest.mocked(capture.listObjectCaptures).mockResolvedValue([{ ...ownCapture(), createdAt: '2026-11-01T11:00:00Z' }]);
    const turkish = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(turkish.getByText('Bu tamamlanmamış tarama 1 gün içinde silinecek.')).toBeTruthy());
  });

});

describe('the scan photos row of the More tab', () => {
  it('is hidden while the feature is dark and nothing is granted, and for other roles', async () => {
    mockAccountData.objectCaptureConsent = { enabled: false, grantable: false, latest: 1, required: 1 };
    const screen = await render(wrap(<RoleMore />));
    expect(screen.queryByText('Scan photos consent')).toBeNull();
    await screen.unmount();
    mockAccountData.objectCaptureConsent = { enabled: true, grantable: true, latest: 1, required: 1 };
    mockAccountData.consents = [grantRow()];
    mockPrincipal.role = 'ADMIN';
    const admin = await render(wrap(<RoleMore />));
    expect(admin.queryByText('Scan photos consent')).toBeNull();
  });
  it('lets a vendor who went on without consent give it later: the row opens the consent card', async () => {
    await AsyncStorage.setItem('keyif.object-capture.consent-declined.user', '1');
    const screen = await render(wrap(<RoleMore />));
    expect(screen.getByText(i18n.t('objectCapture.consent.rowOff'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Withdraw/ })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /^Scan photos consent/ }));
    expect(screen.getByTestId('more-consent')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Scan photos (optional)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Allow' }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByRole('checkbox', { name: i18n.t('objectCapture.consent.checkbox') }));
    await fireEvent.press(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(screen.queryByTestId('more-consent')).toBeNull());
    expect(client.POST).toHaveBeenCalledWith('/api/v1/vendor/consents/object-capture/grant',
      { body: { textVersion: 1, textSha256: index('en').sha256, locale: 'en', client: 'mobile' } });
    // The earlier "continue without" is forgotten: the grant is the newer answer.
    expect(await readObjectCaptureDecline('user')).toBeNull();
  });
  it('keeps the card open with the error when the grant is refused, and closes it on Cancel without a grant', async () => {
    jest.mocked(client.POST).mockResolvedValue({ response: { ok: false, status: 400 }, error: { statusCode: 400, code: 'CONSENT_TEXT_NOT_APPROVED', message: 'x' } } as never);
    const screen = await render(wrap(<RoleMore />));
    await fireEvent.press(screen.getByRole('button', { name: /^Scan photos consent/ }));
    await fireEvent.press(screen.getByRole('checkbox', { name: i18n.t('objectCapture.consent.checkbox') }));
    await fireEvent.press(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.consent.grantFailed'))).toBeTruthy());
    expect(screen.getByTestId('more-consent')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('more-consent')).toBeNull());
  });
  it('shows the state without a button while a grant would be refused or this build lacks the text', async () => {
    mockAccountData.objectCaptureConsent = { enabled: true, grantable: true, latest: 99, required: 99 };
    const screen = await render(wrap(<RoleMore />));
    expect(screen.getByText(i18n.t('objectCapture.consent.rowOff'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Scan photos consent/ })).toBeNull();
  });
  it('withdraws after a confirmation: the server route, then the frames on this phone', async () => {
    mockAccountData.consents = [grantRow()];
    // A grant can always be taken back, also while the feature is off (a suspended vendor).
    mockAccountData.objectCaptureConsent = { enabled: false, grantable: false, latest: 1, required: 1 };
    const order: string[] = [];
    jest.mocked(client.POST).mockImplementation((async () => { order.push('route'); return { response: { ok: true }, data: { withdrawn: true, expiredSets: 1 } }; }) as never);
    jest.mocked(purgeLocalEvidence).mockImplementation(async () => { order.push('phone'); });
    const screen = await render(wrap(<RoleMore />));
    await fireEvent.press(screen.getByRole('button', { name: /^Scan photos consent/ }));
    expect(screen.getByText(i18n.t('objectCapture.consent.withdrawConfirm'))).toBeTruthy();
    expect(client.POST).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(purgeLocalEvidence).toHaveBeenCalledWith('user'));
    expect(client.POST).toHaveBeenCalledWith('/api/v1/vendor/consents/object-capture/withdraw');
    expect(order).toEqual(['route', 'phone']);
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
    await waitFor(() => expect(screen.queryByText(i18n.t('objectCapture.consent.withdrawConfirm'))).toBeNull());
  });
  it('does not report a finished withdrawal when the frames on the phone could not be deleted: the dialog stays for a retry', async () => {
    mockAccountData.consents = [grantRow()];
    jest.mocked(client.POST).mockResolvedValue({ response: { ok: true }, data: { withdrawn: true, expiredSets: 0 } } as never);
    jest.mocked(purgeLocalEvidence).mockRejectedValueOnce({ code: 'BUSY' });
    const screen = await render(wrap(<RoleMore />));
    await fireEvent.press(screen.getByRole('button', { name: /^Scan photos consent/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(purgeLocalEvidence).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Withdraw' }).props.accessibilityState.busy).toBe(false));
    expect(screen.getByText(i18n.t('objectCapture.consent.withdrawConfirm'))).toBeTruthy();
    // Pressing again repeats the route (which is fine) and the delete.
    await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(screen.queryByText(i18n.t('objectCapture.consent.withdrawConfirm'))).toBeNull());
    expect(purgeLocalEvidence).toHaveBeenCalledTimes(2);
    expect(client.POST).toHaveBeenCalledTimes(2);
  });
  it('keeps the frames on the phone and the dialog open when the server refuses', async () => {
    mockAccountData.consents = [grantRow()];
    jest.mocked(client.POST).mockResolvedValue({ response: { ok: false, status: 500 }, error: { statusCode: 500, code: 'INTERNAL', message: 'x' } } as never);
    const screen = await render(wrap(<RoleMore />));
    await fireEvent.press(screen.getByRole('button', { name: /^Scan photos consent/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(client.POST).toHaveBeenCalled());
    expect(purgeLocalEvidence).not.toHaveBeenCalled();
    expect(screen.getByText(i18n.t('objectCapture.consent.withdrawConfirm'))).toBeTruthy();
  });
});
