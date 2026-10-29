import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { CaptureCheck, CaptureReport, CaptureStatus, CostSummary, ValidationResult } from '@keyif/scene-engine';
import { CapabilityClass, RoomSource } from '../../generated/prisma/client';
import type { RoomView } from '../rooms.service';
import type { DesignSaveResult, DesignView } from '../designs.service';

export class CaptureCheckTargetResponse {
  @ApiProperty({ enum: ['room', 'wall', 'opening', 'object', 'structure', 'raisedArea', 'ceilingArea'] }) kind!: CaptureCheck['target']['kind'];
  @ApiPropertyOptional() id?: string;
  @ApiPropertyOptional() index?: number;
}
export class CaptureCheckResponse implements CaptureCheck {
  @ApiProperty() key!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: ['INFO', 'ASK', 'REJECT'] }) severity!: CaptureCheck['severity'];
  @ApiProperty({ type: CaptureCheckTargetResponse }) target!: CaptureCheckTargetResponse;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } }) params!: Record<string, number>;
  @ApiProperty() fingerprint!: string;
  @ApiPropertyOptional({ format: 'date-time' }) confirmedAt?: string;
}
export class CaptureReportResponse implements CaptureReport {
  @ApiProperty({ enum: [1] }) version!: 1;
  @ApiProperty({ format: 'date-time' }) checkedAt!: string;
  @ApiProperty() rulesVersion!: number;
  @ApiProperty({ type: [CaptureCheckResponse], maxItems: 50 }) items!: CaptureCheckResponse[];
}

export class RoomResponse implements RoomView {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: RoomSource }) source!: RoomSource;
  @ApiProperty({ enum: CapabilityClass }) originClass!: CapabilityClass;
  @ApiProperty() isTemplate!: boolean;
  @ApiProperty({ type: String, nullable: true }) templateKey!: string | null;
  @ApiProperty() area!: number;
  @ApiProperty() ceilingHeight!: number;
  @ApiProperty({ type: 'object', additionalProperties: true }) document!: RoomDocument;
  @ApiProperty({ type: String, enum: ['PENDING', 'VALIDATED', 'NEEDS_USER', 'REJECTED'], nullable: true }) captureStatus!: CaptureStatus | null;
  @ApiPropertyOptional({ type: CaptureReportResponse, nullable: true, description: 'GET room detail only; at most 50 items, unconfirmed questions first.' }) captureReport?: CaptureReport | null;
  @ApiProperty() designCount!: number;
  @ApiProperty({ type: String, nullable: true, description: 'P3-0: home of the room; null for templates and legacy rooms without an owner.' }) homeId!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'P3-0: the room\'s space in its home.' }) spaceId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class DesignResponse implements DesignView {
  @ApiProperty() id!: string;
  @ApiProperty() roomId!: string;
  @ApiProperty({ type: String, nullable: true, description: 'P3-0: home of the room\'s space.' }) homeId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty() version!: number;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true }) scene!: SceneDocument;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ValidationResponse implements ValidationResult {
  @ApiProperty() ok!: boolean;
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) issues!: ValidationResult['issues'];
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) clearances!: ValidationResult['clearances'];
}

export class CostResponse implements CostSummary {
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) surfaceLines!: CostSummary['surfaceLines'];
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) lines!: CostSummary['lines'];
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) vendors!: CostSummary['vendors'];
  @ApiProperty() total!: number;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ type: [String] }) unpriced!: string[];
}

export class DesignSaveResponse extends DesignResponse implements DesignSaveResult {
  @ApiProperty({ type: ValidationResponse }) validation!: ValidationResponse;
  @ApiProperty({ type: CostResponse }) cost!: CostResponse;
}

export class DesignCheckResponse {
  @ApiProperty({ type: ValidationResponse }) validation!: ValidationResponse;
  @ApiProperty({ type: CostResponse }) cost!: CostResponse;
}
