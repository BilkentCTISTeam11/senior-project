import { Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags, IntersectionType } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsEnum, IsIn, IsOptional, IsString, Length, MaxLength, MinLength } from 'class-validator';
import { ObjectCropsService } from '../capture/object-crops.service';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { isSuspended } from '../auth/account-status';
import { type AuthUser } from '../auth/auth.types';
import { closeAllSessions, lockSessions } from '../auth/events/close-sessions';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { AdminRole, Prisma, Role, UserFeature, UserStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { purgeSurfaceData } from '../capture/room-match/surface-purge';
import { AdminAreas, NotOnPhone } from './admin-access';
import { isPlatformAccount } from '../config-lines/platform-owner';
import { EntitlementsService, publicEntitlements } from '../entitlements/entitlements.service';
import { StepUp } from '../auth/step-up/step-up.guard';

/** S6 §4.9: an admin assigns a customer's plan (paid plans are admin-only while payments are off). */
/** The `settings` area is also held by other writing roles; plan grants and feature flags are SUPER_ADMIN only. */
export function assertSuperAdmin(admin: AuthUser): void {
  if (admin.adminRole !== AdminRole.SUPER_ADMIN) {
    throw new ForbiddenException({ code: 'ADMIN_AREA_FORBIDDEN', message: 'Your admin role does not cover this.' });
  }
}

export class AssignPlanDto {
  @ApiProperty({ example: 'user_plus_monthly' })
  @IsString()
  @Length(3, 60)
  planCode!: string;

  @ApiPropertyOptional({ maxLength: 500, description: 'Why; kept on the audit record.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/**
 * A24 risk signals, all from existing tables: the most times one identical message was sent (30 days), how many
 * different stores the person wrote to (7 days), and message reports by stores that were not dismissed.
 * The thresholds are deliberately simple and visible on the screen.
 */
export const RISK = {
  high: { repeated: 10, vendors: 15, reports: 3 },
  medium: { repeated: 3, vendors: 5, reports: 1 },
} as const;
export type Risk = 'HIGH' | 'MEDIUM' | 'LOW';

const SUSPEND_DAYS = [1, 3, 7, 30] as const;

class UserFilterQuery {
  @ApiPropertyOptional({ minLength: 2, description: 'Name or e-mail contains' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  q?: string;

  @ApiPropertyOptional({ enum: ['active', 'suspended'], description: 'Effective status (an ended suspension counts as active)' })
  @IsOptional()
  @IsIn(['active', 'suspended'])
  status?: 'active' | 'suspended';

  @ApiPropertyOptional({ enum: ['high', 'medium'] })
  @IsOptional()
  @IsIn(['high', 'medium'])
  risk?: 'high' | 'medium';
}

class ListUsersQuery extends IntersectionType(PageQueryDto, UserFilterQuery) {}

class WarnDto {
  @ApiProperty({ enum: REASON_CODES })
  @IsIn(REASON_CODES)
  reasonCode!: ReasonCode;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Sent to the person.' })
  @IsString()
  @Length(3, 500)
  note!: string;
}

class SuspendDto extends WarnDto {
  @ApiPropertyOptional({ enum: SUSPEND_DAYS, description: 'Days; omitted = until lifted' })
  @IsOptional()
  @IsIn(SUSPEND_DAYS)
  days?: (typeof SUSPEND_DAYS)[number];
}

class LiftDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  note!: string;
}

class FeaturesDto {
  @ApiProperty({ enum: UserFeature, enumName: 'UserFeature', isArray: true, maxItems: 10, description: 'The whole set; an empty list turns every feature off. Duplicates are ignored.' })
  @IsArray()
  @ArrayMaxSize(10)
  @IsEnum(UserFeature, { each: true })
  features!: UserFeature[];

  @ApiPropertyOptional({ maxLength: 500, description: 'Why; kept on the audit record.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  status: UserStatus;
  suspended_until: Date | null;
  status_reason: string | null;
  created_at: Date;
  suspended: boolean;
  repeated: number;
  vendors_targeted: number;
  reports: number;
  last_active: Date;
  risk: Risk;
  total: number;
}

/** "mert.kaya@gmail.com" → "me•••@g•••.com": enough to recognise, not enough to contact. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${local.slice(0, 2)}•••@${host.slice(0, 1)}•••${tld}`;
}

const utc = (d: Date) => Prisma.sql`${d}::timestamptz AT TIME ZONE 'UTC'`;

/**
 * A24 Son Kullanıcı Yönetimi [FR-MSG-06]: customers with their effective status and risk signals, paged in SQL.
 * E-mail is masked everywhere on this screen; message content is not shown here (reports open it, audited, A28).
 * Actions (?F): a written warning (e-mail + audit), a suspension for 1/3/7/30 days or until lifted (sign-in,
 * refresh and every request refused; sessions closed), lifting it. KVKK requests are not part of the platform (K7).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('users')
@Controller('admin/users')
export class AdminUsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly objectCrops: ObjectCropsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  private scored(now: Date, filter: UserFilterQuery & { id?: string }) {
    const q = filter.q?.trim();
    const conditions = [
      Prisma.sql`u.role = 'END_USER' AND u.deleted_at IS NULL`,
      ...(filter.id ? [Prisma.sql`u.id = ${filter.id}`] : []),
      ...(q ? [Prisma.sql`(u.name ILIKE ${`%${q}%`} OR u.email ILIKE ${`%${q}%`})`] : []),
    ];
    return Prisma.sql`
      WITH base AS (
        SELECT u.id, u.name, u.email, u.status, u.suspended_until, u.status_reason, u.created_at,
               (u.status = 'SUSPENDED' AND (u.suspended_until IS NULL OR u.suspended_until > ${utc(now)})) AS suspended
        FROM users u WHERE ${Prisma.join(conditions, ' AND ')}
      ), sig AS (
        SELECT b.*,
          COALESCE((SELECT max(c) FROM (SELECT count(*) AS c FROM messages m
                     WHERE m.sender_id = b.id AND m.sent_at > ${utc(new Date(now.getTime() - 30 * 86_400_000))}
                       -- PRO-V1-25: not the server's own line about a cancelled sample request, which carries the exact time of the cancel.
                       AND NOT EXISTS (SELECT 1 FROM sample_request_parts sp
                                        WHERE sp.thread_id = m.thread_id AND sp.outcome = 'CANCELLED' AND sp.closed_at = m.sent_at)
                     GROUP BY lower(btrim(m.body))) x), 0)::int AS repeated,
          -- By message, not by new conversation: a question can continue an older conversation (GENEL-03).
          (SELECT count(DISTINCT t.vendor_id) FROM messages m JOIN inquiry_threads t ON t.id = m.thread_id
             WHERE m.sender_id = b.id AND m.sent_at > ${utc(new Date(now.getTime() - 7 * 86_400_000))})::int AS vendors_targeted,
          (SELECT count(*) FROM message_reports r JOIN inquiry_threads t ON t.id = r.thread_id
             WHERE t.user_id = b.id AND r.reporter_side = 'VENDOR' AND r.status <> 'NO_VIOLATION')::int AS reports,
          GREATEST(b.created_at,
                   (SELECT max(m.sent_at) FROM messages m WHERE m.sender_id = b.id),
                   (SELECT max(rt.created_at) FROM refresh_tokens rt WHERE rt.user_id = b.id)) AS last_active
        FROM base b
      )
      SELECT *,
        CASE WHEN repeated >= ${RISK.high.repeated} OR vendors_targeted >= ${RISK.high.vendors} OR reports >= ${RISK.high.reports} THEN 'HIGH'
             WHEN repeated >= ${RISK.medium.repeated} OR vendors_targeted >= ${RISK.medium.vendors} OR reports >= ${RISK.medium.reports} THEN 'MEDIUM'
             ELSE 'LOW' END AS risk
      FROM sig`;
  }

  private present(r: Omit<UserRow, 'total'>) {
    return {
      id: r.id,
      name: r.name,
      email: maskEmail(r.email),
      status: r.suspended ? UserStatus.SUSPENDED : UserStatus.ACTIVE,
      suspendedUntil: r.suspended ? r.suspended_until : null,
      statusReason: r.suspended ? r.status_reason : null,
      createdAt: r.created_at,
      lastActiveAt: r.last_active,
      risk: r.risk,
      signals: { repeatedMessage: r.repeated, vendorsTargeted: r.vendors_targeted, reports: r.reports },
    };
  }

  @Get()
  @ApiOperation({ summary: 'Customers with status, last activity and risk; filtered and paged in SQL' })
  async list(@Query() query: ListUsersQuery) {
    const now = new Date();
    const where = [
      ...(query.status === 'active' ? [Prisma.sql`NOT suspended`] : query.status === 'suspended' ? [Prisma.sql`suspended`] : []),
      ...(query.risk === 'high' ? [Prisma.sql`risk = 'HIGH'`] : query.risk === 'medium' ? [Prisma.sql`risk = 'MEDIUM'`] : []),
    ];
    const { take, skip } = pageArgs(query);
    const rows = await this.prisma.$queryRaw<UserRow[]>`
      SELECT *, count(*) OVER ()::int AS total FROM (${this.scored(now, query)}) s
      ${where.length ? Prisma.sql`WHERE ${Prisma.join(where, ' AND ')}` : Prisma.empty}
      ORDER BY (risk = 'HIGH') DESC, (risk = 'MEDIUM') DESC, last_active DESC, id
      LIMIT ${take} OFFSET ${skip}`;
    return paged(rows.map((r) => this.present(r)), rows[0]?.total ?? (skip > 0 ? await this.count(now, query, where) : 0), query);
  }

  private async count(now: Date, query: ListUsersQuery, where: Prisma.Sql[]) {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (${this.scored(now, query)}) s ${where.length ? Prisma.sql`WHERE ${Prisma.join(where, ' AND ')}` : Prisma.empty}`;
    return row?.n ?? 0;
  }

  @Get('counts')
  @ApiOperation({ summary: 'A24 cards: active customers (+ new in 30 days), high-risk, suspended, open message reports' })
  async counts() {
    const now = new Date();
    const [row] = await this.prisma.$queryRaw<{ active: number; high: number; suspended: number }[]>`
      SELECT count(*) FILTER (WHERE NOT suspended)::int AS active,
             count(*) FILTER (WHERE risk = 'HIGH')::int AS high,
             count(*) FILTER (WHERE suspended)::int AS suspended
      FROM (${this.scored(now, {})}) s`;
    const [newUsers, openReports] = await Promise.all([
      this.prisma.user.count({ where: { role: Role.END_USER, deletedAt: null, createdAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } } }),
      this.prisma.messageReport.count({ where: { status: 'OPEN' } }),
    ]);
    return { active: row?.active ?? 0, newLast30Days: newUsers, highRisk: row?.high ?? 0, suspended: row?.suspended ?? 0, openMessageReports: openReports, thresholds: RISK };
  }

  @Get(':id')
  @ApiOperation({ summary: 'One customer: status, signals, activity counts and the account history' })
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    const [row] = await this.prisma.$queryRaw<UserRow[]>`SELECT * FROM (${this.scored(new Date(), { id })}) s`;
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Customer not found.' });
    const [threads, messages, reviews, rooms, history, plan] = await Promise.all([
      this.prisma.inquiryThread.count({ where: { userId: id } }),
      this.prisma.message.count({ where: { senderId: id } }),
      this.prisma.productReview.count({ where: { userId: id } }),
      this.prisma.room.count({ where: { userId: id } }),
      this.prisma.adminAuditLog.findMany({
        where: { targetType: 'user', targetId: id },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.entitlements.currentUserPlan(id),
    ]);
    const actors = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(history.map((h) => h.actorId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
    );
    return {
      ...this.present(row),
      plan,
      activity: { threads, messages, reviews, rooms },
      history: history.map((h) => ({ id: h.id, action: h.action, reasonCode: h.reasonCode, note: h.note, createdAt: h.createdAt, actor: actors.get(h.actorId) ?? null })),
    };
  }

  @Post(':id/warn')
  @ApiOperation({ summary: '"Uyarı gönder": an e-mail to the person and an audit record; nothing else changes' })
  async warn(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WarnDto, @CurrentUser() admin: AuthUser) {
    const user = await this.customer(id);
    const note = dto.note.trim();
    await this.audit.record({ actorId: admin.id, action: 'user.warn', targetType: 'user', targetId: id, targetLabel: user.name, reasonCode: dto.reasonCode, note });
    void this.mail.sendAccountWarning(user.email, user.name, note);
    return { id, warned: true };
  }

  @Post(':id/suspend')
  @ApiOperation({ summary: '"Geçici askı": blocks sign-in and every request until the date (or until lifted); sessions are closed' })
  async suspend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SuspendDto, @CurrentUser() admin: AuthUser) {
    const user = await this.customer(id);
    const now = new Date();
    const until = dto.days ? new Date(now.getTime() + dto.days * 86_400_000) : null;
    const note = dto.note.trim();
    await this.prisma.$transaction(async (tx) => {
      await lockSessions(tx, id);
      // Active, or suspended with an end already passed: anything else is a suspension in force.
      const claimed = await tx.user.updateMany({
        where: {
          id,
          role: Role.END_USER,
          deletedAt: null,
          OR: [{ status: UserStatus.ACTIVE }, { status: UserStatus.SUSPENDED, suspendedUntil: { lte: now } }],
        },
        data: { status: UserStatus.SUSPENDED, suspendedUntil: until, statusReason: note, statusChangedAt: now },
      });
      if (claimed.count === 0) throw new ConflictException({ code: 'USER_TRANSITION', message: 'This account is already suspended.' });
      const sessionsClosed = await closeAllSessions(tx, id);
      await this.audit.record(
        { actorId: admin.id, action: 'user.suspend', targetType: 'user', targetId: id, targetLabel: user.name, reasonCode: dto.reasonCode, note, metadata: { until: until?.toISOString() ?? null, sessionsClosed } },
        tx,
      );
    });
    void this.mail.sendAccountSuspended(user.email, user.name, note, until);
    return { id, status: UserStatus.SUSPENDED, suspendedUntil: until };
  }

  @Post(':id/unsuspend')
  @ApiOperation({ summary: 'Lift a suspension before its end' })
  async unsuspend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LiftDto, @CurrentUser() admin: AuthUser) {
    const user = await this.customer(id);
    if (!isSuspended(user)) throw new ConflictException({ code: 'USER_TRANSITION', message: 'This account is not suspended.' });
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.user.updateMany({
        where: { id, status: UserStatus.SUSPENDED },
        data: { status: UserStatus.ACTIVE, suspendedUntil: null, statusReason: null, statusChangedAt: new Date() },
      });
      if (claimed.count === 0) throw new ConflictException({ code: 'USER_TRANSITION', message: 'This account is not suspended.' });
      await this.audit.record({ actorId: admin.id, action: 'user.unsuspend', targetType: 'user', targetId: id, targetLabel: user.name, note: dto.note.trim() }, tx);
    });
    return { id, status: UserStatus.ACTIVE };
  }

  /**
   * M9-1a: per-account feature flags (ROOM_DETECTOR serves model weights that are not licence-cleared yet), so the
   * route is in the `settings` area and also checks the member's role itself: SUPER_ADMIN only, whatever the
   * controller's `users` area allows and even if `settings` is later granted to another writing role.
   * Setting the current set again changes nothing and leaves no audit record.
   */
  @Put(':id/features')
  @AdminAreas('settings')
  @ApiOperation({ summary: 'Replace the feature flags of a customer (SUPER_ADMIN); audited with the previous set' })
  async setFeatures(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FeaturesDto, @CurrentUser() admin: AuthUser) {
    if (admin.adminRole !== AdminRole.SUPER_ADMIN) {
      throw new ForbiddenException({ code: 'ADMIN_AREA_FORBIDDEN', message: 'Your admin role does not cover this.' });
    }
    const features = [...new Set(dto.features)].sort();
    const result = await this.prisma.$transaction(async (tx) => {
      // Lock the row so the audited previous set is the one this write replaces.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR UPDATE`;
      const user = await tx.user.findFirst({ where: { id, role: Role.END_USER, deletedAt: null }, select: { name: true, features: true } });
      if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Customer not found.' });
      if ([...user.features].sort().join() === features.join()) return { id, features };
      await tx.user.update({ where: { id }, data: { features } });
      // M9-4 P3: removing ROOM_DETECTOR clears the account's stored detection summaries (raw SQL: no `updated_at` bump on rooms the user did not touch).
      if (!features.includes(UserFeature.ROOM_DETECTOR)) {
        await tx.$executeRaw`UPDATE rooms SET detection_summary = NULL WHERE user_id = ${id} AND detection_summary IS NOT NULL`;
        await purgeSurfaceData(tx, id); // review S2: the copies in the proposals and the `s-` review answers go in the same transaction
      }
      await this.audit.record(
        { actorId: admin.id, action: 'user.features', targetType: 'user', targetId: id, targetLabel: user.name, note: dto.note?.trim(), metadata: { from: user.features, to: features } },
        tx,
      );
      return { id, features };
    });
    // M9-1b3: removing ROOM_DETECTOR purges the account's object crops (best effort; the retention sweep is the backstop).
    if (!features.includes(UserFeature.ROOM_DETECTOR)) await this.objectCrops.purgeUserBestEffort(id);
    return result;
  }

  /**
   * S6 §4.9 (owner Q3): assign any END_USER plan to a customer, paid ones included (a customer can only go back to the free
   * plan on their own while payments are off). Reuses the plan switch: it never refills this month's plan credits. The audit
   * row (from, to and the display-only refund quote of the plan left) is written in the switch's transaction.
   */
  @Post(':id/plan')
  @StepUp('admin.user.plan')
  @AdminAreas('settings')
  @NotOnPhone()
  @ApiOperation({ summary: "Assign a customer's plan (any END_USER plan, SUPER_ADMIN); audited with the previous plan and the refund quote" })
  async assignPlan(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignPlanDto, @CurrentUser() admin: AuthUser) {
    // A plan grant gives paid features for free while payments are off: SUPER_ADMIN only, like setFeatures.
    assertSuperAdmin(admin);
    const user = await this.customer(id);
    return publicEntitlements(await this.entitlements.switchUserPlan(id, dto.planCode, async (tx, change) => {
      await this.audit.record(
        {
          actorId: admin.id, action: 'user.plan', targetType: 'user', targetId: id, targetLabel: user.name, note: dto.note?.trim(),
          metadata: { from: change.from.code, to: change.to.code, refundQuote: change.refundQuote ? { ...change.refundQuote } : null },
        },
        tx,
      );
    }));
  }

  /** Customers only: vendor accounts have their own decisions (A03/A04), admins are managed on A14. */
  private async customer(id: string) {
    // CV3-01b review S6: the platform line owner's account is managed by the system (it never signs in).
    if (await isPlatformAccount(this.prisma, id))
      throw new ConflictException({ code: 'PLATFORM_ACCOUNT_LOCKED', message: 'The platform line owner account is managed by the system.' });
    const user = await this.prisma.user.findFirst({ where: { id, role: Role.END_USER, deletedAt: null } });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Customer not found.' });
    return user;
  }
}
