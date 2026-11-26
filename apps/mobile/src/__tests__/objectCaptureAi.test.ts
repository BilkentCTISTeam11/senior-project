import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  aiTurnedOff, CaptureAiError, captureAiErrorCode, GUIDE_TIMEOUT_MS, parseGuideResponse, parseRecogniseResponse, RECOGNISE_TIMEOUT_MS, requestGuide,
  requestRecognise,
} from '../objectCapture/captureAi';
import { diagnosticsDetail, failureFacts, MAX_DETAIL_LENGTH } from '../objectCapture/xhrPost';
import { fakeXhr, type FakeXhrRegistry } from '../test-utils/fakeXhr';

jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: async () => 'test-token' }) } }));

/**
 * OC-12 §20.3: the phone's reader of the two AI answers and its request. The shared fixtures are the server's
 * (packages/photo-model/src/fit/__fixtures__/capture-ai-*.json); the phone reads the same answers.
 */
const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
const fixture = (name: string) => JSON.parse(readFileSync(resolve(FIXTURES, name), 'utf8')) as Record<string, unknown>;
const RECOGNISE = fixture('capture-ai-recognise.json') as { answers: Record<string, unknown>[]; response: Record<string, unknown> };
const GUIDE = fixture('capture-ai-guide.json') as { answers: Record<string, unknown>[]; response: Record<string, unknown> };
const INVALID = fixture('capture-ai.invalid.json') as Record<'recognise' | 'guide', { name: string; patch?: Record<string, unknown>; remove?: string; value?: unknown }[]>;

const envelope = (kind: 'recognise' | 'guide', value: unknown) => ({ kind, answer: value, usd: 0.0003, ms: 1200 });

describe('parseRecogniseResponse', () => {
  it('reads the server\'s response and every fixture answer', () => {
    expect(parseRecogniseResponse(RECOGNISE.response)).toEqual({
      answer: { product: 'Berjer', parts: ['leg', 'seat', 'cushion', 'back', 'arm'], template: 'armchair', confidence: 0.82,
        reason: 'Upholstered bergère on four short wooden legs with a loose seat cushion and padded arms.' },
      usd: 0.000318, ms: 1430,
    });
    for (const value of RECOGNISE.answers) expect(parseRecogniseResponse(envelope('recognise', value))?.answer).toEqual(value);
    expect(parseRecogniseResponse(envelope('recognise', RECOGNISE.answers[2]))?.answer.template).toBe('none');
  });

  // The same rules as the server's reader: every case of the shared invalid list is refused.
  it.each(INVALID.recognise.map((c) => [c.name, c] as const))('refuses %s (the shared invalid list)', (_name, c) => {
    const base = { ...RECOGNISE.answers[0]! };
    if (c.remove) delete base[c.remove];
    const value = 'value' in c ? c.value : { ...base, ...c.patch };
    expect(parseRecogniseResponse(envelope('recognise', value))).toBeNull();
  });

  it.each<[string, unknown]>([
    ['another kind', { ...RECOGNISE.response, kind: 'guide' }],
    ['no cost', { ...RECOGNISE.response, usd: undefined }],
    ['a negative time', { ...RECOGNISE.response, ms: -1 }],
    ['no answer', { kind: 'recognise', usd: 0, ms: 0 }],
    ['not an object', 'Berjer'],
    ['a confidence below 0', envelope('recognise', { ...RECOGNISE.answers[0], confidence: -0.1 })],
  ])('refuses %s', (_name, value) => {
    expect(parseRecogniseResponse(value)).toBeNull();
  });

  // OC-12 §20 review: the name is shown on the line, so a bidi control (an embedding, override or isolate) is refused too.
  it.each(['202A', '202B', '202C', '202D', '202E', '2066', '2067', '2068', '2069'])('refuses a product name with the bidi control U+%s', (hex) => {
    const control = String.fromCharCode(parseInt(hex, 16));
    expect(parseRecogniseResponse(envelope('recognise', { ...RECOGNISE.answers[0], product: `Ber${control}jer` }))).toBeNull();
    expect(parseGuideResponse(envelope('guide', { blurred: false, partsSeen: [], next: { side: 'top', reason: `üst${control}ten` } }))).toBeNull();
  });
});

