import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Empty request body; reserved for future locale support. */
export class ListingDraftDto {}

export class ListingDraftUsageDto {
  @ApiProperty() used!: number;
  @ApiProperty() limit!: number;
}

export class ListingDraftResponseDto {
  @ApiProperty() description!: string;
  @ApiProperty({ type: [String] }) colours!: string[];
  @ApiProperty({ type: [String] }) styleTags!: string[];
  @ApiProperty({ type: [String] }) materials!: string[];
  @ApiPropertyOptional() categoryNote?: string;
  @ApiProperty({ type: ListingDraftUsageDto }) usage!: ListingDraftUsageDto;
}
