import { afterEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({
  events: [] as string[],
  query: vi.fn(),
  getJobs: vi.fn(),
  add: vi.fn(),
  close: vi.fn(),
  disconnect: vi.fn(),
  end: vi.fn(),
  error: vi.fn(),
}));
vi.mock('./config.js', () => ({
  config: {
    NODE_ENV: 'production',
    LOG_LEVEL: 'silent',
    WORKER_TMP_DIR: '/tmp/keyif-m8-17-worker-tmp',
    REDIS_URL: 'unused',
    ROOM_CAPTURE_CONCURRENCY: 2,
  },
}));
vi.mock('./db.js', () => ({
  pool: {
    query: (...args: unknown[]) => {
      state.events.push('query');
      return state.query(...args);
    },
    end: state.end,
  },
}));
vi.mock('./pipeline.js', () => ({ handleJob: vi.fn() }));
vi.mock('node:fs/promises', () => ({ mkdir: vi.fn().mockResolvedValue(undefined) }));
vi.mock('pino', () => ({ default: () => ({ info: vi.fn(), error: state.error }) }));
vi.mock('ioredis', () => ({
  Redis: class {
    disconnect = state.disconnect;
  },
}));
vi.mock('bullmq', () => ({
  Queue: class {
    getJobs = state.getJobs;
    add = state.add;
    close = state.close;
  },
  Worker: class {
    on() {
      return this;
    }
    close = state.close;
  },
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it('startup installs signals before a nonblocking sweep; hung Redis sweeps cannot overlap; shutdown is bounded', async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.clearAllMocks();
  state.events.length = 0;
  state.query.mockResolvedValue({ rows: [{ id: 'pending-room' }] });
  state.getJobs.mockImplementation(() => new Promise(() => {}));
  state.close.mockImplementation(() => new Promise(() => {}));
  state.end.mockImplementation(() => new Promise(() => {}));
  const signals = new Map<string, () => void>();
  vi.spyOn(process, 'on').mockImplementation((event, listener) => {
    state.events.push(String(event));
    signals.set(String(event), listener as () => void);
    return process;
  });
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  await import('./main.js'); // A top-level await on Redis would prevent this from resolving.
  expect(state.events.indexOf('SIGINT')).toBeLessThan(state.events.indexOf('query'));
  expect(state.events.indexOf('SIGTERM')).toBeLessThan(state.events.indexOf('query'));
  expect(state.getJobs).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(state.error).toHaveBeenCalledWith(expect.stringContaining('timed out'));
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(state.getJobs).toHaveBeenCalledTimes(1);
  signals.get('SIGTERM')!();
  await vi.advanceTimersByTimeAsync(3_501);
  expect(state.close).toHaveBeenCalledTimes(3); // both consumers plus their queue
  expect(state.disconnect).toHaveBeenCalled();
  expect(exit).toHaveBeenCalledWith(0);
  expect(vi.getTimerCount()).toBe(0);
});
