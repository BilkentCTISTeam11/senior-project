import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from './private-storage.service';
import { findUnreferenced, referencedVendorFileKeys, VENDOR_FILES_PREFIX } from './vendor-files';

export const VENDOR_FILES_SWEEP_INTERVAL_MS = 60 * 60_000;
/** More files without a row than this is not a few failed deletions but a wrong or restored database: delete nothing. */
export const SWEEP_MAX_FILES = 50;

export interface VendorFilesSweepResult {
  deleted: number;
  failed: number;
  /** Files that were left because there were too many of them. */
  refused: number;
}

/**
 * GENEL-04: deletes private vendor files no row points at: a deletion that failed, an upload that stopped half-way, and the files
 * of an appeal, vendor or account whose rows went by cascade. Hourly, never under NODE_ENV=test (tests call `runOnce`); runs do
 * not overlap in this process and two processes deleting the same object is harmless. Logs hold counts only.
 */
@Injectable()
export class VendorFilesSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(VendorFilesSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<VendorFilesSweepResult> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: PrivateStorageService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.storage.enabled) return;
    this.timer = setInterval(() => void this.tick(), VENDOR_FILES_SWEEP_INTERVAL_MS);
    this.timer.unref();
    void this.tick();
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
    const due = findUnreferenced(objects, await referencedVendorFileKeys(this.prisma), now);
    if (due.length > SWEEP_MAX_FILES) {
      this.log.error({ event: 'vendor_files.sweep_refused', files: due.length, hint: 'check the database, then docs/ops/vendor-documents-private.md' });
      return { ...result, refused: due.length };
    }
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
