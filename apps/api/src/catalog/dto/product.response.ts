import { SurfaceSpecDto, OpeningSpecDto } from './surface-spec.dto';
import { ApiProperty } from '@nestjs/swagger';
import { AnchorType, AssetTier, FixtureType, ProductKind, VariantType } from '../../generated/prisma/client';
import { type ProductCard, type ProductPage } from '../products.service';

export class SurfaceSpecResponse extends SurfaceSpecDto {
  @ApiProperty({ type: String, nullable: true }) declare paintHex: string;
  @ApiProperty({ type: String, nullable: true }) declare paintCode: string;
  @ApiProperty({ type: Number, nullable: true }) declare coverageM2PerLitre: number;
  @ApiProperty({ type: Number }) declare coats: number;
  @ApiProperty({ type: String }) productId!: string;
  @ApiProperty({ type: String, nullable: true }) colorMapUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) normalMapUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) roughnessMapUrl!: string | null;
}
export class OpeningSpecResponse extends OpeningSpecDto {
  @ApiProperty({ type: String }) productId!: string;
}
type CardImage = ProductCard['images'][number];
type CardVendor = ProductCard['vendor'];
type CardCategory = ProductCard['category'];
type PageFacets = ProductPage['facets'];

export class ProductImageResponse implements CardImage {
  @ApiProperty({ type: String }) url!: string;
  @ApiProperty({ type: Number, nullable: true }) width!: number | null;
  @ApiProperty({ type: Number, nullable: true }) height!: number | null;
}

export class ProductVendorResponse implements CardVendor {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) companyName!: string;
}

export class ProductCategoryResponse implements CardCategory {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
}

export class ProductCardResponse implements ProductCard {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: Number }) price!: number;
  @ApiProperty({ type: String }) currency!: string;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) depth!: number;
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ enum: AnchorType }) anchorType!: string;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: ProductImageResponse, isArray: true }) images!: ProductImageResponse[];
  @ApiProperty({ type: Boolean }) has3d!: boolean;
  @ApiProperty({ type: Boolean }) isBundle!: boolean;
  @ApiProperty({ type: Number }) bundleItemCount!: number;
  @ApiProperty({ type: Number }) averageScore!: number;
  @ApiProperty({ type: Number }) reviewCount!: number;
  @ApiProperty({ type: ProductVendorResponse }) vendor!: ProductVendorResponse;
  @ApiProperty({ type: ProductCategoryResponse }) category!: ProductCategoryResponse;
}

export class ProductFacetsResponse implements PageFacets {
  @ApiProperty({ type: String, isArray: true }) colours!: string[];
  @ApiProperty({ type: String, isArray: true }) materials!: string[];
  @ApiProperty({ type: String, isArray: true }) styles!: string[];
  @ApiProperty({ type: String, isArray: true }) cities!: string[];
}

export class ProductPageResponse implements ProductPage {
  @ApiProperty({ type: ProductCardResponse, isArray: true }) items!: ProductCardResponse[];
  @ApiProperty({ type: Number }) page!: number;
  @ApiProperty({ type: Number }) pageSize!: number;
  @ApiProperty({ type: Number }) total!: number;
  @ApiProperty({ type: ProductFacetsResponse }) facets!: ProductFacetsResponse;
}

export class BatchVariantResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ enum: VariantType }) type!: VariantType;
  @ApiProperty({ type: String }) value!: string;
  @ApiProperty({ type: Number }) priceDelta!: number;
  @ApiProperty({ type: Boolean }) available!: boolean;
}

export class BatchAssetResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ enum: AssetTier }) tier!: AssetTier;
  @ApiProperty({ type: String, nullable: true }) glbUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) mobileGlbUrl!: string | null;
  @ApiProperty({ type: Object, nullable: true }) heightMap!: object | null;
  @ApiProperty({ type: Number, nullable: true }) boundsWidth!: number | null;
  @ApiProperty({ type: Number, nullable: true }) boundsDepth!: number | null;
  @ApiProperty({ type: Number, nullable: true }) boundsHeight!: number | null;
}

export class AssetVersionResponse {
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String, nullable: true }) glbUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) mobileGlbUrl!: string | null;
}

