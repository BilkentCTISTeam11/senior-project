import { ApiProperty } from '@nestjs/swagger';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { CostSummary, ValidationResult } from '@keyif/scene-engine';
import { CapabilityClass, RoomSource } from '../../generated/prisma/client';
import type { RoomView } from '../rooms.service';
import type { DesignSaveResult, DesignView } from '../designs.service';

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
  @ApiProperty() designCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class DesignResponse implements DesignView {
  @ApiProperty() id!: string;
  @ApiProperty() roomId!: string;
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
