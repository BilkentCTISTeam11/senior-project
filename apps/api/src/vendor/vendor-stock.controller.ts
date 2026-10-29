import { isObjectProduct } from '../catalog/object-product';
import { BadRequestException, Body, Controller, Get, NotFoundException, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { type StockStatus, stockStatus } from './stock-status';

class StockQueryDto {
  @ApiPropertyOptional({ enum: ['OUT', 'CRITICAL', 'LIMIT', 'OK', 'UNTRACKED'] })
  @IsOptional()
  @IsString()
  status?: StockStatus;

  @ApiPropertyOptional({ description: 'Matches product name, product SKU, variant name or variant SKU' })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

class StockUpdateItemDto {
  @ApiPropertyOptional({ description: 'Variant to update (exclusive with productId)' })
  @IsOptional()
  @IsUUID()
  variantId?: string;

  @ApiPropertyOptional({ description: 'Product without variants to update (exclusive with variantId)' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  stock?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  minStock?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  leadTimeDays?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  available?: boolean;
}

class StockUpdateDto {
  @ApiProperty({ type: [StockUpdateItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => StockUpdateItemDto)
  items!: StockUpdateItemDto[];
}

export interface StockRow {
  kind: 'VARIANT' | 'PRODUCT';
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  variantName: string | null;
  sku: string | null;
  stock: number | null;
  minStock: number | null;
  leadTimeDays: number | null;
  available: boolean | null;
  status: StockStatus;
}

/**
 * V14 Stok Yönetimi [FR-VND-06]: stock, minimum, preparation time and availability per variant
 * (or per product when it has no variants). Reaching 0 switches a variant off; restocking switches it back on.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/stock')
export class VendorStockController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Stock rows and inventory metrics for own products' })
  async list(@VendorId() vendorId: string, @Query() q: StockQueryDto) {
    const products = await this.prisma.product.findMany({
      where: { kind: 'OBJECT', vendorId, deletedAt: null },
      orderBy: [{ name: 'asc' }],
      select: {
        id: true,
        kind: true,
        name: true,
        sku: true,
        stock: true,
        minStock: true,
        leadTimeDays: true,
        variants: {
          orderBy: { sortOrder: 'asc' },
          select: { id: true, name: true, sku: true, stock: true, minStock: true, leadTimeDays: true, available: true },
        },
      },
    });

    const all = products.filter(isObjectProduct).flatMap((p): StockRow[] =>
      p.variants.length > 0
        ? p.variants.map((v) => ({
            kind: 'VARIANT' as const,
            id: v.id,
            productId: p.id,
            productName: p.name,
            productSku: p.sku,
            variantName: v.name,
            sku: v.sku,
            stock: v.stock,
            minStock: v.minStock,
            leadTimeDays: v.leadTimeDays,
            available: v.available,
            status: stockStatus(v.stock, v.minStock),
          }))
        : [
            {
              kind: 'PRODUCT' as const,
              id: p.id,
              productId: p.id,
              productName: p.name,
              productSku: p.sku,
              variantName: null,
              sku: p.sku,
              stock: p.stock,
              minStock: p.minStock,
              leadTimeDays: p.leadTimeDays,
              available: null,
              status: stockStatus(p.stock, p.minStock),
            },
          ],
    );

    const metrics = {
      totalSku: all.length,
      critical: all.filter((r) => r.status === 'CRITICAL' || r.status === 'LIMIT').length,
      outOfStock: all.filter((r) => r.status === 'OUT').length,
      // Made to order = a preparation time is set and there is no stock to ship from.
      madeToOrder: all.filter((r) => (r.stock === null || r.stock === 0) && (r.leadTimeDays ?? 0) > 0).length,
    };

    const needle = q.q?.trim().toLocaleLowerCase('tr');
    const filtered = all.filter((r) => {
      if (q.status && r.status !== q.status) return false;
      if (!needle) return true;
      return [r.productName, r.productSku, r.variantName, r.sku].some((s) => s?.toLocaleLowerCase('tr').includes(needle));
    });
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 50;
    return {
      items: filtered.slice((page - 1) * pageSize, page * pageSize),
      page,
      pageSize,
      total: filtered.length,
      metrics,
    };
  }

  @Patch()
  @ApiOperation({ summary: 'Update stock, minimum, preparation time and availability in bulk' })
  async update(@VendorId() vendorId: string, @Body() dto: StockUpdateDto) {
    for (const item of dto.items) {
      if (Boolean(item.variantId) === Boolean(item.productId)) {
        throw new BadRequestException({ code: 'STOCK_TARGET', message: 'Give exactly one of variantId or productId.' });
      }
    }
    const variantIds = dto.items.filter((i) => i.variantId).map((i) => i.variantId!);
    const productIds = dto.items.filter((i) => i.productId).map((i) => i.productId!);
    const [variants, products] = await Promise.all([
      this.prisma.productVariant.findMany({
        where: { id: { in: variantIds }, product: { vendorId, deletedAt: null } },
        select: { id: true, stock: true, product: { select: { kind: true } } },
      }),
      this.prisma.product.findMany({
        where: { id: { in: productIds }, vendorId, deletedAt: null },
        select: { id: true, kind: true },
      }),
    ]);
    // products_surface_commercial: a SURFACE carries no stock, so a stock row naming one is a 400, never a database error.
    if (variants.some((v) => v.product.kind === 'SURFACE') || products.some((p) => p.kind === 'SURFACE'))
      throw new BadRequestException({ code: 'PRODUCT_KIND_UNSUPPORTED', message: 'Surface materials have no stock.' });
    // Anything not owned answers 404 as a whole, so ids of other tenants are never confirmed.
    if (variants.length !== new Set(variantIds).size || products.length !== new Set(productIds).size ||
      variants.some((v) => !isObjectProduct(v.product)) || products.some((p) => !isObjectProduct(p))) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Stock row not found.' });
    }
    const before = new Map(variants.map((v) => [v.id, v]));

    await this.prisma.$transaction(
      dto.items.map((item) => {
        const data = {
          ...(item.stock !== undefined ? { stock: item.stock } : {}),
          ...(item.minStock !== undefined ? { minStock: item.minStock } : {}),
          ...(item.leadTimeDays !== undefined ? { leadTimeDays: item.leadTimeDays } : {}),
        };
        if (item.productId) return this.prisma.product.update({ where: { id: item.productId }, data });
        const prev = before.get(item.variantId!)!;
        let available = item.available;
        if (available === undefined && item.stock !== undefined) {
          if (item.stock === 0) available = false;
          else if (prev.stock === 0 && item.stock !== null) available = true; // restock re-opens the variant
        }
        return this.prisma.productVariant.update({
          where: { id: item.variantId! },
          data: { ...data, ...(available !== undefined ? { available } : {}) },
        });
      }),
    );
    return { updated: dto.items.length };
  }
}
