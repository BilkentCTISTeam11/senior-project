import { parseWebToHost, type HostToWeb, type WebToHost } from '../editor/protocol';

interface HostBridgeOptions {
  send: (message: HostToWeb) => void;
  getToken: () => Promise<string | null>;
  refresh: () => Promise<string | null>;
  locale: () => 'tr' | 'en';
  onReady: () => void;
  onMessage: (message: WebToHost) => void;
  onAuthError: () => void;
  sendTokenOnReady: boolean;
  /**
   * M4: the page met 403 STEP_UP_REQUIRED. Shows the native prompt for `method`, calls POST /auth/step-up with the native session
   * and resolves true when it passed. Missing (the editor): every `auth/stepUp` is answered `ok: false` at once.
   */
  stepUp?: (method: 'totp' | 'password') => Promise<boolean>;
}

/** M4: prompts per minute a page may ask for (each one is a native dialog the person sees). */
export const STEP_UP_PROMPTS_PER_MINUTE = 5;

/** Only the native session may refresh. Duplicate requests coalesce; abuse is rate limited. */
export function createHostBridgeCore(options: HostBridgeOptions) {
  let refreshInFlight = false;
  let refreshTimes: number[] = [];
  let stepUpInFlight = false;
  let stepUpTimes: number[] = [];
  let generation = 0;
  async function deliver(refresh: boolean) {
    const current = generation;
    try {
      const accessToken = await (refresh ? options.refresh() : options.getToken());
      if (generation !== current) return;
      options.send({ type: 'auth/token', accessToken });
      if (!refresh) options.send({ type: 'locale', lng: options.locale() });
      if (!accessToken) options.onAuthError();
    } catch {
      if (generation === current) options.onAuthError();
    }
  }
  /**
   * M4: one native prompt at a time; a second request while one is open, a host without a prompt and a page over the rate limit
   * are answered `ok: false` at once. On success the page first gets a fresh `auth/token` (the plan's hand-off; the check itself
   * is kept by the server for the session), then the result. A reload or teardown meanwhile drops the answer.
   */
  async function stepUp(requestId: string, method: 'totp' | 'password') {
    const answer = (ok: boolean) => options.send({ type: 'auth/stepUpResult', requestId, ok });
    if (!options.stepUp || stepUpInFlight) { answer(false); return; }
    const now = Date.now();
    stepUpTimes = stepUpTimes.filter((time) => now - time < 60_000);
    if (stepUpTimes.length >= STEP_UP_PROMPTS_PER_MINUTE) {
      options.send({ type: 'error', message: 'auth/stepUp rate limit exceeded' });
      answer(false);
      return;
    }
    stepUpTimes.push(now);
    stepUpInFlight = true;
    const current = generation;
    try {
      const ok = await options.stepUp(method);
      if (generation !== current) return;
      if (ok) {
        const accessToken = await options.getToken();
        if (generation !== current) return;
        if (!accessToken) { options.onAuthError(); answer(false); return; }
        options.send({ type: 'auth/token', accessToken });
      }
      answer(ok);
    } catch {
      if (generation === current) answer(false);
    } finally {
      stepUpInFlight = false;
    }
  }
  return {
    reset() { generation += 1; },
    async receive(raw: unknown) {
      const message = parseWebToHost(raw);
      if (!message) return;
      if (message.type === 'ready') {
        options.onReady();
        if (options.sendTokenOnReady) await deliver(false);
      } else if (message.type === 'auth/refresh') {
        if (refreshInFlight) return;
        const now = Date.now();
        refreshTimes = refreshTimes.filter((time) => now - time < 60_000);
        if (refreshTimes.length >= 3) {
          options.send({ type: 'error', message: 'auth/refresh rate limit exceeded' });
          return;
        }
        refreshTimes.push(now);
        refreshInFlight = true;
        try { await deliver(true); } finally { refreshInFlight = false; }
      } else if (message.type === 'auth/stepUp') {
        await stepUp(message.requestId, message.method);
      } else options.onMessage(message);
    },
  };
}
