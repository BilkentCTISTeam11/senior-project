import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, ValidateIf } from 'class-validator';
import { MoodboardItemKind } from '../generated/prisma/client';

/** PRO-V1-24 (docs/tasks/pro/PRO-V1-24-moodboard.md section 6): the tiles of a project's moodboard. What a kind may hold is checked in the service. */

/** D1: an abuse guard, not a plan quota. */
export const MAX_BOARD_ITEMS = 60;

/** Every kind but a picture, which comes with its file. */
const ADDED_KINDS = [MoodboardItemKind.PRODUCT, MoodboardItemKind.EXTERNAL, MoodboardItemKind.COLOR, MoodboardItemKind.NOTE] as const;

const COLOR_HEX = /^#[0-9a-f]{6}$/;
const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value);
/** As it was sent: the implicit conversion of the validation makes true of the text "false". */
const asSent = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key];
const given = (_o: unknown, v: unknown) => v !== undefined;

class TileTextDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500, description: 'A note (1 to 500 characters, line breaks kept), the name of a colour (at most 60) or the caption of a picture (at most 120)' })
  @Transform(asSent)
  @IsOptional()
  @IsString()
  text?: string | null;
}

class TileFieldsDto extends TileTextDto {
  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid', description: 'PRODUCT: an available variant; null is the standard version' })
  @IsOptional()
  @IsUUID()
  variantId?: string | null;

  @ApiPropertyOptional({ pattern: '^#[0-9a-fA-F]{6}$', description: 'COLOR' })
  @Transform(lower)
  @ValidateIf(given)
  @Matches(COLOR_HEX)
  colorHex?: string;
}

export class AddMoodboardItemDto extends TileFieldsDto {
  @ApiProperty({ enum: ADDED_KINDS, description: 'Each kind takes its own fields only' })
  @IsIn(ADDED_KINDS)
  kind!: (typeof ADDED_KINDS)[number];

  @ApiPropertyOptional({ format: 'uuid', description: 'PRODUCT: a product or a material that is offered now' })
  @ValidateIf(given)
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'EXTERNAL: an off-platform product of this project' })
  @ValidateIf(given)
  @IsUUID()
  externalProductId?: string;
}

export class UpdateMoodboardItemDto extends TileFieldsDto {
  @ApiPropertyOptional({ description: 'Whether a published concept shows the tile' })
  @Transform(asSent)
  @ValidateIf(given)
  @IsBoolean()
  clientVisible?: boolean;
}

export class MoodboardOrderDto {
  @ApiProperty({ type: String, isArray: true, format: 'uuid', maxItems: MAX_BOARD_ITEMS, description: 'Every tile of the board once, in the new order' })
  @IsArray()
  @ArrayMaxSize(MAX_BOARD_ITEMS)
  @IsUUID(undefined, { each: true })
  ids!: string[];
}

export class UploadMoodboardPhotoDto extends TileTextDto {}

export class UploadMoodboardPhotoBodyDoc {
  @ApiProperty({ type: 'string', format: 'binary', description: 'JPEG, PNG or WebP by content, at most 10 MB and 40 megapixels' }) photo!: unknown;
  @ApiPropertyOptional({ maxLength: 120, description: 'The caption' }) text?: string;
}

export class MoodboardExternalProductResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) photoUrl!: string | null;
}

export class MoodboardPhotoResponse {
  @ApiProperty() url!: string;
  @ApiProperty({ description: 'Of the stored picture (longest side 1600 px at most)' }) width!: number;
  @ApiProperty() height!: number;
}

export class MoodboardItemResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: MoodboardItemKind, enumName: 'MoodboardItemKind' }) kind!: MoodboardItemKind;
  @ApiProperty({ description: 'Whether a published concept shows it; a note starts with false' }) clientVisible!: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'The note, the name of the colour or the caption' }) text!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'PRODUCT; null once the product is gone. Picture, price and availability: GET /products/batch' }) productId!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The name when it was added' }) productName!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Null is the standard version' }) variantId!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The name when it was chosen' }) variantName!: string | null;
  @ApiProperty({ type: MoodboardExternalProductResponse, nullable: true, description: 'EXTERNAL: the product as it is now' }) externalProduct!: MoodboardExternalProductResponse | null;
  @ApiProperty({ type: String, nullable: true, description: 'COLOR: #rrggbb, lower case' }) colorHex!: string | null;
  @ApiProperty({ type: MoodboardPhotoResponse, nullable: true, description: 'PHOTO' }) photo!: MoodboardPhotoResponse | null;
}

/** The answer of a read and of a new order: one shape, so the page can put either into its cache. */
export class MoodboardResponse {
  @ApiProperty({ type: MoodboardItemResponse, isArray: true, description: 'Every tile, in order' }) items!: MoodboardItemResponse[];
}
