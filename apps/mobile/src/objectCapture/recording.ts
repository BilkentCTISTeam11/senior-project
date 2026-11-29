/**
 * OC-12 P2.5 (docs/tasks/capture/OC-12-device-test-5-design.md §13): the JS side of the capture recorder.
 *
 * - The enable path: a capture is recorded (the start option `record: true`) only when BOTH hold:
 *   1. the build is the test stack (`productDepthCaptureEnabled()`, EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1; not `__DEV__`:
 *      the owner's device builds are also made with `-configuration Release`, docs/tasks/capture/OC-TEST-PLAN.md);
 *   2. the capture AI test route answered this account on this API: the last AI call's outcome, kept in AsyncStorage per
 *      API URL and owner. A parsed 200 or a server answer that is not "off" turns it on; 401/403/404 and the off codes
 *      (`aiTurnedOff`: the route is off, refused in production, or the account is not allow-listed) turn it off; a network
 *      failure leaves it as it was. No probe call is made, so a fresh install's first capture is not recorded.
 * - The events: every JS event goes through `recordProductDepthEvent` (fire and forget, never awaited by the controller).
 *   A new capture's id is known only when the native start resolves: the events are buffered (bounded) until then.
 *   Each event carries the JS clock (`t`, ms) and the last signals' native `timestamp` (`signalT`), so the order survives
 *   a late flush.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_URL } from '../config';
import { aiTurnedOff, CaptureAiError } from './captureAi';
import { productDepthCaptureEnabled, recordProductDepthEvent } from './depthCapture';

const ROUTE_KEY = 'oc12.captureAiRoute.v1';
const routeKey = (ownerKey: string) => `${ROUTE_KEY}:${API_URL.replace(/\/$/, '')}:${ownerKey}`;

/** The AI route's answer for the recorder: 'on', 'off' or null (no server answer: unchanged). */
export function captureAiRouteOutcome(error: unknown | null): 'on' | 'off' | null {
  if (error === null) return 'on';
  if (!(error instanceof CaptureAiError)) return null;
  if (aiTurnedOff(error)) return 'off';
  // A server answer that is not "off" (400, 413, 429, 502, 503 AI_UNAVAILABLE, 504): the route is there.
  return error.status > 0 ? 'on' : null;
}

export async function noteCaptureAiRoute(ownerKey: string, outcome: 'on' | 'off' | null): Promise<void> {
  if (outcome === null || !productDepthCaptureEnabled()) return;
  try { await AsyncStorage.setItem(routeKey(ownerKey), outcome); } catch { /* the next answer writes it again */ }
}

export async function captureAiRouteOn(ownerKey: string): Promise<boolean> {
  try { return (await AsyncStorage.getItem(routeKey(ownerKey))) === 'on'; } catch { return false; }
}

/** The start option: `{ record: true }` only on the test stack with the AI test route known on; else no key at all. */
export async function recordingStartOption(ownerKey: string): Promise<{ record?: true }> {
  if (!productDepthCaptureEnabled()) return {};
  return (await captureAiRouteOn(ownerKey)) ? { record: true } : {};
}

export type { RecordFields } from './guidedController';
type RecordFields = Record<string, unknown>;
export type RecordSend = (ownerKey: string, captureId: string, event: Record<string, unknown>) => Promise<boolean>;

/** The most events kept before the capture's id is known (the oldest beyond it are dropped). */
export const MAX_BUFFERED_EVENTS = 2000;

/**
 * One capture's JS events. `event` never throws and never waits; with recording off it does nothing at all (no bridge
 * call). `setCaptureId` flushes the buffer.
 */
export class CaptureRecorder {
  private captureId: string | null;
  private buffer: Record<string, unknown>[] = [];
  private signalT: number | null = null;
  dropped = 0;

  constructor(private readonly ownerKey: string, captureId: string | null, readonly on: boolean,
    private readonly now: () => number = () => Date.now(), private readonly send: RecordSend = recordProductDepthEvent) {
    this.captureId = captureId;
  }

  /** The last signals' native timestamp, put into every later event. */
  signal(timestamp: unknown): void {
    if (typeof timestamp === 'number' && Number.isFinite(timestamp)) this.signalT = timestamp;
  }

  event(event: string, fields: RecordFields = {}): void {
    if (!this.on) return;
    try {
      // `jsT` too: the native bridge may stamp its own `t` on the line.
      const now = this.now();
      const line = { ...fields, t: now, jsT: now, source: 'js', event, ...(this.signalT !== null ? { signalT: this.signalT } : {}) };
      if (this.captureId === null) {
        this.buffer.push(line);
        if (this.buffer.length > MAX_BUFFERED_EVENTS) { this.buffer.shift(); this.dropped += 1; }
        return;
      }
      this.post(line);
    } catch { /* never the controller's problem */ }
  }

  /** An event for this capture only (the confirm sheet after the run): nothing when the recorder is another capture's. */
  eventFor(captureId: string, event: string, fields: RecordFields = {}): void {
    if (this.captureId === captureId) this.event(event, fields);
  }

  setCaptureId(captureId: string): void {
    if (!this.on || this.captureId !== null) return;
    this.captureId = captureId;
    const lines = this.buffer;
    this.buffer = [];
    for (const line of lines) this.post(line);
  }

  private post(line: Record<string, unknown>): void {
    try { void Promise.resolve(this.send(this.ownerKey, this.captureId!, line)).catch(() => false); } catch { /* fire and forget */ }
  }
}
