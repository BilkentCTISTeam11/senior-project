import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Request } from 'express';
import { ADMIN_AREA_KEY, type AdminArea, adminMay } from '../../admin/admin-access';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { AdminMemberStatus, Role } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { type AuthUser } from '../auth.types';

/**
 * FR-ACC-04: a vendor endpoint hit with an end-user token answers 403.
 * Admin routes do not trust the role inside the token: the account and its admin membership (A14) are read on
 * every request, so revoking admin rights, disabling a member or changing their role takes effect at once
 * instead of at token expiry. The route's console area (`@AdminAreas`) must be one the member's role covers.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;
    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const { user } = req;
    if (!user || !required.includes(user.role)) throw forbidden();

    if (required.includes(Role.ADMIN) && user.role === Role.ADMIN) {
      const live = await this.prisma.user.findUnique({
        where: { id: user.id },
        select: { role: true, deletedAt: true, adminMember: { select: { role: true, status: true } } },
      });
      if (!live || live.deletedAt || live.role !== Role.ADMIN) throw forbidden();
      const member = live.adminMember;
      if (!member || member.status !== AdminMemberStatus.ACTIVE) {
        throw new ForbiddenException({ code: 'ADMIN_DISABLED', message: 'This admin account is disabled.' });
      }
      const areas = this.reflector.getAllAndOverride<AdminArea[] | undefined>(ADMIN_AREA_KEY, [context.getHandler(), context.getClass()]);
      // Routes shared with other roles (e.g. inquiries) carry no area and are not console routes.
      const consoleRoute = required.length === 1;
      if (consoleRoute && !adminMay(member.role, areas, req.method)) {
        throw new ForbiddenException({ code: 'ADMIN_AREA_FORBIDDEN', message: 'Your admin role does not cover this.' });
      }
      user.adminRole = member.role;
    }
    return true;
  }
}

const forbidden = () =>
  new ForbiddenException({ code: 'ROLE_FORBIDDEN', message: 'Not allowed for this account.' });
