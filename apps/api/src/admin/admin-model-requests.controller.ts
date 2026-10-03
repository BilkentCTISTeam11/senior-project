import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { ModelRequestStatus, type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class UpdateModelRequestDto {
  @ApiProperty({ enum: [ModelRequestStatus.IN_PROGRESS, ModelRequestStatus.DELIVERED, ModelRequestStatus.REJECTED] })
  @IsEnum(ModelRequestStatus)
  status!: ModelRequestStatus;

  @ApiPropertyOptional({ maxLength: 1000, description: 'Shown to the vendor; required when rejecting.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  adminNote?: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class ListModelRequestsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: ModelRequestStatus, description: 'Default: open requests (SUBMITTED + IN_PROGRESS)' })
  @IsOptional()
  @IsEnum(ModelRequestStatus)
  status?: ModelRequestStatus;

  @ApiPropertyOptional({ description: "Only this vendor's requests" })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

/** Which states a request may come from to reach each target state. */
const FROM: Record<ModelRequestStatus, ModelRequestStatus[]> = {
  SUBMITTED: [],
  IN_PROGRESS: ['SUBMITTED'],
  DELIVERED: ['IN_PROGRESS'],
  REJECTED: ['SUBMITTED', 'IN_PROGRESS'],
};

/**
 * V31: the team's queue of Tier 1 model requests: SUBMITTED → IN_PROGRESS → DELIVERED, or REJECTED with a note
 * (a rejected request does not count against the vendor's quota).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/model-requests')
export class AdminModelRequestsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Model requests, oldest first (default: open ones)' })
  async list(@Query() query: ListModelRequestsQuery) {
    const where: Prisma.ModelRequestWhereInput = {
      status: query.status ?? { in: [ModelRequestStatus.SUBMITTED, ModelRequestStatus.IN_PROGRESS] },
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.modelRequest.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...pageArgs(query),
        include: {
          product: { select: { id: true, name: true, slug: true, width: true, depth: true, height: true } },
          vendor: { select: { id: true, companyName: true } },
        },
      }),
      this.prisma.modelRequest.count({ where }),
    ]);
    return paged(rows, total, query);
  }

  @Post(':id/status')
  @ApiOperation({ summary: 'Move a request forward: SUBMITTED → IN_PROGRESS → DELIVERED, or reject it with a note' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateModelRequestDto, @CurrentUser() admin: AuthUser) {
    const note = dto.adminNote?.trim() || null;
    if (dto.status === ModelRequestStatus.REJECTED && !note) {
      throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'Explain why the request is rejected.' });
    }
    const finished = dto.status === ModelRequestStatus.DELIVERED || dto.status === ModelRequestStatus.REJECTED;
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.modelRequest.updateMany({
        where: { id, status: { in: FROM[dto.status] } },
        data: { status: dto.status, ...(note ? { adminNote: note } : {}), resolvedAt: finished ? new Date() : null },
      });
      if (claimed.count === 0) {
        const current = await tx.modelRequest.findUnique({ where: { id }, select: { status: true } });
        throw claimLost(
          Boolean(current),
          { code: 'REQUEST_TRANSITION', message: `A ${current?.status ?? 'missing'} request cannot become ${dto.status}.` },
          'Request not found.',
        );
      }
      const row = await tx.modelRequest.findUniqueOrThrow({ where: { id }, include: { product: { select: { name: true } } } });
      await this.audit.record(
        { actorId: admin.id, action: `model_request.${dto.status.toLowerCase()}`, targetType: 'model_request', targetId: id, targetLabel: row.product.name, reasonCode: dto.reasonCode, note },
        tx,
      );
      const { product: _product, ...request } = row;
      return request;
    });
  }
}
