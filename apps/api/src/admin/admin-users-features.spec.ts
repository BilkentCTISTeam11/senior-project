import { describe, expect, it, vi } from 'vitest';
import { AdminRole, UserFeature } from '../generated/prisma/client';
import { AdminUsersController } from './admin-users.controller';

/** M9-4 P3: removing ROOM_DETECTOR clears the account's stored detection summaries in the same transaction as the flag change. */
function harness(previous: UserFeature[]) {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async (..._args: unknown[]) => 1),
    user: { findFirst: vi.fn(async () => ({ name: 'A', features: previous })), update: vi.fn(async () => ({})) },
  };
  const prisma = { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)), user: { findFirst: vi.fn(async () => null) } };
  const objectCrops = { purgeUserBestEffort: vi.fn(async () => ({ purge: 'done' })) };
  const controller = new AdminUsersController(prisma as never, { record: vi.fn(async () => undefined) } as never, {} as never, objectCrops as never, {} as never);
  return { controller, tx, prisma, objectCrops };
}
const admin = { id: 'admin', adminRole: AdminRole.SUPER_ADMIN } as never;
const sqlOf = (tx: ReturnType<typeof harness>['tx']) => tx.$executeRaw.mock.calls.map((c) => (c[0] as string[] | undefined)?.join('?') ?? '');

describe('setFeatures and the detection summary (M9-4 P3)', () => {
  it('removing ROOM_DETECTOR nulls detection_summary of the account\'s rooms, without touching updated_at', async () => {
    const h = harness([UserFeature.ROOM_DETECTOR]);
    await h.controller.setFeatures('0198f1a2-0000-7000-8000-000000000001', { features: [] } as never, admin);
    const sql = sqlOf(h.tx);
    expect(sql).toHaveLength(3);
    expect(sql[0]).toContain('detection_summary = NULL');
    expect(sql[0]).not.toContain('updated_at');
    expect(h.tx.$executeRaw.mock.calls[0]![1]).toBe('0198f1a2-0000-7000-8000-000000000001');
    // review S2: the lane copies in the proposals and the `s-` review answers go in the same transaction
    expect(sql[1]).toContain("UPDATE room_match_runs SET proposal = proposal - 'surface'");
    expect(sql[2]).toContain('UPDATE room_match_design_state');
    expect(sql[2]).toContain("NOT LIKE 's-%'");
    expect(h.tx.$executeRaw.mock.calls[1]![1]).toBe('0198f1a2-0000-7000-8000-000000000001');
    expect(h.tx.$executeRaw.mock.calls[2]![1]).toBe('0198f1a2-0000-7000-8000-000000000001');
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(h.objectCrops.purgeUserBestEffort).toHaveBeenCalled();
  });

  it('keeping ROOM_DETECTOR, or an unchanged set, clears nothing', async () => {
    const keep = harness([UserFeature.ROOM_DETECTOR]);
    await keep.controller.setFeatures('0198f1a2-0000-7000-8000-000000000001', { features: [UserFeature.ROOM_DETECTOR] } as never, admin);
    expect(keep.tx.$executeRaw).not.toHaveBeenCalled();
    const same = harness([]);
    await same.controller.setFeatures('0198f1a2-0000-7000-8000-000000000001', { features: [] } as never, admin);
    expect(same.tx.$executeRaw).not.toHaveBeenCalled(); // already off: nothing changed, nothing to clear
  });
});
