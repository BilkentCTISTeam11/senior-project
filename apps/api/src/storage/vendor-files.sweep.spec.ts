import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type AppConfigService } from '../config/app-config.service';
import { type PrismaService } from '../prisma/prisma.service';
import { type PrivateStorageService } from './private-storage.service';
import { newVendorFileKey, parseVendorFileKey } from './vendor-files';
import { SWEEP_AFTER_MS, SWEEP_MAX_FILES, VENDOR_FILES_SWEEP_INTERVAL_MS, VendorFilesSweep } from './vendor-files.sweep';

const VENDOR = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
const DAY = 24 * 3_600_000;
const HOUR = 3_600_000;
const T0 = Date.now();
/** Uploaded a month ago: the age of a file never decides, only how long it has had no row. */
const old = () => newVendorFileKey(VENDOR, 'documents', 'pdf', T0 - 30 * DAY);
const NOTHING = { deleted: 0, failed: 0, refused: 0 };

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

  it('deletes objects that had no row for a day and keeps the files of documents and appeals', async () => {
    const [doc, appeal, gone] = [old(), old(), old()];
    const h = harness([doc, appeal, gone], [doc], [appeal]);
    expect(await h.sweep.runOnce(T0)).toEqual(NOTHING);
    expect(await h.sweep.runOnce(T0 + SWEEP_AFTER_MS - 1)).toEqual(NOTHING);
    expect(await h.sweep.runOnce(T0 + SWEEP_AFTER_MS)).toEqual({ deleted: 1, failed: 0, refused: 0 });
    expect([...h.stored]).toEqual([doc, appeal]);
    // Listed before the rows are read: a row written in between can only add to what is kept.
    expect(h.storage.list.mock.invocationCallOrder[0]!).toBeLessThan(h.prisma.vendorDocument.findMany.mock.invocationCallOrder[0]!);
  });

  it('rows that were lost and come back within the day lose no file, also the copy of an old file; the wait then starts again', async () => {
    const original = `vendors/${VENDOR}/documents/mabc1234-0123456789ab.pdf`;
    const copy = parseVendorFileKey(original)!.privateKey;
    const [a, b, c] = [old(), old(), old()];
    const rows = [original, a, b, c];
    const h = harness([copy, a, b, c], rows);
    rows.splice(0, 2); // the database lost two rows
    expect(await h.sweep.runOnce(T0)).toEqual(NOTHING);
    expect(await h.sweep.runOnce(T0 + 23 * HOUR)).toEqual(NOTHING);
    rows.push(original, a); // and got them back
    expect(await h.sweep.runOnce(T0 + 25 * HOUR)).toEqual(NOTHING);
    rows.pop();
    expect(await h.sweep.runOnce(T0 + 26 * HOUR)).toEqual(NOTHING);
    expect(await h.sweep.runOnce(T0 + 49 * HOUR)).toEqual(NOTHING);
    expect(h.stored.size).toBe(4);
    expect(await h.sweep.runOnce(T0 + 50 * HOUR)).toEqual({ deleted: 1, failed: 0, refused: 0 });
    expect(h.stored.has(a)).toBe(false);
  });

  it('a deletion that fails is counted, does not stop the others and is done by the next run', async () => {
    const [a, b, c, d] = [old(), old(), old(), old()];
    const h = harness([a, b, c, d], [c, d]);
    await h.sweep.runOnce(T0);
    h.storage.delete.mockRejectedValueOnce(new Error(`denied ${a}`));
    expect(await h.sweep.runOnce(T0 + DAY)).toEqual({ deleted: 1, failed: 1, refused: 0 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(VENDOR);
    expect(await h.sweep.runOnce(T0 + DAY + HOUR)).toEqual({ deleted: 1, failed: 0, refused: 0 });
    expect([...h.stored]).toEqual([c, d]);
  });

  it('deletes nothing when far too many objects have no row, however long that lasts', async () => {
    const documents = Array.from({ length: SWEEP_MAX_FILES + 2 }, old);
    const h = harness([...documents, ...Array.from({ length: SWEEP_MAX_FILES + 1 }, old)], documents);
    for (const at of [T0, T0 + 2 * DAY]) expect(await h.sweep.runOnce(at)).toEqual({ deleted: 0, failed: 0, refused: SWEEP_MAX_FILES + 1 });
    expect(h.storage.delete).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(2);
  });

  it('deletes nothing when the database is empty or knows fewer files than it does not know, however long that lasts', async () => {
    const files = [old(), old(), old()];
    for (const rows of [[], [files[0]!]]) {
      const h = harness(files, rows);
      for (const at of [T0, T0 + 2 * DAY]) expect(await h.sweep.runOnce(at)).toEqual({ deleted: 0, failed: 0, refused: files.length - rows.length });
      expect(h.storage.delete).not.toHaveBeenCalled();
    }
    expect(error).toHaveBeenCalledTimes(4);
  });

  it('time spent refusing does not count: the day starts when the database looks right again', async () => {
    const [a, b, c] = [old(), old(), old()];
    const rows: string[] = [];
    const h = harness([a, b, c], rows);
    for (const at of [T0, T0 + 2 * DAY]) expect((await h.sweep.runOnce(at)).refused).toBe(3);
    rows.push(a, b); // an older dump that does not know c
    expect(await h.sweep.runOnce(T0 + 2 * DAY + HOUR)).toEqual(NOTHING);
    expect(await h.sweep.runOnce(T0 + 3 * DAY + HOUR)).toEqual({ deleted: 1, failed: 0, refused: 0 });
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
    expect(await h.sweep.runOnce(T0)).toEqual(NOTHING);
    expect(h.storage.list).not.toHaveBeenCalled();
  });
});
