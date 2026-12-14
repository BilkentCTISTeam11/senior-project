import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/** PRO-V1-6 (docs/tasks/pro/PRO-V1-6-bulk-quote-request.md): bulk quote requests from a project. */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class QuotePreviewQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() homeDesignId!: string;
}

export class SendQuoteRequestDto {
  @ApiProperty({ format: 'uuid', description: 'A design set of a home linked to the project' })
  @IsUUID()
  homeDesignId!: string;
  @ApiPropertyOptional({
    maxLength: 1000,
    nullable: true,
    description: 'Added to every vendor message',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class QuoteItemResponse {
  @ApiProperty() productId!: string;
  @ApiProperty({ enum: ['product', 'surface'] }) kind!: 'product' | 'surface';
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty({ enum: ['PIECE', 'M2', 'LITRE'] }) unit!: 'PIECE' | 'M2' | 'LITRE';
  @ApiProperty() unitPrice!: number;
  @ApiProperty() total!: number;
}

export class QuoteRoomResponse {
  @ApiProperty() name!: string;
  @ApiProperty({ type: QuoteItemResponse, isArray: true }) items!: QuoteItemResponse[];
}

export class SkippedVendorResponse {
  @ApiProperty() vendorName!: string;
  @ApiProperty() itemCount!: number;
  @ApiProperty({
    enum: [
      'INQUIRY_DISABLED',
      'VENDOR_UNAVAILABLE',
      'DISPLAY_ONLY',
      'NO_QUOTABLE_ITEMS',
      'RECENTLY_REQUESTED',
      'TOO_MANY_VENDORS',
    ],
  })
  reason!:
    | 'INQUIRY_DISABLED'
    | 'VENDOR_UNAVAILABLE'
    | 'DISPLAY_ONLY'
    | 'NO_QUOTABLE_ITEMS'
    | 'RECENTLY_REQUESTED'
    | 'TOO_MANY_VENDORS';
}

export class QuotePreviewVendorResponse {
  @ApiProperty() vendorName!: string;
  @ApiProperty() itemCount!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ type: QuoteRoomResponse, isArray: true }) rooms!: QuoteRoomResponse[];
}

export class QuotePreviewResponse {
  @ApiProperty({ description: 'The requests would carry the professional label' })
  professional!: boolean;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: QuotePreviewVendorResponse, isArray: true, description: 'One request each' })
  vendors!: QuotePreviewVendorResponse[];
  @ApiProperty({ type: SkippedVendorResponse, isArray: true }) skipped!: SkippedVendorResponse[];
}

export class QuoteThreadResponse {
  @ApiProperty() threadId!: string;
  @ApiProperty() number!: number;
  @ApiProperty() vendorName!: string;
  @ApiProperty() vendorSlug!: string;
  @ApiProperty() itemCount!: number;
  @ApiProperty() total!: number;
  @ApiProperty() currency!: string;
  @ApiProperty() professional!: boolean;
  @ApiProperty({ enum: ['SENT', 'ANSWERED'] }) status!: 'SENT' | 'ANSWERED';
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) answeredAt!: string | null;
}

export class QuoteRequestResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: QuoteThreadResponse, isArray: true }) threads!: QuoteThreadResponse[];
  @ApiProperty({ type: SkippedVendorResponse, isArray: true }) skipped!: SkippedVendorResponse[];
}
