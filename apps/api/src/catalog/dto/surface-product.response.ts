import { ApiProperty } from '@nestjs/swagger';
import { SurfaceTarget } from '../../generated/prisma/client';
import { type SurfaceBlocker } from '../surface-readiness';

const BLOCKERS = ['SURFACE_PUBLICATION_CLOSED', 'SURFACE_APPEARANCE_DEFERRED', 'SURFACE_METADATA_INCOMPLETE', 'VENDOR_NOT_APPROVED'] as const;

export class SurfaceCategoryResponseDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) name!: string;
}

export class SurfaceReadinessChecksDto {
  @ApiProperty({ type: Boolean }) category!: boolean;
  @ApiProperty({ type: Boolean }) targets!: boolean;
  @ApiProperty({ type: Boolean, description: 'True when the price is greater than 0 (a 0 draft price is admitted but is a placeholder)' }) price!: boolean;
}

export class SurfaceReadinessDto {
  @ApiProperty({ type: SurfaceReadinessChecksDto }) checks!: SurfaceReadinessChecksDto;
  @ApiProperty({ type: Boolean, description: 'Metadata is complete; says nothing about appearance, licences or rendering' }) metadataReady!: boolean;
  @ApiProperty({ type: Boolean }) vendorApproved!: boolean;
  @ApiProperty({ type: Boolean, enum: [false], description: 'Always false: surface publication is closed' }) publicationReady!: false;
  @ApiProperty({ enum: BLOCKERS, enumName: 'SurfaceBlocker', isArray: true }) blockers!: SurfaceBlocker[];
}

/** Vendor-facing projection of a nonpublic SURFACE metadata draft. Never a raw Prisma row. */
export class SurfaceProductResponseDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String, enum: ['SURFACE'] }) kind!: 'SURFACE';
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) description!: string;
  @ApiProperty({ type: String }) vendorId!: string;
  @ApiProperty({ type: SurfaceCategoryResponseDto }) category!: SurfaceCategoryResponseDto;
  @ApiProperty({ type: Number, description: 'TRY per square metre' }) price!: number;
  @ApiProperty({ type: String, enum: ['TRY'] }) currency!: 'TRY';
  @ApiProperty({ type: String, enum: ['SQUARE_METRE'] }) priceUnit!: 'SQUARE_METRE';
  @ApiProperty({ type: String, nullable: true }) brand!: string | null;
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty({ type: String, enum: ['DRAFT'] }) status!: 'DRAFT';
  @ApiProperty({ type: Number, nullable: true, description: 'Not applicable to a surface: always null' }) width!: null;
  @ApiProperty({ type: Number, nullable: true, description: 'Not applicable to a surface: always null' }) depth!: null;
  @ApiProperty({ type: Number, nullable: true, description: 'Not applicable to a surface: always null' }) height!: null;
  @ApiProperty({ type: String, nullable: true, description: 'Not applicable to a surface: always null' }) anchorType!: null;
  @ApiProperty({ type: String, nullable: true, description: 'Not applicable to a surface: always null' }) fixtureType!: null;
  @ApiProperty({ type: Boolean, enum: [false] }) isBundle!: false;
  @ApiProperty({ enum: SurfaceTarget, enumName: 'SurfaceTarget', isArray: true }) targets!: SurfaceTarget[];
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
  @ApiProperty({ type: Number, description: 'Content-edit token for X-Surface-Revision; not an HTTP ETag' }) revision!: number;
  @ApiProperty({ type: Boolean, description: 'The team acknowledged exactly this revision of the metadata' }) metadataReviewed!: boolean;
  @ApiProperty({ type: SurfaceReadinessDto }) readiness!: SurfaceReadinessDto;
}

export class SurfaceProductPageResponseDto {
  @ApiProperty({ type: SurfaceProductResponseDto, isArray: true }) items!: SurfaceProductResponseDto[];
  @ApiProperty({ type: Number }) total!: number;
  @ApiProperty({ type: Number }) page!: number;
  @ApiProperty({ type: Number }) pageSize!: number;
}

export class AdminSurfaceProductResponseDto extends SurfaceProductResponseDto {
  @ApiProperty({ type: Number, nullable: true }) moderatedVersion!: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) moderatedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) moderatedById!: string | null;
  @ApiProperty({ type: Boolean, description: 'Inverse of metadataReviewed' }) reviewPending!: boolean;
}

export class AdminSurfaceProductPageResponseDto {
  @ApiProperty({ type: AdminSurfaceProductResponseDto, isArray: true }) items!: AdminSurfaceProductResponseDto[];
  @ApiProperty({ type: Number }) total!: number;
  @ApiProperty({ type: Number }) page!: number;
  @ApiProperty({ type: Number }) pageSize!: number;
}
