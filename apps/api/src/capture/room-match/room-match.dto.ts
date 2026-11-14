import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';
import { DECISION_STATES, PRODUCT_ID_RE, type DecisionState } from './room-match-decisions';

/** M9-4 P1c (spec 2.2): the claim of the automatic apply on a fresh design. */
export class MatchApplyDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() designId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() runId!: string;
  @ApiProperty({ description: 'The design version the editor loaded; the claim only succeeds while it is still the stored one.' }) @IsInt() @Min(1) @Max(2_147_483_647) designVersion!: number;
  @ApiProperty({ format: 'uuid', description: 'Client nonce: the same value on a retry makes the claim idempotent for its winner.' }) @IsUUID() applyId!: string;
}

export class MatchApplyResponse {
  @ApiProperty() claimed!: true;
  @ApiProperty({ format: 'uuid' }) runId!: string;
  @ApiProperty({ format: 'uuid' }) applyId!: string;
}

export class MatchDecisionEntryDto {
  @ApiProperty({ description: 'A captured object of the room, a door or window by its proposal key `o-<openingId>` (P2), or a table/shelf item by its proposal key `s-<itemId>` (P3), named in the run\'s proposal.' }) @IsString() @Matches(/^(?!__proto__$|constructor$|prototype$)[\w-]{1,64}$/) capturedId!: string;
  @ApiProperty({ enum: DECISION_STATES, description: 'A hidden box is read from the scene, not recorded here.' }) @IsIn(DECISION_STATES as unknown as string[]) state!: DecisionState;
  @ApiPropertyOptional({ description: 'Only with `swapped`.' }) @IsOptional() @IsString() @Matches(PRODUCT_ID_RE) productId?: string;
  @ApiPropertyOptional({ description: 'Only with `answered`: one of the proposal entry\'s question options.' }) @IsOptional() @IsString() @Matches(/^[\w.-]{1,64}$/) answer?: string;
}

/** M9-4 P1c (spec 2.3): review state of a proposal for one design. */
export class MatchDecisionsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() designId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() runId!: string;
  @ApiProperty({ type: [MatchDecisionEntryDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(64) @ValidateNested({ each: true }) @Type(() => MatchDecisionEntryDto)
  entries!: MatchDecisionEntryDto[];
}
