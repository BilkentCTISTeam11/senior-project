/** RD-3: how far back and how many of the user's own proposals count as "recent" for the variety penalty. */
export const RECENT_RECEIPTS = 10;
export const RECENT_DAYS = 14;
/** The receipts read never delays a proposal by more than this; on timeout the penalty is simply skipped. */
export const RECENT_READ_TIMEOUT_MS = 300;
/** At most this many distinct product ids are kept (a FULL_ROOM proposal has well under 40 slots). */
const MAX_PRODUCT_IDS = 400;

/** The one Prisma call this reader makes; a structural type so a spec passes a fake. */
export interface ReceiptReader {
  aiProposalReceipt: {
    findMany(args: {
      where: Record<string, unknown>; orderBy: { createdAt: 'desc' }; take: number; select: { proposalJson: true };
    }): Promise<{ proposalJson: unknown }[]>;
  };
}

/**
 * Product ids of this user's most recent FULL_ROOM proposals for the design (read-only, bounded: the last `RECENT_RECEIPTS` receipts
 * within `RECENT_DAYS`, filtered on `proposal_json->>'designId'` and `'mode'` with the existing (user_id, created_at) index; no new
 * index, no migration). Slot picks only (`slots[].productId`); anything unreadable is skipped. The caller treats a failure as "none".
 */
export async function recentFullRoomProductIds(
  db: ReceiptReader, userId: string, designId: string, now: () => number, timeoutMs: number = RECENT_READ_TIMEOUT_MS,
): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string[]>((resolve) => { timer = setTimeout(() => resolve([]), timeoutMs); });
  try { return await Promise.race([readRecent(db, userId, designId, now), timeout]); } finally { clearTimeout(timer); }
}

async function readRecent(db: ReceiptReader, userId: string, designId: string, now: () => number): Promise<string[]> {
  const since = new Date(now() - RECENT_DAYS * 24 * 3600 * 1000);
  const rows = await db.aiProposalReceipt.findMany({
    where: {
      userId, createdAt: { gte: since },
      AND: [{ proposalJson: { path: ['designId'], equals: designId } }, { proposalJson: { path: ['mode'], equals: 'FULL_ROOM' } }],
    },
    orderBy: { createdAt: 'desc' }, take: RECENT_RECEIPTS, select: { proposalJson: true },
  });
  const ids = new Set<string>();
  for (const row of rows) {
    const slots = (row.proposalJson as { slots?: unknown } | null)?.slots;
    if (!Array.isArray(slots)) continue;
    for (const slot of slots) {
      const id = (slot as { productId?: unknown } | null)?.productId;
      if (typeof id === 'string' && id && ids.size < MAX_PRODUCT_IDS) ids.add(id);
    }
  }
  return [...ids];
}
