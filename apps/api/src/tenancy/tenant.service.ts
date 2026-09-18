import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { type AuthUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Ownership assertions for vendor-owned resources (FR-ACC-13). A miss answers 404
 * (the resource does not exist *for this tenant*) and is logged with the acting
 * account, the target and its owning tenant (NFR-SEC-09).
 */
@Injectable()
export class TenantService {
  private readonly log = new Logger(TenantService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Returns the row when `row.vendorId === vendorId`; otherwise logs and throws 404.
   * Pass `row` as `null` when the lookup found nothing at all (also 404, not logged).
   */
  async assertOwned<T extends { id: string; vendorId: string }>(
    row: T | null,
    vendorId: string,
    ctx: { user: AuthUser; resourceType: string; method: string; path: string },
  ): Promise<T> {
    if (row && row.vendorId === vendorId) return row;
    if (row) {
      await this.prisma.tenantAccessLog
        .create({
          data: {
            actorUserId: ctx.user.id,
            actorVendorId: vendorId,
            resourceType: ctx.resourceType,
            resourceId: row.id,
            ownerVendorId: row.vendorId,
            method: ctx.method,
            path: ctx.path,
          },
        })
        .catch((err) => this.log.error({ err }, 'failed to write tenant access log'));
      this.log.warn(
        { actor: ctx.user.id, actorVendor: vendorId, resource: `${ctx.resourceType}:${row.id}`, owner: row.vendorId },
        'cross-tenant access attempt',
      );
    }
    throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
  }
}
