import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsPositive, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateBy, ValidateNested,
} from 'class-validator';
import { AI_MODES, type AiMode } from '../../billing/catalogue';
import { PROPOSE_MODES, type ProposeMode } from './propose.types';
import { NOTE_LOCALES, type NoteLocale } from './stages/notes';
import { SEATING_INTENTS, type SeatingIntent } from './seating-group';
import { CANONICAL_DESTINATION_MAX, EXTRA_CONSTRAINTS_MAX, MOVE_ITEM_IDS_MAX, USER_REQUEST_MAX } from './targeted-move';
import { BRIEF_IMAGE_MAX_BASE64_LENGTH } from './brief-images';
import { PlanProposalSchema, type PlanProposal } from './plan-proposal';
import { CanonicalDestinationSchema, destinationInconsistency, COMPARATIVE_AMOUNTS, DISPLACEMENT_DIRECTIONS, DISPLACEMENT_FRAMES, type CanonicalDestination, type ComparativeAmount, type DisplacementDirection, type DisplacementFrame } from '@keyif/scene-engine';

export class PriceBandDto {
  @ApiProperty({ description: 'TRY, advisory lower bound' }) @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(0) min!: number;
  @ApiProperty({ description: 'TRY, hard ceiling for what the AI adds' }) @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(0) @Max(10_000_000) max!: number;
}

export class BriefImageDto {
  @ApiProperty({ enum: ['image/jpeg', 'image/png', 'image/webp'] })
  @IsIn(['image/jpeg', 'image/png', 'image/webp']) mediaType!: 'image/jpeg' | 'image/png' | 'image/webp';

  @ApiProperty({ description: 'Base64 image bytes only (no data URL); at most 4 MB decoded input.', maxLength: BRIEF_IMAGE_MAX_BASE64_LENGTH })
  @IsString() @MaxLength(BRIEF_IMAGE_MAX_BASE64_LENGTH) data!: string;
}

/** S1.3: the structured destination of a follow-up ("a bit more"), resolved by the chat tool from the last applied operation. */
export class DestinationHintDto {
  @ApiProperty({ enum: ['closer', 'farther', 'near', 'displacement'] }) @IsIn(['closer', 'farther', 'near', 'displacement']) kind!: 'closer' | 'farther' | 'near' | 'displacement';
  @ApiPropertyOptional({ description: 'Item id of the fixed reference (closer / farther / near, or a reference-frame displacement). Never one of moveItemIds.' })
  @IsOptional() @IsString() @Length(1, 128) referenceId?: string;
  @ApiPropertyOptional({ enum: DISPLACEMENT_DIRECTIONS }) @IsOptional() @IsIn(DISPLACEMENT_DIRECTIONS) direction?: DisplacementDirection;
  @ApiPropertyOptional({ enum: DISPLACEMENT_FRAMES }) @IsOptional() @IsIn(DISPLACEMENT_FRAMES) frame?: DisplacementFrame;
  @ApiPropertyOptional({ enum: COMPARATIVE_AMOUNTS }) @IsOptional() @IsIn(COMPARATIVE_AMOUNTS) amount?: ComparativeAmount;
  @ApiPropertyOptional({ description: 'Displacement only; instead of amount.' }) @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(0.001) @Max(100) distanceM?: number;
}

export class DesignProposeDto {
  @ApiProperty({ description: 'One per click; reused only for a network retry with exactly the same body.' })
  @IsString() @Matches(/^[\x21-\x7e]{1,128}$/) requestKey!: string;

  @ApiProperty({ description: 'Saved-design version the editor scene is based on (as in PUT /designs/:id).' })
  @IsInt() @Min(0) baseVersion!: number;

  @ApiProperty({ description: '1..2000 characters after normalisation (raw input up to 8000)' }) @IsString() @Length(1, 8000) brief!: string;