describe('parseGuideResponse', () => {
  it('reads the server\'s response and every fixture answer (the reason in `next`)', () => {
    expect(parseGuideResponse(GUIDE.response)).toEqual({ answer: { blurred: false, partsSeen: ['seat', 'cushion', 'arm', 'back'], next: { side: 'left' },
      reason: 'The left side has not been seen yet.' },
      usd: 0.000196, ms: 980 });
    expect(GUIDE.answers.map((value) => parseGuideResponse(envelope('guide', value))?.answer.next))
      .toEqual([{ side: 'left' }, { part: 'leg' }, { side: 'front' }, null]);
    expect(parseGuideResponse(envelope('guide', GUIDE.answers[2]))?.answer.blurred).toBe(true);
  });

  it('keeps the reason of `next` and has none with no next', () => {
    expect(parseGuideResponse(envelope('guide', { blurred: false, partsSeen: [], next: { part: 'arm', reason: 'Kolçak görünmedi.' } }))?.answer)
      .toEqual({ blurred: false, partsSeen: [], next: { part: 'arm' }, reason: 'Kolçak görünmedi.' });
    expect(parseGuideResponse(envelope('guide', GUIDE.answers[3]))?.answer.reason).toBeNull();
  });

  it.each(INVALID.guide.map((c) => [c.name, c] as const))('refuses %s (the shared invalid list)', (_name, c) => {
    const base = { ...GUIDE.answers[0]! };
    if (c.remove) delete base[c.remove];
    const value = 'value' in c ? c.value : { ...base, ...c.patch };
    expect(parseGuideResponse(envelope('guide', value))).toBeNull();
  });

  it.each<[string, unknown]>([
    ['a reason at the top (not the server\'s shape)', envelope('guide', { blurred: false, partsSeen: [], next: null, reason: 'x' })],
    ['a duplicate part', envelope('guide', { blurred: false, partsSeen: ['arm', 'arm'], next: null })],
    ['an unknown part to see next', envelope('guide', { blurred: false, partsSeen: [], next: { part: 'wheel', reason: 'x' } })],
    ['another kind', { ...GUIDE.response, kind: 'recognise' }],
  ])('refuses %s', (_name, value) => {
    expect(parseGuideResponse(value)).toBeNull();
  });
});

