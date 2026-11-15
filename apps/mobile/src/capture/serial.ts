/**
 * One queue per key: the jobs of a key run one after the other, whatever their outcome. The consent purge, the `/me` sweep and the
 * CAPTURE purge can all reach the same raw-scan files or crop sidecar at once; two native strip/delete passes over the same files must
 * never overlap (M9-3c).
 */
const tails = new Map<string, Promise<unknown>>();

export function serialized<T>(key: string, job: () => Promise<T>): Promise<T> {
  const previous = tails.get(key);
  // With nothing queued the job starts at once (the sign-out clean-up must not wait a tick); otherwise it waits for the queue.
  const run = previous ? previous.then(job, job) : (async () => job())();
  const tail = run.catch(() => {});
  tails.set(key, tail);
  void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
  return run;
}
