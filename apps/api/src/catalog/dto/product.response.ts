import { CurtainSpecDto, SurfaceSpecDto, OpeningSpecDto } from './surface-spec.dto';
import { ProductLightSpecResponse } from './light-profile.dto';
import { ParamSpecResponse } from './param-spec.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ConfigModuleTypeSchema } from '@keyif/scene-schema';
import { RECESS_PLACEMENT_REASONS, type RecessPlacementReason } from '@keyif/scene-engine';
import { AnchorType, AssetTier, CommerceFulfillmentMode, FamilyAxis, FixtureType, OpeningSlideMode, ProductKind, SurfacePriceUnit, VariantType } from '../../generated/prisma/client';
import { type FamilyChip, type FamilyMember, type FamilySwatch, type ProductCardFamily, type ProductFamilyDetail } from '../product-families.query';
import { type ProductModularSeries, type ProductModularSeriesFinish } from '../modular-series';
import { type ProductCard, type ProductCardModular, type ProductPage } from '../products.service';
import { type SetOffer } from '../set-offer';

export class SurfaceSpecResponse extends SurfaceSpecDto {
  @ApiProperty({ type: String, nullable: true }) declare paintHex: string;
  @ApiProperty({ type: String, nullable: true }) declare paintCode: string;
  @ApiProperty({ type: Number, nullable: true }) declare coverageM2PerLitre: number;
  @ApiProperty({ type: Number }) declare coats: number;
  @ApiProperty({ type: Number, nullable: true }) declare wastePct: number | null;
  @ApiProperty({ type: Number, nullable: true }) declare packM2: number | null;
  @ApiProperty({ type: String }) productId!: string;
  @ApiProperty({ type: String, nullable: true }) colorMapUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) normalMapUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) roughnessMapUrl!: string | null;
}
export class OpeningSpecResponse extends OpeningSpecDto {
  @ApiProperty({ type: String }) productId!: string;
  /** CV2-16g1b-1a-i: response only (the vendor DTO refuses it). Optional so a payload from before the column parses; null = IN_FRAME clearance. */
  @ApiPropertyOptional({ enum: OpeningSlideMode, enumName: 'OpeningSlideMode', nullable: true, description: 'SLIDING only: SURFACE (barn on a wall rail; clearWidth/clearHeight are the hole), POCKET (into the wall) or IN_FRAME. Written by the importer only.' })
  slideMode?: OpeningSlideMode | null;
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

const FAMILY_CHIPS = ['colour', 'text', 'photo'] as const satisfies readonly FamilyChip[];

export class FamilySwatchResponse implements FamilySwatch {
  @ApiProperty({ type: String }) productId!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String, description: 'Public Turkish option label.' }) label!: string;
  @ApiProperty({ enum: FamilyAxis, enumName: 'FamilyAxis' }) axis!: FamilyAxis;
  @ApiProperty({ type: String, nullable: true, description: 'Lowercase #rrggbb, only on colour-bearing axes.' }) colourHex!: string | null;
  @ApiProperty({ enum: FAMILY_CHIPS, description: 'colour dot, text chip, or the member own photo (ordinal label).' }) chip!: FamilyChip;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: Boolean, description: 'The member satisfies the whole current list predicate (visible = matches where there is none).' }) matches!: boolean;
  @ApiProperty({ type: Boolean, description: 'A current VALIDATED 3D model exists.' }) has3d!: boolean;
}

export class ProductCardFamilyResponse implements ProductCardFamily {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: Number, description: 'Visible picker members, this card product included.' }) memberCount!: number;
  @ApiProperty({ enum: FamilyAxis, enumName: 'FamilyAxis' }) axis!: FamilyAxis;
  @ApiPropertyOptional({ enum: ['ALL', 'EDITOR'], description: 'CV2-04g: where the option picker may appear; EDITOR = the size is chosen in the editor only. Absent (older API) means ALL.' }) pickerScope!: 'ALL' | 'EDITOR';
  @ApiProperty({ type: Number }) priceMin!: number;
  @ApiProperty({ type: Number }) priceMax!: number;
  @ApiProperty({ type: FamilySwatchResponse, isArray: true, description: 'This card product first, then sort order, at most 6.' }) swatches!: FamilySwatchResponse[];
}

