import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { FAMILY_PICKER_AXES, type FamilyAxisName } from '../catalog/product-families';

/** The request value as sent: the global pipe's implicit conversion would turn `"false"` into `true` and `5` into `"5"`. */
const raw = (): PropertyDecorator => Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]);

/** Validated only when sent, and `null` is then a validation error (unlike `IsOptional`, which skips null). */
const present = (): PropertyDecorator => ValidateIf((_object, value) => value !== undefined);

/** Upper bound of a manual sort position; the importer numbers members from 0 and a family never exceeds 40 members. */
export const FAMILY_SORT_ORDER_MAX = 1000;

/**
 * CV2-05v-3c: the admin-only edit of one family member (owner answer Q2). Every field is optional but at least one must be
 * sent. `axis` is an allow-list of the picker axes (a `MOUNT` axis or any unknown value is a 400, never a database error);
 * `colourHex: null` clears the swatch colour. The product name is NOT touched by a label edit.
 */
export class UpdateFamilyMemberDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 40, description: 'Public option label (NFC, no control characters, unique within the family, case-insensitively).' })
  @present()
  @raw()
  @IsString()
  @MaxLength(200)
  label?: string;

  @ApiPropertyOptional({ enum: FAMILY_PICKER_AXES, description: 'Picker axes only; MOUNT and unknown values are refused.' })
  @present()
  @IsIn(FAMILY_PICKER_AXES)
  axis?: FamilyAxisName;

  @ApiPropertyOptional({ type: String, nullable: true, pattern: '^#[0-9a-fA-F]{6}$', description: 'Swatch colour #rrggbb, only for axes that carry a colour; null clears it.' })
  @IsOptional()
  @raw()
  @IsString()
  @MaxLength(16)
  colourHex?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: FAMILY_SORT_ORDER_MAX })
  @present()
  @raw()
  @IsInt()
  @Min(0)
  @Max(FAMILY_SORT_ORDER_MAX)
  sortOrder?: number;

  @ApiPropertyOptional({ description: 'true makes this the family default (the previous default is cleared in the same transaction); false is refused for the current default.' })
  @present()
  @raw()
  @IsBoolean()
  isDefault?: boolean;
}

export class AdminFamilyMemberResponse {
  @ApiProperty({ type: String, description: 'The member product id.' }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String, description: 'The product name (a creation-time snapshot; a label edit does not change it).' }) name!: string;
  @ApiProperty({ type: String }) label!: string;
  @ApiProperty({ enum: FAMILY_PICKER_AXES }) axis!: FamilyAxisName;
  @ApiProperty({ type: String, nullable: true }) colourHex!: string | null;
  @ApiProperty({ type: Boolean }) isDefault!: boolean;
  @ApiProperty({ type: Number }) sortOrder!: number;
  @ApiProperty({ enum: ['DRAFT', 'ACTIVE', 'INACTIVE', 'DELETED'] }) status!: 'DRAFT' | 'ACTIVE' | 'INACTIVE' | 'DELETED';
  @ApiProperty({ type: Boolean }) takenDown!: boolean;
  @ApiProperty({ type: Boolean, description: 'Publicly visible: ACTIVE, not deleted, not taken down.' }) visible!: boolean;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
}

export class AdminFamilyResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ enum: FAMILY_PICKER_AXES, description: 'Union of the axes of the family members.' }) axis!: FamilyAxisName;
  @ApiProperty({ type: Number, description: 'Members that customers can see; a family needs two to be shown as one.' }) visibleCount!: number;
  @ApiProperty({ type: [AdminFamilyMemberResponse], description: 'Every member, hidden and deleted ones included.' }) members!: AdminFamilyMemberResponse[];
}
