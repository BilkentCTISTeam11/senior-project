import { BadRequestException, Body, Controller, Get, Param, Patch, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsObject, IsOptional, IsString, IsUrl, Length, MaxLength, ValidateIf } from 'class-validator';
import sharp from 'sharp';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';

export const DESCRIPTION_MAX = 500;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const CONTACT_KEYS = ['inquiry', 'directions', 'website'] as const;
export type ContactPrefs = Record<(typeof CONTACT_KEYS)[number], boolean>;
export const DEFAULT_CONTACT_PREFS: ContactPrefs = { inquiry: true, directions: true, website: true };

/** Empty strings clear an optional field; the DTO lets them through so a vendor can blank a value. */
class UpdateStoreProfileDto {
  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @IsString()
  @Length(2, 80)
  companyName?: string;

  @ApiPropertyOptional({ maxLength: DESCRIPTION_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(DESCRIPTION_MAX)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @ValidateIf((_o, v) => v !== '')
  @IsEmail()
  @MaxLength(254)
  contactEmail?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  contactPhone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @ValidateIf((_o, v) => v !== '')
  @IsUrl({ require_protocol: false })
  @MaxLength(200)
  websiteUrl?: string;

  @ApiPropertyOptional({ example: '2–5 iş günü' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  prepTime?: string;

  @ApiPropertyOptional({ example: '14 gün' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  returnPeriod?: string;

  @ApiPropertyOptional({ example: 'Türkiye geneli' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  deliveryRegions?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  returnTerms?: string;

  @ApiPropertyOptional({ description: '{ inquiry, directions, website }: which contact options customers see' })
  @IsOptional()
  @IsObject()
  contactPrefs?: Record<string, boolean>;
}

const blank = (value: string | undefined): string | null | undefined =>
  value === undefined ? undefined : value.trim() === '' ? null : value.trim();

/**
 * V18 Mağaza Profili [FR-VND-03]: the store identity customers see (logo, cover, about, contact, service terms).
 * Only the OWNER edits it, and only while the account can still write.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/profile')
export class VendorProfileController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Own store profile' })
  async profile(@VendorId() vendorId: string) {
    return this.present(await this.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendorId } }));
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Patch()
  @ApiOperation({ summary: 'Update the store profile (empty text clears an optional field)' })
  async update(@VendorId() vendorId: string, @Body() dto: UpdateStoreProfileDto) {
    let contactPrefs: Prisma.InputJsonValue | undefined;
    if (dto.contactPrefs) {
      const current = (
        await this.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendorId }, select: { contactPrefs: true } })
      ).contactPrefs;
      const next: ContactPrefs = { ...DEFAULT_CONTACT_PREFS, ...((current as Partial<ContactPrefs> | null) ?? {}) };
      for (const [key, value] of Object.entries(dto.contactPrefs)) {
        if (!(CONTACT_KEYS as readonly string[]).includes(key) || typeof value !== 'boolean') {
          throw new BadRequestException({ code: 'PREFS_INVALID', message: `Unknown contact option ${key}.` });
        }
        next[key as keyof ContactPrefs] = value;
      }
      contactPrefs = next;
    }
    const v = await this.prisma.vendorProfile.update({
      where: { id: vendorId },
      data: {
        companyName: dto.companyName?.trim(),
        description: blank(dto.description),
        contactEmail: blank(dto.contactEmail),
        contactPhone: blank(dto.contactPhone),
        websiteUrl: blank(dto.websiteUrl),
        prepTime: blank(dto.prepTime),
        returnPeriod: blank(dto.returnPeriod),
        deliveryRegions: blank(dto.deliveryRegions),
        returnTerms: blank(dto.returnTerms),
        contactPrefs,
      },
    });
    return this.present(v);
  }

  @VendorScoped({ access: 'draft', ownerOnly: true })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('images/:kind')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Upload the store logo (400×400) or cover (1600×480); re-encoded to JPEG' })
  async image(@VendorId() vendorId: string, @Param('kind') kind: string, @UploadedFile() file: Express.Multer.File | undefined) {
    if (kind !== 'logo' && kind !== 'cover') {
      throw new BadRequestException({ code: 'IMAGE_KIND', message: 'Use logo or cover.' });
    }
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a file in the "file" field.' });
    const size = kind === 'logo' ? { width: 400, height: 400 } : { width: 1600, height: 480 };
    let data: Buffer;
    try {
      const pipeline = sharp(file.buffer, { failOn: 'error' }).rotate();
      const meta = await pipeline.metadata();
      if (!meta.format || !['jpeg', 'png', 'webp', 'heif', 'avif'].includes(meta.format)) {
        throw new BadRequestException({ code: 'IMAGE_FORMAT', message: 'Use a JPEG, PNG or WebP image.' });
      }
      data = await pipeline.resize({ ...size, fit: 'cover' }).jpeg({ quality: 86, mozjpeg: true }).toBuffer();
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException({ code: 'IMAGE_INVALID', message: 'The file is not a valid image.' });
    }
    // Public catalogue media lives under products/ (that is the prefix the bucket serves anonymously).
    const key = this.storage.newKey(`products/_stores/${vendorId}/${kind}`, 'jpg');
    const url = await this.storage.put(key, data, 'image/jpeg');
    const v = await this.prisma.vendorProfile.update({
      where: { id: vendorId },
      data: kind === 'logo' ? { logoUrl: url } : { coverUrl: url },
    });
    return this.present(v);
  }

  private present(v: Prisma.VendorProfileGetPayload<object>) {
    return {
      companyName: v.companyName,
      slug: v.slug,
      description: v.description,
      contactEmail: v.contactEmail,
      contactPhone: v.contactPhone,
      websiteUrl: v.websiteUrl,
      logoUrl: v.logoUrl,
      coverUrl: v.coverUrl,
      prepTime: v.prepTime,
      returnPeriod: v.returnPeriod,
      deliveryRegions: v.deliveryRegions,
      returnTerms: v.returnTerms,
      contactPrefs: { ...DEFAULT_CONTACT_PREFS, ...((v.contactPrefs as Partial<ContactPrefs> | null) ?? {}) },
      descriptionMax: DESCRIPTION_MAX,
    };
  }
}
