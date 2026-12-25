import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Put,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsString, MaxLength } from 'class-validator';
import { withVendorLock } from '../billing/vendor-scan-credits.service';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { AppealStatus, FileBucket, type Prisma, Role, type VendorAppeal, VendorStatus } from '../generated/prisma/client';
import { MAX_DOCUMENT_BYTES, sniffDocument } from '../common/document-file';
import { uploadFileName } from '../common/upload-name';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { PendingFileDeletionsService } from '../projects/pending-file-deletions.service';
import { SettingsService } from '../settings/settings.service';
import { type VendorFileKey } from '../storage/vendor-files';
import { VendorFilesService } from '../storage/vendor-files.service';
import { VendorScoped } from '../tenancy/tenant.guard';

export const APPEAL_WINDOW_DAYS = 30;
export const APPEAL_MIN_MESSAGE = 20;
export const APPEAL_MAX_DOCUMENTS = 5;
const OPEN: AppealStatus[] = [AppealStatus.DRAFT, AppealStatus.SUBMITTED, AppealStatus.IN_REVIEW];

export interface AppealDocument {
  key: string;
  name: string;
  size: number;
  contentType: string;
}

class SaveAppealDto {
  @ApiProperty({ maxLength: 4000 })
  @IsString()
  @MaxLength(4000)
  message!: string;
}

