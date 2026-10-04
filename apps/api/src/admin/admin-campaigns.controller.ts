import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { CampaignStatus, type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class ApproveCampaignDto {
  @ApiPropertyOptional({ minLength: 3, maxLength: 500, description: 'Optional note shown to the vendor.' })
  @IsOptional()
  @IsString()
  @Length(3, 500)
  note?: string;
}

class RejectCampaignDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the vendor.' })
  @IsString()
  @Length(3, 500)
  note!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class ListCampaignsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: CampaignStatus, default: CampaignStatus.PENDING_REVIEW })
  @IsOptional()
  @IsEnum(CampaignStatus)
  status?: CampaignStatus;

  @ApiPropertyOptional({ description: "Only this vendor's campaigns" })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

/** V17: Editor's Pick campaigns wait here for the team's decision (A13). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('vendors', 'content')
@Controller('admin/campaigns')
export class AdminCampaignsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Campaigns by status (default: waiting for review), oldest first' })
  async list(@Query() query: ListCampaignsQuery) {
    const where: Prisma.CampaignWhereInput = {
      status: query.status ?? CampaignStatus.PENDING_REVIEW,
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaign.findMany({
        where,
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        ...pageArgs(query),
        include: {
          vendor: { select: { id: true, companyName: true } },
          products: { include: { product: { select: { id: true, name: true, slug: true } } } },
        },
      }),
      this.prisma.campaign.count({ where }),
    ]);
    return paged(rows, total, query);
  }

  @Post(':id/approve')
  @ApiOperation({ summary: 'Approve: the campaign is scheduled' })
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser, @Body() dto: ApproveCampaignDto) {
    return this.decide(id, CampaignStatus.SCHEDULED, admin, dto.note);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject with a note; the vendor can edit and resubmit' })
  reject(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser, @Body() dto: RejectCampaignDto) {
    return this.decide(id, CampaignStatus.REJECTED, admin, dto.note, dto.reasonCode);
  }

  private decide(id: string, status: CampaignStatus, admin: AuthUser, note?: string, reasonCode?: ReasonCode) {
    const adminNote = note?.trim() || null;
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.campaign.updateMany({
        where: { id, status: CampaignStatus.PENDING_REVIEW },
        data: { status, adminNote, reviewedAt: new Date(), reviewedById: admin.id },
      });
      if (claimed.count === 0) {
        const current = await tx.campaign.findUnique({ where: { id }, select: { status: true } });
        throw claimLost(
          Boolean(current),
          { code: 'CAMPAIGN_TRANSITION', message: `A ${current?.status ?? 'missing'} campaign cannot be reviewed.` },
          'Campaign not found.',
        );
      }
      const campaign = await tx.campaign.findUniqueOrThrow({ where: { id } });
      await this.audit.record(
        { actorId: admin.id, action: status === CampaignStatus.SCHEDULED ? 'campaign.approve' : 'campaign.reject', targetType: 'campaign', targetId: id, targetLabel: campaign.name, reasonCode, note: adminNote },
        tx,
      );
      return campaign;
    });
  }
}
