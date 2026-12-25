import { ConflictException, Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileBucket } from '../generated/prisma/client';
import type { FileKind } from './pending-file-deletions';
import { PendingFileDeletionsService, RUN_BUDGET_MS, STORAGE_CALL_MS } from './pending-file-deletions.service';

/**
 * docs/tasks/pro/PRO-PENDING-FILE-DELETIONS.md. The database side (locks, order, what a row names) is in
 * test/pending-file-deletions.e2e.ts; here: which files a request deletes or records, and the limits of the daily job.
 */
const NOW = new Date('2026-12-24T12:00:00Z');
const FOLDER = `presentations/${'a'.repeat(22)}/${'b'.repeat(22)}/`;
const key = (n: number | string) => `${FOLDER}v1/render-${n}.webp`;
/** A kind of the private bucket (GENEL-21); a folder too, so listing is covered, although no private kind has one yet. */
const PRIVATE_FOLDER = 'papers/a/';
const paper = (n: number | string) => `${PRIVATE_FOLDER}${n}.pdf`;
interface Row { bucket: FileBucket; target: string; createdAt: Date }

function harness(rows: Row[] = [], stored: string[] = [], storedPrivately: string[] = []) {
  const table = [...rows];
  const objects = new Set(stored);
  const papers = new Set(storedPrivately);
  const state = { named: new Set<string>(), dbDown: false, questionFails: new Set<string>() };
  const kind: FileKind = {
    bucket: FileBucket.PUBLIC,
    folder: /^presentations\/a{22}\/[bc]{22}\/$/,
    file: /^presentations\/a{22}\/b{22}\/v1\/render-\w+\.webp$/,
    isNamed: async (_tx, target) => {
      if (state.questionFails.has(target)) throw new Error(`no answer for ${target}`);
      return state.named.has(target);
    },
  };
  const privateKind: FileKind = { bucket: FileBucket.PRIVATE, folder: /^papers\/a\/$/, file: /^papers\/a\/\w+\.pdf$/, isNamed: kind.isNamed };
  const order = (a: Row, b: Row) => a.createdAt.getTime() - b.createdAt.getTime() || a.bucket.localeCompare(b.bucket) || (a.target === b.target ? 0 : a.target < b.target ? -1 : 1);
  const prisma = {
    $transaction: async (run: (tx: unknown) => unknown) => {
      if (state.dbDown) throw Object.assign(new Error('database away'), { code: 'P1001' });
      return run(prisma);
    },
    // The job's page and its row lock.
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('FOR UPDATE')) return table.filter((r) => values.includes(r.target) && values.includes(r.bucket));
      const [due, after] = [values[0] as Date, (values[1] as { values: unknown[] }).values];
      const place = after.length ? { createdAt: after[0] as Date, bucket: after[1] as FileBucket, target: after[2] as string } : null;
      return table.filter((r) => r.createdAt <= due && (!place || order(r, place) > 0)).sort(order).slice(0, 2); // small pages, so paging is exercised
    },
    $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const rows = (values[0] as { values: unknown[] }).values;
      for (let i = 0; i < rows.length; i += 2)
        if (!table.some((r) => r.target === rows[i + 1])) table.push({ bucket: rows[i] as FileBucket, target: rows[i + 1] as string, createdAt: NOW });
      return rows.length / 2;
    },
    pendingFileDeletion: {
      deleteMany: async ({ where }: { where: { bucket: FileBucket; target: string } }) => {
        if (state.dbDown) throw new Error('database away');
        const i = table.findIndex((r) => r.bucket === where.bucket && r.target === where.target);
        if (i >= 0) table.splice(i, 1);
        return { count: i >= 0 ? 1 : 0 };
      },
      count: async ({ where }: { where: { createdAt: { lt: Date } } }) => table.filter((r) => r.createdAt < where.createdAt.lt).length,
    },
  };
  const storage = {
    listKeys: vi.fn(async (prefix: string) => [...objects].filter((k) => k.startsWith(prefix)).sort()),
    deleteStrict: vi.fn(async (k: string) => void objects.delete(k)),
  };
  const priv = {
    enabled: true,
    list: vi.fn(async (prefix: string) => [...papers].filter((k) => k.startsWith(prefix)).sort()),
    delete: vi.fn(async (k: string) => void papers.delete(k)),
  };
  const make = () => {
    const s = new PendingFileDeletionsService(prisma as never, storage as never, priv as never);
    (s as unknown as { kinds: readonly FileKind[] }).kinds = [kind, privateKind];
    return s;
  };
  return { service: make(), make, table, objects, papers, state, storage, priv, targets: () => table.map((r) => r.target).sort() };
}
const old = (target: string, hours = 2, bucket: FileBucket = FileBucket.PUBLIC): Row => ({ bucket, target, createdAt: new Date(NOW.getTime() - hours * 3_600_000) });

