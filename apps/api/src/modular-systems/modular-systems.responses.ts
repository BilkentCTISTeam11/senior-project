import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MODULAR_SYSTEM_KINDS, MODULAR_SYSTEM_STATUSES } from './modular-systems.dto';

/** MOD-1b §4–§5: typed success bodies of the modular system routes (OpenAPI and the generated client). */
const PRODUCT_STATUSES = ['DRAFT', 'ACTIVE', 'INACTIVE', 'DELETED'] as const;

export class ModularSystemResponse {
  @ApiProperty() id!: string;
  @ApiProperty() vendorId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: MODULAR_SYSTEM_KINDS }) kind!: string;
  @ApiProperty() categoryId!: string;
  @ApiProperty({ enum: MODULAR_SYSTEM_STATUSES }) status!: string;
  @ApiProperty({ type: Number, nullable: true, description: 'NULL only while DRAFT and before the first revision.' }) currentRev!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'The highest revision made current while ACTIVE; readers outside the admin area see revisions up to it only.' })
  publishedRev!: number | null;
  @ApiProperty({ description: 'Compare-and-set token of the admin writes.' }) contentVersion!: number;
  @ApiProperty({ type: Number, nullable: true }) moderatedVersion!: number | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ModularSystemSummaryResponse extends ModularSystemResponse {
  @ApiProperty() mappingCount!: number;
  @ApiProperty({ description: 'The vendor company name.' }) vendorName!: string;
}

export class ModularSystemPageResponse {
  @ApiProperty({ type: [ModularSystemSummaryResponse], description: 'Newest first.' }) items!: ModularSystemSummaryResponse[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}

export class ModularRevisionResponse {
  @ApiProperty() rev!: number;
  @ApiProperty() payloadVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'The payload, read with the schema of its payloadVersion.' }) payload!: Record<string, unknown>;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() createdById!: string;
}

export class ModularAdminRevisionResponse {
  @ApiProperty() rev!: number;
  @ApiProperty() payloadVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true }) payload!: Record<string, unknown>;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class ModularRevisionListItemResponse {
  @ApiProperty() rev!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class ModularMappingProductResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Metres.' }) width!: number;
  @ApiProperty({ description: 'Metres.' }) depth!: number;
  @ApiProperty({ description: 'Metres.' }) height!: number;
  @ApiProperty({ enum: PRODUCT_STATUSES }) status!: string;
  @ApiProperty({ description: 'Product price (admin-only read, also for non-public products).' }) price!: number;
  @ApiProperty({ type: String, nullable: true, description: 'First product image.' }) thumbnailUrl!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Current validated asset.' }) glbUrl!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Current validated asset, mobile derivative.' }) mobileGlbUrl!: string | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true }) deletedAt!: string | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true }) takenDownAt!: string | null;
}

export class ModularMappingVariantResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() available!: boolean;
}

export class ModularCandidateMappedAtResponse {
  @ApiProperty() moduleKey!: string;
  @ApiProperty() finishKey!: string;
}

export class ModularCandidateResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: PRODUCT_STATUSES }) status!: string;
  @ApiProperty({ description: 'Metres.' }) width!: number;
  @ApiProperty({ description: 'Metres.' }) depth!: number;
  @ApiProperty() price!: number;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) glbUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) mobileGlbUrl!: string | null;
  @ApiProperty({ type: [ModularMappingVariantResponse] }) variants!: ModularMappingVariantResponse[];
  @ApiPropertyOptional({ type: ModularCandidateMappedAtResponse, description: 'Present when the product is mapped in this system (the first row, by module and finish).' })
  mappedAt?: ModularCandidateMappedAtResponse;
}

