import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { AiUsageService } from './ai-usage.service';
import type { AiCallRecord } from './ai.types';

describe('AiUsageService', () => {
  const call: AiCallRecord = { operationId: 'op1', feature: 'brief', model: 'claude-haiku-5-5',
    usage: null, stopReason: null, outcome: 'provider_error', durationMs: 10 };
  it('preserves unknown usage as null, never zero', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'call1' });
    const service = new AiUsageService({ aiCall: { create } } as unknown as PrismaService);
    await expect(service.record(call)).resolves.toBe('call1');
    expect(create.mock.calls[0]![0].data).toMatchObject({ inputTokens: null, outputTokens: null,
      cacheReadTokens: null, cacheWriteTokens: null, costMicroUsd: null });
    await service.record({ ...call, usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 100, cacheWriteTokens: 0 }, outcome: 'success' });
    expect(create.mock.calls[1]![0].data.costMicroUsd).toBe(3n);
  });
  it('AI-07 E10c: never persists the parse issues of an invalid output (no column, eval ledger only)', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'call1' });
    const service = new AiUsageService({ aiCall: { create } } as unknown as PrismaService);
    await service.record({ ...call, outcome: 'invalid_output', issues: ['$:message:relations unusable', '$:relations:forgotten'] });
    const arg = create.mock.calls[0]![0];
    expect(arg.data).not.toHaveProperty('issues');
    expect(JSON.stringify(arg, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).not.toContain('relations');
  });
  it('S1: books the estimate of an aborted call as its cost, and a measured usage always wins over it', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'call1' });
    const service = new AiUsageService({ aiCall: { create } } as unknown as PrismaService);
    await service.record({ ...call, outcome: 'aborted', estimatedCostMicroUsd: 63n });
    expect(create.mock.calls[0]![0].data).toMatchObject({ inputTokens: null, outputTokens: null, costMicroUsd: 63n, outcome: 'aborted' });
    await service.record({ ...call, estimatedCostMicroUsd: 999n, usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 100, cacheWriteTokens: 0 }, outcome: 'success' });
    expect(create.mock.calls[1]![0].data.costMicroUsd).toBe(3n);
  });
  it('S1: an aborted call with an estimate is seen by the per-proposal, per-user and global sums', async () => {
    type Row = { operationId: string; userId?: string; costMicroUsd: bigint | null; createdAt: Date; feature: string; outcome: string };
    const rows: Row[] = [];
    const prisma = {
      aiCall: {
        create: vi.fn(async ({ data }: { data: Row }) => { rows.push({ ...data, createdAt: new Date() }); return { id: `c${rows.length}` }; }),
        findMany: vi.fn(async ({ where }: { where: { operationId: string } }) => rows.filter((r) => r.operationId === where.operationId)
          .map((r) => ({ ...r, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, durationMs: 1 }))),
        aggregate: vi.fn(async ({ where }: { where: { userId?: string } }) => ({
          _sum: { costMicroUsd: rows.filter((r) => where.userId === undefined || r.userId === where.userId).reduce<bigint | null>((n, r) => (r.costMicroUsd === null ? n : (n ?? 0n) + r.costMicroUsd), null) },
        })),
      },
    };
    const service = new AiUsageService(prisma as unknown as PrismaService);
    await service.record({ ...call, operationId: 'op-a', userId: 'u1', outcome: 'aborted', estimatedCostMicroUsd: 3_000n });
    await service.record({ ...call, operationId: 'op-a', userId: 'u1', outcome: 'success', usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 100, cacheWriteTokens: 0 } });
    await service.record({ ...call, operationId: 'op-b', userId: 'u2', outcome: 'provider_error' }); // rejected up front: not billed, stays null
    expect((await service.operationUsage('op-a')).costMicroUsd).toBe(3_003n);
    expect(await service.userMonthlySpendMicroUsd('u1')).toBe(3_003n);
    expect(await service.userMonthlySpendMicroUsd('u2')).toBe(0n);
    expect(await service.monthlySpendMicroUsd()).toBe(3_003n);
  });
  it('logs only sanitized correlation metadata and fails closed', async () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const service = new AiUsageService({ aiCall: { create: vi.fn().mockRejectedValue(new Error('secret prompt')) } } as unknown as PrismaService);
      await expect(service.record(call)).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(log).toHaveBeenCalledWith({ code: 'AI_ACCOUNTING_FAILED', operationId: 'op1' });
      expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    } finally { log.mockRestore(); }
  });
  it('keeps the cost row, detached, when the user was deleted before accounting (FK violation, N-5)', async () => {
    const fk = Object.assign(new Error('fk'), { code: 'P2003' });
    const create = vi.fn().mockRejectedValueOnce(fk).mockResolvedValueOnce({ id: 'call2' });
    const service = new AiUsageService({ aiCall: { create } } as unknown as PrismaService);
    await expect(service.record({ ...call, userId: 'gone', vendorId: 'gone-too' })).resolves.toBe('call2');
    expect(create.mock.calls[0]![0].data).toMatchObject({ userId: 'gone', vendorId: 'gone-too' });
    expect(create.mock.calls[1]![0].data).toMatchObject({ userId: undefined, vendorId: undefined, operationId: 'op1' });
  });
  it('does not loop on repeated failures and does not retry non-FK errors or calls without a subject', async () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const fk = Object.assign(new Error('fk'), { code: 'P2003' });
      const twice = vi.fn().mockRejectedValue(fk);
      await expect(new AiUsageService({ aiCall: { create: twice } } as unknown as PrismaService).record({ ...call, userId: 'u' }))
        .rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(twice).toHaveBeenCalledTimes(2);
      const other = vi.fn().mockRejectedValue(new Error('down'));
      await expect(new AiUsageService({ aiCall: { create: other } } as unknown as PrismaService).record({ ...call, userId: 'u' }))
        .rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(other).toHaveBeenCalledOnce();
      const anonymous = vi.fn().mockRejectedValue(fk);
      await expect(new AiUsageService({ aiCall: { create: anonymous } } as unknown as PrismaService).record(call)).rejects.toBeDefined();
      expect(anonymous).toHaveBeenCalledOnce();
    } finally { log.mockRestore(); }
  });
  it('sums the UTC calendar month for the whole feature and fails closed when it cannot read', async () => {
    const aggregate = vi.fn().mockResolvedValueOnce({ _sum: { costMicroUsd: 1234n } }).mockResolvedValueOnce({ _sum: { costMicroUsd: null } });
    const service = new AiUsageService({ aiCall: { aggregate } } as unknown as PrismaService);
    await expect(service.monthlySpendMicroUsd(new Date('2026-12-31T23:59:59Z'))).resolves.toBe(1234n);
    expect(aggregate.mock.calls[0]![0].where.createdAt).toEqual({ gte: new Date('2026-12-01T00:00:00Z'), lt: new Date('2027-01-01T00:00:00Z') });
    expect(aggregate.mock.calls[0]![0].where).not.toHaveProperty('userId');
    await expect(service.monthlySpendMicroUsd()).resolves.toBe(0n);
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const broken = new AiUsageService({ aiCall: { aggregate: vi.fn().mockRejectedValue(new Error('x')) } } as unknown as PrismaService);
      await expect(broken.monthlySpendMicroUsd()).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
    } finally { log.mockRestore(); }
  });
});

