import { HttpException, Injectable, Logger } from '@nestjs/common';
import { FileBucket, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { StorageService } from '../storage/storage.service';
import { addPendingFileDeletions, FILE_KINDS, type FileKind, kindsAllowing } from './pending-file-deletions';

/** A younger record is left alone: no commit and no upload is still under way after this time. */
const MIN_AGE_MS = 3_600_000;
const STUCK_AFTER_MS = 7 * 86_400_000;
/** The daily job's step ends after this time and goes on there the next day. */
export const RUN_BUDGET_MS = 10 * 60_000;
export const STORAGE_CALL_MS = 30_000;
const PAGE = 100;

type Tx = Prisma.TransactionClient;
interface PendingRecord {
  bucket: FileBucket;
  target: string;
  createdAt: Date;
}
type Outcome = 'deleted' | 'kept' | 'failed' | 'unknown' | 'waiting';

/** The files that one request writes before the row that will name them. */
export interface NewFiles {
  /** Runs one write (a `put` or a copy) of this key and returns its answer. A key is used once per request: a retry needs a new one. */
  store<T>(key: string, write: () => Promise<T>): Promise<T>;
  /** The transaction that names the files, once per request. An `HttpException` thrown in `run` is a refusal: nothing was written, and the files go. */
  commit<T>(run: (tx: Tx) => Promise<T>): Promise<T>;
}

export class StorageTimeout extends Error {}

/** What a log line may say about an error: its code or name. The message may hold a key. */
const errorKind = (error: unknown): string => {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return typeof code === 'string' ? code : typeof name === 'string' ? name : 'unknown';
};

/** The answer of a storage call, or a failure after 30 s; an answer that comes later is ignored. */
export async function answered<T>(call: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StorageTimeout('no answer from storage')), STORAGE_CALL_MS);
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * docs/tasks/pro/PRO-PENDING-FILE-DELETIONS.md: what a deletion could not remove is recorded, and the daily job deletes it. A deletion
 * records its files in its own transaction (`addPendingFileDeletions`) and then calls `deleteNow`; new files go through `withNewFiles`.
 * No storage call runs inside a transaction, and each one made here is waited for at most 30 s. Logs carry counts and the kind of an
 * error, never a key: a record is account data, and an error text may hold its target.
 */
