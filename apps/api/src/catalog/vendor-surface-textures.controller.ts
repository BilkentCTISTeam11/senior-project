import {
  BadRequestException,
  Controller,
  Delete,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request } from 'express';
import sharp from 'sharp';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { assertSurfaceSpec } from './surface-spec';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ approvedOnly: true })
@Controller('vendor/products')
export class VendorSurfaceTexturesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly storage: StorageService,
  ) {}
  private textureField(slot: string): 'colorMapUrl' | 'normalMapUrl' | 'roughnessMapUrl' {
    if (slot === 'color') return 'colorMapUrl';
    if (slot === 'normal') return 'normalMapUrl';
    if (slot === 'roughness') return 'roughnessMapUrl';
    throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'slot' });
  }
  @Post(':id/surface-textures/:slot')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
  })
  async uploadTexture(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('slot') slot: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const p = await this.owned(id, vendorId, user, req);
    const field = this.textureField(slot);
    if (p.kind !== 'SURFACE' || p.surface?.priceUnit !== 'M2')
      throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'priceUnit' });
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED' });
    let bytes: Buffer;
    try {
      const pipeline = sharp(file.buffer, { failOn: 'error' }).rotate();
      const meta = await pipeline.metadata();
      if (!meta.format || !['jpeg', 'png', 'webp', 'heif', 'avif'].includes(meta.format))
        throw new Error('format');
      pipeline.resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true });
      bytes = await (slot === 'color' ? pipeline.jpeg({ quality: 90 }) : pipeline.png()).toBuffer();
    } catch {
      throw new BadRequestException({ code: 'IMAGE_INVALID' });
    }
    const url = await this.storage.put(
      this.storage.newKey(`products/${id}/surface`, slot === 'color' ? 'jpg' : 'png'),
      bytes,
      slot === 'color' ? 'image/jpeg' : 'image/png',
    );
    const updated = await this.prisma.productSurfaceSpec.update({
      where: { productId: id },
      data: { [field]: url },
    });
    await this.deletePrevious(id, p.surface?.[field]);
    return updated;
  }
  @Delete(':id/surface-textures/:slot')
  async deleteTexture(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('slot') slot: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const p = await this.owned(id, vendorId, user, req);
    const field = this.textureField(slot);
    if (p.kind !== 'SURFACE' || p.surface?.priceUnit !== 'M2')
      throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'priceUnit' });
    assertSurfaceSpec(p.kind, { ...p.surface, [field]: null }, p.status === 'ACTIVE');
    const updated = await this.prisma.productSurfaceSpec.update({
      where: { productId: id },
      data: { [field]: null },
    });
    await this.deletePrevious(id, p.surface?.[field]);
    return updated;
  }

  private async deletePrevious(id: string, url: string | null | undefined) {
    const prefix = `products/${id}/surface/`;
    const publicPrefix = this.storage.publicUrlFor(prefix);
    if (!url?.startsWith(publicPrefix)) return;
    const suffix = url.slice(publicPrefix.length);
    if (!suffix || suffix.includes('/') || suffix.includes('..') || /[?#%\\]/.test(suffix)) return;
    await this.storage.delete(prefix + suffix);
  }
  private async owned(id: string, vendorId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      include: { surface: true },
    });
    return this.tenant.assertOwned(row, vendorId, {
      user,
      resourceType: 'Product',
      method: req.method,
      path: req.originalUrl,
    });
  }
}
