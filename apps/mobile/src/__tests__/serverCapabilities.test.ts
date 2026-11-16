import { act, renderHook, waitFor } from '@testing-library/react-native';
import { CAPABILITIES_REFRESH_MIN_MS, CAPABILITIES_TIMEOUT_MS, fetchServerCapabilities, resetServerCapabilities, useServerCapabilityRead, useServerCapabilityStatus } from '../api/serverCapabilities';

const mockFetch = jest.fn();
jest.mock('../api/nativeFetch', () => ({ fetchWithoutNativeCacheBuster: (...args: unknown[]) => mockFetch(...args) }));

const reply = (body: () => Promise<unknown>, ok = true, status = 200) => mockFetch.mockResolvedValue({ ok, status, json: body });

beforeEach(() => { jest.clearAllMocks(); resetServerCapabilities(); });

describe('serverCapabilities', () => {
  it('asks <api>/api/v1/health', async () => {
    reply(async () => ({ capabilities: ['structure-drop@1'] }));
    expect(await fetchServerCapabilities()).toEqual(['structure-drop@1']);
    expect(mockFetch.mock.calls[0]![0]).toMatch(/\/api\/v1\/health$/);
  });
  it.each([
    ['non-200', () => reply(async () => ({}), false, 500)],
    ['malformed JSON', () => reply(async () => { throw new SyntaxError('bad'); })],
  ])('%s rejects and nothing stays cached', async (_name, arrange) => {
    arrange();
    await expect(fetchServerCapabilities()).rejects.toThrow();
    reply(async () => ({ capabilities: ['structure-drop@1'] }));
    expect(await fetchServerCapabilities()).toContain('structure-drop@1');
  });
  it('a body without capabilities means none (the capability is absent)', async () => {
    reply(async () => ({ status: 'ok' }));
    expect(await fetchServerCapabilities()).toEqual([]);
  });
  it('a hung request rejects after the timeout and the next call asks again', async () => {
    jest.useFakeTimers();
    try {
      mockFetch.mockReturnValue(new Promise(() => {}));
      const hung = fetchServerCapabilities();
      const assertion = expect(hung).rejects.toThrow('health timeout');
      await jest.advanceTimersByTimeAsync(CAPABILITIES_TIMEOUT_MS);
      await assertion;
      reply(async () => ({ capabilities: ['x@1'] }));
      expect(await fetchServerCapabilities()).toEqual(['x@1']);
    } finally { jest.useRealTimers(); }
  });
  // Review 2 minor 4: the list is cached for the whole app run, so a server upgraded meanwhile stays "old" until a restart; one opt-in re-read per minute.
  describe('refresh', () => {
    it('without the option the first answer stays cached (unchanged)', async () => {
      reply(async () => ({ capabilities: [] }));
      await fetchServerCapabilities();
      reply(async () => ({ capabilities: ['capture-blocks@1'] }));
      expect(await fetchServerCapabilities()).toEqual([]);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
    it('{ refresh: true } reads again after the minimum age and replaces the cache', async () => {
      jest.useFakeTimers();
      try {
        reply(async () => ({ capabilities: [] }));
        await fetchServerCapabilities();
        reply(async () => ({ capabilities: ['capture-blocks@1'] }));
        // Too soon: the shared answer is returned, no request.
        expect(await fetchServerCapabilities({ refresh: true })).toEqual([]);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(CAPABILITIES_REFRESH_MIN_MS);
        expect(await fetchServerCapabilities({ refresh: true })).toEqual(['capture-blocks@1']);
        expect(mockFetch).toHaveBeenCalledTimes(2);
        // The new answer is the shared one.
        expect(await fetchServerCapabilities()).toEqual(['capture-blocks@1']);
        expect(mockFetch).toHaveBeenCalledTimes(2);
      } finally { jest.useRealTimers(); }
    });
    it('a failed refresh rejects but keeps the previous answer for everyone else', async () => {
      jest.useFakeTimers();
      try {
        reply(async () => ({ capabilities: ['home-merge@1'] }));
        await fetchServerCapabilities();
        await jest.advanceTimersByTimeAsync(CAPABILITIES_REFRESH_MIN_MS);
        reply(async () => ({}), false, 503);
        await expect(fetchServerCapabilities({ refresh: true })).rejects.toThrow();
        expect(await fetchServerCapabilities()).toEqual(['home-merge@1']);
      } finally { jest.useRealTimers(); }
    });
  });
});

describe('useServerCapabilityRead', () => {
  it('a failed read is "error" (not "absent"), retry asks again and reaches "present"; an answer without the key is "absent"', async () => {
    mockFetch.mockRejectedValueOnce(new Error('offline'));
    const hook = await renderHook(() => useServerCapabilityRead('building-massing@1'));
    await waitFor(() => expect(hook.result.current.status).toBe('error'));
    reply(async () => ({ capabilities: ['building-massing@1'] }));
    await act(() => { hook.result.current.retry(); });
    await waitFor(() => expect(hook.result.current.status).toBe('present'));
    resetServerCapabilities();
    reply(async () => ({ capabilities: [] }));
    const other = await renderHook(() => useServerCapabilityRead('building-massing@1'));
    await waitFor(() => expect(other.result.current.status).toBe('absent'));
  });
  it('the three-state hook still reports a failed read as absent', async () => {
    mockFetch.mockRejectedValueOnce(new Error('offline'));
    const hook = await renderHook(() => useServerCapabilityStatus('building-massing@1'));
    await waitFor(() => expect(hook.result.current).toBe('absent'));
  });
});
