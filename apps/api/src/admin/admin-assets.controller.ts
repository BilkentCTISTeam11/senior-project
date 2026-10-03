import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Length } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AssetStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class RejectAssetDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the vendor.' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

class ListAssetsQuery {
  @ApiPropertyOptional({ enum: AssetStatus, default: AssetStatus.ADMIN_REVIEW })
  @IsOptional()
  @IsString()
  status?: AssetStatus;
}

/**
 * V26 [FR-AST-01/02]: vendor-uploaded scans that passed the automatic checks wait here for a decision.
 * Approving publishes the version as the product's current model; rejecting sends the reason back to the vendor.
 * (Minimal endpoints for the vendor portal's lifecycle; the admin console UI arrives with the admin-panel phases.)
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/assets')
export class AdminAssetsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Asset versions by status (default: waiting for admin review), oldest first' })
  @ApiQuery({ name: 'status', enum: AssetStatus, required: false })
  async list(@Query() q: ListAssetsQuery) {
    const rows = await this.prisma.asset3D.findMany({
      where: { status: q.status ?? AssetStatus.ADMIN_REVIEW },
      orderBy: { createdAt: 'asc' },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            slug: true,
            width: true,
            depth: true,
            height: true,
            vendor: { select: { id: true, companyName: true } },
          },
        },
      },
    });
    return rows;
  }

  @Post(':id/approve')
  @ApiOperation({ summary: 'Approve a version under review: it becomes VALIDATED and the product’s current model' })
  async approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    const asset = await this.underReview(id);
    const [, updated] = await this.prisma.$transaction([
      this.prisma.asset3D.updateMany({ where: { productId: asset.productId, id: { not: asset.id } }, data: { isCurrent: false } }),
      this.prisma.asset3D.update({
        where: { id: asset.id },
        data: {
          status: AssetStatus.VALIDATED,
          isCurrent: true,
          rejectionReason: null,
          reviewedAt: new Date(),
          reviewedById: admin.id,
        },
      }),
    ]);
    return updated;
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject a version under review with a reason shown to the vendor' })
  async reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectAssetDto, @CurrentUser() admin: AuthUser) {
    const asset = await this.underReview(id);
    return this.prisma.asset3D.update({
      where: { id: asset.id },
      data: {
        status: AssetStatus.REJECTED,
        isCurrent: false,
        rejectionReason: dto.reason.trim(),
        reviewedAt: new Date(),
        reviewedById: admin.id,
      },
    });
  }

  private async underReview(id: string) {
    const asset = await this.prisma.asset3D.findUnique({ where: { id } });
    if (!asset) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
    if (asset.status !== AssetStatus.ADMIN_REVIEW) {
      throw new ConflictException({ code: 'ASSET_NOT_IN_REVIEW', message: 'This version is not waiting for review.' });
    }
    return asset;
  }
}