export class FamilyMemberResponse extends FamilySwatchResponse implements FamilyMember {
  @ApiProperty({ type: Boolean }) selected!: boolean;
  @ApiProperty({ type: Boolean, description: 'false only for the requested row of the by-id route when it is inactive or taken down.' }) available!: boolean;
  @ApiProperty({ type: Number }) price!: number;
  @ApiProperty({ type: String }) currency!: string;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) depth!: number;
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ enum: AnchorType, enumName: 'AnchorType' }) anchorType!: AnchorType;
  @ApiProperty({ enum: AnchorType, enumName: 'AnchorType', isArray: true }) allowedAnchors!: AnchorType[];
}

export class ProductFamilyDetailResponse implements ProductFamilyDetail {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ enum: FamilyAxis, enumName: 'FamilyAxis' }) axis!: FamilyAxis;
  @ApiPropertyOptional({ enum: ['ALL', 'EDITOR'], description: 'CV2-04g: same value as the card family block.' }) pickerScope!: 'ALL' | 'EDITOR';
  @ApiProperty({ type: FamilyMemberResponse, isArray: true }) members!: FamilyMemberResponse[];
}

export class ProductModularResponse {
  @ApiProperty({ type: String }) systemId!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String, description: 'The system single name, shown as is in both locales.' }) name!: string;
}

export class ProductModularSeriesFinishResponse implements ProductModularSeriesFinish {
  @ApiProperty({ type: String }) key!: string;
  @ApiProperty({ type: String }) labelTr!: string;
  @ApiProperty({ type: String }) labelEn!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Lowercase #rrggbb, or null for a finish without a colour.' }) colourHex!: string | null;
}

/** MOD-8 §2.2: the series block of a card on a series-collapsed `GET /products` page. */
export class ProductModularSeriesResponse implements ProductModularSeries {
  @ApiProperty({ type: Number, description: 'Module keys of the current revision with at least one visible mapped product.' }) moduleCount!: number;
  @ApiProperty({ type: ProductModularSeriesFinishResponse, isArray: true, description: 'Finishes that build at least one preset, in revision order, at most 6.' })
  finishes!: ProductModularSeriesFinishResponse[];
  @ApiProperty({ type: Number, description: 'All finishes that build at least one preset (for "+N").' }) finishCount!: number;
  @ApiProperty({ type: Number, description: 'Lowest price of the visible mapped products that match the list filters (a module price, not a sofa price).' })
  priceMin!: number;
  @ApiProperty({ type: String }) currency!: string;
}

/** MOD-8 §6.2: card-only; the editor batch and the detail keep `ProductModularResponse`. */
export class ProductCardModularResponse extends ProductModularResponse implements ProductCardModular {
  @ApiProperty({
    type: ProductModularSeriesResponse,
    nullable: true,
    description: 'Set only on `GET /products` with `collapseSeries=true` while modular systems are enabled; null on every other card.',
  })
  series!: ProductModularSeriesResponse | null;
}

/** OC-43 §5.1: what a set saves against its pieces bought singly today. */
export class SetOfferResponse implements SetOffer {
  @ApiProperty({ type: Number, description: 'The pieces\' current single prices added up, one per piece. Not a former price.' }) partsTotal!: number;
  @ApiProperty({ type: Number, description: 'partsTotal minus the price of the set; always above 0.' }) saving!: number;
  @ApiProperty({ type: Number, nullable: true, description: 'Whole percent of partsTotal, rounded down; null below 1%.' }) savingPercent!: number | null;
}