export class ModularCandidatePageResponse {
  @ApiProperty({ type: [ModularCandidateResponse], description: 'By name.' }) items!: ModularCandidateResponse[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}

export class ModularMappingRowResponse {
  @ApiProperty() moduleKey!: string;
  @ApiProperty() finishKey!: string;
  @ApiProperty() productId!: string;
  @ApiProperty({ type: String, nullable: true }) variantId!: string | null;
  @ApiProperty({ type: ModularMappingProductResponse }) product!: ModularMappingProductResponse;
  @ApiProperty({ type: ModularMappingVariantResponse, nullable: true }) variant!: ModularMappingVariantResponse | null;
}

export class ModularSystemDetailResponse extends ModularSystemResponse {
  @ApiProperty({ type: ModularRevisionResponse, nullable: true }) currentRevision!: ModularRevisionResponse | null;
  @ApiProperty({ type: [ModularRevisionListItemResponse], description: 'Newest first.' }) revisions!: ModularRevisionListItemResponse[];
  @ApiProperty({ type: [ModularMappingRowResponse], description: 'Rows of keys a later revision dropped stay listed (ignored by the palette).' })
  mapping!: ModularMappingRowResponse[];
}

export class ModularMappingWriteResponse extends ModularSystemResponse {
  @ApiProperty({ description: 'False when every entry already matched (no version bump, no audit row).' }) changed!: boolean;
}

export class ModularRevisionCreatedResponse {
  @ApiProperty() systemId!: string;
  @ApiProperty() currentRev!: number;
  @ApiProperty() contentVersion!: number;
}

// ───────────────────────── validate ─────────────────────────

export class ModularPresetModuleResponse {
  @ApiProperty() itemId!: string;
  @ApiProperty() moduleKey!: string;
  @ApiProperty({ description: 'Metres, preset laid out at the origin.' }) x!: number;
  @ApiProperty() z!: number;
  @ApiProperty({ description: 'Radians.' }) rotationY!: number;
  @ApiProperty({ description: 'Whether the module is mapped in the default finish.' }) mapped!: boolean;
}

export class ModularBoundsRectResponse {
  @ApiProperty() minX!: number;
  @ApiProperty() minZ!: number;
  @ApiProperty() maxX!: number;
  @ApiProperty() maxZ!: number;
}

export class ModularBoundsMemberResponse {
  @ApiProperty() itemId!: string;
  @ApiProperty() cx!: number;
  @ApiProperty() cz!: number;
  @ApiProperty() width!: number;
  @ApiProperty() depth!: number;
  @ApiProperty() rotationY!: number;
}

export class ModularBoundsResponse {
  @ApiProperty({ type: ModularBoundsRectResponse }) rect!: ModularBoundsRectResponse;
  @ApiProperty({ type: [ModularBoundsMemberResponse] }) members!: ModularBoundsMemberResponse[];
}

export class ModularPresetLayoutResponse {
  @ApiProperty() key!: string;
  @ApiProperty() ok!: boolean;
  @ApiProperty({ type: [String] }) reasons!: string[];
  @ApiProperty({ type: [ModularPresetModuleResponse] }) modules!: ModularPresetModuleResponse[];
  @ApiProperty({ type: ModularBoundsResponse, nullable: true }) bounds!: ModularBoundsResponse | null;
}

export class ModularFootprintDeltaResponse {
  @ApiProperty({ description: 'Product width minus module width, cm.' }) dw!: number;
  @ApiProperty({ description: 'Product depth minus module depth, cm.' }) dd!: number;
}

export class ModularCoverageCellResponse {
  @ApiProperty() moduleKey!: string;
  @ApiProperty() finishKey!: string;
  @ApiProperty({ enum: ['mapped', 'missing'] }) state!: string;
  @ApiPropertyOptional() productId?: string;
  @ApiPropertyOptional({ type: String, nullable: true }) variantId?: string | null;
  @ApiPropertyOptional() productName?: string;
  @ApiPropertyOptional({ type: ModularFootprintDeltaResponse, nullable: true }) footprintDeltaCm?: ModularFootprintDeltaResponse | null;
  @ApiPropertyOptional({ type: [String], description: 'footprint, category, vendor, deleted, hidden.' }) problems?: string[];
}

export class ModularRetiredRowResponse {
  @ApiProperty() moduleKey!: string;
  @ApiProperty() finishKey!: string;
  @ApiProperty() productId!: string;
  @ApiProperty({ type: String, nullable: true }) variantId!: string | null;
}

export class ModularValidateResponse {
  @ApiProperty() systemId!: string;
  @ApiProperty({ enum: MODULAR_SYSTEM_STATUSES }) status!: string;
  @ApiProperty({ type: Number, nullable: true }) currentRev!: number | null;
  @ApiProperty({ type: [String], description: 'validateModularRevPayload reasons of the current payload (`no-revision` without one).' }) issues!: string[];
  @ApiProperty({ type: [ModularPresetLayoutResponse] }) presets!: ModularPresetLayoutResponse[];
  @ApiProperty({ type: [ModularCoverageCellResponse], description: 'Module × finish of the current payload.' }) coverage!: ModularCoverageCellResponse[];
  @ApiProperty({ type: [ModularRetiredRowResponse], description: 'Mapping rows whose keys the current payload no longer has.' }) retired!: ModularRetiredRowResponse[];
}

// ───────────────────────── public reads ─────────────────────────

export class ModularPublicSystemResponse {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: MODULAR_SYSTEM_KINDS }) kind!: string;
  @ApiProperty() currentRev!: number;
}

export class ModularPublicProductResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() price!: number;
  @ApiProperty({ description: 'MOD-9a: catalogue width, metres.' }) width!: number;
  @ApiProperty({ description: 'MOD-9a: catalogue depth, metres.' }) depth!: number;
  @ApiProperty({ description: 'MOD-9a: catalogue height, metres (the configurator preview box height).' }) height!: number;
  @ApiProperty({ type: String, nullable: true }) thumbnail!: string | null;
  @ApiProperty({ type: String, nullable: true }) glb!: string | null;
  @ApiProperty({ type: String, nullable: true }) mobileGlb!: string | null;
}

export class ModularPublicVariantResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() priceDelta!: number;
  @ApiProperty({ description: 'Unavailable variants are listed (the configurator shows them disabled).' }) available!: boolean;
}

export class ModularPublicMappingResponse {
  @ApiProperty() moduleKey!: string;
  @ApiProperty() finishKey!: string;
  @ApiProperty({ type: ModularPublicProductResponse }) product!: ModularPublicProductResponse;
  @ApiProperty({ type: ModularPublicVariantResponse, nullable: true }) variant!: ModularPublicVariantResponse | null;
}

export class ModularPublicViewResponse {
  @ApiProperty({ type: ModularPublicSystemResponse }) system!: ModularPublicSystemResponse;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'The current revision payload (payloadVersion 1).' }) payload!: Record<string, unknown>;
  @ApiProperty({ type: [ModularPublicMappingResponse], description: 'Publicly visible products only.' }) mapping!: ModularPublicMappingResponse[];
}

export class ModularRevisionReadResponse {
  @ApiProperty() systemId!: string;
  @ApiProperty() rev!: number;
  @ApiProperty({ type: 'object', additionalProperties: true }) payload!: Record<string, unknown>;
}
