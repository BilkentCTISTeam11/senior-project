import {
  Body,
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
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { ProductLightSpecResponse } from './dto/light-profile.dto';
import { MAX_IES_BYTES } from './ies-validate';
import { deleteProductCustomIes, uploadProductCustomIes } from './light-spec';

@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/products')
export class VendorLightIesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly storage: StorageService,
  ) {}

  @Post(':id/light-ies')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IES_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'S7-02 (Işık-2): Upload a manufacturer IES photometric file with source URL and licence terms' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'sourceUrl', 'licenceTerms'],
      properties: {
        file: { type: 'string', format: 'binary' },
        sourceUrl: { type: 'string' },
        licenceTerms: { type: 'string' },
      },
    },
  })
  @ApiOkResponse({ type: ProductLightSpecResponse })
  async uploadIes(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { sourceUrl?: unknown; licenceTerms?: unknown },
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<ProductLightSpecResponse> {
    const product = await this.owned(id, vendorId, user, req);
    return this.prisma.$transaction((tx) =>
      uploadProductCustomIes({
        prisma: tx,
        storage: this.storage,
        product,
        file,
        sourceUrl: body?.sourceUrl,
        licenceTerms: body?.licenceTerms,
      }),
    );
  }

  @Delete(':id/light-ies')
  @ApiOperation({ summary: 'S7-02 (Işık-2): Remove the custom manufacturer IES file from a lighting product' })
  @ApiOkResponse({ type: ProductLightSpecResponse, nullable: true })
  async deleteIes(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<ProductLightSpecResponse | null> {
    const product = await this.owned(id, vendorId, user, req);
    return this.prisma.$transaction((tx) =>
      deleteProductCustomIes({
        prisma: tx,
        storage: this.storage,
        product,
      }),
    );
  }

  private async owned(id: string, vendorId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      include: {
        lightSpec: true,
        category: { select: { slug: true } },
        assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { isCurrent: true, status: true, recessShape: true }, take: 1 },
      },
    });
    return this.tenant.assertOwned(row, vendorId, {
      user,
      resourceType: 'Product',
      method: req.method,
      path: req.originalUrl,
    });
  }
}
