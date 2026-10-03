import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { AssetStatus, type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class RejectAssetDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the vendor.' })
  @IsString()
  @Length(3, 500)
  reason!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class ListAssetsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: AssetStatus, default: AssetStatus.ADMIN_REVIEW })
  @IsOptional()
  @IsEnum(AssetStatus)
  status?: AssetStatus;

  @ApiPropertyOptional({ description: "Only this vendor's products" })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

const NOT_IN_REVIEW = { code: 'ASSET_NOT_IN_REVIEW', message: 'This version is not waiting for review.' };

/**
 * V26 [FR-AST-01/02]: vendor-uploaded scans that passed the automatic checks wait here for a decision.
 * Approving publishes the version as the product's current model; rejecting sends the reason back to the vendor.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/assets')
export class AdminAssetsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Asset versions by status (default: waiting for admin review), oldest first' })
  async list(@Query() query: ListAssetsQuery) {
    const where: Prisma.Asset3DWhereInput = {
      status: query.status ?? AssetStatus.ADMIN_REVIEW,
      ...(query.vendorId ? { product: { vendorId: query.vendorId } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.asset3D.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...pageArgs(query),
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
      }),
      this.prisma.asset3D.count({ where }),
    ]);
    return paged(rows, total, query);
  }

  @Post(':id/approve')
  @ApiOperation({ summary: 'Approve a version under review: it becomes VALIDATED and the product’s current model' })
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await this.claim(tx, id, { status: AssetStatus.VALIDATED, isCurrent: true, rejectionReason: null, reviewedAt: new Date(), reviewedById: admin.id });
      const asset = await tx.asset3D.findUniqueOrThrow({ where: { id }, include: { product: { select: { name: true } } } });
      await tx.asset3D.updateMany({ where: { productId: asset.productId, id: { not: id } }, data: { isCurrent: false } });
      await this.audit.record(
        { actorId: admin.id, action: 'asset.approve', targetType: 'asset', targetId: id, targetLabel: `${asset.product.name} · v${asset.version}`, metadata: { productId: asset.productId } },
        tx,
      );
      const { product: _product, ...row } = asset;
      return row;
    });
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject a version under review with a reason shown to the vendor' })
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectAssetDto, @CurrentUser() admin: AuthUser) {
    const reason = dto.reason.trim();
    return this.prisma.$transaction(async (tx) => {
      await this.claim(tx, id, { status: AssetStatus.REJECTED, isCurrent: false, rejectionReason: reason, reviewedAt: new Date(), reviewedById: admin.id });
      const asset = await tx.asset3D.findUniqueOrThrow({ where: { id }, include: { product: { select: { name: true } } } });
      await this.audit.record(
        { actorId: admin.id, action: 'asset.reject', targetType: 'asset', targetId: id, targetLabel: `${asset.product.name} · v${asset.version}`, reasonCode: dto.reasonCode, note: reason, metadata: { productId: asset.productId } },
        tx,
      );
      const { product: _product, ...row } = asset;
      return row;
    });
  }

  private async claim(tx: Prisma.TransactionClient, id: string, data: Prisma.Asset3DUpdateManyMutationInput) {
    const claimed = await tx.asset3D.updateMany({ where: { id, status: AssetStatus.ADMIN_REVIEW }, data });
    if (claimed.count === 0) {
      throw claimLost((await tx.asset3D.count({ where: { id } })) > 0, NOT_IN_REVIEW, 'Asset not found.');
    }
  }
}
