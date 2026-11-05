import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CONFIG_LINE_KINDS, CONFIG_LINE_STATUSES, CONFIG_MODULE_TYPES } from './config-lines.dto';

/** CV3-01b review S5: typed success bodies of the admin config-line routes (OpenAPI and the generated client). */
const OWNER_KINDS = ['PLATFORM', 'VENDOR'] as const;
const ANCHORS = ['FLOOR', 'WALL', 'CEILING', 'SURFACE'] as const;
const PRODUCT_STATUSES = ['DRAFT', 'ACTIVE', 'INACTIVE', 'DELETED'] as const;

export class ConfigLineSummaryResponse {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: CONFIG_LINE_KINDS }) kind!: string;
  @ApiProperty({ enum: CONFIG_LINE_STATUSES }) status!: string;
  @ApiProperty({ enum: OWNER_KINDS }) ownerKind!: string;
  @ApiProperty() ownerVendorId!: string;
  @ApiProperty() contentVersion!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty() templateCount!: number;
}

export class ConfigLineResponse {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() ownerVendorId!: string;
  @ApiProperty({ enum: OWNER_KINDS }) ownerKind!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: CONFIG_LINE_KINDS }) kind!: string;
  @ApiProperty({ enum: CONFIG_LINE_STATUSES }) status!: string;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'Carcass defaults in metres.' }) carcassDefaults!: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'Option catalogue per finish kind.' }) options!: Record<string, unknown>;
  @ApiProperty() contentVersion!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ConfigTemplateProductResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ enum: PRODUCT_STATUSES }) status!: string;
  @ApiProperty() width!: number;
  @ApiProperty() height!: number;
  @ApiProperty() depth!: number;
  @ApiProperty({ enum: ANCHORS }) anchorType!: string;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true }) takenDownAt!: string | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true }) deletedAt!: string | null;
}

export class ConfigRevisionResponse {
  @ApiProperty() rev!: number;
  @ApiProperty() payloadVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'The payload, read with the schema of its payloadVersion.' }) payload!: Record<string, unknown>;
  @ApiProperty() createdById!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class ConfigLineTemplateResponse {
  @ApiProperty() productId!: string;
  @ApiProperty({ enum: CONFIG_MODULE_TYPES }) moduleType!: string;
  @ApiProperty() currentRev!: number;
  @ApiProperty({ type: ConfigTemplateProductResponse }) product!: ConfigTemplateProductResponse;
  @ApiProperty({ type: ConfigRevisionResponse }) currentRevision!: ConfigRevisionResponse;
}

export class ConfigLineDetailResponse extends ConfigLineResponse {
  @ApiProperty({ type: [ConfigLineTemplateResponse] }) templates!: ConfigLineTemplateResponse[];
}

export class ConfigTemplateCreatedResponse {
  @ApiProperty() productId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() lineId!: string;
  @ApiProperty({ enum: CONFIG_MODULE_TYPES }) moduleType!: string;
  @ApiProperty() currentRev!: number;
}

export class ConfigRevisionCreatedResponse {
  @ApiProperty() productId!: string;
  @ApiProperty() currentRev!: number;
  @ApiProperty({ description: 'The product (default configuration) width after this revision, metres.' }) width!: number;
  @ApiProperty() height!: number;
  @ApiProperty() depth!: number;
}

export class ConfigRevisionHistoryResponse {
  @ApiProperty() productId!: string;
  @ApiProperty() lineId!: string;
  @ApiProperty() currentRev!: number;
  @ApiProperty({ type: [ConfigRevisionResponse], description: 'Newest first.' }) items!: ConfigRevisionResponse[];
}

// ───────────────────────── editor and share reads (CV3-01b §5) ─────────────────────────

export class ConfigRevisionReadResponse {
  @ApiProperty() productId!: string;
  @ApiProperty() rev!: number;
  @ApiProperty() payloadVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'The stored payload; read it with the schema of its payloadVersion.' })
  payload!: Record<string, unknown>;
}

/** CV3-02a §8: a line's carcass defaults in metres, all six keys (frozen once the line leaves DRAFT). */
export class ConfigLineCarcassResponse {
  @ApiProperty({ description: 'Carcass panel thickness, metres.' }) panelT!: number;
  @ApiProperty({ description: 'Back panel thickness, metres.' }) backT!: number;
  @ApiProperty({ description: 'Plinth height; also the plinth height of kitchen runs of this line, metres.' }) plinthH!: number;
  @ApiProperty({ description: 'Worktop thickness, metres.' }) worktopT!: number;
  @ApiProperty({ description: 'Plinth toe recess from the front, metres.' }) toeRecess!: number;
  @ApiProperty({ description: 'Wall unit bottom above the floor, metres.' }) wallUnitBottom!: number;
}

export class ConfigLineOptionsReadResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['ACTIVE', 'HIDDEN'] }) status!: string;
  @ApiProperty() contentVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'Option catalogue per finish kind; hidden entries are included and flagged.' })
  options!: Record<string, unknown>;
  @ApiProperty({ type: ConfigLineCarcassResponse }) carcassDefaults!: ConfigLineCarcassResponse;
}

export class ConfigPaletteTemplateResponse {
  @ApiProperty() productId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ enum: CONFIG_MODULE_TYPES }) moduleType!: string;
  @ApiProperty({ enum: ANCHORS }) anchorType!: string;
  @ApiProperty() width!: number;
  @ApiProperty() height!: number;
  @ApiProperty() depth!: number;
  @ApiProperty() currentRev!: number;
  @ApiProperty() payloadVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true }) payload!: Record<string, unknown>;
}

export class ConfigLinePaletteResponse {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: CONFIG_LINE_KINDS }) kind!: string;
  @ApiProperty({ enum: ['ACTIVE'] }) status!: string;
  @ApiProperty() contentVersion!: number;
  @ApiProperty({ type: ConfigLineCarcassResponse }) carcassDefaults!: ConfigLineCarcassResponse;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'Option catalogue per finish kind, hidden entries left out.' })
  options!: Record<string, unknown>;
  @ApiProperty({ type: [ConfigPaletteTemplateResponse] }) templates!: ConfigPaletteTemplateResponse[];
}
