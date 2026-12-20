import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { queryClient } from '../api/queryClient';
import i18n from '../i18n';
import { grantConsent } from '../legal/consents.api';
import { legalText } from '../legal/documents';
import {
  currentObjectCaptureGrant, currentPhotoGrant, grantObjectCaptureConsent, objectCaptureConsentBlocked, objectCaptureConsentState, objectCaptureGrantKnowledge,
  readObjectCaptureDecline, rememberObjectCaptureDecline, useObjectCaptureConsent,
} from '../objectCapture/consent';

/**
 * OC-15 P2 C2 (docs/tasks/capture/OC-15-p2-capture-to-model-spec.md §3, §14.4): the PRODUCT_PHOTOS standing of the
 * OBJECT_CAPTURE grant, the hook's `productPhotos` purpose and the optimistic cache write after a grant.
 */
type Consent = { type: string; grantedAt: string; withdrawnAt: string | null; textVersion: number | null };
type Policy = { enabled: boolean; grantable: boolean; latest: number; required: number; scanFrames?: string; productPhotos?: string };
type Account = { consents: Consent[]; objectCaptureConsent: Policy };
const mockPrincipal = { id: 'user' };
const mockAccount: { data: Account | undefined; isError: boolean } = { data: undefined, isError: false };
jest.mock('../auth/session', () => {
  const state = () => ({ status: 'authenticated', principal: mockPrincipal });
  return { useSession: Object.assign((selector: (value: ReturnType<typeof state>) => unknown) => selector(state()), { getState: state }) };
});
jest.mock('../api/client', () => ({ useMe: () => mockAccount, client: { POST: jest.fn(), GET: jest.fn() } }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn(async () => undefined), fetchQuery: jest.fn(), setQueryData: jest.fn() } }));
jest.mock('../legal/consents.api', () => ({ grantConsent: jest.fn(), withdrawConsent: jest.fn() }));

const grantedAt = '2026-12-13T09:00:00.000Z';
const row = (textVersion: number, overrides: Partial<Consent> = {}): Consent => ({ type: 'OBJECT_CAPTURE', grantedAt, withdrawnAt: null, textVersion, ...overrides });
const me = (consents: Consent[], policy: Partial<Policy> = {}): Account =>
  ({ consents, objectCaptureConsent: { enabled: true, grantable: true, latest: 2, required: 1, ...policy } });

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockAccount.data = undefined; mockAccount.isError = false;
  await i18n.changeLanguage('tr');
});

describe('currentPhotoGrant (§3.1)', () => {
  it.each([
    ['CURRENT', { textVersion: 2, grantedAt }],
    ['OUTDATED', null],
    ['NONE', null],
  ] as const)('the server says %s', (standing, expected) => {
    const account = me([row(2)], { productPhotos: standing, scanFrames: 'CURRENT' });
    expect(currentPhotoGrant(account as never)).toEqual(expected);
    expect(objectCaptureGrantKnowledge(account as never, 'productPhotos')).toEqual(expected ?? 'none');
    // The scan frames' standing is its own.
    expect(currentObjectCaptureGrant(account as never)).toEqual({ textVersion: 2, grantedAt });
  });
  it('reads CURRENT even for a version-1 grant (the server decides), and the scan frames field never counts for photos', () => {
    expect(currentPhotoGrant(me([row(1)], { productPhotos: 'CURRENT' }) as never)).toEqual({ textVersion: 1, grantedAt });
    expect(currentPhotoGrant(me([row(2)], { scanFrames: 'CURRENT', productPhotos: 'NONE' }) as never)).toBeNull();
  });
  it('from a server without the field: version 2 or later', () => {
    expect(currentPhotoGrant(me([row(1)]) as never)).toBeNull();
    expect(currentPhotoGrant(me([row(2)]) as never)).toEqual({ textVersion: 2, grantedAt });
    expect(currentPhotoGrant(me([row(3), row(1)]) as never)).toEqual({ textVersion: 3, grantedAt });
  });
  it('no active grant or no policy: null', () => {
    expect(currentPhotoGrant(me([row(2, { withdrawnAt: grantedAt })], { productPhotos: 'CURRENT' }) as never)).toBeNull();
    expect(currentPhotoGrant({ consents: [row(2)] } as never)).toBeNull();
    expect(currentPhotoGrant(undefined)).toBeNull();
  });
});

