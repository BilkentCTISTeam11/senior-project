import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator';
import { ModelRequestStatus, Role } from '../generated/prisma/client';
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
}

const NEXT: Record<ModelRequestStatus, ModelRequestStatus[]> = {
  SUBMITTED: ['IN_PROGRESS', 'REJECTED'],
  IN_PROGRESS: ['DELIVERED', 'REJECTED'],
  DELIVERED: [],
  REJECTED: [],
};

/**
 * V31: the team's queue of Tier 1 model requests. Delivering the model itself (attaching the GLB to the
 * product) belongs to the admin console; this controller only moves the request through its states.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/model-requests')
export class AdminModelRequestsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Model requests, oldest first (default: open ones)' })
  @ApiQuery({ name: 'status', enum: ModelRequestStatus, required: false })
  list(@Query('status') status?: ModelRequestStatus) {
    return this.prisma.modelRequest.findMany({
      where: status ? { status } : { status: { in: [ModelRequestStatus.SUBMITTED, ModelRequestStatus.IN_PROGRESS] } },
      orderBy: { createdAt: 'asc' },
      include: {
        product: { select: { id: true, name: true, slug: true, width: true, depth: true, height: true } },
        vendor: { select: { id: true, companyName: true } },
      },
    });
  }

  @Post(':id/status')
  @ApiOperation({ summary: 'Move a request forward: SUBMITTED → IN_PROGRESS → DELIVERED, or reject it with a note' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateModelRequestDto) {
    const row = await this.prisma.modelRequest.findUnique({ where: { id } });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Request not found.' });
    if (!NEXT[row.status].includes(dto.status)) {
      throw new ConflictException({ code: 'REQUEST_TRANSITION', message: `A ${row.status} request cannot become ${dto.status}.` });
    }
    if (dto.status === ModelRequestStatus.REJECTED && !dto.adminNote?.trim()) {
      throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'Explain why the request is rejected.' });
    }
    const finished = dto.status === ModelRequestStatus.DELIVERED || dto.status === ModelRequestStatus.REJECTED;
    return this.prisma.modelRequest.update({
      where: { id },
      data: {
        status: dto.status,
        adminNote: dto.adminNote?.trim() || row.adminNote,
        resolvedAt: finished ? new Date() : null,
      },
    });
  }
}
