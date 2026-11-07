import { ApiError } from '@keyif/api-client';
import { CLIENT_TIMEOUT_HEADER, fetchWithoutNativeCacheBuster } from '../api/nativeFetch';
import { client } from '../api/client';
import { freeformFrame } from '../rooms/canvasTransform';
import { AI_DRAFT_TIMEOUT_MS, draftRoom } from '../rooms/rooms.api';

jest.mock('../api/client', () => ({ client: { POST: jest.fn() } }));

describe('per-request client timeout', () => {
  let fetch: jest.SpyInstance;
  let sent: { request: Request; init?: RequestInit } | undefined;
  beforeEach(() => {
    jest.useFakeTimers();
    sent = undefined;
    fetch = jest.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      sent = { request: input as Request, init };
      return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    });
  });
  afterEach(() => { fetch.mockRestore(); jest.useRealTimers(); });

  const post = (headers: Record<string, string>) =>
    fetchWithoutNativeCacheBuster(new Request('https://example.test/api/v1/rooms/ai/draft', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' }));

  it('honours the header, strips it before sending and aborts at the requested time', async () => {
    const result = post({ [CLIENT_TIMEOUT_HEADER]: '130000' });
    let settled = false;
    result.catch(() => { settled = true; });
    expect(sent!.request.headers.has(CLIENT_TIMEOUT_HEADER)).toBe(false);
    expect(sent!.request.headers.get('Content-Type')).toBe('application/json');
    await jest.advanceTimersByTimeAsync(20_001);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(110_000);
    expect(settled).toBe(true);
    await expect(result).rejects.toThrow('aborted');
  });

  it('keeps the 20 s default without the header', async () => {
    const result = post({});
    let settled = false;
    result.catch(() => { settled = true; });
    await jest.advanceTimersByTimeAsync(20_001);
    expect(settled).toBe(true);
  });

  it('passes an upstream abort (screen left) through', async () => {
    const controller = new AbortController();
    const result = fetchWithoutNativeCacheBuster(new Request('https://example.test/x', { method: 'POST', body: '{}', signal: controller.signal, headers: { [CLIENT_TIMEOUT_HEADER]: '130000' } }));
    controller.abort();
    await expect(result).rejects.toThrow('aborted');
  });
});

describe('draftRoom', () => {
  it('posts through the shared client with the long timeout and the caller signal', async () => {
    const response = { draft: { kind: 'RECT' } };
    (client.POST as jest.Mock).mockResolvedValueOnce({ data: response, response: { ok: true } });
    const controller = new AbortController();
    await expect(draftRoom({ text: '4x5 salon', locale: 'tr' }, controller.signal)).resolves.toBe(response);
    expect(client.POST).toHaveBeenCalledWith('/api/v1/rooms/ai/draft', { body: { text: '4x5 salon', locale: 'tr' }, headers: { [CLIENT_TIMEOUT_HEADER]: String(AI_DRAFT_TIMEOUT_MS) }, signal: controller.signal });
    expect(AI_DRAFT_TIMEOUT_MS).toBeGreaterThanOrEqual(130_000);
  });

  it('surfaces the AI error body as ApiError with code and details', async () => {
    (client.POST as jest.Mock).mockResolvedValueOnce({ error: { statusCode: 422, code: 'ROOM_DRAFT_INVALID', message: 'x', details: [{ code: 'RECT_DIMS' }] }, response: { ok: false, status: 422 } });
    const error = await draftRoom({ text: 'abc' }).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ statusCode: 422, code: 'ROOM_DRAFT_INVALID', details: [{ code: 'RECT_DIMS' }] });
  });

  it('maps a transport failure to NETWORK_ERROR', async () => {
    (client.POST as jest.Mock).mockRejectedValueOnce(new Error('aborted'));
    await expect(draftRoom({ text: 'abc' })).rejects.toMatchObject({ statusCode: 0, code: 'NETWORK_ERROR' });
  });
});

describe('freeformFrame', () => {
  it('keeps the fixed 15 × 12 m grid at 40 px/m for an empty or small plan', () => {
    const fixed = { minX: 0, minZ: 0, maxX: 15, maxZ: 12, pixelsPerMetre: 40, origin: [0, 0] };
    expect(freeformFrame([], 600, 480)).toEqual(fixed);
    expect(freeformFrame([[0, 0], [9.73, 0], [9.73, 5.7], [0, 5.7]], 600, 480)).toEqual(fixed);
  });

  it('grows to fit a 30 × 30 m draft with a margin', () => {
    const frame = freeformFrame([[0, 0], [30, 0], [30, 30], [0, 30]], 600, 480);
    expect(frame).toMatchObject({ minX: -1, minZ: -1, maxX: 31, maxZ: 31 });
    expect(frame.pixelsPerMetre * 32).toBeLessThanOrEqual(480);
    expect(frame.pixelsPerMetre).toBeCloseTo(480 / 32);
  });

  it('includes negative coordinates', () => {
    const frame = freeformFrame([[-2, -1], [5, -1], [5, 4], [-2, 4]], 600, 480);
    expect(frame.minX).toBe(-3);
    expect(frame.minZ).toBe(-2);
    expect(frame.origin[0]).toBeCloseTo(3 * frame.pixelsPerMetre);
    expect(frame.origin[1]).toBeCloseTo(2 * frame.pixelsPerMetre);
  });
});