describe('objectCaptureConsentState with the productPhotos purpose', () => {
  it('granted, ask, declined, off', () => {
    expect(objectCaptureConsentState(me([row(2)], { productPhotos: 'CURRENT' }) as never, null, true, 'productPhotos')).toBe('granted');
    expect(objectCaptureConsentState(me([row(1)], { productPhotos: 'OUTDATED', scanFrames: 'CURRENT' }) as never, null, true, 'productPhotos')).toBe('ask');
    expect(objectCaptureConsentState(me([row(1)], { productPhotos: 'OUTDATED', scanFrames: 'CURRENT' }) as never, null, true)).toBe('granted');
    expect(objectCaptureConsentState(me([], { productPhotos: 'NONE' }) as never, 2, true, 'productPhotos')).toBe('declined');
    // A latest text older than version 2 cannot be granted for photos (the web's "unreleased").
    expect(objectCaptureConsentState(me([], { latest: 1, productPhotos: 'NONE' }) as never, null, true, 'productPhotos')).toBe('off');
    expect(objectCaptureConsentState(me([], { latest: 1 }) as never, null, true)).toBe('ask');
    expect(objectCaptureConsentState(me([], { grantable: false }) as never, null, true, 'productPhotos')).toBe('off');
    expect(objectCaptureConsentState(me([]) as never, null, false, 'productPhotos')).toBe('off');
  });
});

describe('objectCaptureConsentBlocked (§3.3: no "İzin ver" when a tap cannot change it)', () => {
  it('blocked by the account, not while it is unknown', () => {
    expect(objectCaptureConsentBlocked(undefined, true, 'productPhotos')).toBe(false);
    expect(objectCaptureConsentBlocked({ consents: [] } as never, true, 'productPhotos')).toBe(false);
    expect(objectCaptureConsentBlocked(me([]) as never, true, 'productPhotos')).toBe(false);
    expect(objectCaptureConsentBlocked(me([], { enabled: false }) as never, true, 'productPhotos')).toBe(true);
    expect(objectCaptureConsentBlocked(me([], { grantable: false }) as never, true)).toBe(true);
    expect(objectCaptureConsentBlocked(me([]) as never, false)).toBe(true);
    expect(objectCaptureConsentBlocked(me([], { latest: 1 }) as never, true, 'productPhotos')).toBe(true);
    expect(objectCaptureConsentBlocked(me([], { latest: 1 }) as never, true)).toBe(false);
  });
});

describe('the optimistic cache write after a grant (§14.4)', () => {
  const update = async (textVersion: number) => {
    jest.mocked(grantConsent).mockResolvedValueOnce({ grantedAt, textVersion } as never);
    await grantObjectCaptureConsent(legalText('OBJECT_CAPTURE', textVersion, 'tr')!);
    return jest.mocked(queryClient.setQueryData).mock.calls.at(-1)![1] as unknown as (account: Account | undefined) => Account | undefined;
  };
  it('a version-1 grant: scan frames CURRENT, product photos untouched', async () => {
    const write = await update(1);
    expect(write(me([], { scanFrames: 'NONE', productPhotos: 'NONE' }))!.objectCaptureConsent).toMatchObject({ scanFrames: 'CURRENT', productPhotos: 'NONE' });
  });
  it('a version-2 grant: both CURRENT', async () => {
    const write = await update(2);
    const next = write(me([row(1, { grantedAt: '2026-01-01T00:00:00.000Z' })], { scanFrames: 'OUTDATED', productPhotos: 'NONE' }))!;
    expect(next.objectCaptureConsent).toMatchObject({ scanFrames: 'CURRENT', productPhotos: 'CURRENT' });
    expect(next.consents).toEqual([row(2)]);
  });
  it('adds no field the server did not send', async () => {
    const write = await update(2);
    expect(write(me([]))!.objectCaptureConsent).toEqual(me([]).objectCaptureConsent);
    expect(write(me([], { productPhotos: 'NONE' }))!.objectCaptureConsent).toEqual({ ...me([]).objectCaptureConsent, productPhotos: 'CURRENT' });
    expect(write(me([], { scanFrames: 'NONE' }))!.objectCaptureConsent).toEqual({ ...me([]).objectCaptureConsent, scanFrames: 'CURRENT' });
    expect(write(undefined)).toBeUndefined();
  });
});

