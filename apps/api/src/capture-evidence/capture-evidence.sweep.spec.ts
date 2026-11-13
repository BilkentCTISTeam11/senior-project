import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { EvidenceStorage } from '../storage/evidence-storage.service';
import { CaptureEvidenceSweep } from './capture-evidence.sweep';

/** Timer and overlap behaviour; the claim/delete/mark cycle against real SQL is test/capture-evidence-sweep.db-check.ts. */
function setup(options: { test?: boolean; on?: boolean; batches?: string[][] } = {}) {
  const batches = [...(options.batches ?? [])];
  const marked: string[] = [];
  const prisma = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('AS overdue')) return [{ overdue: 0 }];
      return (batches.shift() ?? []).map(id => ({ id }));
    }),
    $executeRaw: vi.fn(async (_strings: TemplateStringsArray, id: string) => { marked.push(id); return 1; }),
  };
  const storage = { enabled: options.on ?? true, whenReady: vi.fn(async () => options.on ?? true), deleteEvidence: vi.fn(async () => undefined) };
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
    expect(f.storage.whenReady).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();
  });

  it('starts no timer while evidence is off', async () => {
    const f = setup({ on: false });
    const interval = vi.spyOn(globalThis, 'setInterval');
    f.sweep.onApplicationBootstrap();
    await f.storage.whenReady.mock.results[0]!.value;
    await Promise.resolve();
    expect(interval).not.toHaveBeenCalled();
    expect(f.prisma.$queryRaw).not.toHaveBeenCalled();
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