export class ProductCardResponse implements ProductCard {
  @ApiProperty({ enum: ProductKind }) kind!: ProductKind;
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: Number }) price!: number;
  @ApiProperty({ type: String }) currency!: string;
  @ApiProperty({ type: Boolean, description: 'CV2-16b1a: the price is an estimate ("Tahmini"): the vendor is importer-bound.' }) priceIndicative!: boolean;
  @ApiProperty({ type: Boolean, description: 'S5: a display product (Renoda Açık Katalog, ABO data set, CC BY 4.0): shown, never sold, quoted or inquired about.' }) displayOnly!: boolean;
  @ApiProperty({ enum: SurfacePriceUnit, nullable: true, description: 'CV2-16b1a: a SURFACE price per m² or per litre; null for an object.' })
  priceUnit!: SurfacePriceUnit | null;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) depth!: number;
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ enum: AnchorType, enumName: 'AnchorType' }) anchorType!: string;
  @ApiProperty({ enum: AnchorType, enumName: 'AnchorType', isArray: true }) allowedAnchors!: AnchorType[];
  @ApiProperty({ type: Boolean }) mountable!: boolean;
  @ApiProperty({ type: Boolean }) carriesItems!: boolean;
  @ApiProperty({ type: Boolean }) acceptsRecessed!: boolean;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: ProductImageResponse, isArray: true }) images!: ProductImageResponse[];
  @ApiProperty({ type: Boolean }) has3d!: boolean;
  @ApiProperty({ type: Boolean }) isBundle!: boolean;
  @ApiProperty({ type: Number }) bundleItemCount!: number;
  @ApiProperty({ type: SetOfferResponse, nullable: true, description: 'OC-43: the saving of a set; null for any other product, and when a piece is not public, is sold out or has no fixed price.' }) setOffer!: SetOfferResponse | null;
  @ApiProperty({ type: Number }) averageScore!: number;
  @ApiProperty({ type: Number }) reviewCount!: number;
  @ApiProperty({ type: ProductVendorResponse }) vendor!: ProductVendorResponse;
  @ApiProperty({ type: ProductCategoryResponse }) category!: ProductCategoryResponse;
  @ApiProperty({ type: ProductCardFamilyResponse, nullable: true, description: 'Colour/material/size siblings; null without a family or with fewer than two visible members.' }) family!: ProductCardFamilyResponse | null;
  @ApiProperty({ type: ProductCardModularResponse, nullable: true, description: 'ACTIVE modular system this product is a module of (MOD-4); null otherwise, and always null while MODULAR_ENABLED is off.' }) modular!: ProductCardModularResponse | null;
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
  @ApiPropertyOptional({ type: String, description: 'The query found nothing; these are the results of this near match of it.' })
  correctedQuery?: string;
}

export class BatchVariantResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ enum: VariantType }) type!: VariantType;
  @ApiProperty({ type: String }) value!: string;
  @ApiProperty({ type: Number }) priceDelta!: number;
  @ApiProperty({ type: Boolean }) available!: boolean;
}

export class AssetDrapeResponse {
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: Number, description: 'Metres the skirt reaches beyond the support footprint on each side.' }) side!: number;
  @ApiProperty({ type: Number, description: 'Metres the skirt reaches beyond the support footprint at the foot.' }) foot!: number;
  @ApiProperty({ type: Number, description: 'Metres the longest hem hangs below the rest plane; the engine rests the model this far below the seat plane.' }) down!: number;
  @ApiProperty({ type: Number, description: 'Reference mattress width (m) the model is built for.' }) refW!: number;
  @ApiProperty({ type: Number, description: 'Reference mattress length (m) the model is built for.' }) refL!: number;
}

export class AssetFoldResponse {
  @ApiProperty({ type: String }) glbUrl!: string;
  @ApiProperty({ type: String }) mobileGlbUrl!: string;
  @ApiProperty({ type: Number }) boundsWidth!: number;
  @ApiProperty({ type: Number }) boundsDepth!: number;
  @ApiProperty({ type: Number }) boundsHeight!: number;
  @ApiProperty({ type: Number }) triangleCount!: number;
  @ApiProperty({ type: Number }) fileSize!: number;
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
  @ApiProperty({ type: Number, nullable: true, description: 'Raw moderated recess depth (m): null inherits the category fallback, 0 is ordinary. For a CIRCLE ceiling spot it is the model height minus the visible flange thickness (CV2-04g).' }) recessDepth!: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'Authored flange shape: RECTANGLE (surface sinks, worktops) or CIRCLE (recessed ceiling spots, CV2-04g). For CIRCLE the depth is the model height minus the visible flange thickness (the distance from the model top down to the flange top face, which lies in the ceiling plane), not the SURFACE "base to rim underside" meaning.' }) recessShape!: string | null;
  @ApiProperty({ type: AssetDrapeResponse, nullable: true, required: false, description: 'CV2-24: per-asset drape of a duvet or bedspread (null or absent = flat).' }) drape?: AssetDrapeResponse | null;
  @ApiProperty({ type: AssetFoldResponse, nullable: true, required: false, description: 'CV2-24: the folded model of a draped duvet or bedspread (null or absent = none).' }) fold?: AssetFoldResponse | null;
}

