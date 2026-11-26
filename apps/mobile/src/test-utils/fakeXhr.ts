/**
 * OC-12 device test 2: a fake XMLHttpRequest for the guided capture's multipart POSTs (xhrPost.ts). Each sent request is
 * kept with its method, URL, headers, timeout and FormData parts (the parts as appended: React Native's `{uri, name,
 * type}` objects are kept as they are, which the test environment's FormData would not do). The responder answers a
 * request when it is sent; without an answer it hangs until the test calls `respond`, `fail`, `timeOut` or `abort`.
 */
export type FakeAnswer = { status: number; body: unknown } | { error: string } | 'timeout';

export class FakeXhr {
  method = '';
  url = '';
  headers: Record<string, string> = {};
  timeout = 0;
  withCredentials = true;
  parts: [string, unknown][] = [];
  status = 0;
  responseText = '';
  aborted = false;
  sent = false;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor(private readonly registry: FakeXhrRegistry) {}

  open(method: string, url: string): void { this.method = method; this.url = url; }
  setRequestHeader(name: string, value: string): void { this.headers[name] = value; }
  send(body: unknown): void {
    this.sent = true;
    this.parts = this.registry.partsOf(body);
    this.registry.requests.push(this);
    const answer = this.registry.responder?.(this);
    if (answer !== undefined) queueMicrotask(() => this.answer(answer));
  }
  abort(): void { this.aborted = true; this.onabort?.(); }

  answer(answer: FakeAnswer): void {
    if (answer === 'timeout') this.timeOut();
    else if ('error' in answer) this.fail(answer.error);
    else this.respond(answer.status, answer.body);
  }
  respond(status: number, body: unknown): void {
    this.status = status;
    this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
    this.onload?.();
  }
  /** A network error: React Native puts the native error's text in responseText. */
  fail(text: string): void { this.status = 0; this.responseText = text; this.onerror?.(); }
  timeOut(): void { this.ontimeout?.(); }
}

export class FakeXhrRegistry {
  requests: FakeXhr[] = [];
  responder: ((xhr: FakeXhr) => FakeAnswer | undefined) | null = null;
  private readonly bodies = new WeakMap<object, [string, unknown][]>();
  private appendSpy: jest.SpyInstance | null = null;
  private original: typeof XMLHttpRequest | undefined;

  /** A factory for `deps.xhr`. */
  readonly create = (): XMLHttpRequest => new FakeXhr(this) as unknown as XMLHttpRequest;

  partsOf(body: unknown): [string, unknown][] {
    return body && typeof body === 'object' ? [...(this.bodies.get(body) ?? [])] : [];
  }

  /** Records FormData parts as appended; with `global`, the global XMLHttpRequest is this fake too (the screen's calls). */
  install(options: { global?: boolean } = {}): this {
    const bodies = this.bodies;
    this.appendSpy = jest.spyOn(FormData.prototype, 'append').mockImplementation(function (this: FormData, name: string, value: unknown) {
      const parts = bodies.get(this) ?? [];
      parts.push([name, value]);
      bodies.set(this, parts);
    } as never);
    if (options.global) {
      this.original = global.XMLHttpRequest;
      const create = this.create;
      global.XMLHttpRequest = function FakeXMLHttpRequest() { return create(); } as unknown as typeof XMLHttpRequest;
    }
    return this;
  }

  restore(): void {
    this.appendSpy?.mockRestore();
    this.appendSpy = null;
    if (this.original) global.XMLHttpRequest = this.original;
    this.original = undefined;
  }
}

export function fakeXhr(responder: ((xhr: FakeXhr) => FakeAnswer | undefined) | null = null, options: { global?: boolean } = {}): FakeXhrRegistry {
  const registry = new FakeXhrRegistry();
  registry.responder = responder;
  return registry.install(options);
}
