import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from './private-storage.service';
import { findUnreferenced, parseVendorFileKey, referencedVendorFileKeys, VENDOR_FILES_PREFIX } from './vendor-files';

export const VENDOR_FILES_SWEEP_INTERVAL_MS = 60 * 60_000;
/**
 * How long a file must have had no row, in every run, before it is deleted: a wrong deletion cannot be undone, so lost rows get this
 * long to come back. Kept in memory: a restart starts the wait again, so it must stay shorter than the usual time between deploys.
 */
export const SWEEP_AFTER_MS = 24 * 60 * 60_000;
/** More files without a row than this, or than files with one, is not a few failed deletions but a wrong, empty or restored database: delete nothing. */
export const SWEEP_MAX_FILES = 50;

export interface VendorFilesSweepResult {
  deleted: number;
  failed: number;
  /** Files without a row that were left because there were too many of them. */
  refused: number;
}

/**
 * GENEL-04: deletes private vendor files no row points at: a deletion that failed, an upload that stopped half-way, and the files
 * of an appeal, vendor or account whose rows went by cascade. Hourly but not at start, so a freshly restored or empty database
 * can be noticed first; never under NODE_ENV=test (tests call `runOnce`). Runs do not overlap in this process, and two processes
 * deleting the same object is harmless. Logs hold counts only.
 */
@Injectable()
export class VendorFilesSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(VendorFilesSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<VendorFilesSweepResult> | null = null;
  /** Files without a row, and when this process first saw them so. */
  private readonly since = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: PrivateStorageService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.storage.enabled) return;
    this.timer = setInterval(() => void this.tick(), VENDOR_FILES_SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  runOnce(now = Date.now()): Promise<VendorFilesSweepResult> {
    this.running ??= this.sweep(now).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async sweep(now: number): Promise<VendorFilesSweepResult> {
    const result: VendorFilesSweepResult = { deleted: 0, failed: 0, refused: 0 };
    if (!this.storage.enabled) return result;
    const objects = await this.storage.list(VENDOR_FILES_PREFIX);
    const rows = await referencedVendorFileKeys(this.prisma);
    const withoutRow = new Set(findUnreferenced(objects, rows, now, 0)); // of any age: an older database does not know the newest files
    for (const key of this.since.keys()) if (!withoutRow.has(key)) this.since.delete(key);
    for (const key of withoutRow) if (!this.since.has(key)) this.since.set(key, now);
    const unknown = withoutRow.size;
    const known = objects.filter((key) => parseVendorFileKey(key)).length - unknown;
    if (unknown > SWEEP_MAX_FILES || unknown > known) {
      this.since.clear(); // the wait starts when the database looks right again
      this.log.error({ event: 'vendor_files.sweep_refused', files: unknown, known, hint: 'check the database, then docs/ops/vendor-documents-private.md' });
      return { ...result, refused: unknown };
    }
    const due = [...withoutRow].filter((key) => now - this.since.get(key)! >= SWEEP_AFTER_MS);
    for (const key of due) {
      try {
        await this.storage.delete(key);
        result.deleted++;
      } catch {
        result.failed++;
      }
    }
    if (result.failed) this.log.warn({ event: 'vendor_files.sweep_failed', ...result });
    return result;
  }

  private async tick(): Promise<void> {
    try {
      const result = await this.runOnce();
      if (result.deleted) this.log.log({ event: 'vendor_files.swept', ...result });
    } catch (error) {
      this.log.error(`Vendor files sweep failed: ${(error as Error)?.name ?? 'error'}`);
    }
  }
}
