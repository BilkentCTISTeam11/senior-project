import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiBadRequestResponse, ApiOperation, ApiParam, ApiQuery, ApiTags, getSchemaPath } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request, type Response } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { Public } from '../common/decorators/public.decorator';
import { InteractionType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProductQueryDto } from './dto/product-query.dto';
import { ProductBatchResponse, ProductDetailResponse, ProductFamilyDetailResponse, ProductPageResponse } from './dto/product.response';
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
  @ApiQuery({ name: 'ids', required: false, description: 'Comma-separated product ids (max 100), given once' })
  @ApiOkResponse({ type: ProductBatchResponse, isArray: true })
  @ApiQuery({
    name: 'placement',
    required: false,
    enum: ['new', 'saved'],
    description:
      'CV2-04g: `new` (the default) asks for products to place NEW (picker, add, replace, copy): while RECESS_ENABLED is off a product whose current asset has recess shape CIRCLE (a recessed ceiling spot) is left out. Send `saved` to resolve ids already in a saved design or share (always returned, inert while the flag is off).',
  })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'IDS_INVALID (ids repeated or not a string)' })
  batch(@Query('ids') raw: unknown = '', @Query('placement') placement: unknown, @CurrentUser() user: AuthUser | undefined, @Req() req: Request) {
    // CV3-01b-2 review S2: Express parses `?ids=a&ids=b` into an array; it is a 400, never a TypeError (500).
    if (typeof raw !== 'string') throw new BadRequestException({ code: 'IDS_INVALID', message: 'Send ids once, comma-separated.' });
    const list = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 100);
    // GENEL-25: a saved design's withdrawn products are for its owner. A session that ended says so, and the client renews it and asks
    // again; as a visitor the owner would silently miss them.
    if (placement === 'saved' && req.headers.authorization && !user) throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session expired. Sign in again.' });
    return this.products.publicBatch(list, placement === 'saved' ? { placement: 'saved' } : {}, user?.id);
  }

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get(':id/family')
  @ApiOperation({
    summary: 'Lazy family read: the visible colour/material/size members of a product family (CV2-05v-2a)',
    description:
      'Returns null for a product without an effective family (fewer than two visible members). The requested product may be inactive or taken down ' +
      '(returned as available:false); a draft, deleted or unknown product yields null and never its public siblings.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Product id (lowercase or uppercase UUID).' })
  @ApiOkResponse({ schema: { nullable: true, allOf: [{ $ref: getSchemaPath(ProductFamilyDetailResponse) }] } })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'The id is not a UUID.' })
  async family(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response): Promise<void> {
    // `res.json` so that "no family" is the JSON body `null` (returning null from a Nest handler sends an empty body).
    res.json(await this.products.familyById(id));
  }

  @Public()
  @Get(':slug')
  @ApiOperation({ summary: 'Product detail (FR-CAT-03)' })
  @ApiOkResponse({ type: ProductDetailResponse })
  detail(@Param('slug') slug: string, @CurrentUser() user?: AuthUser) {
    return this.products.detailBySlug(slug, user?.id);
  }
}
