import { BadRequestException, Injectable } from '@nestjs/common';
import { type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type Definition =
  | { kind: 'int'; default: number; min: number; max: number }
  | { kind: 'enum'; default: string; values: readonly string[] };

/**
 * A18 Sistem Ayarları. Only settings that change behaviour are offered:
 * - sla.*: target times; reports open longer than sla.reportHours are "high priority" (A06), the others feed the
 *   overview (A09) and the reports queue (A15);
 * - risk.highFailedChecks: how many failed A11 checks make a listing high risk (A10);
 * - locale.default: language of new accounts;
 * - notify.*: whether the team mailbox (ADMIN_EMAIL) gets an e-mail for a new application or a new appeal;
 * - cost.* and budget.aiMonthly (TRY, whole numbers): unit prices the cost screen (A26) multiplies by real usage to
 *   show an estimate; 0 means not set, and then no estimate is shown.
 */
export const SETTINGS = {
  'sla.vendorApplicationHours': { kind: 'int', default: 48, min: 1, max: 720 },
  'sla.productReviewHours': { kind: 'int', default: 24, min: 1, max: 720 },
  'sla.reportHours': { kind: 'int', default: 24, min: 1, max: 720 },
  'risk.highFailedChecks': { kind: 'int', default: 3, min: 1, max: 6 },
  'locale.default': { kind: 'enum', default: 'tr', values: ['tr', 'en'] },
  'notify.newVendorApplication': { kind: 'enum', default: 'email', values: ['email', 'off'] },
  'notify.newAppeal': { kind: 'enum', default: 'email', values: ['email', 'off'] },
  'cost.visualSearchPer1000': { kind: 'int', default: 0, min: 0, max: 100_000 },
  'cost.aiPer1000': { kind: 'int', default: 0, min: 0, max: 100_000 },
  'cost.modelJob': { kind: 'int', default: 0, min: 0, max: 10_000 },
  'budget.aiMonthly': { kind: 'int', default: 0, min: 0, max: 10_000_000 },
} as const satisfies Record<string, Definition>;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValues = { [K in SettingKey]: (typeof SETTINGS)[K]['default'] extends number ? number : string };

const CACHE_MS = 30_000;

@Injectable()
export class SettingsService {
  private cache: { at: number; values: SettingValues } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Every setting with its default filled in. Cached for 30 s; writes through this service clear the cache. */
  async all(): Promise<SettingValues> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.values;
    const rows = await this.prisma.systemSetting.findMany();
    const stored = new Map(rows.map((r) => [r.key, r.value]));
    const values = Object.fromEntries(
      (Object.keys(SETTINGS) as SettingKey[]).map((key) => {
        const value = stored.get(key);
        return [key, value !== undefined && valid(key, value) ? value : SETTINGS[key].default];
      }),
    ) as SettingValues;
    this.cache = { at: Date.now(), values };
    return values;
  }

  async get<K extends SettingKey>(key: K): Promise<SettingValues[K]> {
    return (await this.all())[key];
  }

  /** Validates and stores a partial update in the caller's transaction; returns the values before and after. */
  async update(changes: Record<string, unknown>, adminId: string, db: Pick<Prisma.TransactionClient, 'systemSetting'> = this.prisma) {
    const before = await this.all();
    for (const [key, value] of Object.entries(changes)) {
      if (!(key in SETTINGS)) throw new BadRequestException({ code: 'SETTING_UNKNOWN', message: `Unknown setting ${key}.` });
      if (!valid(key as SettingKey, value)) throw new BadRequestException({ code: 'SETTING_INVALID', message: `Invalid value for ${key}.` });
    }
    for (const [key, value] of Object.entries(changes)) {
      await db.systemSetting.upsert({
        where: { key },
        create: { key, value: value as Prisma.InputJsonValue, updatedById: adminId },
        update: { value: value as Prisma.InputJsonValue, updatedById: adminId },
      });
    }
    this.cache = null;
    return { before, after: { ...before, ...changes } as SettingValues };
  }
}

function valid(key: SettingKey, value: unknown): boolean {
  const def: Definition = SETTINGS[key];
  if (def.kind === 'int') return Number.isInteger(value) && (value as number) >= def.min && (value as number) <= def.max;
  return typeof value === 'string' && def.values.includes(value);
}