export class AssetVersionResponse {
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String, nullable: true }) glbUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) mobileGlbUrl!: string | null;
}

/** CV3-01b §5: a template product's small mutable facts; the immutable revisions come from `/config-templates/revisions`. */
export class ProductConfigTemplateResponse {
  @ApiProperty({ type: String }) lineId!: string;
  @ApiProperty({ enum: ['ACTIVE', 'HIDDEN'] }) lineStatus!: string;
  @ApiProperty({ enum: ConfigModuleTypeSchema.options }) moduleType!: string;
  @ApiProperty({ type: Number }) currentRev!: number;
}

export class ProductBatchResponse {
  @ApiProperty({ enum: ProductKind }) kind!: ProductKind;
  @ApiProperty({ type: SurfaceSpecResponse, nullable: true }) surface!: SurfaceSpecResponse | null;
  @ApiProperty({ type: OpeningSpecResponse, nullable: true }) opening!: OpeningSpecResponse | null;
  @ApiProperty({ type: CurtainSpecDto, nullable: true, description: 'CV2-21: the curtain type; non-null only while the leaf category is perde and a type is set (null = unknown, the editor falls back to the name).' }) curtain!: CurtainSpecDto | null;
  @ApiProperty({ type: ProductLightSpecResponse, nullable: true, description: 'S7-02 (Işık-2): light profile and optional manufacturer IES; non-null only when fixtureType != NONE and a spec is set.' }) lightSpec!: ProductLightSpecResponse | null;
  @ApiProperty({ type: ParamSpecResponse, nullable: true, description: 'CV2-16e0b: stretch spec of a resizable OBJECT (null for an ordinary product).' }) paramSpec!: ParamSpecResponse | null;
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: Number }) price!: number;
  @ApiProperty({ type: String }) currency!: string;
  @ApiProperty({ type: Boolean, description: 'CV2-16b1a: the price is an estimate ("Tahmini"): the vendor is importer-bound.' }) priceIndicative!: boolean;
  @ApiProperty({ type: Boolean, description: 'S5: a display product (Renoda Açık Katalog, ABO data set, CC BY 4.0): shown, never sold, quoted or inquired about.' }) displayOnly!: boolean;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) depth!: number;
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ enum: AnchorType, enumName: 'AnchorType' }) anchorType!: AnchorType;
  @ApiProperty({ enum: AnchorType, enumName: 'AnchorType', isArray: true }) allowedAnchors!: AnchorType[];
  @ApiProperty({ type: Boolean }) mountable!: boolean;
  @ApiProperty({ type: Boolean }) carriesItems!: boolean;
  @ApiProperty({ type: Boolean }) acceptsRecessed!: boolean;
  @ApiProperty({ type: String, isArray: true, description: 'Task 63: guest category slugs this floor host accepts without carriesItems (cushions on a sofa). Editor batch only.' }) softHostGuests!: string[];
  @ApiProperty({ type: Number, nullable: true, description: 'Task 63: seat height as a fraction of the model height; null = not a soft host.' }) softHostSeatFraction!: number | null;
  @ApiProperty({ type: Number, description: 'Server-derived effective recess depth (m); 0 is ordinary and always 0 while recess is not enabled.' }) resolvedRecessDepth!: number;
  @ApiProperty({ type: Boolean, description: 'Current VALIDATED asset with an admitted rectangular depth inside its measured height.' }) recessEligible!: boolean;
  @ApiProperty({ type: String, enum: RECESS_PLACEMENT_REASONS, nullable: true, description: 'Why a requested recess is unusable; null for ordinary or valid.' }) recessPlacementReason!: RecessPlacementReason | null;
  @ApiProperty({ type: BatchAssetResponse, nullable: true, description: 'Strict isCurrent && VALIDATED asset; never a newest or legacy fallback.' }) currentValidatedAsset!: BatchAssetResponse | null;
  @ApiProperty({ enum: FixtureType }) fixtureType!: FixtureType;
  @ApiProperty({ type: String }) categorySlug!: string;
  @ApiProperty({ type: String, description: 'Category id (CV3-01b: template slots accept guests by category id).' }) categoryId!: string;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: Boolean, description: 'Placeable now. CV3-01b: a platform template product is available while its line is ACTIVE.' }) available!: boolean;
  @ApiPropertyOptional({
    type: ProductConfigTemplateResponse, nullable: true,
    description: 'CV3-01b: set for a configurable template product (absent once it is deleted; null while its line is DRAFT).',
  })
  configTemplate?: ProductConfigTemplateResponse | null;
  @ApiProperty({ type: ProductVendorResponse }) vendor!: ProductVendorResponse;
  @ApiProperty({ type: BatchVariantResponse, isArray: true }) variants!: BatchVariantResponse[];
  @ApiProperty({ type: BatchAssetResponse, nullable: true }) asset!: BatchAssetResponse | null;
  @ApiProperty({ type: AssetVersionResponse, isArray: true })
  assetVersions!: AssetVersionResponse[];
  @ApiProperty({ type: String, nullable: true, description: 'Family of this product; also set for a withdrawn (inactive or taken down) placed sibling so a design can swap out of it.' }) familyId!: string | null;
  @ApiProperty({ enum: FamilyAxis, enumName: 'FamilyAxis', nullable: true }) familyAxis!: FamilyAxis | null;
  @ApiProperty({ type: Number, description: 'Visible picker members of the family; 0 without a family.' }) familyMemberCount!: number;
  @ApiProperty({ type: ProductModularResponse, nullable: true, description: 'ACTIVE modular system this product is a module of (MOD-4); null otherwise, and always null while MODULAR_ENABLED is off.' }) modular!: ProductModularResponse | null;
  @ApiPropertyOptional({ type: SetOfferResponse, nullable: true, description: 'OC-43: the saving of a set; present on sets only.' }) setOffer?: SetOfferResponse | null;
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

