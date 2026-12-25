/** A refresh takes the server 25 s at most (its wait for the account's lock included). */
const WAIT_MS = 30_000;

/**
 * GENEL-22: runs `task` while no other tab of this browser changes the refresh cookie. Without Web Locks (plain http, an old browser), or when
 * another tab keeps the lock too long, it runs all the same. A closed tab gives its lock back by itself.
 */
export async function withAuthLock<T>(task: () => Promise<T>): Promise<T> {
  let running: Promise<T> | undefined;
  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), WAIT_MS);
  try {
    // Absent outside a secure context, whatever the DOM types say.
    const locks = navigator.locks as LockManager | undefined;
    await locks?.request('keyif.auth', { signal: waiting.signal }, () => {
      clearTimeout(timer);
      running = task();
      return running;
    });
  } catch {
    // Never granted, or the task's own failure, which `running` carries.
  } finally {
    clearTimeout(timer);
  }
  return running ?? task();
}
