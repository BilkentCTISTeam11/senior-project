import { BadRequestException, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { type Request } from 'express';
import { SURFACE_MAX_REVISION } from './dto/surface-product.dto';

export const SURFACE_REVISION_HEADER = 'x-surface-revision';

/**
 * `X-Surface-Revision: <revision>`: one unquoted positive integer. No wildcard, list, padding, sign, exponent or
 * coerced boolean; a repeated header arrives joined by a comma and is refused as well. This is the content-edit token of
 * a SURFACE draft, not an HTTP ETag or cache validator.
 */
export function parseSurfaceRevision(header: string | string[] | undefined): number {
  if (typeof header === 'string' && /^[1-9][0-9]{0,9}$/.test(header)) {
    const value = Number(header);
    if (value <= SURFACE_MAX_REVISION) return value;
  }
  throw new BadRequestException({
    code: 'SURFACE_REVISION_REQUIRED',
    message: 'Send the current draft revision in the X-Surface-Revision header (one positive integer).',
  });
}

export const SurfaceRevision = createParamDecorator((_data: unknown, ctx: ExecutionContext): number =>
  parseSurfaceRevision(ctx.switchToHttp().getRequest<Request>().headers[SURFACE_REVISION_HEADER]),
);