export class ContactPrefsResponse {
  @ApiProperty({ type: Boolean, description: 'false hides the "ask the vendor" action (the vendor has switched inquiries off).' }) inquiry!: boolean;
  @ApiProperty({ type: Boolean }) directions!: boolean;
  @ApiProperty({ type: Boolean }) website!: boolean;
}

export class ProductDetailVendorResponse extends ProductVendorResponse {
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ type: String, nullable: true }) websiteUrl!: string | null;
  @ApiProperty({ type: Number }) averageRating!: number;
  @ApiProperty({ type: Number }) ratingCount!: number;
  @ApiProperty({ type: ContactPrefsResponse }) contactPrefs!: ContactPrefsResponse;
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

export class SetPieceProductResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) depth!: number;
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ type: Number, description: 'The piece\'s own price; what the set saves is `setOffer`, never a sum of these.' }) price!: number;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
}

/** OC-43 3b: one piece of a set and where it stands (metres, radians); equal pieces repeat. */
export class SetPieceResponse {
  @ApiProperty({ type: Number }) offsetX!: number;
  @ApiProperty({ type: Number }) offsetY!: number;
  @ApiProperty({ type: Number }) offsetZ!: number;
  @ApiProperty({ type: Number }) rotationDelta!: number;
  @ApiProperty({ type: SetPieceProductResponse }) product!: SetPieceProductResponse;
}

