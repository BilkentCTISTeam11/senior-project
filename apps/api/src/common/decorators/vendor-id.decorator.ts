import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { type Request } from 'express';

/** The tenant id resolved by TenantGuard on @VendorScoped routes. Never taken from the client. */
export const VendorId = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const req = ctx.switchToHttp().getRequest<Request & { vendorId?: string }>();
  if (!req.vendorId) throw new Error('VendorId used outside a @VendorScoped route');
  return req.vendorId;
});
