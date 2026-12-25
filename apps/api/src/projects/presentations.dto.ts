import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Length, MaxLength, Min, ValidateIf } from 'class-validator';
import { PresentationResponseKind } from '../generated/prisma/client';

/** PRO-V1-5 (docs/tasks/pro/PRO-V1-5-client-presentation.md): presentations and the client's answers. */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToUndefined = ({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() === '' ? undefined : trim({ value }));

/** The `meta` part of the multipart publish (its JSON shape; validated by zod in the service). */
export class PublishPresentationMetaDoc {
  @ApiProperty({ format: 'uuid' }) homeDesignId!: string;
  @ApiProperty({ minLength: 1, maxLength: 120 }) title!: string;
  @ApiPropertyOptional({ maxLength: 2000 }) note?: string;
  @ApiPropertyOptional({ type: String, isArray: true, description: 'The level name of each `plans` file, in order' }) planLevels?: string[];
  @ApiPropertyOptional({
    type: String, isArray: true, format: 'uuid', maxItems: 12, uniqueItems: true,
    description: 'PRO-V1-7b: stored renders of this project, in order; they come before the `renders` files, and there are at most 12 of both together',
  })
  renderIds?: string[];
}

export class PublishPresentationBodyDoc {
  @ApiProperty({ description: 'JSON of PublishPresentationMetaDoc: homeDesignId, title, note, planLevels, renderIds' }) meta!: string;
  @ApiPropertyOptional({ type: 'array', items: { type: 'string', format: 'binary' }, description: 'JPEG, PNG or WebP by content, at most 12 files of 10 MB and 40 megapixels' })
  renders?: unknown[];
  @ApiPropertyOptional({ type: 'array', items: { type: 'string', format: 'binary' }, description: 'SVG plan sheets, at most 8 files of 2 MB' })
  plans?: unknown[];
}

export class PresentationCommentResponse {
  @ApiProperty({ enum: PresentationResponseKind }) kind!: PresentationResponseKind;
  @ApiProperty() body!: string;
  @ApiProperty({ type: String, nullable: true }) authorName!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class PresentationItemFeedbackResponse {
  @ApiProperty() itemKey!: string;
  @ApiProperty({ type: String, nullable: true, enum: ['APPROVED', 'CHANGES_REQUESTED'], description: 'The latest approval or change request' })
  status!: 'APPROVED' | 'CHANGES_REQUESTED' | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) statusAt!: string | null;
  @ApiProperty({ type: PresentationCommentResponse, isArray: true, description: 'Answers with text, oldest first' })
  comments!: PresentationCommentResponse[];
}

export class PresentationItemResponse {
  @ApiProperty({ description: 'Stable within the version; the client answers with it' }) key!: string;
  @ApiProperty({ enum: ['product', 'surface'] }) kind!: 'product' | 'surface';
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty() vendorName!: string;
  @ApiProperty({ type: String, nullable: true }) imageUrl!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty({ enum: ['PIECE', 'M2', 'LITRE'] }) unit!: 'PIECE' | 'M2' | 'LITRE';
  @ApiProperty() unitPrice!: number;
  @ApiProperty() total!: number;
  @ApiPropertyOptional({ enum: [true], description: 'PRO-V1-8: an off-platform product: vendorName is empty; an empty name means the product was deleted (the client writes the label)' })
  external?: true;
  @ApiPropertyOptional({ enum: [true], description: 'PRO-V1-8: no price was given (unitPrice and total are 0): the client asks the designer' })
  priceMissing?: true;
  @ApiProperty({ type: String, nullable: true, enum: ['APPROVED', 'CHANGES_REQUESTED'] }) status!: 'APPROVED' | 'CHANGES_REQUESTED' | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) statusAt!: string | null;
  @ApiProperty({ type: PresentationCommentResponse, isArray: true }) comments!: PresentationCommentResponse[];
}

