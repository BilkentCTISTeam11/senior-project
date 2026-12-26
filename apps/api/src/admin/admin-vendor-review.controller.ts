import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, Length } from 'class-validator';
import { AdminAreas, assertDecidingRole } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role, VendorStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { VendorFilesService } from '../storage/vendor-files.service';
import { AdminVendorInsightsService } from './admin-vendor-insights.service';

/** A02 "İnceleme Kontrolü": the four checks the team ticks before deciding. */
export const CHECKLIST_ITEMS = ['contact', 'tax', 'location', 'catalog'] as const;
type ChecklistItem = (typeof CHECKLIST_ITEMS)[number];

class ChecklistDto {
  @ApiProperty({ enum: CHECKLIST_ITEMS })
  @IsIn(CHECKLIST_ITEMS)
  item!: ChecklistItem;

  @ApiProperty()
  @IsBoolean()
  checked!: boolean;
}

class AdminVendorNoteDto {
  @ApiProperty({ minLength: 1, maxLength: 2000, description: 'Admin-only; never shown to the vendor.' })
  @IsString()
  @Length(1, 2000)
  body!: string;
}

class RequestDocumentsDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the applicant on V02 and by e-mail.' })
  @IsString()
  @Length(3, 500)
  note!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

/** A02 / A25 / A27: reviewing one vendor — health overview, checklist, internal notes, documents. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('vendors')
@Controller('admin/vendors')
export class AdminVendorReviewController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly files: VendorFilesService,
    private readonly insights: AdminVendorInsightsService,
  ) {}

  @Get(':id/overview')
  @ApiOperation({ summary: 'A25: activity, quotas, response time, violations and account health' })
  overview(@Param('id', ParseUUIDPipe) id: string) {
    return this.insights.overview(id);
  }

  @Patch(':id/checklist')
  @ApiOperation({ summary: 'Tick or untick one review check (one atomic JSON update; concurrent ticks do not overwrite)' })
  async checklist(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ChecklistDto, @CurrentUser() admin: AuthUser) {
    const entry = JSON.stringify({ checked: dto.checked, byId: admin.id, at: new Date().toISOString() });
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ review_checklist: Record<string, unknown>; company_name: string }[]>`
        UPDATE vendor_profiles
           SET review_checklist = jsonb_set(COALESCE(review_checklist, '{}'::jsonb), ARRAY[${dto.item}::text], ${entry}::jsonb)
         WHERE id = ${id}
     RETURNING review_checklist, company_name`;
      const row = rows[0];
      if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
      await this.audit.record(
        { actorId: admin.id, action: 'vendor.checklist', targetType: 'vendor', targetId: id, targetLabel: row.company_name, metadata: { item: dto.item, checked: dto.checked } },
        tx,
      );
      return { reviewChecklist: row.review_checklist };
    });
  }

  @Post(':id/notes')
  @ApiOperation({ summary: 'Add an internal note (admins only)' })
  async addNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AdminVendorNoteDto, @CurrentUser() admin: AuthUser) {
    const exists = await this.prisma.vendorProfile.count({ where: { id } });
    if (!exists) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    const note = await this.prisma.adminNote.create({
      data: { targetType: 'vendor', targetId: id, authorId: admin.id, body: dto.body.trim() },
    });
    const author = await this.prisma.user.findUnique({ where: { id: admin.id }, select: { name: true } });
    return { id: note.id, body: note.body, createdAt: note.createdAt, author: { id: admin.id, name: author?.name ?? null } };
  }

  @Get(':id/documents/:documentId/link')
  @ApiOperation({ summary: 'A 5-minute link to an applicant document; every opening is written to the audit log' })
  async documentLink(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @CurrentUser() admin: AuthUser,
  ) {
    assertDecidingRole(admin.adminRole);
    const doc = await this.prisma.vendorDocument.findFirst({
      where: { id: documentId, vendorId: id },
      include: { vendor: { select: { companyName: true } } },
    });
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
    // The link first: an opening that cannot happen leaves no record.
    const url = await this.files.link(doc.key);
    await this.audit.record({
      actorId: admin.id,
      action: 'vendor.document_view',
      targetType: 'vendor',
      targetId: id,
      targetLabel: doc.vendor.companyName,
      metadata: { documentId, kind: doc.kind },
    });
    return { url, name: doc.name, contentType: doc.contentType };
  }

  @Post(':id/request-documents')
  @ApiOperation({ summary: 'A27 "Belge iste": ask a pending applicant for (more) documents; shown on V02 and e-mailed' })
  async requestDocuments(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RequestDocumentsDto, @CurrentUser() admin: AuthUser) {
    const note = dto.note.trim();
    const vendor = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.vendorProfile.updateMany({
        where: { id, status: VendorStatus.PENDING },
        data: { documentsRequestedAt: new Date(), documentsRequestNote: note },
      });
      if (claimed.count === 0) {
        const exists = (await tx.vendorProfile.count({ where: { id } })) > 0;
        throw claimLost(exists, { code: 'VENDOR_TRANSITION', message: 'Documents can only be requested from a pending application.' }, 'Vendor not found.');
      }
      const row = await tx.vendorProfile.findUniqueOrThrow({
        where: { id },
        select: { companyName: true, documentsRequestedAt: true, user: { select: { email: true } } },
      });
      await this.audit.record(
        { actorId: admin.id, action: 'vendor.request_documents', targetType: 'vendor', targetId: id, targetLabel: row.companyName, reasonCode: dto.reasonCode, note },
        tx,
      );
      return row;
    });
    void this.mail.sendVendorDocumentsRequested(vendor.user.email, vendor.companyName, note);
    return { documentsRequestedAt: vendor.documentsRequestedAt, documentsRequestNote: note };
  }
}
