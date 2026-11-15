import { act, render } from '@testing-library/react-native';
import { Text } from 'react-native';
import { client } from '../api/client';
import { forgetLeaveChecks, LEAVE_CHECK_TIMEOUT_MS, requestLeaveCheck, useLeaveCheck } from '../objectCapture/leaveCheck.api';

jest.mock('../api/client', () => ({ client: { POST: jest.fn() } }));
afterEach(() => jest.useRealTimers());
beforeEach(() => { jest.mocked(client.POST).mockReset(); forgetLeaveChecks(); });

const answer = (data: unknown, error?: unknown) => jest.mocked(client.POST).mockResolvedValue({ data, error, response: {} } as never);
const ROUTE = '/api/v1/vendor/products/{productId}/capture-leave-check';

describe('OC-06 06c-3: the leave check after the evidence upload', () => {
  it('asks the documented route with the asset in the body and keeps the advice this build knows, in order', async () => {
    answer({ evidenceId: 'e', checkedAt: 'now', frames: 10, readable: true, advice: [
      { code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }, { code: 'SHOOT_BLURRED', params: {} }, { code: 'NEW_CODE', params: {} },
      { code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }, { code: 'TAKE_CLOSEUP', params: { part: 'WHEEL' } },
    ] });
    await expect(requestLeaveCheck('p1', 'a1')).resolves.toEqual([
      { code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }, { code: 'SHOOT_BLURRED', params: {} },
      { code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }, { code: 'TAKE_CLOSEUP', params: {} },
    ]);
    expect(client.POST).toHaveBeenCalledWith(ROUTE, expect.objectContaining({
      params: { path: { productId: 'p1' } }, body: { assetId: 'a1' }, signal: expect.any(AbortSignal),
    }));
  });

  it.each([
    ['an empty list', { readable: true, advice: [] }],
    ['an unreadable answer', { readable: false, advice: [{ code: 'MORE_LIGHT', params: {} }] }],
    ['a truthy non-boolean readable', { readable: 'true', advice: [{ code: 'MORE_LIGHT', params: {} }] }],
    ['only unknown codes', { readable: true, advice: [{ code: 'NEW_CODE' }] }],
    ['advice that is not a list', { readable: true, advice: { code: 'MORE_LIGHT' } }],
    ['an array', []], ['an empty body', undefined],
  ])('gives nothing for %s', async (_case, data) => {
    answer(data);
    await expect(requestLeaveCheck('p1', 'a1')).resolves.toEqual([]);
  });

  it.each([
    ['a 400 (consent below version 2)', { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED' }],
    ['a 409', { code: 'LEAVE_CHECK_NO_FRAMES' }], ['a 429', { code: 'CAPTURE_LEAVE_CHECK_ASSET_LIMIT' }],
    ['a 503', { code: 'CAPTURE_LEAVE_CHECK_UNAVAILABLE' }], ['a 504', { code: 'AI_TIMEOUT' }],
  ])('gives nothing for %s', async (_case, error) => {
    answer(undefined, error);
    await expect(requestLeaveCheck('p1', 'a1')).resolves.toEqual([]);
  });

  it('gives nothing when the request throws (a network error)', async () => {
    jest.mocked(client.POST).mockRejectedValue(new TypeError('Network request failed'));
    await expect(requestLeaveCheck('p1', 'a1')).resolves.toEqual([]);
  });

  it('gives up after a minute and aborts the request', async () => {
    jest.useFakeTimers();
    jest.mocked(client.POST).mockReturnValue(new Promise(() => {}) as never);
    const result = requestLeaveCheck('p1', 'a1');
    jest.advanceTimersByTime(LEAVE_CHECK_TIMEOUT_MS);
    await expect(result).resolves.toEqual([]);
    const options = jest.mocked(client.POST).mock.calls[0]![1] as { signal: AbortSignal };
    expect(options.signal.aborted).toBe(true);
    expect(LEAVE_CHECK_TIMEOUT_MS).toBe(60_000);
  });

  it('asks once per asset in an app session, also after an error (each call is billed)', async () => {
    answer(undefined, { code: 'AI_BUSY' });
    await requestLeaveCheck('p1', 'a1');
    answer({ readable: true, advice: [{ code: 'MORE_LIGHT', params: {} }] });
    await expect(requestLeaveCheck('p1', 'a1')).resolves.toEqual([]);
    expect(client.POST).toHaveBeenCalledTimes(1);
    await expect(requestLeaveCheck('p1', 'a2')).resolves.toEqual([{ code: 'MORE_LIGHT', params: {} }]);
    expect(client.POST).toHaveBeenCalledTimes(2);
  });
});

describe('useLeaveCheck', () => {
  function Probe({ sent }: { sent: boolean }) {
    const advice = useLeaveCheck('p1', 'a1', sent);
    return <Text testID="codes">{advice.map((entry) => entry.code).join(',')}</Text>;
  }

  it('asks nothing until the evidence upload answered 201, then once across remounts', async () => {
    answer({ readable: true, advice: [{ code: 'SHOOT_BLURRED', params: {} }] });
    const view = await render(<Probe sent={false} />);
    expect(client.POST).not.toHaveBeenCalled();
    expect(view.getByTestId('codes').props.children).toBe('');
    await view.rerender(<Probe sent />);
    await act(async () => {});
    expect(view.getByTestId('codes').props.children).toBe('SHOOT_BLURRED');
    await view.unmount();
    const again = await render(<Probe sent />);
    await act(async () => {});
    expect(again.getByTestId('codes').props.children).toBe('SHOOT_BLURRED');
    expect(client.POST).toHaveBeenCalledTimes(1);
  });
});