describe('AiUsageService AI-04 reads', () => {
  it('operationUsage sums one operation, keeps unknown usage null and fails closed', async () => {
    const rows = [
      { feature: 'brief', outcome: 'success', inputTokens: 10, outputTokens: 2, cacheReadTokens: 5, cacheWriteTokens: 1, costMicroUsd: 7n, durationMs: 100 },
      { feature: 'selection', outcome: 'provider_error', inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costMicroUsd: null, durationMs: 40 },
    ];
    const findMany = vi.fn().mockResolvedValue(rows);
    const service = new AiUsageService({ aiCall: { findMany } } as unknown as PrismaService);
    const usage = await service.operationUsage('prop-1');
    expect(findMany.mock.calls[0]![0].where).toEqual({ operationId: 'prop-1' });
    expect(usage).toMatchObject({ calls: 2, inputTokens: 10, outputTokens: 2, cacheReadTokens: 5, cacheWriteTokens: 1, costMicroUsd: 7n, durationMs: 140 });
    expect(usage.rows[1]!.costMicroUsd).toBeNull();
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      await expect(new AiUsageService({ aiCall: { findMany: vi.fn().mockRejectedValue(new Error('x')) } } as unknown as PrismaService).operationUsage('p')).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
    } finally { log.mockRestore(); }
  });
  it('countOperationsSince counts distinct operations of one user and the given features', async () => {
    const groupBy = vi.fn().mockResolvedValue([{ operationId: 'a' }, { operationId: 'b' }]);
    const service = new AiUsageService({ aiCall: { groupBy } } as unknown as PrismaService);
    const since = new Date('2026-10-29T00:00:00Z');
    await expect(service.countOperationsSince('u1', ['brief', 'selection'], since)).resolves.toBe(2);
    expect(groupBy.mock.calls[0]![0]).toEqual({ by: ['operationId'], where: { userId: 'u1', feature: { in: ['brief', 'selection'] }, createdAt: { gte: since } } });
  });
  it('userMonthlySpendMicroUsd sums one user over the UTC month', async () => {
    const aggregate = vi.fn().mockResolvedValueOnce({ _sum: { costMicroUsd: 99n } }).mockResolvedValueOnce({ _sum: { costMicroUsd: null } });
    const service = new AiUsageService({ aiCall: { aggregate } } as unknown as PrismaService);
    await expect(service.userMonthlySpendMicroUsd('u1', new Date('2026-12-31T23:59:59Z'))).resolves.toBe(99n);
    expect(aggregate.mock.calls[0]![0].where).toEqual({ userId: 'u1', createdAt: { gte: new Date('2026-12-01T00:00:00Z'), lt: new Date('2027-01-01T00:00:00Z') } });
    await expect(service.userMonthlySpendMicroUsd('u1')).resolves.toBe(0n);
  });
});
