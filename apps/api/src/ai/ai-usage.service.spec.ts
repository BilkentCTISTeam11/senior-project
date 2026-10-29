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
