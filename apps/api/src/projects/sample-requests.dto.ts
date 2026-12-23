import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import { ProductKind, SampleOutcome } from '../generated/prisma/client';
import {
  lineKey,
  MAX_SAMPLES_PER_REQUEST,
  SAMPLE_REFUSALS,
  type SampleRefusal,
} from './sample-requests.rules';

/** PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md): sample requests of a client project. */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;
/** No control characters and no line or paragraph separators. */
const PLAIN = /^[^\p{Cc}\u2028\u2029]*$/u;
/** At least one letter or digit: a parcel label of blanks or invisible characters helps nobody. */
const LEGIBLE = /[\p{L}\p{N}]/u;

export class SampleLineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() productId!: string;
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'The chosen variant; without one the standard version',
  })
  @IsOptional()
  @IsUUID()
  variantId?: string | null;
}

export class PreviewSampleRequestDto {
  @ApiProperty({
    type: SampleLineDto,
    isArray: true,
    minItems: 1,
    maxItems: MAX_SAMPLES_PER_REQUEST,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SAMPLES_PER_REQUEST)
  @ArrayUnique((l: SampleLineDto) =>
    lineKey({ productId: l?.productId ?? null, variantId: l?.variantId ?? null }),
  )
  @ValidateNested({ each: true })
  @Type(() => SampleLineDto)
  items!: SampleLineDto[];
}

/** Personal data: shown only to the vendors that receive the request, deleted when their part closes. Never log it. */
export class SampleAddressDto {
  @ApiProperty({ maxLength: 120 })
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  @Matches(PLAIN)
  @Matches(LEGIBLE)
  recipientName!: string;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 20 })
  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @Length(1, 20)
  @Matches(PLAIN)
  @Matches(LEGIBLE)
  phone?: string | null;
  @ApiProperty({ maxLength: 300 })
  @Transform(trim)
  @IsString()
  @Length(1, 300)
  @Matches(PLAIN)
  @Matches(LEGIBLE)
  addressLine!: string;
  @ApiProperty({ maxLength: 80 })
  @Transform(trim)
  @IsString()
  @Length(1, 80)
  @Matches(PLAIN)
  @Matches(LEGIBLE)
  district!: string;
  @ApiProperty({ maxLength: 80 })
  @Transform(trim)
  @IsString()
  @Length(1, 80)
  @Matches(PLAIN)
  @Matches(LEGIBLE)
  city!: string;
}

export class SendSampleRequestDto extends PreviewSampleRequestDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Made by the client. The same key returns the stored request instead of sending again; renew it whenever the list or the address changes.',
  })
  @IsUUID()
  requestKey!: string;
  @ApiProperty({ type: SampleAddressDto })
  @IsObject()
  @ValidateNested()
  @Type(() => SampleAddressDto)
  address!: SampleAddressDto;
  @ApiProperty({ description: 'Version of the text about the delivery address the form showed' })
  @IsInt()
  noticeVersion!: number;
}

export class SampleItemResponse {
  @ApiProperty({ type: String, nullable: true, description: 'Null once the product is gone' })
  productId!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantId!: string | null;
  @ApiProperty() productName!: string;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({ enum: ProductKind }) kind!: ProductKind;
}

export class RefusedSampleResponse {
  @ApiProperty() productId!: string;
  @ApiProperty({ type: String, nullable: true }) variantId!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null when the product is not public',
  })
  productName!: string | null;
  @ApiProperty({ type: String, nullable: true }) vendorName!: string | null;
  @ApiProperty({ enum: SAMPLE_REFUSALS }) reason!: SampleRefusal;
}

export class SamplePreviewVendorResponse {
  @ApiProperty() vendorName!: string;
  @ApiProperty() vendorSlug!: string;
  @ApiProperty({ type: SampleItemResponse, isArray: true }) items!: SampleItemResponse[];
}

export class SamplePreviewResponse {
  @ApiProperty({ description: 'The requests would carry the professional label' })
  professional!: boolean;
  @ApiProperty({
    type: SamplePreviewVendorResponse,
    isArray: true,
    description: 'One request each',
  })
  vendors!: SamplePreviewVendorResponse[];
  @ApiProperty({
    type: RefusedSampleResponse,
    isArray: true,
    description: 'While any is left, nothing can be sent',
  })
  refused!: RefusedSampleResponse[];
}

export class SamplePartResponse {
  @ApiProperty() id!: string;
  @ApiProperty() threadId!: string;
  @ApiProperty() vendorName!: string;
  @ApiProperty() vendorSlug!: string;
  @ApiProperty({
    description: 'False while the store is suspended: it cannot read the address or answer',
  })
  vendorAvailable!: boolean;
  @ApiProperty({ type: SampleItemResponse, isArray: true }) items!: SampleItemResponse[];
  @ApiProperty({
    format: 'date-time',
    description: 'An open request ends then and its address is deleted',
  })
  expiresAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) closedAt!: string | null;
  @ApiProperty({
    enum: SampleOutcome,
    enumName: 'SampleOutcome',
    nullable: true,
    description: 'Null while open',
  })
  outcome!: SampleOutcome | null;
}

/** Never holds the delivery address: the designer sees it only while typing it. */
export class SampleRequestResponse {
  @ApiProperty() id!: string;
  @ApiProperty() requestKey!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: SamplePartResponse, isArray: true, description: 'One per vendor' })
  parts!: SamplePartResponse[];
}

export class SentSampleRequestResponse extends SampleRequestResponse {
  @ApiProperty({
    description:
      'The key was used before: this is the stored request as it is now, and nothing was sent',
  })
  replayed!: boolean;
}
