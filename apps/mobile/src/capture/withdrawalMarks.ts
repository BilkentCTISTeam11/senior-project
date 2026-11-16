import type { Me } from '@keyif/api-client';

/**
 * Provisional withdrawal marks that were taken back because the withdrawal failed (see `restoreWithdrawalMark`). A `/me` object captured
 * while the mark was still in the cache (a React effect that has not run yet) may still carry it: the sweep reads such a row as active,
 * so a failed withdrawal never purges anything. Marks are unique timestamps, cleared when the owner changes.
 */
const taken = new Set<string>();

export const markTakenBack = (at: string): void => { taken.add(at); };
export const clearTakenBackMarks = (): void => { taken.clear(); };

/** `me` with every row marked by a mark that was taken back read as active again; the same object when there is none. */
export function withoutTakenBackMarks<T extends Pick<Me, 'consents'>>(me: T): T {
  if (!taken.size || !me.consents.some((c) => c.withdrawnAt && taken.has(c.withdrawnAt))) return me;
  return { ...me, consents: me.consents.map((c) => (c.withdrawnAt && taken.has(c.withdrawnAt) ? { ...c, withdrawnAt: null } : c)) };
}
