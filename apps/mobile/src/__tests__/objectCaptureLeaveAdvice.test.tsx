import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, render } from '@testing-library/react-native';
import { Text } from 'react-native';
import { client } from '../api/client';
import {
  forgetAssetLeaveAdvice, LEAVE_ADVICE_MAX_AGE_MS, pruneLeaveAdvice, readLeaveAdvice, readProductLeaveAdvice, rememberLeaveAdvice,
} from '../objectCapture/leaveAdvice';
import { forgetLeaveChecks, leaveCheckOutcome, requestLeaveCheck, useLeaveCheck } from '../objectCapture/leaveCheck.api';
import { useEvidenceHousekeeping } from '../objectCapture/useEvidenceHousekeeping';

// OC-06 06c-3, "advice the vendor can still see later": the kept answer, and every cache keyed by user and asset.
type MockState = { status: string; principal: { id: string } | null };
let mockState: MockState = { status: 'authenticated', principal: { id: 'user-a' } };
jest.mock('../auth/session', () => {
  const useSession = (selector: (state: MockState) => unknown) => selector(mockState);
  useSession.getState = () => mockState;
  return { useSession };
});
jest.mock('../api/client', () => ({ client: { POST: jest.fn() } }));
jest.mock('../objectCapture/evidenceUpload', () => ({ flushEvidence: jest.fn(async () => {}) }));

const answer = (advice: unknown[]) => jest.mocked(client.POST).mockResolvedValue({ data: { readable: true, advice }, error: undefined, response: {} } as never);
const signIn = (id: string | null) => { mockState = id ? { status: 'authenticated', principal: { id } } : { status: 'guest', principal: null }; };
const P = 'product-1';
const A = 'asset-1';
const blurred = [{ code: 'SHOOT_BLURRED', params: {} }];

beforeEach(async () => {
  jest.mocked(client.POST).mockReset(); forgetLeaveChecks(); await AsyncStorage.clear(); signIn('user-a');
});

describe('the kept answer', () => {
  it('holds only codes, parts and a timestamp, and reads back through the shared list', async () => {
    await rememberLeaveAdvice('user-a', P, A, [{ code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }, ...blurred] as never, 1000);
    const raw = await AsyncStorage.getItem(`keyif.object-capture.leave-advice.user-a.${P}.${A}`);
    expect(JSON.parse(raw!)).toEqual({ advice: [{ code: 'TAKE_CLOSEUP', part: 'HANDLE' }, { code: 'SHOOT_BLURRED' }], checkedAt: 1000 });
    expect(await readLeaveAdvice('user-a', P, A, 2000)).toEqual({ assetId: A, checkedAt: 1000,
      advice: [{ code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }, { code: 'SHOOT_BLURRED', params: {} }] });
    expect(await readLeaveAdvice('user-b', P, A, 2000)).toBeNull();
  });
  it('a newer answer of the product replaces the older; an empty answer keeps nothing', async () => {
    await rememberLeaveAdvice('user-a', P, 'old', blurred as never, 1000);
    await rememberLeaveAdvice('user-a', P, A, [{ code: 'MORE_LIGHT', params: {} }], 2000);
    expect(await readLeaveAdvice('user-a', P, 'old', 3000)).toBeNull();
    expect((await readProductLeaveAdvice('user-a', P, 3000))?.assetId).toBe(A);
    await rememberLeaveAdvice('user-a', P, 'newest', [], 4000);
    expect(await readProductLeaveAdvice('user-a', P, 5000)).toBeNull();
  });
  it('goes after seven days, for other users at a run, all on sign-out, one user\'s on withdrawal, and per asset', async () => {
    await rememberLeaveAdvice('user-a', P, A, blurred as never, 0);
    expect(await readLeaveAdvice('user-a', P, A, LEAVE_ADVICE_MAX_AGE_MS + 1)).toBeNull();
    await rememberLeaveAdvice('user-a', P, A, blurred as never, 1000);
    await rememberLeaveAdvice('user-b', P, 'b', blurred as never, 1000);
    await pruneLeaveAdvice({ keepUserId: 'user-a' }, 2000);
    expect(await readLeaveAdvice('user-b', P, 'b', 2000)).toBeNull();
    expect(await readLeaveAdvice('user-a', P, A, 2000)).not.toBeNull();
    await pruneLeaveAdvice({ keepUserId: 'user-a' }, LEAVE_ADVICE_MAX_AGE_MS + 1001);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    await rememberLeaveAdvice('user-a', P, A, blurred as never, 1000);
    await rememberLeaveAdvice('user-b', 'p2', 'b', blurred as never, 1000);
    await pruneLeaveAdvice({ onlyUserId: 'user-b' });
    expect(await readLeaveAdvice('user-a', P, A, 2000)).not.toBeNull();
    expect(await readLeaveAdvice('user-b', 'p2', 'b', 2000)).toBeNull();
    await forgetAssetLeaveAdvice(A);
    await rememberLeaveAdvice('user-a', P, 'x', blurred as never, 1000);
    await pruneLeaveAdvice({});
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });
});

