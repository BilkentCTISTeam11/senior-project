import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import {
  ApiDefaultResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import {
  CatalogCreditsResponse,
  CreditsQueryDto,
  ProductCreditsResponse,
} from './dto/credits.response';
import { CreditsService } from './credits.service';

/** Credits change only on import, so a short public cache is safe (and CDN friendly). */
export const CREDITS_CACHE_CONTROL = 'public, max-age=300';

/**
 * CV2-05g: public, read-only licence and credit lines built from import provenance. CC-BY requires the credit to be
 * visible wherever the work is shown; there is no write endpoint here.
 */
@ApiTags('catalog')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller()
export class CreditsController {
  constructor(private readonly credits: CreditsService) {}

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Header('Cache-Control', CREDITS_CACHE_CONTROL)
  @Get('products/:slug/credits')
  @ApiOperation({
    summary:
      'Model, generator and photo credits of a public product (empty for products without provenance)',
  })
  @ApiOkResponse({ type: ProductCreditsResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  forProduct(@Param('slug') slug: string) {
    return this.credits.forProduct(slug);
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', CREDITS_CACHE_CONTROL)
  @Get('credits')
  @ApiOperation({
    summary: 'Licence summary and credits of every public product with import provenance (paged)',
  })
  @ApiOkResponse({ type: CatalogCreditsResponse })
  catalog(@Query() query: CreditsQueryDto) {
    return this.credits.catalog(query);
  }
}
