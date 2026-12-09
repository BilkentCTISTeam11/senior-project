import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiPropertyOptional, ApiTags, IntersectionType } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { type Response } from 'express';
import { AdminAreas, NotOnPhone } from './admin-access';
import { CSV_BOM, csvLine } from '../common/csv-write';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class AuditFilterQuery {
  @ApiPropertyOptional({ description: 'Exact actions (vendor.suspend) or prefixes ending with a dot (review.), comma-separated' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  action?: string;

  @ApiPropertyOptional({ description: 'vendor, vendor_appeal, asset, model_request, campaign, review_reply, review_report, product_review, store_review' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  targetType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  targetId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ description: 'ISO date or date-time, inclusive' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'ISO date or date-time, exclusive' })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ maxLength: 100, description: 'Record name, note or admin name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

/** One DTO per @Query(): the filters plus the page (IntersectionType keeps both sets of validators). */
class AuditListQuery extends IntersectionType(PageQueryDto, AuditFilterQuery) {}

const CSV_BATCH = 1000;

/** A08 / FR-ADM-07: the append-only record of admin decisions. Read-only by design. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('audit')
@Controller('admin/audit-log')
export class AdminAuditLogController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Audit records, newest first, filtered and paged in SQL' })
  async list(@Query() query: AuditListQuery) {
    const where = await this.where(query);
    const [rows, total] = await Promise.all([
      this.prisma.adminAuditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...pageArgs(query) }),
      this.prisma.adminAuditLog.count({ where }),
    ]);
    const actors = await this.actorNames(rows.map((r) => r.actorId));
    return paged(
      rows.map((r) => ({ ...r, actor: { id: r.actorId, name: actors.get(r.actorId) ?? null } })),
      total,
      query,
    );
  }

  @Get('export.csv')
  @NotOnPhone()
  @ApiOperation({ summary: 'Every record matching the filters as CSV (streamed in batches, never truncated)' })
  @ApiProduces('text/csv')
  async export(@Query() query: AuditFilterQuery, @Res() res: Response): Promise<void> {
    const where = await this.where(query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="renoda-islem-gecmisi-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.write(CSV_BOM + csvLine(['created_at', 'action', 'target_type', 'target_id', 'target', 'reason_code', 'note', 'admin']));
    let cursor: string | undefined;
    for (;;) {
      const rows = await this.prisma.adminAuditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: CSV_BATCH,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (rows.length === 0) break;
      const actors = await this.actorNames(rows.map((r) => r.actorId));
      for (const r of rows) {
        res.write(csvLine([r.createdAt.toISOString(), r.action, r.targetType, r.targetId, r.targetLabel, r.reasonCode, r.note, actors.get(r.actorId) ?? r.actorId]));
      }
      if (rows.length < CSV_BATCH) break;
      cursor = rows[rows.length - 1]!.id;
    }
    res.end();
  }

  private async where(query: AuditFilterQuery): Promise<Prisma.AdminAuditLogWhereInput> {
    const q = query.q?.trim();
    const actorIds = q
      ? (await this.prisma.user.findMany({ where: { role: Role.ADMIN, name: { contains: q, mode: 'insensitive' } }, select: { id: true }, take: 50 })).map((u) => u.id)
      : [];
    const actions = (query.action ?? '').split(',').map((a) => a.trim()).filter(Boolean);
    return {
      ...(actions.length
        ? { AND: [{ OR: actions.map((a) => ({ action: a.endsWith('.') ? { startsWith: a } : a })) }] }
        : {}),
      ...(query.targetType ? { targetType: query.targetType } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.from || query.to
        ? { createdAt: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lt: new Date(query.to) } : {}) } }
        : {}),
      ...(q
        ? {
            OR: [
              { targetLabel: { contains: q, mode: 'insensitive' } },
              { note: { contains: q, mode: 'insensitive' } },
              ...(actorIds.length ? [{ actorId: { in: actorIds } }] : []),
            ],
          }
        : {}),
    };
  }

  /** Admin display names only (no e-mail); an account removed later shows its id. */
  private async actorNames(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }
}
