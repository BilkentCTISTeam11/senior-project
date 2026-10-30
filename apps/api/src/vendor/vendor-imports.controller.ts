import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsObject } from 'class-validator';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import {
  IMPORT_FIELDS,
  IMPORT_MAX_BYTES,
  type ImportMapping,
  NEW_PRODUCT_FIELDS,
  REQUIRED_FIELDS,
  VendorImportsService,
  importTemplate,
} from './vendor-imports.service';

class ValidateImportDto {
  @ApiProperty({ description: 'field → CSV header', example: { name: 'Ürün adı', sku: 'SKU' } })
  @IsObject()
  mapping!: ImportMapping;
}

/** V20 Toplu Ürün Aktarımı [FR-VND-08]: CSV in four steps — upload, map columns, validate, import. */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/imports')
export class VendorImportsController {
  constructor(
    private readonly imports: VendorImportsService,
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Recent imports' })
  list(@VendorId() vendorId: string) {
    return this.imports.list(vendorId);
  }

  @Get('template')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="renoda-urun-sablonu.csv"')
  @ApiOperation({ summary: 'Example CSV with the expected columns' })
  template(): string {
    return importTemplate();
  }

  @Get('columns')
  @ApiOperation({ summary: 'Importable fields and which of them are required' })
  columns() {
    return { fields: IMPORT_FIELDS, required: REQUIRED_FIELDS, requiredForNewProducts: NEW_PRODUCT_FIELDS };
  }

  // A CSV import creates listings, so like a new product it waits for the approval.
  @VendorScoped({ access: 'approved' })
  @Post()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: IMPORT_MAX_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Step 1: upload a CSV; returns its columns and a suggested mapping' })
  upload(@VendorId() vendorId: string, @CurrentUser() user: AuthUser, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException({ code: 'IMPORT_FILE_REQUIRED', message: 'Attach a CSV file.' });
    return this.imports.upload(vendorId, user.id, file);
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/validate')
  @ApiOperation({ summary: 'Steps 2–3: apply a column mapping and validate every row without changing data' })
  async validate(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ValidateImportDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.owned(id, vendorId, user, req);
    return this.imports.validate(vendorId, row, dto.mapping);
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/commit')
  @ApiOperation({ summary: 'Step 4: apply the valid rows (new SKUs become drafts, existing SKUs are updated)' })
  async commit(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.owned(id, vendorId, user, req);
    return this.imports.commit(vendorId, row);
  }

  private async owned(id: string, vendorId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.vendorImport.findUnique({ where: { id }, select: { id: true, vendorId: true } });
    return this.tenant.assertOwned(row, vendorId, {
      user,
      resourceType: 'VendorImport',
      method: req.method,
      path: req.originalUrl,
    });
  }
}
