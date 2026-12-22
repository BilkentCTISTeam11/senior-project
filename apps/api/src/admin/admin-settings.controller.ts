import { InjectQueue } from '@nestjs/bullmq';
import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ASSET_QUEUE, type AssetJob } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CaptureJudgeService } from '../capture-ai/capture-judge.service';
import { AppConfigService } from '../config/app-config.service';
import { Role } from '../generated/prisma/client';
import { NoopMailer } from '../mail/adapters';
import { MailerPort } from '../mail/mailer.port';
import { PrismaService } from '../prisma/prisma.service';
import { SETTINGS, SettingsService } from '../settings/settings.service';
import { StorageService } from '../storage/storage.service';
import { StepUp } from '../auth/step-up/step-up.guard';

/** `configured`: set up, but not something the API can check without sending (e-mail). */
type ServiceState = 'ok' | 'configured' | 'degraded' | 'down' | 'not_configured';

interface ServiceStatus {
  key: string;
  state: ServiceState;
  /** Numbers and names for the screen to word in its own language. */
  metrics?: Record<string, number | string>;
}

const withTimeout = <T>(p: Promise<T>, ms = 2_000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

/**
 * A18 Sistem Ayarları ve Entegrasyonlar [FR-ADM-05]: the settings that change behaviour (see SettingsService)
 * and a live status of what the platform depends on. Integrations the platform does not have (webhooks,
 * backups, an analytics service) are reported as not configured rather than invented.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('settings')
@Controller('admin')
export class AdminSettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly config: AppConfigService,
    private readonly mailer: MailerPort,
    @InjectQueue(ASSET_QUEUE) private readonly queue: Queue<AssetJob>,
    // OC-08 08b-1: the capture judge's line on the status page. Required by Nest DI; optional only for TypeScript.
    private readonly judgements?: CaptureJudgeService,
  ) {}

  @Get('settings')
  @ApiOperation({ summary: 'Every setting with its current value and allowed range' })
  async get() {
    const rows = await this.prisma.systemSetting.findMany({ select: { key: true, updatedAt: true, updatedById: true } });
    return { values: await this.settings.all(), definitions: SETTINGS, updated: rows };
  }

  @Put('settings')
  @StepUp('admin.settings')
  @ApiBody({ schema: { type: 'object', additionalProperties: true, example: { 'sla.reportHours': 12 } } })
  @ApiOperation({ summary: 'Change some settings; each key and value is validated; the change is logged' })
  async put(@Body() body: Record<string, unknown>, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const { before, after } = await this.settings.update(body ?? {}, admin.id, tx);
      const changed = Object.keys(body ?? {}).filter((k) => before[k as keyof typeof before] !== after[k as keyof typeof after]);
      if (changed.length) {
        await this.audit.record(
          {
            actorId: admin.id,
            action: 'settings.update',
            targetType: 'settings',
            targetId: 'system',
            targetLabel: changed.join(', '),
            metadata: Object.fromEntries(changed.map((k) => [k, { from: before[k as keyof typeof before], to: after[k as keyof typeof after] }])),
          },
          tx,
        );
      }
      return { values: after };
    });
  }

  @Get('system/status')
  @ApiOperation({ summary: 'Live checks: database, job queue and worker, file storage, e-mail, search index' })
  async status(): Promise<{ checkedAt: Date; services: ServiceStatus[] }> {
    const [db, queue, storage, search, judge] = await Promise.all([this.database(), this.jobs(), this.files(), this.searchIndex(), this.captureJudge()]);
    const provider = this.config.get('MAIL_PROVIDER');
    const services: ServiceStatus[] = [
      { key: 'api', state: 'ok', metrics: { minutes: Math.round(process.uptime() / 60) } },
      db,
      queue,
      storage,
      // Under test (or MAIL_PROVIDER=noop) nothing is delivered, whatever the variable says. Delivery itself is not
      // probed (that would send mail), so a real provider reads "configured", not "ok".
      this.mailer instanceof NoopMailer ? { key: 'mail', state: 'not_configured' } : { key: 'mail', state: 'configured', metrics: { provider } },
      search,
      ...(judge ? [judge] : []),
      // Not part of this platform yet; shown so the screen does not pretend otherwise.
      { key: 'webhook', state: 'not_configured' },
      { key: 'backup', state: 'not_configured' },
      { key: 'analytics', state: 'not_configured' },
    ];
    return { checkedAt: new Date(), services };
  }

  private async database(): Promise<ServiceStatus> {
    const started = Date.now();
    try {
      await withTimeout(this.prisma.$queryRaw`SELECT 1`);
      return { key: 'database', state: 'ok', metrics: { ms: Date.now() - started } };
    } catch {
      return { key: 'database', state: 'down' };
    }
  }

  /** 3D processing: the asset queue and whether a worker is attached to it. */
  private async jobs(): Promise<ServiceStatus> {
    try {
      const [counts, workers] = await withTimeout(Promise.all([this.queue.getJobCounts('waiting', 'active', 'failed'), this.queue.getWorkersCount()]));
      const metrics = { workers, waiting: counts.waiting ?? 0, active: counts.active ?? 0, failed: counts.failed ?? 0 };
      return { key: 'worker', state: workers > 0 ? 'ok' : 'degraded', metrics };
    } catch {
      return { key: 'worker', state: 'down' };
    }
  }

  private async files(): Promise<ServiceStatus> {
    return { key: 'storage', state: (await withTimeout(this.storage.ping()).catch(() => false)) ? 'ok' : 'down', metrics: { bucket: this.storage.bucket } };
  }

  /**
   * OC-08: the capture judge. `not_configured` while it cannot work (switched off, a capture ceiling 0, a private bucket
   * missing); otherwise `degraded` while any judgement has been PENDING for more than 10 minutes.
   */
  private async captureJudge(): Promise<ServiceStatus | null> {
    if (!this.judgements) return null;
    const gate = this.judgements.gate();
    try {
      const stalePending = await withTimeout(this.judgements.stalePendingCount());
      const state: ServiceState = gate !== 'ON' ? 'not_configured' : stalePending > 0 ? 'degraded' : 'ok';
      return { key: 'captureJudge', state, metrics: { gate, stalePending } };
    } catch {
      return { key: 'captureJudge', state: 'down', metrics: { gate } };
    }
  }

  /** Live products whose search vector is missing (the trigger keeps it; a gap means the index is behind). */
  private async searchIndex(): Promise<ServiceStatus> {
    try {
      const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM products WHERE deleted_at IS NULL AND "searchVector" IS NULL`;
      return { key: 'search', state: (row?.n ?? 0) === 0 ? 'ok' : 'degraded', metrics: { missing: row?.n ?? 0 } };
    } catch {
      return { key: 'search', state: 'down' };
    }
  }
}
