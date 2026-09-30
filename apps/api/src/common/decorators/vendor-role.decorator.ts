import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { type Request } from 'express';
import { type VendorMemberRole } from '../../generated/prisma/client';

/** The caller's membership role (OWNER or MEMBER) resolved by TenantGuard on @VendorScoped routes. */
export const VendorRole = createParamDecorator((_data: unknown, ctx: ExecutionContext): VendorMemberRole => {
  const req = ctx.switchToHttp().getRequest<Request & { vendorRole?: VendorMemberRole }>();
  if (!req.vendorRole) throw new Error('VendorRole used outside a @VendorScoped route');
  return req.vendorRole;
});
