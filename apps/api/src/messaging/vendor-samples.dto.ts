import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { ProductKind, SampleOutcome } from '../generated/prisma/client';

/** PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md): a vendor's part of a sample request inside its conversation. */

export class CloseSampleDto {
  @ApiProperty({ enum: ['SENT', 'DECLINED'] })
  @IsIn(['SENT', 'DECLINED'])
  outcome!: 'SENT' | 'DECLINED';
}

export class SampleViewItemResponse {
  @ApiProperty({ type: String, nullable: true, description: 'Null once the product is gone' })
  productId!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantId!: string | null;
  @ApiProperty({ description: 'As it was when the sample was asked for' }) productName!: string;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The vendor’s stock code; always null for the customer',
  })
  sku!: string | null;
  @ApiProperty({ enum: ProductKind }) kind!: ProductKind;
}

export class SampleViewResponse {
  @ApiProperty({ type: SampleViewItemResponse, isArray: true }) items!: SampleViewItemResponse[];
  @ApiProperty({ format: 'date-time' }) requestedAt!: string;
  @ApiProperty({ format: 'date-time', description: 'The address is deleted then at the latest' })
  expiresAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) closedAt!: string | null;
  @ApiProperty({
    enum: SampleOutcome,
    enumName: 'SampleOutcome',
    nullable: true,
    description: 'Null while open',
  })
  outcome!: SampleOutcome | null;
  @ApiProperty({
    description: 'The vendor can read the address now (GET /vendor/inquiries/{id}/sample/address)',
  })
  hasAddress!: boolean;
}

/** Personal data. Only `VendorSamplesService.address` returns it. */
export class SampleAddressResponse {
  @ApiProperty() recipientName!: string;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty() addressLine!: string;
  @ApiProperty() district!: string;
  @ApiProperty() city!: string;
}
