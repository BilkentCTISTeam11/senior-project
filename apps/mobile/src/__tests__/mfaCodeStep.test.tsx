import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { BackHandler, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import LoginScreen from '../app/auth/login';
import { bindMessage, setDeviceKeyModuleForTests } from '../auth/deviceKey';
import { cleanCode, mfaTicketOf, ticketLifetimeMs } from '../auth/mfa';
import { handleAppStateChange, useSession, type Principal } from '../auth/session';
import { tokenStorage } from '../auth/tokenStorage';
import { ApiError } from '@keyif/api-client';
import i18n from '../i18n';
import { flushEvidence } from '../objectCapture/evidenceUpload';
import { useEvidenceHousekeeping } from '../objectCapture/useEvidenceHousekeeping';

// GENEL-18 (M2c): the code step after the password, with the real session and a fake server.
jest.mock('@keyif/api-client', () => jest.requireActual('../../../../packages/api-client/src/index.ts'));
jest.mock('../auth/tokenStorage', () => ({ tokenStorage: { get: jest.fn(), set: jest.fn(), clear: jest.fn() } }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissAll: jest.fn(), canDismiss: jest.fn() },
  useLocalSearchParams: jest.fn(),
}));
jest.mock('../objectCapture/evidenceUpload', () => ({ flushEvidence: jest.fn() }));
jest.mock('../objectCapture/leaveAdvice', () => ({ pruneLeaveAdvice: jest.fn() }));
jest.mock('../objectCapture/leaveCheck.api', () => ({ forgetLeaveChecks: jest.fn() }));