describe('requestRecognise and requestGuide', () => {
  let xhr: FakeXhrRegistry;
  afterEach(() => xhr?.restore());
  const ok = (body: unknown) => () => ({ status: 200, body });

  it('posts through XMLHttpRequest: the request field first, then the images as {uri,name,type}, with the token; leaves an unconfirmed size out', async () => {
    xhr = fakeXhr(ok(RECOGNISE.response));
    const reply = await requestRecognise([{ uri: 'file:///c/000.ai.jpg' }, { uri: 'file:///c/001.ai.jpg' }, { uri: 'file:///c/002.ai.jpg' }],
      { product: 'nebran deri' }, null, 'tr', { xhr: xhr.create, token: async () => 'test-token' });
    expect(reply.answer.template).toBe('armchair');
    const request = xhr.requests[0]!;
    expect(request.method).toBe('POST');
    expect(request.url).toMatch(/\/vendor\/product-captures\/ai$/);
    // The token, and no Content-Type by hand (React Native supplies the multipart boundary).
    expect(request.headers).toEqual({ Authorization: 'Bearer test-token' });
    expect(request.timeout).toBe(RECOGNISE_TIMEOUT_MS);
    // At most two stills; the server's reader refuses `confirmedSize: null`, so it is absent.
    expect(request.parts.map(([field]) => field)).toEqual(['request', 'images', 'images']);
    expect(JSON.parse(request.parts[0]![1] as string)).toEqual({ kind: 'recognise', locale: 'tr', hints: { product: 'nebran deri' } });
    expect(request.parts.slice(1).map(([, part]) => part)).toEqual([{ uri: 'file:///c/000.ai.jpg', name: 'image-0.jpg', type: 'image/jpeg' },
      { uri: 'file:///c/001.ai.jpg', name: 'image-1.jpg', type: 'image/jpeg' }]);
    await requestRecognise([{ uri: 'file:///a.jpg' }], {}, { width: 0.74, depth: 0.78, height: 0.96 }, 'en', { xhr: xhr.create, token: async () => 't' });
    expect(JSON.parse(xhr.requests[1]!.parts[0]![1] as string)).toEqual({ kind: 'recognise', locale: 'en', hints: {},
      confirmedSize: { width: 0.74, depth: 0.78, height: 0.96 } });
  });

  it('device test 2: never uses the global fetch (expo/fetch refuses {uri} parts)', async () => {
    xhr = fakeXhr(ok(GUIDE.response));
    const fetchSpy = jest.spyOn(globalThis, 'fetch' as never);
    await requestGuide({ uri: 'file:///c/003.ai.jpg' }, { sidesSeen: [], partsSeen: [] }, [], null, 'tr', { xhr: xhr.create, token: async () => 't' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhr.requests).toHaveLength(1);
    fetchSpy.mockRestore();
  });

  it('sends only hints the server takes (lower-case keys, one-line values, at most 8) and a confirmed size in its range', async () => {
    xhr = fakeXhr(ok(RECOGNISE.response));
    const many = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`part_${'abcdefghij'[i]}`, 'oak']));
    await requestRecognise([], { product: '  nebran deri ', Seat: 'x', leg2: 'y', back: '   ', arm: 'a\nb', ...many }, { width: 6, depth: 1, height: 1 }, 'tr',
      { xhr: xhr.create, token: async () => 't' });
    const sent = JSON.parse(xhr.requests[0]!.parts[0]![1] as string) as { hints: Record<string, string>; confirmedSize?: unknown };
    expect(sent.hints.product).toBe('nebran deri');
    expect(Object.keys(sent.hints)).toHaveLength(8);
    expect(Object.keys(sent.hints).every((k) => /^[a-z][a-z_]{0,31}$/.test(k))).toBe(true);
    expect(sent).not.toHaveProperty('confirmedSize');
  });

  it('sends one image with the coverage, the parts and the product\'s name for a guide', async () => {
    xhr = fakeXhr(ok(GUIDE.response));
    const reply = await requestGuide({ uri: 'file:///c/003.ai.jpg' }, { sidesSeen: ['front'], partsSeen: ['seat'] }, ['leg', 'seat', 'arm'], 'Berjer', 'tr',
      { xhr: xhr.create, token: async () => 't' });
    expect(reply.answer.next).toEqual({ side: 'left' });
    const request = xhr.requests[0]!;
    expect(request.timeout).toBe(GUIDE_TIMEOUT_MS);
    expect(request.parts.map(([field]) => field)).toEqual(['request', 'images']);
    expect(JSON.parse(request.parts[0]![1] as string)).toEqual({ kind: 'guide', locale: 'tr', coverage: { sidesSeen: ['front'], partsSeen: ['seat'] },
      parts: ['leg', 'seat', 'arm'], product: 'Berjer' });
    expect(request.parts[1]![1]).toEqual({ uri: 'file:///c/003.ai.jpg', name: 'image-0.jpg', type: 'image/jpeg' });
  });

  it.each([
    ['404 while off', 404, { code: 'NOT_FOUND' }, 'NOT_FOUND', true],
    ['403 off the test list', 403, { code: 'AI_NOT_OPEN' }, 'AI_NOT_OPEN', true],
    ['400 a refused request', 400, { code: 'AI_REQUEST_INVALID' }, 'AI_REQUEST_INVALID', false],
    ['502 an invalid answer', 502, { code: 'AI_INVALID_ANSWER' }, 'AI_INVALID_ANSWER', false],
    ['503 out of budget', 503, { code: 'AI_BUDGET' }, 'AI_BUDGET', true],
    ['503 unavailable', 503, { code: 'AI_UNAVAILABLE' }, 'AI_UNAVAILABLE', false],
    ['504 the model timed out', 504, { code: 'AI_TIMEOUT' }, 'AI_TIMEOUT', false],
    ['a plain-text error', 500, 'oops', 'HTTP_ERROR', false],
    ['an answer outside the contract', 200, { kind: 'recognise', answer: {}, usd: 0, ms: 0 }, 'INVALID_RESPONSE', false],
  ])('throws the code on %s (and whether the capture stops calling)', async (_name, status, body, code, off) => {
    xhr = fakeXhr(() => ({ status, body }));
    const error = await requestRecognise([{ uri: 'file:///a.jpg' }], {}, null, 'tr', { xhr: xhr.create, token: async () => 't' }).catch((e: unknown) => e);
    expect(error).toEqual(new CaptureAiError(code, status));
    expect(aiTurnedOff(error)).toBe(off);
    expect(captureAiErrorCode(error)).toBe(code);
    // The diagnostics reason: the status, never the body.
    if (status !== 200) expect((error as CaptureAiError).detail).toBe(`HTTP ${status}`);
  });

  it('a network error: NETWORK with the native error text as the reason (no URL, no token)', async () => {
    xhr = fakeXhr(() => ({ error: 'Could not connect to the server. https://api.renoda.app/vendor/product-captures/ai?x=1 Bearer abc.def' }));
    const error = await requestGuide({ uri: 'file:///a.jpg' }, { sidesSeen: [], partsSeen: [] }, [], null, 'tr', { xhr: xhr.create, token: async () => 't' })
      .catch((e: unknown) => e) as CaptureAiError;
    expect(error).toEqual(new CaptureAiError('NETWORK', 0));
    expect(error.detail).toBe('Could not connect to the server. <url> Bearer <token>');
    expect(error.detail).not.toMatch(/renoda|abc\.def|\?x=1/);
  });

  it('the XHR timeout and our own deadline are TIMEOUT; the deadline aborts the request; an abort from elsewhere is NETWORK', async () => {
    xhr = fakeXhr(() => 'timeout');
    await expect(requestGuide({ uri: 'file:///a.jpg' }, { sidesSeen: [], partsSeen: [] }, [], null, 'tr', { xhr: xhr.create, token: async () => 't' }))
      .rejects.toEqual(new CaptureAiError('TIMEOUT', 0));
    xhr.restore();
    // The server never answers: our 5 ms deadline settles TIMEOUT and aborts.
    xhr = fakeXhr(null);
    const hanging = await requestRecognise([], {}, null, 'tr', { xhr: xhr.create, token: async () => 't', timeoutMs: 5 }).catch((e: unknown) => e) as CaptureAiError;
    expect(hanging).toEqual(new CaptureAiError('TIMEOUT', 0));
    expect(hanging.detail).toBe('deadline 5 ms');
    expect(xhr.requests[0]!.aborted).toBe(true);
    // An abort that is not our deadline (the OS cancelled the request).
    const aborted = requestRecognise([], {}, null, 'tr', { xhr: xhr.create, token: async () => 't' }).catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 0));
    xhr.requests[1]!.abort();
    const error = await aborted as CaptureAiError;
    expect(error).toEqual(new CaptureAiError('NETWORK', 0));
    expect(error.detail).toBe('aborted');
  });

  it('no token: UNAUTHORIZED and no request', async () => {
    xhr = fakeXhr(ok(RECOGNISE.response));
    await expect(requestRecognise([], {}, null, 'tr', { xhr: xhr.create, token: async () => null })).rejects.toEqual(new CaptureAiError('UNAUTHORIZED', 401));
    expect(xhr.requests).toHaveLength(0);
    expect([RECOGNISE_TIMEOUT_MS, GUIDE_TIMEOUT_MS]).toEqual([5000, 4000]);
    expect(captureAiErrorCode(new Error('x'))).toBe('UNKNOWN');
  });
});

