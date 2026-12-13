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
import { Role, VendorMemberRole, VendorStatus } from '../generated/prisma/client';
import { demoVendorsBlocked, mayUseDemoGatedAccount } from '../common/demo-vendors';
import { strictRequestSurface } from '../common/surface';
import { PrismaService } from '../prisma/prisma.service';

export const VENDOR_SCOPED_KEY = 'keyif:vendorScoped';

/**
 * What the vendor's account status must allow:
 *  - `approved`: APPROVED only (publishing, assets, inbox writes).
 *  - `draft`: PENDING and APPROVED may read and write (applicants prepare drafts); REJECTED and
 *    SUSPENDED keep read-only access (V02 "portal salt okunur").
 *  - `any`: every status, every method (own profile and status).
 */
export type VendorAccess = 'approved' | 'draft' | 'any';

export interface VendorScopeOptions {
  /** Legacy switch: true = `approved`, false = `any`. `access` wins when both are set. */
  approvedOnly?: boolean;
  access?: VendorAccess;
  /** Restrict to the vendor OWNER; invited MEMBERs answer 403 VENDOR_OWNER_ONLY. */
  ownerOnly?: boolean;
}

/**
 * Marks a controller/route as operating inside a vendor tenant (FR-ACC-13).
 * The guard resolves `req.vendorId` from the caller's membership; handlers must scope every
 * query with it via TenantService, never with a client-supplied vendor id.
 */
export const VendorScoped = (options: VendorScopeOptions = { access: 'approved' }) =>
  SetMetadata(VENDOR_SCOPED_KEY, options);

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const accessOf = (o: VendorScopeOptions): VendorAccess =>
  o.access ?? (o.approvedOnly === false ? 'any' : 'approved');

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.getAllAndOverride<VendorScopeOptions | undefined>(VENDOR_SCOPED_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!options) return true;

    const req = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthUser; vendorId?: string; vendorRole?: VendorMemberRole }>();
    const user = req.user;
    if (!user || user.role !== Role.VENDOR_USER) {
      throw new ForbiddenException({ code: 'VENDOR_ONLY', message: 'Vendor account required.' });
    }

    // Live lookup: a status decision or a removed member takes effect immediately, not at token expiry.
    const membership = await this.prisma.vendorMember.findUnique({
      where: { userId: user.id },
      select: {
        vendorId: true,
        role: true,
        vendor: { select: { status: true, slug: true, user: { select: { email: true } } } },
      },
    });
    if (!membership) {
      // Removed from the team: the web app ends the session on this code instead of showing an error.
      throw new ForbiddenException({ code: 'VENDOR_MEMBERSHIP_ENDED', message: 'You are no longer a member of this vendor team.' });
    }
    // Owner decision 2026-11-30: in production a demo vendor of the development seed has no panel, even with a live token.
    // S4-01: the panel demo store's panel opens only on the `partner` surface, whatever SURFACE_ENFORCEMENT says.
    if (
      demoVendorsBlocked() &&
      !mayUseDemoGatedAccount(
        { email: user.email, vendorSlug: membership.vendor.slug, vendorOwnerEmail: membership.vendor.user.email },
        true,
        strictRequestSurface(req),
      )
    ) {
      throw new ForbiddenException({ code: 'VENDOR_NOT_APPROVED', status: VendorStatus.SUSPENDED, message: 'This vendor account is not available.' });
    }
    const status = membership.vendor.status;

    const access = accessOf(options);
    if (access === 'approved' && status !== VendorStatus.APPROVED) {
      throw new ForbiddenException({
        code: 'VENDOR_NOT_APPROVED',
        status,
        message: 'Your vendor application has not been approved yet.',
      });
    }
    if (
      access === 'draft' &&
      (status === VendorStatus.REJECTED || status === VendorStatus.SUSPENDED) &&
      !READ_METHODS.has(req.method)
    ) {
      throw new ForbiddenException({
        code: 'VENDOR_READ_ONLY',
        status,
        message: 'Your account is read-only.',
      });
    }
    if (options.ownerOnly && membership.role !== VendorMemberRole.OWNER) {
      throw new ForbiddenException({
        code: 'VENDOR_OWNER_ONLY',
        message: 'Only the store owner can do this.',
      });
    }

    req.vendorId = membership.vendorId;
    req.vendorRole = membership.role;
    return true;
  }
}
