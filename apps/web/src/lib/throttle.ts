/**
 * Leading + trailing throttle: the first call goes out at once, later calls within `ms` collapse to the latest one, sent when
 * the window ends. `flush(...args)` sends now (and drops a pending trailing call). `cancel()` drops a pending call.
 */
export function throttle<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let last = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: A | null = null;
  const send = (args: A) => {
    last = Date.now();
    fn(...args);
  };
  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending = null;
  };
  return {
    call(...args: A) {
      const wait = ms - (Date.now() - last);
      if (wait <= 0 && timer === null) { send(args); return; }
      pending = args;
      timer ??= setTimeout(() => {
        const next = pending;
        timer = null;
        pending = null;
        if (next) send(next);
      }, Math.max(0, wait));
    },
    flush(...args: A) {
      clear();
      send(args);
    },
    cancel: clear,
  };
}