  @ApiPropertyOptional({ type: [BriefImageDto], maxItems: 10, description: 'Request-only inspiration photos; allowed in FULL_ROOM and PICK_ONLY. Never stored.' })
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => BriefImageDto) images?: BriefImageDto[];

  @ApiPropertyOptional({ description: 'Explicit consent to send photos to the AI provider; must be true when images are non-empty.' })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.imageConsent)
  @IsOptional() @IsBoolean() imageConsent?: boolean;

  @ApiPropertyOptional({ type: PriceBandDto, description: 'AI-14 F8: absent = no budget (the AI picks what fits the design best).' })
  @IsOptional() @ValidateNested() @Type(() => PriceBandDto) priceBand?: PriceBandDto;

  @ApiProperty({ enum: PROPOSE_MODES }) @IsIn(PROPOSE_MODES) mode!: ProposeMode;

  @ApiPropertyOptional({ description: 'RD-3: a short nonce the client sends when the user asks for another option on an unchanged FULL_ROOM brief. Part of the input hash (so a new requestKey is not replayed) and of the ranking seed; absent hashes exactly as before. 1..64 characters of A-Z a-z 0-9 _ -.' })
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{1,64}$/) variation?: string;

  @ApiPropertyOptional({ enum: AI_MODES, description: 'S6: AI mode (Hızlı/Otomatik/Dengeli/Güçlü); sets the credit price. Default auto. A mode the propose pipeline cannot run yet answers MODE_UNAVAILABLE.' })
  @IsOptional() @IsIn(AI_MODES) aiMode?: AiMode;

  @ApiPropertyOptional({ description: 'Consent to move the design\'s own items; only with mode PLACE_ONLY.' })
  @IsOptional() @IsBoolean() allowMoveManual?: boolean;

  @ApiPropertyOptional({ type: [String], description: 'Products the user chose (OBJECT, non-opening, non-bundle). A product id repeated N times asks for N of it (4 chairs = the same id four times); at most 12 in all.' })
  @IsOptional() @ArrayMaxSize(12) @IsUUID('all', { each: true }) pinnedProductIds?: string[];

  @ApiPropertyOptional({ description: 'The editor\'s current SceneDocument; absent means the saved scene.' })
  @IsOptional() @IsObject() scene?: Record<string, unknown>;
  @ApiPropertyOptional({ enum: NOTE_LOCALES, description: 'AI-15: language of the designer notes (the UI language); default tr.' })
  @IsOptional() @IsIn(NOTE_LOCALES) locale?: NoteLocale;
  @ApiPropertyOptional({ description: 'AI-20a: suggest changes to existing items (default true; ignored in PLACE_ONLY).' })
  @IsOptional() @IsBoolean() existingSuggestions?: boolean;
  @ApiPropertyOptional({ enum: ['different'], description: 'Ask for a different arrangement than the previous one.' })
  @IsOptional() @IsIn(['different']) arrangeVariant?: 'different';
  @ApiPropertyOptional({ enum: SEATING_INTENTS, description: 'AI-29: seating intent of a rearrange (auto = tv when a TV unit exists, else conversation). Read only with env AI_SEATING_GROUPS.' })
  @IsOptional() @IsIn(SEATING_INTENTS) seatingIntent?: SeatingIntent;
  @ApiPropertyOptional({ type: [String], description: 'AI-29: targeted rearrange. Ids of the design\'s own items the user named; only these (and items resting on them) may move, every other item stays fixed. Needs mode PLACE_ONLY and allowMoveManual.' })
  @IsOptional() @ArrayMinSize(1) @ArrayMaxSize(MOVE_ITEM_IDS_MAX) @ArrayUnique() @IsString({ each: true }) @Length(1, 128, { each: true }) moveItemIds?: string[];
  @ApiPropertyOptional({ description: 'AI-29: targeted rearrange reference. Id of the fixed item the requested movement is relative to (never one of moveItemIds). Needs moveItemIds.' })
  @IsOptional() @IsString() @Length(1, 128) moveReferenceItemId?: string;
  @ApiPropertyOptional({ type: [String], description: 'S1.2.1: the two fixed items of a "between" request ("between the sofa and the armchair"). Ids of items the user named, never in moveItemIds; two distinct ids. Needs moveItemIds. A single reference stays moveReferenceItemId.' })
  @IsOptional() @IsArray() @ArrayMinSize(2) @ArrayMaxSize(2) @ArrayUnique() @IsString({ each: true }) @Length(1, 128, { each: true }) moveReferenceItemIds?: string[];
  @ApiPropertyOptional({ type: DestinationHintDto, description: 'S1.3: the structured destination of a follow-up request ("a bit more"), derived from the last applied operation. Becomes an explicit destination clause for the moved items. Needs moveItemIds.' })
  @IsOptional() @ValidateNested() @Type(() => DestinationHintDto) destinationHint?: DestinationHintDto;
  @ApiPropertyOptional({ description: 'S1.4: the CANONICAL destination of a targeted move: 1 or 2 engine destination clauses (closer, farther, near, distance, displacement, between, facing, beside, against_wall, rotate) whose item ids are FIXED items of the design (never in moveItemIds). Positive authorisation for the moved items. Not together with destinationHint (the legacy one-clause spelling). Needs moveItemIds.' })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.canonicalDestination)
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(CANONICAL_DESTINATION_MAX)
  @ValidateBy({ name: 'canonicalDestination', validator: { validate: (value: unknown) => Array.isArray(value) && value.every((clause) => { const parsed = CanonicalDestinationSchema.safeParse(clause); return parsed.success && !destinationInconsistency(parsed.data); }) } })
  canonicalDestination?: CanonicalDestination[];
  @ApiPropertyOptional({ description: 'S1.4: the user\'s own chat message that asked for the move, verbatim (1..2000 characters). Read only by the deterministic veto checks (stop / keep / prohibition / quantity), never as an instruction. Needs moveItemIds.' })
  @IsOptional() @IsString() @Length(1, USER_REQUEST_MAX) userRequest?: string;
  @ApiPropertyOptional({ type: [String], description: 'S1.4: short phrases of spatial constraints the chat model could not express as a destination clause ("in the corner"). These are required even without canonicalDestination. Needs moveItemIds.' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(EXTRA_CONSTRAINTS_MAX) @IsString({ each: true }) @Length(1, 60, { each: true }) extraConstraints?: string[];
  @ApiPropertyOptional({ type: [String], description: 'S1.3: objects the user explicitly forbade moving ("do not move the chair"). Never in moveItemIds; locked anyway. The brief\'s "do not move" statements are then about these objects, not about the moved items.' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MOVE_ITEM_IDS_MAX) @ArrayUnique() @IsString({ each: true }) @Length(1, 128, { each: true }) keepItemIds?: string[];
  @ApiPropertyOptional({ description: 'S1.2: the camera\'s floor-projected look direction when the request was made, radians (the angle convention of an item\'s rotationY: forward = (sin t, cos t) in plan x/z; the viewer\'s right hand is (-cos t, sin t)). Only for a PLACE_ONLY targeted move with a view-relative direction ("a bit to the left"); without it that direction is reported unsupported, never guessed.' })
  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(-1000) @Max(1000) viewHeadingRad?: number;
  @ApiPropertyOptional({ description: 'S2.3: a coordinated multi-action plan proposal from a chat card (real item ids, structured destinations, an explicit mode per action; at most 8 actions). UNTRUSTED: the server rebuilds the whole authority (requirements, keep rows, prohibitions, scope, validation, binding) from this and the saved scene; any client-sent validation, authority, scope, binding or digest field is refused. Not together with moveItemIds / canonicalDestination / destinationHint / pinnedProductIds. Needs PLACE_ONLY with allowMoveManual and env AI_ACTION_PLAN_EXECUTOR.' })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.plan)
  @IsOptional() @IsObject()
  @ValidateBy({ name: 'planProposal', validator: { validate: (value: unknown) => PlanProposalSchema.safeParse(value).success } })
  plan?: PlanProposal;
}

export class AppliedDto {
  @ApiProperty({ description: 'Items the user kept when applying the proposal (0..200).' }) @IsInt() @Min(0) @Max(200) itemCount!: number;
  @ApiProperty({ description: 'TRY total of the applied selection (AI-20a: accepted suggestion deltas included, so it may be negative).' })
  @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(-10_000_000) @Max(10_000_000) totalTry!: number;
  @ApiPropertyOptional({ description: 'AI-20a: existing-item suggestions the review offered (0..200).' }) @IsOptional() @IsInt() @Min(0) @Max(200) suggestionsOffered?: number;
  @ApiPropertyOptional({ description: 'AI-20a: existing-item suggestions the user approved (0..200).' }) @IsOptional() @IsInt() @Min(0) @Max(200) suggestionsAccepted?: number;
}

export class AcceptDto {
  @ApiProperty() @IsString() @Matches(/^[\x21-\x7e]{1,128}$/) requestKey!: string;

  @ApiPropertyOptional({ type: AppliedDto, deprecated: true, description: 'S3.1: legacy client counts. Accepted for old clients and IGNORED: the server derives every count and total from the receipt and the saved scene.' })
  @IsOptional() @ValidateNested() @Type(() => AppliedDto) applied?: AppliedDto;

  @ApiPropertyOptional({ description: 'S3.1: the design version the editor holds right after the save that contains the applied proposal. Must equal the design version; absent or different is ACCEPT_STALE.' })
  @IsOptional() @IsInt() @Min(0) savedVersion?: number;

  @ApiPropertyOptional({ description: 'S3.1: true only when the user explicitly approved a PARTIAL proposal (a partial without it is ACCEPT_NOT_APPROVED).' })
  @IsOptional() @IsBoolean() approvedPartial?: boolean;
}

/** `POST /designs/:id/ai/alternatives`: authorised by the caller's stored proposal receipt only. */
export class AlternativesDto {
  @ApiProperty({ description: 'The key of a stored proposal of this user for this design.' })
  @IsString() @Matches(/^[\x21-\x7e]{1,128}$/) requestKey!: string;

  @ApiProperty({ description: 'A slot of that proposal; pinned slots (p1, p2...) are refused.' })
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,40}$/) slotId!: string;

  @ApiPropertyOptional({ type: [String], description: 'Product ids already shown; never returned again.' })
  @IsOptional() @ArrayMaxSize(40) @IsUUID('all', { each: true }) exclude?: string[];

  @ApiPropertyOptional({ description: 'TRY per-unit price cap (object and opening slots).' })
  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) @IsPositive() @Max(10_000_000) maxUnitPrice?: number;

  @ApiPropertyOptional({ description: '1..4, default 3' }) @IsOptional() @IsInt() @Min(1) @Max(4) limit?: number;
}
