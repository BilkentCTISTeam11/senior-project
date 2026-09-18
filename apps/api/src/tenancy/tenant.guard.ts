import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { Role, VendorStatus } from '../generated/prisma/client';

export const VENDOR_SCOPED_KEY = 'keyif:vendorScoped';

export interface VendorScopeOptions {
  /** Require an APPROVED vendor (writes, publishing). Reads of own status allow PENDING. */
  approvedOnly?: boolean;
}

/**
 * Marks a controller/route as operating inside a vendor tenant (FR-ACC-13).
 * The guard resolves `req.vendorId` from the token; handlers must scope every
 * query with it via TenantService, never with a client-supplied vendor id.
 */
export const VendorScoped = (options: VendorScopeOptions = { approvedOnly: true }) =>
  SetMetadata(VENDOR_SCOPED_KEY, options);

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const options = this.reflector.getAllAndOverride<VendorScopeOptions | undefined>(VENDOR_SCOPED_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!options) return true;

    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser; vendorId?: string }>();
    const user = req.user;
    if (!user || user.role !== Role.VENDOR_USER || !user.vendorId) {
      throw new ForbiddenException({ code: 'VENDOR_ONLY', message: 'Vendor account required.' });
    }
    if (options.approvedOnly && user.vendorStatus !== VendorStatus.APPROVED) {
      throw new ForbiddenException({
        code: 'VENDOR_NOT_APPROVED',
        status: user.vendorStatus,
        message: 'Your vendor application has not been approved yet.',
      });
    }
    req.vendorId = user.vendorId;
    return true;
  }
}
