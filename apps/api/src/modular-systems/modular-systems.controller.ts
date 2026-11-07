import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { ModularPublicViewResponse, ModularRevisionReadResponse } from './modular-systems.responses';
import { MODULAR_REVISION_PAIRS_MAX, ModularSystemsService } from './modular-systems.service';

const PAIR = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}):([1-9][0-9]{0,8})$/;

/** A revision never changes, so a read that found every pair it asked for is cacheable for good (per account). */
export const MODULAR_REVISIONS_IMMUTABLE_CACHE = 'private, max-age=31536000, immutable';
/** A read that misses a pair may be answered later (a system leaves DRAFT), or asked nothing: never cached. */
export const MODULAR_REVISIONS_PARTIAL_CACHE = 'private, no-store';
/** §5: no shared cache serves a takedown or a hidden system. */
export const MODULAR_VIEW_CACHE = 'private, max-age=60';

const THROTTLE = { default: { limit: 120, ttl: 60_000 } };
const invalidPairs = (message: string) => new BadRequestException({ code: 'PAIRS_INVALID', message });

/**
 * `systemId:rev,…` -> pairs; 400 `PAIRS_INVALID` on a malformed or repeated entry, more than 16 pairs, or a value that
 * is not one string (a repeated `pairs` parameter). Missing is an empty list.
 */
export function parseModularPairs(raw: unknown): { systemId: string; rev: number }[] {
  if (raw === undefined) return [];
  if (typeof raw !== 'string') throw invalidPairs('Send pairs once, comma-separated.');
  const parts = raw.split(',').map((part) => part.trim()).filter(Boolean);
  const pairs = new Map<string, { systemId: string; rev: number }>();
  for (const part of parts) {
    const match = PAIR.exec(part);
    if (!match) throw invalidPairs('Pairs are systemId:rev, separated by commas.');
    const systemId = match[1]!.toLowerCase();
    const rev = Number(match[2]);
    const key = `${systemId}:${rev}`;
    if (pairs.has(key)) throw invalidPairs('A pair is repeated.');
    pairs.set(key, { systemId, rev });
  }
  if (pairs.size > MODULAR_REVISION_PAIRS_MAX) throw invalidPairs(`At most ${MODULAR_REVISION_PAIRS_MAX} pairs per request.`);
  return [...pairs.values()];
}

/**
 * MOD-1b §5 — the configurator's reads of modular systems. `revisions` and `by-product` are declared before `:slug`
 * (and the DB reserves both words as slugs). The system reads are guest-readable like the product pages, but only while
 * MODULAR_ENABLED is on (404 otherwise) and only for ACTIVE systems; the revision read is authenticated and
 * flag-independent, so stored designs always lay out.
 */
@ApiTags('modular-systems')
@Controller('modular-systems')
export class ModularSystemsController {
  constructor(private readonly systems: ModularSystemsService) {}

  @Get('revisions')
  @ApiBearerAuth()
  @Throttle(THROTTLE)
  @ApiOperation({
    summary: 'Pinned system revisions by (systemId, rev); immutable, flag-independent',
    description:
      'Returns the found pairs (a DRAFT system is never served; HIDDEN systems stay readable). Cache-Control is `private, max-age=31536000, immutable` ' +
      'when at least one pair was asked for and every pair was found, otherwise `private, no-store`.',
  })
  @ApiQuery({ name: 'pairs', required: false, description: `Comma-separated systemId:rev (at most ${MODULAR_REVISION_PAIRS_MAX}, no repeats), given once` })
  @ApiOkResponse({ type: [ModularRevisionReadResponse] })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'PAIRS_INVALID' })
  async revisions(@Query('pairs') raw: unknown, @Res({ passthrough: true }) res: Response) {
    const pairs = parseModularPairs(raw);
    const rows = await this.systems.revisionsByPairs(pairs);
    res.setHeader('Cache-Control', pairs.length > 0 && rows.length === pairs.length ? MODULAR_REVISIONS_IMMUTABLE_CACHE : MODULAR_REVISIONS_PARTIAL_CACHE);
    return rows;
  }

  @Public()
  @Get('by-product/:productId')
  @Throttle(THROTTLE)
  @ApiOperation({ summary: 'The ACTIVE system a publicly visible product is mapped to, with its payload and visible mapping (flag on only)' })
  @ApiParam({ name: 'productId', format: 'uuid' })
  @ApiOkResponse({ type: ModularPublicViewResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND (flag off, product not mapped or not visible, system not ACTIVE)' })
  async byProduct(@Param('productId', ParseUUIDPipe) productId: string, @Res({ passthrough: true }) res: Response) {
    const view = await this.systems.publicByProduct(productId);
    res.setHeader('Cache-Control', MODULAR_VIEW_CACHE);
    return view;
  }

  @Public()
  @Get('by-id/:id')
  @Throttle(THROTTLE)
  @ApiOperation({ summary: 'An ACTIVE system by id, with its payload and visible mapping (flag on only); same body as the slug read' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ModularPublicViewResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND (flag off, unknown or not ACTIVE)' })
  async byId(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const view = await this.systems.publicById(id);
    res.setHeader('Cache-Control', MODULAR_VIEW_CACHE);
    return view;
  }

  @Public()
  @Get(':slug')
  @Throttle(THROTTLE)
  @ApiOperation({ summary: 'An ACTIVE system by slug, with its payload and visible mapping (flag on only)' })
  @ApiParam({ name: 'slug' })
  @ApiOkResponse({ type: ModularPublicViewResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND (flag off, unknown or not ACTIVE)' })
  async bySlug(@Param('slug') slug: string, @Res({ passthrough: true }) res: Response) {
    const view = await this.systems.publicBySlug(slug);
    res.setHeader('Cache-Control', MODULAR_VIEW_CACHE);
    return view;
  }
}
