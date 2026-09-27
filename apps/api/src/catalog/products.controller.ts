import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { Public } from '../common/decorators/public.decorator';
import { InteractionType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProductQueryDto } from './dto/product-query.dto';
import { ProductBatchResponse, ProductDetailResponse, ProductPageResponse } from './dto/product.response';
import { ProductsService } from './products.service';

/** Public catalog (guest-browsable, FR-ACC-07). */
@ApiTags('catalog')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get()
  @ApiOperation({ summary: 'Paginated product listing with search, filters and sort (FR-CAT-02/04/05/06)' })
  @ApiOkResponse({ type: ProductPageResponse })
  async list(@Query() query: ProductQueryDto, @CurrentUser() user?: AuthUser) {
    const page = await this.products.list(query);
    if (user && query.q?.trim()) {
      // FR-REC-06: search events (text only, never images).
      void this.prisma.interactionEvent
        .create({ data: { userId: user.id, type: InteractionType.SEARCH, metadata: { q: query.q.trim(), results: page.total } } })
        .catch(() => undefined);
    }
    return page;
  }

  @Public()
  @Get('batch')
  @ApiOperation({ summary: 'Editor lookup: dimensions, price, variants and current 3D asset for a set of product ids' })
  @ApiQuery({ name: 'ids', description: 'Comma-separated product ids (max 100)' })
  @ApiOkResponse({ type: ProductBatchResponse, isArray: true })
  batch(@Query('ids') ids = '') {
    const list = ids
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 100);
    return this.products.editorBatch(list);
  }

  @Public()
  @Get(':slug')
  @ApiOperation({ summary: 'Product detail (FR-CAT-03)' })
  @ApiOkResponse({ type: ProductDetailResponse })
  detail(@Param('slug') slug: string, @CurrentUser() user?: AuthUser) {
    return this.products.detailBySlug(slug, user?.id);
  }
}
