import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { EvidenceStorage } from '../storage/evidence-storage.service';
import { CaptureEvidenceSweep, SWEEP_MAX_BATCHES } from './capture-evidence.sweep';

/** Timer and overlap behaviour; the claim/delete/mark cycle against real SQL is test/capture-evidence-sweep.db-check.ts. */
function setup(options: { test?: boolean; configured?: boolean; writable?: boolean; batches?: string[][] } = {}) {
  const batches = [...(options.batches ?? [])];
  const marked: string[] = [];
  const prisma = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('AS overdue')) return [{ overdue: 0 }];
      return (batches.shift() ?? []).map(id => ({ id }));
      // (an exhausted list keeps answering empty batches)
    }),
    $executeRaw: vi.fn(async (_strings: TemplateStringsArray, id: string) => { marked.push(id); return 1; }),
  };
  const storage = {
    configured: options.configured ?? true,
    enabled: options.writable ?? true,
    whenReady: vi.fn(async () => options.writable ?? true),
    recheck: vi.fn(async () => options.writable ?? true),
    deleteEvidence: vi.fn(async () => undefined),
  };
  const config = { isTest: options.test ?? false } as AppConfigService;
  const sweep = new CaptureEvidenceSweep(prisma as unknown as PrismaService, storage as unknown as EvidenceStorage, config);
  return { sweep, prisma, storage, marked };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('OC-05 sweep scheduling', () => {
  it('starts no timer under NODE_ENV=test', async () => {
    const f = setup({ test: true });
    const interval = vi.spyOn(globalThis, 'setInterval');
    f.sweep.onApplicationBootstrap();
    await Promise.resolve();
    expect(f.storage.recheck).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();
  });

  it('starts no timer only when the evidence settings are absent', async () => {
    const f = setup({ configured: false, writable: false });
    const interval = vi.spyOn(globalThis, 'setInterval');
    f.sweep.onApplicationBootstrap();
    await Promise.resolve();
    expect(interval).not.toHaveBeenCalled();
    expect(f.prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('settings present but writes off (start-up check failed or found the bucket public): the timer still runs and deletes, re-checking on each tick', async () => {
    vi.useFakeTimers();
    const f = setup({ writable: false, batches: [['0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f82']] });
    f.sweep.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.storage.recheck).toHaveBeenCalledTimes(1);
    expect(f.storage.deleteEvidence).toHaveBeenCalledTimes(12);
    expect(f.marked).toEqual(['0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f82']);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(f.storage.recheck).toHaveBeenCalledTimes(2);
    await f.sweep.onModuleDestroy();
  });

  it('logs the overdue count even when nothing can be deleted', async () => {
    const lines: string[] = [];
    vi.spyOn(Logger.prototype, 'error').mockImplementation((...args: unknown[]) => { lines.push(JSON.stringify(args)); });
    const f = setup({ configured: false });
    f.prisma.$queryRaw.mockImplementation(async () => [{ overdue: 3 }]);
    expect(await f.sweep.runOnce()).toEqual({ purged: 0, failed: 0, overdue: 3 });
    expect(lines.join()).toContain('3 set(s)');
  });

  it('stops between rows on shutdown and caps the batches of one run', async () => {
    const ids = Array.from({ length: 3 }, (_, i) => `0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f9${i}`);
    const f = setup({ batches: [ids] });
    f.storage.deleteEvidence.mockImplementation(async () => { void f.sweep.onModuleDestroy(); });
    expect(await f.sweep.runOnce()).toMatchObject({ purged: 1 });
    expect(f.marked).toEqual([ids[0]]);

    const g = setup({ batches: Array.from({ length: 200 }, (_, i) => [`0195f3a2-7c41-7d2e-9a10-${String(i).padStart(12, '0')}`]) });
    g.storage.deleteEvidence.mockRejectedValue(new Error('slow store'));
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const result = await g.sweep.runOnce();
    expect(result.failed).toBe(SWEEP_MAX_BATCHES);
  });

  it('when on: runs once at start and every 15 minutes, and stops on shutdown', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.sweep.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    const claims = () => f.prisma.$queryRaw.mock.calls.filter(c => !c[0].join('?').includes('AS overdue')).length;
    expect(claims()).toBe(1);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(claims()).toBe(2);
    await f.sweep.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(claims()).toBe(2);
  });

  it('a second run while one is in flight joins it instead of overlapping', async () => {
    const f = setup({ batches: [['0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f80']] });
    let release!: () => void;
    f.storage.deleteEvidence.mockImplementationOnce(() => new Promise<undefined>(resolve => { release = () => resolve(undefined); }));
    const first = f.sweep.runOnce();
    const second = f.sweep.runOnce();
    expect(second).toBe(first);
    await vi.waitFor(() => expect(release).toBeDefined());
    release();
    expect(await first).toEqual({ purged: 1, failed: 0, overdue: 0 });
    expect(f.marked).toEqual(['0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f80']);
    expect(f.storage.deleteEvidence).toHaveBeenCalledTimes(12);
  });

  it('a failed delete is counted and logged as a number, without ids', async () => {
    const lines: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((...args: unknown[]) => { lines.push(JSON.stringify(args)); });
    const id = '0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f81';
    const f = setup({ batches: [[id]] });
    f.storage.deleteEvidence.mockRejectedValueOnce(new Error('x'));
    expect(await f.sweep.runOnce()).toEqual({ purged: 0, failed: 1, overdue: 0 });
    expect(f.marked).toEqual([]);
    expect(lines.join()).toContain('1 set(s)');
    expect(lines.join()).not.toContain(id);
  });
});
