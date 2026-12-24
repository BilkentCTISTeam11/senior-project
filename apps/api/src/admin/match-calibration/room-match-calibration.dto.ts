import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';

export const PRODUCT_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const OBJECT_ID = /^(?!__proto__$|constructor$|prototype$)[\w-]{1,64}$/;
export const VERSION = /^[A-Za-z0-9._-]{1,64}$/;
export const LABEL_INPUTS = ['SAME', 'SIMILAR', 'DIFFERENT', 'SKIP', 'CLEAR'] as const;

export class TasksQuery {
  @ApiPropertyOptional({ enum: ['open', 'done', 'skipped', 'all'], default: 'open' }) @IsOptional() @IsIn(['open', 'done', 'skipped', 'all']) state?: 'open' | 'done' | 'skipped' | 'all';
  @ApiPropertyOptional({ enum: ['photo', 'size'], default: 'photo', description: 'PHOTO-basis tasks by default; SIZE-basis tasks never count toward a threshold.' }) @IsOptional() @IsIn(['photo', 'size']) basis?: 'photo' | 'size';
  @ApiPropertyOptional() @IsOptional() @Matches(/^[a-z0-9_]{1,40}$/) family?: string;
  @ApiPropertyOptional({ description: 'The offset returned as `nextCursor`.' }) @IsOptional() @Matches(/^\d{1,6}$/) cursor?: string;
}

export class LabelEntryDto {
  @ApiProperty() @IsString() @Matches(PRODUCT_ID) productId!: string;
  @ApiProperty({ enum: LABEL_INPUTS, description: 'CLEAR removes the label (undo).' }) @IsIn(LABEL_INPUTS as unknown as string[]) label!: (typeof LABEL_INPUTS)[number];
}

export class PutLabelsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() runId!: string;
  @ApiProperty() @IsString() @Matches(OBJECT_ID) capturedId!: string;
  @ApiProperty({ type: [LabelEntryDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(3) @ValidateNested({ each: true }) @Type(() => LabelEntryDto) labels!: LabelEntryDto[];
}

export class CropUrlDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() runId!: string;
  @ApiProperty() @IsString() @Matches(OBJECT_ID) capturedId!: string;
  @ApiPropertyOptional({ minimum: 0, maximum: 7, default: 0 }) @IsOptional() @IsInt() @Min(0) @Max(7) index?: number;
}

export class VersionQuery {
  @ApiPropertyOptional({ description: 'Default: the current MATCHER_VERSION.' }) @IsOptional() @Matches(VERSION) matcherVersion?: string;
}

export class ExportQuery extends VersionQuery {
  @ApiPropertyOptional({ enum: ['csv', 'json'], default: 'csv' }) @IsOptional() @IsIn(['csv', 'json']) format?: 'csv' | 'json';
}

export class MatchThresholdProposeDto {
  @ApiProperty({ description: 'Must be the current MATCHER_VERSION.' }) @IsString() @Matches(VERSION) matcherVersion!: string;
}

export class ApproveDto {
  @ApiProperty({ description: 'The digest of the PROPOSED row the owner saw; the server compares it with the stored one and with a fresh derivation.' }) @IsString() @Matches(/^[0-9a-f]{64}$/) digest!: string;
  @ApiProperty({ description: 'Must be true: the explicit click.' }) @IsBoolean() confirm!: boolean;
  @ApiPropertyOptional({ description: 'true: the matcher reads this table and emits AUTO tiers for the owner\'s source accounts (the dialog says so). Absent or false: the approval is a record only.' }) @IsOptional() @IsBoolean() autoApply?: boolean;
}

export class LabelsSavedResponse {
  @ApiProperty() saved!: number;
  @ApiProperty() cleared!: number;
}

export class CropUrlResponse {
  @ApiProperty({ description: 'A presigned GET of one MATCH crop, valid 60 s. Never log or store it.' }) url!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty() index!: number;
  @ApiProperty() count!: number;
}
