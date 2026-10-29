/**
 * Pointer-lock state of the desktop walkthrough.
 *
 * Mouse-look hides the cursor, so the tour cannot rely on a button for leaving it. The browser
 * releases the lock on the first Esc and does not deliver that keydown to the page; we turn that
 * into an explicit "paused" state (cursor back, pause card) instead of a silent unlock:
 *
 *   idle ──lock──▶ locked ──lock lost──▶ paused ──lock──▶ locked
 *     │                                    │
 *     └──────── lock error ────────────────┴──▶ dragLook (drag to look, cursor visible)
 *
 * `idle` is "never locked yet" (click to look). Leaving the tour resets everything to `idle`.
 */

/** Selector the pointer-lock click handler is bound to (the Canvas wrapper), so UI clicks never lock. */
export const WALK_LOCK_SELECTOR = '[data-walk-lock]';

export type WalkLockState = 'idle' | 'locked' | 'paused' | 'dragLook';

export type WalkLockEvent = { type: 'lockChange'; locked: boolean } | { type: 'lockError' };

/** A keydown that arrives this soon after the lock was lost is the Esc that released it (some browsers deliver it). */
export const ESC_ECHO_MS = 300;

export function reduceWalkLock(state: WalkLockState, event: WalkLockEvent): WalkLockState {
  if (event.type === 'lockChange') {
    if (event.locked) return 'locked';
    // Losing the lock mid-tour (Esc, alt-tab, the browser) pauses it; before the first lock nothing changed.
    return state === 'locked' ? 'paused' : state;
  }
  // The browser or an embedding iframe refused the lock. While a lock is held an error changes nothing.
  return state === 'locked' ? state : 'dragLook';
}

export type WalkExitKey = 'Escape' | 'KeyQ';

/**
 * Whether a key leaves the tour. Q always does; Esc does unless the pointer is still locked
 * (then the browser consumes it and shows the pause card instead).
 */
export function walkExitsOnKey(state: WalkLockState, key: string): boolean {
  if (key === 'KeyQ') return true;
  return key === 'Escape' && state !== 'locked';
}

type Listener = () => void;

let state: WalkLockState = 'idle';
let lostAt = Number.NEGATIVE_INFINITY;
const listeners = new Set<Listener>();

export const walkLock = {
  get: (): WalkLockState => state,
  dispatch(event: WalkLockEvent, now = performance.now()): void {
    const next = reduceWalkLock(state, event);
    if (next === 'paused') lostAt = now;
    if (next === state) return;
    state = next;
    listeners.forEach((listener) => listener());
  },
  /** True for the Esc keydown that some browsers deliver right after the lock it released. */
  isEscEcho(now = performance.now()): boolean {
    return state === 'paused' && now - lostAt < ESC_ECHO_MS;
  },
  reset(): void {
    const changed = state !== 'idle';
    state = 'idle';
    lostAt = Number.NEGATIVE_INFINITY;
    if (changed) listeners.forEach((listener) => listener());
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** Ask for the lock again (from a click: browsers need the user gesture). A refusal lands in `dragLook`. */
export function requestWalkLock(): void {
  const canvas = document.querySelector<HTMLElement>(`${WALK_LOCK_SELECTOR} canvas`);
  const refused = () => walkLock.dispatch({ type: 'lockError' });
  if (!canvas?.requestPointerLock) return refused();
  try {
    // Chromium returns a promise that rejects on refusal (alongside `pointerlockerror`).
    const result = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
    result?.catch?.(refused);
  } catch {
    refused();
  }
}