export class ProductBatchResponse {
  @ApiProperty({ enum: ProductKind }) kind!: ProductKind;
  @ApiProperty({ type: SurfaceSpecResponse, nullable: true }) surface!: SurfaceSpecResponse | null;
  @ApiProperty({ type: OpeningSpecResponse, nullable: true }) opening!: OpeningSpecResponse | null;
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: Number }) price!: number;
  @ApiProperty({ type: String }) currency!: string;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) depth!: number;
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ enum: AnchorType }) anchorType!: AnchorType;
  @ApiProperty({ enum: FixtureType }) fixtureType!: FixtureType;
  @ApiProperty({ type: String }) categorySlug!: string;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: Boolean }) available!: boolean;
  @ApiProperty({ type: ProductVendorResponse }) vendor!: ProductVendorResponse;
  @ApiProperty({ type: BatchVariantResponse, isArray: true }) variants!: BatchVariantResponse[];
  @ApiProperty({ type: BatchAssetResponse, nullable: true }) asset!: BatchAssetResponse | null;
  @ApiProperty({ type: AssetVersionResponse, isArray: true })
  assetVersions!: AssetVersionResponse[];
}

export class ProductDetailImageResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) url!: string;
  @ApiProperty({ type: Number, nullable: true }) width!: number | null;
  @ApiProperty({ type: Number, nullable: true }) height!: number | null;
}

export class ProductDetailVariantResponse extends BatchVariantResponse {
  @ApiProperty({ type: String }) productId!: string;
  @ApiProperty({ type: Number }) sortOrder!: number;
}

export class ProductDetailAssetResponse extends BatchAssetResponse {
  @ApiProperty({ type: String, nullable: true }) usdzUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: Number, nullable: true }) triangleCount!: number | null;
}

export class VendorLocationResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) address!: string;
  @ApiProperty({ type: String }) city!: string;
  @ApiProperty({ type: String, nullable: true }) district!: string | null;
  @ApiProperty({ type: Number, nullable: true }) latitude!: number | null;
  @ApiProperty({ type: Number, nullable: true }) longitude!: number | null;
}

export class ProductDetailVendorResponse extends ProductVendorResponse {
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ type: String, nullable: true }) websiteUrl!: string | null;
  @ApiProperty({ type: Number }) averageRating!: number;
  @ApiProperty({ type: Number }) ratingCount!: number;
  @ApiProperty({ type: VendorLocationResponse, isArray: true })
  locations!: VendorLocationResponse[];
}

export class CategoryParentResponse {
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
}

export class ProductDetailCategoryResponse extends ProductCategoryResponse {
  @ApiProperty({ type: CategoryParentResponse, nullable: true })
  parent!: CategoryParentResponse | null;
}

export class ProductDetailResponse {
  @ApiProperty({ enum: ProductKind }) kind!: ProductKind;
  @ApiProperty({ type: SurfaceSpecResponse, nullable: true }) surface!: SurfaceSpecResponse | null;
  @ApiProperty({ type: OpeningSpecResponse, nullable: true }) opening!: OpeningSpecResponse | null;
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) description!: string;
  @ApiProperty({ type: Number }) price!: number;
  @ApiProperty({ type: String }) currency!: string;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) depth!: number;
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ enum: AnchorType }) anchorType!: AnchorType;
  @ApiProperty({ enum: FixtureType }) fixtureType!: FixtureType;
  @ApiProperty({ type: String, isArray: true }) materials!: string[];
  @ApiProperty({ type: String, isArray: true }) colours!: string[];
  @ApiProperty({ type: String, isArray: true }) styleTags!: string[];
  @ApiProperty({ type: String, nullable: true }) externalUrl!: string | null;
  @ApiProperty({ type: Number }) averageScore!: number;
  @ApiProperty({ type: Number }) reviewCount!: number;
  @ApiProperty({ type: ProductDetailImageResponse, isArray: true })
  images!: ProductDetailImageResponse[];
  @ApiProperty({ type: ProductDetailVariantResponse, isArray: true })
  variants!: ProductDetailVariantResponse[];
  @ApiProperty({ type: ProductDetailAssetResponse, nullable: true })
  asset!: ProductDetailAssetResponse | null;
  @ApiProperty({ type: ProductDetailVendorResponse }) vendor!: ProductDetailVendorResponse;
  @ApiProperty({ type: ProductDetailCategoryResponse }) category!: ProductDetailCategoryResponse;
  @ApiProperty({ type: ProductCardResponse, isArray: true })
  otherFromVendor!: ProductCardResponse[];
}