/**
 * V30 Hesap Kararı ve İtiraz [FR-ADM-01]: what the admin decided about the account and a one-at-a-time appeal with
 * supporting documents. It works in every account status (that is when it is needed) and only for the OWNER.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'any', ownerOnly: true })
@Controller('vendor/appeal')
export class VendorAppealsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: VendorFilesService,
    private readonly fileDeletions: PendingFileDeletionsService,
    private readonly mail: MailService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Account decision, appeal deadline, the current appeal and the decision history' })
  async overview(@VendorId() vendorId: string) {
    const vendor = await this.prisma.vendorProfile.findUniqueOrThrow({
      where: { id: vendorId },
      select: { status: true, decisionReason: true, decidedAt: true, createdAt: true },
    });
    const appeals = await this.prisma.vendorAppeal.findMany({ where: { vendorId }, orderBy: { createdAt: 'desc' } });
    const restricted = vendor.status === VendorStatus.REJECTED || vendor.status === VendorStatus.SUSPENDED;
    // An appeal answers one decision: once the account is restricted again, the old appeal no longer counts.
    const forThisDecision = (a: VendorAppeal) => !restricted || !vendor.decidedAt || a.createdAt >= vendor.decidedAt;
    const current = appeals.find((a) => OPEN.includes(a.status)) ?? appeals.find(forThisDecision) ?? (restricted ? null : appeals[0]) ?? null;
    const deadlineAt = vendor.decidedAt ? new Date(vendor.decidedAt.getTime() + APPEAL_WINDOW_DAYS * 86_400_000) : null;
    const windowOpen = deadlineAt !== null && deadlineAt > new Date();

    const history = [
      { kind: 'applied', at: vendor.createdAt, note: null as string | null },
      ...(vendor.decidedAt ? [{ kind: vendor.status === VendorStatus.APPROVED ? 'approved' : vendor.status.toLowerCase(), at: vendor.decidedAt, note: vendor.decisionReason }] : []),
      ...appeals.flatMap((a) => [
        ...(a.submittedAt ? [{ kind: 'appealSubmitted', at: a.submittedAt, note: null as string | null }] : []),
        ...(a.decidedAt ? [{ kind: a.status === AppealStatus.ACCEPTED ? 'appealAccepted' : 'appealRejected', at: a.decidedAt, note: a.decisionNote }] : []),
      ]),
    ].sort((x, y) => x.at.getTime() - y.at.getTime());

    return {
      status: vendor.status,
      decisionReason: vendor.decisionReason,
      decidedAt: vendor.decidedAt,
      deadlineAt,
      canAppeal: restricted && windowOpen && !appeals.some(forThisDecision),
      windowDays: APPEAL_WINDOW_DAYS,
      minMessage: APPEAL_MIN_MESSAGE,
      maxDocuments: APPEAL_MAX_DOCUMENTS,
      appeal: current ? this.present(current) : null,
      history,
    };
  }

  @Put()
  @ApiOperation({ summary: 'Save the appeal text as a draft (creates the draft on first save)' })
  async save(@VendorId() vendorId: string, @Body() dto: SaveAppealDto) {
    const appeal = await this.draft(vendorId);
    const updated = await this.prisma.vendorAppeal.update({ where: { id: appeal.id }, data: { message: dto.message.trim() } });
    return this.present(updated);
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Attach a PDF or JPG/PNG (max 5 MB) to the draft appeal' })
  async upload(@VendorId() vendorId: string, @UploadedFile() file: Express.Multer.File | undefined) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a PDF or image.' });
    const kind = sniffDocument(file.buffer);
    if (!kind) throw new BadRequestException({ code: 'FILE_TYPE', message: 'Only PDF, JPG or PNG files are accepted.' });
    const appeal = await this.draft(vendorId);
    const key = this.files.newKey(vendorId, 'appeals', kind);
    // GENEL-23: a refusal deletes the file at once; after a lost answer the daily job asks whether the row is there.
    const updated = await this.fileDeletions.withNewFiles(async (files) => {
      await files.store(key, () => this.files.put(key, kind, file.buffer));
      return files.commit((tx) =>
        this.changeDocuments(tx, appeal.id, (documents) => {
          if (documents.length >= APPEAL_MAX_DOCUMENTS) {
            throw new BadRequestException({ code: 'DOCUMENTS_LIMIT', message: `At most ${APPEAL_MAX_DOCUMENTS} documents.` });
          }
          return [...documents, { key, name: uploadFileName(file.originalname).slice(0, 120), size: file.size, contentType: kind.contentType }];
        }),
      );
    }, FileBucket.PRIVATE);
    return this.present(updated);
  }

  @Delete('documents/:index')
  @ApiOperation({ summary: 'Remove an attached document from the draft' })
  async removeDocument(@VendorId() vendorId: string, @Param('index', ParseIntPipe) index: number) {
    const appeal = await this.draft(vendorId);
    // Without a lock, so only for the copy: the entry that goes is the one the locked row holds.
    const seen = (appeal.documents as unknown as AppealDocument[])[index]?.key;
    await this.files.copyBeforeRemoval(seen);
    const gone: VendorFileKey[] = [];
    const updated = await this.prisma.$transaction((tx) =>
      this.changeDocuments(tx, appeal.id, async (documents) => {
        const removed = documents[index];
        if (!removed) throw new BadRequestException({ code: 'DOCUMENT_UNKNOWN', message: 'No such document.' });
        const file = await this.files.removeInTransaction(tx, removed.key, seen);
        if (file) gone.push(file);
        return documents.filter((_, i) => i !== index);
      }),
    );
    for (const file of gone) await this.fileDeletions.deleteNow(file.privateKey, FileBucket.PRIVATE, { keepRecord: file.old });
    return this.present(updated);
  }

  @Get('documents/:appealId/:index')
  @ApiOperation({ summary: 'A short-lived link to one of my appeal documents (the files are private)' })
  async documentLink(
    @VendorId() vendorId: string,
    @Param('appealId', ParseUUIDPipe) appealId: string,
    @Param('index', ParseIntPipe) index: number,
  ) {
    const appeal = await this.prisma.vendorAppeal.findFirst({ where: { id: appealId, vendorId } });
    const doc = (appeal?.documents as unknown as AppealDocument[] | undefined)?.[index];
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
    return { url: await this.files.link(doc.key), name: doc.name };
  }

  @Post('submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send the appeal to the Renoda team' })
  async submit(@VendorId() vendorId: string) {
    const appeal = await this.draft(vendorId);
    if (appeal.message.trim().length < APPEAL_MIN_MESSAGE) {
      throw new BadRequestException({ code: 'APPEAL_MESSAGE_SHORT', message: `Explain the appeal in at least ${APPEAL_MIN_MESSAGE} characters.` });
    }
    // Claimed once: two submits at the same moment both read the draft, only one moves it (and mails the team).
    const claimed = await this.prisma.vendorAppeal.updateMany({
      where: { id: appeal.id, status: AppealStatus.DRAFT },
      data: { status: AppealStatus.SUBMITTED, submittedAt: new Date() },
    });
    if (claimed.count === 0) throw new ConflictException({ code: 'APPEAL_OPEN', message: 'Your appeal is already with the Renoda team.' });
    const updated = await this.prisma.vendorAppeal.findUniqueOrThrow({
      where: { id: appeal.id },
      include: { vendor: { select: { companyName: true } } },
    });
    // A18 "Yeni itiraz": the team mailbox hears about it unless the setting is off.
    if ((await this.settings.get('notify.newAppeal')) === 'email') void this.mail.sendAppealToAdmin(updated.vendor.companyName);
    const { vendor: _vendor, ...row } = updated;
    return this.present(row);
  }

  /**
   * Changes the file list of a draft with its row locked: two uploads at once would otherwise both write the list they read, and the
   * file that lost its entry could never be seen or deleted. An appeal sent meanwhile is refused.
   */
  private async changeDocuments(
    tx: Prisma.TransactionClient,
    id: string,
    change: (documents: AppealDocument[]) => AppealDocument[] | Promise<AppealDocument[]>,
  ): Promise<VendorAppeal> {
    const [row] = await tx.$queryRaw<{ status: AppealStatus; documents: AppealDocument[] }[]>`
      SELECT status, documents FROM vendor_appeals WHERE id = ${id} FOR UPDATE`;
    if (row?.status !== AppealStatus.DRAFT) {
      throw new ConflictException({ code: 'APPEAL_OPEN', message: 'Your appeal is already with the Renoda team.' });
    }
    return tx.vendorAppeal.update({ where: { id }, data: { documents: (await change(row.documents)) as unknown as Prisma.InputJsonValue } });
  }

  /**
   * The appeal being written: reuses the open draft, or opens one when the decision still allows an appeal. GENEL-13: a new one is
   * opened under the store's lock, after looking again, so first saves sent at once share one draft.
   */
  private async draft(vendorId: string): Promise<VendorAppeal> {
    return (await this.openDraft(vendorId, this.prisma)) ?? withVendorLock(this.prisma, vendorId, this.prisma, async (tx) => {
      const open = await this.openDraft(vendorId, tx);
      if (open) return open;
      const vendor = await tx.vendorProfile.findUniqueOrThrow({
        where: { id: vendorId },
        select: { status: true, decidedAt: true },
      });
      const restricted = vendor.status === VendorStatus.REJECTED || vendor.status === VendorStatus.SUSPENDED;
      if (!restricted) {
        throw new ForbiddenException({ code: 'APPEAL_NOT_NEEDED', message: 'There is no account decision to appeal.' });
      }
      if (!vendor.decidedAt || vendor.decidedAt.getTime() + APPEAL_WINDOW_DAYS * 86_400_000 < Date.now()) {
        throw new ForbiddenException({ code: 'APPEAL_WINDOW_CLOSED', message: `Appeals are accepted for ${APPEAL_WINDOW_DAYS} days after the decision.` });
      }
      const answered = await tx.vendorAppeal.findFirst({ where: { vendorId, createdAt: { gte: vendor.decidedAt } } });
      if (answered) {
        throw new ConflictException({ code: 'APPEAL_ANSWERED', message: 'This decision has already been appealed.' });
      }
      return tx.vendorAppeal.create({ data: { vendorId } });
    });
  }

  private async openDraft(vendorId: string, db: Prisma.TransactionClient): Promise<VendorAppeal | null> {
    const open = await db.vendorAppeal.findFirst({ where: { vendorId, status: { in: OPEN } } });
    if (open && open.status !== AppealStatus.DRAFT) {
      throw new ConflictException({ code: 'APPEAL_OPEN', message: 'Your appeal is already with the Renoda team.' });
    }
    return open;
  }

  private present(a: VendorAppeal) {
    return {
      id: a.id,
      status: a.status,
      message: a.message,
      documents: (a.documents as unknown as AppealDocument[]).map(({ name, size, contentType }) => ({ name, size, contentType })),
      submittedAt: a.submittedAt,
      decisionNote: a.decisionNote,
      decidedAt: a.decidedAt,
    };
  }
}
