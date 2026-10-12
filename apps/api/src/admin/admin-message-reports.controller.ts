import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, Length } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { MessageReportReason, MessageReportStatus, type Prisma, ReportSide, Role } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAreas } from './admin-access';

const DECISIONS = { NO_VIOLATION: MessageReportStatus.NO_VIOLATION, WARN: MessageReportStatus.WARNED, RESTRICT: MessageReportStatus.RESTRICTED } as const;
type Decision = keyof typeof DECISIONS;

class ListMessageReportsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: MessageReportStatus, description: 'Default OPEN' })
  @IsOptional()
  @IsEnum(MessageReportStatus)
  status?: MessageReportStatus;
}

class DecideDto {
  @ApiProperty({ enum: Object.keys(DECISIONS) })
  @IsIn(Object.keys(DECISIONS))
  decision!: Decision;

  @ApiPropertyOptional({ enum: REASON_CODES, description: 'Required for WARN and RESTRICT' })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Gerekçe; sent to the warned party.' })
  @IsString()
  @Length(3, 500)
  note!: string;
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;

/** "Telefon verisi gizli": contact details in message text are replaced before an admin sees them. */
export function maskContacts(text: string): { text: string; masked: boolean } {
  let masked = false;
  const out = text
    .replace(EMAIL, () => {
      masked = true;
      return '[e-posta gizli]';
    })
    .replace(PHONE, (m) => {
      if (m.replace(/\D/g, '').length < 10) return m;
      masked = true;
      return '[telefon gizli]';
    });
  return { text: out, masked };
}

const HIGH_REASONS: MessageReportReason[] = [MessageReportReason.ABUSIVE, MessageReportReason.PERSONAL_DATA];

/**
 * A28 Inquiry ve Mesaj Raporları [FR-MSG-06]: reports from either side of an inquiry thread. Opening a report
 * shows the conversation with contact details masked and writes an audit record every time (who read which
 * conversation, when). Decisions: no violation, a warning e-mail to the reported side, or restricting the thread
 * (nobody can write; both still read). Every decision is claimed atomically and audited.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('moderation')
@Controller('admin/message-reports')
export class AdminMessageReportsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Reports, oldest first (default OPEN); no message content in the list' })
  async list(@Query() query: ListMessageReportsQuery) {
    const where: Prisma.MessageReportWhereInput = { status: query.status ?? MessageReportStatus.OPEN };
    const [rows, total] = await Promise.all([
      this.prisma.messageReport.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...pageArgs(query),
        include: {
          thread: {
            select: {
              number: true,
              restrictedAt: true,
              vendor: { select: { companyName: true } },
              user: { select: { name: true } },
              _count: { select: { messages: { where: { attachedDesignId: { not: null } } } } },
            },
          },
        },
      }),
      this.prisma.messageReport.count({ where }),
    ]);
    return paged(
      rows.map((r) => ({
        id: r.id,
        number: r.number,
        reason: r.reason,
        reporterSide: r.reporterSide,
        status: r.status,
        createdAt: r.createdAt,
        thread: { number: r.thread.number, vendor: r.thread.vendor.companyName, user: r.thread.user.name, restricted: r.thread.restrictedAt !== null, hasDesign: r.thread._count.messages > 0 },
      })),
      total,
      query,
    );
  }

  // Static path before ':id': Express matches routes in order, so "counts" would otherwise be parsed as an id.
  @Get('counts/open')
  @ApiOperation({ summary: 'Open reports (badge)' })
  async open() {
    return { open: await this.prisma.messageReport.count({ where: { status: MessageReportStatus.OPEN } }) };
  }

  @Get(':id')
  @ApiOperation({ summary: 'The report with its conversation (contacts masked); every opening is written to the audit log' })
  async detail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    const report = await this.prisma.messageReport.findUnique({
      where: { id },
      include: {
        thread: {
          include: {
            vendor: { select: { id: true, companyName: true } },
            user: { select: { id: true, name: true } },
            product: { select: { id: true, name: true } },
            messages: { orderBy: { sentAt: 'asc' }, include: { attachedDesign: { select: { name: true } } } },
          },
        },
      },
    });
    if (!report) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Report not found.' });
    const { thread } = report;
    await this.audit.record({
      actorId: admin.id,
      action: 'message_report.view',
      targetType: 'message_report',
      targetId: id,
      targetLabel: `#MSG-${report.number}`,
      metadata: { threadId: thread.id, threadNumber: thread.number },
    });
    const reported = report.reporterSide === ReportSide.USER ? { side: ReportSide.VENDOR, name: thread.vendor.companyName } : { side: ReportSide.USER, name: thread.user.name };
    const priorViolations = await this.prisma.messageReport.count({
      where: {
        id: { not: id },
        status: { in: [MessageReportStatus.WARNED, MessageReportStatus.RESTRICTED] },
        ...(report.reporterSide === ReportSide.USER
          ? { reporterSide: ReportSide.USER, thread: { vendorId: thread.vendorId } }
          : { reporterSide: ReportSide.VENDOR, thread: { userId: thread.userId } }),
      },
    });
    const risk = priorViolations >= 2 || HIGH_REASONS.includes(report.reason) ? 'HIGH' : priorViolations >= 1 || report.reason === MessageReportReason.SPAM ? 'MEDIUM' : 'LOW';
    let anyMasked = false;
    const messages = thread.messages.map((m) => {
      const { text, masked } = maskContacts(m.body);
      anyMasked ||= masked;
      const summary = m.attachedSummary as { lines?: unknown[]; total?: number; currency?: string } | null;
      return {
        id: m.id,
        side: m.senderId === thread.userId ? ReportSide.USER : ReportSide.VENDOR,
        body: text,
        sentAt: m.sentAt,
        reported: m.id === report.messageId,
        design: m.attachedDesign ? { name: m.attachedDesign.name, lines: summary?.lines?.length ?? 0, total: summary?.total ?? null, currency: summary?.currency ?? 'TRY' } : null,
      };
    });
    return {
      id: report.id,
      number: report.number,
      reason: report.reason,
      note: maskContacts(report.note).text,
      reporterSide: report.reporterSide,
      status: report.status,
      createdAt: report.createdAt,
      decidedAt: report.decidedAt,
      risk,
      priorViolations,
      reported,
      contactsMasked: anyMasked,
      thread: { id: thread.id, number: thread.number, vendor: thread.vendor, user: thread.user, product: thread.product, restrictedAt: thread.restrictedAt, status: thread.status },
      messages,
    };
  }

  @Post(':id/decide')
  @ApiOperation({ summary: 'İhlal yok / Uyarı (e-mail to the reported side) / Thread\'i kısıtla' })
  async decide(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideDto, @CurrentUser() admin: AuthUser) {
    if (dto.decision !== 'NO_VIOLATION' && !dto.reasonCode) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Pick a reason.' });
    const note = dto.note.trim();
    const now = new Date();
    const status = DECISIONS[dto.decision];
    const result = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.messageReport.updateMany({ where: { id, status: MessageReportStatus.OPEN }, data: { status, decidedAt: now, decidedById: admin.id } });
      if (claimed.count === 0) {
        throw claimLost((await tx.messageReport.count({ where: { id } })) > 0, { code: 'REPORT_DECIDED', message: 'This report was already decided.' }, 'Report not found.');
      }
      const report = await tx.messageReport.findUniqueOrThrow({
        where: { id },
        include: { thread: { include: { user: { select: { email: true, name: true } }, vendor: { select: { companyName: true, user: { select: { email: true } } } } } } },
      });
      if (dto.decision === 'RESTRICT') {
        await tx.inquiryThread.updateMany({ where: { id: report.threadId, restrictedAt: null }, data: { restrictedAt: now } });
      }
      await this.audit.record(
        {
          actorId: admin.id,
          action: `message_report.${dto.decision.toLowerCase()}`,
          targetType: 'message_report',
          targetId: id,
          targetLabel: `#MSG-${report.number}`,
          reasonCode: dto.reasonCode,
          note,
          metadata: { threadId: report.threadId, reporterSide: report.reporterSide },
        },
        tx,
      );
      return report;
    });
    if (dto.decision === 'WARN') {
      const t = result.thread;
      if (result.reporterSide === ReportSide.USER) void this.mail.sendMessageWarning(t.vendor.user.email, t.vendor.companyName, t.number, note);
      else void this.mail.sendMessageWarning(t.user.email, t.user.name, t.number, note);
    }
    return { id, status, decidedAt: now };
  }
}
