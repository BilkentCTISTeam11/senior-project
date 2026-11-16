import { CAPABILITIES_TIMEOUT_MS, fetchServerCapabilities, resetServerCapabilities } from '../api/serverCapabilities';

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
});
