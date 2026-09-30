import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseIntPipe, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsString, Length, MaxLength } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AppealStatus, Role, VendorStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { type AppealDocument } from '../vendor/vendor-appeals.controller';

class AppealDecisionDto {
  @ApiProperty({ maxLength: 500, description: 'Shown to the vendor.' })
  @IsString()
  @Length(3, 500)
  @MaxLength(500)
  note!: string;
}

/**
 * V30: the team's queue of account-decision appeals. Accepting an appeal reinstates the vendor (APPROVED);
 * rejecting keeps the decision. The admin console screens for this queue come with the admin phases.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/vendor-appeals')
export class AdminVendorAppealsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Appeals, oldest first (default: waiting for a decision)' })
  @ApiQuery({ name: 'status', enum: AppealStatus, required: false })
  list(@Query('status') status?: AppealStatus) {
    return this.prisma.vendorAppeal.findMany({
      where: { status: status ?? { in: [AppealStatus.SUBMITTED, AppealStatus.IN_REVIEW] } },
      orderBy: { submittedAt: 'asc' },
      include: { vendor: { select: { id: true, companyName: true, status: true, decisionReason: true, decidedAt: true } } },
    });
  }

  @Get(':id/documents/:index')
  @ApiOperation({ summary: 'A short-lived link to one of the appeal documents' })
  async documentLink(@Param('id', ParseUUIDPipe) id: string, @Param('index', ParseIntPipe) index: number) {
    const appeal = await this.find(id);
    const doc = (appeal.documents as unknown as AppealDocument[])[index];
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
    return { url: await this.storage.presignGet(doc.key), name: doc.name };
  }

  @Post(':id/review')
  @ApiOperation({ summary: 'Pick an appeal up: SUBMITTED → IN_REVIEW' })
  async review(@Param('id', ParseUUIDPipe) id: string) {
    const appeal = await this.find(id);
    if (appeal.status !== AppealStatus.SUBMITTED) this.transitionError(appeal.status, AppealStatus.IN_REVIEW);
    return this.prisma.vendorAppeal.update({ where: { id }, data: { status: AppealStatus.IN_REVIEW } });
  }

  @Post(':id/accept')
  @ApiOperation({ summary: 'Accept the appeal: the vendor account is approved again' })
  async accept(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AppealDecisionDto, @CurrentUser() admin: AuthUser) {
    const appeal = await this.find(id);
    if (appeal.status !== AppealStatus.SUBMITTED && appeal.status !== AppealStatus.IN_REVIEW) {
      this.transitionError(appeal.status, AppealStatus.ACCEPTED);
    }
    const now = new Date();
    const [updated] = await this.prisma.$transaction([
      this.prisma.vendorAppeal.update({
        where: { id },
        data: { status: AppealStatus.ACCEPTED, decisionNote: dto.note.trim(), decidedAt: now, decidedById: admin.id },
      }),
      this.prisma.vendorProfile.update({
        where: { id: appeal.vendorId },
        data: { status: VendorStatus.APPROVED, decisionReason: dto.note.trim(), decidedAt: now, decidedById: admin.id },
      }),
    ]);
    return updated;
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject the appeal; the account decision stands' })
  async reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AppealDecisionDto, @CurrentUser() admin: AuthUser) {
    const appeal = await this.find(id);
    if (appeal.status !== AppealStatus.SUBMITTED && appeal.status !== AppealStatus.IN_REVIEW) {
      this.transitionError(appeal.status, AppealStatus.REJECTED);
    }
    return this.prisma.vendorAppeal.update({
      where: { id },
      data: { status: AppealStatus.REJECTED, decisionNote: dto.note.trim(), decidedAt: new Date(), decidedById: admin.id },
    });
  }

  private async find(id: string) {
    const appeal = await this.prisma.vendorAppeal.findUnique({ where: { id } });
    if (!appeal) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Appeal not found.' });
    return appeal;
  }

  private transitionError(from: AppealStatus, to: AppealStatus): never {
    throw new ConflictException({ code: 'APPEAL_TRANSITION', message: `A ${from} appeal cannot become ${to}.` });
  }
}
