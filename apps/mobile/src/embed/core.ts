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
}

/** Only the native session may refresh. Duplicate requests coalesce; abuse is rate limited. */
export function createHostBridgeCore(options: HostBridgeOptions) {
  let refreshInFlight = false;
  let refreshTimes: number[] = [];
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
      } else options.onMessage(message);
    },
  };
}
