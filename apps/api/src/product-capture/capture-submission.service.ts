import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ForbiddenException, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { SkeletonResult } from '@keyif/photo-model';
import { AppConfigService } from '../config/app-config.service';
import type { CaptureUpload } from './product-capture.service';

/**
 * OC-12 "Onaya gönder", TEST ONLY (owner 2026-11-26). The CLO's NO-GO for real vendors stands
 * (docs/tasks/capture/OC-12-clo-opinion.md §4), so this stores a guided capture for review only when
 * PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED is on (never in production: env.schema refuses it) and only for the accounts in
 * PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS. A submission is a folder on the API machine's disk:
 * `<dir>/<userId>/<submissionId>/` with the manifest, the depth and confidence files the skeleton route took, the result
 * and `meta.json` (createdAt, expiresAt = +30 days). No still, no mask, no world map (the route never receives them). It
 * goes when it expires (the sweep, at start and hourly) and, all of the user's at once, when the user withdraws the
 * OBJECT_CAPTURE consent (`purgeUser`, called by ConsentsService.withdrawObjectCapture).
 */
export const SUBMISSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const SUBMISSION_SWEEP_MS = 60 * 60 * 1000;
export const CAPTURE_SUBMISSION_PURGE = Symbol('CAPTURE_SUBMISSION_PURGE');
export interface CaptureSubmissionPurge {
  /** Removes every submission of the user; returns how many. Never throws for a user without any. */
  purgeUser(userId: string): Promise<number>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
interface Meta { id: string; userId: string; vendorId: string | null; createdAt: string; expiresAt: string; files: number }

@Injectable()
export class CaptureSubmissionService implements CaptureSubmissionPurge, OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(CaptureSubmissionService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly config: AppConfigService) {}

  get enabled(): boolean {
    return this.config.productCaptureSubmitTest.enabled;
  }

  /** The folder of all test submissions. */
  get root(): string {
    return resolve(this.config.productCaptureSubmitTest.dir ?? resolve(process.cwd(), '.capture-submissions-test'));
  }

  onModuleInit(): void {
    if (!this.enabled) return;
    void this.sweep().catch(() => undefined);
    this.timer = setInterval(() => { void this.sweep().catch(() => undefined); }, SUBMISSION_SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** 404 while the switch is off; 403 SUBMIT_NOT_OPEN for an account that is not on the test list. Before the body is read. */
  assertOpen(userId: string): void {
    if (!this.enabled) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    if (!this.config.productCaptureSubmitTest.userIds.includes(userId.toLowerCase())) {
      throw new ForbiddenException({ code: 'SUBMIT_NOT_OPEN', message: 'Submitting is open to test accounts only.' });
    }
  }

  async store(input: { userId: string; vendorId: string | null; manifestText: string; files: readonly CaptureUpload[]; result: SkeletonResult }, now = new Date()): Promise<{ id: string; expiresAt: string }> {
    this.assertOpen(input.userId);
    const userId = input.userId.toLowerCase();
    if (!UUID.test(userId)) throw new ForbiddenException({ code: 'SUBMIT_NOT_OPEN', message: 'Submitting is open to test accounts only.' });
    const id = randomUUID();
    const folder = join(this.root, userId, id);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    try {
      await writeFile(join(folder, 'manifest.json'), input.manifestText, { mode: 0o600 });
      for (const file of input.files) {
        if (!/^\d{3}\.(depth|conf)$/.test(file.originalname)) continue;
        await writeFile(join(folder, file.originalname), file.buffer, { mode: 0o600 });
      }
      await writeFile(join(folder, 'result.json'), JSON.stringify(input.result), { mode: 0o600 });
      const meta: Meta = { id, userId, vendorId: input.vendorId, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + SUBMISSION_RETENTION_MS).toISOString(), files: input.files.length };
      await writeFile(join(folder, 'meta.json'), JSON.stringify(meta), { mode: 0o600 });
      return { id, expiresAt: meta.expiresAt };
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  /** Removes every submission whose `expiresAt` has passed (a folder without a readable meta goes too). Returns how many. */
  async sweep(now = new Date()): Promise<number> {
    let removed = 0;
    for (const userId of await this.entries(this.root)) {
      if (!UUID.test(userId)) continue;
      for (const id of await this.entries(join(this.root, userId))) {
        const folder = join(this.root, userId, id);
        const meta = await readFile(join(folder, 'meta.json'), 'utf8').then((text) => JSON.parse(text) as Meta).catch(() => null);
        if (!meta || !(Date.parse(meta.expiresAt) > now.getTime())) {
          await rm(folder, { recursive: true, force: true });
          removed += 1;
        }
      }
    }
    if (removed > 0) this.log.log(`swept ${removed} expired test submission(s)`);
    return removed;
  }

  async purgeUser(userId: string): Promise<number> {
    const id = userId.toLowerCase();
    if (!UUID.test(id)) return 0;
    const folder = join(this.root, id);
    const count = (await this.entries(folder)).length;
    await rm(folder, { recursive: true, force: true });
    if (count > 0) this.log.log(`removed ${count} test submission(s) on consent withdrawal`);
    return count;
  }

  /** The submissions of a user (ids), for the tests and the admin's later view. */
  async list(userId: string): Promise<string[]> {
    return UUID.test(userId.toLowerCase()) ? this.entries(join(this.root, userId.toLowerCase())) : [];
  }

  private async entries(folder: string): Promise<string[]> {
    return readdir(folder).catch(() => []);
  }
}
