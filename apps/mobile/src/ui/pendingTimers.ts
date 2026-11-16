/**
 * Timers that deliberately outlive the component that started them (a spoken confirmation after its card has closed), kept in a
 * registry so nothing is left running: the app cancels them on sign-out/teardown, and the Jest setup cancels them after every
 * test (a late callback must never fire inside another test file's environment). No React Native import: safe in a setup file.
 */
const pending = new Set<ReturnType<typeof setTimeout>>();

/** Like `setTimeout`, but tracked. Returns the cancel function. */
export function scheduleTracked(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(() => {
    pending.delete(timer);
    callback();
  }, delayMs);
  pending.add(timer);
  return () => {
    clearTimeout(timer);
    pending.delete(timer);
  };
}

/** Cancels every tracked timer that has not fired yet. */
export function cancelTrackedTimers(): void {
  for (const timer of pending) clearTimeout(timer);
  pending.clear();
}

export function trackedTimerCount(): number {
  return pending.size;
}
