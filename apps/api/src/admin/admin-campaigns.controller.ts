import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CampaignStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class ReviewNoteDto {
  @ApiProperty({ maxLength: 500, description: 'Shown to the vendor; required when rejecting.' })
  @IsString()
  @Length(3, 500)
  note!: string;
}

/** V17: Editor's Pick campaigns wait here for the team's decision. The admin console screen comes with the admin phases. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/campaigns')
export class AdminCampaignsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Campaigns waiting for review, oldest first' })
  list() {
    return this.prisma.campaign.findMany({
      where: { status: CampaignStatus.PENDING_REVIEW },
      orderBy: { updatedAt: 'asc' },
      include: {
        vendor: { select: { id: true, companyName: true } },
        products: { include: { product: { select: { id: true, name: true, slug: true } } } },
      },
    });
  }

  @Post(':id/approve')
  @ApiOperation({ summary: 'Approve: the campaign is scheduled' })
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser, @Body() dto: Partial<ReviewNoteDto>) {
    return this.decide(id, CampaignStatus.SCHEDULED, admin, dto.note);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject with a note; the vendor can edit and resubmit' })
  reject(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser, @Body() dto: ReviewNoteDto) {
    return this.decide(id, CampaignStatus.REJECTED, admin, dto.note);
  }

  private async decide(id: string, status: CampaignStatus, admin: AuthUser, note?: string) {
    const campaign = await this.prisma.campaign.findUnique({ where: { id } });
    if (!campaign) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Campaign not found.' });
    if (campaign.status !== CampaignStatus.PENDING_REVIEW) {
      throw new ConflictException({ code: 'CAMPAIGN_TRANSITION', message: `A ${campaign.status} campaign cannot be reviewed.` });
    }
    return this.prisma.campaign.update({
      where: { id },
      data: { status, adminNote: note?.trim() || null, reviewedAt: new Date(), reviewedById: admin.id },
    });
  }
}
