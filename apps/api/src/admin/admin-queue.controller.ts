import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { AdminRole, Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { AdminAreas, ROLE_AREAS } from './admin-access';

const KINDS = ['APPEAL', 'REVIEW', 'MESSAGE'] as const;
type Kind = (typeof KINDS)[number];

class QueueQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: KINDS })
  @IsOptional()
  @IsIn(KINDS)
  kind?: Kind;

  @ApiPropertyOptional({ enum: ['high'], description: 'Open longer than the A18 report target time' })
  @IsOptional()
  @IsIn(['high'])
  priority?: 'high';
}

interface QueueRow {
  kind: Kind;
  id: string;
  number: number;
  subject: string;
  summary: string | null;
  status: string;
  opened_at: Date;
  detail: Record<string, unknown>;
  total: number;
}

/**
 * What the live admin role may see: review and message reports need the moderation area (they carry customer names
 * and report reasons); a role that only covers vendors (vendor operations) sees the account appeals alone.
 */
function visibleKinds(admin: AuthUser): readonly Kind[] {
  return ROLE_AREAS[admin.adminRole ?? AdminRole.ANALYST].includes('moderation') ? KINDS : ['APPEAL'];
}

const utc = (d: Date) => Prisma.sql`${d}::timestamptz AT TIME ZONE 'UTC'`;

/**
 * A15 Raporlar ve İtirazlar [FR-ADM-07]: one queue over vendor account appeals (#APL), review reports (#RPT) and
 * inquiry message reports (#MSG), oldest first, with the target response time from A18 (sla.reportHours).
 * Decisions stay on their own endpoints (appeals here; reports on A07 and A28), so the rules of each are kept.
 * Only account decisions can be appealed; there is no appeal against content decisions (K6).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('moderation', 'vendors')
@Controller('admin/queue')
export class AdminQueueController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** One SELECT per kind (every column named, so any subset can stand first), joined for the kinds the caller may see. */
  private union(kinds: readonly Kind[]) {
    const parts: Record<Kind, Prisma.Sql> = {
      APPEAL: Prisma.sql`
      SELECT 'APPEAL' AS kind, a.id, a.number, v.company_name AS subject, NULL::text AS summary, a.status::text AS status,
             COALESCE(a.submitted_at, a.created_at) AS opened_at,
             jsonb_build_object('message', a.message, 'vendorId', v.id, 'vendorStatus', v.status, 'decisionReason', v.decision_reason,
                                'decidedAt', v.decided_at, 'documents', jsonb_array_length(a.documents)) AS detail
        FROM vendor_appeals a JOIN vendor_profiles v ON v.id = a.vendor_id
       WHERE a.status IN ('SUBMITTED', 'IN_REVIEW')`,
      REVIEW: Prisma.sql`
      SELECT 'REVIEW' AS kind, r.id, r.number, COALESCE(pu.name, su.name, '—') AS subject, left(r.reason, 160) AS summary,
             r.status::text AS status, r.created_at AS opened_at,
             jsonb_build_object('reportedBy', rv.company_name, 'type', CASE WHEN r.product_review_id IS NOT NULL THEN 'product' ELSE 'store' END) AS detail
        FROM review_reports r
        JOIN vendor_profiles rv ON rv.id = r.vendor_id
        LEFT JOIN product_reviews pr ON pr.id = r.product_review_id LEFT JOIN users pu ON pu.id = pr.user_id
        LEFT JOIN store_reviews sr ON sr.id = r.store_review_id LEFT JOIN users su ON su.id = sr.user_id
       WHERE r.status = 'OPEN'`,
      MESSAGE: Prisma.sql`
      SELECT 'MESSAGE' AS kind, m.id, m.number, CASE WHEN m.reporter_side = 'USER' THEN tv.company_name ELSE tu.name END AS subject,
             m.reason::text AS summary, m.status::text AS status, m.created_at AS opened_at,
             jsonb_build_object('reporterSide', m.reporter_side, 'threadNumber', t.number) AS detail
        FROM message_reports m
        JOIN inquiry_threads t ON t.id = m.thread_id
        JOIN vendor_profiles tv ON tv.id = t.vendor_id
        JOIN users tu ON tu.id = t.user_id
       WHERE m.status = 'OPEN'`,
    };
    return Prisma.join(kinds.map((kind) => parts[kind]), ' UNION ALL ', '');
  }

  @Get()
  @ApiOperation({ summary: 'Open appeals and reports in one queue, oldest first, paged in SQL' })
  async list(@Query() query: QueueQuery, @CurrentUser() admin: AuthUser) {
    const kinds = visibleKinds(admin);
    const now = new Date();
    const hours = await this.settings.get('sla.reportHours');
    const cutoff = new Date(now.getTime() - hours * 3_600_000);
    const half = new Date(now.getTime() - (hours / 2) * 3_600_000);
    const where = [
      ...(query.kind ? [Prisma.sql`kind = ${query.kind}`] : []),
      ...(query.priority === 'high' ? [Prisma.sql`opened_at < ${utc(cutoff)}`] : []),
    ];
    const { take, skip } = pageArgs(query);
    const rows = await this.prisma.$queryRaw<(QueueRow & { priority: string })[]>`
      SELECT q.*, count(*) OVER ()::int AS total,
             CASE WHEN opened_at < ${utc(cutoff)} THEN 'HIGH' WHEN opened_at < ${utc(half)} THEN 'MEDIUM' ELSE 'LOW' END AS priority
        FROM (${this.union(kinds)}) q
       ${where.length ? Prisma.sql`WHERE ${Prisma.join(where, ' AND ')}` : Prisma.empty}
       ORDER BY opened_at ASC, id
       LIMIT ${take} OFFSET ${skip}`;
    const items = rows.map(({ total: _t, opened_at, ...r }) => ({ ...r, openedAt: opened_at }));
    const total = rows[0]?.total ?? (skip > 0 ? (await this.counts(admin)).total : 0);
    return { ...paged(items, total, query), targetHours: hours };
  }

  @Get('counts')
  @ApiOperation({ summary: 'Open items per kind and over the target time' })
  async counts(@CurrentUser() admin: AuthUser) {
    const kinds = visibleKinds(admin);
    const now = new Date();
    const hours = await this.settings.get('sla.reportHours');
    const cutoff = new Date(now.getTime() - hours * 3_600_000);
    const [row] = await this.prisma.$queryRaw<{ total: number; appeals: number; reviews: number; messages: number; high: number }[]>`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE kind = 'APPEAL')::int AS appeals,
             count(*) FILTER (WHERE kind = 'REVIEW')::int AS reviews,
             count(*) FILTER (WHERE kind = 'MESSAGE')::int AS messages,
             count(*) FILTER (WHERE opened_at < ${utc(cutoff)})::int AS high
        FROM (${this.union(kinds)}) q`;
    return { ...(row ?? { total: 0, appeals: 0, reviews: 0, messages: 0, high: 0 }), targetHours: hours };
  }
}