export class PresentationRoomResponse {
  @ApiProperty() name!: string;
  @ApiProperty() total!: number;
  @ApiProperty({ type: PresentationItemResponse, isArray: true }) items!: PresentationItemResponse[];
  @ApiProperty({ type: String, isArray: true, description: 'Configured modules and run lines: priced by quote only' }) quoteOnly!: string[];
}

export class PresentationRenderResponse {
  @ApiProperty() url!: string;
  @ApiProperty() width!: number;
  @ApiProperty() height!: number;
}

export class PresentationPlanResponse {
  @ApiProperty() level!: string;
  @ApiProperty() url!: string;
}

export class PresentationCountsResponse {
  @ApiProperty({ description: 'Items whose latest status is APPROVED' }) approved!: number;
  @ApiProperty({ description: 'Items whose latest status is CHANGES_REQUESTED' }) changesRequested!: number;
  @ApiProperty({ description: 'Answers with text' }) comments!: number;
}

export class PresentationSummaryResponse {
  @ApiProperty() version!: number;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty() homeName!: string;
  @ApiProperty() setName!: string;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ format: 'date-time' }) publishedAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) lastResponseAt!: string | null;
  @ApiProperty({ description: 'An answer came after the designer last opened this version' }) unseen!: boolean;
  @ApiProperty({ type: PresentationCountsResponse }) counts!: PresentationCountsResponse;
}

export class PresentationDetailResponse extends PresentationSummaryResponse {
  @ApiProperty() currency!: string;
  @ApiProperty() total!: number;
  @ApiPropertyOptional({ description: 'PRO-V1-8: pieces without a price, not in total; only when there are some' }) unpricedCount?: number;
  @ApiProperty({ type: PresentationRenderResponse, isArray: true }) renders!: PresentationRenderResponse[];
  @ApiProperty({ type: PresentationPlanResponse, isArray: true }) plans!: PresentationPlanResponse[];
  @ApiProperty({ type: PresentationRoomResponse, isArray: true }) rooms!: PresentationRoomResponse[];
  @ApiPropertyOptional({ description: 'PRO-V1-8, publish only: photos of off-platform products that could not be copied and are missing from this version; only when there are some' })
  photosLeftOut?: number;
  @ApiPropertyOptional({ description: 'PRO-V1-8, publish only: photos left out because the product belongs to another project than the home does now; only when there are some' })
  photosOtherProject?: number;
}

/** D6: what the client sees: the latest version, without the designer's seen marks. */
export class PublicPresentationResponse {
  @ApiProperty() version!: number;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty() homeName!: string;
  @ApiProperty() setName!: string;
  @ApiProperty({ format: 'date-time' }) publishedAt!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() total!: number;
  @ApiPropertyOptional({ description: 'PRO-V1-8: pieces without a price, not in total; only when there are some' }) unpricedCount?: number;
  @ApiProperty({ type: PresentationRenderResponse, isArray: true }) renders!: PresentationRenderResponse[];
  @ApiProperty({ type: PresentationPlanResponse, isArray: true }) plans!: PresentationPlanResponse[];
  @ApiProperty({ type: PresentationRoomResponse, isArray: true }) rooms!: PresentationRoomResponse[];
}

/** D7: one answer of the client on one item. */
export class PresentationRespondDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  version!: number;

  @ApiProperty({ minLength: 1, maxLength: 64 })
  @IsString()
  @Length(1, 64)
  itemKey!: string;

  @ApiProperty({ enum: PresentationResponseKind })
  @IsEnum(PresentationResponseKind)
  kind!: PresentationResponseKind;

  @ApiPropertyOptional({ maxLength: 1000, description: 'Required for COMMENT' })
  @IsOptional()
  @Transform(blankToUndefined)
  @ValidateIf((_o, v: unknown) => v !== undefined)
  @IsString()
  @MaxLength(1000)
  body?: string;

  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @Transform(blankToUndefined)
  @ValidateIf((_o, v: unknown) => v !== undefined)
  @IsString()
  @MaxLength(80)
  authorName?: string;
}