const logged = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
const lines = () => JSON.stringify([...logged.log.mock.calls, ...logged.warn.mock.calls, ...logged.error.mock.calls]);
beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) {
    logged[level].mockReset();
    vi.spyOn(Logger.prototype, level).mockImplementation(logged[level] as never);
  }
});
afterEach(() => {
  vi.useRealTimers();
  for (const word of ['presentations/', 'papers/']) expect(lines()).not.toContain(word);
});

describe('files of one request', () => {
  const put = (h: ReturnType<typeof harness>, k: string) => async () => (h.objects.add(k), k);
  const fails = async () => {
    throw new Error('storage away');
  };

  it('a request that works records nothing and deletes nothing', async () => {
    const h = harness();
    expect(await h.service.withNewFiles(async (files) => {
      await files.store(key(1), put(h, key(1)));
      return files.commit(async () => 'answer');
    })).toBe('answer');
    expect([h.targets(), [...h.objects]]).toEqual([[], [key(1)]]);
  });

  it('a write that failed is deleted at once and recorded all the same; the files stored before it are deleted', async () => {
    const h = harness();
    await expect(h.service.withNewFiles(async (files) => {
      await files.store(key(1), put(h, key(1)));
      await files.store(key(2), fails);
    })).rejects.toThrow('storage away');
    expect(h.storage.deleteStrict.mock.calls.flat().sort()).toEqual([key(1), key(2)]);
    expect([h.targets(), [...h.objects]]).toEqual([[key(2)], []]);
  });

  it('a file that a successful request left out is deleted at once and recorded', async () => {
    const h = harness();
    expect(await h.service.withNewFiles(async (files) => {
      await files.store(key(1), put(h, key(1)));
      await files.store(key(2), fails).catch(() => null);
      return files.commit(async () => 'answer');
    })).toBe('answer');
    expect([h.targets(), h.storage.deleteStrict.mock.calls.flat()]).toEqual([[key(2)], [key(2)]]);
    expect([...h.objects]).toEqual([key(1)]);
  });

  it('a refusal of our own code in the transaction deletes the files; one that cannot be deleted is recorded', async () => {
    const h = harness();
    h.storage.deleteStrict.mockImplementation(async (k) => {
      if (k === key(2)) throw new Error('storage away');
      h.objects.delete(k);
    });
    const refusal = new ConflictException({ code: 'LIMIT' });
    await expect(h.service.withNewFiles(async (files) => {
      for (const k of [key(1), key(2)]) await files.store(k, put(h, k));
      return files.commit(async () => {
        throw refusal;
      });
    })).rejects.toBe(refusal);
    expect([h.targets(), [...h.objects]]).toEqual([[key(2)], [key(2)]]);
  });

  it.each([
    ['another error in the transaction', async (files: Parameters<Parameters<PendingFileDeletionsService['withNewFiles']>[0]>[0]) =>
      files.commit(async () => { throw new Error('connection lost'); })],
    ['an error after the commit', async (files: Parameters<Parameters<PendingFileDeletionsService['withNewFiles']>[0]>[0]) => {
      await files.commit(async () => 'row');
      throw new Error('the answer could not be built');
    }],
    ['an HTTP error after the commit', async (files: Parameters<Parameters<PendingFileDeletionsService['withNewFiles']>[0]>[0]) => {
      await files.commit(async () => 'row');
      throw new ConflictException({ code: 'LATE' });
    }],
  ])('%s deletes nothing and records the files: a row may name them', async (_what, end) => {
    const h = harness();
    await expect(h.service.withNewFiles(async (files) => {
      await files.store(key(1), put(h, key(1)));
      await end(files);
    })).rejects.toThrow();
    expect(h.storage.deleteStrict).not.toHaveBeenCalled();
    expect([h.targets(), [...h.objects]]).toEqual([[key(1)], [key(1)]]);
  });

  it('a key is used once: a second write of it is refused, and the file that the row names stays', async () => {
    const h = harness();
    const again = vi.fn(put(h, key(1)));
    expect(await h.service.withNewFiles(async (files) => {
      await files.store(key(1), put(h, key(1)));
      await expect(files.store(key(1), again)).rejects.toThrow('once');
      return files.commit(async () => 'answer');
    })).toBe('answer');
    expect([h.targets(), [...h.objects]]).toEqual([[], [key(1)]]);
    await expect(h.service.withNewFiles(async (files) => {
      await files.store(key(2), fails).catch(() => files.store(key(2), again));
      return files.commit(async () => 'answer');
    })).rejects.toThrow('once');
    expect(again).not.toHaveBeenCalled();
    expect([h.targets(), [...h.objects]]).toEqual([[key(2)], [key(1)]]);
  });

  it('the row is written once: a second commit does not run, and the files of the first one stay', async () => {
    const h = harness();
    const second = vi.fn(async () => {
      throw new ConflictException({ code: 'LIMIT' });
    });
    await expect(h.service.withNewFiles(async (files) => {
      await files.store(key(1), put(h, key(1)));
      await files.commit(async () => 'row');
      return files.commit(second);
    })).rejects.toThrow('once');
    expect(second).not.toHaveBeenCalled();
    expect(h.storage.deleteStrict).not.toHaveBeenCalled();
    expect([h.targets(), [...h.objects]]).toEqual([[key(1)], [key(1)]]);
  });

  it('writes that run side by side are all waited for: one that lands after another has failed is deleted, one that fails later is recorded', async () => {
    const h = harness();
    const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    await expect(h.service.withNewFiles((files) => Promise.all([
      files.store(key(1), fails),
      files.store(key(2), async () => (await later(20), put(h, key(2))())),
      files.store(key(3), async () => (await later(30), fails())),
    ]))).rejects.toThrow('storage away');
    expect(h.storage.deleteStrict.mock.calls.flat().sort()).toEqual([key(1), key(2), key(3)]);
    expect([h.targets(), [...h.objects]]).toEqual([[key(1), key(3)], []]);
  });

  describe('a storage call that never answers', () => {
    const never = () => new Promise<never>(() => undefined);
    beforeEach(() => void vi.useFakeTimers());

    it('next to a write that failed: the first error is given after 30 s, and the key that got no answer is deleted and recorded', async () => {
      const h = harness();
      const request = h.service.withNewFiles((files) => Promise.all([files.store(key(1), fails), files.store(key(2), never)])).then(() => 'answer', (e: Error) => e.message);
      let answer: string | undefined;
      void request.then((a) => (answer = a));
      await vi.advanceTimersByTimeAsync(STORAGE_CALL_MS - 1);
      expect(answer).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toBe('storage away');
      expect(h.storage.deleteStrict.mock.calls.flat().sort()).toEqual([key(1), key(2)]);
      expect(h.targets()).toEqual([key(1), key(2)]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('in a delete after the commit: the request still gives its answer, and the file stays recorded', async () => {
      const h = harness([old(key(9), 0)], [key(9)]);
      h.storage.deleteStrict.mockImplementation(never);
      const request = h.service.withNewFiles(async (files) => {
        await files.store(key(1), put(h, key(1)));
        await files.store(key(2), fails).catch(() => null); // left out
        return files.commit(async () => 'answer');
      }).then(async (answer) => (await h.service.deleteNow(key(9)), answer));
      let answer: string | undefined;
      void request.then((a) => (answer = a));
      await vi.advanceTimersByTimeAsync(2 * STORAGE_CALL_MS);
      expect(answer).toBe('answer');
      expect(h.targets()).toEqual([key(2), key(9)]);
    });

    it('in the delete after a refusal: the refusal is given, and the file is recorded then', async () => {
      const h = harness();
      h.storage.deleteStrict.mockImplementation(never);
      const request = h.service.withNewFiles(async (files) => {
        await files.store(key(1), put(h, key(1)));
        return files.commit(async () => {
          throw new ConflictException({ code: 'LIMIT' });
        });
      }).then(() => 'answer', (e: ConflictException) => e.getStatus());
      let answer: unknown;
      void request.then((a) => (answer = a));
      await vi.advanceTimersByTimeAsync(STORAGE_CALL_MS);
      expect(answer).toBe(409);
      expect(h.targets()).toEqual([key(1)]);
    });

    it('a request that works leaves no timer running', async () => {
      const h = harness([old(key(9), 0)], [key(9)]);
      await h.service.withNewFiles(async (files) => {
        await files.store(key(1), put(h, key(1)));
        return files.commit(async () => 'answer');
      });
      await h.service.deleteNow(key(9));
      expect([h.targets(), [...h.objects], vi.getTimerCount()]).toEqual([[], [key(1)], 0]);
    });
  });

  it('nothing is written after the request has ended', async () => {
    const h = harness();
    let files!: Parameters<Parameters<PendingFileDeletionsService['withNewFiles']>[0]>[0];
    await h.service.withNewFiles(async (f) => void (files = f));
    const write = vi.fn(put(h, key(1)));
    await expect(files.store(key(1), write)).rejects.toThrow('ended');
    await expect(files.commit(async () => 'row')).rejects.toThrow('ended');
    expect(write).not.toHaveBeenCalled();
  });

  it('the request keeps its own error when the database is away for the record, and the file is still deleted', async () => {
    const h = harness();
    h.state.dbDown = true;
    await expect(h.service.withNewFiles(async (files) => {
      await files.store(key(1), async () => {
        h.objects.add(key(1));
        throw new Error('storage away');
      });
    })).rejects.toThrow('storage away');
    expect([...h.objects]).toEqual([]);
    expect(logged.warn).toHaveBeenCalledWith({ event: 'file_deletions.not_recorded', files: 1, error: 'P1001' });
  });

  it('a recorded file is deleted at once and its record goes; when storage or the database fails the record stays', async () => {
    const h = harness([old(key(1), 0), old(key(2), 0), old(key(3), 0)], [key(1), key(2), key(3)]);
    await h.service.deleteNow(key(1));
    h.storage.deleteStrict.mockRejectedValueOnce(Object.assign(new Error(`no access to ${key(2)}`), { name: 'AccessDenied' }));
    await h.service.deleteNow(key(2));
    expect(logged.warn).toHaveBeenCalledWith({ event: 'file_deletions.left_to_job', files: 1, error: 'AccessDenied' });
    h.state.dbDown = true;
    await h.service.deleteNow(key(3));
    expect([h.targets(), [...h.objects]]).toEqual([[key(2), key(3)], [key(2)]]);
  });
});

describe('files of the private bucket (GENEL-21)', () => {
  const PRIVATE = FileBucket.PRIVATE;

  it('a recorded one is deleted at once and its record goes; when storage fails the record stays; the public store is not asked', async () => {
    const h = harness([old(paper(1), 0, PRIVATE), old(paper(2), 0, PRIVATE)], [], [paper(1), paper(2)]);
    await h.service.deleteNow(paper(1), PRIVATE);
    h.priv.delete.mockRejectedValueOnce(Object.assign(new Error(`no access to ${paper(2)}`), { name: 'AccessDenied' }));
    await h.service.deleteNow(paper(2), PRIVATE);
    expect([h.targets(), [...h.papers]]).toEqual([[paper(2)], [paper(2)]]);
    expect(logged.warn).toHaveBeenCalledWith({ event: 'file_deletions.left_to_job', files: 1, error: 'AccessDenied' });
    expect(h.storage.deleteStrict).not.toHaveBeenCalled();
  });

  it('one whose record has to stay is deleted at once, and the job deletes the key again', async () => {
    const h = harness([old(paper(1), 0, PRIVATE)], [], [paper(1)]);
    await h.service.deleteNow(paper(1), PRIVATE, { keepRecord: true });
    expect([h.targets(), [...h.papers]]).toEqual([[paper(1)], []]);
    h.papers.add(paper(1)); // a write that arrived late
    await h.service.finish(new Date(NOW.getTime() + 2 * 3_600_000));
    expect([h.targets(), [...h.papers]]).toEqual([[], []]);
  });

  it('new ones of a request that fails are deleted and recorded there', async () => {
    const h = harness();
    // The real allow-list decides what may be recorded, so this key is a real one.
    const document = (n: number) => `professionals/0198f1a2-0000-7000-8000-000000000001/documents/mjkq2x00-00000000000${n}.pdf`;
    await expect(h.service.withNewFiles(async (files) => {
      await files.store(document(1), async () => void h.papers.add(document(1)));
      await files.store(document(2), async () => {
        throw new Error('storage away');
      });
    }, PRIVATE)).rejects.toThrow('storage away');
    expect(h.priv.delete.mock.calls.flat().sort()).toEqual([document(1), document(2)]);
    expect([...h.papers]).toEqual([]);
    expect(h.table.map((r) => [r.bucket, r.target])).toEqual([[PRIVATE, document(2)]]);
    expect(h.storage.deleteStrict).not.toHaveBeenCalled();
  });
});

describe('the daily job', () => {
  it('deletes keys and folders, keeps what a row names, and logs counts only', async () => {
    const h = harness([old(key(1), 5), old(key(2), 4), old(FOLDER, 3)], [key(1), key(2), `${FOLDER}product-photos/x.webp`]);
    h.state.named.add(key(2));
    h.storage.listKeys.mockImplementation(async (prefix) => [...h.objects].filter((k) => k.startsWith(prefix) && k.includes('product-photos')));
    await h.service.finish(NOW);
    expect([h.targets(), [...h.objects]]).toEqual([[], [key(2)]]);
    expect(logged.log).toHaveBeenCalledWith({ event: 'file_deletions.swept', deleted: 2, kept: 1, failed: 0, unknown: 0 });
    expect(logged.error).not.toHaveBeenCalled();
  });

  it('an empty table is a quiet run', async () => {
    const h = harness();
    await h.service.finish(NOW);
    expect(logged.log).not.toHaveBeenCalled();
  });

  it('leaves a record that is not yet an hour old', async () => {
    const h = harness([old(key(1), 0.99), old(key(2), 1)], [key(1), key(2)]);
    await h.service.finish(NOW);
    expect([h.targets(), [...h.objects]]).toEqual([[key(1)], [key(1)]]);
  });

  it('skips and counts a target that nothing allows, or only in the other bucket, without a storage call; it stays', async () => {
    const h = harness([old(`x${key(1)}`), old('presentations/', 3), old(FOLDER, 2, FileBucket.PRIVATE), old(key(1), 2, FileBucket.PRIVATE), old(paper(1))]);
    await h.service.finish(NOW);
    expect(h.table).toHaveLength(5);
    for (const call of [h.storage.listKeys, h.storage.deleteStrict, h.priv.list, h.priv.delete]) expect(call).not.toHaveBeenCalled();
    expect(logged.log).toHaveBeenCalledWith(expect.objectContaining({ unknown: 5, failed: 0 }));
  });

  it('deletes and lists each record in the storage of its own bucket (GENEL-21)', async () => {
    const h = harness([old(key(1), 5), old(paper(1), 4, FileBucket.PRIVATE), old(paper(2), 3, FileBucket.PRIVATE)], [key(1)], [paper(1), paper(2)]);
    h.state.named.add(paper(2));
    await h.service.finish(NOW);
    expect([h.targets(), [...h.objects], [...h.papers]]).toEqual([[], [], [paper(2)]]);
    expect([h.storage.deleteStrict.mock.calls, h.priv.delete.mock.calls]).toEqual([[[key(1)]], [[paper(1)]]]);
    h.table.push(old(PRIVATE_FOLDER, 2, FileBucket.PRIVATE));
    await h.service.finish(NOW);
    expect([h.targets(), [...h.papers]]).toEqual([[], []]);
    expect(h.storage.listKeys).not.toHaveBeenCalled();
  });

  it('a private record whose delete fails or never answers stays and does not stop the next one', async () => {
    vi.useFakeTimers();
    const h = harness([1, 2, 3].map((n) => old(paper(n), 9 - n, FileBucket.PRIVATE)), [], [1, 2, 3].map(paper));
    h.priv.delete.mockRejectedValueOnce(new Error(`cannot delete ${paper(1)}`)).mockImplementationOnce(() => new Promise<never>(() => undefined));
    const run = h.service.finish(NOW);
    await vi.advanceTimersByTimeAsync(STORAGE_CALL_MS);
    await run;
    expect([h.targets(), [...h.papers]]).toEqual([[paper(1), paper(2)], [paper(1), paper(2)]]);
    expect(logged.log).toHaveBeenCalledWith(expect.objectContaining({ deleted: 1, failed: 2 }));
  });

  it('with private storage off private records wait and are reported by number; public ones are handled (GENEL-21)', async () => {
    const h = harness([old(paper(1), 200, FileBucket.PRIVATE), old(paper(2), 5, FileBucket.PRIVATE), old(key(1))], [key(1)], [paper(1), paper(2)]);
    h.priv.enabled = false;
    await h.service.finish(NOW);
    expect([h.targets(), [...h.objects]]).toEqual([[paper(1), paper(2)], []]);
    expect(h.priv.delete).not.toHaveBeenCalled();
    expect(logged.warn.mock.calls).toEqual([[{ event: 'file_deletions.private_storage_off', waiting: 2 }]]);
    expect(logged.log.mock.calls).toEqual([[{ event: 'file_deletions.swept', deleted: 1, kept: 0, failed: 0, unknown: 0 }]]);
    expect(logged.error).toHaveBeenCalledWith({ event: 'file_deletions.stuck', olderThan7Days: 1 });
    h.priv.enabled = true;
    await h.service.finish(NOW);
    expect([h.targets(), [...h.papers]]).toEqual([[], []]);
  });

  it('when two entries allow a target, one that says yes keeps the file, whichever comes first', async () => {
    for (const yesFirst of [true, false]) {
      const h = harness([old(key(1))], [key(1)]);
      const [no] = (h.service as unknown as { kinds: readonly FileKind[] }).kinds;
      const yes: FileKind = { ...no!, isNamed: async () => true };
      (h.service as unknown as { kinds: readonly FileKind[] }).kinds = yesFirst ? [yes, no!] : [no!, yes];
      await h.service.finish(NOW);
      expect([h.targets(), [...h.objects]]).toEqual([[], [key(1)]]);
    }
  });

  it('a record whose question or storage call fails stays and does not stop the next one', async () => {
    const h = harness([old(key(1), 5), old(key(2), 4), old(key(3), 3)], [key(1), key(2), key(3)]);
    h.state.questionFails.add(key(1));
    h.storage.deleteStrict.mockImplementation(async (k) => {
      if (k === key(2)) throw new Error(`cannot delete ${k}`);
      h.objects.delete(k);
    });
    await h.service.finish(NOW);
    expect([h.targets(), [...h.objects]]).toEqual([[key(1), key(2)], [key(1), key(2)]]);
    expect(h.storage.deleteStrict).not.toHaveBeenCalledWith(key(1));
    expect(logged.log).toHaveBeenCalledWith(expect.objectContaining({ deleted: 1, failed: 2 }));
    await h.service.finish(NOW); // the end was reached: the next run starts at the oldest again
    expect(h.storage.deleteStrict.mock.calls.filter(([k]) => k === key(2))).toHaveLength(2);
  });

  it('a folder keeps its record while an object in it cannot be deleted; the other objects go', async () => {
    const h = harness([old(FOLDER)], [key(1), key(2)]);
    h.storage.deleteStrict.mockImplementation(async (k) => {
      if (k === key(1)) throw new Error('storage away');
      h.objects.delete(k);
    });
    await h.service.finish(NOW);
    expect([h.targets(), [...h.objects]]).toEqual([[FOLDER], [key(1)]]);
  });

  it('a folder whose deletes answered but that is still not empty keeps its record', async () => {
    const h = harness([old(FOLDER)], [key(1)]);
    h.storage.deleteStrict.mockResolvedValue(undefined);
    await h.service.finish(NOW);
    expect(h.targets()).toEqual([FOLDER]);
  });

  it.each(['listKeys', 'deleteStrict'] as const)('a %s call that never answers counts as failed after 30 s, and the next record is handled', async (call) => {
    vi.useFakeTimers();
    const h = harness([old(call === 'listKeys' ? FOLDER : key(1), 5), old(key(2), 4)], [key(1), key(2)]);
    h.storage[call].mockImplementationOnce(() => new Promise<never>(() => undefined));
    const run = h.service.finish(NOW);
    await vi.advanceTimersByTimeAsync(STORAGE_CALL_MS - 1);
    expect(h.table).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(STORAGE_CALL_MS).toBe(30_000);
    expect(h.table).toHaveLength(1);
    expect(h.objects.has(key(2))).toBe(false);
    expect(logged.log).toHaveBeenCalledWith(expect.objectContaining({ deleted: 1, failed: 1 }));
  });

  describe('time budget', () => {
    /** Every storage call takes `ms`. */
    const slow = (h: ReturnType<typeof harness>, ms: number) =>
      h.storage.deleteStrict.mockImplementation(async (k) => {
        vi.setSystemTime(Date.now() + ms);
        if (k !== key(4)) throw new Error('storage away');
        h.objects.delete(k);
      });
    const handled = (h: ReturnType<typeof harness>) => h.storage.deleteStrict.mock.calls.flat().map((k) => k.replace(/\D+(\d+)\.webp$/, '$1').slice(-1)).join('');

    it('ends the run; the next one starts behind the last handled record, and at the oldest after the end', async () => {
      vi.useFakeTimers();
      expect(RUN_BUDGET_MS).toBe(600_000);
      const h = harness([1, 2, 3, 5].map((n) => old(key(n), 10 - n)));
      slow(h, RUN_BUDGET_MS / 3);
      await h.service.finish(NOW);
      expect(handled(h)).toBe('123');
      await h.service.finish(NOW);
      expect(handled(h)).toBe('1235');
      await h.service.finish(NOW);
      expect(handled(h)).toBe('1235123');
    });

    it('starts at the oldest when the last run ended exactly at the last record, even if that record is gone, and after a restart', async () => {
      vi.useFakeTimers();
      const h = harness([1, 2, 4].map((n) => old(key(n), 10 - n)), [key(4)]);
      slow(h, RUN_BUDGET_MS / 3);
      await h.service.finish(NOW);
      expect([handled(h), h.targets()]).toEqual(['124', [key(1), key(2)]]);
      await h.service.finish(NOW);
      expect(handled(h)).toBe('12412');
      const again = harness([1, 2, 3, 5].map((n) => old(key(n), 10 - n)));
      slow(again, RUN_BUDGET_MS / 3);
      await again.service.finish(NOW);
      await again.make().finish(NOW);
      expect(handled(again)).toBe('123123');
    });

    it('also ends inside a large folder, which is continued on a later run', async () => {
      vi.useFakeTimers();
      const keys = [1, 2, 3, 4, 5].map(key);
      const h = harness([old(FOLDER)], keys);
      h.storage.deleteStrict.mockImplementation(async (k) => {
        vi.setSystemTime(Date.now() + RUN_BUDGET_MS / 3);
        h.objects.delete(k);
      });
      await h.service.finish(NOW);
      expect([h.targets(), h.objects.size]).toEqual([[FOLDER], 2]);
      await h.service.finish(NOW);
      await h.service.finish(NOW);
      expect([h.targets(), h.objects.size]).toEqual([[], 0]);
    });
  });

  it('reports records older than seven days as an error, by number', async () => {
    const h = harness([old(key(1), 7 * 24 + 1), old(key(2), 6 * 24)], []);
    h.storage.deleteStrict.mockRejectedValue(new Error('storage away'));
    await h.service.finish(NOW);
    expect(logged.error).toHaveBeenCalledTimes(1);
    expect(logged.error).toHaveBeenCalledWith({ event: 'file_deletions.stuck', olderThan7Days: 1 });
  });

  it('never throws, not even when the table cannot be read', async () => {
    const h = harness([old(key(1))]);
    vi.spyOn((h.service as unknown as { prisma: { $queryRaw: () => unknown } }).prisma, '$queryRaw').mockRejectedValue(new Error(`no table for ${key(1)}`));
    await expect(h.service.finish(NOW)).resolves.toBeUndefined();
    expect(logged.warn).toHaveBeenCalledWith({ event: 'file_deletions.sweep_failed', error: 'Error' });
  });
});
