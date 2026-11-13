import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_RETENTION_SWEEP_MS, startChatRetention, sweepChatRetention } from './chat-retention.js';

const logger = () => ({ info: vi.fn(), error: vi.fn() });
afterEach(() => vi.useRealTimers());

describe('AI-25 chat retention', () => {
  it('deletes old messages by created_at, then expired or soft-deleted conversations, in parameterized statements and logs only counts', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rowCount: 7 }).mockResolvedValueOnce({ rowCount: 3 });
    const log = logger();
    const now = new Date('2026-11-09T12:34:56.789Z');
    await sweepChatRetention({ query }, log, now);
    expect(query).toHaveBeenCalledTimes(2);
    const [messageSql, messageValues] = query.mock.calls[0]!;
    expect(messageSql).toMatch(/DELETE FROM ai_chat_messages\s+WHERE created_at < \(\$1::timestamptz AT TIME ZONE 'UTC'\)/);
    expect(messageSql).not.toMatch(/RETURNING|SELECT/i);
    const [sql, values] = query.mock.calls[1]!;
    expect(sql).toMatch(/DELETE FROM ai_conversations\s+WHERE updated_at < \(\$1::timestamptz AT TIME ZONE 'UTC'\) OR deleted_at IS NOT NULL/);
    // The conversation sweep still relies on the migration's FK cascade for the messages it did not already remove.
    expect(sql).not.toMatch(/RETURNING|ai_chat_messages|SELECT/i);
    expect(messageValues).toEqual([new Date('2026-10-10T12:34:56.789Z')]);
    expect(values).toEqual([new Date('2026-10-10T12:34:56.789Z')]);
    expect(log.info.mock.calls).toEqual([[{ deleted: 3, deletedMessages: 7 }, 'chat retention sweep completed']]);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('reruns idempotently when nothing remains to delete', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rowCount: 5 }).mockResolvedValueOnce({ rowCount: 2 }).mockResolvedValue({ rowCount: 0 });
    const log = logger();
    const now = new Date('2026-11-09T00:00:00Z');
    await sweepChatRetention({ query }, log, now);
    await sweepChatRetention({ query }, log, now);
    expect(query.mock.calls[0]).toEqual(query.mock.calls[2]);
    expect(query.mock.calls[1]).toEqual(query.mock.calls[3]);
    expect(log.info.mock.calls.map(([counts]) => counts)).toEqual([{ deleted: 2, deletedMessages: 5 }, { deleted: 0, deletedMessages: 0 }]);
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
    // the held sweep finished both of its statements (messages, then conversations); no further sweep starts after stop
    await vi.advanceTimersByTimeAsync(CHAT_RETENTION_SWEEP_MS * 2);
    expect(query).toHaveBeenCalledTimes(2);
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
    expect(query).toHaveBeenCalledTimes(3);
    expect(log.info).toHaveBeenCalledWith({ deleted: 0, deletedMessages: 0 }, 'chat retention sweep completed');
    await task.stop();
  });
});
