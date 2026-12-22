/**
 * OC-12 P2.5 (docs/tasks/capture/OC-12-device-test-5-design.md §13): the JS side of the capture recorder.
 *
 * - The enable path: a capture is recorded (the start option `record: true`) only when BOTH hold:
 *   1. the build is the test stack (`productDepthCaptureEnabled()`, EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1; not `__DEV__`:
 *      the owner's device builds are also made with `-configuration Release`, docs/tasks/capture/OC-TEST-PLAN.md);
 *   2. the capture AI test route answered this account on this API: the last AI call's outcome, kept in AsyncStorage per
 *      API URL and owner. A 200 or a code the route returns only after its allow-list check (`ROUTE_ANSWER_CODES`) turns it
 *      on; 401/403/404 and the off codes (`aiTurnedOff`: the route is off, refused in production, or the account is not
 *      allow-listed) turn it off; a network failure, a bare 429/5xx/413 or HTTP_ERROR leaves it as it was. With no outcome
 *      stored yet, one free probe (an empty multipart, refused with 400 before the ledger) decides the first capture.
 * - Never recorded: the AI's product label and free text (`product`, `reason`) and the prompt's shown line (review M2).
 * - The events: every JS event goes through `recordProductDepthEvent` (fire and forget, never awaited by the controller).
 *   A new capture's id is known only when the native start resolves: the events are buffered (bounded) until then.
 *   Each event carries the JS clock (`t`, ms) and the last signals' native `timestamp` (`signalT`), so the order survives
 *   a late flush.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_URL } from '../config';
import { aiTurnedOff, CaptureAiError, probeCaptureAi } from './captureAi';
import { productDepthCaptureEnabled, recordProductDepthEvent } from './depthCapture';

const ROUTE_KEY = 'oc12.captureAiRoute.v1';
const routeKey = (ownerKey: string) => `${ROUTE_KEY}:${API_URL.replace(/\/$/, '')}:${ownerKey}`;

/** The AI route's answer for the recorder: 'on', 'off' or null (no server answer: unchanged). */
export function captureAiRouteOutcome(error: unknown | null): 'on' | 'off' | null {
  if (error === null) return 'on';
  if (!(error instanceof CaptureAiError)) return null;
  // OC-14 Finding D: AI_BUDGET is thrown after the allow-list gate (the route answered this account): the recorder stays on
  // (the controller still turns the AI off for the capture). 401/403/404 keep turning it off.
  if (error.code === 'AI_BUDGET' && error.status !== 401 && error.status !== 403 && error.status !== 404) return 'on';
  if (aiTurnedOff(error)) return 'off';
  // Review I1: 'on' only for a 200 (an unreadable answer) or a code the route gives only after its allow-list check. A bare
  // 429, 5xx or 413 (a proxy, the throttler or the body limit can answer before the gate) and HTTP_ERROR say nothing.
  if (error.status === 200) return 'on';
  return (ROUTE_ANSWER_CODES as readonly string[]).includes(error.code) ? 'on' : null;
}

/** The codes `vendor/product-captures/ai` returns only after its allow-list check (the gate interceptor runs first). */
export const ROUTE_ANSWER_CODES = ['AI_REQUEST_INVALID', 'AI_IMAGE_COUNT', 'AI_IMAGE_INVALID', 'AI_IMAGE_TOO_LARGE', 'MULTIPART_LIMIT',
  'MULTIPART_INVALID', 'OBJECT_CAPTURE_CONSENT_REQUIRED', 'OBJECT_CAPTURE_CONSENT_OUTDATED', 'AI_INVALID_ANSWER', 'AI_UNAVAILABLE',
  'AI_TIMEOUT'] as const;

export async function noteCaptureAiRoute(ownerKey: string, outcome: 'on' | 'off' | null): Promise<void> {
  if (outcome === null || !productDepthCaptureEnabled()) return;
  try { await AsyncStorage.setItem(routeKey(ownerKey), outcome); } catch { /* the next answer writes it again */ }
}

export async function captureAiRouteOn(ownerKey: string): Promise<boolean> {
  try { return (await AsyncStorage.getItem(routeKey(ownerKey))) === 'on'; } catch { return false; }
}

/** The stored outcome for this API URL and owner: 'on', 'off' or null (none yet, or unreadable). */
async function storedRoute(ownerKey: string): Promise<'on' | 'off' | null> {
  try {
    const value = await AsyncStorage.getItem(routeKey(ownerKey));
    return value === 'on' || value === 'off' ? value : null;
  } catch { return null; }
}

/** The probes started in this process, per route key (a second capture before the first probe settles waits on it). */
const probes = new Map<string, Promise<void>>();
/** Tests only. */
export function resetCaptureAiProbes(): void { probes.clear(); }

/**
 * Review (the first capture after install): with the flag on and no outcome stored for this API URL and owner, ONE free
 * probe of the AI route (`probeCaptureAi`, refused with 400 before the ledger), its result through the I1 rule. At most
 * once per install per owner and API (a stored marker, written before the call), and never with an outcome stored.
 */
export async function probeCaptureAiRoute(ownerKey: string, probe: () => Promise<unknown> = probeCaptureAi): Promise<void> {
  if (!ownerKey || !productDepthCaptureEnabled()) return;
  const key = routeKey(ownerKey);
  const running = probes.get(key);
  if (running) return running;
  const job = (async () => {
    if ((await storedRoute(ownerKey)) !== null) return;
    // Once per install per owner and API, whatever it gives: the marker goes first (a failed write: no probe).
    const marker = `${key}:probed`;
    if ((await AsyncStorage.getItem(marker)) !== null) return;
    await AsyncStorage.setItem(marker, '1');
    let outcome: 'on' | 'off' | null;
    try { await probe(); outcome = captureAiRouteOutcome(null); } catch (error) { outcome = captureAiRouteOutcome(error); }
    await noteCaptureAiRoute(ownerKey, outcome);
  })().catch(() => undefined);
  probes.set(key, job);
  return job;
}

/**
 * The start option: `{ record: true }` only on the test stack with the AI test route known on; else no key at all. With
 * no outcome stored yet, the one probe first (`probeCaptureAiRoute`).
 */
export async function recordingStartOption(ownerKey: string, probe?: () => Promise<unknown>): Promise<{ record?: true }> {
  if (!productDepthCaptureEnabled()) return {};
  await probeCaptureAiRoute(ownerKey, probe);
  return (await captureAiRouteOn(ownerKey)) ? { record: true } : {};
}

/** Review M2: an AI answer for the recording, without its product label and free text (`product`, `reason`). */
export function recordedAnswer(answer: unknown): unknown {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return answer;
  const { product: _product, reason: _reason, ...rest } = answer as Record<string, unknown>;
  return rest;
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
