import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../auth/auth.types';
import { AdminSurfaceProductQueryDto, ReviewSurfaceProductDto } from '../catalog/dto/surface-product.dto';
import { AdminSurfaceProductPageResponseDto, AdminSurfaceProductResponseDto } from '../catalog/dto/surface-product.response';
import { SurfaceProductsService } from '../catalog/surface-products.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { AdminAreas } from './admin-access';

/**
 * CV2-03c: metadata-only inspection of nonpublic SURFACE drafts. Acknowledging a revision neither publishes it nor
 * certifies appearance, licences, render readiness, accepted assets or procurement pricing; legacy object moderation
 * (`admin/products`) is untouched and answers 404 for these ids.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog', 'moderation')
@Controller('admin/surface-products')
export class AdminSurfaceProductsController {
  constructor(private readonly surfaces: SurfaceProductsService) {}

  @Get()
  @ApiOperation({ summary: 'Undeleted surface metadata drafts, oldest change first' })
  @ApiOkResponse({ type: AdminSurfaceProductPageResponseDto })
  list(@Query() q: AdminSurfaceProductQueryDto): Promise<AdminSurfaceProductPageResponseDto> {
    return this.surfaces.adminList(q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Surface draft metadata with its review state; no model preview' })
  @ApiOkResponse({ type: AdminSurfaceProductResponseDto })
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<AdminSurfaceProductResponseDto> {
    return this.surfaces.adminDetail(id);
  }

  @Post(':id/reviewed')
  @HttpCode(200)
  @ApiOperation({ summary: 'Acknowledge exactly this metadata revision (metadata_only; does not publish)' })
  @ApiOkResponse({ type: AdminSurfaceProductResponseDto })
  reviewed(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewSurfaceProductDto,
    @CurrentUser() admin: AuthUser,
  ): Promise<AdminSurfaceProductResponseDto> {
    return this.surfaces.adminReview(id, dto, admin);
  }
}
