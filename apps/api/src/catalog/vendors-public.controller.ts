import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { MapLocationResponse, VendorProfileResponse } from './dto/vendor.response';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { groupCountByVendor, newestGroupIds } from './product-families.query';
import { ProductsService } from './products.service';
import { PUBLIC_VENDOR_INPUT } from './public-where';

/** Public vendor profile (FR-CAT-08) and the map data source (FR-MAP-01/02/03). */
@ApiTags('catalog')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller()
export class VendorsPublicController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
  ) {}

  @Public()
  @Get('vendors/:slug')
  @ApiOperation({ summary: 'Vendor profile with locations and listings' })
  @ApiOkResponse({ type: VendorProfileResponse })
  async profile(@Param('slug') slug: string) {
    const v = await this.prisma.vendorProfile.findFirst({
      where: { slug, ...PUBLIC_VENDOR_INPUT },
      include: {
        // The contract's fields only: the pin check and the opening hours are for the store and the admins.
        locations: { select: { id: true, name: true, address: true, city: true, district: true, latitude: true, longitude: true, createdAt: true, updatedAt: true } },
      },
    });
    if (!v) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    // CV2-05v-2b: the 48 newest FAMILIES (family age, default member as the card) and the family-distinct count, independent of that limit.
    const [ids, counts] = await Promise.all([
      newestGroupIds(this.prisma, { extra: Prisma.sql`p.vendor_id = ${v.id}`, limit: 48 }),
      groupCountByVendor(this.prisma, [v.id]),
    ]);
    return {
      id: v.id,
      slug: v.slug,
      companyName: v.companyName,
      description: v.description,
      websiteUrl: v.websiteUrl,
      contactEmail: v.contactEmail,
      averageRating: Number(v.averageRating),
      ratingCount: v.ratingCount,
      productCount: counts.get(v.id) ?? 0,
      locations: v.locations,
      products: ids.length ? await this.products.cardsByIds(ids) : [],
    };
  }

  @Public()
  @Get('map/locations')
  @ApiOperation({ summary: 'Store locations of approved vendors as markers (FR-MAP-01), optional city/category filters (FR-MAP-02)' })
  @ApiQuery({ name: 'city', required: false })
  @ApiQuery({ name: 'category', required: false, description: 'Category slug; vendors with ≥1 active product beneath it' })
  @ApiQuery({ name: 'vendor', required: false, description: 'Vendor slug (FR-MAP-03)' })
  @ApiOkResponse({ type: MapLocationResponse, isArray: true })
  async locations(@Query('city') city?: string, @Query('category') category?: string, @Query('vendor') vendor?: string) {
    const rows = await this.prisma.storeLocation.findMany({
      where: {
        latitude: { not: null },
        longitude: { not: null },
        vendor: {
          ...PUBLIC_VENDOR_INPUT,
          ...(vendor ? { slug: vendor } : {}),
          ...(category
            ? { products: { some: { status: 'ACTIVE', deletedAt: null, takenDownAt: null, isTestListing: false, category: { OR: [{ slug: category }, { parent: { slug: category } }, { parent: { parent: { slug: category } } }] } } } }
            : {}),
        },
        ...(city ? { city: { equals: city, mode: 'insensitive' } } : {}),
      },
      include: { vendor: { select: { id: true, slug: true, companyName: true } } },
    });
    // CV2-05v-2b: `productCount` counts families once.
    const counts = await groupCountByVendor(this.prisma, [...new Set(rows.map((l) => l.vendor.id))]);
    return rows.map((l) => ({
      id: l.id,
      name: l.name,
      address: l.address,
      city: l.city,
      district: l.district,
      latitude: l.latitude!,
      longitude: l.longitude!,
      vendor: { id: l.vendor.id, slug: l.vendor.slug, companyName: l.vendor.companyName, productCount: counts.get(l.vendor.id) ?? 0 },
    }));
  }
}
