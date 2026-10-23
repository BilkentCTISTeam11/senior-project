import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { MapLocationResponse, VendorProfileResponse } from './dto/vendor.response';
import { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from './products.service';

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
      where: { slug, status: 'APPROVED' },
      include: { locations: true, _count: { select: { products: { where: { kind: 'OBJECT', status: 'ACTIVE', deletedAt: null, takenDownAt: null } } } } },
    });
    if (!v) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    const ids = await this.prisma.product.findMany({
      where: { kind: 'OBJECT', vendorId: v.id, status: 'ACTIVE', deletedAt: null, takenDownAt: null },
      orderBy: { createdAt: 'desc' },
      take: 48,
      select: { id: true },
    });
    return {
      id: v.id,
      slug: v.slug,
      companyName: v.companyName,
      description: v.description,
      websiteUrl: v.websiteUrl,
      contactEmail: v.contactEmail,
      averageRating: Number(v.averageRating),
      ratingCount: v.ratingCount,
      productCount: v._count.products,
      locations: v.locations.map(({ vendorId: _v, ...l }) => l),
      products: ids.length ? await this.products.cardsByIds(ids.map((i) => i.id)) : [],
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
          status: 'APPROVED',
          ...(vendor ? { slug: vendor } : {}),
          ...(category
            ? { products: { some: { kind: 'OBJECT', status: 'ACTIVE', deletedAt: null, takenDownAt: null, category: { OR: [{ slug: category }, { parent: { slug: category } }, { parent: { parent: { slug: category } } }] } } } }
            : {}),
        },
        ...(city ? { city: { equals: city, mode: 'insensitive' } } : {}),
      },
      include: { vendor: { select: { id: true, slug: true, companyName: true, _count: { select: { products: { where: { kind: 'OBJECT', status: 'ACTIVE', deletedAt: null, takenDownAt: null } } } } } } },
    });
    return rows.map((l) => ({
      id: l.id,
      name: l.name,
      address: l.address,
      city: l.city,
      district: l.district,
      latitude: l.latitude!,
      longitude: l.longitude!,
      vendor: { id: l.vendor.id, slug: l.vendor.slug, companyName: l.vendor.companyName, productCount: l.vendor._count.products },
    }));
  }
}
