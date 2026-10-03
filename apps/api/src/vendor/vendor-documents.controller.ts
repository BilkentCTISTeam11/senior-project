import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsEnum } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { MAX_DOCUMENT_BYTES, sniffDocument } from '../common/document-file';
import { uploadFileName } from '../common/upload-name';
import { type Prisma, Role, VendorDocumentKind, VendorStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';

export const MAX_VENDOR_DOCUMENTS = 5;

class UploadDocumentDto {
  @ApiProperty({ enum: VendorDocumentKind })
  @IsEnum(VendorDocumentKind)
  kind!: VendorDocumentKind;
}

/**
 * V02 Başvuru belgeleri [FR-ADM-01 / A27]: while the application is PENDING the owner uploads the documents the
 * team verifies (tax certificate, signature circular, authorised person's ID). Files are private: lists carry no
 * URL, a 5-minute presigned link is issued on request. Once decided, the documents stay readable but frozen.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'any', ownerOnly: true })
@Controller('vendor/documents')
export class VendorDocumentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'My verification documents and whether the team asked for more' })
  async list(@VendorId() vendorId: string) {
    const [vendor, documents] = await Promise.all([
      this.prisma.vendorProfile.findUniqueOrThrow({
        where: { id: vendorId },
        select: { status: true, documentsRequestedAt: true, documentsRequestNote: true },
      }),
      this.prisma.vendorDocument.findMany({
        where: { vendorId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, kind: true, name: true, size: true, contentType: true, createdAt: true },
      }),
    ]);
    return {
      documents,
      maxDocuments: MAX_VENDOR_DOCUMENTS,
      editable: vendor.status === VendorStatus.PENDING,
      request: vendor.documentsRequestedAt
        ? { at: vendor.documentsRequestedAt, note: vendor.documentsRequestNote }
        : null,
    };
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'kind'],
      properties: { file: { type: 'string', format: 'binary' }, kind: { type: 'string', enum: Object.values(VendorDocumentKind) } },
    },
  })
  @ApiOperation({ summary: 'Upload a PDF or JPG/PNG (max 5 MB, at most 5) while the application is pending' })
  async upload(
    @VendorId() vendorId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UploadDocumentDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a PDF or image.' });
    const type = sniffDocument(file.buffer);
    if (!type) throw new BadRequestException({ code: 'FILE_TYPE', message: 'Only PDF, JPG or PNG files are accepted.' });

    const key = this.storage.newKey(`vendors/${vendorId}/documents`, type.ext);
    await this.storage.put(key, file.buffer, type.contentType, 'private, no-store');
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockPending(tx, vendorId);
        const count = await tx.vendorDocument.count({ where: { vendorId } });
        if (count >= MAX_VENDOR_DOCUMENTS) {
          throw new BadRequestException({ code: 'DOCUMENTS_LIMIT', message: `At most ${MAX_VENDOR_DOCUMENTS} documents.` });
        }
        return tx.vendorDocument.create({
          data: {
            vendorId,
            kind: dto.kind,
            key,
            name: uploadFileName(file.originalname).slice(0, 120),
            size: file.size,
            contentType: type.contentType,
            uploadedById: user.id,
          },
          select: { id: true, kind: true, name: true, size: true, contentType: true, createdAt: true },
        });
      });
    } catch (err) {
      await this.storage.delete(key).catch(() => undefined);
      throw err;
    }
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a document while the application is pending' })
  async remove(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    const removed = await this.prisma.$transaction(async (tx) => {
      await this.lockPending(tx, vendorId);
      const doc = await tx.vendorDocument.findFirst({ where: { id, vendorId } });
      if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
      await tx.vendorDocument.delete({ where: { id } });
      return doc;
    });
    await this.storage.delete(removed.key).catch(() => undefined);
  }

  @Get(':id/link')
  @ApiOperation({ summary: 'A short-lived link to one of my documents' })
  async link(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string) {
    const doc = await this.prisma.vendorDocument.findFirst({ where: { id, vendorId } });
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
    return { url: await this.storage.presignGet(doc.key), name: doc.name };
  }

  /**
   * Locks the vendor row for the rest of the transaction: concurrent uploads count one after the other (the
   * limit holds), and a decision taken meanwhile is seen.
   */
  private async lockPending(tx: Prisma.TransactionClient, vendorId: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ status: VendorStatus }[]>`
      SELECT status FROM vendor_profiles WHERE id = ${vendorId} FOR UPDATE`;
    if (row?.status !== VendorStatus.PENDING) {
      throw new ConflictException({ code: 'VENDOR_NOT_PENDING', message: 'Documents can only change while the application is pending.' });
    }
  }
}