@Injectable()
export class PendingFileDeletionsService {
  private readonly log = new Logger(PendingFileDeletionsService.name);
  private kinds: readonly FileKind[] = FILE_KINDS;
  /** The last record that a run handled before its time was up; null: start at the oldest. */
  private place: PendingRecord | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly privateStorage: PrivateStorageService,
  ) {}

  /** The storage calls of one bucket. Both throw when they fail, and the private ones also while private storage is off. */
  private storageOf(bucket: FileBucket): { list(folder: string): Promise<string[]>; delete(key: string): Promise<unknown> } {
    return bucket === FileBucket.PRIVATE
      ? { list: (folder) => this.privateStorage.list(folder), delete: (key) => this.privateStorage.delete(key) }
      : { list: (folder) => this.storage.listKeys(folder), delete: (key) => this.storage.deleteStrict(key) };
  }

  // ───────────────────────── requests ─────────────────────────

  /**
   * After the commit: deletes a file that the transaction recorded, and its record. Never throws; what fails is left to the job.
   * `keepRecord`: another request may still write this key, so the job deletes it once more.
   */
  async deleteNow(key: string, bucket: FileBucket = FileBucket.PUBLIC, { keepRecord = false } = {}): Promise<void> {
    try {
      await answered(this.storageOf(bucket).delete(key));
      if (!keepRecord) await this.remove({ bucket, target: key });
    } catch (error) {
      this.log.warn({ event: 'file_deletions.left_to_job', files: 1, error: errorKind(error) });
    }
  }

  /**
   * Runs a request that stores files and then names them in a row. A write that failed or gave no answer in time may still arrive, so its key is deleted and
   * recorded in any case, also when the request goes on without it. When the request fails, the stored files are deleted at once if
   * nothing can name them (it never came to the transaction, or our own code refused in it); after any other error the row may exist:
   * they are recorded only, and the job asks. Writes may run side by side: all of them are waited for before anything is deleted.
   */
  async withNewFiles<T>(work: (files: NewFiles) => Promise<T>, bucket: FileBucket = FileBucket.PUBLIC): Promise<T> {
    const stored: string[] = [];
    const failed: string[] = [];
    const writes = new Map<string, Promise<unknown>>();
    let committed = false;
    let mayBeNamed = false;
    let ended = false;
    const open = () => {
      if (ended) throw new Error('The request that stores these files has ended.');
    };
    const write = async <R>(key: string, run: () => Promise<R>): Promise<R> => {
      try {
        const answer = await answered(run());
        stored.push(key);
        return answer;
      } catch (error) {
        failed.push(key);
        throw error;
      }
    };
    const files: NewFiles = {
      store: async (key, run) => {
        open();
        if (writes.has(key)) throw new Error('A new file is written once: its key was already used in this request.');
        const written = write(key, run);
        writes.set(key, written);
        return written;
      },
      commit: async (run) => {
        open();
        if (committed) throw new Error('The files of a request are named once: its transaction was already started.');
        let refusal: HttpException | undefined;
        committed = mayBeNamed = true;
        try {
          return await this.prisma.$transaction((tx) =>
            run(tx).catch((error: unknown) => {
              if (error instanceof HttpException) refusal = error;
              throw error;
            }),
          );
        } catch (error) {
          // A timeout can end the transaction before its callback: only the refusal itself says that nothing was written.
          if (refusal && error === refusal) mayBeNamed = false;
          throw error;
        }
      },
    };
    /** No write starts after this, and the ones under way have ended. */
    const end = () => {
      ended = true;
      return Promise.allSettled(writes.values());
    };
    let answer: T;
    try {
      answer = await work(files);
    } catch (error) {
      await end();
      if (mayBeNamed) await this.settle(bucket, failed, [...failed, ...stored]);
      else await this.settle(bucket, [...failed, ...stored], failed);
      throw error;
    }
    await end();
    await this.settle(bucket, failed, failed);
    return answer;
  }

  /**
   * Deletes the first files and records the second ones, and whatever could not be deleted. The records known by then are written first.
   * A process that stops during these deletes, or earlier in the request, leaves stored files without a record: they go with their
   * project or account.
   */
  private async settle(bucket: FileBucket, remove: string[], record: string[]): Promise<void> {
    await this.record(bucket, record);
    const left: string[] = [];
    await Promise.all(remove.map((key) => answered(this.storageOf(bucket).delete(key)).catch(() => left.push(key))));
    await this.record(bucket, left.filter((key) => !record.includes(key)));
  }

  /** Best effort, in a transaction of its own. With the database away nothing remembers the files; they go with their project or account. */
  private async record(bucket: FileBucket, keys: string[]): Promise<void> {
    if (!keys.length) return;
    try {
      await this.prisma.$transaction((tx) => addPendingFileDeletions(tx, bucket, keys));
    } catch (error) {
      this.log.warn({ event: 'file_deletions.not_recorded', files: keys.length, error: errorKind(error) });
    }
  }

  // ───────────────────────── the daily job ─────────────────────────

  /**
   * One step of the daily job, which holds the lock that lets one process at a time in. Every record on its own, oldest first, until all
   * are handled or the time is up. Never throws. Safe to repeat and beside requests: ids and keys are never used again.
   */
  async finish(now = new Date()): Promise<void> {
    const counts: Record<Outcome, number> = { deleted: 0, kept: 0, failed: 0, unknown: 0, waiting: 0 };
    try {
      await this.sweep(new Date(now.getTime() - MIN_AGE_MS), counts);
      const olderThan7Days = await this.prisma.pendingFileDeletion.count({ where: { createdAt: { lt: new Date(now.getTime() - STUCK_AFTER_MS) } } });
      if (olderThan7Days) this.log.error({ event: 'file_deletions.stuck', olderThan7Days });
    } catch (error) {
      this.log.warn({ event: 'file_deletions.sweep_failed', error: errorKind(error) });
    }
    const { waiting, ...handled } = counts;
    if (waiting) this.log.warn({ event: 'file_deletions.private_storage_off', waiting });
    if (Object.values(handled).some((n) => n > 0)) this.log.log({ event: 'file_deletions.swept', ...handled });
  }

  private async sweep(due: Date, counts: Record<Outcome, number>): Promise<void> {
    const until = Date.now() + RUN_BUDGET_MS;
    let handled = 0;
    for (;;) {
      const page = await this.page(due);
      if (!page.length) {
        const nothingAfter = this.place !== null && handled === 0;
        this.place = null;
        if (nothingAfter) continue; // the last run stopped at the very last record
        return;
      }
      for (const record of page) {
        if (Date.now() >= until) return;
        counts[await this.finishOne(record, until)]++;
        this.place = record;
        handled++;
      }
    }
  }

  /** Ordered by the enum, as the comparison with the last place is: its text would sort the buckets the other way round. */
  private page(due: Date): Promise<PendingRecord[]> {
    const after = this.place
      ? Prisma.sql`AND (p.created_at, p.bucket, p.target) > (${this.place.createdAt}::timestamp, ${this.place.bucket}::"FileBucket", ${this.place.target})`
      : Prisma.empty;
    return this.prisma.$queryRaw<PendingRecord[]>`
      SELECT p.bucket::text AS bucket, p.target, p.created_at AS "createdAt" FROM pending_file_deletions p
       WHERE p.created_at <= ${due}::timestamp ${after}
       ORDER BY p.created_at, p.bucket, p.target LIMIT ${PAGE}`;
  }

  private async finishOne(record: PendingRecord, until: number): Promise<Outcome> {
    const kinds = kindsAllowing(record.bucket, record.target, this.kinds);
    if (!kinds.length) return 'unknown';
    if (record.bucket === FileBucket.PRIVATE && !this.privateStorage.enabled) return 'waiting';
    try {
      if (await this.dropIfNamed(record, kinds)) return 'kept';
      if (record.target.endsWith('/')) {
        if (!(await this.clearFolder(record, until))) return 'failed';
      } else await answered(this.storageOf(record.bucket).delete(record.target));
      await this.remove(record);
      return 'deleted';
    } catch {
      return 'failed';
    }
  }

  /**
   * Whether a row still names the file; then only the record goes. One transaction that locks the record: a request that records the same
   * key meanwhile waits, and adds it again afterwards.
   */
  private dropIfNamed(record: PendingRecord, kinds: FileKind[]): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 AS locked FROM pending_file_deletions WHERE bucket = ${record.bucket}::"FileBucket" AND target = ${record.target} FOR UPDATE`;
        for (const kind of kinds) {
          if (!(await kind.isNamed(tx, record.target))) continue;
          await this.remove(record, tx);
          return true;
        }
        return false;
      },
      { timeout: 30_000 },
    );
  }

  /** True when the folder was found empty. */
  private async clearFolder({ bucket, target: folder }: PendingRecord, until: number): Promise<boolean> {
    const storage = this.storageOf(bucket);
    const keys = await answered(storage.list(folder));
    if (!keys.length) return true;
    let failed = 0;
    for (const key of keys) {
      if (Date.now() >= until) return false;
      await answered(storage.delete(key)).catch((error: unknown) => {
        if (error instanceof StorageTimeout) throw error;
        failed++;
      });
    }
    return failed === 0 && (await answered(storage.list(folder))).length === 0;
  }

  private async remove({ bucket, target }: Pick<PendingRecord, 'bucket' | 'target'>, db: Pick<Tx, 'pendingFileDeletion'> = this.prisma): Promise<void> {
    await db.pendingFileDeletion.deleteMany({ where: { bucket, target } });
  }
}
