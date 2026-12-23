import { Body, Controller, Get, NotFoundException, Param, ParseIntPipe, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { AdminAreas, assertDecidingRole } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { AppealStatus, type Prisma, Role, VendorStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorFilesService } from '../storage/vendor-files.service';
import { type AppealDocument } from '../vendor/vendor-appeals.controller';

class AppealDecisionDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the vendor.' })
  @IsString()
  @Length(3, 500)
  note!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class ListAppealsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: AppealStatus, description: 'Default: waiting for a decision (SUBMITTED + IN_REVIEW)' })
  @IsOptional()
  @IsEnum(AppealStatus)
  status?: AppealStatus;

  @ApiPropertyOptional({ description: "Only this vendor's appeals" })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

const OPEN: AppealStatus[] = [AppealStatus.SUBMITTED, AppealStatus.IN_REVIEW];

/**
 * Documents are private: names and types only, a short-lived link is issued per request. The stored entries hold the key and, before
 * GENEL-04, a public address, so every answer goes through here.
 */
const withoutKeys = <T extends { documents: unknown }>(row: T) => ({
  ...row,
  documents: (row.documents as AppealDocument[]).map(({ name, contentType, size }) => ({ name, contentType, size })),
});

/**
 * V30: the team's queue of account-decision appeals. Accepting an appeal reinstates the vendor (APPROVED);
 * rejecting keeps the decision. Every move claims the appeal atomically, so two admins cannot both decide.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('vendors', 'moderation')
@Controller('admin/vendor-appeals')
export class AdminVendorAppealsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: VendorFilesService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Appeals, oldest first (default: waiting for a decision)' })
  async list(@Query() query: ListAppealsQuery) {
    const where: Prisma.VendorAppealWhereInput = {
      status: query.status ?? { in: OPEN },
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.vendorAppeal.findMany({
        where,
        orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
        ...pageArgs(query),
        include: { vendor: { select: { id: true, companyName: true, status: true, decisionReason: true, decidedAt: true } } },
      }),
      this.prisma.vendorAppeal.count({ where }),
    ]);
    return paged(rows.map(withoutKeys), total, query);
  }

  @Get(':id/documents/:index')
  @ApiOperation({ summary: 'A short-lived link to one of the appeal documents' })
  async documentLink(@Param('id', ParseUUIDPipe) id: string, @Param('index', ParseIntPipe) index: number, @CurrentUser() admin: AuthUser) {
    assertDecidingRole(admin.adminRole);
    const appeal = await this.prisma.vendorAppeal.findUnique({ where: { id }, include: { vendor: { select: { companyName: true } } } });
    if (!appeal) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Appeal not found.' });
    const doc = (appeal.documents as unknown as AppealDocument[])[index];
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
    // The link first: an opening that cannot happen leaves no record. The number is the one the queue shows (from 1).
    const url = await this.files.link(doc.key);
    await this.audit.record({
      actorId: admin.id,
      action: 'appeal.document_view',
      targetType: 'vendor_appeal',
      targetId: id,
      targetLabel: appeal.vendor.companyName,
      metadata: { vendorId: appeal.vendorId, document: index + 1 },
    });
    return { url, name: doc.name };
  }

  @Post(':id/review')
  @ApiOperation({ summary: 'Pick an appeal up: SUBMITTED → IN_REVIEW' })
  review(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const appeal = await this.claim(tx, id, [AppealStatus.SUBMITTED], AppealStatus.IN_REVIEW, {});
      await this.audit.record({ actorId: admin.id, action: 'appeal.review', targetType: 'vendor_appeal', targetId: id, targetLabel: appeal.vendor.companyName }, tx);
      return appeal;
    });
  }

  @Post(':id/accept')
  @ApiOperation({ summary: 'Accept the appeal: the vendor account is approved again' })
  accept(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AppealDecisionDto, @CurrentUser() admin: AuthUser) {
    const note = dto.note.trim();
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const appeal = await this.claim(tx, id, OPEN, AppealStatus.ACCEPTED, { decisionNote: note, decidedAt: now, decidedById: admin.id });
      // The account must still be the one the appeal was about; a vendor approved meanwhile rolls everything back.
      const reinstated = await tx.vendorProfile.updateMany({
        // CV3-01b §3.3: never the platform line owner (it cannot file an appeal; defence in depth with the DB trigger).
        where: { id: appeal.vendorId, status: { in: [VendorStatus.REJECTED, VendorStatus.SUSPENDED] }, platform: { is: null } },
        data: { status: VendorStatus.APPROVED, decisionReason: note, decidedAt: now, decidedById: admin.id },
      });
      if (reinstated.count === 0) {
        throw claimLost(true, { code: 'APPEAL_TRANSITION', message: 'The vendor account is no longer rejected or suspended.' });
      }
      await this.audit.record(
        { actorId: admin.id, action: 'appeal.accept', targetType: 'vendor_appeal', targetId: id, targetLabel: appeal.vendor.companyName, reasonCode: dto.reasonCode, note, metadata: { vendorId: appeal.vendorId, vendorFrom: appeal.vendor.status, vendorTo: VendorStatus.APPROVED } },
        tx,
      );
      return appeal;
    });
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject the appeal; the account decision stands' })
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AppealDecisionDto, @CurrentUser() admin: AuthUser) {
    const note = dto.note.trim();
    return this.prisma.$transaction(async (tx) => {
      const appeal = await this.claim(tx, id, OPEN, AppealStatus.REJECTED, { decisionNote: note, decidedAt: new Date(), decidedById: admin.id });
      await this.audit.record(
        { actorId: admin.id, action: 'appeal.reject', targetType: 'vendor_appeal', targetId: id, targetLabel: appeal.vendor.companyName, reasonCode: dto.reasonCode, note },
        tx,
      );
      return appeal;
    });
  }

  /** Moves the appeal from one of `from` to `to` in one statement; returns it with the vendor as it was. */
  private async claim(
    tx: Prisma.TransactionClient,
    id: string,
    from: AppealStatus[],
    to: AppealStatus,
    data: Prisma.VendorAppealUpdateManyMutationInput,
  ) {
    const claimed = await tx.vendorAppeal.updateMany({ where: { id, status: { in: from } }, data: { ...data, status: to } });
    if (claimed.count === 0) {
      const current = await tx.vendorAppeal.findUnique({ where: { id }, select: { status: true } });
      throw claimLost(
        Boolean(current),
        { code: 'APPEAL_TRANSITION', message: `A ${current?.status ?? 'missing'} appeal cannot become ${to}.` },
        'Appeal not found.',
      );
    }
    return withoutKeys(
      await tx.vendorAppeal.findUniqueOrThrow({
        where: { id },
        include: { vendor: { select: { companyName: true, status: true } } },
      }),
    );
  }
}
