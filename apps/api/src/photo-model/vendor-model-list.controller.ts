import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { VendorScoped } from '../tenancy/tenant.guard';
import { PhotoModelService } from './photo-model.service';
import { PHOTO_MODEL_ENGINES, type PhotoModelEngine } from './run-state';
import { VENDOR_MODEL_STATES, type VendorModelState } from './vendor-model-list';
import { VendorModelListStore } from './vendor-model-list.store';
import { VENDOR_RUN_REASONS, VENDOR_RUN_STEPS, type VendorRunReason, type VendorRunStep } from './vendor-projection';

export const VENDOR_MODELS_PAGE_MAX = 50;
export const VENDOR_MODELS_PAGE = 20;
/** Per account and minute: a poll every 15 s on two devices, a product list and its product pages, with room. */
export const VENDOR_MODELS_PER_MINUTE = 60;

export class VendorModelsQuery {
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000)
  page?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: VENDOR_MODELS_PAGE_MAX, description: `Default ${VENDOR_MODELS_PAGE}` })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(VENDOR_MODELS_PAGE_MAX)
  pageSize?: number;

  @ApiPropertyOptional({ type: String, description: 'Comma-separated product ids (at most 50): only these, all on one page. An id that is not the vendor\'s gives no row.' })
  @IsOptional() @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.split(',') : value))
  @IsArray() @ArrayMaxSize(VENDOR_MODELS_PAGE_MAX) @IsUUID(undefined, { each: true })
  productIds?: string[];
}

class VendorModelResponse {
  @ApiProperty({ type: String, format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String }) productName!: string;
  @ApiProperty({ type: String, format: 'uuid' }) runId!: string;
  @ApiProperty({ enum: PHOTO_MODEL_ENGINES }) engine!: PhotoModelEngine;
  @ApiProperty({ enum: VENDOR_MODEL_STATES, description: 'The one state a list shows; the vendor\'s next step follows from it.' }) state!: VendorModelState;
  @ApiProperty({ enum: VENDOR_RUN_STEPS, nullable: true, type: String }) step!: VendorRunStep | null;
  @ApiProperty({ enum: VENDOR_RUN_REASONS, nullable: true, type: String, description: 'Why it ended, or why its last round failed while a version stands.' }) reason!: VendorRunReason | null;
  @ApiProperty({ type: 'integer', description: 'Open questions a READY model comes with; answering is optional.' }) openQuestions!: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true, description: 'When the round under way was sent; null when nothing is under way or no row says it.' }) roundStartedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) resumeAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true, description: 'When the run ended (failed, cancelled, expired, approved).' }) finishedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true, description: 'When its files are deleted at the latest; null once it ended.' }) expiresAt!: string | null;
  @ApiProperty({ type: 'integer', nullable: true, description: 'The newest rendered version.' }) versionN!: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'The route of that version\'s front render; private, to the product\'s vendor only. Null once the run ended.' }) renderPath!: string | null;
}

class VendorModelsResponse {
  @ApiProperty({ type: [VendorModelResponse] }) items!: VendorModelResponse[];
  @ApiProperty({ type: 'integer' }) total!: number;
  @ApiProperty({ type: 'integer' }) page!: number;
  @ApiProperty({ type: 'integer' }) pageSize!: number;
}

/** OC-37: the vendor's models across all products. The guards and the gate of the product's own read (`VendorPhotoModelController`). */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/photo-models')
export class VendorModelListController {
  constructor(private readonly photoModel: PhotoModelService, private readonly models: VendorModelListStore) {}

  @Get()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ThrottlePerUser(VENDOR_MODELS_PER_MINUTE, 60_000)
  @ApiOperation({
    summary:
      'The vendor\'s models from photos, one row per product (its live run, else its newest): first the runs that work or wait for the vendor, then the newest start. ' +
      'Never a sentence of the model, a score, an amount or a person. 503 PHOTO_MODEL_UNAVAILABLE; 403 PHOTO_MODEL_NOT_OPEN',
  })
  @ApiOkResponse({ type: VendorModelsResponse })
  async list(@VendorId() vendorId: string, @Query() query: VendorModelsQuery): Promise<VendorModelsResponse> {
    this.photoModel.assertOpen(vendorId, 'read');
    const { productIds } = query;
    // Asked by id, every match is on the one page.
    const page = productIds ? 1 : query.page ?? 1, pageSize = productIds ? VENDOR_MODELS_PAGE_MAX : query.pageSize ?? VENDOR_MODELS_PAGE;
    return { ...(await this.models.page({ vendorId, page, pageSize, ...(productIds ? { productIds } : {}) })), page, pageSize };
  }
}
