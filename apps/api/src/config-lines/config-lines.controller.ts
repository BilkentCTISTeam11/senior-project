import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { type Response } from 'express';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { ConfigLineOptionsReadResponse, ConfigLinePaletteResponse, ConfigRevisionReadResponse } from './config-lines.responses';
import { ConfigLinesService, REVISION_PAIRS_MAX } from './config-lines.service';

const PAIR = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}):([1-9][0-9]{0,8})$/;

/** A revision never changes, so a read that found every pair it asked for is cacheable for good (per account). */
export const REVISIONS_IMMUTABLE_CACHE = 'private, max-age=31536000, immutable';
/** A read that misses a pair may be answered later (a line leaves DRAFT): never cached. */
export const REVISIONS_PARTIAL_CACHE = 'private, no-store';

/** `productId:rev,…` → pairs (deduplicated); 400 `PAIRS_INVALID` on a malformed entry or more than 100 pairs. */
export function parseRevisionPairs(raw: string): { productId: string; rev: number }[] {
  const parts = raw.split(',').map((part) => part.trim()).filter(Boolean);
  const pairs = new Map<string, { productId: string; rev: number }>();
  for (const part of parts) {
    const match = PAIR.exec(part);
    if (!match) throw new BadRequestException({ code: 'PAIRS_INVALID', message: 'Pairs are productId:rev, separated by commas.' });
    const productId = match[1]!.toLowerCase();
    const rev = Number(match[2]);
    pairs.set(`${productId}:${rev}`, { productId, rev });
  }
  if (pairs.size > REVISION_PAIRS_MAX)
    throw new BadRequestException({ code: 'PAIRS_INVALID', message: `At most ${REVISION_PAIRS_MAX} pairs per request.` });
  return [...pairs.values()];
}

/**
 * CV3-01b §5 — the editor's reads of configurable templates. Authenticated (the editor; the public share carries what it
 * needs in its own response). Revisions and options are flag-independent so stored designs always render; the palette
 * is served only while CUSTOM_FURNITURE_ENABLED is on.
 */
@ApiTags('config-lines')
@ApiBearerAuth()
@Controller()
export class ConfigLinesController {
  constructor(private readonly lines: ConfigLinesService) {}

  @Get('config-templates/revisions')
  @ApiOperation({
    summary: 'Pinned template revisions by (productId, rev); immutable, flag-independent',
    description:
      'Returns the found pairs (a DRAFT line is never served). Cache-Control is `private, max-age=31536000, immutable` when every pair ' +
      'was found, otherwise `private, no-store`.',
  })
  @ApiQuery({ name: 'pairs', description: `Comma-separated productId:rev (at most ${REVISION_PAIRS_MAX})`, example: '0190…:1,0190…:2' })
  @ApiOkResponse({ type: [ConfigRevisionReadResponse] })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'PAIRS_INVALID' })
  async revisions(@Query('pairs') raw = '', @Res({ passthrough: true }) res: Response) {
    const pairs = parseRevisionPairs(raw);
    const rows = await this.lines.revisionsByPairs(pairs);
    res.setHeader('Cache-Control', rows.length === pairs.length ? REVISIONS_IMMUTABLE_CACHE : REVISIONS_PARTIAL_CACHE);
    return rows;
  }

  @Get('config-lines/:id/options')
  @ApiOperation({ summary: 'A line option catalogue, hidden entries included and flagged; flag-independent (stored designs)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ConfigLineOptionsReadResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND (unknown or DRAFT line)' })
  async options(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const line = await this.lines.lineOptions(id);
    res.setHeader('Cache-Control', 'private, max-age=60');
    return line;
  }

  @Get('config-lines/:slug')
  @ApiOperation({ summary: 'The palette of an ACTIVE line: non-hidden options and placeable templates with current revisions (flag on only)' })
  @ApiParam({ name: 'slug' })
  @ApiOkResponse({ type: ConfigLinePaletteResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND (flag off, unknown or not ACTIVE)' })
  palette(@Param('slug') slug: string) {
    return this.lines.palette(slug);
  }
}
