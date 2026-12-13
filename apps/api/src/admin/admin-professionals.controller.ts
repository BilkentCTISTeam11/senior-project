import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags, IntersectionType } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { AdminAreas, READ_ONLY_ROLES } from './admin-access';
import { maskEmail } from './admin-users.controller';
import { AuditService } from '../audit/audit.service';
import { type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { Prisma, ProfessionalStatus, Role } from '../generated/prisma/client';
import { trFoldContains, trFoldSql } from '../common/tr-fold';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { ApproveProfessionalDto, DecideProfessionalDto, RejectProfessionalDto } from '../professional/professional.dto';
import { type ProfessionalAction, PROFESSIONAL_TRANSITIONS, ProfessionalService } from '../professional/professional.service';

class ProfessionalFilterQuery {
  @ApiPropertyOptional({ enum: ProfessionalStatus, description: 'Default: PENDING (the review queue)' })
  @IsOptional()
  @IsEnum(ProfessionalStatus)
  status?: ProfessionalStatus;

  @ApiPropertyOptional({ maxLength: 100, description: 'Name, e-mail or office name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

class ListProfessionalsQuery extends IntersectionType(PageQueryDto, ProfessionalFilterQuery) {}

/**
 * PRO-V1-1: the review queue of verified-professional applications. Area `users` (SUPER_ADMIN, MODERATOR; ANALYST reads).
 * Every decision is audited in its own transaction; the proof documents are deleted at the decision (KVKK minimum).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('users')
@Controller('admin/professionals')
export class AdminProfessionalsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly professional: ProfessionalService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Professional applications by status (oldest first for the PENDING queue), searched and paged' })
  async list(@Query() query: ListProfessionalsQuery) {
    const status = query.status ?? ProfessionalStatus.PENDING;
    const q = query.q?.trim();
    // Turkish-aware search (C.UTF-8 collation: ILIKE misses "ÇINAR" for "Çınar"): the matching ids come from one folded query.
    const matching = q ? await this.searchIds(q) : null;
    const where: Prisma.ProfessionalProfileWhereInput = {
      status,
      user: { role: Role.END_USER, deletedAt: null },
      ...(matching ? { userId: { in: matching } } : {}),
    };
    const { take, skip } = pageArgs(query);
    const [rows, total] = await Promise.all([
      this.prisma.professionalProfile.findMany({
        where,
        orderBy: status === ProfessionalStatus.PENDING ? [{ submittedAt: 'asc' }, { userId: 'asc' }] : [{ decidedAt: 'desc' }, { userId: 'asc' }],
        take,
        skip,
        include: { user: { select: { name: true, email: true, emailVerified: true } }, _count: { select: { documents: true } } },
      }),
      this.prisma.professionalProfile.count({ where }),
    ]);
    return paged(
      rows.map((r) => ({
        userId: r.userId,
        name: r.user.name,
        email: maskEmail(r.user.email),
        // Smoke B3: an unverified e-mail cannot be approved; the queue says so up front.
        emailVerified: r.user.emailVerified,
        title: r.title,
        officeName: r.officeName,
        city: r.city,
        status: r.status,
        submittedAt: r.submittedAt,
        decidedAt: r.decidedAt,
        documentCount: r._count.documents,
      })),
      total,
      query,
    );
  }

  @Get('counts')
  @ApiOperation({ summary: 'Applications per status (the queue badge)' })
  async counts() {
    const rows = await this.prisma.professionalProfile.groupBy({
      by: ['status'],
      where: { user: { role: Role.END_USER, deletedAt: null } },
      _count: { _all: true },
    });
    const out = Object.fromEntries(Object.values(ProfessionalStatus).map((s) => [s, 0])) as Record<ProfessionalStatus, number>;
    for (const r of rows) out[r.status] = r._count._all;
    return out;
  }

  @Get(':userId')
  @ApiOperation({ summary: 'One application: what the applicant entered, documents (no URLs) and the decision history' })
  async detail(@Param('userId', ParseUUIDPipe) userId: string) {
    const row = await this.prisma.professionalProfile.findFirst({
      where: { userId, user: { role: Role.END_USER, deletedAt: null } },
      include: {
        user: { select: { name: true, email: true, emailVerified: true, createdAt: true } },
        documents: { orderBy: { createdAt: 'asc' }, select: { id: true, name: true, size: true, contentType: true, createdAt: true } },
        decidedBy: { select: { name: true } },
      },
    });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Professional profile not found.' });
    const history = await this.prisma.adminAuditLog.findMany({
      where: { targetType: 'user', targetId: userId, action: { startsWith: 'professional.' } },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    const actors = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(history.map((h) => h.actorId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
    );
    return {
      userId: row.userId,
      name: row.user.name,
      email: maskEmail(row.user.email),
      emailVerified: row.user.emailVerified,
      accountCreatedAt: row.user.createdAt,
      title: row.title,
      officeName: row.officeName,
      city: row.city,
      registrationNo: row.registrationNo,
      websiteUrl: row.websiteUrl,
      status: row.status,
      submittedAt: row.submittedAt,
      // Sent back with approve / reject: a decision on data the applicant changed meanwhile answers 409 PROFESSIONAL_CHANGED.
      updatedAt: row.updatedAt,
      decidedAt: row.decidedAt,
      decisionReason: row.decisionReason,
      decidedBy: row.decidedBy?.name ?? null,
      documents: row.documents,
      history: history.map((h) => ({ id: h.id, action: h.action, reasonCode: h.reasonCode, note: h.note, createdAt: h.createdAt, actor: actors.get(h.actorId) ?? null })),
    };
  }

  @Get(':userId/documents/:documentId/link')
  @ApiOperation({ summary: 'A 5-minute link to a proof document (roles that decide only); every opening is written to the audit log' })
  async documentLink(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @CurrentUser() admin: AuthUser,
  ) {
    // KVKK minimum: diplomas and chamber cards are for the people who decide, not for read-only roles (ANALYST).
    if (admin.adminRole && READ_ONLY_ROLES.includes(admin.adminRole)) {
      throw new ForbiddenException({ code: 'ADMIN_AREA_FORBIDDEN', message: 'Your admin role does not cover this.' });
    }
    const doc = await this.prisma.professionalDocument.findFirst({
      where: { id: documentId, userId },
      include: { profile: { select: { user: { select: { name: true } } } } },
    });
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
    // Presign first: an opening that cannot happen (private storage off) leaves no audit row.
    const url = await this.professional.presign(doc.key);
    await this.audit.record({
      actorId: admin.id,
      action: 'professional.document_view',
      targetType: 'user',
      targetId: userId,
      targetLabel: doc.profile.user.name,
      metadata: { documentId },
    });
    return { url, name: doc.name, contentType: doc.contentType };
  }

  @Post(':userId/approve')
  @ApiOperation({ summary: 'Verify (PENDING → APPROVED): the badge appears; proof documents are deleted' })
  approve(@Param('userId', ParseUUIDPipe) userId: string, @Body() dto: ApproveProfessionalDto, @CurrentUser() admin: AuthUser) {
    return this.decide(userId, 'approve', admin, null, dto.note ?? null, undefined, new Date(dto.updatedAt));
  }

  @Post(':userId/reject')
  @ApiOperation({ summary: 'Reject (PENDING → REJECTED) with a reason shown to the applicant; documents and registration number are deleted' })
  reject(@Param('userId', ParseUUIDPipe) userId: string, @Body() dto: RejectProfessionalDto, @CurrentUser() admin: AuthUser) {
    return this.decide(userId, 'reject', admin, dto.reason, dto.reason, dto.reasonCode, new Date(dto.updatedAt));
  }

  @Post(':userId/revoke')
  @ApiOperation({ summary: 'Revoke a verification (APPROVED → REVOKED) with a reason shown to the user; the badge disappears' })
  revoke(@Param('userId', ParseUUIDPipe) userId: string, @Body() dto: DecideProfessionalDto, @CurrentUser() admin: AuthUser) {
    return this.decide(userId, 'revoke', admin, dto.reason, dto.reason, dto.reasonCode);
  }

  /** Profiles whose applicant name, e-mail or office name contains `q`, folded for Turkish (trFold). */
  private async searchIds(q: string): Promise<string[]> {
    const like = trFoldContains(q);
    const rows = await this.prisma.$queryRaw<{ user_id: string }[]>`
      SELECT p.user_id FROM professional_profiles p JOIN users u ON u.id = p.user_id
       WHERE ${trFoldSql(Prisma.sql`u.name`)} LIKE ${like} ESCAPE '\\'
          OR ${trFoldSql(Prisma.sql`u.email`)} LIKE ${like} ESCAPE '\\'
          OR ${trFoldSql(Prisma.sql`coalesce(p.office_name, '')`)} LIKE ${like} ESCAPE '\\'`;
    return rows.map((r) => r.user_id);
  }

  /** `reason` is stored on the profile and shown to the user; `note` goes to the audit log (an approval note stays internal). */
  private async decide(
    userId: string,
    action: ProfessionalAction,
    admin: AuthUser,
    reason: string | null,
    note: string | null,
    reasonCode?: ReasonCode,
    expectedUpdatedAt?: Date,
  ) {
    const { from, to } = PROFESSIONAL_TRANSITIONS[action];
    const row = await this.professional.decide(userId, action, admin.id, reason, (tx, label) =>
      this.audit.record(
        { actorId: admin.id, action: `professional.${action}`, targetType: 'user', targetId: userId, targetLabel: label, reasonCode, note, metadata: { from, to } },
        tx,
      ),
      expectedUpdatedAt,
    );
    void this.mail.sendProfessionalDecision(row.user.email, row.user.name, action, reason ?? undefined);
    return { userId: row.userId, status: row.status, decidedAt: row.decidedAt };
  }
}
