import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_RETENTION_SWEEP_MS, startChatRetention, sweepChatRetention } from './chat-retention.js';

const logger = () => ({ info: vi.fn(), error: vi.fn() });
afterEach(() => vi.useRealTimers());

describe('AI-25 chat retention', () => {
  it('deletes expired or soft-deleted conversations in one parameterized statement and logs only the count', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 3 });
    const log = logger();
    const now = new Date('2026-11-09T12:34:56.789Z');
    await sweepChatRetention({ query }, log, now);
    const [sql, values] = query.mock.calls[0]!;
    expect(sql).toMatch(/DELETE FROM ai_conversations\s+WHERE updated_at < \(\$1::timestamptz AT TIME ZONE 'UTC'\) OR deleted_at IS NOT NULL/);
    // The parent-only DELETE relies on the migration's FK cascade, with no separate message deletion race.
    expect(sql).not.toMatch(/RETURNING|ai_chat_messages|SELECT/i);
    expect(values).toEqual([new Date('2026-10-10T12:34:56.789Z')]);
    expect(log.info.mock.calls).toEqual([[{ deleted: 3 }, 'chat retention sweep completed']]);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('reruns idempotently when nothing remains to delete', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rowCount: 2 }).mockResolvedValueOnce({ rowCount: 0 });
    const log = logger();
    const now = new Date('2026-11-09T00:00:00Z');
    await sweepChatRetention({ query }, log, now);
    await sweepChatRetention({ query }, log, now);
    expect(query.mock.calls[0]).toEqual(query.mock.calls[1]);
    expect(log.info.mock.calls.map(([counts]) => counts)).toEqual([{ deleted: 2 }, { deleted: 0 }]);
  });

  it('runs on startup and daily, skips overlapping sweeps, and waits for the query on shutdown', async () => {
    vi.useFakeTimers();
    let finish!: (result: { rowCount: number }) => void;
    const query = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue({ rowCount: 0 });
    const log = logger();
    const task = startChatRetention({ query }, log);
    expect(query).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CHAT_RETENTION_SWEEP_MS * 2);
    expect(query).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stop = task.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    finish({ rowCount: 4 });
    await stop;
    await vi.advanceTimersByTimeAsync(CHAT_RETENTION_SWEEP_MS * 2);
    expect(query).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('logs no error details and retries after failures on the next day', async () => {
    vi.useFakeTimers();
    const query = vi.fn().mockRejectedValueOnce(new Error('private conversation content')).mockResolvedValue({ rowCount: 0 });
    const log = logger();
    const task = startChatRetention({ query }, log);
    await vi.advanceTimersByTimeAsync(0);
    expect(log.error.mock.calls).toEqual([['chat retention sweep failed; will retry next interval']]);
    await vi.advanceTimersByTimeAsync(CHAT_RETENTION_SWEEP_MS);
    expect(query).toHaveBeenCalledTimes(2);
    expect(log.info).toHaveBeenCalledWith({ deleted: 0 }, 'chat retention sweep completed');
    await task.stop();
  });
});