export class ProductDetailResponse {
  @ApiPropertyOptional({ type: Boolean, description: 'Can be added to a cart when commerce is enabled.' }) commerceAvailable?: boolean;
  @ApiPropertyOptional({ type: [String], description: 'Eligible variant IDs. Empty for an eligible product without variants.' }) commerceVariantIds?: string[];
  @ApiPropertyOptional({ enum: CommerceFulfillmentMode, enumName: 'CommerceFulfillmentMode' }) commerceFulfillmentMode?: CommerceFulfillmentMode;
  @ApiProperty({ enum: ProductKind }) kind!: ProductKind;
  @ApiProperty({ type: String, description: 'CV2-18: leaf category slug (same field as the editor batch), so a detail payload can be priced like one.' }) categorySlug!: string;
  @ApiProperty({ type: SurfaceSpecResponse, nullable: true }) surface!: SurfaceSpecResponse | null;
  @ApiProperty({ type: OpeningSpecResponse, nullable: true }) opening!: OpeningSpecResponse | null;
  @ApiProperty({ type: CurtainSpecDto, nullable: true, description: 'CV2-21: the curtain type; non-null only while the leaf category is perde and a type is set (null = unknown, the editor falls back to the name).' }) curtain!: CurtainSpecDto | null;
  @ApiProperty({ type: ProductLightSpecResponse, nullable: true, description: 'S7-02 (Işık-2): light profile and optional manufacturer IES; non-null only when fixtureType != NONE and a spec is set.' }) lightSpec!: ProductLightSpecResponse | null;
  @ApiProperty({ type: ParamSpecResponse, nullable: true, description: 'CV2-16e0b: stretch spec of a resizable OBJECT (null for an ordinary product).' }) paramSpec!: ParamSpecResponse | null;
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) description!: string;
  @ApiProperty({ type: Number }) price!: number;
  @ApiProperty({ type: String }) currency!: string;
  @ApiProperty({ type: Boolean, description: 'CV2-16b1a: the price is an estimate ("Tahmini"): the vendor is importer-bound.' }) priceIndicative!: boolean;
  @ApiProperty({ type: Boolean, description: 'S5: a display product (Renoda Açık Katalog, ABO data set, CC BY 4.0): shown, never sold, quoted or inquired about.' }) displayOnly!: boolean;
  @ApiPropertyOptional({ type: Boolean, description: 'PRO-V1-25: a sample of this product can be asked for from a client project now; always false while SAMPLE_REQUESTS_ENABLED is off.' }) offersSamples?: boolean;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) depth!: number;
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ enum: AnchorType, enumName: 'AnchorType' }) anchorType!: AnchorType;
  @ApiProperty({ enum: AnchorType, enumName: 'AnchorType', isArray: true }) allowedAnchors!: AnchorType[];
  @ApiProperty({ type: Boolean }) mountable!: boolean;
  @ApiProperty({ type: Boolean }) carriesItems!: boolean;
  @ApiProperty({ type: Boolean }) acceptsRecessed!: boolean;
  @ApiProperty({ type: Number, description: 'Server-derived effective recess depth (m); 0 is ordinary and always 0 while recess is not enabled.' }) resolvedRecessDepth!: number;
  @ApiProperty({ type: Boolean, description: 'Current VALIDATED asset with an admitted rectangular depth inside its measured height.' }) recessEligible!: boolean;
  @ApiProperty({ type: String, enum: RECESS_PLACEMENT_REASONS, nullable: true, description: 'Why a requested recess is unusable; null for ordinary or valid.' }) recessPlacementReason!: RecessPlacementReason | null;
  @ApiProperty({ type: BatchAssetResponse, nullable: true, description: 'Strict isCurrent && VALIDATED asset; never a newest or legacy fallback.' }) currentValidatedAsset!: BatchAssetResponse | null;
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
  @ApiProperty({ type: ProductFamilyDetailResponse, nullable: true, description: 'Visible members of this product family (the requested one flagged selected), or null.' }) family!: ProductFamilyDetailResponse | null;
  @ApiProperty({ type: ProductModularResponse, nullable: true, description: 'ACTIVE modular system this product is a module of (MOD-4); null otherwise, and always null while MODULAR_ENABLED is off.' }) modular!: ProductModularResponse | null;
  @ApiProperty({ type: SetOfferResponse, nullable: true, description: 'OC-43: the saving of a set; null for any other product, and when a piece is not public, is sold out or has no fixed price.' }) setOffer!: SetOfferResponse | null;
  @ApiProperty({ type: Boolean, description: 'The product is a set.' }) isBundle!: boolean;
  @ApiProperty({ type: Number, description: 'Every piece of the set, also those that are not public; 0 for any other product.' }) bundleItemCount!: number;
  @ApiProperty({ type: SetPieceResponse, isArray: true, description: 'The public pieces in the set\'s order, one entry per piece; fewer than `bundleItemCount` when some are not public.' }) bundleMembers!: SetPieceResponse[];
}
