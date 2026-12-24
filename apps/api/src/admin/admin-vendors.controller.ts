import { Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiProperty, ApiPropertyOptional, ApiTags, IntersectionType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsEnum, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';
import { type Request, type Response } from 'express';
import { AdminAreas, adminMayWrite, NotOnPhone } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CSV_BOM, csvLine } from '../common/csv-write';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { requestSurface } from '../common/surface';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { type Prisma, Role, VendorStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { AdminVendorBindOwnerService, BindOwnerDto } from './admin-vendor-bind-owner.service';
import { ACTIVE_WINDOW_DAYS, AdminVendorInsightsService } from './admin-vendor-insights.service';
import { isPanelDemoVendorSlug } from '../common/demo-vendors';
import { isPlatformVendor, PLATFORM_VENDOR_LOCKED } from '../config-lines/platform-owner';
import { MfaService } from '../auth/mfa/mfa.service';
import { StepUp } from '../auth/step-up/step-up.guard';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { AssignPlanDto, assertSuperAdmin } from './admin-users.controller';

class BindOwnerResponse {
  @ApiProperty({ type: String }) vendorId!: string;
  @ApiProperty({ type: String, description: 'The normalised owner e-mail now on the account.' }) email!: string;
  @ApiProperty({ type: Boolean, description: 'Always false: unverified until the owner sets a password from the reset mail.' })
  emailVerified!: boolean;
  @ApiProperty({ type: Boolean, description: 'True when an earlier, never completed binding was replaced.' }) rebind!: boolean;
}

class DecisionDto {
  @ApiPropertyOptional({ maxLength: 500, description: 'Shown to the applicant.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class RejectDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the applicant.' })
  @IsString()
  @Length(3, 500)
  reason!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

const csvList = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.split(',').map((v) => v.trim()).filter(Boolean) : value;

class VendorFilterQuery {
  @ApiPropertyOptional({ enum: VendorStatus, isArray: true, description: 'One status or a comma-separated list' })
  @IsOptional()
  @Transform(csvList)
  @IsEnum(VendorStatus, { each: true })
  status?: VendorStatus[];

  @ApiPropertyOptional({ maxLength: 100, description: 'Store name, contact name, e-mail or tax number' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: 'Only accounts decided on or after this date (A04 "Son 90 gün")' })
  @IsOptional()
  @IsDateString()
  decidedSince?: string;

  @ApiPropertyOptional({ enum: ['active', 'idle'], description: `Activity in the last ${ACTIVE_WINDOW_DAYS} days (A03)` })
  @IsOptional()
  @IsIn(['active', 'idle'])
  activity?: 'active' | 'idle';
}

/** The filters (shared with the CSV export) plus the page; IntersectionType keeps both sets of validators. */
class ListVendorsQuery extends IntersectionType(PageQueryDto, VendorFilterQuery) {
  @ApiPropertyOptional({ enum: ['newest', 'oldest', 'decided'], default: 'newest' })
  @IsOptional()
  @IsIn(['newest', 'oldest', 'decided'])
  sort?: 'newest' | 'oldest' | 'decided';
}

class NextQuery {
  @ApiPropertyOptional({ description: 'The application currently open; the next one is the oldest after it' })
  @IsOptional()
  @IsUUID()
  after?: string;
}

type VendorAction = 'approve' | 'reject' | 'suspend' | 'reinstate' | 'reopen';

/** The only moves these endpoints make; anything else answers 409 VENDOR_TRANSITION. */
const TRANSITIONS: Record<VendorAction, { from: VendorStatus; to: VendorStatus }> = {
  approve: { from: VendorStatus.PENDING, to: VendorStatus.APPROVED },
  reject: { from: VendorStatus.PENDING, to: VendorStatus.REJECTED },
  suspend: { from: VendorStatus.APPROVED, to: VendorStatus.SUSPENDED },
  // A04 "Yeniden aç": a suspension is lifted, or a rejected application goes back to the queue.
  reinstate: { from: VendorStatus.SUSPENDED, to: VendorStatus.APPROVED },
  reopen: { from: VendorStatus.REJECTED, to: VendorStatus.PENDING },
};

const CSV_BATCH = 500;

/** FR-ADM-01 — vendor applications and accounts (A01–A05). The record-level review lives in AdminVendorReviewController. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('vendors')
@Controller('admin/vendors')
export class AdminVendorsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly insights: AdminVendorInsightsService,
    private readonly bindOwnerService: AdminVendorBindOwnerService,
    private readonly entitlements: EntitlementsService,
    private readonly mfa: MfaService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Vendor applications/accounts: filter, search and page in SQL' })
  async list(@Query() query: ListVendorsQuery) {
    const where = this.where(query);
    const orderBy: Prisma.VendorProfileOrderByWithRelationInput[] =
      query.sort === 'decided'
        ? [{ decidedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }]
        : [{ createdAt: query.sort === 'oldest' ? 'asc' : 'desc' }, { id: 'asc' }];
    const [rows, total] = await Promise.all([
      this.prisma.vendorProfile.findMany({
        where,
        orderBy,
        ...pageArgs(query),
        include: {
          user: { select: { email: true, name: true, emailVerified: true } },
          locations: { select: { id: true, name: true, city: true, district: true } },
          plan: { select: { code: true, name: true, listingQuota: true } },
          _count: { select: { products: true, documents: true } },
          platform: { select: { purpose: true } },
        },
      }),
      this.prisma.vendorProfile.count({ where }),
    ]);
    const last = await this.insights.lastActivity(rows);
    return paged(
      rows.map(({ platform, ...v }) => ({ ...v, isPlatform: platform !== null, averageRating: Number(v.averageRating), lastActivityAt: last.get(v.id) ?? v.updatedAt })),
      total,
      query,
    );
  }

  @Get('counts')
  @ApiOperation({ summary: 'How many vendors are in each status (A01 summary cards)' })
  async counts(): Promise<Record<VendorStatus, number>> {
    const groups = await this.prisma.vendorProfile.groupBy({ by: ['status'], _count: { _all: true } });
    const out = { PENDING: 0, APPROVED: 0, REJECTED: 0, SUSPENDED: 0 } as Record<VendorStatus, number>;
    for (const g of groups) out[g.status] = g._count._all;
    return out;
  }

  @Get('export.csv')
  @NotOnPhone()
  @ApiOperation({ summary: 'Every vendor matching the filters as CSV (A01 "Dışa Aktar"; streamed, never truncated)' })
  @ApiProduces('text/csv')
  async export(@Query() query: VendorFilterQuery, @Res() res: Response): Promise<void> {
    const where = this.where(query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="renoda-vendorlar-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.write(CSV_BOM + csvLine(['company', 'status', 'contact_name', 'contact_email', 'tax_id', 'city', 'plan', 'products', 'applied_at', 'decided_at', 'decision_reason']));
    let cursor: string | undefined;
    for (;;) {
      const rows = await this.prisma.vendorProfile.findMany({
        where,
        orderBy: { id: 'asc' },
        take: CSV_BATCH,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: {
          user: { select: { email: true, name: true } },
          locations: { select: { city: true }, take: 1, orderBy: { createdAt: 'asc' } },
          plan: { select: { name: true } },
          _count: { select: { products: true } },
        },
      });
      for (const v of rows) {
        res.write(
          csvLine([v.companyName, v.status, v.user.name, v.user.email, v.taxId, v.locations[0]?.city, v.plan.name, v._count.products, v.createdAt.toISOString(), v.decidedAt?.toISOString(), v.decisionReason]),
        );
      }
      if (rows.length < CSV_BATCH) break;
      cursor = rows[rows.length - 1]!.id;
    }
    res.end();
  }

  @Get('next')
  @ApiOperation({ summary: 'The next pending application to review, oldest first (A27 "Sonraki başvuru")' })
  async next(@Query() query: NextQuery): Promise<{ id: string | null }> {
    const current = query.after
      ? await this.prisma.vendorProfile.findUnique({ where: { id: query.after }, select: { id: true, createdAt: true } })
      : null;
    const next = await this.prisma.vendorProfile.findFirst({
      where: {
        status: VendorStatus.PENDING,
        ...(current
          ? { OR: [{ createdAt: { gt: current.createdAt } }, { createdAt: current.createdAt, id: { gt: current.id } }] }
          : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    return { id: next?.id ?? null };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Application detail (A02/A27): declared details, locations, documents, checklist, notes' })
  async detail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin?: AuthUser, @Req() req?: Request) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { id },
      include: {
        user: { select: { email: true, name: true, emailVerified: true, createdAt: true } },
        locations: { orderBy: { createdAt: 'asc' } },
        plan: true,
        decidedBy: { select: { id: true, name: true } },
        // Metadata only: a document is opened through a short-lived link (and the opening is logged).
        documents: { orderBy: { createdAt: 'asc' }, select: { id: true, kind: true, name: true, size: true, contentType: true, createdAt: true } },
        appeals: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true, submittedAt: true } },
        _count: { select: { products: true } },
        platform: { select: { purpose: true } },
      },
    });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    const notes = await this.prisma.adminNote.findMany({
      where: { targetType: 'vendor', targetId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const authors = await this.prisma.user.findMany({ where: { id: { in: [...new Set(notes.map((n) => n.authorId))] } }, select: { id: true, name: true } });
    const authorName = new Map(authors.map((a) => [a.id, a.name]));
    const { appeals, platform, ...rest } = vendor;
    return {
      ...rest,
      isPlatform: platform !== null,
      planAssignmentAllowed: platform === null && !isPanelDemoVendorSlug(vendor.slug),
      averageRating: Number(vendor.averageRating),
      plan: { ...vendor.plan, price: Number(vendor.plan.price) },
      latestAppeal: appeals[0] ?? null,
      // Names and addresses only where the reset itself is allowed (KVKK minimum).
      twoStepAccounts: platform === null && req && requestSurface(req) !== 'app' && adminMayWrite(admin?.adminRole, ['vendors']) ? await this.twoStepAccounts(id) : null,
      notes: notes.map((n) => ({ id: n.id, body: n.body, createdAt: n.createdAt, author: { id: n.authorId, name: authorName.get(n.authorId) ?? null } })),
    };
  }

  /** GENEL-17: the people of the store whose sign-in code an admin can reset; `null` while vendors cannot have one (MFA_VENDOR=off) and for an admin who may not reset. */
  private async twoStepAccounts(vendorId: string) {
    if (this.mfa.modeFor(Role.VENDOR_USER) === 'off') return null;
    const members = await this.prisma.vendorMember.findMany({
      where: { vendorId, user: { role: Role.VENDOR_USER, deletedAt: null, mfa: { enabledAt: { not: null } } } },
      orderBy: { createdAt: 'asc' },
      select: { role: true, user: { select: { id: true, name: true, email: true } } },
    });
    return members.map(({ role, user }) => ({ userId: user.id, name: user.name, email: user.email, role }));
  }

  @Post(':id/approve')
  @ApiOperation({ summary: 'Approve a pending application (PENDING → APPROVED); the applicant is notified' })
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecisionDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'approve', admin, dto.reason, dto.reasonCode);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject a pending application with a reason (PENDING → REJECTED); the applicant is notified' })
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'reject', admin, dto.reason, dto.reasonCode);
  }

  @Post(':id/suspend')
  @ApiOperation({ summary: 'Suspend an approved vendor (APPROVED → SUSPENDED): listings hidden, portal read-only' })
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'suspend', admin, dto.reason, dto.reasonCode);
  }

  @Post(':id/reinstate')
  @ApiOperation({ summary: 'Lift a suspension (SUSPENDED → APPROVED) with a reason; the vendor is notified' })
  reinstate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'reinstate', admin, dto.reason, dto.reasonCode);
  }

  @Post(':id/reopen')
  @ApiOperation({ summary: 'Send a rejected application back to review (REJECTED → PENDING) with a reason' })
  reopen(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() admin: AuthUser) {
    return this.decide(id, 'reopen', admin, dto.reason, dto.reasonCode);
  }

  /**
   * CV2-16b1a §8: hand an importer-bound vendor (still owned by the importer's placeholder user) to a real mailbox; the
   * owner sets a password from the reset mail sent after the commit. Superadmin only: the `admins` area with a write
   * method is held by SUPER_ADMIN alone (ANALYST is read-only).
   */
  @Post(':id/bind-owner')
  @StepUp('admin.vendor.bind_owner')
  @HttpCode(200)
  @AdminAreas('admins')
  @ApiOperation({ summary: 'Bind an importer-bound vendor to its real owner mailbox (superadmin); a password reset mail follows' })
  @ApiOkResponse({ type: BindOwnerResponse })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'VENDOR_NOT_IMPORTED, VENDOR_ALREADY_BOUND or EMAIL_TAKEN' })
  bindOwner(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BindOwnerDto, @CurrentUser() admin: AuthUser) {
    return this.bindOwnerService.bindOwner(id, dto.email, admin.id);
  }

  /**
   * S6 §4.9 (owner Q3): assign any VENDOR plan to a store, paid ones included and also to an applicant (the store's own
   * `POST /vendor/me/plan` cannot pick a paid plan while payments are off). Audited in the switch's transaction.
   */
  @Post(':id/plan')
  @StepUp('admin.vendor.plan')
  @AdminAreas('settings')
  @NotOnPhone()
  @ApiOperation({ summary: "Assign a store's plan (any VENDOR plan, SUPER_ADMIN); audited with the previous plan" })
  async assignPlan(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignPlanDto, @CurrentUser() admin: AuthUser) {
    assertSuperAdmin(admin);
    const vendor = await this.prisma.vendorProfile.findUnique({ where: { id }, select: { companyName: true } });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    // CV3-01b §3.3: the platform line owner is managed by the system.
    if (await isPlatformVendor(this.prisma, id)) throw new ConflictException(PLATFORM_VENDOR_LOCKED);
    return this.entitlements.switchVendorPlan(id, dto.planCode, {
      by: 'admin',
      inTx: async (tx, change) => {
        await this.audit.record(
          { actorId: admin.id, action: 'vendor.plan', targetType: 'vendor', targetId: id, targetLabel: vendor.companyName, note: dto.note?.trim(), metadata: { from: change.from.code, to: change.to.code } },
          tx,
        );
      },
    });
  }

  private where(query: VendorFilterQuery): Prisma.VendorProfileWhereInput {
    const q = query.q?.trim();
    const since = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86_400_000);
    const and: Prisma.VendorProfileWhereInput[] = [];
    if (query.status?.length) and.push({ status: { in: query.status } });
    if (query.decidedSince) and.push({ decidedAt: { gte: new Date(query.decidedSince) } });
    if (query.activity === 'active') and.push(this.insights.activeWhere(since));
    if (query.activity === 'idle') and.push({ NOT: this.insights.activeWhere(since) });
    if (q) {
      and.push({
        OR: [
          { companyName: { contains: q, mode: 'insensitive' } },
          { taxId: { contains: q } },
          { user: { email: { contains: q, mode: 'insensitive' } } },
          { user: { name: { contains: q, mode: 'insensitive' } } },
        ],
      });
    }
    return and.length ? { AND: and } : {};
  }

  private async decide(id: string, action: VendorAction, admin: AuthUser, reason?: string, reasonCode?: ReasonCode) {
    const { from, to } = TRANSITIONS[action];
    const note = reason?.trim() || null;
    const decidedAt = new Date();
    // CV3-01b §3.3: the platform line owner stays SUSPENDED (a DB trigger enforces it too); its status never moves here.
    if (await isPlatformVendor(this.prisma, id)) throw new ConflictException(PLATFORM_VENDOR_LOCKED);
    const vendor = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.vendorProfile.updateMany({
        where: { id, status: from },
        // A reopened application waits again; the old rejection text must not read as the current decision.
        data: { status: to, decisionReason: action === 'reopen' ? null : note, decidedAt, decidedById: admin.id },
      });
      if (claimed.count === 0) {
        const exists = (await tx.vendorProfile.count({ where: { id } })) > 0;
        throw claimLost(exists, { code: 'VENDOR_TRANSITION', message: `Only a ${from} vendor can be ${to.toLowerCase()}.` }, 'Vendor not found.');
      }
      const row = await tx.vendorProfile.findUniqueOrThrow({
        where: { id },
        select: { id: true, companyName: true, status: true, decidedAt: true, user: { select: { email: true } } },
      });
      await this.audit.record(
        { actorId: admin.id, action: `vendor.${action}`, targetType: 'vendor', targetId: id, targetLabel: row.companyName, reasonCode, note, metadata: { from, to } },
        tx,
      );
      return row;
    });

    if (action === 'suspend') void this.mail.sendVendorSuspended(vendor.user.email, vendor.companyName, note ?? undefined);
    else if (action === 'reopen') void this.mail.sendVendorReopened(vendor.user.email, vendor.companyName);
    // A lifted suspension is not a first approval ("Tebrikler, onaylandı" was sent here before).
    else if (action === 'reinstate') void this.mail.sendVendorReinstated(vendor.user.email, vendor.companyName);
    else void this.mail.sendVendorDecision(vendor.user.email, vendor.companyName, action !== 'reject', action === 'reject' ? (note ?? undefined) : undefined);
    return { id: vendor.id, status: vendor.status, decidedAt: vendor.decidedAt };
  }
}
