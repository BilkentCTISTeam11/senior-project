import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { VendorScoped } from '../tenancy/tenant.guard';
import { CreateSurfaceProductDto, SurfaceProductQueryDto, UpdateSurfaceProductDto } from './dto/surface-product.dto';
import { SurfaceProductPageResponseDto, SurfaceProductResponseDto } from './dto/surface-product.response';
import { SurfaceRevision } from './surface-revision';
import { SurfaceProductsService } from './surface-products.service';

const REVISION_HEADER = {
  name: 'X-Surface-Revision',
  required: true,
  description: 'Current `revision` of the draft (one positive integer). A content-edit token, not an HTTP ETag.',
};

/**
 * CV2-03c: explicit, separate authoring contract for nonpublic SURFACE metadata drafts. The legacy object form
 * (`vendor/products`) stays OBJECT-only and numeric; nothing here activates, publishes or uploads anything.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/surface-products')
export class VendorSurfaceProductsController {
  constructor(private readonly surfaces: SurfaceProductsService) {}

  @Get()
  @ApiOperation({ summary: 'Own undeleted surface metadata drafts' })
  @ApiOkResponse({ type: SurfaceProductPageResponseDto })
  list(@VendorId() vendorId: string, @Query() q: SurfaceProductQueryDto): Promise<SurfaceProductPageResponseDto> {
    return this.surfaces.vendorList(vendorId, q);
  }

  // New drafts wait for the approval (PENDING applicants keep editing the drafts they already have).
  @VendorScoped({ access: 'approved' })
  @Post()
  @ApiOperation({ summary: 'Create a nonpublic surface metadata draft (price per square metre)' })
  @ApiCreatedResponse({ type: SurfaceProductResponseDto })
  create(@VendorId() vendorId: string, @Body() dto: CreateSurfaceProductDto): Promise<SurfaceProductResponseDto> {
    return this.surfaces.vendorCreate(vendorId, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Own surface draft detail' })
  @ApiOkResponse({ type: SurfaceProductResponseDto })
  detail(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<SurfaceProductResponseDto> {
    return this.surfaces.vendorDetail(id, vendorId, user, req);
  }

  @Patch(':id')
  @ApiHeader(REVISION_HEADER)
  @ApiOperation({ summary: 'Conditional metadata edit; 409 SURFACE_REVISION_CONFLICT when the revision is stale' })
  @ApiOkResponse({ type: SurfaceProductResponseDto })
  update(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @SurfaceRevision() revision: number,
    @Body() dto: UpdateSurfaceProductDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<SurfaceProductResponseDto> {
    return this.surfaces.vendorUpdate(id, vendorId, revision, dto, user, req);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiHeader(REVISION_HEADER)
  @ApiOperation({ summary: 'Conditional soft deletion; no restoration route, no image/storage removal' })
  @ApiNoContentResponse()
  async remove(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @SurfaceRevision() revision: number,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<void> {
    await this.surfaces.vendorRemove(id, vendorId, revision, user, req);
  }
}
