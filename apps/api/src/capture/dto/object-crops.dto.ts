import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsUUID, Max, Min, ValidateNested } from 'class-validator';
import { CROP_KINDS, CROP_MAX_PER_OBJECT, CROP_MAX_PER_ROOM, GEN_MAX_PER_OBJECT, type CropKind } from '../object-crops';

export class ObjectCropStoredResponse {
  @ApiProperty({ format: 'uuid' }) objectRef!: string;
  @ApiProperty({ enum: CROP_KINDS }) kind!: CropKind;
  @ApiProperty({ minimum: 0, maximum: CROP_MAX_PER_OBJECT - 1, description: 'MATCH 0-7, GEN 0-3.' }) index!: number;
  @ApiProperty() sha256!: string;
  @ApiProperty() bytes!: number;
  @ApiProperty({ enum: ['stored', 'unchanged'], description: 'unchanged: the same sha256 was already stored at this index (an idempotent retry).' })
  status!: 'stored' | 'unchanged';
}

export class ObjectCropResponse {
  @ApiProperty({ format: 'uuid' }) objectRef!: string;
  @ApiProperty({ enum: CROP_KINDS }) kind!: CropKind;
  @ApiProperty() index!: number;
  @ApiProperty() sha256!: string;
  @ApiProperty() bytes!: number;
  @ApiProperty() width!: number;
  @ApiProperty() height!: number;
  @ApiProperty() azimuthBin!: number;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true }) meta!: Record<string, unknown> | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class ObjectCropListResponse {
  @ApiProperty({ type: [ObjectCropResponse] }) crops!: ObjectCropResponse[];
}

export class ObjectCropDeleteResponse {
  @ApiProperty() deleted!: number;
}

export class ObjectCropManifestCropDto {
  @ApiProperty({ enum: CROP_KINDS, required: false, default: 'MATCH' })
  @IsOptional() @IsIn(CROP_KINDS as unknown as string[])
  kind?: CropKind;

  @ApiProperty({ minimum: 0, maximum: CROP_MAX_PER_OBJECT - 1 })
  @IsInt() @Min(0) @Max(CROP_MAX_PER_OBJECT - 1)
  index!: number;

  @ApiProperty({ type: 'object', additionalProperties: true, description: 'Selection metadata from the phone manifest (at most 4 KB for MATCH, 8 KB for GEN).' })
  @IsObject()
  meta!: Record<string, unknown>;
}

export class ObjectCropManifestObjectDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() objectRef!: string;

  @ApiProperty({ type: [ObjectCropManifestCropDto] })
  @IsArray() @ArrayMaxSize(CROP_MAX_PER_OBJECT + GEN_MAX_PER_OBJECT) @ValidateNested({ each: true }) @Type(() => ObjectCropManifestCropDto)
  crops!: ObjectCropManifestCropDto[];
}

export class ObjectCropManifestDto {
  @ApiProperty({ type: [ObjectCropManifestObjectDto] })
  @IsArray() @ArrayMaxSize(CROP_MAX_PER_ROOM) @ValidateNested({ each: true }) @Type(() => ObjectCropManifestObjectDto)
  objects!: ObjectCropManifestObjectDto[];
}

export class ObjectCropManifestResponse {
  @ApiProperty({ description: 'Rows whose metadata was set; entries without a stored crop are skipped.' }) updated!: number;
}
