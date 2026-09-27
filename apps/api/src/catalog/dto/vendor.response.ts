import { ApiProperty } from '@nestjs/swagger';
import {
  ProductCardResponse,
  ProductVendorResponse,
  VendorLocationResponse,
} from './product.response';

export class PublicVendorLocationResponse extends VendorLocationResponse {
  @ApiProperty({ type: Date, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: Date, format: 'date-time' }) updatedAt!: Date;
}

export class VendorProfileResponse extends ProductVendorResponse {
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ type: String, nullable: true }) websiteUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) contactEmail!: string | null;
  @ApiProperty({ type: Number }) averageRating!: number;
  @ApiProperty({ type: Number }) ratingCount!: number;
  @ApiProperty({ type: Number }) productCount!: number;
  @ApiProperty({ type: PublicVendorLocationResponse, isArray: true })
  locations!: PublicVendorLocationResponse[];
  @ApiProperty({ type: ProductCardResponse, isArray: true }) products!: ProductCardResponse[];
}

export class MapVendorResponse extends ProductVendorResponse {
  @ApiProperty({ type: Number }) productCount!: number;
}

export class MapLocationResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) address!: string;
  @ApiProperty({ type: String }) city!: string;
  @ApiProperty({ type: String, nullable: true }) district!: string | null;
  @ApiProperty({ type: Number }) latitude!: number;
  @ApiProperty({ type: Number }) longitude!: number;
  @ApiProperty({ type: MapVendorResponse }) vendor!: MapVendorResponse;
}
