import { Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { CAPTURE_COMPLEXITIES, CAPTURE_PRECHECK_PHOTO_SLOTS, CAPTURE_PRECHECK_CONDITION_CODES, CAPTURE_REFLECTIVE, CAPTURE_ROUTES, CAPTURE_SCAN_BLOCKERS } from '@keyif/scene-schema';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { CapturePrecheckResponse } from '../capture-ai/capture-precheck.controller';
import { CapturePrecheckService } from '../capture-ai/capture-precheck.service';
import type { StoredPrecheck } from '../capture-ai/precheck-answer';
import { PRECHECK_SOURCES, type PrecheckSource } from '../capture-ai/precheck-prompt';
import { PRECHECK_HISTORY_DEFAULT, PRECHECK_HISTORY_MAX, type AdminPrecheck } from '../capture-ai/precheck-rules';
import { isObjectProduct } from '../catalog/object-product';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAreas } from './admin-access';

class PrecheckHistoryQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: PRECHECK_HISTORY_MAX, default: PRECHECK_HISTORY_DEFAULT })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(PRECHECK_HISTORY_MAX)
  limit?: number;
}

class AdminPrecheckRead implements StoredPrecheck {
  @ApiProperty({ enum: CAPTURE_ROUTES, description: 'The model\'s own route (the proposal after the blocker rule is `vendor.route`)' }) route!: StoredPrecheck['route'];
  @ApiProperty({ type: 'string', enum: [...CAPTURE_COMPLEXITIES], nullable: true }) complexity!: StoredPrecheck['complexity'];
  @ApiProperty({ type: 'string', enum: [...CAPTURE_REFLECTIVE], nullable: true }) reflective!: StoredPrecheck['reflective'];
  @ApiProperty({ type: 'array', items: { type: 'string', enum: [...CAPTURE_SCAN_BLOCKERS] } }) blockers!: StoredPrecheck['blockers'];
  @ApiProperty({ type: 'boolean', nullable: true, description: 'Whether the first photo is a straight view of the front' }) frontal!: boolean | null;
  @ApiProperty({ type: 'number', nullable: true, description: 'Width over height of the front face as read from the first photo' }) frontRatio!: number | null;
  @ApiProperty({ type: 'array', items: { type: 'string', enum: [...CAPTURE_PRECHECK_CONDITION_CODES] } }) conditions!: StoredPrecheck['conditions'];
  @ApiProperty({ type: 'array', items: { type: 'string', enum: [...CAPTURE_PRECHECK_PHOTO_SLOTS], nullable: true } }) photoSlots!: StoredPrecheck['photoSlots'];
}

class DeclaredRatios {
  @ApiProperty() widthOverHeight!: number;
  @ApiProperty() depthOverHeight!: number;
}

class AdminPrecheckItem implements AdminPrecheck {
  @ApiProperty({ type: 'string', format: 'uuid', nullable: true }) id!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', enum: [...PRECHECK_SOURCES], nullable: true, description: 'The stored source; null when it is not one of the list (never a default)' })
  source!: PrecheckSource | null;
  @ApiProperty() promptVersion!: string;
  @ApiProperty() model!: string;
  @ApiProperty({ type: AdminPrecheckRead, nullable: true, description: 'What the model read from the photos, as stored; null for a row that cannot be read back' })
  read!: StoredPrecheck | null;
  @ApiProperty({ type: CapturePrecheckResponse, nullable: true, description: 'What the vendor is told of this pre-check (the vendor projection itself), with the size declared now' })
  vendor!: AdminPrecheck['vendor'];
  @ApiProperty({ type: DeclaredRatios, nullable: true, description: 'The two declared ratios `read.frontRatio` is compared with now' })
  declaredRatios!: AdminPrecheck['declaredRatios'];
}

class DeclaredSizeDto {
  @ApiProperty() width!: number;
  @ApiProperty() depth!: number;
  @ApiProperty() height!: number;
}

export class AdminPrecheckHistoryResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ type: DeclaredSizeDto, description: 'The size declared now, in metres: what every `vendor.size` below was compared with' }) declared!: DeclaredSizeDto;
  @ApiProperty({ description: 'The bound applied; `prechecks` holds at most this many' }) limit!: number;
  @ApiProperty({ type: [AdminPrecheckItem], description: 'Newest first' }) prechecks!: AdminPrecheckItem[];
}

/**
 * OC-09 A3: a product's pre-check history for the reviewing admin: what the model read and what the vendor was told. Admins of
 * the catalog area only (read-only role included: it is a read and shows no photo). The model, the prompt version, the ratio
 * and the model's own route never reach a vendor: the vendor route (`vendor/products/:productId/capture-precheck`) is unchanged.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/products/:productId/capture-prechecks')
export class AdminCapturePrechecksController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly prechecks: CapturePrecheckService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'OC-09: the newest pre-checks of a product (newest first; `limit` 1–50, default 20): what the model read and what the vendor was told. Calls no model. 404 for an unknown or non-object product.' })
  @ApiOkResponse({ type: AdminPrecheckHistoryResponse })
  async history(@Param('productId', ParseUUIDPipe) productId: string, @Query() query: PrecheckHistoryQuery): Promise<AdminPrecheckHistoryResponse> {
    // A deleted product is still shown to an admin (its versions are): the history is the record of what the vendor was told.
    const product = await this.prisma.product.findUnique({ where: { id: productId }, select: { id: true, kind: true, width: true, depth: true, height: true } });
    if (!product || !isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
    const limit = Math.min(PRECHECK_HISTORY_MAX, Math.max(1, Math.trunc(query.limit ?? PRECHECK_HISTORY_DEFAULT)));
    const declared = { width: Number(product.width), depth: Number(product.depth), height: Number(product.height) };
    return { productId: product.id, declared, limit, prechecks: await this.prechecks.adminHistory({ id: product.id, ...declared }, limit) };
  }
}
