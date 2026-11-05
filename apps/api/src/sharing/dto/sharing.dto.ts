import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, Max, Min, ValidateIf } from 'class-validator';
import { ProductBatchResponse } from '../../catalog/dto/product.response';
import { ConfigLineOptionsReadResponse, ConfigRevisionReadResponse } from '../../config-lines/config-lines.responses';
import { DesignFeaturesResponse } from '../../rooms/dto/room.response';

export class CreateShareDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 365, description: 'Omitted means no expiry.' })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(365)
  expiresInDays?: number;
}

export class ShareCreatedResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ description: '256-bit base64url token; returned only on creation.' })
  token!: string;
  @ApiProperty() url!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expiresAt!: string | null;
}

export class ShareListResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expiresAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) revokedAt!: string | null;
  @ApiProperty() active!: boolean;
}

export class InviteCreatedResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ description: '256-bit base64url code; returned only on creation.' }) code!: string;
  @ApiProperty() url!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}

export class InviteListResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) usedAt!: string | null;
  @ApiProperty() active!: boolean;
}

export class InvitePreviewResponse {
  @ApiProperty() designName!: string;
  @ApiProperty() roomName!: string;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}

export class InviteAcceptedResponse {
  @ApiProperty() roomId!: string;
  @ApiProperty() designId!: string;
}

export class PublicDesignResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'SceneDocument v1.' })
  scene!: Record<string, unknown>;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Authoritative scene-engine CostSummary.',
  })
  cost!: Record<string, unknown>;
}

export class PublicRoomResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() area!: number;
  @ApiProperty() ceilingHeight!: number;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Room geometry and finishes; excludes source, originClass and capturedObjects.',
  })
  document!: Record<string, unknown>;
}

export class PublicShareResponse {
  @ApiProperty({ type: PublicDesignResponse }) design!: PublicDesignResponse;
  @ApiProperty({ type: PublicRoomResponse }) room!: PublicRoomResponse;
  @ApiProperty({ type: ProductBatchResponse, isArray: true }) products!: ProductBatchResponse[];
  @ApiProperty({ type: ConfigRevisionReadResponse, isArray: true, description: 'CV3-01b: the revisions the shown configured modules pin.' })
  configRevisions!: ConfigRevisionReadResponse[];
  @ApiProperty({ type: ConfigLineOptionsReadResponse, isArray: true, description: 'CV3-01b: option catalogues of their lines: non-hidden entries plus the hidden ones the shown configs use.' })
  configLines!: ConfigLineOptionsReadResponse[];
  @ApiProperty({ type: DesignFeaturesResponse, description: 'CV3-01b-2: the gated features this environment offers (the share view lists configured modules only with customFurniture).' })
  features!: DesignFeaturesResponse;
}