describe('useObjectCaptureConsent({ purpose })', () => {
  it('defaults to scan frames; productPhotos reads its own standing and gives its own request', async () => {
    mockAccount.data = me([row(1)], { scanFrames: 'CURRENT', productPhotos: 'OUTDATED' });
    const scan = await renderHook(() => useObjectCaptureConsent());
    await waitFor(() => expect(scan.result.current.state).toBe('granted'));
    expect(scan.result.current.request).toEqual({ userId: 'user', consentVersion: 1, grantedAt });
    const photos = await renderHook(() => useObjectCaptureConsent({ purpose: 'productPhotos' }));
    await waitFor(() => expect(photos.result.current.state).toBe('ask'));
    expect(photos.result.current.request).toBeNull();
    expect(photos.result.current.grant).toBe('none');
  });
  it('undecline forgets the decline (back to ask) and reads the account again', async () => {
    mockAccount.data = me([], { productPhotos: 'NONE' });
    await rememberObjectCaptureDecline('user', 2);
    const hook = await renderHook(() => useObjectCaptureConsent({ purpose: 'productPhotos' }));
    await waitFor(() => expect(hook.result.current.state).toBe('declined'));
    await act(async () => { await hook.result.current.undecline(); });
    expect(hook.result.current.state).toBe('ask');
    expect(await readObjectCaptureDecline('user')).toBeNull();
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
  });
});

describe('OC-28 §10: OBJECT_CAPTURE text v3 (way B, a non-material change)', () => {
  it('this build holds v3 in tr and en, released (2026-12-20) with its own hash, and the library line in the safer wording', () => {
    for (const language of ['tr', 'en']) {
      const v2 = legalText('OBJECT_CAPTURE', 2, language)!;
      const v3 = legalText('OBJECT_CAPTURE', 3, language)!;
      expect(v3).toMatchObject({ version: 3, locale: language, draft: false });
      expect(v3.sha256).not.toBe(v2.sha256);
    }
    expect(legalText('OBJECT_CAPTURE', 3, 'tr')!.markdown).toContain('**Galeriden seçtiğin fotoğraflar:**');
    expect(legalText('OBJECT_CAPTURE', 3, 'tr')!.markdown).toContain('gönderilmeden önce silinir.');
    expect(legalText('OBJECT_CAPTURE', 3, 'en')!.markdown).toContain('is removed before it is sent.');
    expect(legalText('OBJECT_CAPTURE', 3, 'en')!.markdown).not.toContain('on your phone before');
  });

  it('a v2 grant reads as granted when /me reports latest 3 (the server says CURRENT): nobody is asked again', () => {
    const account = me([row(2)], { latest: 3, scanFrames: 'CURRENT', productPhotos: 'CURRENT' });
    expect(currentPhotoGrant(account as never)).toEqual({ textVersion: 2, grantedAt });
    expect(currentObjectCaptureGrant(account as never)).toEqual({ textVersion: 2, grantedAt });
    for (const purpose of ['scanFrames', 'productPhotos'] as const) {
      expect(objectCaptureConsentState(account as never, null, true, purpose)).toBe('granted');
      // Also on an older bundle that does not hold the v3 text.
      expect(objectCaptureConsentState(account as never, null, false, purpose)).toBe('granted');
    }
    // From a server without the standing fields: version 2 still counts (the version floor stays 2).
    expect(currentPhotoGrant(me([row(2)], { latest: 3 }) as never)).toEqual({ textVersion: 2, grantedAt });
  });

  it('without a grant, the step asks for the latest text (v3)', () => {
    const account = me([], { latest: 3, scanFrames: 'NONE', productPhotos: 'NONE' });
    expect(objectCaptureConsentState(account as never, null, true, 'productPhotos')).toBe('ask');
  });
});