describe('device test 2: why the calls never reached the server', () => {
  // The app's global fetch is expo/fetch (expo/src/winter/runtime.native.ts); its FormData conversion refuses React
  // Native's `{uri}` file parts, so the old fetch-based calls rejected at once (NETWORK after 18-35 ms on the phone).
  it('expo/fetch\'s FormData conversion throws on a {uri} part', async () => {
    // The installed expo package's own source (not type-checked here: it is the package's).
    const { convertFormDataAsync } = jest.requireActual<{ convertFormDataAsync(form: FormData): Promise<unknown> }>('expo/src/winter/fetch/convertFormData');
    const form = { entries: () => [['request', '{}'], ['images', { uri: 'file:///c/000.ai.jpg', name: 'image-0.jpg', type: 'image/jpeg' }]] } as unknown as FormData;
    await expect(convertFormDataAsync(form)).rejects.toThrow('Unsupported FormDataPart implementation');
  });
});

describe('device test 2: the diagnostics reason', () => {
  it('is one line of at most 120 characters, without URLs, tokens or control characters', () => {
    expect(diagnosticsDetail('a\n\tb‮c  ')).toBe('a b c');
    expect(diagnosticsDetail('x'.repeat(300))).toHaveLength(MAX_DETAIL_LENGTH);
    expect(diagnosticsDetail('see file:///var/mobile/x.jpg?token=1')).toBe('see <url>');
    expect(diagnosticsDetail(42)).toBe('');
    expect(failureFacts(new CaptureAiError('AI_BUDGET', 503, 'HTTP 503'))).toEqual({ status: 503, detail: 'HTTP 503' });
    expect(failureFacts(new CaptureAiError('NETWORK', 0, 'The network connection was lost.'))).toEqual({ detail: 'The network connection was lost.' });
    expect(failureFacts(Object.assign(new Error('NO_MASK'), { code: 'NO_MASK' }))).toEqual({});
    expect(failureFacts(new TypeError('Unsupported FormDataPart implementation'))).toEqual({ detail: 'Unsupported FormDataPart implementation' });
  });
});