describe('the leave check keeps its answer for the user who asked', () => {
  it('keeps a readable answer; an error or an unreadable answer leaves the kept one alone', async () => {
    answer(blurred);
    await requestLeaveCheck(P, A);
    expect((await readLeaveAdvice('user-a', P, A))?.advice).toEqual(blurred);
    jest.mocked(client.POST).mockResolvedValue({ data: undefined, error: { code: 'AI_BUSY' }, response: {} } as never);
    await requestLeaveCheck(P, A, undefined, 2);
    expect((await readLeaveAdvice('user-a', P, A))?.advice).toEqual(blurred);
    expect(leaveCheckOutcome(A)).toEqual(blurred);
  });

  it('shows the kept answer on a later visit without asking again (one billed call per asset)', async () => {
    await rememberLeaveAdvice('user-a', P, A, blurred as never);
    function Probe() { return <Text testID="codes">{useLeaveCheck(P, A, false).map((entry) => entry.code).join(',')}</Text>; }
    const view = await render(<Probe />);
    await act(async () => {});
    expect(view.getByTestId('codes').props.children).toBe('SHOOT_BLURRED');
    expect(client.POST).not.toHaveBeenCalled();
  });

  it('two users in one app session: the second neither sees nor reuses the first one\'s check, in memory or on disk', async () => {
    function Probe({ sent }: { sent: boolean }) { return <Text testID="codes">{useLeaveCheck(P, A, sent).map((entry) => entry.code).join(',')}</Text>; }
    answer(blurred);
    const view = await render(<Probe sent />);
    await act(async () => {});
    expect(view.getByTestId('codes').props.children).toBe('SHOOT_BLURRED');
    expect(client.POST).toHaveBeenCalledTimes(1);

    // Another user signs in on the same phone, in the same app session, without a sign-out step seen by the cache.
    signIn('user-b');
    answer([{ code: 'MORE_LIGHT', params: {} }]);
    await view.rerender(<Probe sent />);
    await act(async () => {});
    expect(view.getByTestId('codes').props.children).toBe('MORE_LIGHT');
    expect(client.POST).toHaveBeenCalledTimes(2);
    expect(leaveCheckOutcome(A, 'user-a')).toEqual(blurred);
    expect(leaveCheckOutcome(A, 'user-b')).toEqual([{ code: 'MORE_LIGHT', params: {} }]);
    expect((await readLeaveAdvice('user-b', P, A))?.advice).toEqual([{ code: 'MORE_LIGHT', params: {} }]);
    expect((await readLeaveAdvice('user-a', P, A))?.advice).toEqual(blurred);
  });

  it('sign-out empties the session\'s checks and every kept answer; an answer that lands after it is not kept', async () => {
    function Root() { useEvidenceHousekeeping(); return null; }
    answer(blurred);
    await requestLeaveCheck(P, A);
    let finish!: (value: unknown) => void;
    jest.mocked(client.POST).mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
    const late = requestLeaveCheck(P, 'asset-2');
    const root = await render(<Root />);
    signIn(null);
    await root.rerender(<Root />);
    await act(async () => {});
    expect(leaveCheckOutcome(A, 'user-a')).toBeNull();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    finish({ data: { readable: true, advice: blurred }, error: undefined, response: {} });
    await late;
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(leaveCheckOutcome('asset-2', 'user-a')).toBeNull();
  });
});