const storage = tokenStorage as jest.Mocked<typeof tokenStorage>;
const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
const part = (payload: object) => `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
const TICKET = part({ sub: 'v1', typ: 'mfa', purpose: 'login', jti: 'jti-1', iat: 1_000, exp: 1_300 });
const access = (role: Principal['role'] = 'VENDOR_USER', id = 'v1') => part({ sub: id, email: 'v@example.com', role, sid: 'sid-1', exp: 4102444800 });
const pair = (role?: Principal['role'], id?: string) => ({ accessToken: access(role, id), refreshToken: 'mfa-refresh', expiresIn: 900 });
const reply = (status: number, body?: object) => new Response(body ? JSON.stringify(body) : null, { status, headers: { 'content-type': 'application/json' } });
const challenge = () => reply(401, { statusCode: 401, code: 'MFA_REQUIRED', message: 'code', details: { ticket: TICKET, methods: ['totp', 'recovery'] } });
const refusal = (status: number, code: string) => reply(status, { statusCode: status, code, message: code });
const text = (key: string) => i18n.t(key);
const calls = () => fetchMock.mock.calls.map(([url]) => String(url).replace(/^.*\/auth\//, ''));
const bodyOf = (call: number) => JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body)) as Record<string, unknown>;

/** A verify request that is answered by hand; it fails like the real one when it is aborted. */
function heldVerify() {
  let answer!: (response: Response) => void;
  fetchMock.mockImplementationOnce((_url, init) => new Promise<Response>((resolve, reject) => {
    answer = resolve;
    init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
  }));
  return { answer: (response: Response) => answer(response) };
}

async function show(node = <LoginScreen />) {
  return render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{node}</SafeAreaProvider>);
}
async function toCodeStep(node?: React.ReactElement) {
  fetchMock.mockResolvedValueOnce(challenge());
  await show(node);
  await signIn();
  await screen.findByTestId('mfa-code');
}
async function signIn() {
  await fireEvent.changeText(screen.getByTestId('login-email'), 'v@example.com');
  await fireEvent.changeText(screen.getByTestId('login-password'), 'password');
  await fireEvent.press(screen.getByText(text('auth.signIn')));
}
async function enter(code = '123456') {
  await fireEvent.changeText(screen.getByTestId('mfa-code'), code);
  await fireEvent.press(screen.getByTestId('mfa-submit'));
}

function signedOut() {
  fetchMock.mockImplementation(async () => reply(204));
  return useSession.getState().logout().catch(() => {});
}

beforeEach(async () => {
  jest.clearAllMocks();
  fetchMock.mockReset();
  await AsyncStorage.clear();
  await AsyncStorage.setItem('keyif.installed', '1');
  storage.get.mockResolvedValue(null);
  storage.set.mockResolvedValue(undefined);
  storage.clear.mockResolvedValue(undefined);
  global.fetch = fetchMock as typeof fetch;
  setDeviceKeyModuleForTests(null);
  await signedOut();
  fetchMock.mockReset();
  (router.canDismiss as jest.Mock).mockReturnValue(true);
  (useLocalSearchParams as jest.Mock).mockReturnValue({ returnTo: '/messages/thread-1' });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });
afterAll(async () => {
  await signedOut(); // the refresh timer
  setDeviceKeyModuleForTests(undefined);
});

describe('the answer to the password', () => {
  it('reads a ticket only from MFA_REQUIRED that carries one', () => {
    expect(mfaTicketOf(new ApiError(401, 'MFA_REQUIRED', '', { ticket: TICKET }))).toBe(TICKET);
    expect(mfaTicketOf(new ApiError(401, 'MFA_REQUIRED', ''))).toBeNull();
    expect(mfaTicketOf(new ApiError(401, 'MFA_ENROLL_REQUIRED', '', { ticket: TICKET }))).toBeNull();
    expect(mfaTicketOf(new Error('MFA_REQUIRED'))).toBeNull();
  });

  it('reads the lifetime from the ticket, and none from an unreadable one', () => {
    expect(ticketLifetimeMs(TICKET)).toBe(300_000);
    expect(ticketLifetimeMs('nonsense')).toBeNull();
    expect(ticketLifetimeMs(part({ iat: 5, exp: 5 }))).toBeNull();
    expect(cleanCode(' 123 456 ')).toBe('123456');
  });

  it('without a code on the account: one request and straight in, as before', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, pair()));
    await show();
    await signIn();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/(vendor)/vendor'));
    expect(calls()).toEqual(['login']);
    expect(screen.queryByTestId('mfa-code')).toBeNull();
  });

  it.each([
    ['wrong password', refusal(401, 'INVALID_CREDENTIALS'), 'login.invalidCredentials'],
    ['an older API\'s other refusals', refusal(401, 'SOMETHING'), 'common.error'],
    ['a challenge without a ticket', refusal(401, 'MFA_REQUIRED'), 'common.error'],
    ['suspended', refusal(403, 'ACCOUNT_SUSPENDED'), 'roleShell.accountSuspended'],
  ])('keeps the password form and its text: %s', async (_name, answer, key) => {
    fetchMock.mockResolvedValueOnce(answer);
    await show();
    await signIn();
    expect(await screen.findByText(text(key))).toBeTruthy();
    expect(screen.queryByTestId('mfa-code')).toBeNull();
  });

  it.each([
    ['MFA_ENROLL_ON_CONSOLE', refusal(403, 'MFA_ENROLL_ON_CONSOLE')],
    ['MFA_ENROLL_REQUIRED', reply(401, { code: 'MFA_ENROLL_REQUIRED', message: '', details: { ticket: TICKET } })],
  ])('%s: says that the set-up is done in a browser, and starts none', async (_code, answer) => {
    fetchMock.mockResolvedValueOnce(answer);
    await show();
    await signIn();
    expect(await screen.findByText(text('mfa.setUpInBrowser'))).toBeTruthy();
    expect(screen.queryByTestId('mfa-code')).toBeNull();
    expect(calls()).toEqual(['login']);
  });
});

describe('the code step', () => {
  it('signs in with the six digits and goes where a password alone would have gone', async () => {
    await toCodeStep();
    expect(useSession.getState().status).toBe('guest');
    fetchMock.mockResolvedValueOnce(reply(200, pair()));
    await enter('123 456');
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/messages/thread-1'));
    expect(router.dismissAll).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/(vendor)/vendor');
    expect(calls()).toEqual(['login', 'mfa/verify']);
    expect(bodyOf(1)).toEqual({ ticket: TICKET, code: '123456' });
    expect(storage.set).toHaveBeenCalledWith('mfa-refresh');
    expect(useSession.getState()).toMatchObject({ status: 'authenticated', principal: { id: 'v1', role: 'VENDOR_USER' } });
  });

  it('signs in with a recovery code, on a field without the system\'s one-time code', async () => {
    await toCodeStep();
    const digits = screen.getByTestId('mfa-code');
    expect(digits.props).toMatchObject({ autoComplete: 'one-time-code', textContentType: 'oneTimeCode', keyboardType: 'number-pad' });
    expect(digits.props.accessibilityLabel).toBe(text('mfa.code.label'));
    expect(digits.props.accessibilityHint).toBe(text('mfa.code.body'));
    await fireEvent.changeText(digits, '12');
    await fireEvent.press(screen.getByText(text('mfa.code.useRecovery')));
    const recovery = screen.getByLabelText(text('mfa.code.recoveryLabel'));
    expect(recovery.props).toMatchObject({ value: '', autoComplete: 'off', textContentType: 'none', autoCapitalize: 'characters' });
    fetchMock.mockResolvedValueOnce(reply(200, pair()));
    await enter(' abcde-fghij ');
    await waitFor(() => expect(useSession.getState().status).toBe('authenticated'));
    expect(bodyOf(1)).toEqual({ ticket: TICKET, recoveryCode: 'abcde-fghij' });
  });

  it('sends nothing before there are six digits, and sends a code once', async () => {
    await toCodeStep();
    await enter('12345');
    await fireEvent(screen.getByTestId('mfa-code'), 'submitEditing');
    expect(calls()).toEqual(['login']);
    const held = heldVerify();
    await enter();
    await fireEvent(screen.getByTestId('mfa-code'), 'submitEditing');
    expect(calls()).toEqual(['login', 'mfa/verify']);
    await act(async () => held.answer(reply(200, pair())));
  });

  it('a wrong code can be corrected; a refused recovery code is not sent back to the authenticator app', async () => {
    await toCodeStep();
    fetchMock.mockResolvedValueOnce(refusal(401, 'MFA_CODE_INVALID'));
    await enter('000000');
    expect(await screen.findByText(text('mfa.errors.MFA_CODE_INVALID'))).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    await fireEvent.press(screen.getByText(text('mfa.code.useRecovery')));
    expect(screen.queryByText(text('mfa.errors.MFA_CODE_INVALID'))).toBeNull();
    fetchMock.mockResolvedValueOnce(refusal(401, 'MFA_CODE_INVALID'));
    await enter('USED-CODE');
    expect(await screen.findByText(text('mfa.errors.recoveryInvalid'))).toBeTruthy();
    await fireEvent.press(screen.getByText(text('mfa.code.useApp')));
    fetchMock.mockResolvedValueOnce(reply(200, pair()));
    await enter();
    await waitFor(() => expect(useSession.getState().status).toBe('authenticated'));
  });

  it.each([
    [429, 'MFA_TOO_MANY_ATTEMPTS'],
    [401, 'MFA_TICKET_INVALID'],
  ])('%s %s ends the step; the same person starts again with the e-mail kept', async (status, code) => {
    await toCodeStep();
    fetchMock.mockResolvedValueOnce(refusal(status, code));
    await enter();
    expect(await screen.findByText(text(`mfa.errors.${code}`))).toBeTruthy();
    expect(screen.queryByTestId('mfa-code')).toBeNull();
    await fireEvent.press(screen.getByText(text('mfa.restart')));
    expect(screen.getByTestId('login-email').props.value).toBe('v@example.com');
    expect(screen.getByTestId('login-password').props.value).toBe('');
  });

  it.each([
    [429, 'RATE_LIMITED', 'mfa.errors.RATE_LIMITED'],
    [403, 'ACCOUNT_SUSPENDED', 'roleShell.accountSuspended'],
    [503, 'UNAVAILABLE', 'common.error'],
  ])('%s %s is told and leaves the step open', async (status, code, key) => {
    await toCodeStep();
    fetchMock.mockResolvedValueOnce(refusal(status, code));
    await enter();
    expect(await screen.findByText(text(key))).toBeTruthy();
    expect(screen.getByTestId('mfa-code')).toBeTruthy();
  });

  it('a lost answer: the code may be used up, so the text asks for the next one', async () => {
    await toCodeStep();
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    await enter();
    expect(await screen.findByText(text('mfa.lost'))).toBeTruthy();
    await fireEvent.press(screen.getByText(text('mfa.code.useRecovery')));
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    await enter('ABCDE-FGHIJ');
    expect(await screen.findByText(text('mfa.lostRecovery'))).toBeTruthy();
  });

  it('another account: back to an empty form', async () => {
    await toCodeStep();
    await fireEvent.press(screen.getByText(text('mfa.otherAccount')));
    expect(screen.getByTestId('login-email').props.value).toBe('');
    expect(screen.getByTestId('login-password').props.value).toBe('');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('the back arrow and Android\'s back lead to the password form, not out of the sign-in', async () => {
    let pressBack: () => unknown = () => false;
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => { pressBack = handler as () => unknown; return { remove: jest.fn() }; });
    await toCodeStep();
    await fireEvent.press(screen.getByLabelText(text('common.back')));
    expect(screen.getByTestId('login-email').props.value).toBe('v@example.com');
    fetchMock.mockResolvedValueOnce(challenge());
    await signIn();
    await screen.findByTestId('mfa-code');
    let handled: unknown;
    await act(async () => { handled = pressBack(); });
    expect(handled).toBe(true);
    expect(screen.getByTestId('login-email')).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
  });

  it('targets are at least 44 high and the typed code does not outgrow its field', async () => {
    await toCodeStep();
    for (const button of screen.getAllByRole('button')) expect(StyleSheet.flatten(button.props.style).minHeight).toBeGreaterThanOrEqual(44);
    expect(screen.getByTestId('mfa-code').props.maxFontSizeMultiplier).toBeLessThanOrEqual(1.6);
  });
});

describe('time', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

  it('the step ends by itself when the ticket\'s time is up, also after the app slept', async () => {
    await toCodeStep();
    await wait(298_000);
    expect(screen.getByTestId('mfa-code')).toBeTruthy();
    await wait(3_000);
    expect(screen.queryByTestId('mfa-code')).toBeNull();
    expect(screen.getByText(text('mfa.errors.MFA_TICKET_INVALID'))).toBeTruthy();
    expect(calls()).toEqual(['login']);
    await fireEvent.press(screen.getByText(text('mfa.restart')));
    fetchMock.mockResolvedValueOnce(challenge());
    await signIn();
    await screen.findByTestId('mfa-code');
    jest.setSystemTime(Date.now() + 301_000); // no timer ran meanwhile
    await wait(1_000);
    expect(screen.queryByTestId('mfa-code')).toBeNull();
  });

  it('while a code is checked the ways out are off; after 20 seconds they come back with a note, and the answer still counts', async () => {
    await toCodeStep();
    const held = heldVerify();
    await enter();
    const other = () => screen.getByRole('button', { name: text('mfa.otherAccount') });
    expect(other().props.accessibilityState.disabled).toBe(true);
    expect(screen.getByLabelText(text('common.back')).props.accessibilityState.disabled).toBe(true);
    await wait(21_000);
    expect(screen.getByText(text('mfa.slow'))).toBeTruthy();
    expect(other().props.accessibilityState.disabled).toBe(false);
    await act(async () => held.answer(reply(200, pair())));
    await wait(0);
    expect(useSession.getState().status).toBe('authenticated');
  });

  it('a code on its way when the time ends may still be accepted', async () => {
    await toCodeStep();
    await wait(290_000);
    const held = heldVerify();
    await enter();
    await wait(15_000);
    expect(screen.getByTestId('mfa-code')).toBeTruthy();
    await act(async () => held.answer(reply(200, pair())));
    await wait(0);
    expect(useSession.getState().status).toBe('authenticated');
  });

  it('no answer at all ends as a lost one', async () => {
    await toCodeStep();
    heldVerify();
    await enter();
    await wait(61_000);
    expect(screen.getByText(text('mfa.lost'))).toBeTruthy();
    expect(screen.queryByText(text('mfa.slow'))).toBeNull();
  });

  it('leaving aborts the check, and the next sign-in is not held up by it', async () => {
    await toCodeStep();
    heldVerify();
    await enter();
    await wait(21_000);
    await fireEvent.press(screen.getAllByText(text('mfa.restart'))[0]!);
    expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    fetchMock.mockResolvedValueOnce(reply(200, pair('END_USER', 'someone-else')));
    await signIn();
    await wait(0);
    expect(useSession.getState().principal?.id).toBe('someone-else');
  });
});

describe('the app\'s own rules', () => {
  it('an answer after leaving signs nobody in, and its session is closed on the server', async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; })); // deaf to the abort
    const leaving = new AbortController();
    const verify = useSession.getState().verifyMfa(TICKET, { code: '123456' }, leaving.signal);
    const failed = expect(verify).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    leaving.abort();
    fetchMock.mockResolvedValueOnce(reply(204));
    answer(reply(200, pair()));
    await failed;
    expect(useSession.getState().status).toBe('guest');
    expect(storage.set).not.toHaveBeenCalled();
    await waitFor(() => expect(calls()).toEqual(['mfa/verify', 'logout']));
    expect(bodyOf(1)).toEqual({ refreshToken: 'mfa-refresh' });
  });

  it('keeps the ticket and the codes out of storage, the log and the address', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => jest.spyOn(console, name).mockImplementation(() => {}));
    const setItem = jest.spyOn(AsyncStorage, 'setItem');
    await toCodeStep();
    fetchMock.mockResolvedValueOnce(refusal(401, 'MFA_CODE_INVALID'));
    await enter('654321');
    await screen.findByText(text('mfa.errors.MFA_CODE_INVALID'));
    fetchMock.mockResolvedValueOnce(reply(200, pair()));
    await enter('123456');
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    const written = JSON.stringify([
      setItem.mock.calls, storage.set.mock.calls, ...logs.map((log) => log.mock.calls),
      (router.push as jest.Mock).mock.calls, (router.replace as jest.Mock).mock.calls, fetchMock.mock.calls.map(([url]) => String(url)),
    ]);
    for (const secret of [TICKET, 'jti-1', '654321', '123456']) expect(written).not.toContain(secret);
  });

  it('binds a device key to the session that the code opened', async () => {
    const native = {
      deviceKeyCreate: jest.fn().mockResolvedValue({ ok: true, publicKey: 'PUB', hardwareBacked: true }),
      deviceKeySign: jest.fn().mockResolvedValue({ ok: true, signature: 'sig' }),
      deviceKeyDelete: jest.fn().mockResolvedValue(true),
    };
    setDeviceKeyModuleForTests(native);
    fetchMock.mockResolvedValueOnce(reply(200, pair())).mockResolvedValueOnce(reply(200, {}));
    await useSession.getState().verifyMfa(TICKET, { code: '123456' }, new AbortController().signal);
    await waitFor(() => expect(calls()).toEqual(['mfa/verify', 'device']));
    expect(native.deviceKeySign).toHaveBeenCalledWith(bindMessage('sid-1', 'PUB'));
  });

  it('waiting scan uploads go on once the code is accepted, not before', async () => {
    // The root layout's hook; the home scans' one (useHomeCaptureUploads) hangs on the same session state.
    const WithUploads = () => { useEvidenceHousekeeping(); return <LoginScreen />; };
    await toCodeStep(<WithUploads />);
    expect(flushEvidence).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(reply(200, pair()));
    await enter();
    await waitFor(() => expect(flushEvidence).toHaveBeenCalledTimes(1));
  });

  it('coming back from the authenticator app during the step refreshes nothing', async () => {
    await toCodeStep();
    await handleAppStateChange('active');
    expect(calls()).toEqual(['login']);
    expect(screen.getByTestId('mfa-code')).toBeTruthy();
  });
});
