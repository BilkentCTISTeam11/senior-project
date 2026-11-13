import type { Logger } from 'pino';

export const CHAT_RETENTION_SWEEP_MS = 24 * 60 * 60 * 1000;
const CHAT_RETENTION_MS = 30 * CHAT_RETENTION_SWEEP_MS;

/** Structurally satisfied by pg.Pool; no ORM or provider connection is needed. */
export interface ChatRetentionDb {
  query(sql: string, values?: unknown[]): Promise<{ rowCount: number | null }>;
}

type RetentionLog = Pick<Logger, 'info' | 'error'>;

/**
 * Two parameterized statements. Messages older than the cutoff go by their own `created_at` (a conversation that stays active would
 * otherwise keep its old messages forever); then whole conversations idle past the cutoff, or soft-deleted, go with their remaining
 * messages by the FK cascade. Content-free log: counts only.
 */
export async function sweepChatRetention(db: ChatRetentionDb, log: Pick<Logger, 'info'>, now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - CHAT_RETENTION_MS);
  const messages = await db.query(
    `DELETE FROM ai_chat_messages
     WHERE created_at < ($1::timestamptz AT TIME ZONE 'UTC')`,
    [cutoff],
  );
  const result = await db.query(
    `DELETE FROM ai_conversations
     WHERE updated_at < ($1::timestamptz AT TIME ZONE 'UTC') OR deleted_at IS NOT NULL`,
    [cutoff],
  );
  log.info({ deleted: result.rowCount ?? 0, deletedMessages: messages.rowCount ?? 0 }, 'chat retention sweep completed');
}

/** Start immediately, retry daily, and keep the latch until the actual query settles. */
export function startChatRetention(db: ChatRetentionDb, log: RetentionLog): { stop: () => Promise<void> } {
  let stopped = false;
  let sweeping: Promise<void> | undefined;
  const sweep = () => {
    if (stopped || sweeping) return;
    const pending = sweepChatRetention(db, log);
    const settled = pending.catch(() => {
      log.error('chat retention sweep failed; will retry next interval');
    });
    sweeping = settled;
    void settled.finally(() => { if (sweeping === settled) sweeping = undefined; });
  };
  const timer = setInterval(sweep, CHAT_RETENTION_SWEEP_MS);
  timer.unref();
  sweep();
  return {
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await sweeping;
    },
  };
}
