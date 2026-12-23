import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type AppConfigService } from '../config/app-config.service';
import { type PrismaService } from '../prisma/prisma.service';
import { type PrivateStorageService } from './private-storage.service';
import { newVendorFileKey } from './vendor-files';
import { SWEEP_MAX_FILES, VENDOR_FILES_SWEEP_INTERVAL_MS, VendorFilesSweep } from './vendor-files.sweep';

const VENDOR = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
const DAY = 24 * 3_600_000;
const aged = (days: number) => newVendorFileKey(VENDOR, 'documents', 'pdf', Date.now() - days * DAY);
const old = () => aged(8);

function harness(objects: string[], documents: string[] = [], appeals: string[] = []) {
  const stored = new Set(objects);
  const storage = { enabled: true, list: vi.fn(async () => [...stored]), delete: vi.fn(async (key: string) => void stored.delete(key)) };
  const prisma = {
    vendorDocument: { findMany: vi.fn(async () => documents.map((key) => ({ key }))) },
    vendorAppeal: { findMany: vi.fn(async () => [{ documents: appeals.map((key) => ({ key })) }]) },
  };
  const sweep = new VendorFilesSweep(prisma as unknown as PrismaService, storage as unknown as PrivateStorageService, { isTest: true } as AppConfigService);
  return { sweep, storage, prisma, stored };
}

describe('VendorFilesSweep', () => {
  const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  beforeEach(() => { error.mockClear(); warn.mockClear(); });

  it('deletes objects without a row and keeps the files of documents and appeals', async () => {
    const [doc, appeal, gone] = [old(), old(), old()];
    const h = harness([doc, appeal, gone], [doc], [appeal]);
    expect(await h.sweep.runOnce()).toEqual({ deleted: 1, failed: 0, refused: 0 });
    expect([...h.stored]).toEqual([doc, appeal]);
    // Listed before the rows are read: a row written in between can only add to what is kept.
    expect(h.storage.list.mock.invocationCallOrder[0]!).toBeLessThan(h.prisma.vendorDocument.findMany.mock.invocationCallOrder[0]!);
  });

  it('a deletion that fails is counted, does not stop the others and is done by the next run', async () => {
    const [a, b, c, d] = [old(), old(), old(), old()];
    const h = harness([a, b, c, d], [c, d]);
    h.storage.delete.mockRejectedValueOnce(new Error(`denied ${a}`));
    expect(await h.sweep.runOnce()).toEqual({ deleted: 1, failed: 1, refused: 0 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(VENDOR);
    expect(await h.sweep.runOnce()).toEqual({ deleted: 1, failed: 0, refused: 0 });
    expect([...h.stored]).toEqual([c, d]);
  });

  it('deletes nothing when far too many objects have no row (a wrong or restored database)', async () => {
    const documents = Array.from({ length: SWEEP_MAX_FILES + 2 }, old);
    const h = harness([...documents, ...Array.from({ length: SWEEP_MAX_FILES + 1 }, old)], documents);
    expect(await h.sweep.runOnce()).toEqual({ deleted: 0, failed: 0, refused: SWEEP_MAX_FILES + 1 });
    expect(h.storage.delete).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('deletes nothing when the database is empty or knows fewer files than it does not know (GENEL-04 review)', async () => {
    const files = [old(), old(), old()];
    for (const rows of [[], [files[0]!]]) {
      error.mockClear();
      const h = harness(files, rows);
      expect(await h.sweep.runOnce()).toEqual({ deleted: 0, failed: 0, refused: files.length - rows.length });
      expect(h.storage.delete).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledTimes(1);
    }
    // Files still within the waiting time count too: a restored older database does not know the newest uploads.
    const recent = harness([old(), old(), aged(1), aged(2)], []);
    const known = harness([files[0]!, files[1]!, aged(1), aged(2)], [files[0]!]);
    expect((await recent.sweep.runOnce()).deleted + (await known.sweep.runOnce()).deleted).toBe(0);
  });

  it('waits a week before it deletes a file without a row', async () => {
    const [doc, young, due] = [old(), aged(6), aged(7.1)];
    const h = harness([doc, old(), young, due], []);
    h.prisma.vendorDocument.findMany.mockImplementation(async () => [...h.stored].slice(0, 2).map((key) => ({ key })));
    expect(await h.sweep.runOnce()).toEqual({ deleted: 1, failed: 0, refused: 0 });
    expect(h.stored.has(young)).toBe(true);
    expect(h.stored.has(due)).toBe(false);
  });

  it('does not run when the API starts, only an interval later', () => {
    vi.useFakeTimers();
    try {
      const h = harness([old()]);
      const sweep = new VendorFilesSweep(h.prisma as unknown as PrismaService, h.storage as unknown as PrivateStorageService, { isTest: false } as AppConfigService);
      sweep.onApplicationBootstrap();
      expect(h.storage.list).not.toHaveBeenCalled();
      vi.advanceTimersByTime(VENDOR_FILES_SWEEP_INTERVAL_MS);
      expect(h.storage.list).toHaveBeenCalledTimes(1);
      void sweep.onModuleDestroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing without a private bucket', async () => {
    const h = harness([old()]);
    h.storage.enabled = false;
    expect(await h.sweep.runOnce()).toEqual({ deleted: 0, failed: 0, refused: 0 });
    expect(h.storage.list).not.toHaveBeenCalled();
  });
});
